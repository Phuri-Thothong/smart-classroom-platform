import json
import logging
import os
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from apscheduler.schedulers.background import BackgroundScheduler
from dotenv import load_dotenv
from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, inspect, text
from sqlalchemy.orm import Session
import uvicorn

# --- Import Database Tools & Services ---
from database import engine, Base, SessionLocal, get_db
from models import Gateway, Node, Room, Telemetry, AutomationRule, ClassSchedule, Holiday, SystemLog, User, FirmwareRelease
from auth import hash_password, get_current_user
import mqtt_shared
import time
from mqtt_service import start_mqtt, check_pending_duration_rules

# --- Import Routers ---
from routers import rooms, devices, gateways, automation, auth as auth_router, firmware

# --- โหลดค่า Configuration จาก .env ---
load_dotenv()
PRE_COOL_MINUTES = int(os.getenv("PRE_COOL_MINUTES", 15))
NODE_TIMEOUT_MIN_GRACE = int(os.getenv("NODE_TIMEOUT_MIN_GRACE", 45))
NODE_MONITOR_INTERVAL = int(os.getenv("NODE_MONITOR_INTERVAL", 30))
BANGKOK_TZ = timezone(timedelta(hours=7))

# --- ตั้งค่า Logging เพื่อเขียน Log จากฮาร์ดแวร์ลงไฟล์ gateway_flow.log ---
log_file_path = os.path.join(os.path.dirname(__file__), "..", "simulation", "virtual_gateway", "gateway_flow.log")
os.makedirs(os.path.dirname(log_file_path), exist_ok=True)
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s.%(msecs)03d | %(levelname)-7s | %(message)s',
    datefmt='%H:%M:%S',
    handlers=[
        logging.FileHandler(log_file_path, mode='a', encoding='utf-8'),
        logging.StreamHandler(),
    ],
)
logging.getLogger("apscheduler").setLevel(logging.WARNING)


# =========================================================
# 1. SCHEDULER & HEALTH MONITOR
# =========================================================
def trigger_room_devices(db: Session, room_id: str, action: str, device_type_filter: list = None):
    query = db.query(Node).filter(Node.room_id == room_id, Node.status == "approved")
    if device_type_filter:
        lower_filters = [dt.lower() for dt in device_type_filter]
        query = query.filter(func.lower(Node.device_type).in_(lower_filters))
    else:
        query = query.filter(func.lower(Node.device_type).in_(["lighting", "air_control"]))

    devices_in_room = query.all()
    print(f"[Scheduler] Trigger Room {room_id} | Action: {action} | Found Devices: {len(devices_in_room)}")
    for dev in devices_in_room:
        payload = {"type": "command", "payload": {"device_id": dev.node_id, "action": action}}
        if mqtt_shared.mqtt_client:
            mqtt_shared.mqtt_client.publish(mqtt_shared.MQTT_COMMAND_TOPIC.format(dev.node_id), json.dumps(payload))
            mqtt_shared.target_last_triggered[dev.node_id] = time.time()
            print(f"[Scheduler] Published {action} to {dev.node_id} ({dev.device_type}) in {room_id}")

            db.add(SystemLog(
                source="SCHEDULE",
                log_type="ACTION",
                message=f"Triggered {action} for {dev.device_name or dev.node_id} in {room_id}",
            ))

    if devices_in_room:
        db.commit()


def monitor_node_health():
    db = SessionLocal()
    try:
        nodes = db.query(Node).filter(Node.status == "approved").all()
        if not nodes:
            return
        latest_tels = db.query(
            Telemetry.node_id,
            func.max(Telemetry.timestamp).label("latest_time"),
        ).group_by(Telemetry.node_id).all()
        latest_time_map = {row.node_id: row.latest_time for row in latest_tels}

        for node in nodes:
            is_online = False
            caps = mqtt_shared.parse_capabilities(node.capabilities)

            default_tel = mqtt_shared.get_default_telemetry_interval(node.device_type)
            tel_interval = caps.get("telemetry_interval", default_tel)
            timeout_threshold = max(NODE_TIMEOUT_MIN_GRACE, tel_interval * 3)

            # 1. เช็กจาก Heartbeat ใน RAM ก่อน รองรับโหนด Change-of-Value ที่ไม่ได้เขียน DB ทุกครั้ง
            last_seen = mqtt_shared.node_last_seen.get(node.node_id)
            if last_seen:
                if abs((datetime.utcnow() - last_seen).total_seconds()) <= timeout_threshold:
                    is_online = True
            else:
                # 2. Fallback เช็กจาก DB กรณีเพิ่งรีสตาร์ท Backend
                latest_timestamp = latest_time_map.get(node.node_id)
                if latest_timestamp:
                    try:
                        if isinstance(latest_timestamp, str):
                            tel_time = datetime.fromisoformat(latest_timestamp.replace("Z", "+00:00"))
                        else:
                            tel_time = latest_timestamp
                        if tel_time.tzinfo is not None:
                            tel_time = tel_time.astimezone(timezone.utc).replace(tzinfo=None)
                        diff_utc = abs((datetime.utcnow() - tel_time).total_seconds())
                        diff_local = abs((datetime.now() - tel_time).total_seconds())
                        if min(diff_utc, diff_local) <= timeout_threshold:
                            is_online = True
                    except Exception:
                        pass

            gw_status = mqtt_shared.gateway_statuses.get(node.gateway_id, "offline")
            if not node.gateway_id or gw_status != "online":
                is_online = False

            old_state = mqtt_shared.node_online_states.get(node.node_id)
            if old_state is True and not is_online:
                db.add(SystemLog(
                    source="SYSTEM",
                    log_type="WARN",
                    message=f"Node {node.node_id} went OFFLINE (Gateway {node.gateway_id} is {gw_status.upper()} or Timeout)",
                ))
            elif old_state is False and is_online:
                db.add(SystemLog(
                    source="SYSTEM",
                    log_type="INFO",
                    message=f"Node {node.node_id} is back ONLINE (Receiving Data)",
                ))
            mqtt_shared.node_online_states[node.node_id] = is_online
        db.commit()

    except Exception as e:
        print(f"[Health Monitor Error] {e}")
    finally:
        db.close()


def _is_room_currently_occupied(db: Session, room_id: str) -> bool:
    """
    ตรวจว่าห้องเรียนยังมีคนอยู่หรือไม่จากเซนเซอร์ occupancy / multi_sensor ที่ออนไลน์และข้อมูลยังสดใหม่
    (ใช้ป้องกันไม่ให้ตารางเรียนสั่งตัดไฟ/แอร์ตอนจบคาบขณะอาจารย์ยังสอนเกินเวลา)
    """
    sensors = (
        db.query(Node)
        .filter(
            Node.room_id == room_id,
            Node.status == "approved",
            func.lower(Node.device_type).in_(["occupancy", "multi_sensor"]),
        )
        .all()
    )
    if not sensors:
        return False

    for sensor in sensors:
        if not sensor.gateway_id or mqtt_shared.gateway_statuses.get(sensor.gateway_id, "offline") != "online":
            continue

        caps = mqtt_shared.parse_capabilities(sensor.capabilities)
        default_tel = mqtt_shared.get_default_telemetry_interval(sensor.device_type)
        tel_interval = caps.get("telemetry_interval", default_tel)
        timeout_threshold = max(NODE_TIMEOUT_MIN_GRACE, tel_interval * 3)

        is_fresh = False
        tel_data = None
        last_seen = mqtt_shared.node_last_seen.get(sensor.node_id)

        if last_seen:
            if abs((datetime.utcnow() - last_seen).total_seconds()) <= timeout_threshold:
                is_fresh = True
                tel_data = mqtt_shared.node_last_telemetry.get(sensor.node_id)
        else:
            latest_tel = (
                db.query(Telemetry)
                .filter(Telemetry.node_id == sensor.node_id)
                .order_by(Telemetry.telemetry_id.desc())
                .first()
            )
            if latest_tel and latest_tel.timestamp:
                try:
                    ts = latest_tel.timestamp
                    tel_time = datetime.fromisoformat(ts.replace("Z", "+00:00")) if isinstance(ts, str) else ts
                    if tel_time.tzinfo is not None:
                        tel_time = tel_time.astimezone(timezone.utc).replace(tzinfo=None)
                    diff_utc = abs((datetime.utcnow() - tel_time).total_seconds())
                    diff_local = abs((datetime.now() - tel_time).total_seconds())
                    if min(diff_utc, diff_local) <= timeout_threshold:
                        is_fresh = True
                        tel_data = latest_tel.data
                except Exception:
                    pass

        if not is_fresh or not tel_data:
            continue

        if isinstance(tel_data, str):
            try:
                tel_data = json.loads(tel_data)
            except Exception:
                continue

        if not isinstance(tel_data, dict):
            continue

        raw_occ = tel_data.get("occupancy", tel_data.get("presence"))
        if raw_occ is True or raw_occ == 1 or str(raw_occ).strip().lower() in ("true", "1", "yes", "on"):
            return True

    return False


def _holiday_matches_date(h: Holiday, target_date) -> bool:
    if not h.start_date or not h.end_date:
        return False
    if not h.is_recurring:
        return h.start_date <= target_date <= h.end_date
    s_md = (h.start_date.month, h.start_date.day)
    e_md = (h.end_date.month, h.end_date.day)
    t_md = (target_date.month, target_date.day)
    if s_md <= e_md:
        return s_md <= t_md <= e_md
    # รองรับช่วงวันหยุดข้ามปี เช่น 29 ธ.ค. – 2 ม.ค.
    return t_md >= s_md or t_md <= e_md


def check_schedules_and_trigger():
    db = SessionLocal()
    try:
        now = datetime.now(BANGKOK_TZ)
        today = now.date()
        all_holidays = db.query(Holiday).all()
        todays_holidays = [h for h in all_holidays if _holiday_matches_date(h, today)]
        if any(h.room_id is None for h in todays_holidays):
            return
        holiday_rooms = {h.room_id for h in todays_holidays if h.room_id}
        current_day = (now.isoweekday() % 7) + 1
        current_time = now.time()
        current_secs = current_time.hour * 3600 + current_time.minute * 60 + current_time.second

        todays_classes = db.query(ClassSchedule).filter(ClassSchedule.day_of_week == current_day).all()
        if not todays_classes:
            return

        rooms = db.query(Room).all()
        room_precool_map = {
            r.room_id: (r.pre_cool_minutes if r.pre_cool_minutes is not None else PRE_COOL_MINUTES)
            for r in rooms
        }
        room_enabled_map = {
            r.room_id: (True if r.schedule_enabled is None else bool(r.schedule_enabled))
            for r in rooms
        }

        # จัดกลุ่มคาบเรียนตามห้องเพื่อตรวจจับคาบเรียนติดกัน (Back-to-Back)
        classes_by_room = {}
        for c in todays_classes:
            classes_by_room.setdefault(c.room_id, []).append(c)

        for cls in todays_classes:
            if cls.room_id in holiday_rooms or not room_enabled_map.get(cls.room_id, True):
                continue
            pre_cool_min = max(0, int(room_precool_map.get(cls.room_id, PRE_COOL_MINUTES)))
            start_secs = cls.start_time.hour * 3600 + cls.start_time.minute * 60 + cls.start_time.second
            end_secs = cls.end_time.hour * 3600 + cls.end_time.minute * 60 + cls.end_time.second
            pre_start_secs = max(0, start_secs - (pre_cool_min * 60))

            # 1. เปิดแอร์ล่วงหน้าตามค่า Pre-cool ของห้อง (หากตั้ง 0 จะเปิดตรงเวลาเริ่มเรียน)
            if pre_start_secs <= current_secs < pre_start_secs + 60:
                print(f"[Scheduler] {pre_cool_min}-Min Pre-cool triggered for {cls.subject_code} in {cls.room_id}")
                trigger_room_devices(db, cls.room_id, "ON", ["air_control"])

            # 2. เปิดไฟตรงเวลาเริ่มเรียน
            if start_secs <= current_secs < start_secs + 60:
                print(f"[Scheduler] Class Started: {cls.subject_code} in {cls.room_id}")
                trigger_room_devices(db, cls.room_id, "ON", ["lighting"])

            # 3. จบคาบเรียน -> ตรวจคาบต่อติดกัน และตรวจว่ายังมีคนอยู่ในห้องหรือไม่ก่อนสั่งปิดไฟ/แอร์
            if end_secs <= current_secs < end_secs + 60:
                same_room_list = classes_by_room.get(cls.room_id, [])
                keep_lighting_on = False
                keep_ac_on = False

                for other in same_room_list:
                    if other.id == cls.id:
                        continue
                    other_start_secs = other.start_time.hour * 3600 + other.start_time.minute * 60 + other.start_time.second
                    gap_secs = other_start_secs - end_secs
                    # มีคาบต่อทันที (เว้นห่างไม่เกิน 1 นาที) -> ไม่ปิดไฟและแอร์
                    if 0 <= gap_secs <= 60:
                        keep_lighting_on = True
                        keep_ac_on = True
                    # คาบถัดไปอยู่ในระยะเปิดแอร์ล่วงหน้าแล้ว -> คงแอร์ไว้ไม่ให้ตัดต่อรัว
                    elif 0 <= gap_secs <= (pre_cool_min * 60):
                        keep_ac_on = True

                types_to_turn_off = []
                if not keep_lighting_on:
                    types_to_turn_off.append("lighting")
                if not keep_ac_on:
                    types_to_turn_off.append("air_control")

                if types_to_turn_off:
                    if _is_room_currently_occupied(db, cls.room_id):
                        print(
                            f"[Scheduler] Class Ended: {cls.subject_code} in {cls.room_id}, "
                            f"skipped OFF for {types_to_turn_off} (occupancy still detected)."
                        )
                        db.add(SystemLog(
                            source="SCHEDULE",
                            log_type="INFO",
                            message=(
                                f"Class '{cls.subject_code}' ended in {cls.room_id}, "
                                f"kept devices ON because occupancy is still detected"
                            ),
                        ))
                        db.commit()
                    else:
                        print(f"[Scheduler] Class Ended: {cls.subject_code} in {cls.room_id}. Turning off {types_to_turn_off}.")
                        trigger_room_devices(db, cls.room_id, "OFF", types_to_turn_off)
                else:
                    print(f"[Scheduler] Class Ended: {cls.subject_code} in {cls.room_id}, skipped OFF (back-to-back class).")
    finally:
        db.close()


# =========================================================
# 2. APP INITIALIZATION & LIFESPAN
# =========================================================
def seed_default_admin():
    db = SessionLocal()
    try:
        if db.query(User).count() == 0:
            default_user = os.getenv("DEFAULT_ADMIN_USER", "admin").strip()
            default_pass = os.getenv("DEFAULT_ADMIN_PASSWORD", "admin1234")
            db.add(User(
                username=default_user,
                full_name="System Administrator",
                hashed_password=hash_password(default_pass),
                role="admin",
                is_active=True,
            ))
            db.commit()
            print(f"[Auth] Seeded default admin user: '{default_user}'")
    finally:
        db.close()


def seed_default_developer():
    db = SessionLocal()
    try:
        if db.query(User).filter(User.role == "developer").count() == 0:
            default_dev_user = os.getenv("DEFAULT_DEV_USER", "developer").strip()
            default_dev_pass = os.getenv("DEFAULT_DEV_PASSWORD", "dev1234")
            if not default_dev_user:
                return
            if db.query(User).filter(User.username == default_dev_user).first():
                print(f"[Auth] Skipped seeding developer: username '{default_dev_user}' already exists")
                return
            db.add(User(
                username=default_dev_user,
                full_name="Firmware Developer",
                hashed_password=hash_password(default_dev_pass),
                role="developer",
                is_active=True,
            ))
            db.commit()
            print(f"[Auth] Seeded default developer user: '{default_dev_user}'")
    finally:
        db.close()


def ensure_schema_migrations():
    """เพิ่มคอลัมน์ใหม่ให้ตารางเดิมบน Supabase/SQLite อัตโนมัติแบบปลอดภัย"""
    try:
        inspector = inspect(engine)
        table_names = set(inspector.get_table_names())

        if "automation_rules" in table_names:
            existing_cols = {col["name"] for col in inspector.get_columns("automation_rules")}
            with engine.begin() as conn:
                if "conditions" not in existing_cols:
                    conn.execute(text("ALTER TABLE automation_rules ADD COLUMN conditions JSON"))
                    print("[DB] Migrated automation_rules: added 'conditions' JSON column")
                if "duration_sec" not in existing_cols:
                    conn.execute(text("ALTER TABLE automation_rules ADD COLUMN duration_sec INTEGER DEFAULT 0"))
                    print("[DB] Migrated automation_rules: added 'duration_sec' column")
                if "cooldown_sec" not in existing_cols:
                    conn.execute(text("ALTER TABLE automation_rules ADD COLUMN cooldown_sec INTEGER DEFAULT 0"))
                    print("[DB] Migrated automation_rules: added 'cooldown_sec' column")

        if "rooms" in table_names:
            room_cols = {col["name"] for col in inspector.get_columns("rooms")}
            with engine.begin() as conn:
                if "pre_cool_minutes" not in room_cols:
                    conn.execute(
                        text(f"ALTER TABLE rooms ADD COLUMN pre_cool_minutes INTEGER DEFAULT {PRE_COOL_MINUTES}")
                    )
                    conn.execute(
                        text("UPDATE rooms SET pre_cool_minutes = :val WHERE pre_cool_minutes IS NULL"),
                        {"val": PRE_COOL_MINUTES},
                    )
                    print(f"[DB] Migrated rooms: added 'pre_cool_minutes' column (default={PRE_COOL_MINUTES})")
                if "schedule_enabled" not in room_cols:
                    conn.execute(text("ALTER TABLE rooms ADD COLUMN schedule_enabled BOOLEAN DEFAULT TRUE"))
                    conn.execute(text("UPDATE rooms SET schedule_enabled = TRUE WHERE schedule_enabled IS NULL"))
                    print("[DB] Migrated rooms: added 'schedule_enabled' column")
        if "holidays" in table_names:
            holiday_cols = {col["name"] for col in inspector.get_columns("holidays")}
            with engine.begin() as conn:
                if "name_th" not in holiday_cols:
                    conn.execute(text("ALTER TABLE holidays ADD COLUMN name_th VARCHAR"))
                    print("[DB] Migrated holidays: added 'name_th' column")
                if "name_en" not in holiday_cols:
                    conn.execute(text("ALTER TABLE holidays ADD COLUMN name_en VARCHAR"))
                    print("[DB] Migrated holidays: added 'name_en' column")
                if "is_recurring" not in holiday_cols:
                    conn.execute(text("ALTER TABLE holidays ADD COLUMN is_recurring BOOLEAN DEFAULT FALSE"))
                    conn.execute(text("UPDATE holidays SET is_recurring = FALSE WHERE is_recurring IS NULL"))
                    print("[DB] Migrated holidays: added 'is_recurring' column")
    except Exception as e:
        print(f"[DB Migration Warning] {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema_migrations()
    seed_default_admin()
    seed_default_developer()
    threading.Thread(target=start_mqtt, daemon=True).start()
    scheduler = BackgroundScheduler()
    scheduler.add_job(check_schedules_and_trigger, "cron", minute="*")
    scheduler.add_job(monitor_node_health, "interval", seconds=NODE_MONITOR_INTERVAL)
    scheduler.add_job(check_pending_duration_rules, "interval", seconds=10)
    scheduler.start()
    yield
    scheduler.shutdown()


CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "https://smart-classroom-platform.vercel.app,http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]

app = FastAPI(title="Smart Classroom Platform", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.api_route("/", methods=["GET", "HEAD"], tags=["Core"])
def root():
    return {"status": "running"}


# --- Include Routers ---
app.include_router(auth_router.router)
app.include_router(rooms.router)
app.include_router(devices.router)
app.include_router(gateways.router)
app.include_router(automation.router)
app.include_router(firmware.router)


@app.get("/logs", tags=["Logs"])
def get_system_logs(limit: int = 50, db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return db.query(SystemLog).order_by(SystemLog.id.desc()).limit(limit).all()


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
    