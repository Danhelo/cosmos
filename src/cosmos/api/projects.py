"""Projects (docs/specs/01-projects.md): list, create, settings, members and invites, repo links, and the
project requests site admins approve.

Who may do what: any user lists the projects they can open and may ask for a new one; members read a
project; its admins change it; site admins create, delete and approve. A project the caller cannot open is
a 404, like its runs.

With the GitHub App (docs/specs/02-github-app.md) a repo link also carries the App's installation and its CI
settings (`ci`, changed with `PATCH /api/projects/{slug}/repos`).
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session, joinedload

from cosmos.agents.service import find_agent, mention_refusal
from cosmos.api.shapes import MAX_LIMIT
from cosmos.auth import CallerDep, SettingsDep, SiteAdmin, user_token, utcnow
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github import GitHubError, RepoAccess, TokenRefused, repo_access
from cosmos.github_app import client, installations
from cosmos.github_app.checks import queue_check, queue_rules_checks
from cosmos.github_app.credentials import auth_mode, github_credentials, install_url
from cosmos.github_app.installations import RepoCI, repo_ci
from cosmos.health.rules import HealthRules, rules_json
from cosmos.health.store import queue_project_health
from cosmos.models import (
    CheckRun,
    Project,
    ProjectInvite,
    ProjectMember,
    ProjectRepo,
    ProjectRequest,
    ProjectRoleOverride,
    Run,
    User,
)
from cosmos.projects import (
    ROLE_RANK,
    Caller,
    ProjectSettings,
    effective_quota,
    grant,
    linked_repos,
    normalise_repo,
    project_counts,
    project_settings,
    rederive_repo_roles,
    set_role_override,
    slug_problem,
    usage_bytes,
)
from cosmos.sharing import cap_links

log = logging.getLogger(__name__)
router = APIRouter(tags=["projects"])

MAX_REPOS = 20
MAX_PENDING_REQUESTS = 3
"""Project requests one user may have waiting at a time; each one also messages the admin webhook."""
LOGIN_PATTERN = r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$"
Role = Literal["viewer", "uploader", "admin"]


class ProjectCreate(BaseModel):
    slug: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field("", max_length=2000)
    repos: list[str] = Field(default_factory=list, max_length=MAX_REPOS)
    quota_bytes: int | None = Field(None, ge=0)
    installation_id: int | None = None
    """The GitHub App installation the repos come from (the setup page); they must all be in it."""


class ProjectPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    description: str | None = Field(None, max_length=2000)
    settings: dict[str, Any] | None = None
    quota_bytes: int | None = Field(None, ge=0)
    """Site admins only; null means the server default, 0 unlimited."""


class RequestCreate(BaseModel):
    slug: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field("", max_length=2000)
    repos: list[str] = Field(default_factory=list, max_length=MAX_REPOS)
    reason: str = Field("", max_length=2000)
    installation_id: int | None = None
    """As for ProjectCreate."""


class RequestApprove(BaseModel):
    slug: str | None = Field(None, min_length=1, max_length=100)
    name: str | None = Field(None, min_length=1, max_length=100)
    quota_bytes: int | None = Field(None, ge=0)


class RequestDecline(BaseModel):
    note: str | None = Field(None, max_length=2000)


class InviteCreate(BaseModel):
    github_login: str = Field(pattern=LOGIN_PATTERN)
    role: Role = "viewer"


class MemberPatch(BaseModel):
    role: Role


class RepoBody(BaseModel):
    full_name: str = Field(min_length=3, max_length=300)


class RepoCIPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upload: StrictBool | None = None
    check_run: StrictBool | None = None
    comment: StrictBool | None = None
    pin_on_merge: StrictBool | None = None


class RepoPatch(BaseModel):
    full_name: str = Field(min_length=3, max_length=300)
    ci: RepoCIPatch


# --- shapes ---------------------------------------------------------------------------------


def _person(user: User | None) -> dict | None:
    if user is None:
        return None
    return {"id": user.id, "login": user.login, "name": user.name, "avatar_url": user.avatar_url}


def repo_json(repo: ProjectRepo) -> dict:
    return {
        "full_name": repo.full_name,
        "default_branch": repo.default_branch,
        "active": repo.active,
        "app_installed": repo.installation_id is not None,
        "ci": repo_ci(repo).model_dump(),
        "added_at": repo.added_at,
    }


def github_app_json(db: Session, settings: Settings) -> dict | None:
    """`ProjectDetail.github_app`: the App's slug and install link, or None without an App."""
    credentials = github_credentials(settings, db)
    if not credentials.app:
        return None
    return {"slug": credentials.app_slug or None, "install_url": install_url(settings, credentials)}


def summaries(
    db: Session, settings: Settings, opened: list[tuple[Project, str]], caller: Caller | None = None
) -> list[dict]:
    """`ProjectSummary` of each (project, caller's role); `runs` and `last_run_at` count the runs `caller`
    sees (an app: no live run it cannot see)."""
    ids = [project.id for project, _ in opened]
    shown = caller.shown_runs() if caller is not None else None
    counts, usage = project_counts(db, ids, shown), usage_bytes(db, ids)
    return [
        {
            "slug": project.slug,
            "name": project.name,
            "description": project.description,
            "role": role,
            "runs": counts.get(project.id, (0, None))[0],
            "last_run_at": counts.get(project.id, (0, None))[1],
            "bytes": usage.get(project.id, 0),
            "url": settings.project_url(project.slug),
        }
        for project, role in opened
    ]


def detail(db: Session, settings: Settings, project: Project, role: str) -> dict:
    """`ProjectDetail`: the summary plus repos, settings and quota."""
    db.refresh(project)
    (summary,) = summaries(db, settings, [(project, role)])
    prefs = project_settings(project).model_dump()
    if role != "admin":  # anyone holding a chat webhook can post to that channel
        prefs["notify_webhook_url"] = None
    return {
        **summary,
        "repos": [repo_json(repo) for repo in project.repos],
        "github_app": github_app_json(db, settings),
        "settings": prefs,
        "quota_bytes": project.quota_bytes,
        "effective_quota_bytes": effective_quota(settings, project),
        "created_at": project.created_at,
    }


def _request_json(row: ProjectRequest) -> dict:
    project = row.project if row.project is not None and row.project.deleted_at is None else None
    return {
        "id": row.id,
        "slug": row.slug,
        "name": row.name,
        "description": row.description,
        "repos": list(row.repos or []),
        "reason": row.reason,
        "status": row.status,
        "requested_by": _person(row.requester),
        "decided_by": _person(row.decider),
        "decided_at": row.decided_at,
        "note": row.note,
        "project": project.slug if project else None,
        "installation_id": row.installation_id,
        "created_at": row.created_at,
    }


def _member_json(member: ProjectMember) -> dict:
    return {
        "user": _person(member.user),
        "role": member.role,
        "source": member.source,
        "checked_at": member.checked_at,
        "created_at": member.created_at,
    }


def _invite_json(invite: ProjectInvite) -> dict:
    return {
        "id": invite.id,
        "github_login": invite.github_login,
        "role": invite.role,
        "invited_by": invite.inviter.login if invite.inviter else None,
        "created_at": invite.created_at,
        "accepted_at": invite.accepted_at,
    }


# --- checks ---------------------------------------------------------------------------------


def _repo_names(names: list[str]) -> list[str]:
    """Normalised `owner/name`s without duplicates (case-insensitive); 422 on a malformed one."""
    seen: dict[str, str] = {}
    for name in names:
        try:
            repo = normalise_repo(name)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        seen.setdefault(repo.lower(), repo)
    return list(seen.values())


SIGN_IN_AGAIN = "sign in with GitHub again so cosmos can check that you can read these repositories"


def readable(
    db: Session, settings: Settings, user: User, repos: list[str], *, site_admin: bool = False
) -> dict[str, RepoAccess]:
    """Check that `user` can read each repo on GitHub (with their stored token, refreshed when it is about to
    expire); 422 naming the first one they cannot. A dev-login user without a GitHub token is trusted
    (local instances only). With the GitHub App, a repo it is not installed on cannot be read.

    A public repo, which anyone can read, also takes push access unless the user is a site admin: a link
    decides who opens the project and, with the GitHub App, where the repository's CI uploads, check runs
    and comments go, so it is not for whoever links the repo first."""
    if not repos:
        return {}
    try:
        token = user_token(db, settings, user)
    except TokenRefused as exc:
        raise HTTPException(422, SIGN_IN_AGAIN) from exc
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("refreshing the GitHub token of %s failed: %s", user.login, exc)
        raise HTTPException(502, "GitHub did not answer; try again in a minute") from exc
    if token is None:
        if settings.dev_login_enabled:
            return {repo: RepoAccess(repo) for repo in repos}
        raise HTTPException(422, SIGN_IN_AGAIN)
    found: dict[str, RepoAccess] = {}
    for repo in repos:
        try:
            access = repo_access(settings, token, repo)
        except TokenRefused as exc:
            raise HTTPException(422, SIGN_IN_AGAIN) from exc
        except (GitHubError, httpx.HTTPError) as exc:
            log.warning("repo check for %s failed: %s", repo, exc)
            raise HTTPException(502, "GitHub did not answer; try again in a minute") from exc
        if access is None:
            if auth_mode(settings, db) == "app":
                raise HTTPException(
                    422,
                    f"you cannot read {repo} on GitHub, or the cosmos GitHub App is not installed on it "
                    "(install it there first)",
                )
            raise HTTPException(422, f"you cannot read {repo} on GitHub (or it does not exist)")
        if access.public and not access.push and not site_admin:
            raise HTTPException(
                422, f"{access.full_name} is public: linking it takes push access to it on GitHub"
            )
        found[repo] = access
    return found


def check_installation(
    db: Session, settings: Settings, installation_id: int | None, access: dict[str, RepoAccess]
) -> None:
    """422 unless every repo is one the GitHub App installation `installation_id` covers (asked as the App)."""
    if installation_id is None or not access:
        return
    if not github_credentials(settings, db).app:
        raise HTTPException(422, "this server has no GitHub App, so installation_id cannot be used")
    try:
        covered = client.installation_repos(settings, installation_id, db=db)
    except client.NotInstalled as exc:
        raise HTTPException(422, f"installation {installation_id} does not exist") from exc
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("listing the repos of installation %s failed: %s", installation_id, exc)
        raise HTTPException(502, "GitHub did not answer; try again in a minute") from exc
    names = {str(repo["full_name"]).lower() for repo in covered}
    for repo, found in access.items():
        if (found.full_name or repo).lower() not in names:
            raise HTTPException(422, f"{found.full_name or repo} is not in installation {installation_id}")


def complete_links(db: Session, settings: Settings, project: Project) -> None:
    """Fill in the GitHub App installation, repository id and default branch of each link that lacks them
    (`installations.complete_link`; best effort, flushed)."""
    for link in project.repos:
        installations.complete_link(db, settings, link)


def check_unlinked(db: Session, caller: Caller, repos: list[str], project_id: int | None = None) -> None:
    """422 when a repo is linked to another live project; the project is named only if the caller can
    open it."""
    if not repos:
        return
    rows = db.execute(
        select(ProjectRepo.full_name, Project.id, Project.slug)
        .join(Project, Project.id == ProjectRepo.project_id)
        .where(
            func.lower(ProjectRepo.full_name).in_([r.lower() for r in repos]),
            ProjectRepo.active.is_(True),
            Project.deleted_at.is_(None),
        )
    ).all()
    for full_name, other_id, other_slug in rows:
        if other_id == project_id:
            continue
        if caller.find(other_slug) is not None:
            raise HTTPException(422, f"{full_name} is already linked to project {other_slug}")
        raise HTTPException(422, f"{full_name} is already linked to another project")


def _check_slug(db: Session, slug: str) -> None:
    if problem := slug_problem(slug):
        raise HTTPException(422, problem)
    if db.scalar(select(Project.id).where(Project.slug == slug)) is not None:
        raise HTTPException(409, f"the project slug {slug} is taken")


def create_project(
    db: Session,
    *,
    slug: str,
    name: str,
    description: str = "",
    repos: dict[str, RepoAccess] | None = None,
    created_by: int | None = None,
    quota_bytes: int | None = None,
    installation_id: int | None = None,
) -> Project:
    """Insert a project with its repo links (flushed, not committed)."""
    _check_slug(db, slug)
    project = Project(
        slug=slug,
        name=name.strip(),
        description=description.strip(),
        created_by=created_by,
        quota_bytes=quota_bytes,
        settings={},
    )
    db.add(project)
    db.flush()
    for full_name, access in (repos or {}).items():
        db.add(
            ProjectRepo(
                project_id=project.id,
                full_name=access.full_name or full_name,
                github_repo_id=access.github_repo_id,
                default_branch=access.default_branch,
                installation_id=installation_id,
            )
        )
    db.flush()
    return project


def _approve(db: Session, row: ProjectRequest, decider: User | None, **override: Any) -> Project:
    """Create the requested project, make the requester its admin and mark the request approved."""
    project = create_project(
        db,
        slug=override.get("slug") or row.slug,
        name=override.get("name") or row.name,
        description=row.description,
        repos={repo: RepoAccess(repo) for repo in row.repos or []},
        created_by=row.requested_by,
        quota_bytes=override.get("quota_bytes"),
        installation_id=row.installation_id,
    )
    grant(db, project.id, row.requested_by, "admin")
    row.status, row.decided_by, row.decided_at, row.project_id = (
        "approved",
        decider and decider.id,
        utcnow(),
        project.id,
    )
    db.flush()
    return project


def _notify_admins(settings: Settings, text: str, payload: dict) -> None:
    """One message per request to COSMOS_ADMIN_WEBHOOK_URL (Slack-compatible `text`); best effort."""
    if not settings.admin_webhook_url:
        return
    try:
        httpx.post(settings.admin_webhook_url, json={"text": text, **payload}, timeout=10)
    except httpx.HTTPError as exc:
        log.warning("admin webhook failed: %s", type(exc).__name__)


def _plain(text: str) -> str:
    """User text for a chat webhook: no `<...>` mentions or links."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# --- projects -------------------------------------------------------------------------------


@router.get("/api/projects")
def list_projects(caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Oldest first, like the projects of /api/me."""
    return {"items": summaries(db, settings, [(o.project, o.role) for o in caller.opened.values()], caller)}


@router.post("/api/projects", status_code=201)
def new_project(body: ProjectCreate, caller: SiteAdmin, db: DbSession, settings: SettingsDep) -> dict:
    """The caller becomes the project's first admin, so it keeps one if they stop being a site admin."""
    slug = body.slug.strip()
    _check_slug(db, slug)
    repos = _repo_names(body.repos)
    access = readable(db, settings, caller.user, repos, site_admin=True)
    check_unlinked(db, caller, repos)
    check_installation(db, settings, body.installation_id, access)
    project = create_project(
        db,
        slug=slug,
        name=body.name,
        description=body.description,
        repos=access,
        created_by=caller.user.id,
        quota_bytes=body.quota_bytes,
        installation_id=body.installation_id,
    )
    grant(db, project.id, caller.user.id, "admin")
    complete_links(db, settings, project)
    db.commit()
    return detail(db, settings, project, "admin")


@router.get("/api/projects/{slug}")
def get_project(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    project = caller.project(slug)
    return detail(db, settings, project, caller.role(project.id) or "viewer")


@router.patch("/api/projects/{slug}")
def patch_project(
    slug: str, body: ProjectPatch, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    project = caller.project(slug, "admin")
    if "quota_bytes" in body.model_fields_set:
        if not caller.site_admin:
            raise HTTPException(403, "only site admins change a project's quota")
        project.quota_bytes = body.quota_bytes
    if body.name is not None:
        project.name = body.name.strip()
    if body.description is not None:
        project.description = body.description.strip()
    if body.settings is not None:
        before = project_settings(project)
        merged = {**before.model_dump(), **body.settings}
        try:
            prefs = ProjectSettings.model_validate(merged)
        except ValidationError as exc:
            problems = "; ".join(
                f"settings.{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors()
            )
            raise HTTPException(422, problems) from exc
        handle = prefs.agents.on_run_ready
        if handle and handle != before.agents.on_run_ready:
            agent = find_agent(db, project.id, handle)
            if agent is None or agent.disabled_at is not None:
                raise HTTPException(
                    422, f"settings.agents.on_run_ready: @{handle} is not an enabled agent of this project"
                )
            if mention_refusal(agent, [None]) is not None:
                raise HTTPException(
                    422,
                    f"settings.agents.on_run_ready: @{handle} answers only the people its owner chose; "
                    "its owner can open it to the project",
                )
        project.settings = prefs.model_dump()
        derives = ("repo_role", "repo_admins_are_admins")
        if any(getattr(prefs, key) != getattr(before, key) for key in derives):
            rederive_repo_roles(db, project)
        if prefs.health != before.health:
            queue_project_health(db, project.id)
            queue_rules_checks(db, project.id)
        if prefs.sharing.max_days is not None:
            # the cap applies to the links the project has, not only to new ones
            cap_links(db, project.id, prefs.sharing.max_days)
    db.commit()
    return detail(db, settings, project, caller.role(project.id) or "admin")


@router.get("/api/projects/{slug}/health-rules")
def get_health_rules(slug: str, caller: CallerDep) -> dict:
    """The project's run health rules: what applies, what the project changed, and the defaults."""
    project = caller.project(slug)
    return rules_json(project_settings(project).health or HealthRules())


@router.put("/api/projects/{slug}/health-rules")
def put_health_rules(slug: str, rules: HealthRules, caller: CallerDep, db: DbSession) -> dict:
    """Replace the rules (project admins): flags left out keep their default severity, `regressions` null
    or left out means the default rules. Queues a recompute of every ready run's health, and of the check runs
    pull requests show."""
    project = caller.project(slug, "admin")
    prefs = project_settings(project).model_copy(update={"health": rules})
    project.settings = prefs.model_dump()
    queued = queue_project_health(db, project.id)
    queue_rules_checks(db, project.id)
    db.commit()
    return {**rules_json(rules), "recomputing": queued}


@router.delete("/api/projects/{slug}", status_code=204)
def delete_project(slug: str, caller: SiteAdmin, db: DbSession) -> Response:
    """Soft delete: the project and its runs disappear at once and are purged after 30 days. The check runs
    of its CI runs still in progress are completed ("the project was deleted"), so they do not block a PR."""
    project = caller.project(slug, "admin")
    project.deleted_at = utcnow()
    in_progress = db.scalars(
        select(Run)
        .join(CheckRun, CheckRun.run_id == Run.id)
        .where(Run.project_id == project.id, CheckRun.status != "completed")
    )
    for run in in_progress:
        queue_check(db, run)
    db.commit()
    return Response(status_code=204)


# --- members and invites --------------------------------------------------------------------


@router.get("/api/projects/{slug}/members")
def list_members(slug: str, caller: CallerDep, db: DbSession) -> dict:
    project = caller.project(slug)
    members = db.scalars(
        select(ProjectMember)
        .join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project.id)
        .options(joinedload(ProjectMember.user))
        .order_by(func.lower(User.login))
    ).all()
    members = sorted(members, key=lambda m: -ROLE_RANK[m.role])
    invites = db.scalars(
        select(ProjectInvite)
        .where(ProjectInvite.project_id == project.id, ProjectInvite.accepted_at.is_(None))
        .options(joinedload(ProjectInvite.inviter))
        .order_by(ProjectInvite.github_login)
    )
    return {"items": [_member_json(m) for m in members], "invites": [_invite_json(i) for i in invites]}


@router.post("/api/projects/{slug}/invites", status_code=201)
def invite(slug: str, body: InviteCreate, caller: CallerDep, db: DbSession) -> dict:
    """Invite a GitHub login; someone who has signed in before becomes a member at once."""
    project = caller.project(slug, "admin")
    login = body.github_login.lower()
    row = db.scalar(
        select(ProjectInvite).where(
            ProjectInvite.project_id == project.id, ProjectInvite.github_login == login
        )
    )
    if row is None:
        row = ProjectInvite(project_id=project.id, github_login=login)
        db.add(row)
    row.role, row.invited_by, row.accepted_at, row.created_at = body.role, caller.user.id, None, utcnow()
    user = db.scalar(select(User).where(func.lower(User.login) == login))
    if user is not None:
        if user.id == caller.user.id and not caller.site_admin:
            raise HTTPException(400, "you cannot change your own role")
        grant(db, project.id, user.id, body.role)
        row.accepted_at = utcnow()
    db.commit()
    db.refresh(row)
    return _invite_json(row)


@router.delete("/api/projects/{slug}/invites/{invite_id}", status_code=204)
def cancel_invite(slug: str, invite_id: int, caller: CallerDep, db: DbSession) -> Response:
    project = caller.project(slug, "admin")
    row = db.get(ProjectInvite, invite_id)
    if row is None or row.project_id != project.id or row.accepted_at is not None:
        raise HTTPException(404, "invite not found")
    db.delete(row)
    db.commit()
    return Response(status_code=204)


def _member(db: Session, project: Project, user_id: int, caller: Caller) -> ProjectMember:
    member = db.get(ProjectMember, (project.id, user_id))
    if member is None:
        raise HTTPException(404, "member not found")
    if user_id == caller.user.id and not caller.site_admin:
        raise HTTPException(400, "you cannot change your own role")
    return member


@router.patch("/api/projects/{slug}/members/{user_id}")
def patch_member(slug: str, user_id: int, body: MemberPatch, caller: CallerDep, db: DbSession) -> dict:
    project = caller.project(slug, "admin")
    member = _member(db, project, user_id, caller)
    member.role = body.role
    if member.source == "repo":
        set_role_override(db, project.id, user_id, body.role, caller.user.id)
    db.commit()
    db.refresh(member)
    return _member_json(member)


@router.delete("/api/projects/{slug}/members/{user_id}", status_code=204)
def remove_member(slug: str, user_id: int, caller: CallerDep, db: DbSession) -> Response:
    project = caller.project(slug, "admin")
    member = _member(db, project, user_id, caller)
    if member.source == "repo":
        raise HTTPException(
            409, "members from a repo link cannot be removed: change their role, or remove the repo link"
        )
    login = member.user.login.lower()
    db.delete(member)
    db.execute(
        delete(ProjectInvite).where(
            ProjectInvite.project_id == project.id, ProjectInvite.github_login == login
        )
    )
    db.execute(
        delete(ProjectRoleOverride).where(
            ProjectRoleOverride.project_id == project.id, ProjectRoleOverride.user_id == user_id
        )
    )
    db.commit()
    return Response(status_code=204)


# --- repo links -----------------------------------------------------------------------------


def repo_list(db: Session, project: Project) -> dict:
    db.refresh(project)
    return {"items": [repo_json(repo) for repo in project.repos]}


@router.post("/api/projects/{slug}/repos", status_code=201)
def add_repo(slug: str, body: RepoBody, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    project = caller.project(slug, "admin")
    (full_name,) = _repo_names([body.full_name])
    existing = db.scalar(
        select(ProjectRepo).where(
            ProjectRepo.project_id == project.id, func.lower(ProjectRepo.full_name) == full_name.lower()
        )
    )
    if existing is not None and existing.active:
        raise HTTPException(409, f"{existing.full_name} is linked already")
    access = readable(db, settings, caller.user, [full_name], site_admin=caller.site_admin)[full_name]
    check_unlinked(db, caller, [full_name], project.id)
    if existing is None:
        existing = ProjectRepo(project_id=project.id, full_name=access.full_name or full_name)
        db.add(existing)
    existing.active = True
    existing.github_repo_id = access.github_repo_id or existing.github_repo_id
    existing.default_branch = access.default_branch or existing.default_branch
    db.flush()
    installations.complete_link(db, settings, existing)
    db.commit()
    return repo_list(db, project)


@router.patch("/api/projects/{slug}/repos")
def patch_repo(slug: str, body: RepoPatch, caller: CallerDep, db: DbSession) -> dict:
    """Change what the GitHub App does for a linked repo's CI (`ci`: upload, check_run, comment,
    pin_on_merge); fields left out keep their value."""
    project = caller.project(slug, "admin")
    row = db.scalar(
        select(ProjectRepo).where(
            ProjectRepo.project_id == project.id,
            func.lower(ProjectRepo.full_name) == body.full_name.strip().lower(),
        )
    )
    if row is None:
        raise HTTPException(404, "repo link not found")
    changes = body.ci.model_dump(exclude_none=True)
    row.ci = RepoCI.model_validate({**repo_ci(row).model_dump(), **changes}).model_dump()
    db.commit()
    return repo_list(db, project)


@router.delete("/api/projects/{slug}/repos")
def remove_repo(slug: str, body: RepoBody, caller: CallerDep, db: DbSession) -> dict:
    """Unlink a repo. With no link left, nobody is a member through one any more. Otherwise the repo
    members are re-checked at their next request: those who read another linked repo keep their row and
    the role it has, the others lose it."""
    project = caller.project(slug, "admin")
    row = db.scalar(
        select(ProjectRepo).where(
            ProjectRepo.project_id == project.id,
            func.lower(ProjectRepo.full_name) == body.full_name.strip().lower(),
        )
    )
    if row is None:
        raise HTTPException(404, "repo link not found")
    db.delete(row)
    db.flush()
    members = (ProjectMember.project_id == project.id, ProjectMember.source == "repo")
    readers = db.scalars(select(ProjectMember.user_id).where(*members)).all()
    if not linked_repos(db, project.id):
        db.execute(delete(ProjectMember).where(*members))
    if readers:
        db.execute(update(User).where(User.id.in_(readers)).values(access_checked_at=None))
    db.commit()
    return repo_list(db, project)


# --- project requests -----------------------------------------------------------------------


@router.post("/api/project-requests", status_code=201)
def request_project(
    body: RequestCreate,
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    background: BackgroundTasks,
) -> dict:
    """Ask for a project. PROJECT_CREATION=open approves it at once; `admin` refuses requests."""
    caller.require_account("ask for projects")
    if settings.project_creation == "admin":
        raise HTTPException(403, "only site admins create projects on this server")
    slug = body.slug.strip()
    _check_slug(db, slug)
    pending = db.scalar(
        select(ProjectRequest.id).where(ProjectRequest.slug == slug, ProjectRequest.status == "pending")
    )
    if pending is not None:
        raise HTTPException(409, f"a request for the project slug {slug} is waiting already")
    waiting = db.scalar(
        select(func.count())
        .select_from(ProjectRequest)
        .where(ProjectRequest.requested_by == caller.user.id, ProjectRequest.status == "pending")
    )
    if waiting >= MAX_PENDING_REQUESTS:
        raise HTTPException(
            429, f"you have {waiting} project requests waiting for a site admin; wait for a decision first"
        )
    repos = _repo_names(body.repos)
    # Readable first: a repo the requester cannot read is refused the same way whether it is linked or not.
    access = readable(db, settings, caller.user, repos, site_admin=caller.site_admin)
    check_unlinked(db, caller, repos)
    check_installation(db, settings, body.installation_id, access)
    row = ProjectRequest(
        requested_by=caller.user.id,
        slug=slug,
        name=body.name.strip(),
        description=body.description.strip(),
        repos=[access[repo].full_name or repo for repo in repos],
        reason=body.reason.strip(),
        status="pending",
        installation_id=body.installation_id if repos else None,
    )
    db.add(row)
    db.flush()
    if settings.project_creation == "open":
        complete_links(db, settings, _approve(db, row, None))
        row.note = "approved automatically"
    db.commit()
    db.refresh(row)
    if row.status == "pending":
        text = (
            f"cosmos: {_plain(caller.user.login)} asks for the project {_plain(row.slug)} "
            f"({_plain(row.name)}). Review it at {settings.public_url}/admin/projects"
        )
        background.add_task(
            _notify_admins,
            settings,
            text,
            {"event": "project_request", "id": row.id, "slug": row.slug, "requested_by": caller.user.login},
        )
    return _request_json(row)


@router.get("/api/project-requests")
def list_requests(
    caller: CallerDep,
    db: DbSession,
    status: Literal["pending", "approved", "declined"] | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    """Site admins see every request, other users their own; newest first. Not for a bound token: requests
    name other projects."""
    caller.require_account("list project requests")
    query = select(ProjectRequest)
    if not caller.site_admin:
        query = query.where(ProjectRequest.requested_by == caller.user.id)
    if status is not None:
        query = query.where(ProjectRequest.status == status)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(
        query.options(
            joinedload(ProjectRequest.requester),
            joinedload(ProjectRequest.decider),
            joinedload(ProjectRequest.project),
        )
        .order_by(ProjectRequest.created_at.desc(), ProjectRequest.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return {"items": [_request_json(row) for row in rows], "total": total}


def _pending(db: Session, request_id: int) -> ProjectRequest:
    row = db.get(ProjectRequest, request_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "request not found")
    if row.status != "pending":
        raise HTTPException(409, f"the request is {row.status} already")
    return row


@router.post("/api/project-requests/{request_id}/approve", status_code=201)
def approve_request(
    request_id: int, body: RequestApprove, caller: SiteAdmin, db: DbSession, settings: SettingsDep
) -> dict:
    row = _pending(db, request_id)
    check_unlinked(db, caller, list(row.repos or []))
    project = _approve(
        db,
        row,
        caller.user,
        slug=body.slug and body.slug.strip(),
        name=body.name,
        quota_bytes=body.quota_bytes,
    )
    complete_links(db, settings, project)
    db.commit()
    return detail(db, settings, project, "admin")


@router.post("/api/project-requests/{request_id}/decline")
def decline_request(request_id: int, body: RequestDecline, caller: SiteAdmin, db: DbSession) -> dict:
    row = _pending(db, request_id)
    row.status, row.decided_by, row.decided_at = "declined", caller.user.id, utcnow()
    row.note = body.note.strip() if body.note and body.note.strip() else None
    db.commit()
    db.refresh(row)
    return _request_json(row)
