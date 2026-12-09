import logging
import os
import json
import time
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from apscheduler.schedulers.background import BackgroundScheduler
import paho.mqtt.client as mqtt
from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy import func
import uvicorn
from dotenv import load_dotenv

# --- Import Database Tools & Shared Variables ---
from database import engine, Base, SessionLocal, get_db
from models import Node, Room, Telemetry, AutomationRule, ClassSchedule, SystemLog, User, FirmwareRelease
from auth import hash_password, get_current_user
import mqtt_shared

# --- Import Routers ---
from routers import rooms, devices, gateways, automation, auth as auth_router, firmware

# --- โหลดค่า Configuration จาก .env ---
load_dotenv()
PRE_COOL_MINUTES = int(os.getenv("PRE_COOL_MINUTES", 15))
NODE_TIMEOUT_MIN_GRACE = int(os.getenv("NODE_TIMEOUT_MIN_GRACE", 45))
NODE_MONITOR_INTERVAL = int(os.getenv("NODE_MONITOR_INTERVAL", 30))
AUTO_CONFIG_SYNC_COOLDOWN = int(os.getenv("AUTO_CONFIG_SYNC_COOLDOWN", 60))
BANGKOK_TZ = timezone(timedelta(hours=7))

node_online_states = {}
last_config_sync_at = {}

# --- ตั้งค่า Logging เพื่อเขียน Log จากฮาร์ดแวร์ลงไฟล์ gateway_flow.log ---
log_file_path = os.path.join(os.path.dirname(__file__), "..", "simulation", "virtual_gateway", "gateway_flow.log")
os.makedirs(os.path.dirname(log_file_path), exist_ok=True)
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s.%(msecs)03d | %(levelname)-7s | %(message)s',
    datefmt='%H:%M:%S',
    handlers=[
        logging.FileHandler(log_file_path, mode='a', encoding='utf-8'),
        logging.StreamHandler()
    ]
)
hw_logger = logging.getLogger("HardwareGateway")
logging.getLogger("apscheduler").setLevel(logging.WARNING)

# =========================================================
# 1. HELPER FUNCTIONS & SCHEDULER
# =========================================================
def parse_capabilities(raw_caps) -> dict:
    caps = raw_caps
    if isinstance(caps, str):
        try:
            caps = json.loads(caps)
        except Exception:
            caps = {}
    if isinstance(caps, str):
        try:
            caps = json.loads(caps)
        except Exception:
            caps = {}
    return dict(caps) if isinstance(caps, dict) else {}


def sync_approved_node_config(client, node: Node, gateway_id: str, db: Session):
    """ส่ง Config กลับไปยัง External Node ที่ Approve แล้วอัตโนมัติ (พร้อม Cooldown)"""
    now_ts = time.time()
    last_sync = last_config_sync_at.get(node.node_id, 0)
    if now_ts - last_sync < AUTO_CONFIG_SYNC_COOLDOWN:
        return

    caps = parse_capabilities(node.capabilities)
    default_tel = mqtt_shared.get_default_telemetry_interval(node.device_type)
    config_data = {
        "device_id": node.node_id,
        "config_version": 1,
        "sampling_interval": caps.get("sampling_interval", 5),
        "telemetry_interval": caps.get("telemetry_interval", default_tel),
        "enabled": True,
        "gpio_config": caps.get("gpio_config", {}),
    }

    topic = mqtt_shared.MQTT_CONFIG_TOPIC.format(node.node_id)
    client.publish(topic, json.dumps({"type": "config", "payload": config_data}))
    last_config_sync_at[node.node_id] = now_ts
    print(f"[Platform] Auto-synced config to approved node {node.node_id} via {gateway_id}")
    db.add(SystemLog(
        source="SYSTEM",
        log_type="INFO",
        message=f"Auto-synced config to {node.node_id} via {gateway_id}"
    ))
    db.commit()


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
            print(f"[Scheduler] Published {action} to {dev.node_id} ({dev.device_type}) in {room_id}")

            db.add(SystemLog(
                source="SCHEDULE",
                log_type="ACTION",
                message=f"Triggered {action} for {dev.device_name or dev.node_id} in {room_id}"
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
            func.max(Telemetry.timestamp).label('latest_time')
        ).group_by(Telemetry.node_id).all()
        latest_time_map = {row.node_id: row.latest_time for row in latest_tels}

        for node in nodes:
            is_online = False
            caps = parse_capabilities(node.capabilities)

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

            old_state = node_online_states.get(node.node_id)
            if old_state is True and not is_online:
                db.add(SystemLog(source="SYSTEM", log_type="WARN", message=f"Node {node.node_id} went OFFLINE (Gateway {node.gateway_id} is {gw_status.upper()} or Timeout)"))
            elif old_state is False and is_online:
                db.add(SystemLog(source="SYSTEM", log_type="INFO", message=f"Node {node.node_id} is back ONLINE (Receiving Data)"))
            node_online_states[node.node_id] = is_online
        db.commit()

    except Exception as e:
        print(f"[Health Monitor Error] {e}")
    finally:
        db.close()


def check_schedules_and_trigger():
    db = SessionLocal()
    try:
        now = datetime.now()
        current_day = (now.isoweekday() % 7) + 1
        current_time = now.time()
        todays_classes = db.query(ClassSchedule).filter(ClassSchedule.day_of_week == current_day).all()

        for cls in todays_classes:
            start_datetime = datetime.combine(now.date(), cls.start_time)
            pre_start_datetime = start_datetime - timedelta(minutes=PRE_COOL_MINUTES)
            pre_start_time = pre_start_datetime.time()
            current_secs = current_time.hour * 3600 + current_time.minute * 60 + current_time.second
            pre_start_secs = pre_start_time.hour * 3600 + pre_start_time.minute * 60 + pre_start_time.second
            start_secs = cls.start_time.hour * 3600 + cls.start_time.minute * 60 + cls.start_time.second
            end_secs = cls.end_time.hour * 3600 + cls.end_time.minute * 60 + cls.end_time.second
            if pre_start_secs <= current_secs < pre_start_secs + 60:
                print(f"[Scheduler] {PRE_COOL_MINUTES}-Min Pre-cool triggered for {cls.subject_code} in {cls.room_id}")
                trigger_room_devices(db, cls.room_id, "ON", ["air_control"])
            if start_secs <= current_secs < start_secs + 60:
                print(f"[Scheduler] Class Started: {cls.subject_code} in {cls.room_id}")
                trigger_room_devices(db, cls.room_id, "ON", ["lighting"])
            if end_secs <= current_secs < end_secs + 60:
                print(f"[Scheduler] Class Ended: {cls.subject_code} in {cls.room_id}. Turning off devices.")
                trigger_room_devices(db, cls.room_id, "OFF", ["lighting", "air_control"])
    finally:
        db.close()


# =========================================================
# 2. MQTT ENGINE
# =========================================================
def on_connect(client, userdata, flags, reason_code, properties):
    if reason_code == 0:
        print("[Platform] Connected to MQTT Broker: Success")
        client.subscribe([
            (mqtt_shared.MQTT_METADATA_TOPIC, 0),
            (mqtt_shared.MQTT_TELEMETRY_TOPIC, 0),
            (f"{mqtt_shared.PREFIX}/gateways/+/status", 0),
            (f"{mqtt_shared.PREFIX}/gateways/+/log", 0),
            (mqtt_shared.MQTT_GATEWAY_OTA_PROGRESS_TOPIC, 0),
            (mqtt_shared.MQTT_NODE_OTA_PROGRESS_TOPIC, 0),
        ])
    else:
        print(f"[Platform] MQTT Connect Failed: reason_code={reason_code}")


def on_disconnect(client, userdata, disconnect_flags, reason_code, properties):
    print(f"[Platform] Disconnected from MQTT Broker (rc={reason_code}). Reconnecting...")


def on_message(client, userdata, msg):
    topic, payload = msg.topic, msg.payload.decode(errors="replace")
    if "/gateways/" in topic and topic.endswith("/status"):
        try:
            gateway_id = topic.split("/")[-2]
            if not payload.strip():
                mqtt_shared.gateway_statuses.pop(gateway_id, None)
                return
            new_status = json.loads(payload).get("status", "offline")
            old_status = mqtt_shared.gateway_statuses.get(gateway_id)
            if old_status != new_status and not msg.retain:
                db = SessionLocal()
                try:
                    log_type = "INFO" if new_status == "online" else "ERROR"
                    db.add(SystemLog(
                        source="SYSTEM",
                        log_type=log_type,
                        message=f"Gateway {gateway_id} is now {new_status.upper()}"
                    ))
                    db.commit()
                finally:
                    db.close()
            mqtt_shared.gateway_statuses[gateway_id] = new_status
        except Exception as e:
            print(f"[MQTT Gateway Status Error] topic={topic}: {e}")
        return

    if topic.endswith("/ota/progress"):
        try:
            prog = json.loads(payload)
            parts = topic.split("/")
            # smart-classroom/psu_6610110598/{gateways|nodes}/{id}/ota/progress
            inferred_type = "gateway" if len(parts) >= 5 and parts[-4] == "gateways" else "node"
            inferred_id = parts[-3] if len(parts) >= 5 else ""

            t_type = prog.get("target_type") or inferred_type
            t_id = prog.get("target_id") or inferred_id
            gw_id = prog.get("gateway_id") or (t_id if t_type == "gateway" else "")
            stage = prog.get("stage", "transferring")
            pct = int(prog.get("progress", 0))
            status = prog.get("status", "in_progress")

            # ข้ามข้อความ completed ตอนบูตปกติของ Gateway หากไม่มีงาน OTA ค้างอยู่
            existing = mqtt_shared.ota_jobs.get(f"{t_type}:{t_id}")
            if t_type == "gateway" and stage == "completed" and (not existing or existing.get("status") != "in_progress"):
                return

            mqtt_shared.upsert_ota_job(
                target_type=t_type,
                target_id=t_id,
                gateway_id=gw_id,
                stage=stage,
                progress=pct,
                status=status,
                mode=prog.get("mode"),
                version=prog.get("version"),
                message=prog.get("message", ""),
            )
        except Exception as e:
            print(f"[MQTT OTA Progress Error] topic={topic}: {e}")
        return

    try:
        data = json.loads(payload)
        db = SessionLocal()
        try:
            if topic.endswith("/metadata"):
                room_id, device_id = data.get("room_id"), data.get("device_id")
                new_gateway_id = data.get("gateway_id")
                incoming_caps = data.get("capabilities")
                if not device_id:
                    return

                if room_id:
                    if not db.query(Room).filter(Room.room_id == room_id).first():
                        db.add(Room(room_id=room_id, room_name=f"Room {room_id}"))
                        db.commit()

                node = db.query(Node).filter(Node.node_id == device_id).first()
                if node and node.status == "rejected":
                    return

                if not node:
                    db.add(Node(
                        node_id=device_id,
                        room_id=room_id,
                        gateway_id=new_gateway_id,
                        device_type=data.get("device_type"),
                        device_name=data.get("device_name"),
                        firmware_version=data.get("firmware_version"),
                        capabilities=incoming_caps,
                        status="pending"
                    ))
                    db.add(SystemLog(source="SYSTEM", log_type="INFO", message=f"New device {device_id} detected via {new_gateway_id}"))
                    db.commit()
                else:
                    node.gateway_id = new_gateway_id
                    node.device_type = data.get("device_type", node.device_type)
                    if data.get("firmware_version"):
                        node.firmware_version = data.get("firmware_version")
                    if incoming_caps:
                        node.capabilities = incoming_caps
                        flag_modified(node, "capabilities")
                    db.add(SystemLog(source="SYSTEM", log_type="INFO", message=f"Node {device_id} reported from Gateway {new_gateway_id} with updated config."))
                    db.commit()

                    if node.status == "approved":
                        mqtt_shared.node_last_seen[device_id] = datetime.utcnow()
                        node_online_states[device_id] = True

                        # Auto-Sync Config เฉพาะ External Node (Built-in Node จะส่ง incoming_caps มาเอง)
                        is_builtin_node = bool(incoming_caps) or (new_gateway_id and device_id.startswith(f"{new_gateway_id}-"))
                        if not is_builtin_node:
                            sync_approved_node_config(client, node, new_gateway_id, db)

            elif topic.endswith("/telemetry"):
                device_id = data.get("device_id")
                node = db.query(Node).filter(Node.node_id == device_id).first()
                if node and node.status == "rejected":
                    return
                if not node:
                    client.publish(mqtt_shared.MQTT_COMMAND_TOPIC.format(device_id), json.dumps({"type": "command", "payload": {"device_id": device_id, "action": "RESET"}}))
                    return

                # 1. อัปเดต Heartbeat ใน RAM ทุกครั้งที่ได้รับข้อมูลจากโหนด
                mqtt_shared.node_last_seen[device_id] = datetime.utcnow()

                sensor_values = data.get("data", {})
                if isinstance(sensor_values, str):
                    try:
                        sensor_values = json.loads(sensor_values)
                    except Exception:
                        sensor_values = {}
                if isinstance(sensor_values, dict):
                    mqtt_shared.node_last_telemetry[device_id] = sensor_values

                # 2. Change-of-Value Logging สำหรับโหนดไฟและแอร์ บันทึก DB เฉพาะตอนสถานะเปลี่ยน
                should_save_db = True
                if (node.device_type or "").lower() in ("lighting", "air_control"):
                    incoming_state = str(sensor_values.get("status", "OFF")).upper() if isinstance(sensor_values, dict) else "OFF"
                    prev_state = mqtt_shared.node_last_states.get(device_id)

                    if prev_state is None:
                        last_row = (
                            db.query(Telemetry)
                            .filter(Telemetry.node_id == device_id)
                            .order_by(Telemetry.telemetry_id.desc())
                            .first()
                        )
                        if last_row and last_row.data:
                            last_data = json.loads(last_row.data) if isinstance(last_row.data, str) else last_row.data
                            if isinstance(last_data, dict):
                                prev_state = str(last_data.get("status", "")).upper()

                    mqtt_shared.node_last_states[device_id] = incoming_state
                    if prev_state == incoming_state:
                        should_save_db = False

                if should_save_db:
                    node_timestamp = (
                        data.get("timestamp")
                        if data.get("timestamp") and data.get("timestamp") != "auto"
                        else datetime.now(BANGKOK_TZ).isoformat()
                    )
                    db.add(Telemetry(node_id=device_id, timestamp=node_timestamp, data=sensor_values))
                    db.commit()

                # 3. Rule Engine
                active_rules = db.query(AutomationRule).filter(AutomationRule.sensor_node_id == device_id, AutomationRule.is_active == True).all()
                for rule in active_rules:
                    if isinstance(sensor_values, dict) and rule.sensor_key in sensor_values:
                        val = sensor_values[rule.sensor_key]
                        thres = rule.condition_value
                        trigger = False

                        try:
                            if rule.condition_operator == "==" and str(val).upper() == str(thres).upper():
                                trigger = True
                            elif rule.condition_operator != "==":
                                val_f = float(val)
                                thres_f = float(thres)
                                if rule.condition_operator == ">" and val_f > thres_f: trigger = True
                                elif rule.condition_operator == "<" and val_f < thres_f: trigger = True
                                elif rule.condition_operator == "!=" and val_f != thres_f: trigger = True
                        except ValueError:
                            pass

                        if trigger:
                            target_node = db.query(Node).filter(Node.node_id == rule.target_node_id).first()
                            if not target_node or target_node.status == "pending":
                                continue

                            t_caps = parse_capabilities(target_node.capabilities)
                            t_default_tel = mqtt_shared.get_default_telemetry_interval(target_node.device_type)
                            t_tel_interval = t_caps.get("telemetry_interval", t_default_tel)
                            t_timeout = max(NODE_TIMEOUT_MIN_GRACE, t_tel_interval * 3)

                            is_target_online = False
                            latest_tel = None

                            target_last_seen = mqtt_shared.node_last_seen.get(rule.target_node_id)
                            if target_last_seen:
                                if abs((datetime.utcnow() - target_last_seen).total_seconds()) <= t_timeout:
                                    is_target_online = True
                            else:
                                latest_tel = db.query(Telemetry).filter(Telemetry.node_id == rule.target_node_id).order_by(Telemetry.telemetry_id.desc()).first()
                                if latest_tel and latest_tel.timestamp:
                                    try:
                                        if isinstance(latest_tel.timestamp, str):
                                            tel_time = datetime.fromisoformat(latest_tel.timestamp.replace("Z", "+00:00"))
                                        else:
                                            tel_time = latest_tel.timestamp
                                        if tel_time.tzinfo is not None:
                                            tel_time = tel_time.astimezone(timezone.utc).replace(tzinfo=None)
                                        diff_utc = abs((datetime.utcnow() - tel_time).total_seconds())
                                        diff_local = abs((datetime.now() - tel_time).total_seconds())
                                        if min(diff_utc, diff_local) <= t_timeout:
                                            is_target_online = True
                                    except Exception:
                                        pass

                            gw_status = mqtt_shared.gateway_statuses.get(target_node.gateway_id, "offline")
                            if gw_status != "online":
                                is_target_online = False

                            if is_target_online:
                                target_current_state = mqtt_shared.node_last_states.get(rule.target_node_id)
                                if target_current_state is None:
                                    if latest_tel is None:
                                        latest_tel = db.query(Telemetry).filter(Telemetry.node_id == rule.target_node_id).order_by(Telemetry.telemetry_id.desc()).first()
                                    target_current_state = "OFF"
                                    if latest_tel and latest_tel.data:
                                        t_data = latest_tel.data
                                        if isinstance(t_data, str):
                                            try:
                                                t_data = json.loads(t_data)
                                            except Exception:
                                                t_data = {}
                                        if isinstance(t_data, dict):
                                            target_current_state = t_data.get("status", "OFF")

                                if str(target_current_state).upper() != str(rule.action).upper():
                                    client.publish(
                                        mqtt_shared.MQTT_COMMAND_TOPIC.format(rule.target_node_id),
                                        json.dumps({"type": "command", "payload": {"device_id": rule.target_node_id, "action": rule.action}})
                                    )
                                    print(f"[Rule Engine] Triggered: {device_id} -> {rule.target_node_id} ({rule.action})")
                                    db.add(SystemLog(
                                        source="RULE",
                                        log_type="ACTION",
                                        message=f"Rule '{rule.name}' turned {rule.action} {rule.target_node_id}"
                                    ))
                                    db.commit()
            elif topic.endswith("/log"):
                gateway_id = topic.split("/")[-2]
                level = data.get("level", "INFO").upper()
                msg_text = data.get("msg", "")
                if level == "WARN" or level == "ERROR":
                    hw_logger.warning(f"[{gateway_id}] {msg_text}")
                else:
                    hw_logger.info(f"[{gateway_id}] {msg_text}")
                if "[OTA-" in msg_text:
                    db.add(SystemLog(
                        source="SYSTEM",
                        log_type=level if level in ("INFO", "WARN", "ERROR", "ACTION") else "INFO",
                        message=f"[{gateway_id}] {msg_text}"
                    ))
                    db.commit()
        finally:
            db.close()
    except Exception as e:
        print(f"[MQTT on_message Error] topic={topic}: {e}")


def start_mqtt():
    while True:
        try:
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
            client.on_connect = on_connect
            client.on_disconnect = on_disconnect
            client.on_message = on_message
            client.reconnect_delay_set(min_delay=2, max_delay=30)
            mqtt_shared.mqtt_client = client

            print(f"[Platform] Connecting to MQTT Broker {mqtt_shared.MQTT_BROKER}:{mqtt_shared.MQTT_PORT}...")
            client.connect(mqtt_shared.MQTT_BROKER, mqtt_shared.MQTT_PORT, 60)
            client.loop_forever(retry_first_connection=True)
        except Exception as e:
            print(f"[Platform] MQTT loop error: {e} -> Retrying in 5s...")
            time.sleep(5)


# =========================================================
# 3. APP INITIALIZATION & LIFESPAN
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


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    seed_default_admin()
    seed_default_developer()
    threading.Thread(target=start_mqtt, daemon=True).start()
    scheduler = BackgroundScheduler()
    scheduler.add_job(check_schedules_and_trigger, 'cron', minute='*')
    scheduler.add_job(monitor_node_health, 'interval', seconds=NODE_MONITOR_INTERVAL)
    scheduler.start()
    yield
    scheduler.shutdown()


CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "https://smart-classroom-platform.vercel.app,http://localhost:5173,http://127.0.0.1:5173"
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
    