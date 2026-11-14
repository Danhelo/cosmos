"""Notifications (docs/specs/08-researcher-ux.md "Notifications"): the bell, `/inbox` and preferences.

A user sees their notifications about projects they can open now (a bound token: its project only), of the
kinds they want on the web. The sources are in `cosmos.notifications`.
"""

from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, or_, select, update

from cosmos import notifications
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.auth import utcnow
from cosmos.models import NOTIFICATION_KINDS, Notification
from cosmos.projects import Caller

router = APIRouter(tags=["notifications"])

Kind = Literal[
    "mention", "reply", "run_ready", "regression", "feedback_status", "highlight_confirmed", "saved_search"
]
EMAIL_PATTERN = r"^[^\s@]+@[^\s@]+\.[^\s@]+$"


class ReadBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[int] | None = Field(None, max_length=500)
    all: bool = False


class PrefItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Kind
    web: bool | None = None
    email: bool | None = None


class PrefsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str | None = Field(None, max_length=254)
    """Where emails go; "" forgets the address. Left out: unchanged."""
    items: list[PrefItem] = Field(default_factory=list, max_length=len(NOTIFICATION_KINDS))


def visible(caller: Caller):
    """Notifications about projects the caller can open now, or about none (not for a bound token)."""
    opened = Notification.project_id.in_(caller.project_ids)
    if caller.token_project_id is not None:
        return opened
    return or_(opened, Notification.project_id.is_(None))


@router.get("/api/notifications")
def list_notifications(
    caller: CallerDep,
    db: DbSession,
    unread: bool = False,
    kind: Kind | None = None,
    limit: int = Query(30, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> dict:
    """Newest first: `items`, `total` (matching the filters) and `unread` (the bell's count). A mention or a
    reply whose thread is veiled for the caller now comes without `body` and `excerpt` (spec 15 §4.12)."""
    kinds = notifications.web_kinds(db, caller.user.id)
    where = [Notification.user_id == caller.user.id, Notification.kind.in_(kinds), visible(caller)]
    if unread:
        where.append(Notification.read_at.is_(None))
    if kind is not None:
        where.append(Notification.kind == kind)
    total = db.scalar(select(func.count(Notification.id)).where(*where))
    rows = db.scalars(
        select(Notification)
        .where(*where)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    slug = {pid: o.project.slug for pid, o in caller.opened.items()}
    held = notifications.held_text(db, caller, rows)
    return {
        "items": [
            notifications.notification_json(row, slug.get(row.project_id), held=row.id in held)
            for row in rows
        ],
        "total": total or 0,
        "unread": notifications.unread_count(db, caller.user.id, kinds, visible(caller)),
    }


@router.post("/api/notifications/read")
def mark_read(body: ReadBody, caller: CallerDep, db: DbSession) -> dict:
    """Mark `ids` (or `all`) of the caller's visible notifications read (about projects they can open, of kinds
    they want on the web); returns the new unread count."""
    if not body.all and not body.ids:
        raise HTTPException(400, 'pass {"ids": [...]} or {"all": true}')
    kinds = notifications.web_kinds(db, caller.user.id)
    # only what the caller can see: a kind they get by email alone stays unread, so its email still goes out
    where = [
        Notification.user_id == caller.user.id,
        Notification.read_at.is_(None),
        Notification.kind.in_(kinds),
        visible(caller),
    ]
    if not body.all:
        where.append(Notification.id.in_(body.ids or []))
    db.execute(update(Notification).where(and_(*where)).values(read_at=utcnow()))
    db.commit()
    return {"unread": notifications.unread_count(db, caller.user.id, kinds, visible(caller))}


@router.get("/api/notifications/prefs")
def get_prefs(caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """For every kind whether it shows on the web and is emailed; `email_available` is false when the server
    sends no email (COSMOS_SMTP_URL and COSMOS_MAIL_FROM unset). Not for a token bound to a project: they
    cover every project, and hold the account's email address."""
    caller.require_account("read notification settings")
    return notifications.prefs_json(db, settings, caller.user)


@router.put("/api/notifications/prefs")
def put_prefs(body: PrefsBody, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Change the address emails go to and any (kind, channel) choice; what is left out stays as it is. A
    token bound to a project cannot: these settings cover every project."""
    caller.require_account("change notification settings")
    if body.email is not None:
        address = body.email.strip()
        if address and not re.fullmatch(EMAIL_PATTERN, address):
            raise HTTPException(422, f"{address!r} is not an email address")
        caller.user.email = address or None
        caller.user.email_chosen = True
    for item in body.items:
        for channel in ("web", "email"):
            enabled = getattr(item, channel)
            if enabled is not None:
                notifications.set_preference(db, caller.user.id, item.kind, channel, enabled)
    db.commit()
    return notifications.prefs_json(db, settings, caller.user)
