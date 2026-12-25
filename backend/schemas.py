import re
from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Optional, Dict, List, Literal
from datetime import datetime, date

MD5_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")


class RoomCreate(BaseModel):
    room_id: str
    room_name: str
    pre_cool_minutes: Optional[int] = Field(default=15, ge=0, le=60)


class RoomUpdate(BaseModel):
    room_name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    pre_cool_minutes: Optional[int] = Field(default=None, ge=0, le=60)
    schedule_enabled: Optional[bool] = None


class HolidayCreate(BaseModel):
    start_date: date
    end_date: date
    name: str = Field(..., min_length=1, max_length=150)
    name_th: Optional[str] = Field(default=None, max_length=150)
    name_en: Optional[str] = Field(default=None, max_length=150)
    is_recurring: bool = False
    room_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("name")
    @classmethod
    def clean_holiday_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Holiday name cannot be empty")
        return cleaned

    @model_validator(mode="after")
    def validate_date_range(self):
        if self.end_date < self.start_date:
            raise ValueError("End date must be on or after start date")
        if self.room_id is not None:
            self.room_id = self.room_id.strip() or None
        if self.name_th is not None:
            self.name_th = self.name_th.strip() or None
        if self.name_en is not None:
            self.name_en = self.name_en.strip() or None
        return self
    

# ==========================================
# GATEWAY MANAGEMENT SCHEMAS
# ==========================================
class GatewayUpdate(BaseModel):
    gateway_name: Optional[str] = Field(default=None, max_length=100)
    room_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("gateway_name", "room_id")
    @classmethod
    def clean_optional_str(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class GatewayWifiUpdateRequest(BaseModel):
    wifi_type: Literal["0", "1"] = "0"
    wifi_ssid: str = Field(..., min_length=1, max_length=64)
    wifi_pass: str = Field(default="", max_length=128)
    eap_identity: Optional[str] = Field(default="", max_length=128)

    @field_validator("wifi_ssid")
    @classmethod
    def validate_ssid(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Wi-Fi SSID cannot be empty")
        return cleaned

    @field_validator("eap_identity")
    @classmethod
    def clean_identity(cls, v: Optional[str]) -> str:
        return (v or "").strip()

    @model_validator(mode="after")
    def validate_enterprise_fields(self):
        if self.wifi_type == "1":
            if not self.eap_identity:
                raise ValueError("Username / Identity (eap_identity) is required for Enterprise (802.1x) Wi-Fi")
            if not self.wifi_pass:
                raise ValueError("Password is required for Enterprise (802.1x) Wi-Fi")
        return self
    

class GatewayNodeBrief(BaseModel):
    node_id: str
    device_name: Optional[str] = None
    device_type: Optional[str] = None
    room_id: Optional[str] = None
    firmware_version: Optional[str] = None
    status: str
    is_online: bool
    is_virtual: bool


class GatewayDetailResponse(BaseModel):
    gateway_id: str
    gateway_name: Optional[str] = None
    room_id: Optional[str] = None
    status: str  # "online" | "offline"
    firmware_version: Optional[str] = None
    partition_slot: Optional[str] = None
    wifi_ssid: Optional[str] = None
    wifi_type: Optional[str] = None
    wifi_channel: Optional[int] = None
    wifi_rssi: Optional[int] = None
    ip_address: Optional[str] = None
    mac_address: Optional[str] = None
    free_heap: Optional[int] = None
    free_psram: Optional[int] = None
    uptime_sec: Optional[int] = None
    reset_reason: Optional[str] = None
    cached_node_count: Optional[int] = None
    last_seen: Optional[datetime] = None
    total_nodes: int = 0
    online_nodes: int = 0
    virtual_nodes: int = 0
    nodes: List[GatewayNodeBrief] = Field(default_factory=list)


class SensorTuningConfig(BaseModel):
    lux_delta_threshold: int = Field(default=20, ge=1, le=2000)
    lux_cooldown_sec: int = Field(default=5, ge=1, le=300)
    temp_offset: float = Field(default=0.0, ge=-10.0, le=10.0)
    hum_offset: float = Field(default=0.0, ge=-20.0, le=20.0)
    vacancy_hold_sec: int = Field(default=0, ge=0, le=600)


class RadarTuningConfig(BaseModel):
    max_move_gate: int = Field(default=5, ge=2, le=8)
    max_still_gate: int = Field(default=5, ge=2, le=8)
    absence_delay_sec: int = Field(default=30, ge=0, le=600)
    move_threshold: List[int] = Field(
        default_factory=lambda: [100, 100, 40, 40, 40, 40, 30, 30, 30],
        min_length=9,
        max_length=9,
    )
    still_threshold: List[int] = Field(
        default_factory=lambda: [100, 100, 40, 40, 40, 40, 30, 30, 30],
        min_length=9,
        max_length=9,
    )

    @field_validator("move_threshold", "still_threshold")
    @classmethod
    def validate_gate_thresholds(cls, v: List[int]) -> List[int]:
        if len(v) != 9:
            raise ValueError("Threshold list must contain exactly 9 gates (RG 0-8)")
        return [max(0, min(100, int(x))) for x in v]


class DeviceConfig(BaseModel):
    device_name: Optional[str] = None
    room_id: Optional[str] = None
    sampling_interval: int = 5
    telemetry_interval: int = 10
    enabled: bool = True
    gpio_config: Optional[Dict[str, int]] = {}
    sensor_tuning: Optional[SensorTuningConfig] = None
    radar_tuning: Optional[RadarTuningConfig] = None
    apply_radar_tuning: bool = False


class RuleCondition(BaseModel):
    sensor_node_id: str = Field(..., min_length=1, max_length=100)
    sensor_key: str = Field(..., min_length=1, max_length=64)
    condition_operator: Literal[">", ">=", "<", "<=", "==", "!="]
    condition_value: str = Field(..., min_length=1, max_length=64)

    @field_validator("sensor_node_id", "sensor_key", "condition_value")
    @classmethod
    def clean_condition_str(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Condition field cannot be empty")
        return cleaned


class RuleCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=150)
    sensor_node_id: Optional[str] = None
    sensor_key: Optional[str] = None
    condition_operator: Optional[Literal[">", ">=", "<", "<=", "==", "!="]] = None
    condition_value: Optional[str] = None
    conditions: Optional[List[RuleCondition]] = None
    target_node_id: str = Field(..., min_length=1, max_length=100)
    action: Literal["ON", "OFF"]
    duration_sec: int = Field(default=0, ge=0, le=3600)
    cooldown_sec: int = Field(default=0, ge=0, le=3600)

    @field_validator("name", "target_node_id")
    @classmethod
    def clean_required_str(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Field cannot be empty")
        return cleaned

    @model_validator(mode="after")
    def normalize_conditions(self):
        if self.conditions and len(self.conditions) > 0:
            if len(self.conditions) > 5:
                raise ValueError("Maximum 5 AND conditions are allowed per rule")
            primary = self.conditions[0]
            self.sensor_node_id = primary.sensor_node_id
            self.sensor_key = primary.sensor_key
            self.condition_operator = primary.condition_operator
            self.condition_value = primary.condition_value
        else:
            if not (
                self.sensor_node_id
                and self.sensor_key
                and self.condition_operator
                and self.condition_value is not None
                and str(self.condition_value).strip()
            ):
                raise ValueError("At least one condition must be provided")
            primary = RuleCondition(
                sensor_node_id=self.sensor_node_id,
                sensor_key=self.sensor_key,
                condition_operator=self.condition_operator,
                condition_value=str(self.condition_value),
            )
            self.conditions = [primary]
            self.sensor_node_id = primary.sensor_node_id
            self.sensor_key = primary.sensor_key
            self.condition_operator = primary.condition_operator
            self.condition_value = primary.condition_value
        return self


class ScheduleCreate(BaseModel):
    room_id: str
    day_of_week: int
    start_time: str  # "HH:MM:SS"
    end_time: str    # "HH:MM:SS"
    subject_code: str
    subject_name: str


# ==========================================
# OTA UPDATE & FIRMWARE REGISTRY SCHEMAS
# ==========================================
class FirmwareReleaseResponse(BaseModel):
    id: int
    target_type: str
    device_type: Optional[str] = None
    version: str
    filename: str
    file_size: int
    md5: str
    release_notes: Optional[str] = None
    uploaded_by: str
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class GatewayOtaRequest(BaseModel):
    firmware_id: Optional[int] = Field(default=None, gt=0)
    url: Optional[str] = Field(default=None, max_length=1024)
    version: Optional[str] = Field(default="", max_length=32)
    md5: Optional[str] = Field(default="", max_length=32)
    force: bool = False

    @field_validator("url")
    @classmethod
    def validate_url(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            return None
        if not (cleaned.startswith("http://") or cleaned.startswith("https://")):
            raise ValueError("Firmware URL must start with http:// or https://")
        return cleaned

    @field_validator("version")
    @classmethod
    def clean_version(cls, v: Optional[str]) -> str:
        return (v or "").strip()

    @field_validator("md5")
    @classmethod
    def validate_md5(cls, v: Optional[str]) -> str:
        cleaned = (v or "").strip().lower()
        if cleaned and not MD5_PATTERN.match(cleaned):
            raise ValueError("MD5 must be a 32-character hexadecimal string")
        return cleaned

    @model_validator(mode="after")
    def require_source(self):
        if self.firmware_id is None and not self.url:
            raise ValueError("Either firmware_id or url must be provided")
        return self


class NodeOtaRequest(BaseModel):
    firmware_id: Optional[int] = Field(default=None, gt=0)
    url: Optional[str] = Field(default=None, max_length=1024)
    version: Optional[str] = Field(default="", max_length=32)
    md5: Optional[str] = Field(default="", max_length=32)
    mode: Literal["auto", "espnow", "http"] = "auto"
    gateway_id: Optional[str] = Field(default=None, max_length=64)
    force: bool = False

    @field_validator("url")
    @classmethod
    def validate_url(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            return None
        if not (cleaned.startswith("http://") or cleaned.startswith("https://")):
            raise ValueError("Firmware URL must start with http:// or https://")
        return cleaned

    @field_validator("version")
    @classmethod
    def clean_version(cls, v: Optional[str]) -> str:
        return (v or "").strip()

    @field_validator("md5")
    @classmethod
    def validate_md5(cls, v: Optional[str]) -> str:
        cleaned = (v or "").strip().lower()
        if cleaned and not MD5_PATTERN.match(cleaned):
            raise ValueError("MD5 must be a 32-character hexadecimal string")
        return cleaned

    @field_validator("gateway_id")
    @classmethod
    def clean_gateway_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @model_validator(mode="after")
    def require_source(self):
        if self.firmware_id is None and not self.url:
            raise ValueError("Either firmware_id or url must be provided")
        return self


# ==========================================
# AUTH & USER SCHEMAS
# ==========================================
class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=72)
    new_password: str = Field(..., min_length=6, max_length=72)


class UserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=50)
    password: str = Field(..., min_length=6, max_length=72)
    full_name: Optional[str] = ""
    role: Literal["admin", "viewer"] = "viewer"


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    role: Optional[Literal["admin", "viewer"]] = None
    is_active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=6, max_length=72)


class UserResponse(BaseModel):
    id: int
    username: str
    full_name: Optional[str] = None
    role: str
    is_active: bool
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True
        