"""Authentication: signing in with GitHub (the GitHub App or the OAuth app), the user's GitHub tokens, the
per-request access check, web sessions, API tokens and the dependencies that say who is calling (`Caller`:
which projects they can open, with which role)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import string
from collections.abc import Hashable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal, NoReturn
from urllib.parse import urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from cosmos import projects, site_secrets
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github import GitHubError, TokenRefused
from cosmos.github_app import login as github_login
from cosmos.github_app.credentials import auth_mode
from cosmos.models import ApiToken, ProjectRepo, User, WebSession
from cosmos.projects import Caller, is_site_admin, load_caller
from cosmos.ratelimit import RateLimited

log = logging.getLogger(__name__)

SESSION_COOKIE = "cosmos_session"
STATE_COOKIE = "cosmos_oauth_state"
STATE_MAX_AGE = 600
TOKEN_ALPHABET = string.ascii_lowercase + string.digits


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
    # Bytes, not str: compare_digest refuses non-ASCII text, and headers and cookies may hold any.
    expected = _hmac(settings, purpose, value).encode()
    return value if hmac.compare_digest(mac.encode("utf-8", "surrogatepass"), expected) else None


def _fernet(settings: Settings) -> Fernet:
    """The key GitHub tokens are stored with. It depends on the login flow: a token the OAuth app issued
    does not decrypt once the GitHub App signs people in (nor the other way), so switching
    COSMOS_GITHUB_AUTH has everyone who needs a token sign in again instead of keeping a `repo`-scope one."""
    purpose = "gh-app-token" if auth_mode(settings) == "app" else "gh-token"
    key = hashlib.sha256(f"cosmos:{purpose}:{settings.secret_key}".encode()).digest()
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


class LoginConflict(Exception):
    """A renamed GitHub account's new login is held by a cosmos user not linked to any GitHub account."""


def oauth_scope(db: Session, settings: Settings) -> str:
    """The OAuth app's scope: `repo` (needed to see private repos) when a repo link or a project request may
    need it. The GitHub App asks for none: its permissions are set when it is registered."""
    linked = db.scalar(select(ProjectRepo.id).where(ProjectRepo.active.is_(True)).limit(1)) is not None
    if linked or settings.access_repo or settings.project_creation != "admin":
        return "repo"
    return "read:user"


def authorize_url(settings: Settings, state: str, scope: str) -> str:
    return github_login.authorize_url(settings, state, scope)


# --- the user's GitHub tokens ---------------------------------------------------------------

REFRESH_BEFORE = timedelta(minutes=5)
"""A GitHub App user token is refreshed when it expires within this."""


def _due(expires_at: datetime | None, margin: timedelta = timedelta(0)) -> bool:
    return expires_at is not None and expires_at - margin <= utcnow()


def store_user_tokens(settings: Settings, user: User, tokens: github_login.UserTokens) -> None:
    """Keep the user's GitHub tokens, encrypted (not committed)."""
    user.gh_token_enc = encrypt_token(settings, tokens.access_token)
    user.gh_token_expires_at = tokens.expires_at
    user.gh_refresh_enc = encrypt_token(settings, tokens.refresh_token) if tokens.refresh_token else None
    user.gh_refresh_expires_at = tokens.refresh_expires_at


def forget_user_tokens(user: User) -> None:
    user.gh_token_enc = user.gh_refresh_enc = None
    user.gh_token_expires_at = user.gh_refresh_expires_at = None


def has_user_token(settings: Settings, user: User) -> bool:
    """Whether the user has a GitHub token cosmos can use, now or after a refresh."""
    if decrypt_token(settings, user.gh_token_enc) is not None and not _due(user.gh_token_expires_at):
        return True
    return decrypt_token(settings, user.gh_refresh_enc) is not None and not _due(user.gh_refresh_expires_at)


def user_token(db: Session, settings: Settings, user: User) -> str | None:
    """The user's GitHub access token, refreshed first when it expires within five minutes; None when there
    is none to use.

    One request refreshes: the user's row is locked, and a request that waited for it uses the new token.
    The new pair is committed at once, because GitHub retires the old refresh token. Raises TokenRefused
    when GitHub refuses the refresh (the tokens are forgotten and that is committed: the user signs in
    again), GitHubError or httpx.HTTPError when it cannot answer (nothing changes; a later request tries).
    """
    token = decrypt_token(settings, user.gh_token_enc)
    if token is not None and not _due(user.gh_token_expires_at, REFRESH_BEFORE):
        return token
    if decrypt_token(settings, user.gh_refresh_enc) is None:
        return token if token is not None and not _due(user.gh_token_expires_at) else None
    db.refresh(user, with_for_update=True)
    token = decrypt_token(settings, user.gh_token_enc)
    if token is not None and not _due(user.gh_token_expires_at, REFRESH_BEFORE):
        return token  # refreshed by the request we waited for
    refresh = decrypt_token(settings, user.gh_refresh_enc)
    try:
        if refresh is None or _due(user.gh_refresh_expires_at):
            raise TokenRefused("the GitHub refresh token expired")
        tokens = github_login.refresh_tokens(settings, refresh)
    except TokenRefused:
        log.info("GitHub refused to refresh the token of %s", user.login)
        forget_user_tokens(user)
        db.commit()
        raise
    except (GitHubError, httpx.HTTPError):
        db.rollback()
        raise
    store_user_tokens(settings, user, tokens)
    db.commit()
    return tokens.access_token


def is_listed(settings: Settings, login: str) -> bool:
    """Logins in ALLOWED_LOGINS (the first project) or ADMIN_LOGINS (site admins) need no repo check."""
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
    """Create or refresh a user. `role` is the site role (`user`, the default, or `site_admin`);
    ADMIN_LOGINS are promoted to site admin.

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
        user = User(login=login, role=role or "user", disabled=False)
        db.add(user)
    else:
        user.login = login
        if role is not None:
            user.role = role
    if github_id is not None:
        user.github_id = github_id
        projects.pin_login(db, login, github_id)
    if name is not None:
        user.name = name
    if avatar_url is not None:
        user.avatar_url = avatar_url
    db.flush()
    if projects.holds_listed_login(db, user, settings.admin_login_entries):
        user.role = "site_admin"
        db.flush()
    elif login.lower() in settings.admin_login_set:
        log.warning(
            "COSMOS_ADMIN_LOGINS lists %s, but GitHub account %s is not the one that first signed in with "
            "that login (or the one the entry names); not making it a site admin. If the account changed on "
            "purpose, list it as %s:%s",
            login,
            github_id,
            login,
            github_id,
        )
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


def purge_expired_sessions(db: Session, now: datetime) -> int:
    """Delete web sessions past their expiry (a session is refused then anyway); returns how many."""
    result = db.execute(delete(WebSession).where(WebSession.expires_at < now))
    return result.rowcount or 0


def revoke_access(db: Session, user: User) -> None:
    """End every web session and forget the stored GitHub tokens."""
    revoke_sessions(db, user.id)
    forget_user_tokens(user)
    user.access_checked_at = None


# --- API tokens -----------------------------------------------------------------------------


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _random(n: int) -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(n))


def create_api_token(
    db: Session, user: User, name: str, scope: str = "full", project_id: int | None = None
) -> tuple[ApiToken, str]:
    """Create a token `cos_<prefix8>_<secret32>`, bound to `project_id` when given; returns the row and
    the plaintext (shown once)."""
    while True:
        prefix = _random(8)
        if db.scalar(select(ApiToken.id).where(ApiToken.prefix == prefix)) is None:
            break
    plaintext = f"cos_{prefix}_{_random(32)}"
    row = ApiToken(
        user_id=user.id,
        name=name,
        prefix=prefix,
        token_hash=hash_token(plaintext),
        scope=scope,
        project_id=project_id,
    )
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
    """Who is calling and how: `via` is "session" or "token"; `scope` is the token scope or "full";
    `project_id` is the project a token is bound to."""

    user: User
    via: Literal["session", "token"]
    scope: str = "full"
    project_id: int | None = None


def get_settings(request: Request) -> Settings:
    """The app's settings, with the GitHub App the first-run setup stored filled in where the environment
    leaves it empty (`cosmos.site_secrets`)."""
    return site_secrets.current(request.app.state)


SettingsDep = Annotated[Settings, Depends(get_settings)]


def _deny(db: Session, user: User, detail: str) -> NoReturn:
    revoke_access(db, user)
    db.commit()
    raise HTTPException(401, detail)


def access_is_stale(settings: Settings, checked: datetime | None) -> bool:
    return checked is None or utcnow() - checked >= timedelta(minutes=settings.access_check_minutes)


def ensure_access(db: Session, settings: Settings, user: User) -> None:
    """Checked on every request, for sessions and API tokens alike.

    Site admins always pass. Invites waiting for the user's login are accepted. Repo-based memberships
    are re-checked every ACCESS_CHECK_MINUTES with the user's stored GitHub token (which also finds
    projects whose repos they can read now); a missing, undecryptable (e.g. after a SECRET_KEY rotation or
    a switch of COSMOS_GITHUB_AUTH), refused or unrefreshable token while they hold repo-based memberships
    means "log in with GitHub again" rather than a free pass. When only site admins create projects
    (PROJECT_CREATION=admin), someone left without any project is signed out; otherwise they stay signed
    in to request one.
    """
    if is_site_admin(settings, user):
        return
    if projects.accept_invites(db, user):
        db.commit()
    usable = has_user_token(settings, user)
    if usable and access_is_stale(settings, user.access_checked_at):
        usable = _recheck_repos(db, settings, user)
    if not usable and projects.has_repo_membership(db, user) and not settings.dev_login_enabled:
        revoke_sessions(db, user.id)
        db.commit()
        raise HTTPException(401, "log in with GitHub again to confirm your access to its repositories")
    if settings.project_creation == "admin" and not projects.project_roles(db, settings, user):
        _deny(db, user, f"{user.login} no longer has access to any cosmos project")


def recheck_access(db: Session, settings: Settings, user: User) -> bool:
    """For work done for a user who is away (notification emails): re-check their repo memberships with the
    stored GitHub token when the last check is older than ACCESS_CHECK_MINUTES, as their next request would
    (commits). Returns whether the check is fresh afterwards: False without a usable token, or when GitHub
    refused it or did not answer."""
    if access_is_stale(settings, user.access_checked_at):
        if not has_user_token(settings, user):
            return False
        _recheck_repos(db, settings, user)
        db.refresh(user)
    return not access_is_stale(settings, user.access_checked_at)


def _recheck_repos(db: Session, settings: Settings, user: User) -> bool:
    """Re-check the user's repo access and update their `repo` member rows. One request per user does it:
    the user's row is locked, and requests that waited for it skip the check once it is fresh. The token
    is refreshed first when it is about to expire. Returns False when GitHub refused the token or its
    refresh (then it is forgotten, and the member rows are kept for the check after the next login). When
    GitHub cannot answer, the rows stay as they were."""
    checked = db.scalar(select(User.access_checked_at).where(User.id == user.id).with_for_update())
    if not access_is_stale(settings, checked):
        db.commit()
        return True
    try:
        token = user_token(db, settings, user)
        if token is None:
            raise TokenRefused("no usable GitHub token")
        found = projects.check_repos(settings, token, projects.linked_repos(db))
    except TokenRefused:
        log.info("GitHub refused the stored token of %s", user.login)
        forget_user_tokens(user)
        db.commit()
        return False
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("access re-check for %s failed: %s", user.login, exc)
        db.rollback()
        return True
    projects.apply_repo_access(db, user, found)
    db.commit()
    return True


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
        return AuthContext(user=row.user, via="token", scope=row.scope, project_id=row.project_id)

    session_id = unsign(settings, "session", request.cookies.get(SESSION_COOKIE))
    if session_id is None:
        return None
    web_session = db.get(WebSession, session_id)
    if web_session is None or web_session.expires_at <= utcnow():
        return None
    return AuthContext(user=web_session.user, via="session")


UNCOUNTED_PATHS = ("/api/uploads",)
"""Not counted toward the per-user rate limit: an upload sends one request per file, and its size is bounded
by the project's quota."""


def count_request(request: Request, user: User, key: Hashable | None = None) -> None:
    """Count the request toward its user's rate limit (`RATE_LIMIT_PER_MINUTE`, shared by the API and MCP),
    or toward `key`'s (an agent has its own); 429 with `Retry-After` when it is used up."""
    limiter = getattr(request.app.state, "rate_limiter", None)
    if limiter is None or request.url.path.startswith(UNCOUNTED_PATHS):
        return
    try:
        limiter.hit(user.id if key is None else key)
    except RateLimited as exc:
        raise HTTPException(
            429,
            f"too many requests: at most {limiter.limit} a minute; try again in {exc.retry_after} s",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc


def optional_auth(request: Request, db: DbSession, settings: SettingsDep) -> AuthContext | None:
    ctx = _authenticate(request, db, settings)
    if ctx is None:
        return None
    if ctx.via == "session":
        check_same_origin(request, settings)
    if ctx.user.disabled:
        raise HTTPException(403, "account disabled")
    count_request(request, ctx.user)
    ensure_access(db, settings, ctx.user)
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


def current_caller(
    ctx: Annotated[AuthContext, Depends(current_auth)], db: DbSession, settings: SettingsDep
) -> Caller:
    """The caller of a normal (non-upload) endpoint and the projects they can open."""
    if ctx.scope != "full":
        raise HTTPException(403, "this token may only be used for uploads")
    return load_caller(db, settings, ctx.user, ctx.project_id)


def upload_caller(
    ctx: Annotated[AuthContext, Depends(current_auth)], db: DbSession, settings: SettingsDep
) -> Caller:
    """The caller of an upload endpoint: a session or a token of either scope."""
    return load_caller(db, settings, ctx.user, ctx.project_id)


def require_site_admin(caller: Annotated[Caller, Depends(current_caller)]) -> Caller:
    if not caller.site_admin:
        raise HTTPException(403, "requires the site admin role")
    return caller


CurrentUser = Annotated[User, Depends(current_user)]
"""Any logged-in user (session or full-scope token)."""
CallerDep = Annotated[Caller, Depends(current_caller)]
"""Any logged-in user (session or full-scope token), with the projects they can open."""
UploadCaller = Annotated[Caller, Depends(upload_caller)]
"""Any logged-in user, via session or a token of either scope; upload endpoints check the project role."""
SiteAdmin = Annotated[Caller, Depends(require_site_admin)]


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
