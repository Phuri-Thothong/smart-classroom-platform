import os
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from database import get_db
from models import Room, Node, User, SystemLog
from schemas import RoomCreate, RoomUpdate
from auth import get_current_user, require_admin

router = APIRouter(prefix="/rooms", tags=["Rooms"])
DEFAULT_PRE_COOL_MINUTES = int(os.getenv("PRE_COOL_MINUTES", 15))


@router.get("")
def get_rooms(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return db.query(Room).all()


@router.post("")
def create_room(room: RoomCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    if db.query(Room).filter(Room.room_id == room.room_id).first():
        raise HTTPException(status_code=400, detail="Room ID already exists")
    pre_cool = room.pre_cool_minutes if room.pre_cool_minutes is not None else DEFAULT_PRE_COOL_MINUTES
    new_room = Room(
        room_id=room.room_id,
        room_name=room.room_name,
        pre_cool_minutes=pre_cool,
    )
    db.add(new_room)
    db.commit()
    db.refresh(new_room)
    return new_room


@router.put("/{room_id}")
def update_room(
    room_id: str,
    payload: RoomUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    room = db.query(Room).filter(Room.room_id == room_id).first()
    if not room:
        raise HTTPException(status_code=404, detail="Room not found")

    if payload.room_name is not None:
        cleaned_name = payload.room_name.strip()
        if cleaned_name:
            room.room_name = cleaned_name

    if payload.pre_cool_minutes is not None:
        room.pre_cool_minutes = payload.pre_cool_minutes
        db.add(SystemLog(
            source="MANUAL",
            log_type="INFO",
            message=f"Admin '{admin.username}' set pre-cool time for room {room_id} to {payload.pre_cool_minutes} min",
        ))

    if payload.schedule_enabled is not None:
        room.schedule_enabled = payload.schedule_enabled
        state_text = "RESUMED" if payload.schedule_enabled else "PAUSED"
        db.add(SystemLog(
            source="MANUAL",
            log_type="INFO",
            message=f"Admin '{admin.username}' {state_text} class schedule for room {room_id}",
        ))

    db.commit()
    db.refresh(room)
    return room


@router.delete("/{room_id}")
def delete_room(room_id: str, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    room = db.query(Room).filter(Room.room_id == room_id).first()
    if not room:
        raise HTTPException(status_code=404, detail="Room not found")
    db.query(Node).filter(Node.room_id == room_id).update({"room_id": None})
    db.delete(room)
    db.commit()
    return {"message": "Deleted"}
