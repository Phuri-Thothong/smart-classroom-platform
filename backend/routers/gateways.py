import json
import time
from datetime import datetime
from typing import Literal, List
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import Gateway, Node, Room, Telemetry, AutomationRule, SystemLog, User, FirmwareRelease
from schemas import (
    GatewayOtaRequest,
    GatewayUpdate,
    GatewayWifiUpdateRequest,
    GatewayNodeBrief,
    GatewayDetailResponse,
)
from auth import get_current_user, require_admin, require_ota_operator
import mqtt_shared
import supabase_storage

router = APIRouter(prefix="/gateways", tags=["Gateways"])

NODE_TIMEOUT_MIN_GRACE = 90


def _is_node_online(node: Node, gw_online: bool) -> bool:
    if node.status == "rejected":
        return False

    is_virtual = bool(node.gateway_id and node.node_id.startswith(f"{node.gateway_id}-"))
    last_seen = mqtt_shared.node_last_seen.get(node.node_id)
    if last_seen is None:
        return gw_online if is_virtual else False

    caps = node.capabilities if isinstance(node.capabilities, dict) else {}
    raw_interval = caps.get("telemetry_interval")
    try:
        tel_interval = int(raw_interval) if raw_interval is not None else mqtt_shared.get_default_telemetry_interval(node.device_type)
    except (TypeError, ValueError):
        tel_interval = mqtt_shared.get_default_telemetry_interval(node.device_type)

    timeout_sec = max(NODE_TIMEOUT_MIN_GRACE, tel_interval * 3)

    if isinstance(last_seen, (int, float)):
        return (time.time() - last_seen) <= timeout_sec
    if isinstance(last_seen, datetime):
        now_dt = datetime.now(last_seen.tzinfo) if last_seen.tzinfo else datetime.utcnow()
        return abs((now_dt - last_seen).total_seconds()) <= timeout_sec
    return False


@router.get("/status")
def get_gateway_status(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    from_nodes = {gw_id for (gw_id,) in db.query(Node.gateway_id).distinct().all() if gw_id}
    from_table = {gw_id for (gw_id,) in db.query(Gateway.gateway_id).all() if gw_id}
    all_ids = from_nodes | from_table
    return {gw_id: mqtt_shared.gateway_statuses.get(gw_id, "offline") for gw_id in all_ids} | mqtt_shared.gateway_statuses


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


@router.get("", response_model=List[GatewayDetailResponse])
def list_gateways(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    gw_rows = {g.gateway_id: g for g in db.query(Gateway).all()}
    active_nodes = db.query(Node).filter(Node.status != "rejected").order_by(Node.node_id.asc()).all()

    nodes_by_gw: dict[str, list[Node]] = {}
    for n in active_nodes:
        if n.gateway_id:
            nodes_by_gw.setdefault(n.gateway_id, []).append(n)

    all_gw_ids = set(gw_rows.keys()) | set(nodes_by_gw.keys()) | set(mqtt_shared.gateway_statuses.keys())
    results: list[GatewayDetailResponse] = []

    for gw_id in all_gw_ids:
        gw = gw_rows.get(gw_id)
        gw_status = mqtt_shared.gateway_statuses.get(gw_id, "offline")
        is_gw_online = gw_status == "online"
        attached = nodes_by_gw.get(gw_id, [])

        inferred_room = gw.room_id if gw and gw.room_id else None
        if not inferred_room:
            for n in attached:
                if n.room_id:
                    inferred_room = n.room_id
                    break

        brief_nodes: list[GatewayNodeBrief] = []
        online_count = 0
        virtual_count = 0

        for n in attached:
            is_virtual = n.node_id.startswith(f"{gw_id}-")
            is_online = _is_node_online(n, is_gw_online)
            if is_online:
                online_count += 1
            if is_virtual:
                virtual_count += 1
            brief_nodes.append(
                GatewayNodeBrief(
                    node_id=n.node_id,
                    device_name=n.device_name,
                    device_type=n.device_type,
                    room_id=n.room_id,
                    firmware_version=n.firmware_version,
                    status=n.status,
                    is_online=is_online,
                    is_virtual=is_virtual,
                )
            )

        results.append(
            GatewayDetailResponse(
                gateway_id=gw_id,
                gateway_name=gw.gateway_name if gw else None,
                room_id=inferred_room,
                status=gw_status,
                firmware_version=gw.firmware_version if gw else None,
                partition_slot=gw.partition_slot if gw else None,
                wifi_ssid=gw.wifi_ssid if gw else None,
                wifi_type=gw.wifi_type if gw else None,
                wifi_channel=gw.wifi_channel if gw else None,
                wifi_rssi=gw.wifi_rssi if gw else None,
                ip_address=gw.ip_address if gw else None,
                mac_address=gw.mac_address if gw else None,
                free_heap=gw.free_heap if gw else None,
                free_psram=gw.free_psram if gw else None,
                uptime_sec=gw.uptime_sec if gw else None,
                reset_reason=gw.reset_reason if gw else None,
                cached_node_count=gw.cached_node_count if gw else None,
                last_seen=gw.last_seen if gw else None,
                total_nodes=len(brief_nodes),
                online_nodes=online_count,
                virtual_nodes=virtual_count,
                nodes=brief_nodes,
            )
        )

    results.sort(key=lambda g: (0 if g.status == "online" else 1, g.gateway_id))
    return results


@router.put("/{gateway_id}")
def update_gateway(
    gateway_id: str,
    body: GatewayUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    gw_id = gateway_id.strip()
    if not gw_id:
        raise HTTPException(status_code=400, detail="Invalid gateway_id")

    if body.room_id:
        room = db.query(Room).filter(Room.room_id == body.room_id).first()
        if not room:
            raise HTTPException(status_code=404, detail=f"Room '{body.room_id}' not found")

    gw = db.query(Gateway).filter(Gateway.gateway_id == gw_id).first()
    if not gw:
        gw = Gateway(gateway_id=gw_id)
        db.add(gw)

    if body.gateway_name is not None:
        gw.gateway_name = body.gateway_name
    if body.room_id is not None:
        gw.room_id = body.room_id

    db.add(
        SystemLog(
            source="MANUAL",
            log_type="INFO",
            message=f"Admin '{admin.username}' updated gateway '{gw_id}' (name={gw.gateway_name or '-'}, room={gw.room_id or '-'})",
        )
    )
    db.commit()
    db.refresh(gw)
    return {
        "status": "updated",
        "gateway_id": gw.gateway_id,
        "gateway_name": gw.gateway_name,
        "room_id": gw.room_id,
    }


@router.post("/{gateway_id}/reboot")
def reboot_gateway(
    gateway_id: str,
    db: Session = Depends(get_db),
    operator: User = Depends(require_ota_operator),
):
    gw_id = gateway_id.strip()
    if not gw_id:
        raise HTTPException(status_code=400, detail="Invalid gateway_id")

    if not mqtt_shared.mqtt_client:
        raise HTTPException(status_code=503, detail="MQTT broker is not connected")

    gw_status = mqtt_shared.gateway_statuses.get(gw_id, "offline")
    if gw_status != "online":
        raise HTTPException(status_code=409, detail=f"Gateway '{gw_id}' is currently offline")

    topic = mqtt_shared.MQTT_GATEWAY_COMMAND_TOPIC.format(gw_id)
    payload = {"type": "reboot", "payload": {"gateway_id": gw_id}}
    mqtt_shared.mqtt_client.publish(topic, json.dumps(payload))

    actor_label = operator.role.capitalize()
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="ACTION",
            message=f"{actor_label} '{operator.username}' triggered remote reboot for gateway '{gw_id}'",
        )
    )
    db.commit()
    return {"status": "reboot_sent", "gateway_id": gw_id, "topic": topic}


@router.post("/{gateway_id}/wifi")
def update_gateway_wifi(
    gateway_id: str,
    req: GatewayWifiUpdateRequest,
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

    active_ota = any(
        j.get("status") == "in_progress"
        and (j.get("gateway_id") == gw_id or (j.get("target_type") == "gateway" and j.get("target_id") == gw_id))
        for j in mqtt_shared.ota_jobs.values()
    )
    if active_ota:
        raise HTTPException(status_code=409, detail=f"Gateway '{gw_id}' is busy with an active OTA update")

    topic = mqtt_shared.MQTT_GATEWAY_COMMAND_TOPIC.format(gw_id)
    payload = {
        "type": "wifi_config",
        "payload": {
            "gateway_id": gw_id,
            "wifi_type": req.wifi_type,
            "wifi_ssid": req.wifi_ssid,
            "wifi_pass": req.wifi_pass,
            "eap_identity": req.eap_identity if req.wifi_type == "1" else "",
        },
    }
    mqtt_shared.mqtt_client.publish(topic, json.dumps(payload))

    mode_label = "802.1x" if req.wifi_type == "1" else "Personal"
    db.add(
        SystemLog(
            source="MANUAL",
            log_type="ACTION",
            message=f"Admin '{admin.username}' sent remote Wi-Fi config to '{gw_id}' (SSID: '{req.wifi_ssid}', mode: {mode_label})",
        )
    )
    db.commit()
    return {
        "status": "wifi_config_sent",
        "gateway_id": gw_id,
        "wifi_ssid": req.wifi_ssid,
        "wifi_type": req.wifi_type,
        "topic": topic,
    }


@router.delete("/{gateway_id}")
def delete_gateway(
    gateway_id: str,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    gw_id = gateway_id.strip()
    if not gw_id:
        raise HTTPException(status_code=400, detail="Invalid gateway_id")

    if mqtt_shared.gateway_statuses.get(gw_id) == "online":
        raise HTTPException(
            status_code=409,
            detail=f"Gateway '{gw_id}' is currently online. Disconnect or power it off before deleting.",
        )

    gw = db.query(Gateway).filter(Gateway.gateway_id == gw_id).first()
    linked_by_gw = db.query(Node).filter(Node.gateway_id == gw_id).all()
    virtual_by_prefix = db.query(Node).filter(Node.node_id.startswith(f"{gw_id}-")).all()

    node_map = {n.node_id: n for n in linked_by_gw}
    for n in virtual_by_prefix:
        if n.node_id.startswith(f"{gw_id}-"):
            node_map[n.node_id] = n

    related_nodes = list(node_map.values())
    in_memory = gw_id in mqtt_shared.gateway_statuses

    if not gw and not related_nodes and not in_memory:
        raise HTTPException(status_code=404, detail=f"Gateway '{gw_id}' not found")

    if gw:
        db.delete(gw)

    virtual_nodes = [n for n in related_nodes if n.node_id.startswith(f"{gw_id}-")]
    external_nodes = [n for n in related_nodes if not n.node_id.startswith(f"{gw_id}-")]
    virtual_ids = [n.node_id for n in virtual_nodes]

    # ลบแถวที่อ้างอิงโหนดในตัวออกก่อน เพื่อไม่ให้ติด ForeignKeyViolation กรณี DB เดิมไม่ได้ตั้ง ON DELETE CASCADE
    if virtual_ids:
        db.query(Telemetry).filter(Telemetry.node_id.in_(virtual_ids)).delete(synchronize_session=False)
        db.query(AutomationRule).filter(
            (AutomationRule.sensor_node_id.in_(virtual_ids)) | (AutomationRule.target_node_id.in_(virtual_ids))
        ).delete(synchronize_session=False)
        db.flush()

    deleted_virtual_count = 0
    for n in virtual_nodes:
        mqtt_shared.node_last_seen.pop(n.node_id, None)
        mqtt_shared.node_last_states.pop(n.node_id, None)
        mqtt_shared.node_last_telemetry.pop(n.node_id, None)
        mqtt_shared.node_online_states.pop(n.node_id, None)
        mqtt_shared.dismiss_ota_job("node", n.node_id)
        db.delete(n)
        deleted_virtual_count += 1

    unlinked_count = 0
    for n in external_nodes:
        n.gateway_id = None
        unlinked_count += 1

    mqtt_shared.gateway_statuses.pop(gw_id, None)
    mqtt_shared.dismiss_ota_job("gateway", gw_id)

    # ล้าง retained LWT status บน MQTT Broker เพื่อไม่ให้สถานะ offline เดิมย้อนกลับมาหลังรีสตาร์ต Backend
    if mqtt_shared.mqtt_client:
        status_topic = f"{mqtt_shared.PREFIX}/gateways/{gw_id}/status"
        mqtt_shared.mqtt_client.publish(status_topic, "", retain=True)

    db.add(
        SystemLog(
            source="MANUAL",
            log_type="WARN",
            message=(
                f"Admin '{admin.username}' deleted offline gateway '{gw_id}' "
                f"(deleted {deleted_virtual_count} built-in node(s), unlinked {unlinked_count} external node(s))"
            ),
        )
    )
    db.commit()
    return {
        "status": "deleted",
        "gateway_id": gw_id,
        "deleted_virtual_nodes": deleted_virtual_count,
        "unlinked_nodes": unlinked_count,
    }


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
