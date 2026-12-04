"""Agents: rows, settings, tokens, the caller an agent acts as, and their JSON shapes.

An agent belongs to one project and acts there for its owner: it sees what its owner can see in that
project, and nothing more (`agent_caller` caps the role at `viewer`, so admin-only rows such as deleted runs
stay hidden). It stops working the moment it is disabled, its owner is disabled or can no longer open the
project, or the project is deleted.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import string
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.auth import decrypt_token, encrypt_token, ensure_access
from cosmos.config import Settings
from cosmos.github_app.installations import CI_LOGIN_SUFFIX
from cosmos.models import (
    Agent,
    AgentKey,
    AgentProgress,
    AgentStep,
    AgentToken,
    AgentUsage,
    Comment,
    Highlight,
    Mention,
    ProjectInvite,
    Run,
    User,
)
from cosmos.oauth import deadline_transport, guarded_transport, plain_url
from cosmos.projects import Caller, Opened, first_project, load_caller, project_roles

HANDLE_PATTERN = r"^[a-z0-9][a-z0-9-]{1,30}$"
RESERVED_HANDLES = frozenset(
    {"cosmos", "system", "all", "here", "everyone", "channel", "agent", "agents", "new"}
)
"""Handles nobody may take: `cosmos` signs the system's own comments, `new` is the add page's path, the rest
read like group mentions."""
TOKEN_PREFIX = "cosa_"
TOKEN_ALPHABET = string.ascii_lowercase + string.digits
ONLINE_FOR = timedelta(minutes=2)
"""An agent seen this recently is online."""
SEEN_EVERY = timedelta(seconds=30)
"""`last_seen_at` and a token's `last_used_at` are written at most this often."""
OPEN_STATUSES = ("pending", "delivered", "working")
WORKING_FOR = timedelta(minutes=5)
"""An agent with a step, a progress line or a delivery this recent on a delivered or working mention is at
work (spec 15 §4.3 `activity`)."""
LAST_ANSWERS = 20
"""Answers looked through for the newest one the caller may see."""
TEMPLATES = ("triage", "explain", "diff", "judge")
WHO_CAN_MENTION = ("project", "owner", "listed")
LOGIN_PATTERN = r"^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$"
"""A GitHub login, lower-cased."""
MAX_MENTION_LOGINS = 50
AVATAR_HOST = "avatars.githubusercontent.com"
"""The only avatar host the web app's CSP loads images from."""
SYSTEM_VIA = "cosmos"
"""`via` of the comments cosmos posts itself, which have no author (the auto-triage comment)."""


def utcnow() -> datetime:
    return datetime.now(UTC)


def today() -> date:
    return utcnow().date()


class AgentRefused(Exception):
    """An agent that cannot act now (disabled, its owner gone, its project closed to the owner)."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


# --- settings -------------------------------------------------------------------------------


class AgentSettings(BaseModel):
    """`agents.settings`: an agent's limits, its template and its webhook. Unknown keys are refused."""

    model_config = ConfigDict(extra="forbid")

    max_pending: int = Field(5, ge=1, le=50)
    """Open mentions it may have; more are expired at once with a note."""
    max_steps: int = Field(20, ge=1, le=50)
    """Hosted: model calls per answer."""
    max_output_tokens: int = Field(2000, ge=100, le=32_000)
    """Hosted: output tokens per model call."""
    daily_replies: int = Field(50, ge=1, le=10_000)
    """Hosted: replies per day (UTC)."""
    daily_tokens: int = Field(2_000_000, ge=1000, le=1_000_000_000)
    """Hosted: input and output tokens per day (UTC)."""
    template: Literal["triage", "explain", "diff", "judge"] | None = None
    """Hosted: the instructions it starts from (`cosmos.agents.templates`); None: `explain`."""
    instructions: str = Field("", max_length=4000)
    """Hosted: the owner's own instructions, after the template's."""
    webhook_url: str | None = Field(None, max_length=2000)
    """Gets `POST {event: "mention", mention_id}` for each new mention, signed (`webhooks`)."""
    who_can_mention: Literal["project", "owner", "listed"] = "project"
    """Whose mentions wake it: anyone who can comment in the project, its owner only, or its owner and the
    people of `mention_logins` (`mention_refusal`)."""
    mention_logins: list[str] = Field(default_factory=list, max_length=MAX_MENTION_LOGINS)
    """With `listed`: the GitHub logins, besides its owner's, whose mentions wake it."""
    auto_triage: bool = True
    """Whether the project's auto-triage (cosmos's own mention when a run is ready) may wake it, besides
    `who_can_mention` being `project`."""

    @field_validator("mention_logins")
    @classmethod
    def _logins(cls, value: list[str]) -> list[str]:
        logins: list[str] = []
        for raw in value:
            login = raw.strip().lstrip("@").lower()
            if not re.fullmatch(LOGIN_PATTERN, login):
                raise ValueError(f"{raw[:40]!r} is not a GitHub login")
            if login not in logins:
                logins.append(login)
        return sorted(logins)

    @field_validator("webhook_url")
    @classmethod
    def _webhook(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        value = value.strip()
        parts = urlsplit(value)
        # the rules of redirect URIs: printable ASCII, no user info, no escapes
        if parts.scheme not in ("http", "https") or not parts.hostname or not plain_url(value):
            raise ValueError("the webhook URL must be an http(s) URL with a plain host name")
        return value


def agent_settings(agent: Agent) -> AgentSettings:
    """The agent's settings with defaults filled in; a stored value that no longer validates is dropped, but
    who may wake it falls back to its owner alone, never to the whole project."""
    stored = agent.settings if isinstance(agent.settings, dict) else {}
    known = {key: value for key, value in stored.items() if key in AgentSettings.model_fields}
    try:
        return AgentSettings.model_validate(known)
    except ValidationError as exc:
        bad = {str(e["loc"][0]) for e in exc.errors() if e["loc"]}
        kept = {key: value for key, value in known.items() if key not in bad}
        if bad & {"who_can_mention", "mention_logins"}:
            kept.update(who_can_mention="owner", mention_logins=[])
        try:
            return AgentSettings.model_validate(kept)
        except ValidationError:
            return AgentSettings(who_can_mention="owner")


BRIDGE_DEFAULTS: dict[str, Any] = {"who_can_mention": "owner", "auto_triage": False}
"""The settings a new `bridge` agent starts with unless its owner sets others: it runs on its owner's machine,
so only its owner wakes it, and an uploaded run (whose transcripts anyone who can upload writes) wakes it only
once its owner opts in. Stored on the agent (they are not the defaults), so agents made before keep theirs."""


def merge_settings(agent: Agent, changes: dict[str, Any]) -> AgentSettings:
    """The agent's settings with `changes` applied; ValidationError when they do not validate."""
    return AgentSettings.model_validate({**agent_settings(agent).model_dump(), **changes})


def may_mention(agent: Agent, user: User | None) -> bool:
    """Whether a mention on `user`'s behalf wakes the agent under its `who_can_mention` (None: cosmos itself,
    as auto-triage, which only an agent open to the project answers)."""
    prefs = agent_settings(agent)
    if user is None:
        return prefs.who_can_mention == "project" and prefs.auto_triage
    if prefs.who_can_mention == "project":
        return True
    if user.id == agent.owner_id:
        return True
    return prefs.who_can_mention == "listed" and user.login.lower() in prefs.mention_logins


def triage_refusal(agent: Agent) -> str | None:
    """Why the project's auto-triage cannot wake the agent, or None when it can."""
    prefs = agent_settings(agent)
    if prefs.who_can_mention != "project":
        return (
            f"@{agent.handle} answers only the people its owner chose; its owner can open it to the project"
        )
    if not prefs.auto_triage:
        return f"@{agent.handle} does not take auto-triage; its owner can switch that on in its settings"
    return None


def mention_refusal(agent: Agent, users: list[User | None]) -> str | None:
    """Why a mention made on behalf of `users` (each must be allowed: `may_mention`) does not wake the agent,
    as its note; None when it does."""
    if all(may_mention(agent, user) for user in users):
        return None
    prefs = agent_settings(agent)
    if prefs.who_can_mention == "project":  # only cosmos's own auto-triage mention is refused
        return f"not woken: @{agent.handle} does not take auto-triage ({agent.owner.login} can change that)"
    who = "its owner" if prefs.who_can_mention == "owner" else "its owner and listed people"
    return f"not woken: @{agent.handle} answers only {who} ({agent.owner.login} can change that)"


# --- names ----------------------------------------------------------------------------------


def handle_problem(db: Session, settings: Settings, project_id: int, handle: str) -> str | None:
    """Why `handle` cannot name a new agent of the project, or None (a taken handle is checked apart).

    A handle may not be the GitHub login of anyone who can open the project, whatever gives them access (a
    member row, site admin, ALLOWED_LOGINS for the first project) or will (an invite): `@login` resolves to
    the agent first, so that person could no longer be mentioned there."""
    if not re.fullmatch(HANDLE_PATTERN, handle):
        return "a handle is 2 to 31 lower-case letters, digits and dashes, starting with a letter or digit"
    if handle in RESERVED_HANDLES:
        return f"@{handle} is reserved"
    people = db.scalars(select(User).where(func.lower(User.login) == handle))
    opens = any(project_id in project_roles(db, settings, user) for user in people)
    invited = db.scalar(
        select(ProjectInvite.id).where(
            ProjectInvite.project_id == project_id, ProjectInvite.github_login == handle
        )
    )
    first = first_project(db)
    listed = handle in settings.admin_login_set or (
        first is not None and first.id == project_id and handle in settings.allowed_login_set
    )
    if opens or invited is not None or listed:
        return f"@{handle} is the GitHub login of someone who can open this project; choose another handle"
    return None


def avatar_problem(url: str | None) -> str | None:
    if url is None:
        return None
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.hostname != AVATAR_HOST or not plain_url(url):
        return f"an avatar must be an https://{AVATAR_HOST}/ image (the only host the web app loads)"
    return None


def find_agent(db: Session, project_id: int, handle: str) -> Agent | None:
    """The project's agent of that handle. A deleted agent has none: its handle names nobody, or the agent
    that took it since."""
    if "\x00" in handle:  # names no agent, and a Postgres text value cannot hold it
        return None
    return db.scalar(
        select(Agent).where(
            Agent.project_id == project_id, Agent.handle == handle.lower(), Agent.deleted_at.is_(None)
        )
    )


# --- tokens ---------------------------------------------------------------------------------


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _random(n: int) -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(n))


def create_agent_token(db: Session, agent: Agent) -> tuple[AgentToken, str]:
    """A new token `cosa_<prefix8>_<secret32>` for the agent: the row and the plaintext (shown once)."""
    while True:
        prefix = _random(8)
        if db.scalar(select(AgentToken.id).where(AgentToken.prefix == prefix)) is None:
            break
    plaintext = f"{TOKEN_PREFIX}{prefix}_{_random(32)}"
    row = AgentToken(agent_id=agent.id, prefix=prefix, token_hash=hash_token(plaintext))
    db.add(row)
    db.flush()
    return row, plaintext


def lookup_agent_token(db: Session, token: str) -> AgentToken | None:
    """The live token row for `token`, or None (unknown, malformed or revoked)."""
    parts = token.split("_")
    if len(parts) != 3 or parts[0] != TOKEN_PREFIX[:-1] or len(parts[1]) != 8:
        return None
    row = db.scalar(select(AgentToken).where(AgentToken.prefix == parts[1]))
    if row is None or row.revoked_at is not None:
        return None
    if not hmac.compare_digest(row.token_hash, hash_token(token)):
        return None
    return row


def touch(agent: Agent, token: AgentToken | None = None) -> bool:
    """Mark the agent seen (and its token used); True when a row changed (then commit)."""
    now = utcnow()
    changed = False
    if agent.last_seen_at is None or now - agent.last_seen_at >= SEEN_EVERY:
        agent.last_seen_at = now
        changed = True
    if token is not None and (token.last_used_at is None or now - token.last_used_at >= SEEN_EVERY):
        token.last_used_at = now
        changed = True
    return changed


# --- acting -----------------------------------------------------------------------------------


def agent_caller(db: Session, settings: Settings, agent: Agent) -> Caller:
    """The caller an agent acts as: its owner, limited to the agent's project as a `viewer`, and an app (a live
    run is hidden until it is ready unless the project allows it, `Caller.hides`).

    Raises AgentRefused when the agent cannot act: disabled, its project deleted, its owner disabled or no
    longer able to open the project.
    """
    project = agent.project
    if agent.disabled_at is not None:
        raise AgentRefused(403, f"@{agent.handle} is disabled")
    if project.deleted_at is not None:
        raise AgentRefused(403, f"the project of @{agent.handle} was deleted")
    owner = agent.owner
    if owner.disabled or owner.login.endswith(CI_LOGIN_SUFFIX):  # a CI bot user owns no agent (spec 02)
        raise AgentRefused(403, f"the owner of @{agent.handle} is disabled")
    opened = load_caller(db, settings, owner, agent.project_id).opened
    if agent.project_id not in opened:
        raise AgentRefused(
            403, f"the owner of @{agent.handle} ({owner.login}) can no longer open project {project.slug}"
        )
    return Caller(
        user=owner,
        site_admin=False,
        opened={agent.project_id: Opened(project, "viewer")},
        token_project_id=agent.project_id,
        app=True,
    )


def acting_caller(db: Session, settings: Settings, agent: Agent) -> Caller:
    """`agent_caller` after re-checking its owner's access as a request of theirs would
    (`cosmos.auth.ensure_access`: repo memberships are re-checked every ACCESS_CHECK_MINUTES), so an agent
    stops acting once its owner lost the repo that gave them the project, even if they never sign in again.

    Raises AgentRefused (403 when the owner must sign in to cosmos again)."""
    try:
        ensure_access(db, settings, agent.owner)
    except HTTPException as exc:
        if exc.status_code == 401:
            raise AgentRefused(403, f"the owner of @{agent.handle} must sign in to cosmos again") from exc
        raise AgentRefused(exc.status_code, str(exc.detail)) from exc
    return agent_caller(db, settings, agent)


@dataclass
class AgentAuth:
    """An authenticated agent request: the agent, the token it used and the caller it acts as."""

    agent: Agent
    token: AgentToken | None
    caller: Caller


def can_edit(caller: Caller, agent: Agent) -> bool:
    """Owners and project admins edit and disable an agent."""
    return agent.owner_id == caller.user.id or caller.can(agent.project_id, "admin")


def disabled_by_admin(agent: Agent) -> bool:
    """Disabled by someone other than its owner (a project or site admin, or a user since deleted)."""
    return agent.disabled_at is not None and agent.disabled_by_id != agent.owner_id


def can_enable(caller: Caller, agent: Agent) -> bool:
    """Whether `caller` may enable the agent again (and, as its owner, mint its tokens while it is
    disabled): an admin's disable is undone only by a project admin, so its owner cannot run it again."""
    if not can_edit(caller, agent):
        return False
    return not disabled_by_admin(agent) or caller.can(agent.project_id, "admin")


# --- secrets at rest ------------------------------------------------------------------------


def encrypt(settings: Settings, value: str) -> str:
    """Encrypt a key or webhook secret like users' GitHub tokens (`cosmos.auth.encrypt_token`)."""
    return encrypt_token(settings, value)


def decrypt(settings: Settings, value: str | None) -> str | None:
    return decrypt_token(settings, value)


def new_webhook_secret() -> str:
    """`cosw_` and 40 letters and digits (the secret scanner knows the prefix)."""
    return "cosw_" + _random(40)


# --- outbound HTTP --------------------------------------------------------------------------


OUTBOUND_TRANSPORT: httpx.BaseTransport | None = None
"""Replaces the network for `outbound_client` (tests set an `httpx.MockTransport`; never set in production)."""


def outbound_client(settings: Settings, timeout: float, deadline: float, **kwargs: Any) -> httpx.Client:
    """A client for URLs an agent's owner chose (webhooks, model providers, OpenAI-compatible servers): it
    connects only to public addresses (checked when it connects, so DNS rebinding cannot reach a private one)
    unless AGENT_PRIVATE_URLS allows the local network; no proxies from the environment; no redirects.

    Every connection ends by `deadline` (time.monotonic), however slowly the server sends its answer:
    httpx's own `timeout` applies to each read, so a server trickling a byte at a time would hold the worker
    forever. Callers also cap how much of an answer they read."""
    if OUTBOUND_TRANSPORT is not None:
        kwargs["transport"] = OUTBOUND_TRANSPORT
    elif settings.agent_private_urls:
        kwargs["transport"] = deadline_transport(deadline)
    else:
        kwargs["transport"] = guarded_transport(deadline=deadline)
    return httpx.Client(timeout=timeout, trust_env=False, follow_redirects=False, **kwargs)


def https_problem(settings: Settings, url: str) -> str | None:
    """Why `url` (a webhook or model server an owner chose) may not be used: plain http, unless
    AGENT_PRIVATE_URLS allows servers on the local network, which often have no TLS."""
    if url.startswith("http://") and not settings.agent_private_urls:
        return "use https (http is only for COSMOS_AGENT_PRIVATE_URLS servers)"
    return None


# --- shapes ---------------------------------------------------------------------------------


def status(agent: Agent, key: AgentKey | None = None, now: datetime | None = None) -> str:
    """`disabled`; `online` (a hosted agent with a key, or one seen in the last 2 minutes); else `offline`."""
    if agent.disabled_at is not None:
        return "disabled"
    if agent.runner == "hosted":
        return "online" if key is not None else "offline"
    now = now or utcnow()
    return "online" if agent.last_seen_at and now - agent.last_seen_at < ONLINE_FOR else "offline"


def at_work(db: Session, agent_id: int, now: datetime | None = None) -> tuple[Mention, datetime] | None:
    """The agent's delivered or working mention with the newest step, progress line or delivery, and when
    that was, if it was within the last 5 minutes."""
    now = now or utcnow()
    latest = func.greatest(
        Mention.delivered_at,
        func.max(AgentProgress.updated_at),
        func.max(AgentStep.started_at),
        func.max(AgentStep.finished_at),
    )
    row = db.execute(
        select(Mention, latest)
        .outerjoin(AgentProgress, AgentProgress.mention_id == Mention.id)
        .outerjoin(AgentStep, AgentStep.mention_id == Mention.id)
        .where(Mention.agent_id == agent_id, Mention.status.in_(("delivered", "working")))
        .group_by(Mention.id)
        .order_by(latest.desc().nulls_last(), Mention.id.desc())
        .limit(1)
    ).first()
    if row is None or row[1] is None or now - row[1] > WORKING_FOR:
        return None
    return row[0], row[1]


def activity(db: Session, agent: Agent, key: AgentKey | None = None, now: datetime | None = None) -> str:
    """`working` (at work on a mention: `at_work`), `ready` (online), `away`, `needs_key` (hosted without a
    key) or `off` (switched off)."""
    if agent.disabled_at is not None:
        return "off"
    key = key if key is not None else db.get(AgentKey, agent.id)
    if agent.runner == "hosted" and key is None:
        return "needs_key"
    if at_work(db, agent.id, now) is not None:
        return "working"
    return "ready" if status(agent, key, now) == "online" else "away"


def _shown_thread(db: Session, caller: Caller | None, comment: Comment) -> bool:
    """Whether the caller may see the (non-ask) thread a comment is in: a live run's, not veiled for them."""
    from cosmos import threads

    if caller is None or caller.user is None or comment.deleted_at is not None:
        return False
    if comment.run_id is not None:
        run = db.get(Run, comment.run_id)
        if run is None or run.deleted_at is not None:
            return False
    veil = threads.Veil(db, threads.viewer_id(caller))
    return not veil.hides(comment.target_type, comment.target_id, comment.study_id)


def now_json(db: Session, settings: Settings, agent: Agent, caller: Caller | None) -> dict[str, Any] | None:
    """`Agent.now`: the mention it is at work on. Its thread and step only for whoever may see them: an ask's
    for its asker (not while it is held from them, `steps.visible`), a thread for those it is not hidden
    from."""
    from cosmos.agents import steps

    found = at_work(db, agent.id)
    if found is None:
        return None
    mention, _ = found
    comment = mention.comment
    private = comment.target_type == "ask"
    if private:
        shown = caller is not None and steps.visible(db, caller, mention) is not None
    else:
        shown = _shown_thread(db, caller, comment)
    thread = None
    if shown:
        thread = (
            steps.ask_link(db, settings, comment) if private else steps.thread_link(db, settings, comment)
        )
    step = steps.current(db, [mention.id]).get(mention.id, (None, 0))[0] if shown else None
    return {
        "mention_id": mention.id,
        "private": private,
        "thread": thread,
        "step": steps.step_json(step) if step is not None else None,
        "since": mention.started_at or mention.delivered_at,
    }


def last_answer_json(
    db: Session, settings: Settings, agent: Agent, caller: Caller | None
) -> dict[str, Any] | None:
    """`Agent.last_answer`: its newest answer in a thread the caller may see; never an ask."""
    from cosmos.agents import steps

    answers = db.scalars(
        select(Comment)
        .join(Mention, Mention.answered_comment_id == Comment.id)
        .where(
            Mention.agent_id == agent.id,
            Comment.deleted_at.is_(None),
            Comment.target_type != "ask",
        )
        .order_by(Comment.created_at.desc(), Comment.id.desc())
        .limit(LAST_ANSWERS)
    )
    for comment in answers:
        if _shown_thread(db, caller, comment):
            return {
                "comment_id": comment.id,
                "at": comment.created_at,
                "thread": steps.thread_link(db, settings, comment),
            }
    return None


def last_via(db: Session, agent: Agent) -> str | None:
    """The runner that sent the agent's newest reply ("Claude Code"), or None."""
    return db.scalar(
        select(Comment.via)
        .join(Mention, Mention.answered_comment_id == Comment.id)
        .where(Mention.agent_id == agent.id)
        .order_by(Comment.created_at.desc(), Comment.id.desc())
        .limit(1)
    )


def person(user: User | None) -> dict[str, Any] | None:
    if user is None:
        return None
    return {"login": user.login, "name": user.name, "avatar_url": user.avatar_url}


def key_json(key: AgentKey | None) -> dict[str, Any] | None:
    """A hosted agent's provider and model; never the key."""
    if key is None:
        return None
    return {
        "provider": key.provider,
        "model": key.model,
        "base_url": key.base_url,
        "created_at": key.created_at,
        "last_used_at": key.last_used_at,
    }


def usage_json(row: AgentUsage | None) -> dict[str, int]:
    if row is None:
        return {"replies": 0, "input_tokens": 0, "output_tokens": 0}
    return {"replies": row.replies, "input_tokens": row.input_tokens, "output_tokens": row.output_tokens}


def token_json(row: AgentToken) -> dict[str, Any]:
    return {
        "id": row.id,
        "prefix": row.prefix,
        "created_at": row.created_at,
        "last_used_at": row.last_used_at,
        "revoked_at": row.revoked_at,
    }


def agent_json(
    db: Session, settings: Settings, agent: Agent, caller: Caller | None = None, *, detail: bool = False
) -> dict[str, Any]:
    """`Agent`: who it is, who runs it, its state, its limits and today's use. Its owner and the project's
    admins also see its webhook URL and instructions; with `detail` they see its tokens and 14 days of use."""
    key = db.get(AgentKey, agent.id)
    editor = caller is not None and can_edit(caller, agent)
    prefs = agent_settings(agent).model_dump()
    if not editor:
        prefs.pop("webhook_url")
        prefs.pop("instructions")
        prefs.pop("mention_logins")
    open_mentions = db.scalar(
        select(func.count())
        .select_from(Mention)
        .where(Mention.agent_id == agent.id, Mention.status.in_(OPEN_STATUSES))
    )
    body: dict[str, Any] = {
        "handle": agent.handle,
        "project": agent.project.slug,
        "display_name": agent.display_name,
        "description": agent.description,
        "avatar_url": agent.avatar_url,
        "runner": agent.runner,
        "model_label": agent.model_label,
        "owner": person(agent.owner),
        "status": status(agent, key),
        "last_seen_at": agent.last_seen_at,
        "created_at": agent.created_at,
        "disabled_at": agent.disabled_at,
        "disabled_by": person(agent.disabled_by) if agent.disabled_at is not None else None,
        "can_enable": agent.disabled_at is not None and caller is not None and can_enable(caller, agent),
        "settings": prefs,
        "webhook": bool(agent_settings(agent).webhook_url),
        "webhook_secret_set": agent.webhook_secret_enc is not None,
        "key": key_json(key),
        "usage_today": usage_json(db.get(AgentUsage, (agent.id, today()))),
        "open_mentions": open_mentions or 0,
        "is_owner": caller is not None and agent.owner_id == caller.user.id,
        "can_edit": editor,
        "can_mention": caller is not None and caller.share is None and may_mention(agent, caller.user),
        "activity": activity(db, agent, key),
        "now": now_json(db, settings, agent, caller),
        "last_answer": last_answer_json(db, settings, agent, caller),
        "via": last_via(db, agent),
    }
    if detail:
        since = today() - timedelta(days=13)
        usage = db.scalars(
            select(AgentUsage)
            .where(AgentUsage.agent_id == agent.id, AgentUsage.day >= since)
            .order_by(AgentUsage.day)
        )
        body["usage"] = [{"day": row.day.isoformat(), **usage_json(row)} for row in usage]
        body["highlights"] = highlight_totals(db, agent.id)
        if editor:
            tokens = db.scalars(
                select(AgentToken).where(AgentToken.agent_id == agent.id).order_by(AgentToken.id.desc())
            )
            body["tokens"] = [token_json(row) for row in tokens]
    return body


def highlight_totals(db: Session, agent_id: int) -> dict[str, Any]:
    """What became of the agent's live highlight proposals (docs/specs/12-l2-review.md §12.4): how many a person
    confirmed, how many a member said were not right, and the median time from proposal to confirmation (over
    the proposals confirmed since `0023`, which keep their confirm time; null with none). Totals only: no
    per-member numbers."""
    live = (Highlight.author_agent_id == agent_id, Highlight.deleted_at.is_(None))
    confirmed, not_right = db.execute(
        select(
            func.count().filter(Highlight.confirmed_by.is_not(None)),
            func.count().filter(Highlight.rejected_at.is_not(None)),
        ).where(*live)
    ).one()
    median = db.scalar(
        select(
            func.percentile_cont(0.5).within_group(
                func.extract("epoch", Highlight.confirmed_at - Highlight.created_at)
            )
        ).where(*live, Highlight.confirmed_at.is_not(None))
    )
    return {
        "confirmed": confirmed or 0,
        "not_right": not_right or 0,
        "median_ms_to_confirm": round(float(median) * 1000) if median is not None else None,
    }


def author_json(agent: Agent) -> dict[str, Any]:
    """An agent as a comment's author (see `cosmos.api.shapes.comment_json`)."""
    return {
        "kind": "agent",
        "login": agent.handle,
        "avatar_url": agent.avatar_url,
        "handle": agent.handle,
        "display_name": agent.display_name,
        "model_label": agent.model_label,
        "runner": agent.runner,
        "owner": agent.owner.login if agent.owner else None,
        "disabled": agent.disabled_at is not None,
        "deleted": agent.deleted_at is not None,
    }


def record_usage(
    db: Session, agent_id: int, *, replies: int = 0, input_tokens: int = 0, output_tokens: int = 0
) -> None:
    """Add to the agent's use today (flushed)."""
    values = {"replies": replies, "input_tokens": input_tokens, "output_tokens": output_tokens}
    db.execute(
        insert(AgentUsage)
        .values(agent_id=agent_id, day=today(), **values)
        .on_conflict_do_update(
            index_elements=["agent_id", "day"],
            set_={name: getattr(AgentUsage, name) + value for name, value in values.items()},
        )
    )
    db.flush()
