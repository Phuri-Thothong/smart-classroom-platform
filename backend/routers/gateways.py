import json
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import Node, SystemLog, User
from schemas import GatewayOtaRequest
from auth import get_current_user, require_admin
import mqtt_shared

router = APIRouter(prefix="/gateways", tags=["Gateways"])


@router.get("/status")
def get_gateway_status(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    active = db.query(Node.gateway_id).distinct().all()
    return {gw_id: mqtt_shared.gateway_statuses.get(gw_id, "offline") for (gw_id,) in active if gw_id} | mqtt_shared.gateway_statuses


@router.post("/{gateway_id}/ota")
def trigger_gateway_ota(
    gateway_id: str,
    req: GatewayOtaRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    gw_id = gateway_id.strip()
    if not gw_id:
        raise HTTPException(status_code=400, detail="Invalid gateway_id")

    if not mqtt_shared.mqtt_client:
        raise HTTPException(status_code=503, detail="MQTT broker is not connected")

    gw_status = mqtt_shared.gateway_statuses.get(gw_id, "offline")
    if gw_status != "online":
        raise HTTPException(status_code=409, detail=f"Gateway '{gw_id}' is currently offline")

    payload = {
        "gateway_id": gw_id,
        "url": req.url,
        "version": req.version,
        "md5": req.md5,
        "force": req.force,
    }
    topic = mqtt_shared.MQTT_GATEWAY_OTA_TOPIC.format(gw_id)
    mqtt_shared.mqtt_client.publish(topic, json.dumps({"type": "ota", "payload": payload}))

    ver_label = req.version or "latest"
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="ACTION",
            message=f"Admin '{admin.username}' triggered Gateway OTA for {gw_id} (target: {ver_label})",
        )
    )
    db.commit()

    return {
        "status": "queued",
        "target_type": "gateway",
        "gateway_id": gw_id,
        "topic": topic,
        "payload": payload,
    }
