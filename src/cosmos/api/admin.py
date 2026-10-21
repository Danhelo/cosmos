"""Admin endpoints: storage stats and user management."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select

from cosmos.api.uploads import disk_usage
from cosmos.auth import AdminUser, SettingsDep, revoke_access, utcnow
from cosmos.db import DbSession
from cosmos.models import Blob, Run, User

router = APIRouter(prefix="/api/admin", tags=["admin"])

GROWTH_WINDOW_DAYS = 30
PER_RUN_LIMIT = 500


class UserPatch(BaseModel):
    role: Literal["viewer", "uploader", "admin"] | None = None
    disabled: bool | None = None


def _user_json(user: User) -> dict:
    return {
        "id": user.id,
        "login": user.login,
        "name": user.name,
        "avatar_url": user.avatar_url,
        "role": user.role,
        "disabled": user.disabled,
        "created_at": user.created_at,
        "access_checked_at": user.access_checked_at,
    }


def projected_months_to_warn(used: int, total: int, warn_pct: float, bytes_per_month: int) -> float | None:
    """Months until the disk reaches `warn_pct` at the recent growth rate; None when not growing."""
    remaining = total * warn_pct / 100 - used
    if remaining <= 0:
        return 0.0
    if bytes_per_month <= 0:
        return None
    return round(remaining / bytes_per_month, 1)


@router.get("/stats")
def stats(_: AdminUser, db: DbSession, settings: SettingsDep) -> dict:
    stored = Blob.storage_key.is_not(None)
    blobs_bytes = db.scalar(select(func.coalesce(func.sum(Blob.size), 0)).where(stored))
    since = utcnow() - timedelta(days=GROWTH_WINDOW_DAYS)
    growth = db.scalar(select(func.coalesce(func.sum(Blob.size), 0)).where(stored, Blob.created_at >= since))
    runs = db.scalar(select(func.count()).select_from(Run).where(Run.deleted_at.is_(None)))
    per_run = db.execute(
        select(Run.slug, Run.bytes)
        .where(Run.deleted_at.is_(None))
        .order_by(Run.bytes.desc(), Run.id.desc())
        .limit(PER_RUN_LIMIT)
    )
    disk = disk_usage(settings.blob_dir)
    return {
        "runs": runs,
        "blobs_bytes": int(blobs_bytes or 0),
        "disk": disk.as_dict(),
        "warn_pct": settings.disk_warn_pct,
        "refuse_pct": settings.disk_refuse_pct,
        "projected_months_to_warn": projected_months_to_warn(
            disk.used, disk.total, settings.disk_warn_pct, int(growth or 0) * 30 // GROWTH_WINDOW_DAYS
        ),
        "per_run": [{"slug": slug, "bytes": size} for slug, size in per_run],
    }


@router.get("/users")
def list_users(_: AdminUser, db: DbSession) -> dict:
    return {"items": [_user_json(u) for u in db.scalars(select(User).order_by(User.login))]}


@router.patch("/users/{user_id}")
def patch_user(user_id: int, body: UserPatch, admin: AdminUser, db: DbSession) -> dict:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "user not found")
    if user.id == admin.id and (body.disabled or (body.role is not None and body.role != "admin")):
        raise HTTPException(400, "admins cannot demote or disable themselves")
    if body.role is not None:
        user.role = body.role
    if body.disabled is not None:
        user.disabled = body.disabled
        if body.disabled:
            revoke_access(db, user)
    db.commit()
    return _user_json(user)
