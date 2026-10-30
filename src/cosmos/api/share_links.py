"""Share links (docs/specs/09-share-links.md): project members create, list and revoke them.

Uploaders and admins of a project with sharing turned on (`settings.sharing.enabled`) create links to a run,
a sample, a branch or a range of a branch's messages they can see (a range holds at least one of them). Each
link expires within the project's `sharing.max_days`, or never where that is null. The token is in the 201
answer only; just its hash is stored. The project's uploaders list its links; the creator and the project's
admins revoke them. What a link shows is `cosmos.api.shared`.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.samples import restore_messages
from cosmos.api.shapes import get_branch, get_run, get_sample
from cosmos.models import Message, Run, Sample, ShareLink
from cosmos.projects import MAX_SHARE_DAYS, Caller, project_settings
from cosmos.sharing import Target, hash_token, link_state, live_at, new_token, parse_target, utcnow

router = APIRouter(tags=["share-links"])

ShareTarget = Literal["run", "sample", "branch", "range"]
DEFAULT_DAYS = 7
"""A link's life when the request names none (or the project's `max_days`, when that is shorter)."""
MAX_LINKS = 500
TARGET_SHAPES = {
    "run": "<run slug>",
    "sample": "<sample id>",
    "branch": "<sample id>:<branch key>",
    "range": "<sample id>:<branch key>:<from seq>-<to seq>",
}


class ShareLinkCreate(BaseModel):
    target_type: ShareTarget
    target_id: str = Field(min_length=1, max_length=300)
    expires_in_days: int | None = Field(DEFAULT_DAYS, ge=1, le=MAX_SHARE_DAYS)
    """null: never expires, where the project's `sharing.max_days` is null."""
    include_comments: bool = False
    include_files: bool = False
    note: str | None = Field(None, max_length=500)


def resolve(db: Session, caller: Caller, target_type: str, target_id: str) -> tuple[str, Run, Sample | None]:
    """The target, normalised, with its run and sample: 404 when the caller cannot see it (as on its own
    endpoints), 422 when `target_id` is malformed."""
    target_id = target_id.strip()
    target = parse_target(target_type, target_id)
    if target is None:
        raise HTTPException(422, f"a {target_type} target_id looks like {TARGET_SHAPES[target_type]}")
    if target.type == "run":
        run = get_run(db, target_id, caller)
        if run.deleted_at is not None:
            raise HTTPException(404, "run not found")
        return run.slug, run, None
    sample, run = get_sample(db, target.sample_id, caller)
    if target.type == "sample":
        return str(sample.id), run, sample
    branch = get_branch(db, sample, target.branch_key, caller).branch_key
    if target.type == "branch":
        return f"{sample.id}:{branch}", run, sample
    return f"{sample.id}:{branch}:{target.first}-{target.last}", run, sample


def _person(link: ShareLink) -> dict | None:
    creator = link.creator
    return {"login": creator.login, "avatar_url": creator.avatar_url} if creator else None


def link_json(link: ShareLink, caller: Caller, sample: Sample | None, now: datetime | None = None) -> dict:
    """`ShareLink`: everything but the token, which only the creating request returns."""
    state = link_state(link, now)
    return {
        "id": link.id,
        "project": link.project.slug,
        "target_type": link.target_type,
        "target_id": link.target_id,
        "run_slug": link.run.slug,
        "run_name": link.run.name,
        "sample": (
            {
                "id": sample.id,
                "scenario": sample.scenario,
                "condition": sample.condition,
                "epoch": sample.epoch,
                "sample_id": sample.sample_id,
            }
            if sample is not None
            else None
        ),
        "prefix": link.prefix,
        "created_by": _person(link),
        "created_at": link.created_at,
        "expires_at": link.expires_at,
        "revoked_at": link.revoked_at,
        "include_comments": link.include_comments,
        "include_files": link.include_files,
        "views": link.views,
        "last_viewed_at": link.last_viewed_at,
        "note": link.note,
        "status": state,
        "can_revoke": state != "revoked"
        and (link.created_by == caller.user.id or caller.can(link.project_id, "admin")),
    }


def _expiry(requested: int | None, given: bool, max_days: int | None, project: str) -> datetime | None:
    """When a new link expires: the request's days (default `DEFAULT_DAYS`, at most `max_days`)."""
    days = requested if given else min(DEFAULT_DAYS, max_days or DEFAULT_DAYS)
    if max_days is not None and (days is None or days > max_days):
        raise HTTPException(422, f"links in project {project} expire within {max_days} days")
    return utcnow() + timedelta(days=days) if days is not None else None


def _holds_messages(db: Session, sample: Sample, target: Target) -> bool:
    """Whether a range holds at least one message of its branch (any kind: an agent's view numbers its own)."""
    return (
        db.scalar(
            select(Message.id)
            .where(
                Message.sample_fk == sample.id,
                Message.branch_key == target.branch_key,
                Message.seq.between(target.first, target.last),
            )
            .limit(1)
        )
        is not None
    )


@router.post("/api/share-links", status_code=201)
def create_link(
    body: ShareLinkCreate, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict:
    """A link to something the caller can see, in a project where they upload and sharing is on."""
    target_id, run, sample = resolve(db, caller, body.target_type, body.target_id)
    caller.require(run.project_id, "uploader")
    project = run.project
    # Read the settings under a share lock, so that a PATCH lowering `max_days` waits for this link and
    # then caps it too (`cap_links`), or this link waits for the PATCH and sees the new cap.
    db.refresh(project, with_for_update={"read": True})
    sharing = project_settings(project).sharing
    if not sharing.enabled:
        raise HTTPException(
            403,
            f"sharing is turned off in project {project.slug}; a project admin can turn it on in its settings",
        )
    target = parse_target(body.target_type, target_id)
    if target is not None and target.type == "range" and sample is not None:
        restore_messages(db, store, settings, sample, required=True)
        if not _holds_messages(db, sample, target):
            raise HTTPException(
                422,
                f"the range #{target.first} to #{target.last} holds none of {target.branch_key}'s messages",
            )
    given = "expires_in_days" in body.model_fields_set
    expires_at = _expiry(body.expires_in_days, given, sharing.max_days, project.slug)
    token, prefix = new_token(db)
    link = ShareLink(
        project_id=project.id,
        run_id=run.id,
        token_hash=hash_token(token),
        prefix=prefix,
        target_type=body.target_type,
        target_id=target_id,
        created_by=caller.user.id,
        expires_at=expires_at,
        include_comments=body.include_comments,
        include_files=body.include_files,
        note=(body.note or "").strip() or None,
    )
    db.add(link)
    db.commit()
    db.refresh(link)
    return {**link_json(link, caller, sample), "url": settings.share_url(token), "token": token}


@router.get("/api/share-links")
def list_links(
    caller: CallerDep,
    db: DbSession,
    project: str | None = None,
    target_type: ShareTarget | None = None,
    target_id: str | None = None,
    status: Literal["live", "all"] = "live",
) -> dict:
    """The links of the projects where the caller uploads (or of `project`, or of one target), newest first;
    `live` leaves out revoked and expired ones. Links of deleted runs are left out."""
    if project:
        ids = [caller.project(project, "uploader").id]
    else:
        ids = [project_id for project_id in caller.project_ids if caller.can(project_id, "uploader")]
    query = (
        select(ShareLink)
        .join(Run, Run.id == ShareLink.run_id)
        .where(ShareLink.project_id.in_(ids), Run.deleted_at.is_(None))
    )
    if target_type or target_id:
        if not (target_type and target_id):
            raise HTTPException(422, "pass both target_type and target_id")
        normalised, run, _ = resolve(db, caller, target_type, target_id)
        caller.require(run.project_id, "uploader")
        query = query.where(ShareLink.target_type == target_type, ShareLink.target_id == normalised)
    now = utcnow()
    if status == "live":
        query = query.where(live_at(now))
    links = db.scalars(
        query.options(joinedload(ShareLink.project), joinedload(ShareLink.run), joinedload(ShareLink.creator))
        .order_by(ShareLink.created_at.desc(), ShareLink.id.desc())
        .limit(MAX_LINKS)
    ).all()
    sample_ids = {
        target.sample_id
        for link in links
        if (target := parse_target(link.target_type, link.target_id)) and target.sample_id is not None
    }
    found = (
        {s.id: s for s in db.scalars(select(Sample).where(Sample.id.in_(sample_ids)))} if sample_ids else {}
    )
    items = []
    for link in links:
        target = parse_target(link.target_type, link.target_id)
        sample = found.get(target.sample_id) if target and target.sample_id is not None else None
        items.append(link_json(link, caller, sample, now))
    return {"items": items}


@router.delete("/api/share-links/{link_id}", status_code=204)
def revoke_link(link_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Revoke a link (its creator or a project admin); it stops opening at once. Revoking twice is a no-op."""
    link = db.get(ShareLink, link_id)
    if link is None or not caller.can(link.project_id):
        raise HTTPException(404, "share link not found")
    if link.created_by != caller.user.id and not caller.can(link.project_id, "admin"):
        raise HTTPException(403, "only the link's creator and project admins can revoke it")
    if link.revoked_at is None:
        link.revoked_at = utcnow()
        db.commit()
    return Response(status_code=204)
