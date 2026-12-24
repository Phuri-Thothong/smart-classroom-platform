from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import AutomationRule, ClassSchedule, User
from schemas import RuleCreate, ScheduleCreate
from auth import get_current_user, require_admin
import mqtt_shared

router = APIRouter(prefix="", tags=["Automation"])

def _normalize_rule_conditions(rule: AutomationRule) -> list:
    raw = rule.conditions
    if isinstance(raw, str):
        try:
            import json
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


def _serialize_rule(rule: AutomationRule) -> dict:
    return {
        "rule_id": rule.rule_id,
        "name": rule.name,
        "sensor_node_id": rule.sensor_node_id,
        "sensor_key": rule.sensor_key,
        "condition_operator": rule.condition_operator,
        "condition_value": rule.condition_value,
        "conditions": _normalize_rule_conditions(rule),
        "target_node_id": rule.target_node_id,
        "action": rule.action,
        "duration_sec": rule.duration_sec or 0,
        "cooldown_sec": rule.cooldown_sec or 0,
        "is_active": rule.is_active,
    }


@router.get("/rules")
def get_rules(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    rules = db.query(AutomationRule).order_by(AutomationRule.rule_id.asc()).all()
    return [_serialize_rule(r) for r in rules]


@router.post("/rules")
def create_rule(rule: RuleCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    conditions_payload = [c.model_dump() for c in rule.conditions]
    db_rule = AutomationRule(
        name=rule.name,
        sensor_node_id=rule.sensor_node_id,
        sensor_key=rule.sensor_key,
        condition_operator=rule.condition_operator,
        condition_value=rule.condition_value,
        conditions=conditions_payload,
        target_node_id=rule.target_node_id,
        action=rule.action,
        duration_sec=rule.duration_sec,
        cooldown_sec=rule.cooldown_sec,
    )
    db.add(db_rule)
    db.commit()
    db.refresh(db_rule)
    return _serialize_rule(db_rule)


@router.delete("/rules/{rule_id}")
def delete_rule(rule_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    db.query(AutomationRule).filter(AutomationRule.rule_id == rule_id).delete()
    db.commit()
    mqtt_shared.rule_condition_met_since.pop(rule_id, None)
    return {"status": "success"}


@router.put("/rules/{rule_id}/toggle")
def toggle_rule(rule_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    rule = db.query(AutomationRule).filter(AutomationRule.rule_id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found")
    rule.is_active = not rule.is_active
    db.commit()
    db.refresh(rule)
    if not rule.is_active:
        mqtt_shared.rule_condition_met_since.pop(rule_id, None)
    return _serialize_rule(rule)


@router.get("/schedules")
def get_schedules(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return db.query(ClassSchedule).all()

@router.post("/schedules")
def create_schedule(schedule: ScheduleCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    try:
        st_time = datetime.strptime(schedule.start_time, "%H:%M:%S").time()
        en_time = datetime.strptime(schedule.end_time, "%H:%M:%S").time()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid time format. Use HH:MM:SS")
    overlapping_classes = db.query(ClassSchedule).filter(
        ClassSchedule.room_id == schedule.room_id,
        ClassSchedule.day_of_week == schedule.day_of_week,
        ClassSchedule.start_time < en_time,
        ClassSchedule.end_time > st_time
    ).all()
    if overlapping_classes:
        conflict_details = [
            f"Overlaps with '{cls.subject_code}' ({cls.start_time.strftime('%H:%M')} - {cls.end_time.strftime('%H:%M')})"
            for cls in overlapping_classes
        ]
        raise HTTPException(status_code=400, detail=conflict_details)
    db_schedule = ClassSchedule(
        room_id=schedule.room_id,
        day_of_week=schedule.day_of_week,
        start_time=st_time,
        end_time=en_time,
        subject_code=schedule.subject_code,
        subject_name=schedule.subject_name
    )
    db.add(db_schedule)
    db.commit()
    db.refresh(db_schedule)
    return db_schedule

@router.delete("/schedules/{schedule_id}")
def delete_schedule(schedule_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    db.query(ClassSchedule).filter(ClassSchedule.id == schedule_id).delete()
    db.commit()
    return {"status": "success"}

@router.put("/schedules/{schedule_id}")
def update_schedule(schedule_id: int, schedule: ScheduleCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    try:
        st_time = datetime.strptime(schedule.start_time, "%H:%M:%S").time()
        en_time = datetime.strptime(schedule.end_time, "%H:%M:%S").time()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid time format. Use HH:MM:SS")
    overlapping_classes = db.query(ClassSchedule).filter(
        ClassSchedule.room_id == schedule.room_id,
        ClassSchedule.day_of_week == schedule.day_of_week,
        ClassSchedule.start_time < en_time,
        ClassSchedule.end_time > st_time,
        ClassSchedule.id != schedule_id
    ).all()
    if overlapping_classes:
        conflict_details = [
            f"Overlaps with '{cls.subject_code}' ({cls.start_time.strftime('%H:%M')} - {cls.end_time.strftime('%H:%M')})"
            for cls in overlapping_classes
        ]
        raise HTTPException(status_code=400, detail=conflict_details)
    db_sched = db.query(ClassSchedule).filter(ClassSchedule.id == schedule_id).first()
    if not db_sched:
        raise HTTPException(status_code=404, detail="Schedule not found")
    db_sched.room_id = schedule.room_id
    db_sched.day_of_week = schedule.day_of_week
    db_sched.start_time = st_time
    db_sched.end_time = en_time
    db_sched.subject_code = schedule.subject_code
    db_sched.subject_name = schedule.subject_name
    db.commit()
    db.refresh(db_sched)
    return db_sched
