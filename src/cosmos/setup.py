"""First-run setup (docs/specs/10-distribution.md "First-run setup").

A server is *open* while it has no site admin and `COSMOS_ADMIN_LOGINS` is empty. Then `cosmos serve` prints a
setup code to its log at every start (`new_code`; the previous code stops working). Whoever can read the log
enters it on `/setup`:

- signed in already: they become the site admin at once (`claim`, then `promote`);
- not signed in (a fresh server usually has no way to sign in yet): the code is exchanged for a *grant*, a
  random value kept in an HttpOnly cookie, that lets this browser run the setup steps (register the GitHub
  App, check storage) and makes whoever signs in with it the site admin (`redeem`, from the login callback
  and dev login).

The code works once, and the code and the grant each expire after `TTL`. Both are stored as hashes in
`site_secrets` (`setup_code`, `setup_grant`); once a site admin exists the server is no longer open and they
are removed.

The GitHub App is registered with GitHub's App manifest flow (`github_app_manifest`, `convert_manifest`); the
manifest's permissions and events are those of docs/specs/02-github-app.md, and
deploy/github-app-manifest.json is the same manifest for `https://cosmos.example.org`.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos import site_secrets
from cosmos.config import Settings
from cosmos.github import GitHubError
from cosmos.models import ProjectInvite, ProjectRepo, Run, User
from cosmos.projects import first_project

TTL = timedelta(hours=24)
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
"""Upper-case letters and digits without the look-alikes 0/O and 1/I: 32 symbols, 5 bits each."""
CODE_LENGTH = 16
"""80 bits: guessing it within its 24 hours is out of reach, so failed attempts need no lockout."""
CODE_KEY = "setup_code"
GRANT_KEY = "setup_grant"
GRANT_COOKIE = "cosmos_setup"
CONTACT_KEY = "contact_email"
APP_NAME_MAX = 34
"""GitHub's limit on an App's name."""

APP_PERMISSIONS = {
    "metadata": "read",
    "contents": "read",
    "checks": "write",
    "issues": "write",
    "pull_requests": "write",
}
"""docs/specs/02-github-app.md "The App": repository permissions, no account permissions. Checks write for
the check run, pull requests write for spec 02's optional PR comment, and issues write for spec 07's feedback
forwarding to COSMOS_FEEDBACK_REPO."""
APP_EVENTS = ("check_run", "pull_request", "repository")
"""docs/specs/02-github-app.md events. `installation` and `installation_repositories` are not listed: GitHub
delivers them to every App without a subscription (and refuses them in `default_events`)."""


def utcnow() -> datetime:
    return datetime.now(UTC)


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def normalise_code(code: str) -> str:
    """The code as typed, without spaces and dashes, upper-cased."""
    return "".join(ch for ch in code.upper() if ch not in " -\t\n")


def format_code(code: str) -> str:
    """`ABCDEFGHJKLMNPQR` -> `ABCD-EFGH-JKLM-NPQR`."""
    return "-".join(code[i : i + 4] for i in range(0, len(code), 4))


# --- the server's state ---------------------------------------------------------------------


def is_open(db: Session, settings: Settings) -> bool:
    """No site admin yet (an enabled `site_admin` user) and no COSMOS_ADMIN_LOGINS."""
    if settings.admin_login_set:
        return False
    admin = select(User.id).where(User.role == "site_admin", User.disabled.is_(False)).limit(1)
    return db.scalar(admin) is None


@dataclass(frozen=True)
class Secret:
    """A setup code or grant as stored: the hash of the value and when it stops working."""

    digest: str
    expires_at: datetime

    def matches(self, value: str) -> bool:
        return utcnow() < self.expires_at and hmac.compare_digest(self.digest, _digest(value))


def _load(db: Session, settings: Settings, key: str, lock: bool = False) -> Secret | None:
    """The stored code or grant; `lock`: hold its row until the transaction ends (a second claim of the
    same code waits, then finds it gone)."""
    raw = site_secrets.get(db, key, settings, lock=lock)
    try:
        data = json.loads(raw) if raw else None
        return Secret(str(data["sha256"]), datetime.fromisoformat(data["expires_at"])) if data else None
    except (ValueError, KeyError, TypeError):
        return None


def _store(db: Session, settings: Settings, key: str, value: str) -> datetime:
    expires_at = utcnow() + TTL
    payload = json.dumps({"sha256": _digest(value), "expires_at": expires_at.isoformat()})
    site_secrets.put(db, settings, {key: payload})
    return expires_at


def clear(db: Session) -> None:
    """Forget the setup code and grant (a site admin exists now). The caller commits."""
    site_secrets.remove(db, CODE_KEY, GRANT_KEY)


def new_code(db: Session, settings: Settings) -> str | None:
    """A new setup code when the server is open (the previous one stops working); None, and no setup state
    left behind, when it has a site admin. Commits."""
    if not is_open(db, settings):
        clear(db)
        db.commit()
        return None
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    _store(db, settings, CODE_KEY, code)
    db.commit()
    return format_code(code)


def claim(db: Session, settings: Settings, code: str) -> bool:
    """Use the setup code: True (and the code is gone) when it is the current one and has not expired.
    The caller then promotes the signed-in user or issues a grant, and commits. The code's row stays locked
    until then, so of two claims at once the second waits and finds no code."""
    stored = _load(db, settings, CODE_KEY, lock=True)
    if stored is None or not stored.matches(normalise_code(code)):
        return False
    site_secrets.remove(db, CODE_KEY)
    return True


def issue_grant(db: Session, settings: Settings) -> tuple[str, datetime]:
    """A new grant for the browser that entered the code: (cookie value, expiry). The caller commits."""
    grant = secrets.token_urlsafe(32)
    return grant, _store(db, settings, GRANT_KEY, grant)


def has_grant(db: Session, settings: Settings, cookie: str | None) -> bool:
    """Whether `cookie` holds the current grant while the server is still open."""
    if not cookie or not is_open(db, settings):
        return False
    stored = _load(db, settings, GRANT_KEY)
    return stored is not None and stored.matches(cookie)


def promote(db: Session, user: User) -> None:
    """Make `user` the site admin and end the setup. The caller commits."""
    user.role = "site_admin"
    user.disabled = False
    clear(db)
    db.flush()


def redeem(db: Session, settings: Settings, cookie: str | None, user: User) -> bool:
    """At sign-in: when this browser holds the grant, `user` becomes the site admin (flushed, not
    committed). Returns whether they did."""
    if not has_grant(db, settings, cookie):
        return False
    promote(db, user)
    return True


def placeholder_project(db: Session) -> int | None:
    """The id of the first project while it is still the empty one the database migration made (named
    after its slug, no description, settings, creator, runs, repo links or invites), else None. The setup's
    "first project" step offers to replace it. Members do not count: signing in adds them."""
    project = first_project(db)
    if (
        project is None
        or project.created_by is not None
        or project.name != project.slug
        or project.description
        or project.settings
    ):
        return None
    for table in (Run, ProjectRepo, ProjectInvite):
        if db.scalar(select(table.id).where(table.project_id == project.id).limit(1)) is not None:
            return None
    return project.id


# --- the GitHub App -------------------------------------------------------------------------


def github_app_manifest(public_url: str, public: bool = True) -> dict[str, Any]:
    """The App manifest for a server at `public_url` (docs/specs/02-github-app.md "The App"). `public`: any
    GitHub account may install the App (GitHub's "Any account"); a private App installs only on the account
    that owns it. Installing it grants nobody a project: sign-in still needs a project's repository or invite."""
    host = urlsplit(public_url).netloc or public_url
    return {
        "name": f"cosmos ({host})"[:APP_NAME_MAX],
        "url": public_url,
        "description": "Sign-in, CI uploads and check runs for the cosmos server at " + public_url,
        "public": public,
        "redirect_url": f"{public_url}/api/setup/github-app/callback",
        "callback_urls": [f"{public_url}/auth/callback"],
        "setup_url": f"{public_url}/github/setup",
        "setup_on_update": True,
        "request_oauth_on_install": True,
        "hook_attributes": {"url": f"{public_url}/api/github/webhook", "active": True},
        "default_permissions": dict(APP_PERMISSIONS),
        "default_events": list(APP_EVENTS),
    }


def manifest_form_url(settings: Settings, owner: str | None, state: str) -> str:
    """Where the browser posts the manifest: the new-App page of the signed-in GitHub user, or of the
    organisation `owner`."""
    base = settings.github_url.rstrip("/")
    page = f"/organizations/{quote(owner, safe='')}/settings/apps/new" if owner else "/settings/apps/new"
    return f"{base}{page}?state={quote(state, safe='')}"


def convert_manifest(settings: Settings, code: str) -> dict[str, Any]:
    """Exchange the manifest flow's code for the new App's credentials (GitHub answers once, within an
    hour). Raises GitHubError."""
    response = httpx.post(
        f"{settings.github_api_url.rstrip('/')}/app-manifests/{quote(code, safe='')}/conversions",
        headers={"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"},
        timeout=15,
    )
    if response.status_code != 201:
        raise GitHubError(f"GitHub refused the App manifest code ({response.status_code})")
    try:
        data = response.json()
    except ValueError as exc:
        raise GitHubError("GitHub answered the App manifest conversion with no JSON") from exc
    if not isinstance(data, dict) or not data.get("id") or not data.get("client_id") or not data.get("pem"):
        raise GitHubError("GitHub's App manifest conversion has no App id, client id or private key")
    return data


def store_app(db: Session, settings: Settings, app: dict[str, Any]) -> None:
    """Keep the converted App's credentials (encrypted) and what the setup page shows of it. Commits."""
    owner = app.get("owner") if isinstance(app.get("owner"), dict) else {}
    values = {
        "github_app_id": str(app["id"]),
        "github_app_slug": str(app.get("slug") or ""),
        "github_app_private_key": str(app["pem"]),
        "github_client_id": str(app["client_id"]),
        "github_client_secret": str(app.get("client_secret") or ""),
        "github_webhook_secret": str(app.get("webhook_secret") or ""),
        "github_app_owner": str(owner.get("login") or ""),
        "github_app_name": str(app.get("name") or ""),
        "github_app_html_url": str(app.get("html_url") or ""),
    }
    site_secrets.put(db, settings, {name: value for name, value in values.items() if value})
    db.commit()


def forget_app(db: Session) -> None:
    """Remove the App the setup stored (environment variables are not affected). Commits."""
    site_secrets.remove(db, *site_secrets.GITHUB_APP_SECRETS, *site_secrets.GITHUB_APP_INFO)
    db.commit()
