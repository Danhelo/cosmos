"""Comments on runs, samples, branches, messages and ranges of messages.

Target ids: a run is its slug, a sample its numeric id, a branch `<sample id>:<branch key>`, a
message `<sample id>:<branch key>:<seq>` and a range `<sample id>:<branch key>:<from>-<to>` (messages
`from` to `to`, both included). These stay valid across a reindex (sample ids and message sequence numbers
are stable), unlike message row ids. A comment belongs to its run's project: callers who
cannot open that project get a 404 for it, and its project's admins may edit or delete it.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, joinedload

from cosmos import notifications
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import SEQ, comment_json, get_branch, get_run, get_sample, parse_sample_id
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Comment, Project, Run
from cosmos.projects import Caller
from cosmos.scan import scan_text

router = APIRouter(tags=["comments"])

TargetType = Literal["run", "sample", "branch", "message", "range"]
SAMPLE_PARTS = ("branch", "message", "range")
"""Target types whose ids start with `<sample id>:`, listed under the sample."""
TARGET_SHAPES = {
    "sample": "<sample id>",
    "branch": "<sample id>:<branch key>",
    "message": "<sample id>:<branch key>:<seq>",
    "range": "<sample id>:<branch key>:<from>-<to>",
}


class CommentCreate(BaseModel):
    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20_000)


class CommentEdit(BaseModel):
    body: str = Field(min_length=1, max_length=20_000)


def _sample_id(value: str) -> int:
    sample_id = parse_sample_id(value)
    if sample_id is None and not (value.isascii() and value.isdigit()):
        raise HTTPException(400, f"invalid sample id {value[:40]!r}")
    if sample_id is None or sample_id > 2**31 - 1:  # a number beyond any id (a Postgres integer)
        raise HTTPException(404, "sample not found")
    return sample_id


def comment_text(body: str) -> str:
    """The comment's text: 400 when it is empty, 422 when it holds a secret (it goes on into mentions,
    emails, share links and what agents read)."""
    text = body.strip()
    if not text:
        raise HTTPException(400, "comment body is empty")
    if (label := scan_text(text)) is not None:
        raise HTTPException(
            422, f"body: contains a secret matching pattern {label}; remove it and post again"
        )
    return text


def resolve_target(db: Session, target_type: str, target_id: str, caller: Caller) -> tuple[str, Run]:
    """Validate a comment target the caller can see; returns its normalised id and the run it belongs to."""
    if target_type == "run":
        run = get_run(db, target_id, caller)
        return run.slug, run
    parts = target_id.split(":")
    expected = {"sample": 1, "branch": 2, "message": 3, "range": 3}[target_type]
    if len(parts) != expected:
        raise HTTPException(400, f"{target_type} target_id must look like {TARGET_SHAPES[target_type]}")
    sample, run = get_sample(db, _sample_id(parts[0]), caller)
    if target_type == "sample":
        return str(sample.id), run
    branch = get_branch(db, sample, parts[1], caller)
    if target_type == "branch":
        return f"{sample.id}:{branch.branch_key}", run
    if target_type == "range":
        low, high = _range(parts[2])
        return f"{sample.id}:{branch.branch_key}:{low}-{high}", run
    if not SEQ.fullmatch(parts[2]):
        raise HTTPException(400, f"invalid message seq {parts[2]!r}")
    return f"{sample.id}:{branch.branch_key}:{int(parts[2])}", run


def _range(value: str) -> tuple[int, int]:
    """`from-to` as two message seqs, lowest first (`18-12` is the same range as `12-18`)."""
    low, dash, high = value.partition("-")
    if not dash or not SEQ.fullmatch(low) or not SEQ.fullmatch(high):
        raise HTTPException(
            400, f"invalid message range {value!r}: use <from>-<to> (at most nine digits each), e.g. 12-18"
        )
    return min(int(low), int(high)), max(int(low), int(high))


def _editable(db: Session, comment_id: int, caller: Caller) -> tuple[Comment, str | None, str]:
    row = db.execute(
        select(Comment, Run, Project.slug)
        .outerjoin(Run, Run.id == Comment.run_id)
        .join(Project, Project.id == Comment.project_id)
        .where(Comment.id == comment_id, Comment.deleted_at.is_(None))
        .options(joinedload(Comment.author))
    ).first()
    if (
        row is None
        or (row[1] is not None and row[1].deleted_at is not None)
        or not caller.can(row[0].project_id)
    ):
        raise HTTPException(404, "comment not found")
    comment, run, project = row
    if comment.author_id != caller.user.id and not caller.can(comment.project_id, "admin"):
        raise HTTPException(403, "you can only change your own comments")
    return comment, run.slug if run else None, project


@router.get("/api/comments")
def list_comments(
    caller: CallerDep,
    db: DbSession,
    target_type: TargetType | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
) -> dict:
    """One target's comments, a run's (every target in it), or a sample's (the sample itself, its
    branches, their messages and ranges of them: what the transcript shows, in one request)."""
    query = (
        select(Comment)
        .where(Comment.deleted_at.is_(None))
        .options(joinedload(Comment.author))
        .order_by(Comment.created_at, Comment.id)
    )
    if run:
        the_run = get_run(db, run, caller)
        query = query.where(Comment.run_id == the_run.id)
    elif sample is not None:
        the_sample, the_run = get_sample(db, sample, caller)
        query = query.where(
            Comment.run_id == the_run.id,
            or_(
                and_(Comment.target_type == "sample", Comment.target_id == str(the_sample.id)),
                and_(
                    Comment.target_type.in_(SAMPLE_PARTS),
                    Comment.target_id.startswith(f"{the_sample.id}:"),
                ),
            ),
        )
    elif target_type and target_id:
        normalised, the_run = resolve_target(db, target_type, target_id, caller)
        query = query.where(Comment.target_type == target_type, Comment.target_id == normalised)
    else:
        raise HTTPException(400, "pass ?run=<slug>, ?sample=<id> or ?target_type=&target_id=")
    project = the_run.project.slug
    return {"items": [comment_json(c, the_run.slug, project) for c in db.scalars(query)]}


def add_comment(
    db: Session,
    settings: Settings,
    caller: Caller,
    target_type: str,
    target_id: str,
    body: str,
    *,
    via: str | None = None,
    grant_id: int | None = None,
    api_token_id: int | None = None,
) -> dict:
    """Post a comment as the caller (commits); `via` names the app that posted it for them over MCP, with
    the OAuth grant or API token it used. The people it mentions (`@login`) and those who wrote in its
    thread are notified."""
    text = comment_text(body)
    normalised, run = resolve_target(db, target_type, target_id.strip(), caller)
    comment = Comment(
        project_id=run.project_id,
        author_id=caller.user.id,
        target_type=target_type,
        target_id=normalised,
        run_id=run.id,
        body=text,
        via=via,
        oauth_grant_id=grant_id,
        api_token_id=api_token_id,
    )
    db.add(comment)
    db.flush()
    notifications.comment_posted(db, settings, comment, run)
    db.commit()
    db.refresh(comment)
    return comment_json(comment, run.slug, run.project.slug)


@router.post("/api/comments", status_code=201)
def create_comment(body: CommentCreate, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Post a comment; the people it mentions (`@login`) and those who wrote in its thread are notified."""
    return add_comment(db, settings, caller, body.target_type, body.target_id, body.body)


@router.patch("/api/comments/{comment_id}")
def edit_comment(comment_id: int, body: CommentEdit, caller: CallerDep, db: DbSession) -> dict:
    """Change a comment's text; the notifications about it carry the new text."""
    comment, run_slug, project = _editable(db, comment_id, caller)
    comment.body = comment_text(body.body)
    comment.edited_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    db.commit()
    return comment_json(comment, run_slug, project)


@router.delete("/api/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Delete a comment; the mentions and replies it caused go with it."""
    comment, _, _ = _editable(db, comment_id, caller)
    comment.deleted_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    db.commit()
    return Response(status_code=204)
