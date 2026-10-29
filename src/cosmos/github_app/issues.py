"""Open an issue on a repository as the cosmos App (for feedback forwarding, docs/specs/07-feedback.md).

The App needs the Issues write permission and an installation on that repository; it need not be linked to
any project.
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
