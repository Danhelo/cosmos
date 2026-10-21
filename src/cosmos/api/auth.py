"""Login, logout, OAuth callback, dev login and `/api/me`."""

from __future__ import annotations

import html
import logging
import secrets
from typing import Annotated
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy import exists, select

from cosmos import auth
from cosmos.auth import CurrentUser, SettingsDep
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.models import USER_ROLES, ApiToken, User, WebSession

log = logging.getLogger(__name__)
router = APIRouter(tags=["auth"])


PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'"
PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · cosmos</title>
<style>
body {{ font: 15px/1.5 system-ui, sans-serif; margin: 0; background: #f7f7f8; color: #1d1d1f; }}
main {{ max-width: 28rem; margin: 18vh auto 0; padding: 0 16px; }}
a {{ color: #4b3fd1; }}
@media (prefers-color-scheme: dark) {{ body {{ background: #141416; color: #ececf0; }} a {{ color: #a99cff; }} }}
</style></head>
<body><main><h1>{title}</h1>{body}</main></body></html>"""


def _user_json(user: User) -> dict:
    return {"login": user.login, "name": user.name, "avatar_url": user.avatar_url, "role": user.role}


def _page(title: str, body: str, status_code: int = 200) -> HTMLResponse:
    return HTMLResponse(
        PAGE.format(title=html.escape(title), body=body),
        status_code=status_code,
        headers={"Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-store"},
    )


def _wants_html(request: Request) -> bool:
    return "text/html" in request.headers.get("accept", "")


def _dev_login_hint(settings: Settings, next_url: str) -> str:
    if not settings.dev_login_enabled:
        return "<p>Ask the administrator to configure a GitHub OAuth app.</p>"
    href = html.escape("/auth/dev-login?" + urlencode({"login": "dev", "next": next_url}), quote=True)
    return (
        f'<p>This is a local instance with dev login: <a href="{href}">sign in as <code>dev</code></a>.</p>'
    )


@router.get("/auth/signed-out", include_in_schema=False)
def signed_out(settings: SettingsDep) -> HTMLResponse:
    """Where "Sign out" lands: deliberately does not start a new login."""
    link = '<p><a href="/auth/login?next=/">Sign in again</a></p>' if settings.github_client_id else ""
    return _page(
        "Signed out", f"<p>You are signed out of cosmos.</p>{link or _dev_login_hint(settings, '/')}"
    )


@router.get("/auth/login")
def login(request: Request, settings: SettingsDep, next: str | None = None) -> Response:
    if not settings.github_client_id:
        if _wants_html(request):
            body = "<p>GitHub login is not configured on this cosmos instance.</p>"
            return _page("Sign in", body + _dev_login_hint(settings, auth.safe_next(next)), 503)
        hint = "; for local use open /auth/dev-login?login=<name>" if settings.dev_login_enabled else ""
        raise HTTPException(503, f"GitHub login is not configured{hint}")
    state = secrets.token_urlsafe(24)
    response = RedirectResponse(auth.authorize_url(settings, state), status_code=302)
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
) -> RedirectResponse:
    decoded = auth.decode_state(settings, request.cookies.get(auth.STATE_COOKIE))
    if decoded is None or not state or not secrets.compare_digest(decoded[0], state):
        raise HTTPException(400, "invalid OAuth state; please try logging in again")
    if not code:
        raise HTTPException(400, "missing OAuth code")
    next_url = decoded[1]

    try:
        token = auth.exchange_code(settings, code)
        gh_user = auth.fetch_github_user(settings, token)
        login_name = str(gh_user["login"])
        if auth.is_listed(settings, login_name):
            allowed, checked = True, False
        elif settings.access_repo:
            allowed, checked = auth.check_repo_access(settings, token), True
        else:
            allowed, checked = False, False
    except (auth.GitHubError, httpx.HTTPError, KeyError) as exc:
        log.warning("GitHub login failed: %s", exc)
        raise HTTPException(502, "GitHub login failed") from exc
    if not allowed:
        raise HTTPException(403, f"{login_name} does not have access to this cosmos instance")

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
    user.gh_token_enc = auth.encrypt_token(settings, token)
    if checked:
        user.access_checked_at = auth.utcnow()
    cookie = auth.create_session(db, settings, user)
    db.commit()

    response = RedirectResponse(next_url, status_code=302)
    auth.set_session_cookie(response, settings, cookie)
    response.delete_cookie(auth.STATE_COOKIE, path="/auth")
    return response


@router.get("/auth/dev-login")
def dev_login(
    login: Annotated[str, Query(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9-]+$")],
    db: DbSession,
    settings: SettingsDep,
    role: str | None = None,
    next: str | None = None,
) -> RedirectResponse:
    """Local/test login without GitHub; only when COSMOS_DEV_LOGIN is on and PUBLIC_URL is not https."""
    if not settings.dev_login_enabled:
        raise HTTPException(404, "Not Found")
    if role is not None and role not in USER_ROLES:
        raise HTTPException(400, f"role must be one of {', '.join(USER_ROLES)}")
    user = auth.upsert_user(db, settings, login, role=role)
    if user.disabled:
        raise HTTPException(403, "account disabled")
    cookie = auth.create_session(db, settings, user)
    db.commit()
    response = RedirectResponse(auth.safe_next(next), status_code=302)
    auth.set_session_cookie(response, settings, cookie)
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
            user.gh_token_enc = None  # nothing left that needs the repo-scope token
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
def me(user: CurrentUser) -> dict:
    return _user_json(user)
