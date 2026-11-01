"""Open an issue on a repository as the cosmos App (for feedback forwarding, docs/specs/07-feedback.md).

The App needs the Issues write permission and an installation on that repository; it need not be linked to
any project. `create_app` installs `create_issue` and `can_open_issues` as the feedback module's issue creator
and its check (`cosmos.feedback.set_issue_creator`).
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

import httpx
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.github import GitHubError
from cosmos.github_app import client
from cosmos.github_app.credentials import CredentialsError, github_credentials

log = logging.getLogger(__name__)

MAX_TITLE = 256
MAX_BODY = 65_000
"""GitHub caps an issue body at 65,536 characters."""


def create_issue(
    db: Session,
    settings: Settings,
    repo_full_name: str,
    title: str,
    body: str,
    labels: Sequence[str] = (),
) -> str | None:
    """Open an issue on `repo_full_name` (owner/name) with the App's installation token; returns its URL.

    None when the App is not configured, not installed on the repository, or GitHub refuses or does not
    answer (logged without the token), so callers can fall back to keeping the report in cosmos only.
    """
    try:
        if not github_credentials(settings, db).app:
            return None
        installation = client.repo_installation(settings, repo_full_name, db=db)
        if installation is None or not isinstance(installation.get("id"), int):
            log.info("the GitHub App is not installed on %s; no issue opened", repo_full_name)
            return None
        payload: dict[str, object] = {
            "title": title.strip()[:MAX_TITLE] or "cosmos feedback",
            "body": body[:MAX_BODY],
        }
        if labels:
            payload["labels"] = list(labels)
        response = client.installation_call(
            settings, installation["id"], "POST", f"/repos/{repo_full_name}/issues", db=db, json=payload
        )
        data = client.json_of(
            client.expect(response, f"opening an issue on {repo_full_name}", (201,)), "issue"
        )
    except (CredentialsError, GitHubError, httpx.HTTPError) as exc:
        log.warning("opening an issue on %s failed: %s", repo_full_name, exc)
        return None
    url = data.get("html_url") if isinstance(data, dict) else None
    return url if isinstance(url, str) else None


def can_open_issues(db: Session, settings: Settings, repo_full_name: str) -> bool:
    """Whether `create_issue` can work on the repository now: the App is configured and installed there (not
    suspended). The answer is reused for ten minutes (`client.app_installed`). Raises GitHubError or
    httpx.HTTPError when GitHub does not answer, which feedback forwarding counts as "try"."""
    if not github_credentials(settings, db).app:
        return False
    try:
        return client.app_installed(settings, repo_full_name, db=db)
    except client.AppNotConfigured:  # the key cannot be read or cannot sign: no issue could be opened
        return False
