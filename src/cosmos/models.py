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
    Double,
    Enum,
    ForeignKey,
    Identity,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TSVECTOR
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

SITE_ROLES = ("user", "site_admin")
PROJECT_ROLES = ("viewer", "uploader", "admin")
MEMBER_SOURCES = ("repo", "invite")
REQUEST_STATUSES = ("pending", "approved", "declined")
TOKEN_SCOPES = ("full", "upload")
RUN_STATUSES = ("running", "uploading", "queued", "parsing", "ready", "failed")
LIVE_SAMPLE_STATES = ("running", "done", "error", "dropped")
SAMPLE_LIVE_STATES = ("running", "done", "error")
FILE_KINDS = ("eval", "results", "findings", "report", "manifest", "other", "image", "markdown")
MESSAGE_KINDS = ("chat", "channel", "agent")
AUDITOR_TURN_KINDS = ("auditor", "seat")
COMMENT_TARGETS = ("run", "sample", "branch", "message", "range", "study", "claim", "ask", "block")
SHARE_TARGETS = ("run", "sample", "branch", "range")
JOB_STATUSES = ("queued", "running", "done", "failed")
OAUTH_CLIENT_KINDS = ("cimd", "dcr")
OAUTH_TOKEN_KINDS = ("access", "refresh")
FEEDBACK_KINDS = ("bug", "idea", "question")
FEEDBACK_STATUSES = ("new", "triaged", "planned", "done", "wontfix")
JUDGE_AUDIT_LABELS = ("yes", "no", "cant_tell")
INSTALLATION_TARGETS = ("all", "selected")
NOTIFICATION_KINDS = (
    "mention",
    "reply",
    "run_ready",
    "regression",
    "feedback_status",
    "highlight_confirmed",
    "saved_search",
)
NOTIFICATION_CHANNELS = ("web", "email")
AGENT_RUNNERS = ("bridge", "hosted", "external")
AGENT_PROVIDERS = ("anthropic", "openai", "openrouter", "openai_compatible")
MENTION_STATUSES = ("pending", "delivered", "working", "answered", "acked", "failed", "expired", "stopped")
THREAD_STATUSES = ("open", "resolved")
THREAD_MARKS = ("resolved", "reopened")
AGENT_STEP_KINDS = ("read", "write", "think", "tool", "note")
AGENT_STEP_SOURCES = ("runner", "cosmos")
AGENT_STEP_STATUSES = ("running", "done", "failed", "stopped")
ASK_CONTEXTS = ("project", "run", "sample", "branch", "message", "range", "study", "claim", "block")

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
    email: Mapped[str | None] = mapped_column(Text)
    """Where notification emails go: the GitHub account's public email from a login, or what the user set
    on their notification settings."""
    email_chosen: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """The user set or cleared `email` themselves: logins no longer fill it."""
    review_blind: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """Open a study in blind review while it has claims the user has not answered (spec 12 §12.2)."""


class LoginPin(Base):
    """The GitHub account first seen with each login (lower-cased). GitHub frees a renamed or deleted
    account's login for anyone to register, so what COSMOS_ADMIN_LOGINS and COSMOS_ALLOWED_LOGINS grant by
    login goes only to this account (`projects.holds_listed_login`)."""

    __tablename__ = "login_pins"

    login: Mapped[str] = mapped_column(Text, primary_key=True)
    github_id: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = _created()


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


class ProjectVisit(Base):
    """When a person last opened a project, and the start of their "since you were here" (`since`). Written
    only for session callers by `cosmos.visits.record` (spec 14 §4.2)."""

    __tablename__ = "project_visits"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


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
    health: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """`cosmos.health.run_health`: {level, samples: {clean, notice, dirty}, flags, severity, warnings};
    empty until the run is loaded (or, for runs loaded before health existed, until `cosmos health`)."""
    source: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """How the run arrived: `{via: "cli"}`, or from CI `{via: "ci", repository, repository_id, workflow,
    run_id, run_attempt, actor, event, ref, head_sha, pr}` (`cosmos.github_app.oidc`); `{}` before 0007."""
    factors: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """The factors the run's variants vary: [{key, label, values: [{value, label}], source}] (spec 11)."""
    study_id: Mapped[int | None] = mapped_column(ForeignKey("studies.id", ondelete="SET NULL"), index=True)
    """The L2 study the run's manifest names (`manifest.study`), set when the run is loaded (spec 12)."""
    study_experiment: Mapped[str | None] = mapped_column(Text)
    """`exp-<n>` for an experiment run of a study."""
    study_role: Mapped[str | None] = mapped_column(Text)
    """`experiment` or `audit` (the run holding L2's own log and `study/*.json`)."""
    live: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    """A live run's state (docs/specs/21-live-runs.md): `{opened_at, ended_at, end_state, last_event_at,
    samples_total, client: {inspect, plugin}, stream: on|off|stalled, steer}`; null for a run that never
    streamed. Kept once the run is ready, for the record."""
    partial: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """A stalled live run closed without an upload: it keeps what arrived (`cosmos.live_runs.sweep`)."""

    project: Mapped[Project] = relationship()
    commit: Mapped[Commit | None] = relationship()
    uploader: Mapped[User | None] = relationship()
    files: Mapped[list[RunFile]] = relationship(back_populates="run", order_by="RunFile.path")
    study: Mapped[Study | None] = relationship()


class Study(Base):
    """One L2 audit (spec 12 §12.1): its experiment runs and its audit run join it by `manifest.study.id`,
    in any order, and the first to be loaded creates it."""

    __tablename__ = "studies"
    __table_args__ = (UniqueConstraint("project_id", "external_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    external_id: Mapped[str] = mapped_column(Text)
    """`manifest.study.id`: the audit's directory name and start time."""
    name: Mapped[str] = mapped_column(Text, server_default="")
    brief: Mapped[str | None] = mapped_column(Text)
    """The brief's text, from the audit run's `study/brief.json`."""
    created_at: Mapped[datetime] = _created()

    project: Mapped[Project] = relationship()


class Claim(Base):
    """One of an L2 study's claims (spec 12 §12.2), from its audit run's `study/claims.json`: rebuilt by
    `cosmos.claims.refresh_claims` whenever a run of the study is loaded, in place by `idx`. People's answers
    stay with it only while its `kind`, `text` and `fields` read the same: a refresh that changes any of them
    deletes its answers first."""

    __tablename__ = "claims"
    __table_args__ = (UniqueConstraint("study_id", "idx"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    study_id: Mapped[int] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"))
    idx: Mapped[int] = mapped_column(Integer)
    """Its place in `claims.json`, from 1."""
    kind: Mapped[str] = mapped_column(Text)
    fields: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """The kind's own fields (`a`, `b`, `target`, `direction`, `variant`, `k`, `n`) and `basis`."""
    verdict: Mapped[str] = mapped_column(Text)
    reasons: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    citations: Mapped[list[Any]] = mapped_column(server_default=text("'[]'::jsonb"))
    """[{ref, text, resolved: {kind, url, label, ...} | null, reason?}], resolved at load."""
    recount: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """cosmos's own count (`cosmos.claims.recount`); null for `existence` and `other` claims."""
    created_at: Mapped[datetime] = _created()
    # Last: the name `text` would hide sqlalchemy's `text()` from the columns after it.
    text: Mapped[str] = mapped_column(Text, server_default="")
    """The claim in L2's words."""


class ClaimReview(Base):
    """A person's answer to a claim: supported, not supported or can't tell. A changed answer is a new row
    whose `revision_of` is the person's first answer, which is kept."""

    __tablename__ = "claim_reviews"
    __table_args__ = (Index("ix_claim_reviews_claim_id_user_id", "claim_id", "user_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    claim_id: Mapped[int] = mapped_column(ForeignKey("claims.id", ondelete="CASCADE"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    judgement: Mapped[str] = mapped_column(Text)
    blind: Mapped[bool] = mapped_column(Boolean)
    """Given in blind review, before L2's verdict and the recount were shown."""
    ms_to_answer: Mapped[int | None] = mapped_column(Integer)
    revision_of: Mapped[int | None] = mapped_column(ForeignKey("claim_reviews.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = _created()


class StudyReveal(Base):
    """A member has seen a study's conclusions (spec 17 §4.1): by answering every claim, by choosing to, or
    for a reason a later feature records (`via`)."""

    __tablename__ = "study_reveals"

    study_id: Mapped[int] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    revealed_at: Mapped[datetime] = _created()
    via: Mapped[str] = mapped_column(Text)


class StudyBlind(Base):
    """A member started blind review of a study (spec 17 §4.1): from then until they have seen it, its
    conclusions are veiled for them. A member with no row sees them at once."""

    __tablename__ = "study_blinds"

    study_id: Mapped[int] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    started_at: Mapped[datetime] = _created()


class Blob(Base):
    """A stored file, deduplicated by sha256.

    `storage_key` is NULL while the blob has been announced by an upload but not received yet.
    """

    __tablename__ = "blobs"
    __table_args__ = (
        CheckConstraint(
            "image_type IS NULL OR image_type IN ('png', 'jpeg', 'webp')", name="ck_blobs_image_type"
        ),
    )

    sha256: Mapped[str] = mapped_column(Text, primary_key=True)
    size: Mapped[int] = mapped_column(BigInteger)
    content_type: Mapped[str | None] = mapped_column(Text)
    storage_key: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When the stored bytes passed the secret scan (NULL: received before scanning covered all files)."""
    image_type: Mapped[str | None] = mapped_column(Text)
    """`png`, `jpeg` or `webp` once a run file's blob is validated as an image (spec 16 §4.1); else NULL."""
    image_width: Mapped[int | None] = mapped_column(Integer)
    image_height: Mapped[int | None] = mapped_column(Integer)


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
    __table_args__ = (
        UniqueConstraint("run_id", "scenario", "condition", "epoch", "sample_id"),
        Index("ix_samples_run_id_health_level", "run_id", text("(health ->> 'level')")),
    )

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
    health: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """`cosmos.health.sample_health`: {level, flags: {name: count}, severity, ignored?}."""
    agent_values: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """Each agent's scalar values: {agent: {"<scorer>": value, "<scorer>.<field>": value}}
    (`cosmos.ingest.values`); an incomplete value is null."""
    agent_values_incomplete: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """{agent: {key: reason}} for each null of `agent_values`."""
    live_state: Mapped[str | None] = mapped_column(_enum("sample_live_state", SAMPLE_LIVE_STATES))
    """Set while the row is a provisional parse of a live sample; NULL once parsed from the run's files."""

    run: Mapped[Run] = relationship()


class RunKey(Base):
    """A live run's key (`cosk_<prefix8>_<secret32>`, stored hashed): it sends that run's samples and events
    and nothing else, and stops working 24 hours after the run ends (`cosmos.live_runs`)."""

    __tablename__ = "run_keys"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    prefix: Mapped[str] = mapped_column(Text, unique=True)
    key_hash: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """Set when the run ends (`end`, an upload adopting it, or closed as partial); NULL while it runs."""


class LiveSample(Base):
    """A sample of a live run as its sender announced it, with what its stored events add up to."""

    __tablename__ = "live_samples"
    __table_args__ = (UniqueConstraint("run_id", "eval_path", "sample_id", "epoch"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"))
    eval_path: Mapped[str] = mapped_column(Text)
    task: Mapped[str | None] = mapped_column(Text)
    sample_id: Mapped[str] = mapped_column(Text)
    epoch: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(
        _enum("live_sample_state", LIVE_SAMPLE_STATES), server_default="running"
    )
    started_at: Mapped[datetime] = _created()
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_seq: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    """The highest `seq` stored."""
    bytes: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    """Bytes of its stored event rows (gzip, as stored): the per-sample cap counts these."""
    unzipped_bytes: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    """Bytes of its stored events as received (unzipped): what a provisional parse of it reads. The unzipped
    caps count these, and the parse spaces out the parses of a large sample by them."""
    parsed_seq: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    """The mark below which the provisional parse has seen every event (spec 21 §5.1): the highest `seq` it
    read, lowered by a batch stored below it and by the sample's end (`live_runs.parse_again`)."""
    parsed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When its last provisional parse read it."""
    sample_fk: Mapped[int | None] = mapped_column(ForeignKey("samples.id", ondelete="SET NULL"))
    """Its provisional `samples` row, once parsed."""


class RunEvent(Base):
    """One event a live sample's sender sent: gzip of its NDJSON line, kept until the run's final parse."""

    __tablename__ = "run_events"

    live_sample_id: Mapped[int] = mapped_column(
        ForeignKey("live_samples.id", ondelete="CASCADE"), primary_key=True
    )
    seq: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    data: Mapped[bytes] = mapped_column(LargeBinary)


class LiveEval(Base):
    """The header of one log of a live run: Inspect's eval spec as the sender had it when the log's first
    sample started. The provisional parse reads it in place of the log file's own header."""

    __tablename__ = "live_evals"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), primary_key=True)
    eval_path: Mapped[str] = mapped_column(Text, primary_key=True)
    header: Mapped[dict[str, Any]] = mapped_column(JSONB)


class RunComparison(Base):
    """A cached `cosmos.health.compare` of a run with a baseline, under the rules whose digest it keeps.
    Dropped when either run is loaded again; a change of the rules makes it stale."""

    __tablename__ = "run_comparisons"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), primary_key=True)
    base_run_id: Mapped[int] = mapped_column(
        ForeignKey("runs.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    rules_hash: Mapped[str] = mapped_column(Text)
    result: Mapped[dict[str, Any]]
    computed_at: Mapped[datetime] = _created()


class ResultCheck(Base):
    """One chance check on a run's results (spec 11): Fisher's exact test between two cells of one measure
    and target, by a person or an agent. Every check is kept, so the run can say how many were tried."""

    __tablename__ = "result_checks"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"))
    measure: Mapped[str] = mapped_column(Text)
    target: Mapped[str] = mapped_column(Text)
    a: Mapped[dict[str, Any]]
    """The first cell: {rows, row, row_label, cols, col, col_label, count_as} (`cosmos.api.results`)."""
    b: Mapped[dict[str, Any]]
    k_a: Mapped[int] = mapped_column(Integer)
    n_a: Mapped[int] = mapped_column(Integer)
    k_b: Mapped[int] = mapped_column(Integer)
    n_b: Mapped[int] = mapped_column(Integer)
    p: Mapped[float] = mapped_column(Double)
    created_at: Mapped[datetime] = _created()


class JudgeAudit(Base):
    """A check of one scorer field against people's blind labels (spec 12 §12.3): a seeded random sample of
    a run's samples, stratified by the results cells it was drawn from. `cosmos.judge_audits`."""

    __tablename__ = "judge_audits"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    scorer: Mapped[str] = mapped_column(Text)
    field: Mapped[str] = mapped_column(Text)
    """The measure (`cosmos.results`) the judge's label is read from, e.g. `outcome.uses`."""
    cells: Mapped[list[Any]]
    """[{target, rows, row, row_label, cols, col, col_label, count_as, asked, drawn}], in the order drawn."""
    per_cell: Mapped[int] = mapped_column(Integer)
    question: Mapped[str] = mapped_column(Text)
    seed: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = _created()


class JudgeAuditItem(Base):
    """One drawn sample of an audit, for the target of its cell; `position` is its number in the audit,
    which routes use instead of the sample id."""

    __tablename__ = "judge_audit_items"
    __table_args__ = (UniqueConstraint("audit_id", "position"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    audit_id: Mapped[int] = mapped_column(ForeignKey("judge_audits.id", ondelete="CASCADE"))
    sample_id: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    cell: Mapped[int] = mapped_column(Integer)
    """The index in `JudgeAudit.cells` it was drawn from (its target, row and column)."""


class JudgeAuditLabel(Base):
    """A person's label of one audit item: yes, no or can't tell. One per person per item."""

    __tablename__ = "judge_audit_labels"

    item_id: Mapped[int] = mapped_column(
        ForeignKey("judge_audit_items.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    label: Mapped[str] = mapped_column(_enum("judge_audit_label", JUDGE_AUDIT_LABELS))
    ms_to_answer: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = _created()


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
    sequence: Mapped[int | None] = mapped_column(Integer)
    """A channel post's `sequence` in Orbit's store: how L2 cites a post (`post N`, spec 12 §12.2)."""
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
    study_id: Mapped[int | None] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), index=True)
    """The study of a `study` or `claim` comment, or of a block comment on a study's document (spec 15 §4.2)."""
    ask_id: Mapped[int | None] = mapped_column(ForeignKey("asks.id", ondelete="SET NULL"), index=True)
    """The ask an `ask` comment belongs to (spec 15 §4.5)."""
    anchor: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """A block comment's `{doc, key, kind, heading, excerpt}`, written when it is created (spec 16 §4.7); NULL
    for every other target."""

    author: Mapped[User | None] = relationship()
    author_agent: Mapped[Agent | None] = relationship()


class ThreadState(Base):
    """A thread's status (spec 15 §4.2): a row exists once the thread on a target was first resolved."""

    __tablename__ = "thread_states"
    __table_args__ = (UniqueConstraint("project_id", "target_type", "target_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    target_type: Mapped[str] = mapped_column(_enum("comment_target", COMMENT_TARGETS))
    target_id: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(_enum("thread_status", THREAD_STATUSES), server_default="open")
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = _created()


class ThreadMark(Base):
    """A thread resolved or reopened, by whom and with which comment: the marks in the thread's history."""

    __tablename__ = "thread_marks"
    __table_args__ = (
        Index("ix_thread_marks_project_id_target_type_target_id", "project_id", "target_type", "target_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    target_type: Mapped[str] = mapped_column(_enum("comment_target", COMMENT_TARGETS))
    target_id: Mapped[str] = mapped_column(Text)
    action: Mapped[str] = mapped_column(_enum("thread_mark", THREAD_MARKS))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    comment_id: Mapped[int | None] = mapped_column(ForeignKey("comments.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()


class LiveStream(Base):
    """One stream of the live feed (spec 15 §4.7), by `kind` and `key`. The scope columns have no foreign
    keys: rows are short-lived, and a later kind may scope by ids of tables not known yet."""

    __tablename__ = "live_streams"
    __table_args__ = (UniqueConstraint("kind", "key"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(Text)
    key: Mapped[str] = mapped_column(Text)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    run_id: Mapped[int | None] = mapped_column(Integer)
    sample_id: Mapped[int | None] = mapped_column(Integer)
    study_id: Mapped[int | None] = mapped_column(Integer)
    ask_id: Mapped[int | None] = mapped_column(Integer)
    private_user_id: Mapped[int | None] = mapped_column(Integer)
    seq: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    floor: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class LiveEvent(Base):
    """One event of a live stream, numbered by `seq` within it; the payload is opaque JSON."""

    __tablename__ = "live_events"

    stream_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("live_streams.id", ondelete="CASCADE"), primary_key=True
    )
    seq: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    writer: Mapped[str] = mapped_column(Text, server_default="server")
    data: Mapped[Any] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class Agent(Base):
    """A project member you @-mention in comments (docs/specs/05-agents.md). Its owner runs it: `bridge` (the
    owner's machine wakes a local agent CLI), `hosted` (cosmos's worker calls a model with the owner's API key)
    or `external` (anything that reads the inbox)."""

    __tablename__ = "agents"
    __table_args__ = (
        # a handle names one agent of a project at a time: a deleted agent keeps its handle for what it
        # wrote, and a new agent may take it
        Index(
            "uq_agents_live_handle",
            "project_id",
            "handle",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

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
    disabled_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    """Who disabled it. Unless that was its owner, only a project admin may enable it again (or mint its
    tokens meanwhile); a disable whose author was deleted counts as an admin's."""
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """Its last call with an agent token (online = in the last 2 minutes)."""
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When its owner or a project admin deleted it. The row stays for what it wrote (its comments, answers
    with their traces, pages, highlights and tags keep its name), disabled for good and without its tokens, key,
    webhook and settings; it is in no list, and its handle is free."""

    owner: Mapped[User] = relationship(foreign_keys=[owner_id])
    disabled_by: Mapped[User | None] = relationship(foreign_keys=[disabled_by_id])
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
    depth: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    """Place in a chain of mentions: 0 for a person's, one more for each agent that mentions the next."""
    created_at: Mapped[datetime] = _created()
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    answered_comment_id: Mapped[int | None] = mapped_column(ForeignKey("comments.id", ondelete="SET NULL"))
    note: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    input_tokens: Mapped[int | None] = mapped_column(BigInteger)
    output_tokens: Mapped[int | None] = mapped_column(BigInteger)
    stopped_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    again_of_id: Mapped[int | None] = mapped_column(
        ForeignKey("mentions.id", ondelete="SET NULL"), index=True
    )
    """The mention this one asks again (spec 15 §4.3)."""
    reads: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """Distinct targets read, by kind (`runs`, `samples`, ...), kept current as cosmos records steps."""
    behalf: Mapped[list[Any] | None] = mapped_column()
    """The user ids it was made on behalf of (null in the list: cosmos itself), which the agent's own mentions
    carry on down a chain (`cosmos.agents.mentions.on_behalf`); null for a mention made before 0033."""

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


class AgentStep(Base):
    """One step of an agent's work on a mention (spec 15 §4.3), numbered by `idx` from 1; `key` makes a
    runner's retried request idempotent."""

    __tablename__ = "agent_steps"
    __table_args__ = (UniqueConstraint("mention_id", "key"), UniqueConstraint("mention_id", "idx"))

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    mention_id: Mapped[int] = mapped_column(ForeignKey("mentions.id", ondelete="CASCADE"))
    idx: Mapped[int] = mapped_column(Integer)
    key: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(_enum("agent_step_kind", AGENT_STEP_KINDS))
    source: Mapped[str] = mapped_column(_enum("agent_step_source", AGENT_STEP_SOURCES))
    label: Mapped[str] = mapped_column(Text)
    target: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(_enum("agent_step_status", AGENT_STEP_STATUSES))
    input_tokens: Mapped[int | None] = mapped_column(Integer)
    output_tokens: Mapped[int | None] = mapped_column(Integer)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Ask(Base):
    """A person's private conversation with an agent about one place (spec 15 §4.5); its comments carry
    `ask_id`. Moving it into a thread sets the `moved_*` columns."""

    __tablename__ = "asks"
    __table_args__ = (
        Index(
            "ix_asks_user_id_project_id_context_type_context_id",
            "user_id",
            "project_id",
            "context_type",
            "context_id",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), index=True)
    context_type: Mapped[str] = mapped_column(_enum("ask_context", ASK_CONTEXTS))
    context_id: Mapped[str] = mapped_column(Text)
    context_url: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()
    moved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    moved_target_type: Mapped[str | None] = mapped_column(_enum("comment_target", COMMENT_TARGETS))
    moved_target_id: Mapped[str | None] = mapped_column(Text)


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


class ShareLink(Base):
    """A read-only link for people without an account (docs/specs/09-share-links.md). Only the token's hash
    is stored; `prefix` finds the row and names the link in lists."""

    __tablename__ = "share_links"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    """The run the target is or belongs to: a link goes with its run when the run is purged."""
    token_hash: Mapped[str] = mapped_column(Text)
    prefix: Mapped[str] = mapped_column(Text, unique=True)
    target_type: Mapped[str] = mapped_column(_enum("share_target", SHARE_TARGETS))
    target_id: Mapped[str] = mapped_column(Text)
    """As for comments: the run slug, the sample id, `<sample id>:<branch key>` or, for a range,
    `<sample id>:<branch key>:<from seq>-<to seq>`."""
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """NULL: never (only where the project's `sharing.max_days` is null)."""
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    include_comments: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    include_files: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    views: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    last_viewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note: Mapped[str | None] = mapped_column(Text)
    """For the project's members; visitors never see it."""

    project: Mapped[Project] = relationship()
    run: Mapped[Run] = relationship()
    creator: Mapped[User | None] = relationship()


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
    mention_id: Mapped[int | None] = mapped_column(ForeignKey("mentions.id", ondelete="CASCADE"), index=True)
    """The mention an agent job (`agent_reply`, `agent_webhook`) is about."""
    status: Mapped[str] = mapped_column(_enum("job_status", JOB_STATUSES), server_default="queued")
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    run_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """A queued retry is not claimed before then (`cosmos.jobs.fail`); null: at once."""
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """While running: when its worker last showed it is still at it (`cosmos.jobs.heartbeat`)."""


class Feedback(Base):
    """A bug report, idea or question sent from the feedback button (docs/specs/07-feedback.md)."""

    __tablename__ = "feedback"
    __table_args__ = (Index("ix_feedback_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), index=True)
    """The project the reporter was looking at, when they can open it."""
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(_enum("feedback_kind", FEEDBACK_KINDS))
    body: Mapped[str] = mapped_column(Text)
    context: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    """The page details the reporter chose to send (`cosmos.feedback.FeedbackContext`)."""
    screenshot_sha256: Mapped[str | None] = mapped_column(ForeignKey("blobs.sha256"))
    status: Mapped[str] = mapped_column(_enum("feedback_status", FEEDBACK_STATUSES), server_default="new")
    admin_note: Mapped[str | None] = mapped_column(Text)
    """Site admins' own note; the reporter never sees it."""
    github_issue_url: Mapped[str | None] = mapped_column(Text)
    reporter_unread: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """The status changed since the reporter last looked at their reports."""
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()

    user: Mapped[User] = relationship()
    project: Mapped[Project | None] = relationship()


class SiteSecret(Base):
    """A value the server keeps for itself, encrypted with COSMOS_SECRET_KEY (`cosmos.site_secrets`): the
    GitHub App the first-run setup registered, the setup's own state and the operator's contact address.
    An environment variable of the same name wins over a stored value."""

    __tablename__ = "site_secrets"

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    value_enc: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


class ProjectTag(Base):
    """A tag of the project's highlight vocabulary (`auditor-leak`, `realism-break`, ...), with its colour."""

    __tablename__ = "project_tags"

    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    tag: Mapped[str] = mapped_column(Text, primary_key=True)
    color: Mapped[str] = mapped_column(Text, server_default="gray")
    description: Mapped[str] = mapped_column(Text, server_default="")


class Highlight(Base):
    """A quote from a transcript saved with tags and a note: the raw material of a write-up
    (docs/specs/08-researcher-ux.md "Highlights board").

    It points at messages `seq_from` to `seq_to` of a branch; `quote_start`/`quote_end` locate the quote in
    the content of `seq_from` when it was found there verbatim. A person's highlight is confirmed by its
    author at once; one proposed by an agent or an MCP client (`author_agent_id`, `via`) waits for a person
    to confirm it (`confirmed_by` NULL until then).
    """

    __tablename__ = "highlights"
    __table_args__ = (
        Index("ix_highlights_sample_id_branch_key", "sample_id", "branch_key"),
        Index("ix_highlights_tags", "tags", postgresql_using="gin"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    sample_id: Mapped[int] = mapped_column(ForeignKey("samples.id", ondelete="CASCADE"))
    branch_key: Mapped[str] = mapped_column(Text)
    seq_from: Mapped[int] = mapped_column(Integer)
    seq_to: Mapped[int] = mapped_column(Integer)
    message_kind: Mapped[str] = mapped_column(_enum("message_kind", MESSAGE_KINDS), server_default="chat")
    """The view `seq_from` is in, so a link opens the right one (also once the run's messages are compacted)."""
    agent: Mapped[str | None] = mapped_column(Text)
    """Whose own conversation `seq_from` is in (`message_kind` agent)."""
    message_author: Mapped[str | None] = mapped_column(Text)
    """Who wrote message `seq_from`: its `messages.author` label (`agent:<id>`, `auditor-as:<id>`, `auditor`,
    or the role), kept so the board names it also once the run's messages are compacted. A load or a restore
    of the sample's messages writes it again."""
    quote: Mapped[str] = mapped_column(Text, server_default="")
    quote_start: Mapped[int | None] = mapped_column(Integer)
    quote_end: Mapped[int | None] = mapped_column(Integer)
    tags: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'::text[]"))
    note: Mapped[str] = mapped_column(Text, server_default="")
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    author_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"))
    """The agent that proposed it (docs/specs/05-agents.md)."""
    via: Mapped[str | None] = mapped_column(Text)
    """The MCP client or agent runner it came through, when not the web app."""
    confirmed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When a proposal was confirmed (null for a person's own highlight and for those confirmed before 0023)."""
    rejected_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    rejected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """A member said the proposal is not right (docs/specs/12-l2-review.md §12.4): it leaves the unconfirmed
    list, stays on record and can no longer be confirmed."""
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    author: Mapped[User | None] = relationship(foreign_keys=[author_id])
    confirmer: Mapped[User | None] = relationship(foreign_keys=[confirmed_by])
    rejecter: Mapped[User | None] = relationship(foreign_keys=[rejected_by])


class Tag(Base):
    """A short label on a run, a sample, a branch or a message (docs/specs/13-tags.md), by a person or an
    agent. `target_type` and `target_id` encode the target as comments do (`cosmos.api.comments`), without
    ranges. The same tag on the same target once per author; the vocabulary is `project_tags`, shared with
    highlights."""

    __tablename__ = "tags"
    __table_args__ = (
        # once per person and once per agent; a tag whose author was deleted (both NULL) is never in the way,
        # so deleting a user or an agent cannot fail on two of their tags colliding
        Index(
            "uq_tags_person",
            "target_type",
            "target_id",
            "tag",
            "author_id",
            unique=True,
            postgresql_where=text("author_id IS NOT NULL"),
        ),
        Index(
            "uq_tags_agent",
            "target_type",
            "target_id",
            "tag",
            "author_agent_id",
            unique=True,
            postgresql_where=text("author_agent_id IS NOT NULL"),
        ),
        Index("ix_tags_project_id_tag", "project_id", "tag"),
        Index("ix_tags_run_id", "run_id"),
        CheckConstraint("target_type::text <> 'range'", name="ck_tags_no_range"),
        CheckConstraint("author_id IS NULL OR author_agent_id IS NULL", name="ck_tags_one_author"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"))
    target_type: Mapped[str] = mapped_column(_enum("comment_target", COMMENT_TARGETS))
    target_id: Mapped[str] = mapped_column(Text)
    tag: Mapped[str] = mapped_column(Text)
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    author_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"))
    """The agent that tagged it (then `author_id` is NULL)."""
    via: Mapped[str | None] = mapped_column(Text)
    """The MCP client, agent runner or import it came through, when not the web app."""
    created_at: Mapped[datetime] = _created()

    author: Mapped[User | None] = relationship()
    author_agent: Mapped[Agent | None] = relationship()


class ReportDoc(Base):
    """The cache of one document of the reports (spec 16 §4.4): a run's Markdown file or a page, parsed into
    blocks, keyed by its document key (`study:…`, `run:…`, `page:…`)."""

    __tablename__ = "report_docs"
    __table_args__ = (
        CheckConstraint("(run_id IS NULL) <> (page_id IS NULL)", name="ck_report_docs_one_source"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    doc_key: Mapped[str] = mapped_column(Text, unique=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    """The run holding the file."""
    study_id: Mapped[int | None] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), index=True)
    """A study's document."""
    page_id: Mapped[int | None] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    source_sha256: Mapped[str] = mapped_column(Text)
    """The file's sha256, or the page's `sha256(title + body)`."""
    study_version: Mapped[str] = mapped_column(Text)
    """`none` outside a study."""
    data: Mapped[dict[str, Any]] = mapped_column(JSONB)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class Page(Base):
    """A Markdown page on a study or a run (spec 16 §4.8), written by a person or an agent. Edited in place:
    each save adds 1 to `version`, with no history."""

    __tablename__ = "pages"
    __table_args__ = (
        CheckConstraint("(study_id IS NULL) <> (run_id IS NULL)", name="ck_pages_one_target"),
        CheckConstraint("author_id IS NULL OR author_agent_id IS NULL", name="ck_pages_one_author"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    study_id: Mapped[int | None] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), index=True)
    run_id: Mapped[int | None] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text)
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    author_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"))
    edited_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    """Who saved it last, when not the author."""
    via: Mapped[str | None] = mapped_column(Text)
    """The app that saved it for its author, as `comments.via`."""
    version: Mapped[int] = mapped_column(Integer, server_default=text("1"))
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = _created()
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AnnotationImport(Base):
    """One record of L2's `annotations.jsonl` imported into a run (`POST /api/runs/{slug}/annotations`): the
    comment or tag it became, so importing it again changes nothing."""

    __tablename__ = "annotation_imports"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), primary_key=True)
    external_id: Mapped[str] = mapped_column(Text, primary_key=True)
    comment_id: Mapped[int | None] = mapped_column(ForeignKey("comments.id", ondelete="SET NULL"))
    tag_id: Mapped[int | None] = mapped_column(ForeignKey("tags.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _created()


class Notification(Base):
    """Something a user should know about: a mention, a reply, their run is ready, ... (see `cosmos.notifications`)."""

    __tablename__ = "notifications"
    __table_args__ = (Index("ix_notifications_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    """NULL for notifications that belong to no project (a feedback report's status)."""
    kind: Mapped[str] = mapped_column(_enum("notification_kind", NOTIFICATION_KINDS))
    payload: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    url: Mapped[str] = mapped_column(Text, server_default="")
    """Path in the web app (`/samples/12?branch=branch-0#msg-3`)."""
    created_at: Mapped[datetime] = _created()
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    emailed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class NotificationPref(Base):
    """A user's choice for one kind on one channel; without a row the default applies
    (`cosmos.notifications.DEFAULT_PREFS`)."""

    __tablename__ = "notification_prefs"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(_enum("notification_kind", NOTIFICATION_KINDS), primary_key=True)
    channel: Mapped[str] = mapped_column(
        _enum("notification_channel", NOTIFICATION_CHANNELS), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean)


class SavedSearch(Base):
    """A user's search in a project, run again by the worker on each new run when `notify` is set."""

    __tablename__ = "saved_searches"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(Text)
    query: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    notify: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When the worker last ran it against a new run."""
    created_at: Mapped[datetime] = _created()


class UserPasskey(Base):
    """A person's passkey (docs/specs/26-signed-requests.md §3): the public half only, which signs requests
    in their browser. Never a way to sign in. Removing one sets `revoked_at`; it does not untrust it on any
    machine."""

    __tablename__ = "user_passkeys"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    """SPKI DER."""
    alg: Mapped[int] = mapped_column(Integer)
    """The COSE algorithm: -7 (ES256), the only one accepted."""
    name: Mapped[str] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(Text)
    """`cosmos.signing.fingerprint(public_key)`, kept to find a key by it; clients compute their own."""
    backup_eligible: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    declared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When a machine (a live run in a project its owner belongs to) last said it trusts this key
    (`POST /api/passkeys/trusted`). Informational only: no check reads it as trust."""
    declared_machine: Mapped[str | None] = mapped_column(Text)
    """That machine's name as it gave it (at most 100 characters, scanned)."""


class PasskeyChallenge(Base):
    """A challenge handed out for enrolling a passkey: single use (deleted when a registration names it),
    5 minutes, swept hourly by the worker. Only its SHA-256 is kept."""

    __tablename__ = "passkey_challenges"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    challenge_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
