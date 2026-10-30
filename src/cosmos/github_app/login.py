"""Signing in with GitHub: the authorization URL and the token endpoint, for the App and the OAuth app.

Both flows use the same endpoints. The App asks for no scope (its permissions are fixed when it is
registered) and, with "Expire user authorization tokens" on, returns an access token that lives eight hours
and a refresh token that lives six months; refreshing returns a new pair and retires the old refresh token.
Storing and refreshing a user's tokens is `cosmos.auth.user_token`'s job; this module only talks to GitHub.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import httpx
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.github import GitHubError, TokenRefused
from cosmos.github_app.credentials import auth_mode, github_credentials

TIMEOUT = 15


@dataclass(frozen=True)
class UserTokens:
    """What the token endpoint returned; the expiry times are None for tokens that do not expire."""

    access_token: str = field(repr=False)
    expires_at: datetime | None = None
    refresh_token: str | None = field(default=None, repr=False)
    refresh_expires_at: datetime | None = None


def authorize_url(settings: Settings, state: str, scope: str, db: Session | None = None) -> str:
    """Where `/auth/login` sends the browser: the App's user authorization (no scope: Apps ignore it), or the
    OAuth app's with `scope`."""
    query = {
        "client_id": github_credentials(settings, db).client_id,
        "redirect_uri": f"{settings.public_url}/auth/callback",
        "state": state,
        "allow_signup": "false",
    }
    if auth_mode(settings, db) == "oauth":
        query["scope"] = scope
    return f"{settings.github_url}/login/oauth/authorize?{urlencode(query)}"


def _expiry(data: dict[str, Any], key: str, now: datetime) -> datetime | None:
    seconds = data.get(key)
    if isinstance(seconds, int | float) and not isinstance(seconds, bool) and seconds > 0:
        return now + timedelta(seconds=int(seconds))
    return None


def _token_request(settings: Settings, fields: dict[str, str], db: Session | None) -> UserTokens:
    credentials = github_credentials(settings, db)
    response = httpx.post(
        f"{settings.github_url}/login/oauth/access_token",
        data={"client_id": credentials.client_id, "client_secret": credentials.client_secret, **fields},
        headers={"Accept": "application/json"},
        timeout=TIMEOUT,
    )
    if response.status_code >= 500:
        raise GitHubError(f"GitHub's token endpoint returned {response.status_code}")
    try:
        data = response.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        raise GitHubError(f"GitHub's token endpoint returned {response.status_code} without JSON")
    token = data.get("access_token")
    if response.status_code != 200 or not isinstance(token, str) or not token:
        error = data.get("error")
        raise TokenRefused(f"GitHub refused: {error if isinstance(error, str) else response.status_code}")
    now = datetime.now(UTC)
    refresh = data.get("refresh_token")
    return UserTokens(
        access_token=token,
        expires_at=_expiry(data, "expires_in", now),
        refresh_token=refresh if isinstance(refresh, str) and refresh else None,
        refresh_expires_at=_expiry(data, "refresh_token_expires_in", now),
    )


def exchange_code(settings: Settings, code: str, db: Session | None = None) -> UserTokens:
    """Trade the callback's `code` for the user's tokens. A refused code raises TokenRefused (a GitHubError)."""
    return _token_request(
        settings, {"code": code, "redirect_uri": f"{settings.public_url}/auth/callback"}, db
    )


def refresh_tokens(settings: Settings, refresh_token: str, db: Session | None = None) -> UserTokens:
    """A new access and refresh token for a refresh token. Raises TokenRefused when GitHub refuses it (expired,
    revoked or already used: the user signs in again), GitHubError or httpx.HTTPError when it cannot answer."""
    return _token_request(settings, {"grant_type": "refresh_token", "refresh_token": refresh_token}, db)
