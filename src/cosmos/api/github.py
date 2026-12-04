"""The GitHub App's endpoints (docs/specs/02-github-app.md): its webhook, and the data of the setup page
GitHub sends people to after they install the App (`/github/setup`), where they link the installation's
repositories to a project.

The webhook needs no session: its signature is the authentication. The setup endpoints need a login and
offer only repositories the caller can read; a repository linked to a project the caller cannot open is
shown as "linked to another project", never by name.
"""

from __future__ import annotations

import json
import logging
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos.api.projects import MAX_REPOS, SIGN_IN_AGAIN, check_unlinked, readable, repo_list
from cosmos.auth import CallerDep, SettingsDep, user_token
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github import GitHubError, TokenRefused, repo_access
from cosmos.github_app import client, installations, webhooks
from cosmos.github_app.credentials import auth_mode, github_credentials
from cosmos.models import GitHubInstallation, Project, ProjectRepo
from cosmos.projects import Caller

log = logging.getLogger(__name__)
router = APIRouter(tags=["github"])

OAUTH_MODE_REPOS = 100
"""With COSMOS_GITHUB_AUTH=oauth the setup page checks the caller's access repository by repository, so it
lists at most this many."""


# --- the webhook ------------------------------------------------------------------------------


async def _webhook_body(request: Request) -> bytes:
    """The raw body (the signature covers its exact bytes); 413 past GitHub's 25 MB."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > webhooks.MAX_PAYLOAD_BYTES:
        raise HTTPException(413, "webhook payload too large")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > webhooks.MAX_PAYLOAD_BYTES:
            raise HTTPException(413, "webhook payload too large")
    return bytes(body)


@router.post("/api/github/webhook", status_code=202)
def webhook(
    body: Annotated[bytes, Depends(_webhook_body)],
    db: DbSession,
    settings: SettingsDep,
    event: Annotated[str | None, Header(alias="X-GitHub-Event")] = None,
    delivery: Annotated[str | None, Header(alias="X-GitHub-Delivery")] = None,
    signature: Annotated[str | None, Header(alias="X-Hub-Signature-256")] = None,
) -> dict:
    """Check the signature, keep the delivery and queue a `github_event` job; the worker handles it."""
    secret = github_credentials(settings, db).webhook_secret
    if not secret:
        raise HTTPException(503, "GitHub webhooks are refused: COSMOS_GITHUB_WEBHOOK_SECRET is not set")
    if not webhooks.signature_ok(secret, body, signature):
        raise HTTPException(401, "invalid or missing X-Hub-Signature-256")
    if not event or not delivery or len(delivery) > 100:
        raise HTTPException(400, "missing X-GitHub-Event or X-GitHub-Delivery")
    if event not in webhooks.HANDLERS:
        return {"status": "ignored"}
    try:
        payload = json.loads(body)
    except ValueError:
        raise HTTPException(400, "the webhook body is not JSON") from None
    if not isinstance(payload, dict):
        raise HTTPException(400, "the webhook body is not a JSON object")
    queued = webhooks.record(db, delivery, event, payload)
    return {"status": "queued" if queued else "duplicate"}


# --- the setup page ---------------------------------------------------------------------------


class LinkBody(BaseModel):
    project: str = Field(min_length=1, max_length=100)
    repos: list[str] = Field(min_length=1, max_length=MAX_REPOS)


def _installation_json(row: GitHubInstallation, settings: Settings) -> dict:
    account = row.account_login
    manage = (
        f"{settings.github_url}/organizations/{account}/settings/installations/{row.id}"
        if row.account_type == "Organization"
        else f"{settings.github_url}/settings/installations/{row.id}"
    )
    return {
        "id": row.id,
        "account_login": account,
        "account_type": row.account_type,
        "target_repos": row.target_repos,
        "suspended": row.suspended_at is not None,
        "manage_url": manage,
    }


def _caller_token(db: Session, settings: Settings, caller: Caller) -> str | None:
    """The caller's GitHub token (refreshed when due); None for a dev login."""
    try:
        token = user_token(db, settings, caller.user)
    except TokenRefused as exc:
        raise HTTPException(401, SIGN_IN_AGAIN) from exc
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("refreshing the GitHub token of %s failed: %s", caller.user.login, exc)
        raise HTTPException(502, "GitHub did not answer; try again in a minute") from exc
    if token is None and not settings.dev_login_enabled:
        raise HTTPException(401, SIGN_IN_AGAIN)
    return token


def readable_installation(
    db: Session, settings: Settings, caller: Caller, installation_id: int
) -> tuple[GitHubInstallation, list[dict[str, Any]]]:
    """The installation and its repositories the caller can read on GitHub; 404 when the App is not
    configured, the installation does not exist or the caller cannot see it (with COSMOS_GITHUB_AUTH=oauth:
    reads none of its repositories). Only then is it recorded, and links in cosmos brought in step with
    what GitHub says (flushed), so probing installation ids learns and records nothing. A token bound to a
    project is refused: this asks GitHub with the account's own GitHub access."""
    caller.require_account("use the GitHub App setup page")
    if not github_credentials(settings, db).app:
        raise HTTPException(404, "this server has no GitHub App")
    token = _caller_token(db, settings, caller)
    try:
        data = client.get_installation(settings, installation_id, db=db)
        if data is None:
            raise HTTPException(404, "installation not found")
        if token is None:  # dev login: local instances only
            repos = client.installation_repos(settings, installation_id, db=db)
        elif auth_mode(settings, db) == "app":
            found = installations.user_installation_repos(settings, token, installation_id)
            if found is None:
                raise HTTPException(404, "installation not found")
            repos = found
        else:
            covered = client.installation_repos(settings, installation_id, db=db)[:OAUTH_MODE_REPOS]
            repos = [repo for repo in covered if repo_access(settings, token, repo["full_name"]) is not None]
            if not repos:  # GitHub does not say whether the user may see the installation itself
                raise HTTPException(404, "installation not found")
    except TokenRefused as exc:
        raise HTTPException(401, SIGN_IN_AGAIN) from exc
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("reading GitHub App installation %s failed: %s", installation_id, exc)
        raise HTTPException(502, "GitHub did not answer; try again in a minute") from exc
    if (row := installations.upsert_installation(db, data)) is None:
        raise HTTPException(404, "installation not found")
    installations.attach_repos(db, installation_id, repos)
    return row, repos


def _links(db: Session, repos: list[dict[str, Any]]) -> dict[str, list[tuple[Project, ProjectRepo]]]:
    """The live projects linking each repository, by lowercased full name."""
    names = [repo["full_name"].lower() for repo in repos]
    ids = [repo["id"] for repo in repos if isinstance(repo.get("id"), int)]
    if not names:
        return {}
    rows = db.execute(
        select(Project, ProjectRepo)
        .join(ProjectRepo, ProjectRepo.project_id == Project.id)
        .where(
            Project.deleted_at.is_(None),
            ProjectRepo.active.is_(True),
            func.lower(ProjectRepo.full_name).in_(names) | ProjectRepo.github_repo_id.in_(ids or [0]),
        )
    ).all()
    by_id = {repo["id"]: repo["full_name"].lower() for repo in repos if isinstance(repo.get("id"), int)}
    found: dict[str, list[tuple[Project, ProjectRepo]]] = {}
    for project, link in rows:
        key = by_id.get(link.github_repo_id) or link.full_name.lower()
        found.setdefault(key, []).append((project, link))
    return found


@router.get("/api/github/installations/{installation_id}")
def get_installation(installation_id: int, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """What the setup page shows: the installation, the repositories of it the caller can read with the
    project each is linked to, and where the caller may link them."""
    row, repos = readable_installation(db, settings, caller, installation_id)
    links = _links(db, repos)
    db.commit()
    items = []
    for repo in sorted(repos, key=lambda r: r["full_name"].lower()):
        linked = links.get(repo["full_name"].lower(), [])
        visible = [project for project, _ in linked if caller.can(project.id)]
        items.append(
            {
                "full_name": repo["full_name"],
                "private": bool(repo.get("private")),
                "default_branch": repo.get("default_branch")
                if isinstance(repo.get("default_branch"), str)
                else None,
                "linked": bool(linked),
                "project": {"slug": visible[0].slug, "name": visible[0].name} if visible else None,
            }
        )
    admin_of = [
        {"slug": o.project.slug, "name": o.project.name} for o in caller.opened.values() if o.role == "admin"
    ]
    return {
        "installation": _installation_json(row, settings),
        "repos": items,
        "projects": admin_of,
        "can_create": caller.site_admin,
        "project_creation": settings.project_creation,
    }


@router.post("/api/github/installations/{installation_id}/link")
def link_repos(
    installation_id: int, body: LinkBody, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """Link repositories of the installation to a project the caller administers; returns its repo links."""
    caller.require_account("use the GitHub App setup page")
    project = caller.project(body.project.strip(), "admin")
    row, repos = readable_installation(db, settings, caller, installation_id)
    offered = {repo["full_name"].lower(): repo for repo in repos}
    chosen: list[dict[str, Any]] = []
    for name in dict.fromkeys(name.strip().lower() for name in body.repos):
        if name not in offered:
            raise HTTPException(422, f"{name} is not in this installation, or you cannot read it")
        chosen.append(offered[name])
    # Reading a repo is not enough to link it: that takes push access (`readable`).
    readable(db, settings, caller.user, [repo["full_name"] for repo in chosen], site_admin=caller.site_admin)
    check_unlinked(db, caller, [repo["full_name"] for repo in chosen], project.id)
    for repo in chosen:
        link = db.scalar(
            select(ProjectRepo).where(
                ProjectRepo.project_id == project.id,
                func.lower(ProjectRepo.full_name) == repo["full_name"].lower(),
            )
        )
        if link is None:
            link = ProjectRepo(project_id=project.id, full_name=repo["full_name"])
            db.add(link)
        link.active, link.installation_id = row.suspended_at is None, installation_id
        if isinstance(repo.get("id"), int):
            link.github_repo_id = repo["id"]
        if isinstance(repo.get("default_branch"), str):
            link.default_branch = repo["default_branch"]
    db.commit()
    return {"project": project.slug, "url": settings.project_url(project.slug), **repo_list(db, project)}
