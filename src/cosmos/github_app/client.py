"""GitHub's REST API as the cosmos App: its own JWT, installation tokens, and the calls the App makes.

Installation tokens live for an hour; they are cached in the process and renewed five minutes before they
expire, or at once when GitHub refuses one. Errors name the call and GitHub's status, never a token.
"""

from __future__ import annotations

import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.github import GitHubError, github_headers
from cosmos.github_app.credentials import CredentialsError, GitHubCredentials, github_credentials
from cosmos.github_app.jwt import JwtError, encode_rs256

TIMEOUT = 15
RENEW_BEFORE = timedelta(minutes=5)
INSTALLED_TTL = timedelta(minutes=10)
"""How long the answer of `app_installed` is reused."""
PAGE_SIZE = 100
MAX_PAGES = 10

_tokens: dict[tuple[str, str, int], tuple[str, datetime]] = {}
_installed: dict[tuple[str, str, str], tuple[bool, datetime]] = {}
_tokens_lock = threading.Lock()


class AppNotConfigured(GitHubError):
    """No GitHub App id and private key on this server."""


class NotInstalled(GitHubError):
    """The App is not installed where it was asked to act (or the installation is gone)."""


def utcnow() -> datetime:
    return datetime.now(UTC)


def clear_caches() -> None:
    """Forget cached installation tokens (tests; a rotated private key)."""
    with _tokens_lock:
        _tokens.clear()
        _installed.clear()


def app_credentials(settings: Settings, db: Session | None = None) -> GitHubCredentials:
    """The credentials, when the App can act as itself; raises AppNotConfigured otherwise."""
    credentials = github_credentials(settings, db)
    if not credentials.app:
        raise AppNotConfigured("the GitHub App is not configured (COSMOS_GITHUB_APP_ID and its private key)")
    return credentials


def app_jwt(credentials: GitHubCredentials) -> str:
    """The App's JWT: valid for nine minutes (GitHub allows ten), backdated a minute for clock drift."""
    now = int(time.time())
    try:
        private_key = credentials.private_key()
    except CredentialsError as exc:
        raise AppNotConfigured(str(exc)) from None
    try:
        return encode_rs256({"iat": now - 60, "exp": now + 540, "iss": credentials.app_id}, private_key)
    except JwtError as exc:
        raise AppNotConfigured(f"the GitHub App's private key cannot sign: {exc}") from None


def expect(response: httpx.Response, what: str, ok: tuple[int, ...] = (200,)) -> httpx.Response:
    """The response when its status is in `ok`; GitHubError naming the call and the status otherwise."""
    if response.status_code not in ok:
        raise GitHubError(f"{what}: GitHub returned {response.status_code}")
    return response


def json_of(response: httpx.Response, what: str) -> Any:
    try:
        return response.json()
    except ValueError:
        raise GitHubError(f"{what}: GitHub returned something other than JSON") from None


def app_call(
    settings: Settings, method: str, path: str, *, db: Session | None = None, **kwargs: Any
) -> httpx.Response:
    """A call authenticated as the App itself (its JWT): installations, their tokens."""
    token = app_jwt(app_credentials(settings, db))
    return httpx.request(
        method, f"{settings.github_api_url}{path}", headers=github_headers(token), timeout=TIMEOUT, **kwargs
    )


def installation_token(
    settings: Settings, installation_id: int, *, db: Session | None = None, fresh: bool = False
) -> str:
    """A token to act on the installation's repositories (cached until five minutes before it expires)."""
    credentials = app_credentials(settings, db)
    key = (settings.github_api_url, credentials.app_id, int(installation_id))
    with _tokens_lock:
        cached = _tokens.get(key)
        if cached is not None and not fresh and cached[1] - RENEW_BEFORE > utcnow():
            return cached[0]
    what = f"installation token for {installation_id}"
    response = app_call(settings, "POST", f"/app/installations/{int(installation_id)}/access_tokens", db=db)
    if response.status_code == 404:
        raise NotInstalled(f"the GitHub App installation {installation_id} does not exist")
    data = json_of(expect(response, what, (201, 200)), what)
    token = data.get("token") if isinstance(data, dict) else None
    if not isinstance(token, str) or not token:
        raise GitHubError(f"{what}: GitHub returned no token")
    try:
        expires = datetime.fromisoformat(str(data.get("expires_at")))
    except ValueError:
        expires = utcnow() + timedelta(minutes=30)
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    with _tokens_lock:
        _tokens[key] = (token, expires)
    return token


def installation_call(
    settings: Settings,
    installation_id: int,
    method: str,
    path: str,
    *,
    db: Session | None = None,
    **kwargs: Any,
) -> httpx.Response:
    """A call on the installation's repositories; one retry with a new token when GitHub refuses the cached
    one (revoked, or the App's permissions changed)."""
    for fresh in (False, True):
        token = installation_token(settings, installation_id, db=db, fresh=fresh)
        response = httpx.request(
            method,
            f"{settings.github_api_url}{path}",
            headers=github_headers(token),
            timeout=TIMEOUT,
            **kwargs,
        )
        if response.status_code != 401:
            break
    return response


def get_installation(settings: Settings, installation_id: int, *, db: Session | None = None) -> dict | None:
    """The installation (`GET /app/installations/{id}`), or None when it does not exist."""
    response = app_call(settings, "GET", f"/app/installations/{int(installation_id)}", db=db)
    if response.status_code == 404:
        return None
    data = json_of(expect(response, f"installation {installation_id}"), "installation")
    return data if isinstance(data, dict) else None


def repo_installation(settings: Settings, full_name: str, *, db: Session | None = None) -> dict | None:
    """The App's installation that covers the repo (`GET /repos/{owner}/{repo}/installation`), or None."""
    response = app_call(settings, "GET", f"/repos/{full_name}/installation", db=db)
    if response.status_code == 404:
        return None
    data = json_of(expect(response, f"installation of {full_name}"), "installation")
    return data if isinstance(data, dict) else None


def installation_repo(
    settings: Settings, installation_id: int, full_name: str, *, db: Session | None = None
) -> dict | None:
    """The repository as the installation sees it (`GET /repos/{owner}/{repo}`: its id, default branch), or
    None when the installation does not cover it."""
    response = installation_call(settings, installation_id, "GET", f"/repos/{full_name}", db=db)
    if response.status_code in (403, 404):
        return None
    data = json_of(expect(response, f"repository {full_name}"), "repository")
    return data if isinstance(data, dict) and isinstance(data.get("id"), int) else None


def app_installed(settings: Settings, full_name: str, *, db: Session | None = None) -> bool:
    """Whether the App is installed on the repo (and not suspended there); answers are reused for ten
    minutes. Raises GitHubError when GitHub cannot answer."""
    credentials = app_credentials(settings, db)
    key = (settings.github_api_url, credentials.app_id, full_name.lower())
    with _tokens_lock:
        cached = _installed.get(key)
        if cached is not None and cached[1] > utcnow():
            return cached[0]
    installation = repo_installation(settings, full_name, db=db)
    installed = installation is not None and not installation.get("suspended_at")
    with _tokens_lock:
        _installed[key] = (installed, utcnow() + INSTALLED_TTL)
    return installed


def installation_repos(settings: Settings, installation_id: int, *, db: Session | None = None) -> list[dict]:
    """The repositories the installation covers (`GET /installation/repositories`), up to 1,000."""
    repos: list[dict] = []
    for page in range(1, MAX_PAGES + 1):
        response = installation_call(
            settings,
            installation_id,
            "GET",
            "/installation/repositories",
            db=db,
            params={"per_page": PAGE_SIZE, "page": page},
        )
        data = json_of(expect(response, f"repositories of installation {installation_id}"), "repositories")
        found = data.get("repositories") if isinstance(data, dict) else None
        if not isinstance(found, list):
            break
        repos += [repo for repo in found if isinstance(repo, dict) and isinstance(repo.get("full_name"), str)]
        if len(found) < PAGE_SIZE:
            break
    return repos
