"""The App's installations and the repo links they cover, a linked repo's CI settings, and CI bot users.

A repo link (`ProjectRepo`) carries the installation that covers its repository (`installation_id`); the
installation webhooks, the setup page and `cosmos github-sync` keep that in step. Links are never deleted
here: an uninstalled, suspended or removed repository makes its links inactive (repo-based members lose
access at their next request), and installing the App again reactivates them. Repositories are matched by
GitHub's numeric id first, so a renamed repository keeps its links.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.github import GitHubError, TokenRefused, github_headers, rate_limited
from cosmos.github_app import client
from cosmos.github_app.credentials import CredentialsError, github_credentials
from cosmos.models import GitHubInstallation, Project, ProjectMember, ProjectRepo, User

log = logging.getLogger(__name__)

CI_LOGIN_SUFFIX = "[ci]"


def utcnow() -> datetime:
    return datetime.now(UTC)


class RepoCI(BaseModel):
    """`project_repos.ci`: what the App does for the repository's GitHub Actions runs."""

    model_config = ConfigDict(extra="forbid")

    upload: bool = True
    """Workflows of the repository may upload runs with their OIDC token."""
    check_run: bool = True
    """A `cosmos` check run on the uploaded commit."""
    comment: bool = False
    """One comment on the pull request, updated in place, with the same summary."""
    pin_on_merge: bool = True
    """Pin a pull request's latest ready run when it is merged."""


def repo_ci(link: ProjectRepo) -> RepoCI:
    """The link's CI settings with defaults filled in; stored values that no longer validate are ignored."""
    stored = link.ci if isinstance(link.ci, dict) else {}
    try:
        return RepoCI.model_validate({k: v for k, v in stored.items() if k in RepoCI.model_fields})
    except ValidationError:
        return RepoCI()


# --- installations --------------------------------------------------------------------------


def _parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def upsert_installation(db: Session, data: dict[str, Any]) -> GitHubInstallation | None:
    """Create or refresh the installation row from GitHub's installation object (flushed); None when it
    has no id."""
    installation_id = data.get("id")
    if not isinstance(installation_id, int):
        return None
    account = data.get("account") if isinstance(data.get("account"), dict) else {}
    row = db.get(GitHubInstallation, installation_id)
    if row is None:
        row = GitHubInstallation(id=installation_id, account_login="")
        db.add(row)
    row.account_login = str(account.get("login") or row.account_login or "")
    row.account_type = str(account.get("type") or row.account_type or "User")
    row.target_repos = "all" if data.get("repository_selection") == "all" else "selected"
    row.suspended_at = _parse_time(data.get("suspended_at"))
    row.updated_at = utcnow()
    db.flush()
    return row


def _repo_matches(repo: dict[str, Any]) -> Any:
    """Links of the repository GitHub describes: by its numeric id, else by its name."""
    conditions = []
    if isinstance(repo.get("id"), int):
        conditions.append(ProjectRepo.github_repo_id == repo["id"])
    if isinstance(repo.get("full_name"), str):
        conditions.append(
            (func.lower(ProjectRepo.full_name) == repo["full_name"].lower())
            & ProjectRepo.github_repo_id.is_(None)
        )
    return or_(*conditions) if conditions else None


def recheck_members(db: Session, project_ids: Iterable[int]) -> None:
    """Have the repo-based members of the projects re-checked at their next request (flushes)."""
    ids = sorted(set(project_ids))
    if not ids:
        return
    members = select(ProjectMember.user_id).where(
        ProjectMember.project_id.in_(ids), ProjectMember.source == "repo"
    )
    db.execute(
        update(User)
        .where(User.id.in_(members))
        .values(access_checked_at=None)
        .execution_options(synchronize_session=False)
    )
    db.flush()


def installation_active(db: Session, installation_id: int) -> bool:
    """Whether the links the installation covers may be active: not while GitHub has it suspended."""
    row = db.get(GitHubInstallation, installation_id)
    return row is None or row.suspended_at is None


def attach_repos(db: Session, installation_id: int, repos: Iterable[dict[str, Any]]) -> list[ProjectRepo]:
    """The installation covers `repos` (GitHub repository objects): their links get it, are active again
    (unless the installation is suspended) and learn the repository's id and name. Returns the links changed
    (flushed)."""
    active = installation_active(db, installation_id)
    changed: list[ProjectRepo] = []
    for repo in repos:
        if not isinstance(repo, dict) or (match := _repo_matches(repo)) is None:
            continue
        for link in db.scalars(select(ProjectRepo).where(match)):
            link.installation_id = installation_id
            link.active = active
            if isinstance(repo.get("id"), int):
                link.github_repo_id = repo["id"]
            if isinstance(branch := repo.get("default_branch"), str):
                link.default_branch = branch
            changed.append(link)
    db.flush()
    recheck_members(db, (link.project_id for link in changed))
    return changed


def detach_repos(db: Session, installation_id: int, repos: Iterable[dict[str, Any]]) -> list[ProjectRepo]:
    """The installation no longer covers `repos`: their links lose it and become inactive (flushed)."""
    changed: list[ProjectRepo] = []
    for repo in repos:
        if not isinstance(repo, dict) or (match := _repo_matches(repo)) is None:
            continue
        for link in db.scalars(
            select(ProjectRepo).where(match, ProjectRepo.installation_id == installation_id)
        ):
            link.installation_id, link.active = None, False
            changed.append(link)
    db.flush()
    recheck_members(db, (link.project_id for link in changed))
    return changed


def set_installation_active(db: Session, installation_id: int, active: bool, *, forget: bool = False) -> int:
    """Make every link the installation covers active or inactive (`forget`: it no longer covers them, as
    when the App is uninstalled). Returns how many links (flushed)."""
    links = list(db.scalars(select(ProjectRepo).where(ProjectRepo.installation_id == installation_id)))
    for link in links:
        link.active = active
        if forget:
            link.installation_id = None
    db.flush()
    recheck_members(db, (link.project_id for link in links))
    return len(links)


def rename_repo(db: Session, repo: dict[str, Any]) -> int:
    """A renamed or transferred repository: its links (by GitHub id) take the new name. Returns how many."""
    repo_id, full_name = repo.get("id"), repo.get("full_name")
    if not isinstance(repo_id, int) or not isinstance(full_name, str):
        return 0
    renamed = 0
    for link in db.scalars(select(ProjectRepo).where(ProjectRepo.github_repo_id == repo_id)):
        taken = db.scalar(
            select(ProjectRepo.id).where(
                ProjectRepo.project_id == link.project_id,
                func.lower(ProjectRepo.full_name) == full_name.lower(),
                ProjectRepo.id != link.id,
            )
        )
        if taken is None and link.full_name != full_name:
            link.full_name = full_name
            renamed += 1
    db.flush()
    return renamed


def complete_link(db: Session, settings: Settings, link: ProjectRepo) -> None:
    """Fill in what a link lacks from GitHub, asking as the App: the installation that covers its repository,
    and the repository's id and default branch. CI uploads, pin on merge and the repository webhooks find a
    link by that id, so a link made from names only (an approved project request, `cosmos create-project`)
    needs it. Best effort: nothing changes without the App or when GitHub does not answer, and the setup
    page, `cosmos github-sync` and the installation webhooks fill it in later. Flushes."""
    if link.installation_id is not None and link.github_repo_id is not None:
        return
    try:
        if not github_credentials(settings, db).app:
            return
        installation = client.repo_installation(settings, link.full_name, db=db)
        row = upsert_installation(db, installation) if installation is not None else None
        repo = None
        if row is not None and row.suspended_at is None:  # a suspended installation gets no token
            repo = client.installation_repo(settings, row.id, link.full_name, db=db)
    except (CredentialsError, GitHubError, httpx.HTTPError) as exc:
        log.warning("looking up %s as the GitHub App failed: %s", link.full_name, exc)
        return
    link.installation_id = row.id if row is not None else None
    if row is not None and row.suspended_at is not None:
        link.active = False
    if repo is not None:
        link.github_repo_id = link.github_repo_id or repo["id"]
        if isinstance(branch := repo.get("default_branch"), str):
            link.default_branch = link.default_branch or branch
    db.flush()


def sync_installation(db: Session, settings: Settings, installation_id: int) -> list[dict[str, Any]] | None:
    """Ask GitHub for the installation and its repositories and bring the rows and links in step (flushed).
    Returns the repositories, or None when the installation does not exist. Raises GitHubError."""
    data = client.get_installation(settings, installation_id, db=db)
    if data is None:
        set_installation_active(db, installation_id, False, forget=True)
        if (row := db.get(GitHubInstallation, installation_id)) is not None:
            db.delete(row)
            db.flush()
        return None
    row = upsert_installation(db, data)
    repos = client.installation_repos(settings, installation_id, db=db)
    attach_repos(db, installation_id, repos)
    if row is not None and row.suspended_at is not None:
        set_installation_active(db, installation_id, False)  # links attach_repos did not see
    covered = {repo["id"] for repo in repos if isinstance(repo.get("id"), int)}
    gone = [
        {"id": link.github_repo_id, "full_name": link.full_name}
        for link in db.scalars(select(ProjectRepo).where(ProjectRepo.installation_id == installation_id))
        if link.github_repo_id is not None and link.github_repo_id not in covered
    ]
    detach_repos(db, installation_id, gone)
    return repos


def user_installation_repos(
    settings: Settings, token: str, installation_id: int
) -> list[dict[str, Any]] | None:
    """The installation's repositories the user can read (`GET /user/installations/{id}/repositories` with
    their App token), up to 1,000; None when the user cannot see the installation. Raises TokenRefused on a
    401 and GitHubError when GitHub does not answer."""
    repos: list[dict[str, Any]] = []
    for page in range(1, client.MAX_PAGES + 1):
        response = httpx.get(
            f"{settings.github_api_url}/user/installations/{int(installation_id)}/repositories",
            headers=github_headers(token),
            params={"per_page": client.PAGE_SIZE, "page": page},
            timeout=client.TIMEOUT,
        )
        if response.status_code == 401:
            raise TokenRefused("GitHub refused the token (401)")
        if rate_limited(response):
            raise GitHubError(f"GitHub rate limit ({response.status_code})")
        if response.status_code in (403, 404):
            return None
        data = client.json_of(
            client.expect(response, "your repositories of the installation"), "repositories"
        )
        found = data.get("repositories") if isinstance(data, dict) else None
        if not isinstance(found, list):
            break
        repos += [repo for repo in found if isinstance(repo, dict) and isinstance(repo.get("full_name"), str)]
        if len(found) < client.PAGE_SIZE:
            break
    return repos


def sync_all(db: Session, settings: Settings) -> int:
    """Bring every installation of the App in step (`cosmos github-sync`). Returns how many it found."""
    found: list[int] = []
    for page in range(1, client.MAX_PAGES + 1):
        response = client.app_call(
            settings, "GET", "/app/installations", db=db, params={"per_page": client.PAGE_SIZE, "page": page}
        )
        data = client.json_of(client.expect(response, "installations"), "installations")
        items = [item for item in data if isinstance(item, dict)] if isinstance(data, list) else []
        found += [item["id"] for item in items if isinstance(item.get("id"), int)]
        if len(items) < client.PAGE_SIZE:
            break
    for installation_id in found:
        sync_installation(db, settings, installation_id)
    known = db.scalars(select(GitHubInstallation.id).where(GitHubInstallation.id.not_in(found or [0]))).all()
    for installation_id in known:
        sync_installation(db, settings, installation_id)
    db.flush()
    return len(found)


# --- CI ---------------------------------------------------------------------------------------


def ci_link(db: Session, repository_id: int) -> ProjectRepo | None:
    """The active link of the repository (by GitHub id) in a live project, with the App installed."""
    return db.scalar(
        select(ProjectRepo)
        .join(Project, Project.id == ProjectRepo.project_id)
        .where(
            ProjectRepo.github_repo_id == repository_id,
            ProjectRepo.active.is_(True),
            ProjectRepo.installation_id.is_not(None),
            Project.deleted_at.is_(None),
        )
        .order_by(ProjectRepo.id)
        .limit(1)
    )


def ci_user(db: Session, full_name: str) -> User:
    """The bot user a repository's CI uploads as: login `<owner>/<repo>[ci]`, site role `user`. No GitHub
    account has such a login, so it can never sign in; a site admin disabling it stops the uploads."""
    login = f"{full_name}{CI_LOGIN_SUFFIX}"
    db.execute(
        insert(User)
        .values(login=login, name=f"GitHub Actions ({full_name})", role="user", disabled=False)
        .on_conflict_do_nothing(index_elements=["login"])
    )
    return db.scalars(select(User).where(User.login == login)).one()
