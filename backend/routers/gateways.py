import json
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import Node, SystemLog, User, FirmwareRelease
from schemas import GatewayOtaRequest
from auth import get_current_user, require_ota_operator
import mqtt_shared
import supabase_storage

router = APIRouter(prefix="/gateways", tags=["Gateways"])


@router.get("/status")
def get_gateway_status(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    active = db.query(Node.gateway_id).distinct().all()
    return {gw_id: mqtt_shared.gateway_statuses.get(gw_id, "offline") for (gw_id,) in active if gw_id} | mqtt_shared.gateway_statuses


@router.get("/ota/progress")
def get_ota_progress(_: User = Depends(get_current_user)):
    return {"jobs": mqtt_shared.get_active_ota_jobs()}


@router.delete("/ota/progress/{target_type}/{target_id}")
def clear_ota_progress(
    target_type: Literal["gateway", "node"],
    target_id: str,
    _: User = Depends(require_ota_operator),
):
    mqtt_shared.dismiss_ota_job(target_type, target_id.strip())
    return {"status": "dismissed"}


@router.post("/{gateway_id}/ota")
def trigger_gateway_ota(
    gateway_id: str,
    req: GatewayOtaRequest,
    db: Session = Depends(get_db),
    operator: User = Depends(require_ota_operator),
):
    gw_id = gateway_id.strip()
    if not gw_id:
        raise HTTPException(status_code=400, detail="Invalid gateway_id")

    if req.firmware_id is None and operator.role != "developer":
        raise HTTPException(
            status_code=403,
            detail="Only Developer role can trigger OTA via Custom URL. Please select a verified release from the Firmware Registry.",
        )

    if not mqtt_shared.mqtt_client:
        raise HTTPException(status_code=503, detail="MQTT broker is not connected")

    gw_status = mqtt_shared.gateway_statuses.get(gw_id, "offline")
    if gw_status != "online":
        raise HTTPException(status_code=409, detail=f"Gateway '{gw_id}' is currently offline")

    resolved_url = req.url or ""
    resolved_version = req.version or ""
    resolved_md5 = req.md5 or ""
    source_mode = "custom_url"

    if req.firmware_id is not None:
        release = db.query(FirmwareRelease).filter(FirmwareRelease.id == req.firmware_id).first()
        if not release:
            raise HTTPException(status_code=404, detail="Firmware release not found")
        if release.target_type != "gateway":
            raise HTTPException(status_code=400, detail="Selected firmware release is not for a Gateway")

        resolved_url = supabase_storage.create_signed_download_url(release.storage_path)
        resolved_version = release.version
        resolved_md5 = release.md5
        source_mode = "registry"

    payload = {
        "gateway_id": gw_id,
        "url": resolved_url,
        "version": resolved_version,
        "md5": resolved_md5,
        "force": req.force,
    }
    topic = mqtt_shared.MQTT_GATEWAY_OTA_TOPIC.format(gw_id)
    mqtt_shared.mqtt_client.publish(topic, json.dumps({"type": "ota", "payload": payload}))

    job = mqtt_shared.upsert_ota_job(
        target_type="gateway",
        target_id=gw_id,
        gateway_id=gw_id,
        stage="queued",
        progress=0,
        status="in_progress",
        mode="http",
        version=resolved_version,
        target_name=gw_id,
    )

    ver_label = resolved_version or "latest"
    src_note = f"registry #{req.firmware_id}" if source_mode == "registry" else "custom URL"
    actor_label = operator.role.capitalize()
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="ACTION",
            message=f"{actor_label} '{operator.username}' triggered Gateway OTA for {gw_id} (target: {ver_label}, source: {src_note})",
        )
    )
    db.commit()

    return {
        "status": "queued",
        "target_type": "gateway",
        "source": source_mode,
        "firmware_id": req.firmware_id,
        "gateway_id": gw_id,
        "version": resolved_version,
        "md5": resolved_md5,
        "topic": topic,
        "job": job,
    }
