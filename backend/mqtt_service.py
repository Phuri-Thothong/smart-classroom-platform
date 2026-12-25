import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone
import paho.mqtt.client as mqtt
from dotenv import load_dotenv
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from database import SessionLocal
from models import AutomationRule, ClassSchedule, Gateway, Holiday, Node, Room, Telemetry, SystemLog
import mqtt_shared

load_dotenv()

NODE_TIMEOUT_MIN_GRACE = int(os.getenv("NODE_TIMEOUT_MIN_GRACE", 45))
AUTO_CONFIG_SYNC_COOLDOWN = int(os.getenv("AUTO_CONFIG_SYNC_COOLDOWN", 60))
PRE_COOL_MINUTES = int(os.getenv("PRE_COOL_MINUTES", 15))
SCHEDULE_GRACE_MINUTES = int(os.getenv("SCHEDULE_GRACE_MINUTES", 10))
BANGKOK_TZ = timezone(timedelta(hours=7))

hw_logger = logging.getLogger("HardwareGateway")
last_config_sync_at = {}


def _safe_int(val):
    if val is None or val == "":
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def sync_approved_node_config(client, node: Node, gateway_id: str, db: Session):
    """ส่ง Config กลับไปยัง External Node ที่ Approve แล้วอัตโนมัติ (พร้อม Cooldown)"""
    now_ts = time.time()
    last_sync = last_config_sync_at.get(node.node_id, 0)
    if now_ts - last_sync < AUTO_CONFIG_SYNC_COOLDOWN:
        return

    caps = mqtt_shared.parse_capabilities(node.capabilities)
    default_tel = mqtt_shared.get_default_telemetry_interval(node.device_type)
    config_data = {
        "device_id": node.node_id,
        "config_version": 1,
        "sampling_interval": caps.get("sampling_interval", 5),
        "telemetry_interval": caps.get("telemetry_interval", default_tel),
        "enabled": True,
        "gpio_config": caps.get("gpio_config", {}),
    }
    if caps.get("sensor_tuning"):
        config_data["sensor_tuning"] = caps["sensor_tuning"]

    topic = mqtt_shared.MQTT_CONFIG_TOPIC.format(node.node_id)
    client.publish(topic, json.dumps({"type": "config", "payload": config_data}))
    last_config_sync_at[node.node_id] = now_ts
    print(f"[Platform] Auto-synced config to approved node {node.node_id} via {gateway_id}")
    db.add(SystemLog(
        source="SYSTEM",
        log_type="INFO",
        message=f"Auto-synced config to {node.node_id} via {gateway_id}",
    ))
    db.commit()


# =========================================================
# TOPIC HANDLERS
# =========================================================
def _handle_gateway_status(topic: str, payload: str, retain: bool):
    try:
        gateway_id = topic.split("/")[-2]
        if not payload.strip():
            mqtt_shared.gateway_statuses.pop(gateway_id, None)
            return

        new_status = json.loads(payload).get("status", "offline")
        old_status = mqtt_shared.gateway_statuses.get(gateway_id)
        mqtt_shared.gateway_statuses[gateway_id] = new_status

        if old_status != new_status and not retain:
            db = SessionLocal()
            try:
                log_type = "INFO" if new_status == "online" else "ERROR"
                db.add(SystemLog(
                    source="SYSTEM",
                    log_type=log_type,
                    message=f"Gateway {gateway_id} is now {new_status.upper()}",
                ))
                if new_status == "online":
                    gw = db.query(Gateway).filter(Gateway.gateway_id == gateway_id).first()
                    if gw:
                        gw.last_seen = datetime.now(BANGKOK_TZ)
                db.commit()
            finally:
                db.close()
    except Exception as e:
        print(f"[MQTT Gateway Status Error] topic={topic}: {e}")


def _handle_gateway_info(topic: str, payload: str):
    """รับข้อมูลสุขภาพและเครือข่ายของ Gateway จาก Topic .../gateways/{id}/info"""
    try:
        data = json.loads(payload)
        gateway_id = (data.get("gateway_id") or topic.split("/")[-2] or "").strip()
        if not gateway_id:
            return

        mqtt_shared.gateway_statuses[gateway_id] = "online"

        db = SessionLocal()
        try:
            gw = db.query(Gateway).filter(Gateway.gateway_id == gateway_id).first()
            if not gw:
                gw = Gateway(gateway_id=gateway_id)
                db.add(gw)

            # ตั้งค่า room_id อัตโนมัติเฉพาะเมื่อยังไม่ได้กำหนด (ไม่เขียนทับห้องที่ Admin ย้ายผ่านเว็บ)
            incoming_room = (data.get("room_id") or "").strip() or None
            if incoming_room and not gw.room_id:
                if not db.query(Room).filter(Room.room_id == incoming_room).first():
                    db.add(Room(room_id=incoming_room, room_name=f"Room {incoming_room}"))
                    db.flush()
                gw.room_id = incoming_room

            if data.get("firmware_version") is not None:
                gw.firmware_version = str(data.get("firmware_version")).strip() or gw.firmware_version
            if data.get("partition_slot") is not None:
                gw.partition_slot = str(data.get("partition_slot")).strip() or gw.partition_slot
            if data.get("wifi_ssid") is not None:
                gw.wifi_ssid = str(data.get("wifi_ssid")).strip()
            if data.get("wifi_type") is not None:
                gw.wifi_type = str(data.get("wifi_type")).strip()

            ch = _safe_int(data.get("wifi_channel"))
            if ch is not None:
                gw.wifi_channel = ch
            rssi = _safe_int(data.get("wifi_rssi"))
            if rssi is not None:
                gw.wifi_rssi = rssi
            if data.get("ip_address") is not None:
                gw.ip_address = str(data.get("ip_address")).strip()
            if data.get("mac_address") is not None:
                gw.mac_address = str(data.get("mac_address")).strip()

            heap = _safe_int(data.get("free_heap"))
            if heap is not None:
                gw.free_heap = heap
            psram = _safe_int(data.get("free_psram"))
            if psram is not None:
                gw.free_psram = psram
            uptime = _safe_int(data.get("uptime_sec"))
            if uptime is not None:
                gw.uptime_sec = uptime
            if data.get("reset_reason") is not None:
                gw.reset_reason = str(data.get("reset_reason")).strip()
            cached = _safe_int(data.get("cached_node_count"))
            if cached is not None:
                gw.cached_node_count = cached

            gw.last_seen = datetime.now(BANGKOK_TZ)
            db.commit()
        finally:
            db.close()
    except Exception as e:
        print(f"[MQTT Gateway Info Error] topic={topic}: {e}")


def _handle_ota_progress(topic: str, payload: str):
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


def _handle_metadata(client, data: dict, db: Session):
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
            status="pending",
        ))
        db.add(SystemLog(
            source="SYSTEM",
            log_type="INFO",
            message=f"New device {device_id} detected via {new_gateway_id}",
        ))
        db.commit()
    else:
        node.gateway_id = new_gateway_id
        node.device_type = data.get("device_type", node.device_type)
        if data.get("firmware_version"):
            node.firmware_version = data.get("firmware_version")
        if incoming_caps:
            node.capabilities = incoming_caps
            flag_modified(node, "capabilities")
        db.add(SystemLog(
            source="SYSTEM",
            log_type="INFO",
            message=f"Node {device_id} reported from Gateway {new_gateway_id} with updated config.",
        ))
        db.commit()

        if node.status == "approved":
            mqtt_shared.node_last_seen[device_id] = datetime.utcnow()
            mqtt_shared.node_online_states[device_id] = True

            # Auto-Sync Config เฉพาะ External Node (Built-in Node จะส่ง incoming_caps มาเอง)
            is_builtin_node = bool(incoming_caps) or (new_gateway_id and device_id.startswith(f"{new_gateway_id}-"))
            if not is_builtin_node:
                sync_approved_node_config(client, node, new_gateway_id, db)


def _get_rule_conditions(rule: AutomationRule) -> list:
    raw = rule.conditions
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = None
    if isinstance(raw, list) and len(raw) > 0:
        return raw
    if rule.sensor_node_id and rule.sensor_key:
        return [{
            "sensor_node_id": rule.sensor_node_id,
            "sensor_key": rule.sensor_key,
            "condition_operator": rule.condition_operator,
            "condition_value": rule.condition_value,
        }]
    return []


def _check_single_condition(val, operator: str, thres) -> bool:
    try:
        if isinstance(val, bool):
            val_str = "TRUE" if val else "FALSE"
            thres_str = str(thres).strip().upper()
            if operator == "==":
                return val_str == thres_str
            if operator == "!=":
                return val_str != thres_str
            return False

        if operator == "==":
            try:
                return float(val) == float(thres)
            except (ValueError, TypeError):
                return str(val).strip().upper() == str(thres).strip().upper()

        val_f = float(val)
        thres_f = float(thres)
        if operator == ">":
            return val_f > thres_f
        if operator == ">=":
            return val_f >= thres_f
        if operator == "<":
            return val_f < thres_f
        if operator == "<=":
            return val_f <= thres_f
        if operator == "!=":
            return val_f != thres_f
    except (ValueError, TypeError):
        return False
    return False


def _is_timestamp_fresh(ts_val, timeout_sec: float) -> bool:
    if not ts_val:
        return False
    try:
        if isinstance(ts_val, str):
            tel_time = datetime.fromisoformat(ts_val.replace("Z", "+00:00"))
        else:
            tel_time = ts_val
        if tel_time.tzinfo is not None:
            tel_time = tel_time.astimezone(timezone.utc).replace(tzinfo=None)
        diff_utc = abs((datetime.utcnow() - tel_time).total_seconds())
        diff_local = abs((datetime.now() - tel_time).total_seconds())
        return min(diff_utc, diff_local) <= timeout_sec
    except Exception:
        return False


def _get_fresh_sensor_values(node_id: str, current_device_id: str, current_values: dict, db: Session, cache: dict):
    """ดึงค่า Telemetry ล่าสุดที่ยังไม่หมดอายุของโหนดสำหรับประเมินเงื่อนไขร่วม AND"""
    if node_id == current_device_id:
        return current_values
    if node_id in cache:
        return cache[node_id]

    sensor_node = db.query(Node).filter(Node.node_id == node_id).first()
    if not sensor_node or sensor_node.status in ("pending", "rejected"):
        cache[node_id] = None
        return None

    s_caps = mqtt_shared.parse_capabilities(sensor_node.capabilities)
    s_default_tel = mqtt_shared.get_default_telemetry_interval(sensor_node.device_type)
    s_tel_interval = s_caps.get("telemetry_interval", s_default_tel)
    s_timeout = max(NODE_TIMEOUT_MIN_GRACE, s_tel_interval * 3)

    # 1. เช็กจาก RAM ก่อน (เร็วที่สุดและสดที่สุด)
    last_seen = mqtt_shared.node_last_seen.get(node_id)
    cached_tel = mqtt_shared.node_last_telemetry.get(node_id)
    if last_seen and isinstance(cached_tel, dict):
        if abs((datetime.utcnow() - last_seen).total_seconds()) <= s_timeout:
            cache[node_id] = cached_tel
            return cached_tel

    # 2. Fallback อ่านแถวล่าสุดจาก DB กรณีเพิ่งรีสตาร์ต Backend
    latest_tel = (
        db.query(Telemetry)
        .filter(Telemetry.node_id == node_id)
        .order_by(Telemetry.telemetry_id.desc())
        .first()
    )
    if latest_tel and _is_timestamp_fresh(latest_tel.timestamp, s_timeout):
        t_data = latest_tel.data
        if isinstance(t_data, str):
            try:
                t_data = json.loads(t_data)
            except Exception:
                t_data = None
        if isinstance(t_data, dict):
            cache[node_id] = t_data
            return t_data

    cache[node_id] = None
    return None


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
    return t_md >= s_md or t_md <= e_md


def _is_ac_protected_by_schedule(db: Session, room_id: str) -> tuple[bool, str]:
    """
    ตรวจว่าแอร์ในห้องนี้อยู่ในช่วงคุ้มครองจากตารางเรียนหรือไม่:
    1) ช่วงเปิดแอร์ล่วงหน้า + เผื่อเริ่มเรียนสาย: [start - pre_cool, min(end, start + grace))
    2) ช่วงพักสั้นระหว่างคาบติดกัน: [prev_end, next_start) เมื่อช่องว่าง <= max(60s, pre_cool)
    """
    if not room_id:
        return False, ""

    now = datetime.now(BANGKOK_TZ)
    today = now.date()
    candidate_holidays = db.query(Holiday).filter(
        (Holiday.room_id.is_(None)) | (Holiday.room_id == room_id),
    ).all()
    if any(_holiday_matches_date(h, today) for h in candidate_holidays):
        return False, ""

    room = db.query(Room).filter(Room.room_id == room_id).first()
    if room and room.schedule_enabled is False:
        return False, ""
    current_day = (now.isoweekday() % 7) + 1
    current_secs = now.hour * 3600 + now.minute * 60 + now.second

    todays_classes = (
        db.query(ClassSchedule)
        .filter(
            ClassSchedule.room_id == room_id,
            ClassSchedule.day_of_week == current_day,
        )
        .order_by(ClassSchedule.start_time.asc())
        .all()
    )
    if not todays_classes:
        return False, ""

    pre_cool_min = (
        room.pre_cool_minutes
        if (room and room.pre_cool_minutes is not None)
        else PRE_COOL_MINUTES
    )
    pre_cool_secs = max(0, int(pre_cool_min)) * 60
    grace_secs = max(0, int(SCHEDULE_GRACE_MINUTES)) * 60

    # 1. ช่วง Pre-cool ก่อนเริ่มเรียน + เผื่อเริ่มเรียนสาย (Grace Period)
    for cls in todays_classes:
        start_secs = cls.start_time.hour * 3600 + cls.start_time.minute * 60 + cls.start_time.second
        end_secs = cls.end_time.hour * 3600 + cls.end_time.minute * 60 + cls.end_time.second
        window_start = max(0, start_secs - pre_cool_secs)
        window_end = min(end_secs, start_secs + grace_secs)
        if window_start <= current_secs < window_end:
            return True, f"Pre-cool/Grace window for {cls.subject_code}"

    # 2. ช่วงพักสั้นระหว่างคาบเรียนติดกัน (Back-to-Back Break)
    short_break_limit = max(60, pre_cool_secs)
    for idx in range(len(todays_classes) - 1):
        prev_cls = todays_classes[idx]
        next_cls = todays_classes[idx + 1]
        prev_end = prev_cls.end_time.hour * 3600 + prev_cls.end_time.minute * 60 + prev_cls.end_time.second
        next_start = next_cls.start_time.hour * 3600 + next_cls.start_time.minute * 60 + next_cls.start_time.second
        gap_secs = next_start - prev_end
        if 0 <= gap_secs <= short_break_limit and prev_end <= current_secs < next_start:
            return True, f"Short break before {next_cls.subject_code}"

    return False, ""


def _evaluate_single_rule(client, rule: AutomationRule, db: Session, sensor_value_cache: dict,
                          dispatched_targets: dict, trigger_device_id: str = None, trigger_values: dict = None):
    conditions = _get_rule_conditions(rule)
    if not conditions:
        return

    now_ts = time.time()
    all_matched = True
    for cond in conditions:
        c_node_id = cond.get("sensor_node_id")
        c_key = cond.get("sensor_key")
        c_op = cond.get("condition_operator")
        c_val = cond.get("condition_value")
        if not (c_node_id and c_key and c_op):
            all_matched = False
            break

        cond_values = _get_fresh_sensor_values(c_node_id, trigger_device_id, trigger_values, db, sensor_value_cache)
        if not isinstance(cond_values, dict) or c_key not in cond_values:
            all_matched = False
            break

        if not _check_single_condition(cond_values[c_key], c_op, c_val):
            all_matched = False
            break

    if not all_matched:
        mqtt_shared.rule_condition_met_since.pop(rule.rule_id, None)
        return

    # 1. ตรวจ Duration Hold (เงื่อนไขต้องเป็นจริงต่อเนื่องครบเวลา)
    duration_sec = int(rule.duration_sec or 0)
    if duration_sec > 0:
        met_since = mqtt_shared.rule_condition_met_since.get(rule.rule_id)
        if met_since is None:
            mqtt_shared.rule_condition_met_since[rule.rule_id] = now_ts
            return
        if (now_ts - met_since) < duration_sec:
            return

    target_node = db.query(Node).filter(Node.node_id == rule.target_node_id).first()
    if not target_node or target_node.status == "pending":
        return

    t_caps = mqtt_shared.parse_capabilities(target_node.capabilities)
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
        latest_tel = (
            db.query(Telemetry)
            .filter(Telemetry.node_id == rule.target_node_id)
            .order_by(Telemetry.telemetry_id.desc())
            .first()
        )
        if latest_tel and _is_timestamp_fresh(latest_tel.timestamp, t_timeout):
            is_target_online = True

    gw_status = mqtt_shared.gateway_statuses.get(target_node.gateway_id, "offline")
    if gw_status != "online":
        is_target_online = False

    if not is_target_online:
        return

    target_current_state = dispatched_targets.get(rule.target_node_id)
    if target_current_state is None:
        target_current_state = mqtt_shared.node_last_states.get(rule.target_node_id)
    if target_current_state is None:
        if latest_tel is None:
            latest_tel = (
                db.query(Telemetry)
                .filter(Telemetry.node_id == rule.target_node_id)
                .order_by(Telemetry.telemetry_id.desc())
                .first()
            )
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

    desired_action = str(rule.action).upper()
    if str(target_current_state).upper() == desired_action:
        mqtt_shared.rule_condition_met_since.pop(rule.rule_id, None)
        return

    # 2. Schedule-Aware Guard: ระงับการสั่งปิดแอร์ชั่วคราวระหว่าง Pre-cool / Grace / พักเปลี่ยนคาบสั้น
    if desired_action == "OFF" and (target_node.device_type or "").lower() == "air_control" and target_node.room_id:
        is_protected, _ = _is_ac_protected_by_schedule(db, target_node.room_id)
        if is_protected:
            # คง rule_id ไว้ในคิวเพื่อให้ตัวเช็กทุก 10 วินาทีกลับมาสั่งปิดทันทีหลังพ้นช่วงคุ้มครอง (เช่น กรณียกคลาส)
            mqtt_shared.rule_condition_met_since.setdefault(rule.rule_id, now_ts)
            return

    # 3. ตรวจ Per-Target Cooldown (นับระยะพักรายอุปกรณ์ปลายทาง)
    cooldown_sec = int(rule.cooldown_sec or 0)
    if cooldown_sec > 0:
        last_trig = mqtt_shared.target_last_triggered.get(rule.target_node_id, 0)
        if (now_ts - last_trig) < cooldown_sec:
            # คง rule_id ไว้ในคิวเพื่อให้สั่งงานต่ออัตโนมัติทันทีที่ครบ Cooldown หากเงื่อนไขยังเป็นจริงอยู่
            mqtt_shared.rule_condition_met_since.setdefault(rule.rule_id, now_ts)
            return

    client.publish(
        mqtt_shared.MQTT_COMMAND_TOPIC.format(rule.target_node_id),
        json.dumps({"type": "command", "payload": {"device_id": rule.target_node_id, "action": desired_action}}),
    )
    dispatched_targets[rule.target_node_id] = desired_action
    mqtt_shared.target_last_triggered[rule.target_node_id] = now_ts
    mqtt_shared.rule_condition_met_since.pop(rule.rule_id, None)

    print(f"[Rule Engine] Triggered ({len(conditions)} cond): {rule.name} -> {rule.target_node_id} ({desired_action})")
    db.add(SystemLog(
        source="RULE",
        log_type="ACTION",
        message=f"Rule '{rule.name}' turned {desired_action} {rule.target_node_id}",
    ))
    db.commit()


def _evaluate_rules(client, device_id: str, sensor_values: dict, db: Session):
    if not isinstance(sensor_values, dict):
        return

    active_rules = db.query(AutomationRule).filter(
        AutomationRule.is_active == True,
    ).order_by(AutomationRule.rule_id.asc()).all()

    sensor_value_cache = {}
    dispatched_targets = {}

    for rule in active_rules:
        conditions = _get_rule_conditions(rule)
        if not conditions:
            continue
        if not any(c.get("sensor_node_id") == device_id for c in conditions):
            continue
        _evaluate_single_rule(client, rule, db, sensor_value_cache, dispatched_targets, device_id, sensor_values)


def check_pending_duration_rules():
    """รันโดย APScheduler ทุก 10 วินาที เพื่อสั่งงานกฎที่ครบเวลา Duration Hold แล้ว"""
    if not mqtt_shared.mqtt_client or not mqtt_shared.rule_condition_met_since:
        return

    pending_ids = list(mqtt_shared.rule_condition_met_since.keys())
    db = SessionLocal()
    try:
        rules = db.query(AutomationRule).filter(
            AutomationRule.is_active == True,
            AutomationRule.rule_id.in_(pending_ids),
        ).order_by(AutomationRule.rule_id.asc()).all()

        sensor_value_cache = {}
        dispatched_targets = {}
        for rule in rules:
            _evaluate_single_rule(mqtt_shared.mqtt_client, rule, db, sensor_value_cache, dispatched_targets)
    except Exception as e:
        print(f"[Duration Rule Check Error] {e}")
    finally:
        db.close()


def _handle_telemetry(client, data: dict, db: Session):
    device_id = data.get("device_id")
    node = db.query(Node).filter(Node.node_id == device_id).first()
    if node and node.status == "rejected":
        return
    if not node:
        client.publish(
            mqtt_shared.MQTT_COMMAND_TOPIC.format(device_id),
            json.dumps({"type": "command", "payload": {"device_id": device_id, "action": "RESET"}}),
        )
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
    _evaluate_rules(client, device_id, sensor_values, db)


def _handle_gateway_log(topic: str, data: dict, db: Session):
    gateway_id = topic.split("/")[-2]
    level = data.get("level", "INFO").upper()
    msg_text = data.get("msg", "")
    if level in ("WARN", "ERROR"):
        hw_logger.warning(f"[{gateway_id}] {msg_text}")
    else:
        hw_logger.info(f"[{gateway_id}] {msg_text}")

    if any(tag in msg_text for tag in ("[OTA-", "[GW-CMD]", "[WIFI-")):
        db.add(SystemLog(
            source="SYSTEM",
            log_type=level if level in ("INFO", "WARN", "ERROR", "ACTION") else "INFO",
            message=f"[{gateway_id}] {msg_text}",
        ))
        db.commit()


# =========================================================
# MQTT CALLBACKS & RUNNER
# =========================================================
def on_connect(client, userdata, flags, reason_code, properties):
    if reason_code == 0:
        print("[Platform] Connected to MQTT Broker: Success")
        client.subscribe([
            (mqtt_shared.MQTT_METADATA_TOPIC, 0),
            (mqtt_shared.MQTT_TELEMETRY_TOPIC, 0),
            (mqtt_shared.MQTT_GATEWAY_STATUS_TOPIC, 0),
            (mqtt_shared.MQTT_GATEWAY_INFO_TOPIC, 0),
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
        _handle_gateway_status(topic, payload, msg.retain)
        return

    if "/gateways/" in topic and topic.endswith("/info"):
        _handle_gateway_info(topic, payload)
        return

    if topic.endswith("/ota/progress"):
        _handle_ota_progress(topic, payload)
        return

    try:
        data = json.loads(payload)
        db = SessionLocal()
        try:
            if topic.endswith("/metadata"):
                _handle_metadata(client, data, db)
            elif topic.endswith("/telemetry"):
                _handle_telemetry(client, data, db)
            elif topic.endswith("/log"):
                _handle_gateway_log(topic, data, db)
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
            