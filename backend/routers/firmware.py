import hashlib
import uuid
from typing import Optional, Literal
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from sqlalchemy.orm import Session
from database import get_db
from models import FirmwareRelease, SystemLog, User
from schemas import FirmwareReleaseResponse
from auth import require_developer, require_ota_operator
import supabase_storage

router = APIRouter(prefix="/firmware", tags=["Firmware Registry"])

MAX_GATEWAY_BIN_BYTES = 3 * 1024 * 1024       # 3.0 MB (ESP32-S3 16M Flash 3MB APP)
MAX_NODE_BIN_BYTES = 1966080                  # 1.9 MB (ESP32 4MB Minimal SPIFFS)
ESP32_IMAGE_MAGIC_BYTE = 0xE9
FORBIDDEN_NAME_TOKENS = (".merged.", "_flashed", "bootloader", "partitions", "boot_app0")


@router.get("/status")
def get_firmware_storage_status(_: User = Depends(require_ota_operator)):
    return {
        "storage_configured": supabase_storage.is_storage_configured(),
        "bucket": supabase_storage.SUPABASE_FIRMWARE_BUCKET,
        "signed_url_ttl": supabase_storage.SUPABASE_SIGNED_URL_TTL,
    }


@router.get("", response_model=list[FirmwareReleaseResponse])
def list_firmware_releases(
    target_type: Optional[Literal["gateway", "node"]] = None,
    device_type: Optional[str] = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_ota_operator),
):
    query = db.query(FirmwareRelease)
    if target_type:
        query = query.filter(FirmwareRelease.target_type == target_type)
    if device_type:
        cleaned_dt = device_type.strip().lower()
        query = query.filter(
            (FirmwareRelease.device_type == cleaned_dt) | (FirmwareRelease.device_type.is_(None))
        )
    return query.order_by(FirmwareRelease.id.desc()).all()


@router.post("/upload", response_model=FirmwareReleaseResponse)
async def upload_firmware_release(
    file: UploadFile = File(...),
    target_type: Literal["gateway", "node"] = Form(...),
    device_type: Optional[str] = Form(default=""),
    version: str = Form(...),
    release_notes: Optional[str] = Form(default=""),
    db: Session = Depends(get_db),
    developer: User = Depends(require_developer),
):
    clean_version = version.strip()
    if not clean_version or len(clean_version) > 32:
        raise HTTPException(status_code=400, detail="Version is required (max 32 characters)")

    clean_device_type = (device_type or "").strip().lower() or None
    if target_type == "gateway":
        clean_device_type = clean_device_type or "gateway_s3"
    elif not clean_device_type:
        raise HTTPException(
            status_code=400,
            detail="device_type is required for node firmware (e.g. multi_sensor, lighting, air_control, occupancy, energy_node)",
        )

    orig_filename = (file.filename or "").strip()
    lower_name = orig_filename.lower()
    if not lower_name.endswith(".bin"):
        raise HTTPException(status_code=400, detail="Only compiled .bin firmware files are supported")

    if any(token in lower_name for token in FORBIDDEN_NAME_TOKENS):
        raise HTTPException(
            status_code=400,
            detail="Invalid OTA binary name. Upload only the application .ino.bin file (not .merged.bin, bootloader, or partitions).",
        )

    file_bytes = await file.read()
    file_size = len(file_bytes)
    if file_size < 4096:
        raise HTTPException(status_code=400, detail="Firmware file is empty or too small to be valid")

    max_size = MAX_GATEWAY_BIN_BYTES if target_type == "gateway" else MAX_NODE_BIN_BYTES
    if file_size > max_size:
        raise HTTPException(
            status_code=400,
            detail=f"Firmware file ({file_size:,} bytes) exceeds maximum partition size ({max_size:,} bytes) for {target_type}",
        )

    if file_bytes[0] != ESP32_IMAGE_MAGIC_BYTE:
        raise HTTPException(
            status_code=400,
            detail="Invalid ESP32 firmware binary (missing 0xE9 image header). Please upload an Export Compiled Binary (.ino.bin).",
        )

    duplicate = (
        db.query(FirmwareRelease)
        .filter(
            FirmwareRelease.target_type == target_type,
            FirmwareRelease.device_type == clean_device_type,
            FirmwareRelease.version == clean_version,
        )
        .first()
    )
    if duplicate:
        raise HTTPException(
            status_code=409,
            detail=f"Firmware version '{clean_version}' for {target_type}/{clean_device_type} already exists",
        )

    md5_hex = hashlib.md5(file_bytes).hexdigest()
    prefix_dir = "gw" if target_type == "gateway" else "nd"
    storage_path = f"{prefix_dir}/{uuid.uuid4().hex[:10]}.bin"

    supabase_storage.upload_firmware_bytes(storage_path, file_bytes)

    release = FirmwareRelease(
        target_type=target_type,
        device_type=clean_device_type,
        version=clean_version,
        filename=orig_filename,
        storage_path=storage_path,
        file_size=file_size,
        md5=md5_hex,
        release_notes=(release_notes or "").strip() or None,
        uploaded_by=developer.username,
    )
    db.add(release)
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="INFO",
            message=(
                f"Developer '{developer.username}' uploaded firmware {target_type}/{clean_device_type} "
                f"v{clean_version} ({file_size:,}B, MD5:{md5_hex[:8]}...)"
            ),
        )
    )
    db.commit()
    db.refresh(release)
    return release


@router.delete("/{release_id}")
def delete_firmware_release(
    release_id: int,
    db: Session = Depends(get_db),
    developer: User = Depends(require_developer),
):
    release = db.query(FirmwareRelease).filter(FirmwareRelease.id == release_id).first()
    if not release:
        raise HTTPException(status_code=404, detail="Firmware release not found")

    supabase_storage.delete_firmware_object(release.storage_path)

    label = f"{release.target_type}/{release.device_type or 'generic'} v{release.version}"
    db.delete(release)
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="WARN",
            message=f"Developer '{developer.username}' deleted firmware release {label}",
        )
    )
    db.commit()
    return {"message": f"Deleted firmware release {label}"}
