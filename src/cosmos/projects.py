"""Projects and who can open them (docs/specs/01-projects.md "Access rules").

A user can open a project when they are a site admin, have an `invite` member row, can read one of its
active repo links (checked with their GitHub token and cached as a `repo` member row), or, for the first
project only (the one the migration created), are listed in ALLOWED_LOGINS. Their role is `admin` for site
admins, else the member row's: an invite's is explicit, and a repo link's is derived from the project's
settings at every check unless a project admin set it (`ProjectRoleOverride`). An allowlisted login
without a row is an `uploader` (or its override). An API token bound to a project sees only that project.
Rows of a project the caller cannot open are a 404, never a 403, so slugs and ids do not leak which
projects exist.

GitHub is asked only through `cosmos.github.repo_access`.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import ColumnElement, and_, func, not_, or_, select, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, object_session

from cosmos.config import Settings
from cosmos.github import RepoAccess, repo_access
from cosmos.health.rules import HealthRules
from cosmos.models import (
    PROJECT_ROLES,
    Blob,
    LiveSample,
    LoginPin,
    Project,
    ProjectInvite,
    ProjectMember,
    ProjectRepo,
    ProjectRoleOverride,
    Run,
    RunEvent,
    RunFile,
    Sample,
    User,
)

SLUG_PATTERN = r"^[a-z0-9][a-z0-9-]{1,38}$"
RESERVED_SLUGS = frozenset({"api", "auth", "admin", "settings", "p", "s", "runs", "samples", "new"})
REPO_PATTERN = r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"
ROLE_RANK = {role: rank for rank, role in enumerate(PROJECT_ROLES)}
ALLOWLIST_ROLE = "uploader"
"""The first project's role for an ALLOWED_LOGINS login without a member row (v1's default role)."""

ProjectRole = Literal["viewer", "uploader", "admin"]


def utcnow() -> datetime:
    return datetime.now(UTC)


MAX_SHARE_DAYS = 365
"""The longest a share link may live, whatever a project allows."""

GridKey = Literal["scenario", "condition", "task", "model"]
"""What a run page grid can group samples by: their names, or the task and model they ran
(`SampleSummary.facets`)."""


class GridSettings(BaseModel):
    """The run page's sample grid (docs/specs/03-inspect-ingest.md): its rows and its columns."""

    model_config = ConfigDict(extra="forbid")

    rows: GridKey
    cols: GridKey

    @model_validator(mode="after")
    def _two_keys(self) -> GridSettings:
        if self.rows == self.cols:
            raise ValueError("rows and cols must group by different keys")
        return self


class SharingSettings(BaseModel):
    """Share links (docs/specs/09-share-links.md): off until a project admin turns them on."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    """Members with the uploader role may create links, and links open. Turning it off closes every link
    (they open again when it is turned back on, unless they expired or were revoked)."""
    max_days: int | None = Field(30, ge=1, le=MAX_SHARE_DAYS)
    """The longest a link may live, from its creation; it holds for the links already made too (a PATCH
    shortens them, `cosmos.sharing.cap_links`). None: links may also never expire."""


class AgentProjectSettings(BaseModel):
    """`settings.agents` (docs/specs/05-agents.md): how the project uses its agents."""

    model_config = ConfigDict(extra="forbid")

    on_run_ready: str | None = Field(None, pattern=r"^[a-z0-9][a-z0-9-]{1,30}$")
    """The handle of an agent of the project that cosmos mentions on every run that becomes ready."""


class LiveSettings(BaseModel):
    """`settings.live` (docs/specs/21-live-runs.md): who sees a run while it is live."""

    model_config = ConfigDict(extra="forbid")

    visible_to_agents: bool = False
    """Agent tokens, MCP clients and OAuth apps see a live run and its provisional samples before it is
    `ready` (spec 20, rule R15). Share links never do."""


class ReportSettings(BaseModel):
    """`settings.reports` (docs/specs/16-reports.md, 4.9): how uploaded HTML reports are shown."""

    model_config = ConfigDict(extra="forbid")

    scripts: bool = True
    """Uploaded pages run their scripts, in a sandboxed frame with no network. Off: the frame and the files
    endpoint serve them under a CSP that runs no script (read on every request)."""


class ProjectSettings(BaseModel):
    """`projects.settings`. Later specs add their own keys; unknown keys are refused so typos show."""

    model_config = ConfigDict(extra="forbid")

    repo_role: Literal["viewer", "uploader"] = "uploader"
    """The role of people who join through a repo link."""
    repo_admins_are_admins: bool = False
    """Repo admins become project admins."""
    default_branch: str | None = Field(None, min_length=1, max_length=255)
    """Overrides the repos' default branch (used by run health, docs/specs/06-health.md)."""
    grid: GridSettings | None = None
    """The run page grid of every run in the project; None: the run layout's (Scenario x Condition for
    ma-auto-evals runs, Task x Model for other Inspect logs)."""
    health: HealthRules | None = None
    """Run health rules (docs/specs/06-health.md): flag severities and regression rules; None: the defaults.
    Changed through `PUT /api/projects/{slug}/health-rules`, which also recomputes the runs' health."""
    feedback_share_slug: bool = False
    """GitHub issues made from feedback sent in this project name it (docs/specs/07-feedback.md); they may be
    readable outside the project, so they leave the slug out by default."""
    sharing: SharingSettings = Field(default_factory=SharingSettings)
    """Share links; replaced as a whole by a PATCH (keys left out take their defaults)."""
    notify_webhook_url: str | None = Field(None, max_length=500, pattern=r"^https://[^\s/@]+/\S*$")
    """A Slack or Discord incoming webhook (https) told when a run is ready or failed
    (docs/specs/08-researcher-ux.md "Notifications"); shown to project admins only."""
    agents: AgentProjectSettings = Field(default_factory=AgentProjectSettings)
    """Auto-triage: the agent mentioned when a run is ready."""
    live: LiveSettings = Field(default_factory=LiveSettings)
    """Live runs; replaced as a whole by a PATCH."""
    reports: ReportSettings = Field(default_factory=ReportSettings)
    """Uploaded HTML reports; replaced as a whole by a PATCH, like `sharing`."""


def project_settings(project: Project) -> ProjectSettings:
    """The project's settings with defaults filled in; stored values that no longer validate are ignored."""
    stored = project.settings if isinstance(project.settings, dict) else {}
    known = {key: value for key, value in stored.items() if key in ProjectSettings.model_fields}
    try:
        return ProjectSettings.model_validate(known)
    except ValidationError:
        return ProjectSettings()


# --- names ----------------------------------------------------------------------------------


def slug_problem(slug: str) -> str | None:
    """Why `slug` cannot name a project, or None."""
    if not re.fullmatch(SLUG_PATTERN, slug):
        return (
            "a project slug is 2 to 39 lower-case letters, digits and dashes, starting with a letter or digit"
        )
    if slug in RESERVED_SLUGS:
        return f"{slug!r} is reserved"
    return None


def normalise_repo(full_name: str) -> str:
    """`owner/name` from what a user typed (a github.com URL works too); raises ValueError."""
    value = full_name.strip().removesuffix(".git").strip("/")
    value = re.sub(r"^(https?://)?(www\.)?github\.com/", "", value, flags=re.IGNORECASE)
    if not re.fullmatch(REPO_PATTERN, value) or len(value) > 200:
        raise ValueError(f"{full_name!r} is not a GitHub repository (owner/name)")
    return value


def slug_from_repo(access_repo: str) -> tuple[str, str]:
    """(slug, name) of the first project: the repo's name when it makes a valid slug, else `default`."""
    name = access_repo.strip().strip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")[:39].rstrip("-")
    if slug_problem(slug) is not None:
        return "default", "default"
    return slug, name


# --- the first project ----------------------------------------------------------------------

FIRST_PROJECT_ID = 1
"""The project the migration to projects created, as the first row of the new table. ALLOWED_LOGINS and dev
logins without `?project=` apply to it alone. Ids are never reused, so once it is deleted they apply to no
project, never to the next oldest one, which belongs to another team."""


def first_project(db: Session) -> Project | None:
    """The first project (`FIRST_PROJECT_ID`) while it is live."""
    project = db.get(Project, FIRST_PROJECT_ID)
    return project if project is not None and project.deleted_at is None else None


# --- roles ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Opened:
    """A project the caller can open, with their role in it."""

    project: Project
    role: str


def pin_login(db: Session, login: str, github_id: int) -> None:
    """Remember the GitHub account first seen with `login`; a later account with the same login changes
    nothing."""
    db.execute(
        insert(LoginPin)
        .values(login=login.lower(), github_id=github_id)
        .on_conflict_do_nothing(index_elements=["login"])
    )


def holds_listed_login(db: Session | None, user: User, entries: dict[str, int | None]) -> bool:
    """Whether `user` holds an entry of COSMOS_ADMIN_LOGINS or COSMOS_ALLOWED_LOGINS (`entries`): their login
    is listed and, with a `login:github_id` entry, their GitHub account is that one; with a bare login, it is
    the account first seen with that login (`LoginPin`), so whoever registers a login GitHub freed later
    gets nothing. A row with no GitHub account yet (a dev login, or made before its first sign-in) holds it
    by login."""
    key = user.login.lower()
    if key not in entries:
        return False
    wanted = entries[key]
    if wanted is not None:
        return user.github_id == wanted
    if user.github_id is None:
        return True
    pinned = db.get(LoginPin, key) if db is not None else None
    return pinned is None or pinned.github_id == user.github_id


@dataclass(frozen=True)
class SiteAdmin:
    """A site admin, and whether COSMOS_ADMIN_LOGINS covers them (`site_admins`)."""

    login: str
    github_id: int | None
    covered: bool
    """Their login is listed and they hold it (`holds_listed_login`)."""
    suspect: bool
    """Their login is listed bare, but the GitHub account first seen with it is another one: cosmos 1.x made
    whoever signed in with a listed login a site admin, so a login GitHub freed and someone else registered
    may have left this account a stored `site_admin` role."""


def site_admins(db: Session, settings: Settings) -> list[SiteAdmin]:
    """Every enabled site admin (a stored `site_admin` role, or a held COSMOS_ADMIN_LOGINS entry), by login.
    Nothing is changed: an operator reviews those not `covered` (an admin promoted by hand is one too)."""
    entries = settings.admin_login_entries
    users = db.scalars(
        select(User).where(
            User.disabled.is_(False), (User.role == "site_admin") | (func.lower(User.login).in_(entries))
        )
    ).all()
    found = []
    for user in sorted(users, key=lambda u: u.login.lower()):
        covered = holds_listed_login(db, user, entries)
        if not covered and user.role != "site_admin":
            continue
        pin = db.get(LoginPin, user.login.lower())
        suspect = (
            not covered
            and entries.get(user.login.lower(), 0) is None
            and pin is not None
            and user.github_id is not None
            and pin.github_id != user.github_id
        )
        found.append(SiteAdmin(user.login, user.github_id, covered, suspect))
    return found


def is_site_admin(settings: Settings, user: User) -> bool:
    if user.role == "site_admin":
        return True
    return holds_listed_login(object_session(user), user, settings.admin_login_entries)


def project_roles(db: Session, settings: Settings, user: User) -> dict[int, Opened]:
    """Every live project the user can open, by id (oldest first), with their role in it."""
    if is_site_admin(settings, user):
        projects = db.scalars(select(Project).where(Project.deleted_at.is_(None)).order_by(Project.id))
        return {p.id: Opened(p, "admin") for p in projects}
    rows = db.execute(
        select(Project, ProjectMember.role)
        .join(ProjectMember, ProjectMember.project_id == Project.id)
        .where(ProjectMember.user_id == user.id, Project.deleted_at.is_(None))
        .order_by(Project.id)
    )
    opened = {project.id: Opened(project, role) for project, role in rows}
    if holds_listed_login(db, user, settings.allowed_login_entries):
        first = first_project(db)
        if first is not None and first.id not in opened:
            role = role_override(db, first.id, user.id) or ALLOWLIST_ROLE
            opened = dict(sorted({**opened, first.id: Opened(first, role)}.items()))
    return opened


def has_role(role: str | None, wanted: str) -> bool:
    return role is not None and ROLE_RANK[role] >= ROLE_RANK[wanted]


@dataclass(frozen=True)
class ShareScope:
    """What a share link reaches (docs/specs/09-share-links.md): a run and its samples, one sample (a range
    link lands on a range in it), or one branch of a sample. Nothing else of the project."""

    link_id: int
    run_id: int
    sample_id: int | None = None
    """None for a run link: every sample of the run."""
    branch_key: str | None = None
    """A branch link: no other branch of the sample, nor what spans them all (timelines, the store, the
    sample's own comments)."""
    comments: bool = False
    files: bool = False
    """The run's stored files (reports, raw logs) and the store values read from a sample's log."""


def live_until_ready(run: Run) -> bool:
    """A live run that is not `ready` yet: `running`, or adopted by an upload that is still being parsed (or
    whose parse failed), so its rows are the provisional ones. Members only (spec 20, rule R15)."""
    return run.status == "running" or (run.live is not None and run.status != "ready")


LIVE_UNTIL_READY: ColumnElement[bool] = or_(
    Run.status == "running", and_(Run.live.is_not(None), Run.status != "ready")
)
"""`live_until_ready` in SQL."""


@dataclass
class Caller:
    """Who is calling and which projects they can open (a bound API token: only its own; a share link: its
    target only, see `share`)."""

    user: User | None
    """None only for a share-link visitor, who reaches nothing but the shared endpoints."""
    site_admin: bool
    """Site admin, and not limited to one project by a bound token."""
    opened: dict[int, Opened]
    token_project_id: int | None = None
    share: ShareScope | None = None
    """Set for an anonymous visitor through a share link: a viewer of the link's project who reaches the
    link's target and what is under it (`reaches_run`, `reaches_sample`, `reaches_branch`), and no project
    by slug or in lists."""
    app: bool = False
    """Set for an agent (its token, or a hosted agent) and for every MCP caller (an OAuth app or an API token
    on `/mcp`): they do not see a live run until it is ready (`hides`), unless the project allows it."""

    @property
    def project_ids(self) -> list[int]:
        return [] if self.share else list(self.opened)

    def role(self, project_id: int) -> str | None:
        opened = self.opened.get(project_id)
        return opened.role if opened else None

    def can(self, project_id: int, role: str = "viewer") -> bool:
        return has_role(self.role(project_id), role)

    def find(self, slug: str) -> Opened | None:
        if self.share:
            return None
        return next((o for o in self.opened.values() if o.project.slug == slug), None)

    def project(self, slug: str, role: str = "viewer") -> Project:
        """The project `slug`: 404 when the caller cannot open it, 403 when their role is too low."""
        opened = self.find(slug)
        if opened is None:
            raise HTTPException(404, "project not found")
        self.require(opened.project.id, role)
        return opened.project

    def require(self, project_id: int, role: str, missing: str = "not found") -> None:
        """404 (`missing`) when the caller cannot open the project, 403 when their role is too low."""
        opened = self.opened.get(project_id)
        if opened is None:
            raise HTTPException(404, missing)
        if not has_role(opened.role, role):
            raise HTTPException(403, f"requires the {role} role in project {opened.project.slug}")

    def require_account(self, what: str) -> None:
        """403 for a token bound to a project: `what` covers the whole account, beyond that project (its
        other projects, its GitHub access, its email), which a token handed to CI must not reach."""
        if self.token_project_id is not None:
            raise HTTPException(403, f"a token bound to a project cannot {what}")

    def scope(self, slug: str | None) -> list[int]:
        """Project ids a list endpoint covers: `?project=<slug>` alone, else every project the caller opens."""
        if slug:
            return [self.project(slug).id]
        return self.project_ids

    def slug(self, project_id: int) -> str:
        return self.opened[project_id].project.slug

    # A member reaches everything of the projects they open; a share link only its target.

    def hides_live(self, project_id: int) -> bool:
        """Live runs of the project are hidden from this caller: a share link always, an app (`app`) unless
        the project's `live.visible_to_agents` is on (spec 20, rule R15)."""
        if self.share is not None:
            return True
        if not self.app:
            return False
        opened = self.opened.get(project_id)
        return opened is None or not project_settings(opened.project).live.visible_to_agents

    def hides(self, run: Run) -> bool:
        """The run is live and hidden from this caller: a 404, as for a run they cannot open."""
        return live_until_ready(run) and self.hides_live(run.project_id)

    def shown_runs(self) -> ColumnElement[bool]:
        """The SQL condition on `Run` that leaves out the live runs `hides` hides, for list queries."""
        hidden = [project_id for project_id in self.opened if self.hides_live(project_id)]
        if not hidden:
            return true()
        return or_(Run.project_id.not_in(hidden), not_(LIVE_UNTIL_READY))

    def reaches_run(self, run: Run) -> bool:
        """The run itself: its page, its files and the comments on all of it."""
        if self.hides(run):
            return False
        return self.share is None or (self.share.sample_id is None and self.share.run_id == run.id)

    def reaches_sample(self, sample: Sample, *, whole: bool = False) -> bool:
        """A sample of the run; `whole`: also what spans all its branches (timelines, the store)."""
        share = self.share
        if share is None:
            return True
        if share.run_id != sample.run_id or share.sample_id not in (None, sample.id):
            return False
        return not whole or share.branch_key is None

    def reaches_branch(self, sample: Sample, key: str) -> bool:
        share = self.share
        return self.reaches_sample(sample) and (share is None or share.branch_key in (None, key))


def share_caller(project: Project, scope: ShareScope) -> Caller:
    """The caller behind a share link: no user, a viewer of the link's project only, limited to its target
    (the lookups in `cosmos.api.shapes` check it)."""
    return Caller(user=None, site_admin=False, opened={project.id: Opened(project, "viewer")}, share=scope)


def load_caller(db: Session, settings: Settings, user: User, token_project_id: int | None = None) -> Caller:
    opened = project_roles(db, settings, user)
    site_admin = is_site_admin(settings, user)
    if token_project_id is not None:
        opened = {pid: o for pid, o in opened.items() if pid == token_project_id}
        site_admin = False
    return Caller(user=user, site_admin=site_admin, opened=opened, token_project_id=token_project_id)


# --- members --------------------------------------------------------------------------------


def grant(db: Session, project_id: int, user_id: int, role: str) -> ProjectMember:
    """Give the user an explicit (`invite`) role in the project; it replaces a repo-derived one."""
    member = db.get(ProjectMember, (project_id, user_id))
    if member is None:
        member = ProjectMember(project_id=project_id, user_id=user_id, role=role, source="invite")
        db.add(member)
    else:
        member.role, member.source, member.checked_at = role, "invite", None
    db.flush()
    return member


def role_override(db: Session, project_id: int, user_id: int) -> str | None:
    """The role a project admin set for the user in the project (`ProjectRoleOverride`), if any."""
    return db.scalar(
        select(ProjectRoleOverride.role).where(
            ProjectRoleOverride.project_id == project_id, ProjectRoleOverride.user_id == user_id
        )
    )


def set_role_override(db: Session, project_id: int, user_id: int, role: str, set_by: int | None) -> None:
    """Keep `role` for the user in the project whatever their repo access derives (flushes)."""
    db.execute(
        insert(ProjectRoleOverride)
        .values(project_id=project_id, user_id=user_id, role=role, set_by=set_by)
        .on_conflict_do_update(
            index_elements=["project_id", "user_id"], set_={"role": role, "set_by": set_by}
        )
    )


def derived_role(prefs: ProjectSettings, access: RepoAccess) -> str:
    """The role a repo link gives: `repo_role`, or `admin` for a repo admin when `repo_admins_are_admins`."""
    return "admin" if access.admin and prefs.repo_admins_are_admins else prefs.repo_role


def pending_invites(db: Session, login: str) -> list[ProjectInvite]:
    return list(
        db.scalars(
            select(ProjectInvite)
            .join(Project, Project.id == ProjectInvite.project_id)
            .where(
                ProjectInvite.github_login == login.lower(),
                ProjectInvite.accepted_at.is_(None),
                Project.deleted_at.is_(None),
            )
            .order_by(ProjectInvite.id)
        )
    )


def accept_invites(db: Session, user: User) -> int:
    """Turn the invites waiting for the user's login into member rows. Returns how many (flushed)."""
    invites = pending_invites(db, user.login)
    now = utcnow()
    for invite in invites:
        grant(db, invite.project_id, user.id, invite.role)
        invite.accepted_at = now
    return len(invites)


def linked_repos(db: Session, project_id: int | None = None) -> list[ProjectRepo]:
    """Active repo links of live projects (or of one project)."""
    query = (
        select(ProjectRepo)
        .join(Project, Project.id == ProjectRepo.project_id)
        .where(ProjectRepo.active.is_(True), Project.deleted_at.is_(None))
        .order_by(ProjectRepo.project_id, ProjectRepo.id)
    )
    if project_id is not None:
        query = query.where(ProjectRepo.project_id == project_id)
    return list(db.scalars(query))


def check_repos(settings: Settings, token: str, links: Iterable[ProjectRepo]) -> dict[int, RepoAccess]:
    """The projects whose linked repos the token's user can read: {project id: their best access}.

    A public repository counts only for those who can push to it (or administer it), as linking one takes:
    every GitHub account reads a public repository, so reading it says nothing about whose team they are on.
    Each repo is asked about once. Raises GitHubError or httpx.HTTPError when GitHub cannot answer.
    """
    answers: dict[str, RepoAccess | None] = {}
    found: dict[int, RepoAccess] = {}
    for link in links:
        key = link.full_name.lower()
        if key not in answers:
            answers[key] = repo_access(settings, token, link.full_name)
        access = answers[key]
        if access is None or (access.public and not (access.push or access.admin)):
            continue
        if link.project_id not in found or access.admin:
            found[link.project_id] = access
    return found


def apply_repo_access(db: Session, user: User, found: dict[int, RepoAccess]) -> None:
    """Make the user's `repo` member rows match a fresh check (`check_repos`); flushes.

    Every row's role is derived again (`derived_role`), so a lost repo admin right or a changed
    `repo_role` applies at the next check, unless a project admin set the role (`ProjectRoleOverride`),
    which wins. Rows of projects the user can no longer read are removed; `invite` rows are never touched.
    The user's row is locked first, so two requests that re-check the same user take turns.
    """
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    now = utcnow()
    rows = {
        m.project_id: m for m in db.scalars(select(ProjectMember).where(ProjectMember.user_id == user.id))
    }
    overrides = dict(
        db.execute(
            select(ProjectRoleOverride.project_id, ProjectRoleOverride.role).where(
                ProjectRoleOverride.user_id == user.id
            )
        ).all()
    )
    for project_id, row in rows.items():
        if row.source == "repo" and project_id not in found:
            db.delete(row)
    for project_id, access in found.items():
        row = rows.get(project_id)
        if row is not None and row.source != "repo":
            continue
        project = db.get(Project, project_id)
        prefs = project_settings(project) if project is not None else ProjectSettings()
        role = overrides.get(project_id) or derived_role(prefs, access)
        if row is None:
            db.add(
                ProjectMember(
                    project_id=project_id, user_id=user.id, role=role, source="repo", checked_at=now
                )
            )
        else:
            row.role, row.checked_at = role, now
    user.access_checked_at = now
    db.flush()


def rederive_repo_roles(db: Session, project: Project) -> None:
    """After `repo_role` or `repo_admins_are_admins` changed: give the project's repo members whose role no
    project admin set the role the new settings derive, and re-check them at their next request (only GitHub
    knows who the repo admins are). Flushes."""
    prefs = project_settings(project)
    overridden = select(ProjectRoleOverride.user_id).where(ProjectRoleOverride.project_id == project.id)
    derived = (
        ProjectMember.project_id == project.id,
        ProjectMember.source == "repo",
        ProjectMember.user_id.not_in(overridden),
    )
    change = update(ProjectMember).where(*derived).values(role=prefs.repo_role)
    if prefs.repo_admins_are_admins:
        change = change.where(ProjectMember.role != "admin")
    db.execute(change.execution_options(synchronize_session=False))
    members = select(ProjectMember.user_id).where(*derived)
    db.execute(
        update(User)
        .where(User.id.in_(members))
        .values(access_checked_at=None)
        .execution_options(synchronize_session=False)
    )
    db.flush()


def has_repo_membership(db: Session, user: User) -> bool:
    return (
        db.scalar(
            select(ProjectMember.project_id)
            .where(ProjectMember.user_id == user.id, ProjectMember.source == "repo")
            .limit(1)
        )
        is not None
    )


# --- usage and quotas -----------------------------------------------------------------------


def usage_bytes(
    db: Session, project_ids: Iterable[int], *, without_events_of: ColumnElement[bool] | None = None
) -> dict[int, int]:
    """Stored bytes per project: each blob counted once per project whose runs (not deleted) reference it,
    plus the events live runs have stored (spec 21 §6). `without_events_of`, a condition on `Run`, leaves out
    the events of the run it picks: the live run an upload adopts, whose final parse deletes them."""
    ids = list(project_ids)
    if not ids:
        return {}
    referenced = (
        select(Run.project_id, RunFile.sha256)
        .join(RunFile, RunFile.run_id == Run.id)
        .where(Run.project_id.in_(ids), Run.deleted_at.is_(None))
        .distinct()
        .subquery()
    )
    rows = db.execute(
        select(referenced.c.project_id, func.coalesce(func.sum(Blob.size), 0))
        .join(Blob, Blob.sha256 == referenced.c.sha256)
        .group_by(referenced.c.project_id)
    )
    usage = {project_id: int(total) for project_id, total in rows}
    events = db.execute(
        select(Run.project_id, func.coalesce(func.sum(func.octet_length(RunEvent.data)), 0))
        .join(LiveSample, LiveSample.id == RunEvent.live_sample_id)
        .join(Run, Run.id == LiveSample.run_id)
        .where(
            Run.project_id.in_(ids),
            Run.deleted_at.is_(None),
            *([~without_events_of] if without_events_of is not None else []),
        )
        .group_by(Run.project_id)
    )
    for project_id, total in events:  # a live run's stored events count while they exist
        usage[project_id] = usage.get(project_id, 0) + int(total)
    return usage


def effective_quota(settings: Settings, project: Project) -> int | None:
    """The project's quota in bytes (its own, else the server default); None when unlimited (0)."""
    if project.quota_bytes is not None:
        return project.quota_bytes or None
    return settings.default_quota_bytes


def project_counts(
    db: Session, project_ids: Iterable[int], shown: ColumnElement[bool] | None = None
) -> dict[int, tuple[int, Any]]:
    """{project id: (runs not deleted, last upload time)}; with `shown` (`Caller.shown_runs`), of those runs
    only, so an app does not learn of a live run it cannot see."""
    ids = list(project_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(Run.project_id, func.count(Run.id), func.max(Run.created_at))
        .where(Run.project_id.in_(ids), Run.deleted_at.is_(None), true() if shown is None else shown)
        .group_by(Run.project_id)
    )
    return {project_id: (runs, last) for project_id, runs, last in rows}
