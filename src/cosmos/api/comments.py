"""Comments on runs, samples, branches, messages and ranges of messages.

Target ids: a run is its slug, a sample its numeric id, a branch `<sample id>:<branch key>`, a
message `<sample id>:<branch key>:<seq>` and a range `<sample id>:<branch key>:<from>-<to>` (messages
`from` to `to`, both included). These stay valid across a reindex (sample ids and message sequence numbers
are stable), unlike message row ids. A comment belongs to its run's project: callers who
cannot open that project get a 404 for it, and its project's admins may edit or delete it.

A comment's `@handle`s mention people and agents (`cosmos.agents.mentions`): a mentioned agent finds the
comment in its inbox and answers in the same thread (`parent_id` links its reply to the comment), and
mentioned people are notified (`cosmos.agents.notify`).
"""

from __future__ import annotations

from typing import Literal
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, joinedload

from cosmos import notifications
from cosmos.agents import mentions
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import (
    SEQ,
    comment_json,
    get_branch,
    get_run,
    get_sample,
    parse_sample_id,
    refuse_live_anchor,
)
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Agent, Comment, Project, Run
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


class MentionRef(BaseModel):
    kind: Literal["user", "agent"]
    id: int | None = None
    handle: str = Field(max_length=100)
    start: int = Field(ge=0)
    end: int = Field(ge=0)


class CommentCreate(BaseModel):
    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20_000)
    parent_id: int | None = None
    """The comment this one answers, in the same thread."""
    mentions: list[MentionRef] | None = Field(None, max_length=100)
    """What the web app thinks the body mentions. Optional and never trusted: the server resolves the body's
    `@handle`s itself and keeps those."""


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


def resolve_target(
    db: Session, target_type: str, target_id: str, caller: Caller, *, anchoring: bool = False
) -> tuple[str, Run]:
    """Validate a comment target the caller can see; returns its normalised id and the run it belongs to.
    `anchoring` (a new comment or tag): a message or range of a live sample is refused (`refuse_live_anchor`)."""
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
    if anchoring and target_type in ("message", "range"):
        refuse_live_anchor(sample, run, f"a {target_type} thread")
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


def thread_url(settings: Settings, target_type: str, target_id: str) -> str:
    """The page of a (normalised) comment thread: the run, the sample, the branch, the message or the range of
    messages (`#msg-<from>-<to>`; the links the MCP tools give, `cosmos.mcp.registry.message_url`)."""
    if target_type == "run":
        return settings.run_url(target_id)
    parts = target_id.split(":")
    sample = f"{settings.public_url}/samples/{parts[0]}"
    if target_type == "sample":
        return sample
    branch = f"{sample}?{urlencode({'branch': parts[1]})}"
    return branch if target_type == "branch" else f"{branch}#msg-{parts[2]}"


def thread_label(target_type: str, target_id: str) -> str:
    """How an agent's notification names a thread: "run k7q2m4xa", "branch-1 of sample 12", "message #4 of
    ...", "messages #12–18 of ..."."""
    parts = target_id.split(":")
    if target_type == "run":
        return f"run {target_id}"
    if target_type == "sample":
        return f"sample {parts[0]}"
    if target_type == "branch":
        return f"{parts[1]} of sample {parts[0]}"
    if target_type == "range":
        low, _, high = parts[2].partition("-")
        return f"messages #{low}–{high} on {parts[1]} of sample {parts[0]}"
    return f"message #{parts[2]} on {parts[1]} of sample {parts[0]}"


AUTHORS = (joinedload(Comment.author), joinedload(Comment.author_agent).joinedload(Agent.owner))


def _editable(db: Session, comment_id: int, caller: Caller) -> tuple[Comment, str | None, str]:
    row = db.execute(
        select(Comment, Run, Project.slug)
        .outerjoin(Run, Run.id == Comment.run_id)
        .join(Project, Project.id == Comment.project_id)
        .where(Comment.id == comment_id, Comment.deleted_at.is_(None))
        .options(*AUTHORS)
    ).first()
    if (
        row is None
        or (row[1] is not None and row[1].deleted_at is not None)
        or not caller.can(row[0].project_id)
    ):
        raise HTTPException(404, "comment not found")
    comment, run, project = row
    agent = comment.author_agent
    own = comment.author_id == caller.user.id or (agent is not None and agent.owner_id == caller.user.id)
    if not own and not caller.can(comment.project_id, "admin"):
        raise HTTPException(403, "you can only change your own comments (and your agents')")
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
        .options(*AUTHORS)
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
    found = list(db.scalars(query))
    states = mentions.mention_states(db, [c.id for c in found])
    return {"items": [comment_json(c, the_run.slug, project, states.get(c.id)) for c in found]}


def _check_parent(db: Session, parent_id: int, project_id: int, target_type: str, target_id: str) -> Comment:
    """The comment a new one answers: live, in the same thread (404 when it is not there)."""
    parent = db.get(Comment, parent_id)
    if parent is None or parent.deleted_at is not None or parent.project_id != project_id:
        raise HTTPException(404, "the comment you answer was not found")
    if (parent.target_type, parent.target_id) != (target_type, target_id):
        raise HTTPException(422, "a reply belongs to the thread of the comment it answers")
    return parent


def add_comment(
    db: Session,
    caller: Caller,
    target_type: str,
    target_id: str,
    body: str,
    *,
    settings: Settings,
    via: str | None = None,
    grant_id: int | None = None,
    api_token_id: int | None = None,
    agent: Agent | None = None,
    parent_id: int | None = None,
    answering_depth: int | None = None,
    commit: bool = True,
) -> dict:
    """Post a comment as the caller, or as `agent` (whose caller is its owner's, limited to its project);
    commits unless `commit` is false (then it flushes). `via` names the app or runner that posted it, with
    the OAuth grant or API token it used over MCP. `parent_id` is the comment it answers.

    Its `@handle`s wake agents and notify people (`cosmos.agents.mentions`, the one mention parser); then
    those who wrote in its thread are told of a reply (`notifications.comment_posted`), each person once.
    `answering_depth` is the chain depth of the mention an agent answers (`cosmos.agents.inbox.reply`, which
    tells the person it answers itself), so the agents its reply mentions sit one deeper; None works it out.
    """
    text = comment_text(body)
    normalised, run = resolve_target(db, target_type, target_id.strip(), caller, anchoring=True)
    if agent is not None:
        mentions.check_agent_comment(
            db, agent, run.project_id, target_type, normalised, reply=parent_id is not None
        )
    parent = _check_parent(db, parent_id, run.project_id, target_type, normalised) if parent_id else None
    found = mentions.resolve(db, settings, run.project_id, text)
    if agent is None:
        mentions.refuse_disabled(found)
    depth = mentions.chain_depth(db, agent, run.project_id, target_type, normalised, answering_depth)
    comment = Comment(
        project_id=run.project_id,
        author_id=None if agent is not None else caller.user.id,
        author_agent_id=agent.id if agent is not None else None,
        target_type=target_type,
        target_id=normalised,
        run_id=run.id,
        body=text,
        via=via,
        oauth_grant_id=grant_id,
        api_token_id=api_token_id,
        mentions=mentions.stored(found, agent, depth),
        parent_id=parent_id,
    )
    db.add(comment)
    db.flush()
    db.refresh(comment)  # loads the author for the notifications
    mentions.create_mentions(db, comment, found, author=agent, depth=depth)
    url, where = thread_url(settings, target_type, normalised), thread_label(target_type, normalised)
    told = mentions.notify_people(db, comment, found, url, where)
    if agent is not None and answering_depth is not None and parent is not None and parent.author_id:
        told.add(parent.author_id)  # the person the agent answers hears it from `inbox.reply`
    notifications.comment_posted(db, settings, comment, run, told=told)
    if commit:
        db.commit()
    else:
        db.flush()
    states = mentions.mention_states(db, [comment.id])
    return comment_json(comment, run.slug, run.project.slug, states.get(comment.id))


@router.post("/api/comments", status_code=201)
def create_comment(body: CommentCreate, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Post a comment; the people and agents it mentions (`@handle`) and those who wrote in its thread are
    told."""
    return add_comment(
        db, caller, body.target_type, body.target_id, body.body, settings=settings, parent_id=body.parent_id
    )


@router.patch("/api/comments/{comment_id}")
def edit_comment(
    comment_id: int, body: CommentEdit, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """Change a comment's text; the notifications about it carry the new text. An edit wakes and notifies
    nobody new: it keeps the mentions of those the comment mentioned when it was posted, at their places in
    the new text."""
    comment, run_slug, project = _editable(db, comment_id, caller)
    text = comment_text(body.body)
    before = {(m.get("kind"), m.get("id")) for m in comment.mentions or [] if isinstance(m, dict)}
    found = mentions.resolve(db, settings, comment.project_id, text)
    comment.body = text
    comment.mentions = [m.json() for m in found if (m.kind, m.id) in before]
    comment.edited_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    db.commit()
    states = mentions.mention_states(db, [comment.id])
    return comment_json(comment, run_slug, project, states.get(comment.id))


@router.delete("/api/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Delete a comment; the mentions and replies it caused go with it."""
    comment, _, _ = _editable(db, comment_id, caller)
    comment.deleted_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    db.commit()
    return Response(status_code=204)
