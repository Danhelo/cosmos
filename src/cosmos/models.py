"""ORM models for every cosmos table (see docs/SPEC.md; migrations in cosmos/migrations/versions).

Enum columns are native Postgres enums mapped to plain `str` values; the allowed values are the
tuples below.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, ClassVar

from sqlalchemy import (
    BigInteger,
    Boolean,
    Computed,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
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
INSTALLATION_TARGETS = ("all", "selected")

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
    """The user's GitHub access token, encrypted with SECRET_KEY (`cosmos.auth.encrypt_token`)."""
    gh_refresh_enc: Mapped[str | None] = mapped_column(Text)
    """The GitHub App's refresh token for it (encrypted); null for OAuth app tokens, which do not expire."""
    gh_token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    gh_refresh_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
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
    __table_args__ = (
        UniqueConstraint("project_id", "full_name"),
        Index("ix_project_repos_github_repo_id", "github_repo_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    full_name: Mapped[str] = mapped_column(Text)
    github_repo_id: Mapped[int | None] = mapped_column(BigInteger)
    default_branch: Mapped[str | None] = mapped_column(Text)
    installation_id: Mapped[int | None] = mapped_column(BigInteger)
    """The GitHub App installation that covers the repo (docs/specs/02-github-app.md)."""
    active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    added_at: Mapped[datetime] = _created()
    ci: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """What the GitHub App does for the repo's CI: `upload`, `check_run`, `comment`, `pin_on_merge`
    (`cosmos.github_app.installations.RepoCI` has the defaults)."""

    project: Mapped[Project] = relationship(back_populates="repos")


class GitHubInstallation(Base):
    """An installation of the cosmos GitHub App on an account, kept in step by its webhooks."""

    __tablename__ = "github_installations"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    """GitHub's installation id."""
    account_login: Mapped[str] = mapped_column(Text)
    account_type: Mapped[str] = mapped_column(Text, server_default="User")
    target_repos: Mapped[str] = mapped_column(
        _enum("github_target_repos", INSTALLATION_TARGETS), server_default="selected"
    )
    suspended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()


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
    source: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """How the run arrived: `{via: "cli"}`, or from CI `{via: "ci", repository, repository_id, workflow,
    run_id, run_attempt, actor, event, ref, head_sha, pr}` (`cosmos.github_app.oidc`); `{}` before 0007."""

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
    __table_args__ = (Index("ix_comments_target_type_target_id", "target_type", "target_id"),)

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

    author: Mapped[User | None] = relationship()


class CheckRun(Base):
    """The `cosmos` check run the GitHub App keeps on a CI run's commit (`cosmos.github_app.checks`)."""

    __tablename__ = "check_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), unique=True)
    repo: Mapped[str] = mapped_column(Text)
    """The repository's full name when the check run was created."""
    head_sha: Mapped[str] = mapped_column(Text)
    github_check_id: Mapped[int] = mapped_column(BigInteger, index=True)
    status: Mapped[str] = mapped_column(Text)
    """`in_progress` or `completed`."""
    conclusion: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = _created()


class GitHubDelivery(Base):
    """A GitHub App webhook delivery: kept to drop redelivered ones (the newest 10,000) and handled by the
    worker's `github_event` jobs."""

    __tablename__ = "github_deliveries"
    __table_args__ = (
        Index("ix_github_deliveries_pending", "seq", postgresql_where=text("processed_at IS NULL")),
    )

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    """`X-GitHub-Delivery`."""
    seq: Mapped[int] = mapped_column(BigInteger, Identity(always=True), unique=True)
    event: Mapped[str] = mapped_column(Text)
    action: Mapped[str | None] = mapped_column(Text)
    payload: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    received_at: Mapped[datetime] = _created()
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error: Mapped[str | None] = mapped_column(Text)


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_queued", "id", postgresql_where=text("status = 'queued'")),)

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(Text)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(_enum("job_status", JOB_STATUSES), server_default="queued")
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
