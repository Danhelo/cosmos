"""Agents (docs/specs/05-agents.md): the project's agents for people, and the inbox API for agents.

For people (a session or an API token; the project's access rules apply, a project the caller cannot open is
a 404):

- `/api/projects/{slug}/agents`: list (members), create (uploaders; the creator owns it), edit, disable and
  delete (its owner or a project admin), tokens, a hosted agent's provider and key (its owner, write-only);
- `/api/projects/{slug}/mentions`: the mention history; `/api/projects/{slug}/mentionables`: who the comment
  box can @-mention.

For agents (`Authorization: Bearer cosa_...`): `/api/agent/me`, `/api/agent/inbox` (long-poll with `?wait=`),
`/api/agent/events` (Server-Sent Events, resumed with `Last-Event-ID`; a `stop` event when a person stops one of
its mentions), the mention transitions and its steps (spec 15 §4.3). A transition on a finished mention is 409
with the mention's `status` beside `detail`. The same operations are MCP tools (`cosmos.agents.tools`).
"""

from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

import anyio
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, joinedload
from starlette.datastructures import State

from cosmos import asks, site_secrets, threads
from cosmos.agents import inbox as agent_inbox
from cosmos.agents import mentions, steps
from cosmos.agents.service import (
    BRIDGE_DEFAULTS,
    AgentAuth,
    AgentRefused,
    AgentSettings,
    acting_caller,
    agent_json,
    agent_settings,
    avatar_problem,
    can_edit,
    can_enable,
    create_agent_token,
    encrypt,
    find_agent,
    handle_problem,
    https_problem,
    lookup_agent_token,
    may_mention,
    merge_settings,
    new_webhook_secret,
    status,
    touch,
    utcnow,
)
from cosmos.agents.steps import MAX_BATCH, StepIn
from cosmos.api.comments import AUTHORS, thread_url
from cosmos.api.shapes import MAX_LIMIT, comment_author
from cosmos.auth import CallerDep, SettingsDep, count_request
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.models import (
    Agent,
    AgentKey,
    AgentProgress,
    AgentToken,
    AgentUsage,
    Comment,
    Mention,
    ProjectMember,
    Run,
    User,
)
from cosmos.notifications import is_ci_user
from cosmos.oauth import plain_url
from cosmos.projects import Caller, project_settings
from cosmos.scan import scan_text

router = APIRouter(tags=["agents"])

MAX_AGENTS = 50
"""Agents one project may have (disabled ones count, deleted ones do not)."""
POLL_SECONDS = 2.0
"""How often a long poll or an event stream looks for new mentions."""
HEARTBEAT_SECONDS = 25.0
STREAM_SECONDS = 600.0
"""An event stream ends after this long; the client reconnects with `Last-Event-ID` (a revoked token, a
disabled agent or an owner out of the project is noticed within a round anyway)."""
MAX_WAIT = 60
OWNER_LIMITS = ("max_steps", "max_output_tokens", "daily_replies", "daily_tokens")
"""A hosted agent's limits on its owner's API key: a project admin who is not its owner may lower them but
not raise them (nor change its instructions, which go out under that key)."""
Runner = Literal["bridge", "hosted", "external"]
MentionStatus = Literal[
    "pending", "delivered", "working", "answered", "acked", "failed", "expired", "stopped"
]


# --- bodies ---------------------------------------------------------------------------------


class AgentCreate(BaseModel):
    handle: str = Field(min_length=1, max_length=40)
    display_name: str | None = Field(None, max_length=60)
    description: str = Field("", max_length=500)
    runner: Runner
    model_label: str = Field("", max_length=100)
    avatar_url: str | None = Field(None, max_length=500)
    settings: dict[str, Any] | None = None


class AgentPatch(BaseModel):
    display_name: str | None = Field(None, min_length=1, max_length=60)
    description: str | None = Field(None, max_length=500)
    model_label: str | None = Field(None, max_length=100)
    avatar_url: str | None = Field(None, max_length=500)
    settings: dict[str, Any] | None = None
    """Merged into the agent's settings; unknown keys are 422."""
    disabled: bool | None = None


class KeyBody(BaseModel):
    provider: Literal["anthropic", "openai", "openrouter", "openai_compatible"]
    model: str = Field(min_length=1, max_length=200)
    api_key: str = Field(min_length=8, max_length=1000)
    base_url: str | None = Field(None, max_length=500)


class ProgressBody(BaseModel):
    text: str = Field(min_length=1, max_length=1000)


class Usage(BaseModel):
    input_tokens: int = Field(ge=0, le=steps.MAX_TOKENS)
    output_tokens: int = Field(ge=0, le=steps.MAX_TOKENS)


class ReplyBody(BaseModel):
    body: str = Field(min_length=1, max_length=20_000)
    model_label: str | None = Field(None, max_length=100)
    """Updates the model label shown on the agent's replies."""
    via: str | None = Field(None, max_length=60)
    """The runner that answered ("Codex CLI"), shown on the reply."""
    usage: Usage | None = None
    """The tokens the whole answer used: the mention's totals, and the agent's use today."""


class StepsBody(BaseModel):
    steps: list[StepIn] = Field(min_length=1, max_length=MAX_BATCH)


class NoteBody(BaseModel):
    note: str | None = Field(None, max_length=2000)


# --- people: the project's agents -----------------------------------------------------------


def _agent(db: Session, caller: Caller, slug: str, handle: str, role: str = "viewer") -> Agent:
    project = caller.project(slug, role)
    agent = find_agent(db, project.id, handle)
    if agent is None:
        raise HTTPException(404, "agent not found")
    return agent


def _editable(db: Session, caller: Caller, slug: str, handle: str) -> Agent:
    agent = _agent(db, caller, slug, handle)
    if not can_edit(caller, agent):
        raise HTTPException(403, f"only the owner of @{agent.handle} or a project admin can change it")
    return agent


def _disable(db: Session, caller: Caller, agent: Agent) -> None:
    """Disable the agent (its open mentions expire). An admin who disables an agent its owner had already
    disabled makes it an admin's disable, which its owner cannot undo."""
    if agent.disabled_at is None:
        agent.disabled_at, agent.disabled_by_id = utcnow(), caller.user.id
        agent_inbox.release(db, agent)
    elif agent.owner_id != caller.user.id:
        agent.disabled_by_id = caller.user.id


def _delete(db: Session, caller: Caller, agent: Agent) -> None:
    """Delete the agent: disabled for good (its open mentions expire), without its tokens, key, webhook,
    settings and use, in no list, and its handle free. Its row stays for what it wrote. The project stops
    naming it as its auto-triage agent, so an agent that takes the handle later is not woken in its place."""
    if agent.disabled_at is None:
        agent.disabled_at, agent.disabled_by_id = utcnow(), caller.user.id
    agent_inbox.release(db, agent, "deleted")
    for model in (AgentToken, AgentKey, AgentUsage):
        db.execute(delete(model).where(model.agent_id == agent.id))
    agent.settings, agent.webhook_secret_enc = {}, None
    agent.deleted_at = utcnow()
    prefs = project_settings(agent.project)
    if prefs.agents.on_run_ready == agent.handle:
        prefs.agents.on_run_ready = None
        agent.project.settings = prefs.model_dump()


def _admin_disabled(agent: Agent) -> str:
    who = agent.disabled_by.login if agent.disabled_by is not None else "a project admin"
    return f"@{agent.handle} was disabled by {who}; only a project admin can enable it again"


def _owned(db: Session, caller: Caller, slug: str, handle: str) -> Agent:
    agent = _agent(db, caller, slug, handle)
    if agent.owner_id != caller.user.id:
        raise HTTPException(403, f"only the owner of @{agent.handle} ({agent.owner.login}) can do this")
    return agent


def _shown(**fields: str | None) -> None:
    """422 when a field everyone sees with the agent (its name, description, model label and avatar: the
    Agents tab, the comment box, every reply, share links) looks like it holds a secret."""
    for name, value in fields.items():
        if value and (label := scan_text(value)) is not None:
            raise HTTPException(422, f"{name}: it looks like it contains a secret (pattern {label})")


def _settings(settings: Settings, caller: Caller, agent: Agent, changes: dict[str, Any]) -> AgentSettings:
    try:
        prefs = merge_settings(agent, changes)
    except ValidationError as exc:
        problems = "; ".join(
            f"settings.{'.'.join(str(p) for p in e['loc']) or '?'}: {e['msg']}" for e in exc.errors()
        )
        raise HTTPException(422, problems) from exc
    if (label := scan_text(prefs.instructions)) is not None:
        raise HTTPException(
            422, f"settings.instructions: it looks like it contains a secret (pattern {label})"
        )
    if (
        "webhook_url" in changes
        and prefs.webhook_url
        and (problem := https_problem(settings, prefs.webhook_url))
    ):
        raise HTTPException(422, f"settings.webhook_url: {problem}")
    if agent.owner_id != caller.user.id:
        _keep_owner_audience(agent, agent_settings(agent), prefs)
        if agent.runner == "hosted":
            _keep_owner_limits(agent, agent_settings(agent), prefs)
    return prefs


def _keep_owner_audience(agent: Agent, before: AgentSettings, after: AgentSettings) -> None:
    """403 when someone other than its owner lets more people wake the agent (a project admin may narrow it):
    it answers on its owner's plan or key."""
    widths = {"owner": 0, "listed": 1, "project": 2}
    # a login added while it is not `listed` would count once its owner picks `listed`
    wider = widths[after.who_can_mention] > widths[before.who_can_mention] or not set(
        after.mention_logins
    ) <= set(before.mention_logins)
    if after.auto_triage and not before.auto_triage:
        raise HTTPException(
            403,
            f"settings.auto_triage: only the owner of @{agent.handle} ({agent.owner.login}) can let "
            "auto-triage wake it, as it answers on their plan or key",
        )
    if wider:
        raise HTTPException(
            403,
            f"settings.who_can_mention: only the owner of @{agent.handle} ({agent.owner.login}) can let "
            "more people wake it, as it answers on their plan or key",
        )


def _keep_owner_limits(agent: Agent, before: AgentSettings, after: AgentSettings) -> None:
    """403 when someone other than its owner raises a hosted agent's limits or changes its instructions:
    its owner pays for what runs on their key."""
    owner = f"the owner of @{agent.handle} ({agent.owner.login})"
    for name in OWNER_LIMITS:
        if getattr(after, name) > getattr(before, name):
            raise HTTPException(
                403, f"settings.{name}: only {owner} can raise it, as the agent runs on their API key"
            )
    if after.template != before.template or after.instructions.strip() != before.instructions.strip():
        raise HTTPException(
            403, f"only {owner} can change its instructions, as the agent runs on their API key"
        )


def _webhook_secret(settings: Settings, agent: Agent, prefs: AgentSettings) -> str | None:
    """A new webhook secret when the agent just got a webhook URL and has none; returned once."""
    if prefs.webhook_url and agent.webhook_secret_enc is None:
        secret = new_webhook_secret()
        agent.webhook_secret_enc = encrypt(settings, secret)
        return secret
    return None


@router.get("/api/projects/{slug}/agents")
def list_agents(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Every agent of the project, enabled first, oldest first. A deleted agent is not one of them."""
    project = caller.project(slug)
    agents = db.scalars(
        select(Agent)
        .where(Agent.project_id == project.id, Agent.deleted_at.is_(None))
        .options(joinedload(Agent.owner), joinedload(Agent.project))
        .order_by(Agent.disabled_at.is_not(None), Agent.created_at, Agent.id)
    )
    return {"items": [agent_json(db, settings, agent, caller) for agent in agents]}


@router.post("/api/projects/{slug}/agents", status_code=201)
def create_agent(
    slug: str, body: AgentCreate, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """The caller owns the new agent. Returns its token once (none for a hosted agent, which cosmos runs),
    and its webhook secret once when it has a webhook URL."""
    project = caller.project(slug, "uploader")
    if is_ci_user(caller.user):  # a repository's CI uploads runs and never reads them (spec 02)
        raise HTTPException(403, "a CI bot user cannot own agents")
    handle = body.handle.strip().lstrip("@").lower()
    if problem := handle_problem(db, settings, project.id, handle):
        raise HTTPException(422, problem)
    if find_agent(db, project.id, handle) is not None:
        raise HTTPException(409, f"@{handle} is taken in this project")
    count = db.scalar(
        select(func.count())
        .select_from(Agent)
        .where(Agent.project_id == project.id, Agent.deleted_at.is_(None))
    )
    if (count or 0) >= MAX_AGENTS:
        raise HTTPException(409, f"a project has at most {MAX_AGENTS} agents; delete or reuse one")
    if problem := avatar_problem(body.avatar_url):
        raise HTTPException(422, problem)
    _shown(
        display_name=body.display_name,
        description=body.description,
        model_label=body.model_label,
        avatar_url=body.avatar_url,
    )
    agent = Agent(
        project_id=project.id,
        handle=handle,
        display_name=(body.display_name or "").strip() or handle,
        description=body.description.strip(),
        avatar_url=body.avatar_url,
        owner_id=caller.user.id,
        runner=body.runner,
        model_label=body.model_label.strip(),
        settings={},
    )
    db.add(agent)
    db.flush()
    defaults = BRIDGE_DEFAULTS if body.runner == "bridge" else {}
    prefs = _settings(settings, caller, agent, {**defaults, **(body.settings or {})})
    agent.settings = prefs.model_dump(exclude_defaults=True)
    secret = _webhook_secret(settings, agent, prefs)
    token = None if body.runner == "hosted" else create_agent_token(db, agent)[1]
    db.commit()
    db.refresh(agent)
    return {
        "agent": agent_json(db, settings, agent, caller, detail=True),
        "token": token,
        "webhook_secret": secret,
    }


@router.get("/api/projects/{slug}/agents/{handle}")
def get_agent(slug: str, handle: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    return agent_json(db, settings, _agent(db, caller, slug, handle), caller, detail=True)


@router.patch("/api/projects/{slug}/agents/{handle}")
def patch_agent(
    slug: str, handle: str, body: AgentPatch, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """Edit or disable (`disabled: true`, which also expires its open mentions) or enable it again. A webhook
    URL set for the first time comes back with its secret (`webhook_secret`), once."""
    agent = _editable(db, caller, slug, handle)
    if body.disabled is False and not can_enable(caller, agent):
        raise HTTPException(403, _admin_disabled(agent))
    _shown(
        display_name=body.display_name,
        description=body.description,
        model_label=body.model_label,
        avatar_url=body.avatar_url,
    )
    if body.display_name is not None:
        agent.display_name = body.display_name.strip() or agent.handle
    if body.description is not None:
        agent.description = body.description.strip()
    if body.model_label is not None:
        agent.model_label = body.model_label.strip()
    if "avatar_url" in body.model_fields_set:
        if problem := avatar_problem(body.avatar_url):
            raise HTTPException(422, problem)
        agent.avatar_url = body.avatar_url
    secret = None
    if body.settings is not None:
        prefs = _settings(settings, caller, agent, body.settings)
        agent.settings = prefs.model_dump(exclude_defaults=True)
        secret = _webhook_secret(settings, agent, prefs)
        mentions.expire_unwelcome(db, agent)  # those it was waking for people it no longer answers
    if body.disabled is True:
        _disable(db, caller, agent)
    elif body.disabled is False:
        agent.disabled_at = agent.disabled_by_id = None
    if body.disabled is not None:
        steps.emit_agent(db, agent.project_id, agent.handle)
    db.commit()
    db.refresh(agent)
    result = agent_json(db, settings, agent, caller, detail=True)
    return {**result, "webhook_secret": secret} if secret else result


@router.delete("/api/projects/{slug}/agents/{handle}", status_code=204)
def disable_agent(slug: str, handle: str, caller: CallerDep, db: DbSession) -> Response:
    """Disable at once (its owner or a project admin): its tokens stop working and its open mentions expire.
    Its comments stay."""
    agent = _editable(db, caller, slug, handle)
    _disable(db, caller, agent)
    steps.emit_agent(db, agent.project_id, agent.handle)
    db.commit()
    return Response(status_code=204)


@router.post("/api/projects/{slug}/agents/{handle}/delete", status_code=204)
def delete_agent(slug: str, handle: str, caller: CallerDep, db: DbSession) -> Response:
    """Delete it for good (its owner or a project admin): it is in no list and cannot be mentioned or
    enabled again, its tokens, key, webhook and settings are gone, and its handle is free. What it wrote
    stays under its name: its comments, its answers with their traces, its pages, highlights and tags."""
    agent = _editable(db, caller, slug, handle)
    _delete(db, caller, agent)
    steps.emit_agent(db, agent.project_id, agent.handle)
    db.commit()
    return Response(status_code=204)


@router.post("/api/projects/{slug}/agents/{handle}/tokens", status_code=201)
def new_token(slug: str, handle: str, caller: CallerDep, db: DbSession) -> dict:
    """A new agent token (its owner only); older ones keep working until revoked. Shown once."""
    agent = _owned(db, caller, slug, handle)
    if not can_enable(caller, agent):
        raise HTTPException(403, _admin_disabled(agent))
    row, token = create_agent_token(db, agent)
    db.commit()
    return {"id": row.id, "prefix": row.prefix, "created_at": row.created_at, "token": token}


@router.delete("/api/projects/{slug}/agents/{handle}/tokens/{token_id}", status_code=204)
def revoke_token(slug: str, handle: str, token_id: int, caller: CallerDep, db: DbSession) -> Response:
    agent = _editable(db, caller, slug, handle)
    row = db.get(AgentToken, token_id)
    if row is None or row.agent_id != agent.id:
        raise HTTPException(404, "token not found")
    row.revoked_at = row.revoked_at or utcnow()
    db.commit()
    return Response(status_code=204)


@router.post("/api/projects/{slug}/agents/{handle}/webhook-secret")
def rotate_webhook_secret(
    slug: str, handle: str, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """A new secret for the agent's webhook signatures (its owner only), shown once; the old one stops."""
    agent = _owned(db, caller, slug, handle)
    secret = new_webhook_secret()
    agent.webhook_secret_enc = encrypt(settings, secret)
    db.commit()
    return {"webhook_secret": secret}


def _base_url(settings: Settings, body: KeyBody) -> str | None:
    if body.provider != "openai_compatible":
        if body.base_url:
            raise HTTPException(422, f"base_url: {body.provider} has a fixed URL; leave it empty")
        return None
    url = (body.base_url or "").strip().rstrip("/")
    if not url:
        raise HTTPException(422, "base_url: an OpenAI-compatible provider needs its URL (…/v1)")
    if (label := scan_text(url)) is not None:  # every member sees it with the agent
        raise HTTPException(
            422,
            f"base_url: it looks like it contains a secret (pattern {label}); put the key in api_key",
        )
    if not plain_url(url) or not url.startswith(("https://", "http://")):
        raise HTTPException(422, "base_url: an http(s) URL with a plain host name")
    if problem := https_problem(settings, url):
        raise HTTPException(422, f"base_url: {problem}")
    return url


@router.put("/api/projects/{slug}/agents/{handle}/key")
def put_key(
    slug: str, handle: str, body: KeyBody, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """A hosted agent's provider, model and API key (its owner only). The key is stored encrypted and never
    shown again; the model becomes the label on its replies."""
    agent = _owned(db, caller, slug, handle)
    if agent.runner != "hosted":
        raise HTTPException(
            422, f"@{agent.handle} is not a hosted agent; its owner runs it with their own login"
        )
    key = body.api_key.strip()
    if not key or any(char.isspace() for char in key):
        raise HTTPException(422, "api_key: paste the key alone")
    if (label := scan_text(body.model)) is not None:  # the model is shown on every reply
        raise HTTPException(422, f"model: it looks like a secret (pattern {label}); paste the key in api_key")
    row = db.get(AgentKey, agent.id) or AgentKey(agent_id=agent.id)
    row.provider, row.model, row.base_url = body.provider, body.model.strip(), _base_url(settings, body)
    row.key_enc = encrypt(settings, key)
    row.created_at, row.last_used_at = utcnow(), None
    db.add(row)
    agent.model_label = row.model
    db.commit()
    db.refresh(agent)
    return agent_json(db, settings, agent, caller, detail=True)


@router.delete("/api/projects/{slug}/agents/{handle}/key", status_code=204)
def delete_key(slug: str, handle: str, caller: CallerDep, db: DbSession) -> Response:
    agent = _owned(db, caller, slug, handle)
    row = db.get(AgentKey, agent.id)
    if row is None:
        raise HTTPException(404, "no key is set")
    db.delete(row)
    db.commit()
    return Response(status_code=204)


def _mention_row(
    db: Session,
    settings: Settings,
    caller: Caller,
    veil: threads.Veil,
    mention: Mention,
    progress: AgentProgress | None,
    count: int,
) -> dict[str, Any]:
    """A row of the mention history. Someone else's private question shows only that it was one (no body, no
    author, no thread, nor who stopped it: its asker, most often); its asker gets the ask's page as its link,
    unless the ask is held from them (`cosmos.asks.veiled`): it then reads as someone else's.
    A thread veiled for the caller (spec 15 §4.12) shows no body and no link. Neither shows the agent's own
    words about it (its note, its progress line)."""
    comment = mention.comment
    private = comment.target_type == "ask"
    mine = private and caller.user is not None and comment.author_id == caller.user.id
    if mine:
        ask = steps.ask_of(db, comment)
        mine = ask is None or not asks.veiled(db, caller, ask, veil)
    hidden = not private and veil.hides(comment.target_type, comment.target_id, comment.study_id)
    others = private and not mine
    stopped_by = None if others else mention.stopped_by_id
    stopper = db.get(User, stopped_by) if stopped_by is not None else None
    if others:
        thread: dict[str, Any] = {"target_type": "ask", "target_id": None, "url": None}
    elif mine:
        link = steps.ask_link(db, settings, comment)
        thread = {"target_type": "ask", "target_id": link["target_id"], "url": link["url"]}
    else:
        url = None if hidden or private else thread_url(settings, comment.target_type, comment.target_id)
        thread = {"target_type": comment.target_type, "target_id": comment.target_id, "url": url}
    return {
        "id": mention.id,
        "agent": mention.agent.handle,
        "status": mention.status,
        "depth": mention.depth,
        "attempts": mention.attempts,
        "note": None if others or hidden else mention.note,
        "progress": None if others or hidden or progress is None else progress.text,
        "created_at": mention.created_at,
        "delivered_at": mention.delivered_at,
        "answer_id": mention.answered_comment_id,
        "private": private,
        "hidden": hidden,
        "reads": steps.reads_json(mention),
        "steps": count,
        "input_tokens": mention.input_tokens,
        "output_tokens": mention.output_tokens,
        "stopped_by": {"login": stopper.login} if stopper is not None else None,
        "comment": {
            "id": comment.id,
            "author": None if others else comment_author(comment),
            "body": None if comment.deleted_at is not None or hidden or others else comment.body[:300],
            "deleted": comment.deleted_at is not None,
        },
        "thread": thread,
    }


@router.get("/api/projects/{slug}/mentions")
def list_mentions(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    agent: str | None = None,
    status_: Annotated[MentionStatus | None, Query(alias="status")] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    """The mentions of the project's agents, newest first, with their status (`?agent=<handle>`,
    `?status=`). A deleted agent's are not listed: they stay in their threads."""
    project = caller.project(slug)
    query = (
        select(Mention)
        .join(Comment, Comment.id == Mention.comment_id)
        .join(Agent, Agent.id == Mention.agent_id)
        .where(Mention.project_id == project.id, Agent.deleted_at.is_(None))
    )
    query = query.outerjoin(Run, Run.id == Comment.run_id).where(Run.deleted_at.is_(None))
    if agent:
        found = find_agent(db, project.id, agent.lstrip("@"))
        if found is None:
            raise HTTPException(404, "agent not found")
        query = query.where(Mention.agent_id == found.id)
    if status_:
        query = query.where(Mention.status == status_)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(
        query.add_columns(AgentProgress)
        .outerjoin(AgentProgress, AgentProgress.mention_id == Mention.id)
        .options(
            joinedload(Mention.agent),
            joinedload(Mention.comment).options(*AUTHORS),
        )
        .order_by(Mention.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    veil = threads.Veil(db, threads.viewer_id(caller))
    counts = steps.current(db, [mention.id for mention, _ in rows])
    return {
        "items": [
            _mention_row(db, settings, caller, veil, mention, progress, counts.get(mention.id, (None, 0))[1])
            for mention, progress in rows
        ],
        "total": total,
    }


@router.get("/api/projects/{slug}/mentionables")
def mentionables(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Who the comment box offers after `@`: the project's enabled agents (with their model label, owner and
    status; not one whose handle is the login of someone who can open the project now), then its members.
    Anyone else who can open the project is mentioned by typing their login. An agent's `can_mention` says
    whether the caller's mention would wake it (its owner's `who_can_mention`)."""
    project = caller.project(slug)
    agents = list(
        db.scalars(
            select(Agent)
            .where(Agent.project_id == project.id, Agent.disabled_at.is_(None))
            .options(joinedload(Agent.owner))
            .order_by(Agent.handle)
        )
    )
    taken = mentions.people_named(db, settings, project.id, {a.handle for a in agents})
    agents = [a for a in agents if a.handle not in taken]  # `@login` reaches the person (`mentions.resolve`)
    keys = {
        k.agent_id: k for k in db.scalars(select(AgentKey).join(Agent).where(Agent.project_id == project.id))
    }
    people = db.scalars(
        select(User)
        .join(ProjectMember, ProjectMember.user_id == User.id)
        .where(ProjectMember.project_id == project.id, User.disabled.is_(False))
        .order_by(func.lower(User.login))
    )
    items = [
        {
            "kind": "agent",
            "handle": a.handle,
            "name": a.display_name,
            "avatar_url": a.avatar_url,
            "model_label": a.model_label,
            "owner": a.owner.login,
            "runner": a.runner,
            "status": status(a, keys.get(a.id)),
            "description": a.description,
            "who_can_mention": agent_settings(a).who_can_mention,
            "can_mention": caller.share is None and may_mention(a, caller.user),
        }
        for a in agents
    ]
    items += [{"kind": "user", "handle": u.login, "name": u.name, "avatar_url": u.avatar_url} for u in people]
    return {"items": items}


# --- agents: the inbox API ------------------------------------------------------------------


def agent_auth(request: Request, db: DbSession, settings: SettingsDep) -> AgentAuth:
    """The agent behind `Authorization: Bearer cosa_...`. 401 for a missing, unknown or revoked token, 403
    when the agent cannot act (disabled; its owner disabled or out of the project), 429 over the rate limit.
    The request's transaction is ended here, so a long poll holds no database connection."""
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise HTTPException(401, "send Authorization: Bearer <agent token>")
    token = lookup_agent_token(db, header[7:].strip())
    if token is None:
        raise HTTPException(401, "invalid or revoked agent token")
    agent = token.agent
    count_request(request, agent.owner, ("agent", agent.id))
    try:
        caller = acting_caller(db, settings, agent)
    except AgentRefused as exc:
        raise HTTPException(exc.status, exc.detail) from exc
    touch(agent, token)
    db.commit()
    return AgentAuth(agent=agent, token=token, caller=caller)


AgentDep = Annotated[AgentAuth, Depends(agent_auth)]


@router.get("/api/agent/me")
def me(auth: AgentDep, db: DbSession, settings: SettingsDep) -> dict:
    return agent_inbox.whoami(db, settings, auth)


def _take(state: State, agent_id: int, token_id: int, after: int | None, limit: int) -> list[dict]:
    """One look at the inbox in its own session, checked like a request of its own: AgentRefused when the
    token was revoked or the agent can no longer act (disabled; its owner disabled, out of the project or
    asked to sign in again). Marks the agent seen, so one listening on a long stream stays online."""
    settings = site_secrets.current(state)  # the access check needs the App the first-run setup stored
    with state.sessionmaker() as db:
        agent = db.get(Agent, agent_id)
        token = db.get(AgentToken, token_id)
        if agent is None or token is None or token.revoked_at is not None:
            raise AgentRefused(401, "the agent token was revoked")
        acting_caller(db, settings, agent)
        touch(agent, token)  # take() commits
        items = agent_inbox.take(db, settings, agent, after=after, limit=limit)
        return jsonable_encoder(items)


@router.get("/api/agent/inbox")
async def get_inbox(
    request: Request,
    auth: AgentDep,
    wait: Annotated[int, Query(ge=0, le=MAX_WAIT)] = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> dict:
    """The open mentions (pending, delivered, and working ones nobody finished), oldest first; pending ones
    are marked delivered. With `?wait=N` (at most 60 seconds) an empty inbox waits up to N seconds for a
    mention to arrive (a long poll)."""
    state, agent_id = request.app.state, auth.agent.id
    token_id = auth.token.id if auth.token is not None else 0
    deadline = time.monotonic() + wait
    while True:
        try:
            items = await anyio.to_thread.run_sync(_take, state, agent_id, token_id, None, limit)
        except AgentRefused as exc:
            raise HTTPException(exc.status, exc.detail) from exc
        if items or time.monotonic() >= deadline or await request.is_disconnected():
            return {"items": items}
        await anyio.sleep(min(POLL_SECONDS, max(0.0, deadline - time.monotonic())))


def _stops(state: State, agent_id: int, since: Any) -> list[dict[str, Any]]:
    """The agent's mentions people stopped since `since`: `{mention_id, by}` (`by` their login)."""
    with state.sessionmaker() as db:
        rows = db.execute(
            select(Mention.id, User.login)
            .outerjoin(User, User.id == Mention.stopped_by_id)
            .where(Mention.agent_id == agent_id, Mention.status == "stopped", Mention.finished_at > since)
            .order_by(Mention.id)
        ).all()
        return [{"mention_id": mention_id, "by": login} for mention_id, login in rows]


def _event(kind: str, data: Any, event_id: int | None = None) -> str:
    lines = [f"id: {event_id}"] if event_id is not None else []
    lines += [f"event: {kind}", f"data: {json.dumps(data, separators=(',', ':'))}"]
    return "\n".join(lines) + "\n\n"


@router.get("/api/agent/events")
async def events(
    request: Request,
    auth: AgentDep,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
) -> StreamingResponse:
    """Server-Sent Events: a `mention` event (id = the mention's id, data = the inbox item) for each mention as
    it arrives, a `heartbeat` every 25 seconds. A client that reconnects with `Last-Event-ID` gets the open
    mentions after that one; without it, every open mention first (a runner that stopped mid-answer picks
    its `working` ones up again). The stream ends after 10 minutes (reconnect), or with a `closed` event
    once the agent can no longer act (the token revoked, the agent disabled, its owner out of the project:
    checked every round, as each request is).

    A `stop` event (`{mention_id, by}`, no `id:` line, so it never moves the runner's cursor) tells the
    runner a person stopped one of its mentions: each stop since the stream opened (on connect, of the last
    10 minutes), once per stream."""
    after = int(last_event_id) if last_event_id and last_event_id.isdigit() else None
    state, agent_id = request.app.state, auth.agent.id
    token_id = auth.token.id if auth.token is not None else 0

    async def stream() -> AsyncIterator[str]:
        cursor = after
        started = beat = time.monotonic()
        since, stopped = utcnow() - steps.STOPS_FOR, set()
        yield "retry: 5000\n\n"
        while time.monotonic() - started < STREAM_SECONDS:
            try:
                items = await anyio.to_thread.run_sync(_take, state, agent_id, token_id, cursor, 20)
            except AgentRefused as exc:
                yield _event("closed", {"detail": exc.detail})
                return
            for item in items:
                cursor = item["id"]
                yield _event("mention", item, cursor)
            for stop in await anyio.to_thread.run_sync(_stops, state, agent_id, since):
                if stop["mention_id"] not in stopped:
                    stopped.add(stop["mention_id"])
                    yield _event("stop", stop)
            if time.monotonic() - beat >= HEARTBEAT_SECONDS:
                beat = time.monotonic()
                yield _event("heartbeat", {"at": int(time.time())})
            if await request.is_disconnected():
                return
            await anyio.sleep(POLL_SECONDS)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _closed(exc: agent_inbox.Closed) -> JSONResponse:
    """409 on a finished mention: today's `detail` and the mention's `status` (a runner stops on `stopped`)."""
    return JSONResponse({"detail": exc.detail, "status": exc.status}, status_code=409)


@router.post("/api/agent/mentions/{mention_id}/steps")
def post_steps(mention_id: int, body: StepsBody, auth: AgentDep, db: DbSession) -> Any:
    """Add the runner's steps (think, tool, note), or update them by key: a retried request changes nothing."""
    try:
        return agent_inbox.post_steps(db, auth.agent, mention_id, body.steps)
    except agent_inbox.Closed as exc:
        return _closed(exc)


@router.post("/api/agent/mentions/{mention_id}/progress")
def post_progress(mention_id: int, body: ProgressBody, auth: AgentDep, db: DbSession) -> Any:
    try:
        return agent_inbox.progress(db, auth.agent, mention_id, body.text)
    except agent_inbox.Closed as exc:
        return _closed(exc)


@router.post("/api/agent/mentions/{mention_id}/reply", status_code=201)
def post_reply(mention_id: int, body: ReplyBody, auth: AgentDep, db: DbSession, settings: SettingsDep) -> Any:
    usage = body.usage.model_dump() if body.usage is not None else None
    try:
        return agent_inbox.reply(
            db, settings, auth, mention_id, body.body, model_label=body.model_label, via=body.via, usage=usage
        )
    except agent_inbox.Closed as exc:
        return _closed(exc)


@router.post("/api/agent/mentions/{mention_id}/ack")
def post_ack(mention_id: int, body: NoteBody, auth: AgentDep, db: DbSession) -> Any:
    try:
        return agent_inbox.finish(db, auth.agent, mention_id, "acked", body.note)
    except agent_inbox.Closed as exc:
        return _closed(exc)


@router.post("/api/agent/mentions/{mention_id}/fail")
def post_fail(mention_id: int, body: NoteBody, auth: AgentDep, db: DbSession) -> Any:
    try:
        return agent_inbox.finish(db, auth.agent, mention_id, "failed", body.note)
    except agent_inbox.Closed as exc:
        return _closed(exc)
