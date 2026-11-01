"""GitHub API calls: the OAuth code exchange, the signed-in user and repository access."""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from cosmos.config import Settings


class GitHubError(Exception):
    pass


class TokenRefused(GitHubError):
    """GitHub refused the token itself (401: revoked or expired): its user has to sign in again. This says
    nothing about their access to a repository."""


@dataclass(frozen=True)
class RepoAccess:
    """What a user may do in a repository they can read."""

    full_name: str
    """As GitHub spells it (owner/name)."""
    github_repo_id: int | None = None
    default_branch: str | None = None
    admin: bool = False


def github_headers(token: str) -> dict[str, str]:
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
    response = httpx.get(f"{settings.github_api_url}/user", headers=github_headers(token), timeout=15)
    if response.status_code != 200:
        raise GitHubError(f"GitHub /user returned {response.status_code}")
    return response.json()


def rate_limited(response: httpx.Response) -> bool:
    """A 403 or 429 that is GitHub's primary or secondary rate limit, not a refusal."""
    return response.status_code == 429 or (
        response.status_code == 403
        and (response.headers.get("x-ratelimit-remaining") == "0" or "retry-after" in response.headers)
    )


def repo_access(settings: Settings, token: str, full_name: str) -> RepoAccess | None:
    """How the token's user can use the repo `full_name`: None when they cannot read it (403/404).

    This is the one place cosmos asks GitHub about repository access: project membership through repo
    links, adding a repo link and project requests all go through it, so the GitHub App
    (docs/specs/02-github-app.md) replaces only this function. Raises TokenRefused on a 401 and
    GitHubError on other failures, a rate limit included, so a failed check never reads as lost access.
    """
    response = httpx.get(
        f"{settings.github_api_url}/repos/{full_name}", headers=github_headers(token), timeout=15
    )
    if response.status_code == 401:
        raise TokenRefused("GitHub refused the token (401)")
    if rate_limited(response):
        raise GitHubError(f"GitHub rate limit ({response.status_code})")
    if response.status_code in (403, 404):
        return None
    if response.status_code != 200:
        raise GitHubError(f"GitHub /repos returned {response.status_code}")
    try:
        data = response.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        return RepoAccess(full_name)
    permissions = data.get("permissions") if isinstance(data.get("permissions"), dict) else {}
    repo_id = data.get("id")
    branch = data.get("default_branch")
    return RepoAccess(
        full_name=str(data.get("full_name") or full_name),
        github_repo_id=repo_id if isinstance(repo_id, int) else None,
        default_branch=branch if isinstance(branch, str) else None,
        admin=bool(permissions.get("admin")),
    )
