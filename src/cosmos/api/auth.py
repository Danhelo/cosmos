"""Login, logout, OAuth callback, dev login and `/api/me`.

Signing in goes through the GitHub App's user authorization, or v1's OAuth app (COSMOS_GITHUB_AUTH). It needs
access to a project (a readable linked repo, an invite or ALLOWED_LOGINS), a pending invite, or the site admin
role. When anyone may ask for a project (PROJECT_CREATION `approval` or `open`) a user without one signs in too
and lands on the request form; with `admin` they get the "You don't have access to any cosmos project" page.
"""

from __future__ import annotations

import html
import ipaddress
import logging
import secrets
from typing import Annotated
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy import exists, func, select

from cosmos import MIN_CLI_VERSION, __version__, auth, github, page_style, projects, setup, site_secrets
from cosmos.auth import CallerDep, SettingsDep, UploadCaller
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.feedback import own_reports
from cosmos.github_app import login as github_login
from cosmos.github_app.credentials import github_credentials
from cosmos.models import PROJECT_ROLES, ApiToken, Feedback, Project, ProjectRequest, User, WebSession
from cosmos.projects import ROLE_RANK

log = logging.getLogger(__name__)
router = APIRouter(tags=["auth"])


PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; form-action 'none'"


NO_ACCESS_TITLE = "You don't have access to any cosmos project"


SIGN_IN_AGAIN = page_style.button("/auth/login?next=/", "Sign in again")


def html_page(title: str, body: str, status_code: int = 200, *, action: str = "") -> HTMLResponse:
    """A page in the app's look (`page_style`): `title` is text, `body` is HTML the caller escaped, `action`
    the page's one next step as a button (`page_style.button`). Sign-in and access pages show a person,
    errors a warning sign."""
    icon = "user" if status_code in (200, 403) else "alert"
    return HTMLResponse(
        page_style.page(title, body, icon=icon, action=action),
        status_code=status_code,
        headers={"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-store"},
    )


def _wants_html(request: Request) -> bool:
    return "text/html" in request.headers.get("accept", "")


def _dev_login_hint(settings: Settings, next_url: str) -> str:
    if not settings.dev_login_enabled:
        return "<p>Ask the administrator to configure GitHub sign-in (the cosmos GitHub App).</p>"
    href = html.escape("/auth/dev-login?" + urlencode({"login": "dev", "next": next_url}), quote=True)
    return (
        f'<p>This is a local instance with dev login: <a href="{href}">sign in as <code>dev</code></a>.</p>'
    )


def _no_access(
    request: Request, login: str, contact: str | None = None, setup_open: bool = False
) -> Response:
    """The login refusal for someone who can open no project (PROJECT_CREATION=admin). `contact`: the
    address the setup stored; `setup_open`: the server has no site admin yet."""
    detail = f"{NO_ACCESS_TITLE} ({login})"
    if not _wants_html(request):
        raise HTTPException(403, detail)
    who = html.escape(login)
    body = (
        f"<p>You are signed in to GitHub as <strong>{who}</strong>, but no cosmos project lets you in yet."
        " To get access, either:</p><ul>"
        f"<li>ask a project admin to invite your GitHub login <code>{who}</code>, or</li>"
        "<li>ask for read access to a GitHub repository linked to a project.</li></ul>"
    )
    if contact:
        address = html.escape(contact, quote=True)
        body += f'<p>The people who run this server: <a href="mailto:{address}">{address}</a>.</p>'
    if setup_open:
        body += (
            "<p>This server has no site admin yet. If you run it, enter the setup code from its log on "
            '<a href="/setup">the setup page</a> first.</p>'
        )
    return html_page(NO_ACCESS_TITLE, body, 403, action=SIGN_IN_AGAIN)


@router.get("/auth/signed-out", include_in_schema=False)
def signed_out(settings: SettingsDep) -> HTMLResponse:
    """Where "Sign out" lands: deliberately does not start a new login."""
    body = "<p>You are signed out of cosmos.</p>"
    if github_credentials(settings).login:
        return html_page("Signed out", body, action=SIGN_IN_AGAIN)
    return html_page("Signed out", body + _dev_login_hint(settings, "/"))


README_URL = "https://github.com/Danhelo/cosmos#readme"

SIGN_IN_TITLE = "Sign in to cosmos"


@router.get("/auth/sign-in", include_in_schema=False)
def sign_in(request: Request, db: DbSession, settings: SettingsDep, next: str | None = None) -> Response:
    """The front door, where the app sends a signed-out browser: what cosmos is, this server's address, and
    "Sign in with GitHub" (plus dev login where it is on). A browser already signed in goes on to `next`; a
    server without GitHub sign-in hands over to `/auth/login`, which sets it up or explains."""
    next_url = auth.safe_next(next)
    if auth._authenticate(request, db, settings) is not None:
        return RedirectResponse(next_url, status_code=302)
    github_on = bool(github_credentials(settings, db).login)
    if not github_on and not settings.dev_login_enabled:
        return RedirectResponse("/auth/login?" + urlencode({"next": next_url}), status_code=302)
    body = (
        '<p class="lede">cosmos is a place to share and read Inspect eval logs: upload a folder of logs, then'
        " browse every run, sample and transcript, compare runs and comment on them with your team.</p>"
        f"<p>This server is <strong>{html.escape(settings.public_host)}</strong>. Sign in with the GitHub"
        " account a project admin invited, or one that can read a repository linked to a project.</p>"
    )
    actions = []
    if github_on:
        actions.append(
            page_style.button(
                "/auth/login?" + urlencode({"next": next_url}), "Sign in with GitHub", primary=True
            )
        )
    if settings.dev_login_enabled:
        dev = "/auth/dev-login?" + urlencode({"login": "dev", "next": next_url})
        actions.append(page_style.button(dev, "Sign in as dev (local)", primary=not github_on))
    foot = f'New to cosmos? <a href="{html.escape(README_URL, quote=True)}">Read what it does and how to run it</a>.'
    return HTMLResponse(
        page_style.page(SIGN_IN_TITLE, body, icon="brand", action="".join(actions), foot=foot, tab="Sign in"),
        headers={"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-store"},
    )


@router.get("/auth/login")
def login(request: Request, db: DbSession, settings: SettingsDep, next: str | None = None) -> Response:
    if not github_credentials(settings, db).login:
        if _wants_html(request) and setup.is_open(db, settings):
            return RedirectResponse("/setup", status_code=302)  # a new server: set it up first
        if _wants_html(request):
            body = "<p>GitHub login is not configured on this cosmos instance.</p>"
            return html_page("Sign in", body + _dev_login_hint(settings, auth.safe_next(next)), 503)
        hint = "; for local use open /auth/dev-login?login=<name>" if settings.dev_login_enabled else ""
        raise HTTPException(503, f"GitHub login is not configured{hint}")
    state = secrets.token_urlsafe(24)
    scope = auth.oauth_scope(db, settings)
    response = RedirectResponse(auth.authorize_url(settings, state, scope), status_code=302)
    response.set_cookie(
        auth.STATE_COOKIE,
        auth.encode_state(settings, state, auth.safe_next(next)),
        max_age=auth.STATE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=settings.is_https,
        path="/auth",
    )
    return response


@router.get("/auth/callback")
def callback(
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    code: str = "",
    state: str = "",
    installation_id: int | None = None,
    setup_action: str | None = None,
) -> Response:
    if not state and installation_id is not None:
        # Installing the GitHub App with "Request user authorization during installation" lands here, without
        # the state a sign-in from cosmos carries. The code is not used: the setup page signs in properly
        # (its API calls send a signed-out browser through /auth/login) and asks GitHub about the installation.
        query = {"installation_id": installation_id, "setup_action": setup_action or "install"}
        return RedirectResponse(f"/github/setup?{urlencode(query)}", status_code=302)
    decoded = auth.decode_state(settings, request.cookies.get(auth.STATE_COOKIE))
    if decoded is None or not state or not secrets.compare_digest(decoded[0].encode(), state.encode()):
        raise HTTPException(400, "invalid OAuth state; please try logging in again")
    if not code:
        raise HTTPException(400, "missing OAuth code")
    next_url = decoded[1]

    try:
        tokens = github_login.exchange_code(settings, code, db)
        gh_user = github.fetch_github_user(settings, tokens.access_token)
        login_name = str(gh_user["login"])
        found = projects.check_repos(settings, tokens.access_token, projects.linked_repos(db))
    except (github.GitHubError, httpx.HTTPError, KeyError) as exc:
        log.warning("GitHub login failed: %s", exc)
        raise HTTPException(502, "GitHub login failed") from exc

    try:
        user = auth.upsert_user(
            db,
            settings,
            login_name,
            github_id=gh_user.get("id"),
            name=gh_user.get("name"),
            avatar_url=gh_user.get("avatar_url"),
        )
    except auth.LoginConflict as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    if user.disabled:
        db.rollback()
        raise HTTPException(403, "account disabled")
    if not user.email_chosen and isinstance(gh_user.get("email"), str) and "@" in gh_user["email"]:
        # their public GitHub email, for notifications, until they set or clear an address themselves
        user.email = user.email or gh_user["email"][:254]
    projects.apply_repo_access(db, user, found)
    projects.accept_invites(db, user)
    promoted = setup.redeem(db, settings, request.cookies.get(setup.GRANT_COOKIE), user)
    opened = projects.project_roles(db, settings, user)
    site_admin = promoted or projects.is_site_admin(settings, user)
    if not opened and not site_admin and settings.project_creation == "admin":
        db.rollback()
        contact = site_secrets.get(db, setup.CONTACT_KEY, settings)
        return _no_access(request, login_name, contact, setup.is_open(db, settings))
    auth.store_user_tokens(settings, user, tokens)
    cookie = auth.create_session(db, settings, user)
    db.commit()

    landing = "/setup" if promoted else next_url if opened else "/projects/new"
    response = RedirectResponse(landing, status_code=302)
    auth.set_session_cookie(response, settings, cookie)
    response.delete_cookie(auth.STATE_COOKIE, path="/auth")
    if promoted:
        response.delete_cookie(setup.GRANT_COOKIE, path="/")
    return response


def local_client(request: Request) -> bool:
    """Whether the request comes from a loopback, private or link-local address (after the trusted proxy's
    `X-Forwarded-For`, COSMOS_FORWARDED_ALLOW_IPS). Uvicorn over TCP always gives an address; a client that
    has none (a Unix socket) is local. A host that is not an IP address (uvicorn passes on an `X-Forwarded-For`
    entry such as `unknown` as it is) is not."""
    if request.client is None:
        return True
    try:
        address = ipaddress.ip_address((request.client.host or "").split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback or address.is_private or address.is_link_local


@router.get("/auth/dev-login")
def dev_login(
    login: Annotated[str, Query(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9-]+$")],
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    role: str | None = None,
    project: str | None = None,
    site_admin: bool = False,
    next: str | None = None,
) -> RedirectResponse:
    """Local/test login without GitHub; only when COSMOS_DEV_LOGIN is on and PUBLIC_URL is not https.

    `role` (viewer, uploader, admin) is granted in `project`, or in the first project when no project is
    named; `role=admin` without a project, or `site_admin=true`, makes the user a site admin instead. A new
    user who names neither gets `uploader` in the first project, as in v1. A browser that entered the setup
    code makes the user the site admin, as a GitHub sign-in would.
    """
    if not settings.dev_login_enabled:
        raise HTTPException(404, "Not Found")
    if settings.forwarded_allow_ips == "*":  # any client could then name its own address
        raise HTTPException(403, "dev login is off while COSMOS_FORWARDED_ALLOW_IPS is *")
    if not local_client(request):
        raise HTTPException(403, "dev login only answers requests from this machine or a private network")
    if role is not None and role not in PROJECT_ROLES:
        raise HTTPException(400, f"role must be one of {', '.join(PROJECT_ROLES)}")
    target = None
    if project is not None:
        target = db.scalar(select(Project).where(Project.slug == project, Project.deleted_at.is_(None)))
        if target is None:
            raise HTTPException(400, f"no project {project}")
    promote = site_admin or (role == "admin" and project is None)
    site_role = "site_admin" if promote else ("user" if role is not None and project is None else None)
    user = auth.upsert_user(db, settings, login, role=site_role)
    if user.disabled:
        raise HTTPException(403, "account disabled")
    if not promote:
        target = target or projects.first_project(db)
        has_any = projects.project_roles(db, settings, user)
        if target is not None and (role is not None or not has_any):
            projects.grant(db, target.id, user.id, role or projects.ALLOWLIST_ROLE)
    redeemed = setup.redeem(db, settings, request.cookies.get(setup.GRANT_COOKIE), user)
    cookie = auth.create_session(db, settings, user)
    db.commit()
    response = RedirectResponse(auth.safe_next(next), status_code=302)
    auth.set_session_cookie(response, settings, cookie)
    if redeemed:
        response.delete_cookie(setup.GRANT_COOKIE, path="/")
    return response


@router.post("/auth/logout", status_code=204)
def logout(request: Request, db: DbSession, settings: SettingsDep) -> Response:
    session_id = auth.unsign(settings, "session", request.cookies.get(auth.SESSION_COOKIE))
    web_session = db.get(WebSession, session_id) if session_id is not None else None
    if web_session is not None:
        auth.check_same_origin(request, settings)
        user = web_session.user
        db.delete(web_session)
        db.flush()
        if not _still_in_use(db, user):
            auth.forget_user_tokens(user)  # nothing left that needs the GitHub token
        db.commit()
    response = Response(status_code=204)
    response.delete_cookie(
        auth.SESSION_COOKIE, path="/", httponly=True, samesite="lax", secure=settings.is_https
    )
    return response


def _still_in_use(db: DbSession, user: User) -> bool:
    """Whether the user has another live web session or an unrevoked API token."""
    sessions = exists().where(WebSession.user_id == user.id, WebSession.expires_at > auth.utcnow())
    tokens = exists().where(ApiToken.user_id == user.id, ApiToken.revoked_at.is_(None))
    return bool(db.scalar(select(sessions | tokens)))


@router.get("/api/me")
def me(caller: CallerDep, db: DbSession, settings: SettingsDep, project: str | None = None) -> dict:
    """The caller, their site role and the projects they can open. `role` is their role in `?project=`
    (null when they cannot open it), else their highest role in any project (null when none).
    `feedback_updates` counts the caller's reports whose status changed since they looked; site admins also
    get the number of new reports (`new_feedback`). `mcp` and `oauth_dcr` say whether the server offers its MCP
    endpoint and lets apps register themselves (COSMOS_MCP, COSMOS_OAUTH_DCR), for the connect guides."""
    user = caller.user
    opened = list(caller.opened.values())
    if project is not None:
        found = caller.find(project)
        role = found.role if found else None
    elif opened:
        role = max((o.role for o in opened), key=ROLE_RANK.__getitem__)
    else:
        role = None
    pending = new_feedback = None
    if caller.site_admin:
        pending = db.scalar(
            select(func.count()).select_from(ProjectRequest).where(ProjectRequest.status == "pending")
        )
        new_feedback = db.scalar(select(func.count()).select_from(Feedback).where(Feedback.status == "new"))
    updates = db.scalar(
        select(func.count()).select_from(Feedback).where(*own_reports(caller), Feedback.reporter_unread)
    )
    return {
        "login": user.login,
        "name": user.name,
        "avatar_url": user.avatar_url,
        "role": role,
        "site_role": "site_admin" if caller.site_admin else "user",
        "projects": [{"slug": o.project.slug, "name": o.project.name, "role": o.role} for o in opened],
        "project_creation": settings.project_creation,
        "pending_requests": pending,
        "version": __version__,
        "min_cli": MIN_CLI_VERSION,
        "feedback_updates": updates,
        "new_feedback": new_feedback,
        "mcp": settings.mcp,
        "oauth_dcr": settings.mcp and settings.oauth_dcr,
        "review_blind": user.review_blind,
    }


class MeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    review_blind: bool | None = None


@router.patch("/api/me")
def patch_me(body: MeBody, caller: CallerDep, db: DbSession) -> dict:
    """The caller's own preferences: `review_blind` (open a study in blind review while it has claims they
    have not answered) is the only one for now."""
    user = caller.user
    if body.review_blind is not None:
        user.review_blind = body.review_blind
    db.commit()
    return {"review_blind": user.review_blind}


@router.get("/api/whoami")
def whoami(ctx: Annotated[auth.AuthContext, Depends(auth.current_auth)], caller: UploadCaller) -> dict:
    """Who a token (of either scope) or session belongs to, the project a token is bound to, and the
    projects the caller can open with their role: what `cosmos doctor` checks before an upload."""
    bound = caller.token_project_id
    return {
        "login": caller.user.login,
        "via": ctx.via,
        "scope": ctx.scope,
        "project": caller.slug(bound) if bound is not None and bound in caller.opened else None,
        "projects": [
            {"slug": o.project.slug, "name": o.project.name, "role": o.role} for o in caller.opened.values()
        ],
        "version": __version__,
        "min_cli": MIN_CLI_VERSION,
    }
