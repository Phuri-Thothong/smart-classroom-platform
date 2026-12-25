from sqlalchemy import Column, Integer, String, Float, Boolean, ForeignKey, Time, Date, JSON, DateTime
from sqlalchemy.sql import func
from database import Base

class Room(Base):
    __tablename__ = "rooms"
    
    room_id = Column(String, primary_key=True, index=True)
    room_name = Column(String, nullable=False)
    pre_cool_minutes = Column(Integer, default=15, nullable=False)
    schedule_enabled = Column(Boolean, default=True, nullable=False)

class Holiday(Base):
    __tablename__ = "holidays"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    start_date = Column(Date, nullable=False, index=True)
    end_date = Column(Date, nullable=False, index=True)
    name = Column(String, nullable=False)
    name_th = Column(String, nullable=True)
    name_en = Column(String, nullable=True)
    is_recurring = Column(Boolean, default=False, nullable=False)
    room_id = Column(String, ForeignKey("rooms.room_id", ondelete="CASCADE"), nullable=True)  # NULL = ทุกห้อง

class Gateway(Base):
    __tablename__ = "gateways"

    gateway_id = Column(String, primary_key=True, index=True)
    room_id = Column(String, ForeignKey("rooms.room_id", ondelete="SET NULL"), nullable=True)
    gateway_name = Column(String, nullable=True)
    firmware_version = Column(String, nullable=True)
    partition_slot = Column(String, nullable=True)      # 'app0' | 'app1'
    wifi_ssid = Column(String, nullable=True)
    wifi_type = Column(String, nullable=True)           # '0' (Personal) | '1' (802.1x)
    wifi_channel = Column(Integer, nullable=True)
    wifi_rssi = Column(Integer, nullable=True)
    ip_address = Column(String, nullable=True)
    mac_address = Column(String, nullable=True)
    free_heap = Column(Integer, nullable=True)
    free_psram = Column(Integer, nullable=True)
    uptime_sec = Column(Integer, nullable=True)
    reset_reason = Column(String, nullable=True)
    cached_node_count = Column(Integer, default=0)
    last_seen = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class Node(Base):
    __tablename__ = "nodes"
    
    node_id = Column(String, primary_key=True, index=True)
    room_id = Column(String, ForeignKey("rooms.room_id", ondelete="SET NULL"), nullable=True)
    gateway_id = Column(String)
    device_type = Column(String)
    device_name = Column(String)
    firmware_version = Column(String)
    status = Column(String, default="pending")
    capabilities = Column(JSON) 
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class Telemetry(Base):
    __tablename__ = "telemetry"
    
    telemetry_id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    node_id = Column(String, ForeignKey("nodes.node_id", ondelete="CASCADE"), nullable=False)
    timestamp = Column(String)
    data = Column(JSON)

# ==========================================
# AUTOMATION & SCHEDULE TABLES
# ==========================================
class AutomationRule(Base):
    __tablename__ = "automation_rules"
    rule_id = Column(Integer, primary_key=True, index=True)
    name = Column(String)
    sensor_node_id = Column(String)
    sensor_key = Column(String)
    condition_operator = Column(String)
    condition_value = Column(String)
    conditions = Column(JSON, nullable=True)  # List[{sensor_node_id, sensor_key, condition_operator, condition_value}]
    target_node_id = Column(String)
    action = Column(String)
    duration_sec = Column(Integer, default=0)
    cooldown_sec = Column(Integer, default=0)
    is_active = Column(Boolean, default=True)


class ClassSchedule(Base):
    __tablename__ = "class_schedules"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    room_id = Column(String, ForeignKey("rooms.room_id", ondelete="CASCADE"), nullable=False)
    day_of_week = Column(Integer, nullable=False) # 1=Sun, 2=Mon, 3=Tue, ... 7=Sat
    start_time = Column(Time, nullable=False)
    end_time = Column(Time, nullable=False)
    subject_code = Column(String)
    subject_name = Column(String)

class SystemLog(Base):
    __tablename__ = "system_logs"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    timestamp = Column(DateTime(timezone=True), server_default=func.now())
    source = Column(String)  # 'PLATFORM', 'SCHEDULE', 'RULE', 'MANUAL', 'GATEWAY'
    log_type = Column(String) # 'INFO', 'ACTION', 'WARN', 'ERROR'
    message = Column(String)

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    username = Column(String, unique=True, index=True, nullable=False)
    full_name = Column(String, nullable=True)
    hashed_password = Column(String, nullable=False)
    role = Column(String, default="viewer", nullable=False)  # 'admin' | 'viewer'
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class FirmwareRelease(Base):
    __tablename__ = "firmware_releases"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    target_type = Column(String, nullable=False, index=True)  # 'gateway' | 'node'
    device_type = Column(String, nullable=True, index=True)   # 'gateway_s3' | 'multi_sensor' | ...
    version = Column(String, nullable=False)
    filename = Column(String, nullable=False)
    storage_path = Column(String, unique=True, nullable=False)
    file_size = Column(Integer, nullable=False)
    md5 = Column(String, nullable=False)
    release_notes = Column(String, nullable=True)
    uploaded_by = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    