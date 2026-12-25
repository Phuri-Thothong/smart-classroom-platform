from datetime import datetime, timedelta, timezone
import holidays as py_holidays
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import AutomationRule, ClassSchedule, Holiday, SystemLog, User
from schemas import RuleCreate, ScheduleCreate, HolidayCreate
from auth import get_current_user, require_admin
import mqtt_shared

BANGKOK_TZ = timezone(timedelta(hours=7))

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


@router.get("/holidays")
def get_holidays(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return db.query(Holiday).order_by(Holiday.start_date.asc(), Holiday.id.asc()).all()


@router.post("/holidays")
def create_holiday(payload: HolidayCreate, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    row = Holiday(
        start_date=payload.start_date,
        end_date=payload.end_date,
        name=payload.name,
        room_id=payload.room_id,
    )
    db.add(row)
    db.add(SystemLog(
        source="MANUAL",
        log_type="INFO",
        message=f"Admin '{admin.username}' added holiday '{payload.name}' ({payload.start_date} to {payload.end_date})",
    ))
    db.commit()
    db.refresh(row)
    return row


@router.delete("/holidays/{holiday_id}")
def delete_holiday(holiday_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    row = db.query(Holiday).filter(Holiday.id == holiday_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Holiday not found")
    name = row.name
    db.delete(row)
    db.add(SystemLog(
        source="MANUAL",
        log_type="INFO",
        message=f"Admin '{admin.username}' deleted holiday '{name}'",
    ))
    db.commit()
    return {"status": "success"}


@router.post("/holidays/sync-th")
def sync_thai_holidays(
    year: int = None,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    target_year = year or datetime.now(BANGKOK_TZ).year
    if target_year < 2020 or target_year > 2100:
        raise HTTPException(status_code=400, detail="Invalid year")

    th_holidays = py_holidays.country_holidays("TH", years=target_year)
    existing = db.query(Holiday).filter(Holiday.room_id.is_(None)).all()
    existing_keys = {(h.start_date, h.end_date) for h in existing}

    added_count = 0
    for h_date, h_name in sorted(th_holidays.items()):
        if (h_date, h_date) in existing_keys:
            continue
        db.add(Holiday(
            start_date=h_date,
            end_date=h_date,
            name=str(h_name),
            room_id=None,
        ))
        existing_keys.add((h_date, h_date))
        added_count += 1

    if added_count > 0:
        db.add(SystemLog(
            source="MANUAL",
            log_type="INFO",
            message=f"Admin '{admin.username}' synced {added_count} Thailand public holidays for {target_year}",
        ))
    db.commit()
    return {"status": "success", "year": target_year, "added": added_count}
