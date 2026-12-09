import re
from pydantic import BaseModel, Field, field_validator
from typing import Optional, Dict, Literal
from datetime import datetime

MD5_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")


class RoomCreate(BaseModel):
    room_id: str
    room_name: str


class DeviceConfig(BaseModel):
    device_name: Optional[str] = None
    room_id: Optional[str] = None
    sampling_interval: int = 5
    telemetry_interval: int = 10
    enabled: bool = True
    gpio_config: Optional[Dict[str, int]] = {}


class RuleCreate(BaseModel):
    name: str
    sensor_node_id: str
    sensor_key: str
    condition_operator: str
    condition_value: str
    target_node_id: str
    action: str


class ScheduleCreate(BaseModel):
    room_id: str
    day_of_week: int
    start_time: str  # "HH:MM:SS"
    end_time: str    # "HH:MM:SS"
    subject_code: str
    subject_name: str


# ==========================================
# OTA UPDATE SCHEMAS (Phase 2 & Phase 3)
# ==========================================
class GatewayOtaRequest(BaseModel):
    url: str = Field(..., min_length=10, max_length=512)
    version: Optional[str] = Field(default="", max_length=32)
    md5: Optional[str] = Field(default="", max_length=32)
    force: bool = False

    @field_validator("url")
    @classmethod
    def validate_url(cls, v: str) -> str:
        cleaned = v.strip()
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


class NodeOtaRequest(BaseModel):
    url: str = Field(..., min_length=10, max_length=512)
    version: Optional[str] = Field(default="", max_length=32)
    md5: Optional[str] = Field(default="", max_length=32)
    mode: Literal["auto", "espnow", "http"] = "auto"
    gateway_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("url")
    @classmethod
    def validate_url(cls, v: str) -> str:
        cleaned = v.strip()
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


# ==========================================
# AUTH & USER SCHEMAS
# ==========================================
class LoginRequest(BaseModel):
    username: str
    password: str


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
        