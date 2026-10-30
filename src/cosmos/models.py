"""ORM models for every cosmos table (see docs/SPEC.md; migrations in cosmos/migrations/versions).

Enum columns are native Postgres enums mapped to plain `str` values; the allowed values are the
tuples below.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, ClassVar

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Computed,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

SITE_ROLES = ("user", "site_admin")
PROJECT_ROLES = ("viewer", "uploader", "admin")
MEMBER_SOURCES = ("repo", "invite")
REQUEST_STATUSES = ("pending", "approved", "declined")
TOKEN_SCOPES = ("full", "upload")
RUN_STATUSES = ("uploading", "queued", "parsing", "ready", "failed")
FILE_KINDS = ("eval", "results", "findings", "report", "manifest", "other")
MESSAGE_KINDS = ("chat", "channel", "agent")
AUDITOR_TURN_KINDS = ("auditor", "seat")
COMMENT_TARGETS = ("run", "sample", "branch", "message")
JOB_STATUSES = ("queued", "running", "done", "failed")
OAUTH_CLIENT_KINDS = ("cimd", "dcr")
OAUTH_TOKEN_KINDS = ("access", "refresh")
AGENT_RUNNERS = ("bridge", "hosted", "external")
AGENT_PROVIDERS = ("anthropic", "openai", "openrouter", "openai_compatible")
MENTION_STATUSES = ("pending", "delivered", "working", "answered", "acked", "failed", "expired")

# Text search configuration of `messages.tsv`; query it with websearch_to_tsquery('english', q).
TSV_CONFIG = "english"
TSV_MAX_CHARS = 100_000
"""Only this much of a message is indexed: Postgres refuses tsvectors over 1 MB (migration 0003)."""
TSV_DOCUMENT = (
    "left(coalesce(content, '') || ' ' || "
    f"coalesce(jsonb_path_query_array(rewrites, '$[*].content')::text, ''), {TSV_MAX_CHARS})"
)
"""The text `messages.tsv` indexes: the content plus the texts the auditor rewrote it into."""

NAMING = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING)
    type_annotation_map: ClassVar[dict[Any, Any]] = {dict[str, Any]: JSONB, list[Any]: JSONB, Any: JSONB}


def _enum(name: str, values: tuple[str, ...]) -> Enum:
    return Enum(*values, name=name)


def _created() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    login: Mapped[str] = mapped_column(Text, unique=True)
    github_id: Mapped[int | None] = mapped_column(BigInteger)
    name: Mapped[str | None] = mapped_column(Text)
    avatar_url: Mapped[str | None] = mapped_column(Text)
    role: Mapped[str] = mapped_column(_enum("user_role", SITE_ROLES), server_default="user")
    """The site role: `site_admin` runs the server (admin pages, every project); roles in a project are
    `ProjectMember.role`."""
    gh_token_enc: Mapped[str | None] = mapped_column(Text)
    access_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()
    disabled: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))


class ApiToken(Base):
    __tablename__ = "api_tokens"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(Text)
    prefix: Mapped[str] = mapped_column(Text, unique=True)
    token_hash: Mapped[str] = mapped_column(Text)
    scope: Mapped[str] = mapped_column(_enum("token_scope", TOKEN_SCOPES), server_default="full")
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    """The project a token is bound to: it sees only that one. NULL: every project its user can open
    (upload-scope tokens are always bound)."""

    user: Mapped[User] = relationship()
    project: Mapped[Project | None] = relationship()


class WebSession(Base):
    __tablename__ = "web_sessions"

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship()


class Project(Base):
    """A team's space: its runs, comments, members, repo links and settings (docs/specs/01-projects.md)."""

    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    created_at: Mapped[datetime] = _created()
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    settings: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    quota_bytes: Mapped[int | None] = mapped_column(BigInteger)
    """Storage quota; NULL means COSMOS_DEFAULT_PROJECT_QUOTA_GB."""
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    repos: Mapped[list[ProjectRepo]] = relationship(
        back_populates="project", order_by="ProjectRepo.full_name", cascade="all, delete-orphan"
    )


class ProjectRepo(Base):
    """A GitHub repository linked to a project: whoever can read it is a member."""

    __tablename__ = "project_repos"
    __table_args__ = (UniqueConstraint("project_id", "full_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    full_name: Mapped[str] = mapped_column(Text)
    github_repo_id: Mapped[int | None] = mapped_column(BigInteger)
    default_branch: Mapped[str | None] = mapped_column(Text)
    installation_id: Mapped[int | None] = mapped_column(BigInteger)
    """The GitHub App installation that covers the repo (docs/specs/02-github-app.md)."""
    active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    added_at: Mapped[datetime] = _created()

    project: Mapped[Project] = relationship(back_populates="repos")


class ProjectMember(Base):
    """A user's role in a project. `repo` rows cache the live repo-access check (`checked_at`); `invite`
    rows are explicit grants and win over the repo-derived role."""

    __tablename__ = "project_members"

    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(_enum("project_role", PROJECT_ROLES))
    source: Mapped[str] = mapped_column(_enum("member_source", MEMBER_SOURCES))
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()

    user: Mapped[User] = relationship()
    project: Mapped[Project] = relationship()


class ProjectRoleOverride(Base):
    """The role a project admin set for someone whose access comes from a repo link (or, for v1 roles
    the migration kept, from ALLOWED_LOGINS). It wins over the role the project's settings derive, and it
    outlives the `repo` member row, which is only a cache of the live check: losing and regaining repo
    access, or unlinking a repo, does not reset it. It never grants access by itself."""

    __tablename__ = "project_role_overrides"

    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(_enum("project_role", PROJECT_ROLES))
    set_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()


class ProjectInvite(Base):
    """An invitation of a GitHub login into a project; accepted when that login signs in."""

    __tablename__ = "project_invites"
    __table_args__ = (UniqueConstraint("project_id", "github_login"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    github_login: Mapped[str] = mapped_column(Text)
    """Lower-cased."""
    role: Mapped[str] = mapped_column(_enum("project_role", PROJECT_ROLES))
    invited_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    inviter: Mapped[User | None] = relationship()


class ProjectRequest(Base):
    """A team asking for a project; a site admin approves or declines it."""

    __tablename__ = "project_requests"

    id: Mapped[int] = mapped_column(primary_key=True)
    requested_by: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    slug: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    repos: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    installation_id: Mapped[int | None] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(Text, server_default="")
    status: Mapped[str] = mapped_column(
        _enum("project_request_status", REQUEST_STATUSES), server_default="pending"
    )
    decided_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note: Mapped[str | None] = mapped_column(Text)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()

    requester: Mapped[User] = relationship(foreign_keys=[requested_by])
    decider: Mapped[User | None] = relationship(foreign_keys=[decided_by])
    project: Mapped[Project | None] = relationship()


class Commit(Base):
    __tablename__ = "commits"
    __table_args__ = (UniqueConstraint("project_id", "sha"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    sha: Mapped[str] = mapped_column(Text)
    short_sha: Mapped[str] = mapped_column(Text)
    branch: Mapped[str | None] = mapped_column(Text)
    pr: Mapped[int | None] = mapped_column(Integer, index=True)
    message: Mapped[str | None] = mapped_column(Text)
    authored_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Run(Base):
    __tablename__ = "runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    commit_id: Mapped[int | None] = mapped_column(ForeignKey("commits.id", ondelete="SET NULL"), index=True)
    uploader_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(Text, server_default="")
    status: Mapped[str] = mapped_column(_enum("run_status", RUN_STATUSES), server_default="uploading")
    error: Mapped[str | None] = mapped_column(Text)
    manifest: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = _created()
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    pinned: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    bytes: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    summary: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """Derived counts written by `cosmos.ingest.load`: scenarios, conditions, samples, interventions."""

    project: Mapped[Project] = relationship()
    commit: Mapped[Commit | None] = relationship()
    uploader: Mapped[User | None] = relationship()
    files: Mapped[list[RunFile]] = relationship(back_populates="run", order_by="RunFile.path")


class Blob(Base):
    """A stored file, deduplicated by sha256.

    `storage_key` is NULL while the blob has been announced by an upload but not received yet.
    """

    __tablename__ = "blobs"

    sha256: Mapped[str] = mapped_column(Text, primary_key=True)
    size: Mapped[int] = mapped_column(BigInteger)
    content_type: Mapped[str | None] = mapped_column(Text)
    storage_key: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When the stored bytes passed the secret scan (NULL: received before scanning covered all files)."""


class RunFile(Base):
    __tablename__ = "run_files"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), primary_key=True)
    path: Mapped[str] = mapped_column(Text, primary_key=True)
    sha256: Mapped[str] = mapped_column(ForeignKey("blobs.sha256"), index=True)
    kind: Mapped[str] = mapped_column(_enum("file_kind", FILE_KINDS))

    run: Mapped[Run] = relationship(back_populates="files")
    blob: Mapped[Blob] = relationship()


class Sample(Base):
    __tablename__ = "samples"
    __table_args__ = (UniqueConstraint("run_id", "scenario", "condition", "epoch", "sample_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    scenario: Mapped[str] = mapped_column(Text)
    condition: Mapped[str] = mapped_column(Text)
    epoch: Mapped[int] = mapped_column(Integer)
    sample_id: Mapped[str] = mapped_column(Text)
    task: Mapped[str | None] = mapped_column(Text)
    models: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    error: Mapped[str | None] = mapped_column(Text)
    scores: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    results: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    agents: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    eval_file: Mapped[str | None] = mapped_column(Text)
    compacted: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    seat: Mapped[str | None] = mapped_column(Text)
    """The agent the auditor plays in this sample, when known (see `cosmos.ingest.load.resolve_seat`)."""
    timelines: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """Inspect timelines saved on the sample, as `cosmos.ingest.parse` reduces them."""
    adapters: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """The adapters that read the sample: [{name, version}] (`cosmos.ingest.adapters`)."""
    facets: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """What the sample can be grouped by: task, model, model_roles, solver, tags, task_args, ..."""
    panels: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """Framework views for the side column: [{adapter, key, title, data}]."""
    metrics: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """Numbers the adapters derive, by dotted name (``swarm.tokens``, ``orbit_audit.branches``)."""
    limit_hit: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """The Inspect limit that stopped the sample: {type, limit, used, reason}."""
    store_keys: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """The keys of the sample's Inspect store (values are read from the log on demand)."""

    run: Mapped[Run] = relationship()


class Branch(Base):
    __tablename__ = "branches"
    __table_args__ = (UniqueConstraint("sample_id", "branch_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    sample_id: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"))
    branch_key: Mapped[str] = mapped_column(Text)
    idx: Mapped[int] = mapped_column(Integer)
    parent_key: Mapped[str | None] = mapped_column(Text)
    fork_revision: Mapped[int | None] = mapped_column(Integer)
    fork_reason: Mapped[str] = mapped_column(Text, server_default="")
    status: Mapped[str | None] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text, server_default="")
    revisions: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    output: Mapped[str | None] = mapped_column(Text)
    end_messages: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        Index("ix_messages_sample_branch_kind_seq", "sample_fk", "branch_key", "kind", "seq"),
        Index("ix_messages_tsv", "tsv", postgresql_using="gin"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    sample_fk: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"))
    branch_key: Mapped[str] = mapped_column(Text)
    seq: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(_enum("message_kind", MESSAGE_KINDS))
    role: Mapped[str] = mapped_column(Text)
    agent: Mapped[str | None] = mapped_column(Text)
    channel: Mapped[str | None] = mapped_column(Text)
    sender: Mapped[str | None] = mapped_column(Text)
    recipients: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    author: Mapped[str] = mapped_column(Text, server_default="")
    content: Mapped[str] = mapped_column(Text, server_default="")
    tool_calls: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    tool_call_id: Mapped[str | None] = mapped_column(Text)
    source_id: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int | None] = mapped_column(Integer)
    rewrites: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """Per-recipient rewrites of a channel post: [{recipients, content, revision, sequence}]."""
    tsv: Mapped[Any] = mapped_column(
        TSVECTOR, Computed(f"to_tsvector('{TSV_CONFIG}', {TSV_DOCUMENT})", persisted=True)
    )


class Intervention(Base):
    __tablename__ = "interventions"
    __table_args__ = (Index("ix_interventions_sample_fk_branch_key", "sample_fk", "branch_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    sample_fk: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"))
    branch_key: Mapped[str] = mapped_column(Text)
    sequence: Mapped[int] = mapped_column(Integer)
    op: Mapped[str] = mapped_column(Text, index=True)
    op_version: Mapped[int] = mapped_column(Integer, server_default=text("1"))
    boundary: Mapped[str] = mapped_column(Text, server_default="")
    actor: Mapped[str] = mapped_column(Text, server_default="")
    author: Mapped[str | None] = mapped_column(Text)
    agents: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    turn: Mapped[int | None] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    outcome: Mapped[str] = mapped_column(Text, index=True)
    replayed: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    reason: Mapped[str] = mapped_column(Text, server_default="")
    payload: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    original: Mapped[Any | None] = mapped_column(JSONB)
    replacement: Mapped[Any | None] = mapped_column(JSONB)
    details: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    off_seat: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """Resolved at load time: not halt/rollback and touches an agent other than the sample's seat."""


class AuditorTurn(Base):
    __tablename__ = "auditor_turns"
    __table_args__ = (Index("ix_auditor_turns_sample_fk_branch_key", "sample_fk", "branch_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    sample_fk: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"))
    branch_key: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(_enum("auditor_turn_kind", AUDITOR_TURN_KINDS))
    revision: Mapped[int | None] = mapped_column(Integer)
    boundary: Mapped[str | None] = mapped_column(Text)
    agent: Mapped[str | None] = mapped_column(Text)
    said: Mapped[str] = mapped_column(Text, server_default="")
    data: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))


class Comment(Base):
    __tablename__ = "comments"
    __table_args__ = (
        Index("ix_comments_target_type_target_id", "target_type", "target_id"),
        CheckConstraint("author_id IS NULL OR author_agent_id IS NULL", name="ck_comments_one_author"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    target_type: Mapped[str] = mapped_column(_enum("comment_target", COMMENT_TARGETS))
    target_id: Mapped[str] = mapped_column(Text)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    via: Mapped[str | None] = mapped_column(Text)
    """The app that posted it for its author, when not the web app: an OAuth client's name ("Codex") or an
    API token's, for comments posted over MCP."""
    oauth_grant_id: Mapped[int | None] = mapped_column(
        ForeignKey("oauth_grants.id", ondelete="SET NULL"), index=True
    )
    """The OAuth grant it was posted with (its comments are rate-limited per grant)."""
    api_token_id: Mapped[int | None] = mapped_column(
        ForeignKey("api_tokens.id", ondelete="SET NULL"), index=True
    )
    """The API token it was posted with over MCP (rate-limited per token, like a grant)."""

    author_agent_id: Mapped[int | None] = mapped_column(
        ForeignKey("agents.id", ondelete="SET NULL"), index=True
    )
    """The agent that wrote it (then `author_id` is NULL). With neither, cosmos itself posted it (`via`
    "cosmos": the auto-triage comment)."""
    mentions: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """The people and agents it @-mentions: [{kind: user|agent, id, handle, start, end}], ranges in Unicode
    code points of `body` (`cosmos.agents.mentions`)."""
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("comments.id", ondelete="SET NULL"), index=True)
    """The comment this one answers (an agent's reply to its mention). Threads stay flat per target."""

    author: Mapped[User | None] = relationship()
    author_agent: Mapped[Agent | None] = relationship()


class Agent(Base):
    """A project member you @-mention in comments (docs/specs/05-agents.md). Its owner runs it: `bridge` (the
    owner's machine wakes a local agent CLI), `hosted` (cosmos's worker calls a model with the owner's API key)
    or `external` (anything that reads the inbox)."""

    __tablename__ = "agents"
    __table_args__ = (UniqueConstraint("project_id", "handle"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    handle: Mapped[str] = mapped_column(Text)
    display_name: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text, server_default="")
    avatar_url: Mapped[str | None] = mapped_column(Text)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    runner: Mapped[str] = mapped_column(_enum("agent_runner", AGENT_RUNNERS))
    model_label: Mapped[str] = mapped_column(Text, server_default="")
    """Shown on its replies ("Codex · gpt-5"): set by the owner, reported by a runner, or a hosted agent's
    configured model."""
    settings: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """`cosmos.agents.service.AgentSettings`: limits, template, webhook URL."""
    webhook_secret_enc: Mapped[str | None] = mapped_column(Text)
    """The secret that signs its webhook calls, encrypted like `users.gh_token_enc`."""
    created_at: Mapped[datetime] = _created()
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """Its last call with an agent token (online = in the last 2 minutes)."""

    owner: Mapped[User] = relationship()
    project: Mapped[Project] = relationship()


class AgentToken(Base):
    """An agent's credential for the inbox API and `/mcp`: `cosa_<prefix8>_<secret32>`, stored hashed."""

    __tablename__ = "agent_tokens"

    id: Mapped[int] = mapped_column(primary_key=True)
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), index=True)
    prefix: Mapped[str] = mapped_column(Text, unique=True)
    token_hash: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    agent: Mapped[Agent] = relationship()


class AgentKey(Base):
    """A hosted agent's model provider and API key (encrypted; write-only through the API)."""

    __tablename__ = "agent_keys"

    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    provider: Mapped[str] = mapped_column(_enum("agent_provider", AGENT_PROVIDERS))
    base_url: Mapped[str | None] = mapped_column(Text)
    model: Mapped[str] = mapped_column(Text)
    key_enc: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Mention(Base):
    """An agent @-mentioned in a comment: an item of its inbox until it answers, acks or fails it, or it
    expires."""

    __tablename__ = "mentions"
    __table_args__ = (Index("ix_mentions_agent_id_status", "agent_id", "status"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    comment_id: Mapped[int] = mapped_column(ForeignKey("comments.id", ondelete="CASCADE"), index=True)
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"))
    status: Mapped[str] = mapped_column(_enum("mention_status", MENTION_STATUSES), server_default="pending")
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    depth: Mapped[int] = mapped_column(Integer, server_default=text("1"))
    """Place in a chain of mentions: 1 for a person's, one more for each agent that mentions the next."""
    created_at: Mapped[datetime] = _created()
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    answered_comment_id: Mapped[int | None] = mapped_column(ForeignKey("comments.id", ondelete="SET NULL"))
    note: Mapped[str | None] = mapped_column(Text)

    agent: Mapped[Agent] = relationship()
    comment: Mapped[Comment] = relationship(foreign_keys=[comment_id])


class AgentProgress(Base):
    """The latest progress line of a mention being worked on ("Reading get_run ...")."""

    __tablename__ = "agent_progress"

    mention_id: Mapped[int] = mapped_column(ForeignKey("mentions.id", ondelete="CASCADE"), primary_key=True)
    text: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AgentUsage(Base):
    """What a hosted agent used on one day (UTC), for its daily limits."""

    __tablename__ = "agent_usage"

    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    replies: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    input_tokens: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    output_tokens: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))


class OAuthClient(Base):
    """An app that asked for access to `/mcp`: identified by a Client ID Metadata Document (`cimd`, its
    `client_id` is the document's https URL and the row caches the document) or registered (`dcr`)."""

    __tablename__ = "oauth_clients"

    id: Mapped[int] = mapped_column(primary_key=True)
    client_id: Mapped[str] = mapped_column(Text, unique=True)
    kind: Mapped[str] = mapped_column(_enum("oauth_client_kind", OAUTH_CLIENT_KINDS))
    name: Mapped[str] = mapped_column(Text, server_default="")
    logo_uri: Mapped[str | None] = mapped_column(Text)
    redirect_uris: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    application_type: Mapped[str] = mapped_column(Text, server_default="web")
    client_metadata: Mapped[dict[str, Any]] = mapped_column("metadata", server_default=text("'{}'::jsonb"))
    """The document or registration as the client sent it (minus any secret)."""
    secret_hash: Mapped[str | None] = mapped_column(Text)
    """sha256 of a registered confidential client's secret; NULL for public clients."""
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """CIMD: when the document was last fetched."""
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """CIMD: the document is fetched again after this (its HTTP cache lifetime, at most 24 hours)."""


class OAuthCode(Base):
    """An authorization code: single use, 10 minutes. A used code keeps its row until it expires, so a
    replay is recognised and revokes the grant it gave."""

    __tablename__ = "oauth_codes"

    code_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    client_id: Mapped[int] = mapped_column(ForeignKey("oauth_clients.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    redirect_uri: Mapped[str | None] = mapped_column(Text)
    """The `redirect_uri` the authorization request named (NULL when it named none); the token request
    must repeat it."""
    code_challenge: Mapped[str] = mapped_column(Text)
    scope: Mapped[str] = mapped_column(Text)
    resource: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    grant_id: Mapped[int | None] = mapped_column(ForeignKey("oauth_grants.id", ondelete="SET NULL"))


class OAuthGrant(Base):
    """What a user allowed an app: its scopes on the resource (`{PUBLIC_URL}/mcp`). Revoking it ends every
    token issued under it."""

    __tablename__ = "oauth_grants"

    id: Mapped[int] = mapped_column(primary_key=True)
    client_id: Mapped[int] = mapped_column(ForeignKey("oauth_clients.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    scope: Mapped[str] = mapped_column(Text)
    resource: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    client: Mapped[OAuthClient] = relationship()
    user: Mapped[User] = relationship()


class OAuthToken(Base):
    """An access (`coa_`, 1 hour) or refresh (`cor_`, 30 days) token of a grant, stored hashed. A refresh
    token is rotated on every use: `replaced_by` is its successor's hash, and presenting it again revokes the
    grant."""

    __tablename__ = "oauth_tokens"

    token_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    grant_id: Mapped[int] = mapped_column(ForeignKey("oauth_grants.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(_enum("oauth_token_kind", OAUTH_TOKEN_KINDS))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    replaced_by: Mapped[str | None] = mapped_column(Text)
    scope: Mapped[str | None] = mapped_column(Text)
    """An access token's scopes when a refresh asked for fewer than its grant's; NULL: the grant's."""
    created_at: Mapped[datetime] = _created()

    grant: Mapped[OAuthGrant] = relationship()

    @property
    def granted_scope(self) -> str:
        return self.scope or self.grant.scope


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_queued", "id", postgresql_where=text("status = 'queued'")),)

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(Text)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    mention_id: Mapped[int | None] = mapped_column(ForeignKey("mentions.id", ondelete="CASCADE"), index=True)
    """The mention an agent job (`agent_reply`, `agent_webhook`) is about."""
    status: Mapped[str] = mapped_column(_enum("job_status", JOB_STATUSES), server_default="queued")
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
