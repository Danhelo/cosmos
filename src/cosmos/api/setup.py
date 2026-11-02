"""First-run setup: `/api/setup` and the GitHub App manifest flow (docs/specs/10-distribution.md).

Anyone may read whether the server is open and claim it with the setup code `cosmos serve` printed. The
steps themselves (register the GitHub App, check storage, set a contact address) need *setup authority*: a
site admin, or the browser that entered the code (its grant cookie, see `cosmos.setup`). Who is a site admin
comes from the access layer (`load_caller`), so an API token bound to a project never is one here, even when
its owner is. Creating the first project is the ordinary `POST /api/projects`, so it needs a signed-in site
admin.

None of these answer 401, so the setup page works before anyone can sign in.
"""

from __future__ import annotations

import json
import logging
import re
import secrets
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import setup, site_secrets
from cosmos.api.deps import BlobStoreDep, SettingsDep
from cosmos.api.uploads import disk_usage
from cosmos.auth import check_same_origin, optional_auth, sign, unsign, utcnow
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github import GitHubError
from cosmos.models import Run, SiteSecret
from cosmos.projects import Caller, load_caller
from cosmos.storage import BlobStore

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/setup", tags=["setup"])

APP_STATE_COOKIE = "cosmos_setup_app"
APP_STATE_MAX_AGE = 3600
"""GitHub keeps a manifest flow's code for an hour."""
OWNER_PATTERN = r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$"
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PROBE_PREFIX = "setup-check"


class Claim(BaseModel):
    code: str = Field(min_length=1, max_length=100)


class AppStart(BaseModel):
    owner: Annotated[str | None, Field(pattern=OWNER_PATTERN)] = None
    """An organisation to register the App under; none: the GitHub account that is signed in on GitHub."""
    public: bool = True
    """Any GitHub account may install the App; false: only the account that owns it."""


class Contact(BaseModel):
    email: Annotated[str | None, Field(max_length=254)] = None


def _caller(request: Request, db: Session, settings: Settings) -> Caller | None:
    """The signed-in caller and the projects they can open, if any. A session the access check refuses
    counts as nobody, not as a 401; so does an upload-scope token."""
    try:
        ctx = optional_auth(request, db, settings)
    except HTTPException:
        db.rollback()
        return None
    if ctx is None or ctx.scope != "full":
        return None
    return load_caller(db, settings, ctx.user, ctx.project_id)


def _authority(
    request: Request, db: Session, settings: Settings, grant: str | None = None
) -> tuple[Caller | None, bool, bool]:
    """(caller, site admin, may run the setup steps). A token bound to a project is no site admin."""
    caller = _caller(request, db, settings)
    admin = caller is not None and caller.site_admin
    granted = setup.has_grant(db, settings, grant or request.cookies.get(setup.GRANT_COOKIE))
    return caller, admin, admin or granted


def _require_authority(request: Request, db: Session, settings: Settings) -> None:
    if not _authority(request, db, settings)[2]:
        raise HTTPException(403, "enter the setup code first, or sign in as a site admin")


def _github_app(db: Session, request: Request) -> dict[str, Any]:
    """Where the GitHub App (or OAuth app) sign-in comes from, and what the setup stored of it.

    `source`: `environment` when the environment names a GitHub App (`COSMOS_GITHUB_APP_ID`), `oauth` when it
    names only an OAuth app (`COSMOS_GITHUB_CLIENT_ID` without an App id, v1's sign-in), `setup` when the
    stored App signs people in, else null. While the environment names either, nothing stored is used
    (`site_secrets.overlay`); under `oauth` an App can still be registered here, and it takes over once the
    OAuth app's variables are removed (no install link until then: its webhooks would not verify).
    `stored`: an App the setup registered can be read."""
    raw: Settings = request.app.state.settings
    shown = ("github_app_id", "github_app_slug", "github_client_id", *site_secrets.GITHUB_APP_INFO)
    stored = site_secrets.get_many(db, raw, shown)
    unreadable = "github_client_id" not in stored and db.get(SiteSecret, "github_client_id") is not None
    if site_secrets.from_environment(raw, "github_app_id"):
        source = "environment"
    elif site_secrets.from_environment(raw, "github_client_id"):
        source = "oauth"
    elif "github_client_id" in stored:
        source = "setup"
    else:
        source = None
    kept = source in ("setup", "oauth") and "github_client_id" in stored
    slug = stored.get("github_app_slug") if kept else None
    return {
        "source": source,
        "stored": kept,
        "app_id": stored.get("github_app_id") if kept else None,
        "slug": slug,
        "name": stored.get("github_app_name") if kept else None,
        "owner": stored.get("github_app_owner") if kept else None,
        "html_url": stored.get("github_app_html_url") if kept else None,
        # Not while it waits: its webhook secret is not used until it signs people in.
        "install_url": (
            f"{raw.github_url.rstrip('/')}/apps/{slug}/installations/new"
            if slug and source == "setup"
            else None
        ),
        "created_at": site_secrets.stored_at(db, "github_client_id") if kept else None,
        "unreadable": unreadable,
    }


def _storage(settings: Settings) -> dict[str, Any]:
    if settings.storage == "s3":
        location = f"s3://{settings.s3_bucket}/{settings.s3_prefix.strip('/')}".rstrip("/")
        disk = None
    else:
        location = str(settings.blob_dir)
        disk = disk_usage(settings.blob_dir).as_dict()
    return {
        "backend": settings.storage,
        "location": location,
        "disk": disk,
        "warn_pct": settings.disk_warn_pct,
        "refuse_pct": settings.disk_refuse_pct,
    }


def _projects(db: Session, settings: Settings, caller: Caller) -> list[dict[str, Any]]:
    """The projects the site admin opens (every live one), oldest first. `placeholder` marks the empty one
    the database migration made, which the "first project" step offers to replace."""
    rows = db.execute(
        select(Run.project_id, func.count(Run.id))
        .where(Run.project_id.in_(caller.project_ids), Run.deleted_at.is_(None))
        .group_by(Run.project_id)
    )
    counts = {project_id: count for project_id, count in rows}
    placeholder = setup.placeholder_project(db)
    return [
        {
            "slug": opened.project.slug,
            "name": opened.project.name,
            "runs": counts.get(project_id, 0),
            "url": settings.project_url(opened.project.slug),
            "placeholder": project_id == placeholder,
        }
        for project_id, opened in caller.opened.items()
    ]


def setup_state(
    request: Request, db: Session, settings: Settings, grant: str | None = None
) -> dict[str, Any]:
    """`SetupState`: what the setup page shows. The steps' details only to callers with setup authority.
    `grant`: a grant issued by this request (its cookie arrives with the next one)."""
    caller, admin, authority = _authority(request, db, settings, grant)
    state: dict[str, Any] = {
        "open": setup.is_open(db, settings),
        "can_setup": authority,
        "user": {"login": caller.user.login, "site_admin": admin} if caller is not None else None,
        "sign_in": {"github": bool(settings.github_client_id), "dev": settings.dev_login_enabled},
    }
    if authority:
        state.update(
            github_app=_github_app(db, request),
            manifest=setup.github_app_manifest(settings.public_url),
            storage=_storage(settings),
            projects=_projects(db, settings, caller) if admin and caller is not None else None,
            contact_email=site_secrets.get(db, setup.CONTACT_KEY, settings),
        )
    return state


@router.get("")
def get_state(request: Request, db: DbSession, settings: SettingsDep) -> dict:
    return setup_state(request, db, settings)


@router.post("/claim")
def claim(body: Claim, request: Request, response: Response, db: DbSession, settings: SettingsDep) -> dict:
    """Use the setup code: a signed-in caller becomes the site admin; anyone else gets a grant cookie that
    lets this browser run the setup and makes whoever signs in with it the site admin."""
    check_same_origin(request, settings)
    if not setup.is_open(db, settings):
        raise HTTPException(409, "this server has a site admin already; sign in instead")
    caller = _caller(request, db, settings)
    if caller is not None and caller.token_project_id is not None:
        raise HTTPException(403, "a token bound to a project cannot set up the server")
    if not setup.claim(db, settings, body.code):
        db.rollback()
        raise HTTPException(
            403, "wrong or expired setup code; run cosmos setup-code where the server runs for a new one"
        )
    if caller is not None:
        setup.promote(db, caller.user)
        db.commit()
        log.info("first-run setup: %s is the site admin", caller.user.login)
        response.delete_cookie(setup.GRANT_COOKIE, path="/")
    else:
        grant, expires_at = setup.issue_grant(db, settings)
        db.commit()
        response.set_cookie(
            setup.GRANT_COOKIE,
            grant,
            max_age=int((expires_at - utcnow()).total_seconds()),
            httponly=True,
            samesite="lax",
            secure=settings.is_https,
            path="/",
        )
        return setup_state(request, db, settings, grant)
    return setup_state(request, db, settings)


@router.post("/github-app")
def start_github_app(
    body: AppStart, request: Request, response: Response, db: DbSession, settings: SettingsDep
) -> dict:
    """Start GitHub's App manifest flow: the browser posts `manifest` to `action`. GitHub sends it back to
    the manifest's `redirect_url` (`/api/setup/github-app/callback`) with a code for the new App."""
    check_same_origin(request, settings)
    _require_authority(request, db, settings)
    state = secrets.token_urlsafe(24)
    response.set_cookie(
        APP_STATE_COOKIE,
        sign(settings, "setup-app", state),
        max_age=APP_STATE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=settings.is_https,
        path="/api/setup",
    )
    manifest = setup.github_app_manifest(settings.public_url, public=body.public)
    return {"action": setup.manifest_form_url(settings, body.owner, state), "manifest": json.dumps(manifest)}


@router.get("/github-app/callback", include_in_schema=False)
def github_app_callback(
    request: Request, db: DbSession, settings: SettingsDep, code: str = "", state: str = ""
) -> RedirectResponse:
    """GitHub's redirect after the App was created: exchange the code for its credentials and store them."""
    expected = unsign(settings, "setup-app", request.cookies.get(APP_STATE_COOKIE))
    outcome = "created"
    if not _authority(request, db, settings)[2]:
        outcome = "denied"
    elif not code or not state or expected is None or not secrets.compare_digest(expected, state):
        outcome = "expired"
    else:
        try:
            app = setup.convert_manifest(settings, code)
        except (GitHubError, httpx.HTTPError) as exc:
            log.warning("GitHub App manifest conversion failed: %s", exc.__class__.__name__)
            outcome = "failed"
        else:
            setup.store_app(db, settings, app)
            site_secrets.invalidate(request.app.state)
            log.info("first-run setup: stored GitHub App %s (id %s)", app.get("slug"), app.get("id"))
    redirect = RedirectResponse(f"/setup?github_app={outcome}", status_code=302)
    redirect.delete_cookie(APP_STATE_COOKIE, path="/api/setup")
    return redirect


@router.delete("/github-app")
def forget_github_app(request: Request, db: DbSession, settings: SettingsDep) -> dict:
    """Forget the App the setup stored (an App configured by environment variables stays)."""
    check_same_origin(request, settings)
    _require_authority(request, db, settings)
    setup.forget_app(db)
    site_secrets.invalidate(request.app.state)
    # `settings` still carries the forgotten App; the configured ones say how sign-in works now.
    return setup_state(request, db, request.app.state.settings)


@router.post("/storage-check")
def storage_check(request: Request, db: DbSession, settings: SettingsDep, store: BlobStoreDep) -> dict:
    """Write, read back and delete a small file in the blob store."""
    check_same_origin(request, settings)
    _require_authority(request, db, settings)
    detail = probe(store)
    return {**_storage(settings), "ok": detail is None, "detail": detail, "checked_at": utcnow()}


def probe(store: BlobStore) -> str | None:
    """None when the store keeps and returns a file, else what went wrong (no stored content in it)."""
    key = f"{PROBE_PREFIX}-{secrets.token_hex(8)}"
    data = secrets.token_bytes(64)
    try:
        store.put_bytes(key, data)
        if store.get_bytes(key) != data:
            return "the file read back differs from the one written"
        store.delete(key)
        if store.exists(key):
            return "the file could not be deleted"
    except Exception as exc:  # noqa: BLE001 - any backend error (OSError, botocore) is the answer
        return f"{exc.__class__.__name__}: {exc}"[:500]
    return None


@router.put("/contact")
def set_contact(body: Contact, request: Request, db: DbSession, settings: SettingsDep) -> dict:
    """The operator's address, shown to people who sign in to no project; empty or null removes it."""
    check_same_origin(request, settings)
    _require_authority(request, db, settings)
    email = (body.email or "").strip()
    if email and not EMAIL_PATTERN.match(email):
        raise HTTPException(422, "email: not an email address")
    if email:
        site_secrets.put(db, settings, {setup.CONTACT_KEY: email})
    else:
        site_secrets.remove(db, setup.CONTACT_KEY)
    db.commit()
    return setup_state(request, db, settings)
