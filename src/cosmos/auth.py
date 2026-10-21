"""Authentication: GitHub OAuth, repo-access checks, web sessions, API tokens and role dependencies."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import string
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal, NoReturn
from urllib.parse import urlencode, urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.models import USER_ROLES, ApiToken, User, WebSession

log = logging.getLogger(__name__)

SESSION_COOKIE = "cosmos_session"
STATE_COOKIE = "cosmos_oauth_state"
STATE_MAX_AGE = 600
ACCESS_RECHECK = timedelta(hours=1)
TOKEN_ALPHABET = string.ascii_lowercase + string.digits
ROLE_RANK = {role: rank for rank, role in enumerate(USER_ROLES)}

Role = Literal["viewer", "uploader", "admin"]


def utcnow() -> datetime:
    return datetime.now(UTC)


# --- signing and encryption -------------------------------------------------------------------


def _hmac(settings: Settings, purpose: str, value: str) -> str:
    key = hashlib.sha256(f"cosmos:{purpose}:{settings.secret_key}".encode()).digest()
    digest = hmac.new(key, value.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def sign(settings: Settings, purpose: str, value: str) -> str:
    return f"{value}.{_hmac(settings, purpose, value)}"


def unsign(settings: Settings, purpose: str, signed: str | None) -> str | None:
    if not signed or "." not in signed:
        return None
    value, mac = signed.rsplit(".", 1)
    return value if hmac.compare_digest(mac, _hmac(settings, purpose, value)) else None


def _fernet(settings: Settings) -> Fernet:
    key = hashlib.sha256(f"cosmos:gh-token:{settings.secret_key}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_token(settings: Settings, token: str) -> str:
    return _fernet(settings).encrypt(token.encode()).decode()


def decrypt_token(settings: Settings, encrypted: str | None) -> str | None:
    if not encrypted:
        return None
    try:
        return _fernet(settings).decrypt(encrypted.encode()).decode()
    except InvalidToken:
        return None


# --- GitHub ---------------------------------------------------------------------------------


class GitHubError(Exception):
    pass


class LoginConflict(Exception):
    """A renamed GitHub account's new login is held by a cosmos user not linked to any GitHub account."""


def oauth_scope(settings: Settings) -> str:
    return "repo" if settings.access_repo else "read:user"


def authorize_url(settings: Settings, state: str) -> str:
    query = urlencode(
        {
            "client_id": settings.github_client_id,
            "redirect_uri": f"{settings.public_url}/auth/callback",
            "scope": oauth_scope(settings),
            "state": state,
            "allow_signup": "false",
        }
    )
    return f"{settings.github_url}/login/oauth/authorize?{query}"


def _github_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def exchange_code(settings: Settings, code: str) -> str:
    response = httpx.post(
        f"{settings.github_url}/login/oauth/access_token",
        data={
            "client_id": settings.github_client_id,
            "client_secret": settings.github_client_secret,
            "code": code,
            "redirect_uri": f"{settings.public_url}/auth/callback",
        },
        headers={"Accept": "application/json"},
        timeout=15,
    )
    token = response.json().get("access_token") if response.status_code == 200 else None
    if not token:
        raise GitHubError("GitHub did not return an access token")
    return token


def fetch_github_user(settings: Settings, token: str) -> dict:
    response = httpx.get(f"{settings.github_api_url}/user", headers=_github_headers(token), timeout=15)
    if response.status_code != 200:
        raise GitHubError(f"GitHub /user returned {response.status_code}")
    return response.json()


def check_repo_access(settings: Settings, token: str) -> bool:
    """True when the token can read `ACCESS_REPO`; False on 401/403/404. Raises on other failures."""
    response = httpx.get(
        f"{settings.github_api_url}/repos/{settings.access_repo}", headers=_github_headers(token), timeout=15
    )
    if response.status_code == 200:
        return True
    if response.status_code in (401, 403, 404):
        return False
    raise GitHubError(f"GitHub /repos returned {response.status_code}")


def is_listed(settings: Settings, login: str) -> bool:
    """Logins in ALLOWED_LOGINS or ADMIN_LOGINS are always allowed, without a repo check."""
    login = login.lower()
    return login in settings.allowed_login_set or login in settings.admin_login_set


# --- users and sessions ---------------------------------------------------------------------


def upsert_user(
    db: Session,
    settings: Settings,
    login: str,
    *,
    github_id: int | None = None,
    name: str | None = None,
    avatar_url: str | None = None,
    role: str | None = None,
) -> User:
    """Create or refresh a user. New users get `role` or `uploader`; ADMIN_LOGINS are promoted to admin.

    With `github_id` (a GitHub login) the account is matched by its numeric id, because logins can be
    renamed and re-registered: a row that holds this login for another GitHub account is renamed out
    of the way instead of being taken over, and a renamed account keeps its row under its new login.
    """
    user = db.scalar(select(User).where(User.github_id == github_id)) if github_id is not None else None
    holder = db.scalar(select(User).where(User.login == login))
    if holder is not None and holder is not user:
        if github_id is not None and holder.github_id is not None:
            _rename_stale(db, holder)  # the login now belongs to another GitHub account
        elif user is None:
            user = holder  # dev login, create-admin, or the first GitHub login of a pre-created row
        else:
            raise LoginConflict(f"login {login} is taken by another cosmos user; ask an admin to remove it")
    if user is None:
        user = User(login=login, role=role or "uploader", disabled=False)
        db.add(user)
    else:
        user.login = login
        if role is not None:
            user.role = role
    if github_id is not None:
        user.github_id = github_id
    if name is not None:
        user.name = name
    if avatar_url is not None:
        user.avatar_url = avatar_url
    if login.lower() in settings.admin_login_set:
        user.role = "admin"
    db.flush()
    return user


def _rename_stale(db: Session, user: User) -> None:
    """A GitHub login now owned by another account: park the old row under `<login>~<github id>`."""
    user.login = f"{user.login}~{user.github_id}"
    revoke_sessions(db, user.id)
    db.flush()


def create_session(db: Session, settings: Settings, user: User) -> str:
    """Create a web session and return the signed cookie value."""
    session_id = secrets.token_urlsafe(32)
    db.add(
        WebSession(
            id=session_id, user_id=user.id, expires_at=utcnow() + timedelta(days=settings.session_days)
        )
    )
    db.flush()
    return sign(settings, "session", session_id)


def set_session_cookie(response: Response, settings: Settings, cookie: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        cookie,
        max_age=settings.session_days * 86400,
        httponly=True,
        samesite="lax",
        secure=settings.is_https,
        path="/",
    )


def revoke_sessions(db: Session, user_id: int) -> None:
    db.execute(delete(WebSession).where(WebSession.user_id == user_id))


def revoke_access(db: Session, user: User) -> None:
    """End every web session and forget the stored GitHub token (it has `repo` scope)."""
    revoke_sessions(db, user.id)
    user.gh_token_enc = None
    user.access_checked_at = None


# --- API tokens -----------------------------------------------------------------------------


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _random(n: int) -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(n))


def create_api_token(db: Session, user: User, name: str, scope: str = "full") -> tuple[ApiToken, str]:
    """Create a token `cos_<prefix8>_<secret32>`; returns the row and the plaintext (shown once)."""
    while True:
        prefix = _random(8)
        if db.scalar(select(ApiToken.id).where(ApiToken.prefix == prefix)) is None:
            break
    plaintext = f"cos_{prefix}_{_random(32)}"
    row = ApiToken(user_id=user.id, name=name, prefix=prefix, token_hash=hash_token(plaintext), scope=scope)
    db.add(row)
    db.flush()
    return row, plaintext


def lookup_api_token(db: Session, token: str) -> ApiToken | None:
    parts = token.split("_")
    if len(parts) != 3 or parts[0] != "cos" or len(parts[1]) != 8:
        return None
    row = db.scalar(select(ApiToken).where(ApiToken.prefix == parts[1]))
    if row is None or row.revoked_at is not None:
        return None
    if not hmac.compare_digest(row.token_hash, hash_token(token)):
        return None
    return row


# --- request authentication -----------------------------------------------------------------


@dataclass
class AuthContext:
    """Who is calling and how: `via` is "session" or "token"; `scope` is the token scope or "full"."""

    user: User
    via: Literal["session", "token"]
    scope: str = "full"


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


SettingsDep = Annotated[Settings, Depends(get_settings)]


def _deny(db: Session, user: User, detail: str) -> NoReturn:
    revoke_access(db, user)
    db.commit()
    raise HTTPException(401, detail)


def _ensure_access(db: Session, settings: Settings, user: User) -> None:
    """Checked on every request, for sessions and API tokens alike.

    Listed logins always pass. Without ACCESS_REPO nobody else may use the instance (except on a dev
    login instance, where anyone can log in as anyone anyway). With ACCESS_REPO, repo access is
    re-checked hourly with the user's stored GitHub token; a missing or undecryptable token (e.g. after
    a SECRET_KEY rotation) means "log in with GitHub again" rather than a free pass.
    """
    if is_listed(settings, user.login):
        return
    if not settings.access_repo:
        if settings.dev_login_enabled:
            return
        _deny(db, user, f"{user.login} is not allowed on this cosmos instance")
    token = decrypt_token(settings, user.gh_token_enc)
    if token is None:
        if settings.dev_login_enabled:
            return
        revoke_sessions(db, user.id)
        db.commit()
        raise HTTPException(401, f"log in with GitHub again to confirm access to {settings.access_repo}")
    checked = user.access_checked_at
    if checked is not None and utcnow() - checked < ACCESS_RECHECK:
        return
    try:
        allowed = check_repo_access(settings, token)
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("access re-check for %s failed: %s", user.login, exc)
        return
    if allowed:
        user.access_checked_at = utcnow()
        db.commit()
        return
    _deny(db, user, f"{user.login} no longer has access to {settings.access_repo}")


UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def check_same_origin(request: Request, settings: Settings) -> None:
    """CSRF guard for cookie-authenticated writes: the browser must say the request is same-origin.

    SameSite=Lax still lets sibling subdomains post forms; browsers send `Origin` (and `Sec-Fetch-Site`)
    on every unsafe request, so anything that names another origin is refused. Clients that send
    neither header (the CLI uses bearer tokens; curl) are not browsers and are let through.
    """
    if request.method not in UNSAFE_METHODS:
        return
    origin = request.headers.get("origin")
    if origin is not None:
        netloc = urlsplit(origin).netloc.lower()
        if netloc not in {settings.public_host, request.headers.get("host", "").lower()}:
            raise HTTPException(403, "cross-origin request refused")
        return
    if request.headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none"):
        raise HTTPException(403, "cross-site request refused")


def _authenticate(request: Request, db: Session, settings: Settings) -> AuthContext | None:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        row = lookup_api_token(db, header[7:].strip())
        if row is None:
            raise HTTPException(401, "invalid or revoked API token")
        row.last_used_at = utcnow()
        db.commit()
        return AuthContext(user=row.user, via="token", scope=row.scope)

    session_id = unsign(settings, "session", request.cookies.get(SESSION_COOKIE))
    if session_id is None:
        return None
    web_session = db.get(WebSession, session_id)
    if web_session is None or web_session.expires_at <= utcnow():
        return None
    return AuthContext(user=web_session.user, via="session")


def optional_auth(request: Request, db: DbSession, settings: SettingsDep) -> AuthContext | None:
    ctx = _authenticate(request, db, settings)
    if ctx is None:
        return None
    if ctx.via == "session":
        check_same_origin(request, settings)
    if ctx.user.disabled:
        raise HTTPException(403, "account disabled")
    _ensure_access(db, settings, ctx.user)
    return ctx


def current_auth(ctx: Annotated[AuthContext | None, Depends(optional_auth)]) -> AuthContext:
    """Any authenticated caller, including upload-scope tokens."""
    if ctx is None:
        raise HTTPException(401, "not authenticated")
    return ctx


def current_user(ctx: Annotated[AuthContext, Depends(current_auth)]) -> User:
    """The calling user for normal (non-upload) endpoints: upload-scope tokens are refused."""
    if ctx.scope != "full":
        raise HTTPException(403, "this token may only be used for uploads")
    return ctx.user


def has_role(user: User, role: str) -> bool:
    return ROLE_RANK[user.role] >= ROLE_RANK[role]


def require_role(role: Role):
    """Dependency factory: `Depends(require_role("admin"))` returns the user if their role is high enough."""

    def dependency(user: Annotated[User, Depends(current_user)]) -> User:
        if not has_role(user, role):
            raise HTTPException(403, f"requires {role} role")
        return user

    return dependency


def require_upload(ctx: Annotated[AuthContext, Depends(current_auth)]) -> User:
    """Upload endpoints: a session or any token (full or upload scope) of a user with uploader role."""
    if not has_role(ctx.user, "uploader"):
        raise HTTPException(403, "requires uploader role")
    return ctx.user


CurrentUser = Annotated[User, Depends(current_user)]
"""Any logged-in user (session or full-scope token)."""
UploadUser = Annotated[User, Depends(require_upload)]
"""Uploader or admin, via session or a token of either scope."""
AdminUser = Annotated[User, Depends(require_role("admin"))]


# --- OAuth state ----------------------------------------------------------------------------


def safe_next(next_url: str | None) -> str:
    """Only same-site relative paths are allowed as post-login redirects."""
    if not next_url or not next_url.startswith("/") or next_url.startswith("//") or "\\" in next_url:
        return "/"
    return next_url


def encode_state(settings: Settings, state: str, next_url: str) -> str:
    payload = base64.urlsafe_b64encode(json.dumps({"s": state, "n": next_url}).encode()).decode()
    return sign(settings, "oauth-state", payload)


def decode_state(settings: Settings, cookie: str | None) -> tuple[str, str] | None:
    payload = unsign(settings, "oauth-state", cookie)
    if payload is None:
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(payload.encode()))
        return str(data["s"]), safe_next(data.get("n"))
    except (ValueError, KeyError, TypeError):
        return None
