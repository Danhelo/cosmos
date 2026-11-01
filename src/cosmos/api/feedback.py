"""The feedback button (docs/specs/07-feedback.md): anyone signed in sends a report with the page's context,
sees their own reports and their status; site admins triage every report and can turn one into a GitHub
issue (`cosmos.feedback.forward`).

A report's text and context are secret-scanned like uploads (422 naming the pattern). Its screenshot, a PNG,
has its bytes scanned like every blob the server receives, but a secret shown on screen is pixels a text scan
cannot read: so the screenshot stays in cosmos, and only the reporter and site admins can open it. A token
bound to a project reaches only its user's reports sent from that project (`cosmos.feedback.own_reports`).
"""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, joinedload, sessionmaker

from cosmos import feedback
from cosmos.api.deps import BlobStoreDep
from cosmos.api.shapes import MAX_LIMIT
from cosmos.auth import CallerDep, SettingsDep, SiteAdmin, utcnow
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.models import FEEDBACK_KINDS, FEEDBACK_STATUSES, Blob, Feedback, Project, User
from cosmos.scan import scan_text

log = logging.getLogger(__name__)
router = APIRouter(tags=["feedback"])

RATE_LIMIT = 10
"""Reports one user may send per RATE_WINDOW."""
RATE_WINDOW = timedelta(hours=1)

Kind = Literal["bug", "idea", "question"]
Status = Literal["new", "triaged", "planned", "done", "wontfix"]


class FeedbackCreate(BaseModel):
    kind: Kind
    body: str = Field(min_length=1)
    """At most MAX_BODY characters once trimmed (checked by the handler)."""
    context: dict[str, Any] = Field(default_factory=dict)
    screenshot: str | None = None
    """A base64 PNG (or a `data:image/png;base64,` URL) of the page, at most 5 MB."""


class FeedbackPatch(BaseModel):
    status: Status | None = None
    admin_note: str | None = Field(None, max_length=feedback.MAX_BODY)


class MarkRead(BaseModel):
    ids: list[int] | None = Field(None, max_length=MAX_LIMIT)
    """The caller's reports to mark read; omitted: all of them."""


# --- shapes ---------------------------------------------------------------------------------


def screenshot_url(report: Feedback) -> str | None:
    return f"/api/feedback/{report.id}/screenshot" if report.screenshot_sha256 else None


def mine_json(report: Feedback) -> dict[str, Any]:
    """A report as its reporter sees it: everything but the site admins' note."""
    return {
        "id": report.id,
        "kind": report.kind,
        "body": report.body,
        "status": report.status,
        "project": report.project.slug if report.project else None,
        "context": report.context,
        "screenshot_url": screenshot_url(report),
        "github_issue_url": report.github_issue_url,
        "unread": report.reporter_unread,
        "created_at": report.created_at,
        "updated_at": report.updated_at,
    }


def admin_json(report: Feedback) -> dict[str, Any]:
    """A report in the site admins' inbox: who sent it, and their note."""
    user = report.user
    return {
        **mine_json(report),
        "admin_note": report.admin_note,
        "user": {"id": user.id, "login": user.login, "name": user.name, "avatar_url": user.avatar_url},
    }


def forwarding_json(db: Session, settings: Settings) -> dict[str, Any]:
    """Whether reports can become GitHub issues here, and where."""
    return {
        "repo": settings.feedback_repo or None,
        "available": feedback.forwarding_available(db, settings),
        "auto": settings.feedback_auto_issue,
    }


def _report(db: Session, report_id: int) -> Feedback:
    report = db.scalar(
        select(Feedback)
        .where(Feedback.id == report_id)
        .options(joinedload(Feedback.user), joinedload(Feedback.project))
    )
    if report is None:
        raise HTTPException(404, "feedback not found")
    return report


# --- reporters ------------------------------------------------------------------------------


def _check_rate(db: Session, user: User) -> None:
    """429 once the user sent RATE_LIMIT reports within RATE_WINDOW. The user's row is locked, so two
    reports sent at once are counted one after the other."""
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    since = utcnow() - RATE_WINDOW
    recent = list(
        db.scalars(
            select(Feedback.created_at)
            .where(Feedback.user_id == user.id, Feedback.created_at > since)
            .order_by(Feedback.created_at)
        )
    )
    if len(recent) >= RATE_LIMIT:
        wait = recent[-RATE_LIMIT] + RATE_WINDOW - utcnow()
        raise HTTPException(
            429,
            f"you sent {RATE_LIMIT} reports in the last hour; please try again later",
            headers={"Retry-After": str(max(1, int(wait.total_seconds()) + 1))},
        )


def _forward_new_bug(sessions: sessionmaker[Session], settings: Settings, report_id: int) -> None:
    """COSMOS_FEEDBACK_AUTO_ISSUE: open the issue of a new bug report after answering the reporter."""
    with sessions() as db:
        report = db.get(Feedback, report_id)
        if report is None:
            return
        result = feedback.forward(db, settings, report)
        db.commit()
        if result.outcome == "failed":
            log.warning("feedback %s: the automatic GitHub issue failed; a site admin can retry", report_id)


@router.post("/api/feedback", status_code=201)
def send_feedback(
    body: FeedbackCreate,
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    store: BlobStoreDep,
    request: Request,
    background: BackgroundTasks,
) -> dict:
    text = body.body.strip()
    if not text:
        raise HTTPException(422, "body: write what happened, or what you would like")
    if len(text) > feedback.MAX_BODY:
        raise HTTPException(422, f"body: at most {feedback.MAX_BODY} characters, this is {len(text)}")
    try:
        context = feedback.FeedbackContext.model_validate(body.context).stored()
    except ValidationError as exc:
        raise HTTPException(422, f"context: {exc.errors()[0]['msg']}") from None
    if label := scan_text(text):
        raise HTTPException(
            422, f"body: contains a secret matching pattern {label}; remove it and send again"
        )
    if label := scan_text(json.dumps(context)):
        raise HTTPException(
            422,
            f"context: the page details contain a secret matching pattern {label}; remove that part and "
            "send again",
        )
    png = None
    if body.screenshot:
        try:
            png = feedback.decode_screenshot(body.screenshot)
        except feedback.ScreenshotTooLarge as exc:
            raise HTTPException(413, f"screenshot: {exc}") from None
        except feedback.ScreenshotError as exc:
            raise HTTPException(422, f"screenshot: {exc}") from None
        if label := scan_text(png):
            raise HTTPException(
                422, f"screenshot: contains a secret matching pattern {label}; send it without the screenshot"
            )
    _check_rate(db, caller.user)

    opened = caller.find(context["project"]) if context.get("project") else None
    report = Feedback(
        project_id=opened.project.id if opened else None,
        user_id=caller.user.id,
        kind=body.kind,
        body=text,
        context=context,
        screenshot_sha256=feedback.store_screenshot(db, store, png) if png else None,
    )
    db.add(report)
    db.commit()
    if settings.feedback_auto_issue and report.kind == "bug" and feedback.forwarding_configured(settings):
        background.add_task(_forward_new_bug, request.app.state.sessionmaker, settings, report.id)
    return {"id": report.id}


@router.get("/api/feedback/mine")
def my_feedback(
    caller: CallerDep,
    db: DbSession,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    """The caller's reports, newest first, with their status; `unread` counts those whose status changed
    since the caller last marked them read."""
    mine = feedback.own_reports(caller)
    total = db.scalar(select(func.count()).select_from(Feedback).where(*mine))
    unread = db.scalar(select(func.count()).select_from(Feedback).where(*mine, Feedback.reporter_unread))
    rows = db.scalars(
        select(Feedback)
        .where(*mine)
        .options(joinedload(Feedback.project))
        .order_by(Feedback.created_at.desc(), Feedback.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return {"items": [mine_json(r) for r in rows], "total": total, "unread": unread}


@router.post("/api/feedback/mine/read", status_code=204)
def mark_read(body: MarkRead, caller: CallerDep, db: DbSession) -> Response:
    """Mark the caller's reports (all, or `ids`) as read: their status changes are seen."""
    change = update(Feedback).where(*feedback.own_reports(caller), Feedback.reporter_unread)
    if body.ids is not None:
        change = change.where(Feedback.id.in_(body.ids))
    db.execute(change.values(reporter_unread=False))
    db.commit()
    return Response(status_code=204)


@router.get("/api/feedback/{report_id}/screenshot")
def screenshot(report_id: int, caller: CallerDep, db: DbSession, store: BlobStoreDep) -> Response:
    """The report's screenshot, for its reporter and site admins (404 for anyone else)."""
    query = select(Feedback).where(Feedback.id == report_id)
    if not caller.site_admin:
        query = query.where(*feedback.own_reports(caller))
    report = db.scalar(query)
    if report is None:
        raise HTTPException(404, "feedback not found")
    blob = db.get(Blob, report.screenshot_sha256) if report.screenshot_sha256 else None
    if blob is None or blob.storage_key is None:
        raise HTTPException(404, "this report has no screenshot")
    return Response(
        store.get_bytes(blob.storage_key),
        media_type="image/png",
        headers={
            "Cache-Control": "private, max-age=3600",
            "Content-Disposition": f'inline; filename="feedback-{report.id}.png"',
        },
    )


# --- site admins ----------------------------------------------------------------------------

FACETS = {"status": Feedback.status, "kind": Feedback.kind, "project": Project.slug}


@router.get("/api/admin/feedback")
def inbox(
    _: SiteAdmin,
    db: DbSession,
    settings: SettingsDep,
    status: Status | None = None,
    kind: Kind | None = None,
    project: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    """Every report, newest first. Each facet is counted with the other filters applied but not its own."""
    chosen = {"status": status, "kind": kind, "project": project}
    filters = {name: FACETS[name] == value for name, value in chosen.items() if value}
    base = select(Feedback).outerjoin(Project, Project.id == Feedback.project_id)
    total = db.scalar(base.where(*filters.values()).with_only_columns(func.count(Feedback.id)))
    rows = db.scalars(
        base.where(*filters.values())
        .options(joinedload(Feedback.user), joinedload(Feedback.project))
        .order_by(Feedback.created_at.desc(), Feedback.id.desc())
        .limit(limit)
        .offset(offset)
    )
    facets: dict[str, dict[str, int]] = {}
    for name, column in FACETS.items():
        others = [clause for other, clause in filters.items() if other != name]
        counts = db.execute(
            base.where(*others, column.is_not(None))
            .with_only_columns(column, func.count(Feedback.id))
            .group_by(column)
        ).all()
        facets[name] = {str(value): n for value, n in sorted(counts, key=lambda r: (-r[1], str(r[0])))}
    for name, values in (("status", FEEDBACK_STATUSES), ("kind", FEEDBACK_KINDS)):
        facets[name] = {value: facets[name].get(value, 0) for value in values}
    return {
        "items": [admin_json(r) for r in rows],
        "total": total,
        "facets": facets,
        "forwarding": forwarding_json(db, settings),
    }


@router.get("/api/admin/feedback/{report_id}")
def inbox_item(report_id: int, _: SiteAdmin, db: DbSession) -> dict:
    return admin_json(_report(db, report_id))


@router.patch("/api/admin/feedback/{report_id}")
def triage(report_id: int, body: FeedbackPatch, caller: SiteAdmin, db: DbSession) -> dict:
    """Change the status (the reporter is notified) or the site admins' note."""
    report = _report(db, report_id)
    if body.status is not None and body.status != report.status:
        old = report.status
        report.status = body.status
        feedback.notify_status_change(db, report, old, caller.user.id)
    if "admin_note" in body.model_fields_set:
        report.admin_note = (body.admin_note or "").strip() or None
    report.updated_at = utcnow()
    db.commit()
    return admin_json(report)


@router.post("/api/admin/feedback/{report_id}/issue", status_code=201)
def create_issue(report_id: int, _: SiteAdmin, db: DbSession, settings: SettingsDep) -> dict:
    """Open a GitHub issue for the report on COSMOS_FEEDBACK_REPO; 409 without the GitHub App there or when
    it has one already, 502 when GitHub did not create it."""
    report = _report(db, report_id)
    result = feedback.forward(db, settings, report)
    if result.outcome == "not_configured":
        raise HTTPException(
            409, "GitHub issues are not set up: they need COSMOS_FEEDBACK_REPO and the GitHub App there"
        )
    if result.outcome == "exists":
        raise HTTPException(409, f"this report has a GitHub issue already: {result.url}")
    if result.outcome == "failed":
        db.rollback()
        raise HTTPException(502, "GitHub did not create the issue; try again later")
    db.commit()
    return {"url": result.url}
