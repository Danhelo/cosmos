"""Site admin endpoints: storage stats (per project too) and user management."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from cosmos.api.uploads import disk_usage
from cosmos.auth import SettingsDep, SiteAdmin, revoke_access, utcnow
from cosmos.db import DbSession
from cosmos.models import Blob, Job, Project, ProjectMember, Run, User
from cosmos.projects import effective_quota, holds_listed_login, is_site_admin, project_counts, usage_bytes

router = APIRouter(prefix="/api/admin", tags=["admin"])

GROWTH_WINDOW_DAYS = 30
PER_RUN_LIMIT = 500


class UserPatch(BaseModel):
    role: Literal["user", "site_admin"] | None = None
    disabled: bool | None = None


def _user_json(user: User, site_admin: bool, memberships: list[dict]) -> dict:
    return {
        "id": user.id,
        "login": user.login,
        "name": user.name,
        "avatar_url": user.avatar_url,
        "role": "site_admin" if site_admin else "user",
        "disabled": user.disabled,
        "created_at": user.created_at,
        "access_checked_at": user.access_checked_at,
        "projects": memberships,
    }


def _memberships(db: DbSession, user_ids: list[int]) -> dict[int, list[dict]]:
    rows = db.execute(
        select(ProjectMember.user_id, Project.slug, ProjectMember.role, ProjectMember.source)
        .join(Project, Project.id == ProjectMember.project_id)
        .where(ProjectMember.user_id.in_(user_ids), Project.deleted_at.is_(None))
        .order_by(Project.slug)
    )
    found: dict[int, list[dict]] = {}
    for user_id, slug, role, source in rows:
        found.setdefault(user_id, []).append({"slug": slug, "role": role, "source": source})
    return found


def projected_months_to_warn(used: int, total: int, warn_pct: float, bytes_per_month: int) -> float | None:
    """Months until the disk reaches `warn_pct` at the recent growth rate; None when not growing."""
    remaining = total * warn_pct / 100 - used
    if remaining <= 0:
        return 0.0
    if bytes_per_month <= 0:
        return None
    return round(remaining / bytes_per_month, 1)


def queue_stats(db: Session) -> dict:
    """The job queue at a glance: a dead or stuck worker shows as queued jobs growing old."""
    now = utcnow()
    queued, oldest = db.execute(
        select(func.count(), func.min(Job.created_at)).where(
            Job.status == "queued", or_(Job.run_after.is_(None), Job.run_after <= func.now())
        )
    ).one()
    running = db.scalar(select(func.count()).select_from(Job).where(Job.status == "running"))
    failed = db.scalar(
        select(func.count())
        .select_from(Job)
        .where(Job.status == "failed", Job.finished_at >= now - timedelta(days=1))
    )
    finished = db.scalar(select(func.max(Job.finished_at)).where(Job.status == "done"))
    return {
        "queued": int(queued or 0),
        "oldest_queued_seconds": round((now - oldest).total_seconds()) if oldest is not None else None,
        "running": int(running or 0),
        "failed_last_day": int(failed or 0),
        "last_done_at": finished,
    }


@router.get("/stats")
def stats(_: SiteAdmin, db: DbSession, settings: SettingsDep) -> dict:
    stored = Blob.storage_key.is_not(None)
    blobs_bytes = db.scalar(select(func.coalesce(func.sum(Blob.size), 0)).where(stored))
    since = utcnow() - timedelta(days=GROWTH_WINDOW_DAYS)
    growth = db.scalar(select(func.coalesce(func.sum(Blob.size), 0)).where(stored, Blob.created_at >= since))
    live = Run.deleted_at.is_(None), Run.project.has(Project.deleted_at.is_(None))
    runs = db.scalar(select(func.count()).select_from(Run).where(*live))
    per_run = db.execute(
        select(Run.slug, Run.name, Project.slug, Run.bytes)
        .join(Project, Project.id == Run.project_id)
        .where(*live)
        .order_by(Run.bytes.desc(), Run.id.desc())
        .limit(PER_RUN_LIMIT)
    )
    projects = list(db.scalars(select(Project).where(Project.deleted_at.is_(None)).order_by(Project.slug)))
    ids = [p.id for p in projects]
    usage = usage_bytes(db, ids)
    counts = project_counts(db, ids)
    members = dict(
        db.execute(
            select(ProjectMember.project_id, func.count())
            .where(ProjectMember.project_id.in_(ids))
            .group_by(ProjectMember.project_id)
        ).all()
    )
    disk = disk_usage(settings.blob_dir)
    return {
        "queue": queue_stats(db),
        "runs": runs,
        "blobs_bytes": int(blobs_bytes or 0),
        "disk": disk.as_dict(),
        "warn_pct": settings.disk_warn_pct,
        "refuse_pct": settings.disk_refuse_pct,
        "projected_months_to_warn": projected_months_to_warn(
            disk.used, disk.total, settings.disk_warn_pct, int(growth or 0) * 30 // GROWTH_WINDOW_DAYS
        ),
        "per_run": [
            {"slug": slug, "name": name, "project": project, "bytes": size}
            for slug, name, project, size in per_run
        ],
        "per_project": [
            {
                "slug": p.slug,
                "name": p.name,
                "bytes": usage.get(p.id, 0),
                "runs": counts.get(p.id, (0, None))[0],
                "members": members.get(p.id, 0),
                "last_run_at": counts.get(p.id, (0, None))[1],
                "quota_bytes": effective_quota(settings, p),
            }
            for p in projects
        ],
    }


@router.get("/users")
def list_users(_: SiteAdmin, db: DbSession, settings: SettingsDep) -> dict:
    users = list(db.scalars(select(User).order_by(User.login)))
    memberships = _memberships(db, [u.id for u in users])
    return {"items": [_user_json(u, is_site_admin(settings, u), memberships.get(u.id, [])) for u in users]}


@router.patch("/users/{user_id}")
def patch_user(user_id: int, body: UserPatch, admin: SiteAdmin, db: DbSession, settings: SettingsDep) -> dict:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "user not found")
    if user.id == admin.user.id and (body.disabled or body.role == "user"):
        raise HTTPException(400, "site admins cannot demote or disable themselves")
    if body.role is not None:
        if body.role == "user" and holds_listed_login(db, user, settings.admin_login_entries):
            raise HTTPException(400, f"{user.login} is a site admin through COSMOS_ADMIN_LOGINS")
        user.role = body.role
    if body.disabled is not None:
        user.disabled = body.disabled
        if body.disabled:
            revoke_access(db, user)
    db.commit()
    memberships = _memberships(db, [user.id])
    return _user_json(user, is_site_admin(settings, user), memberships.get(user.id, []))
