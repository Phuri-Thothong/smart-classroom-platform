import json
import time
from typing import Optional

MQTT_BROKER = "broker.hivemq.com"
MQTT_PORT = 1883
PREFIX = "smart-classroom/psu_6610110598"
MQTT_METADATA_TOPIC = f"{PREFIX}/nodes/+/metadata"
MQTT_CONFIG_TOPIC = f"{PREFIX}/nodes/{{}}/config"
MQTT_TELEMETRY_TOPIC = f"{PREFIX}/nodes/+/telemetry"
MQTT_COMMAND_TOPIC = f"{PREFIX}/nodes/{{}}/command"
MQTT_GATEWAY_OTA_TOPIC = f"{PREFIX}/gateways/{{}}/ota"
MQTT_NODE_OTA_TOPIC = f"{PREFIX}/nodes/{{}}/ota"
MQTT_GATEWAY_OTA_PROGRESS_TOPIC = f"{PREFIX}/gateways/+/ota/progress"
MQTT_NODE_OTA_PROGRESS_TOPIC = f"{PREFIX}/nodes/+/ota/progress"
MQTT_GATEWAY_STATUS_TOPIC = f"{PREFIX}/gateways/+/status"
MQTT_GATEWAY_INFO_TOPIC = f"{PREFIX}/gateways/+/info"
MQTT_GATEWAY_COMMAND_TOPIC = f"{PREFIX}/gateways/{{}}/command"

gateway_statuses = {}
# เก็บเวลาล่าสุดที่โหนดส่งสัญญาณเข้ามา แยก Heartbeat ออกจาก DB Storage
node_last_seen = {}
# เก็บสถานะ online/offline ล่าสุดของโหนดสำหรับแจ้งเตือนการเปลี่ยนสถานะใน Health Monitor
node_online_states = {}
# เก็บสถานะล่าสุดของโหนดควบคุม สำหรับทำ Change-of-Value
node_last_states = {}
# เก็บค่าเซนเซอร์ล่าสุดของแต่ละโหนดใน RAM สำหรับแสดงบน KPI Summary Cards
node_last_telemetry = {}
# เก็บสถานะความคืบหน้า OTA แบบ Real-time ใน RAM (key = "gateway:<id>" | "node:<id>")
target_last_triggered = {}     
# {target_node_id: unix_timestamp} สำหรับ Per-Target Cooldown
rule_condition_met_since = {}  
# {rule_id: unix_timestamp} สำหรับ Duration Hold
ota_jobs = {}
mqtt_client = None

OTA_JOB_STALE_TIMEOUT_SEC = 240
OTA_JOB_FINISHED_KEEP_SEC = 180


def get_default_telemetry_interval(device_type: str) -> int:
    if (device_type or "").lower() in ("lighting", "air_control"):
        return 120  # Heartbeat ทุก 2 นาที บันทึก DB เฉพาะตอน ON/OFF เปลี่ยน
    return 300      # 5 นาที สำหรับ energy_node, multi_sensor, occupancy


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


def upsert_ota_job(
    target_type: str,
    target_id: str,
    gateway_id: str,
    stage: str,
    progress: int,
    status: str = "in_progress",
    mode: Optional[str] = None,
    version: Optional[str] = None,
    target_name: Optional[str] = None,
    message: str = "",
) -> dict:
    key = f"{target_type}:{target_id}"
    existing = ota_jobs.get(key, {})
    now = time.time()
    safe_progress = max(0, min(100, int(progress)))

    job = {
        "job_key": key,
        "target_type": target_type,
        "target_id": target_id,
        "target_name": target_name or existing.get("target_name") or target_id,
        "gateway_id": gateway_id or existing.get("gateway_id") or "",
        "stage": stage,
        "progress": safe_progress,
        "status": status,  # "in_progress" | "success" | "error"
        "mode": mode if mode is not None else existing.get("mode", ""),
        "version": version if version is not None else existing.get("version", ""),
        "message": message,
        "started_at": existing.get("started_at", now) if status == "in_progress" and stage != "queued" else now,
        "updated_at": now,
    }
    ota_jobs[key] = job
    return job


def get_active_ota_jobs() -> list[dict]:
    now = time.time()
    result = []
    expired_keys = []

    for key, job in list(ota_jobs.items()):
        age = now - job.get("updated_at", now)
        if job.get("status") == "in_progress":
            if age > OTA_JOB_STALE_TIMEOUT_SEC:
                job["status"] = "error"
                job["stage"] = "timeout"
                job["message"] = "OTA timed out waiting for device response"
                job["updated_at"] = now
            result.append(job)
        else:
            if age <= OTA_JOB_FINISHED_KEEP_SEC:
                result.append(job)
            else:
                expired_keys.append(key)

    for k in expired_keys:
        ota_jobs.pop(k, None)

    result.sort(key=lambda j: j.get("started_at", 0), reverse=True)
    return result


def dismiss_ota_job(target_type: str, target_id: str) -> bool:
    key = f"{target_type}:{target_id}"
    return ota_jobs.pop(key, None) is not None
