"""The GitHub App's and the OAuth app's credentials, and which login flow is used.

Every reader of these secrets goes through `github_credentials`: the environment (`COSMOS_GITHUB_*`) today.
A server can also keep them in its database (the `site_secrets` table of docs/specs/10-distribution.md, written
by the App manifest flow); the environment wins over it, so that fallback belongs here, behind `db`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pydantic import SecretStr
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.github_app.jwt import JwtError, load_private_key

AuthMode = Literal["app", "oauth"]


class CredentialsError(Exception):
    """A configured credential cannot be read (the message never contains it)."""


@dataclass(frozen=True)
class GitHubCredentials:
    """What cosmos needs to act as its GitHub App (and to sign people in). Secrets stay out of `repr`."""

    client_id: str = ""
    client_secret: str = field(default="", repr=False)
    app_id: str = ""
    app_slug: str = ""
    private_key_pem: str = field(default="", repr=False)
    """PEM of the App's private key, from COSMOS_GITHUB_APP_PRIVATE_KEY."""
    private_key_file: Path | None = None
    """Else the file COSMOS_GITHUB_APP_PRIVATE_KEY_FILE names, read only when the App signs (`private_key`)."""
    webhook_secret: str = field(default="", repr=False)

    @property
    def app(self) -> bool:
        """The App can authenticate as itself (installation tokens, check runs, webhooks' follow-ups)."""
        return bool(self.app_id and (self.private_key_pem or self.private_key_file))

    @property
    def login(self) -> bool:
        """Users can sign in with GitHub."""
        return bool(self.client_id)

    def private_key(self) -> str:
        """The PEM of the App's private key. A key pasted on one line with `\\n` escapes (as `.env` files
        often hold it) works too. Raises CredentialsError when the key file cannot be read."""
        pem = self.private_key_pem
        if not pem and self.private_key_file is not None:
            try:
                pem = self.private_key_file.read_text().strip()
            except OSError as exc:
                raise CredentialsError(
                    f"cannot read COSMOS_GITHUB_APP_PRIVATE_KEY_FILE ({exc.strerror})"
                ) from None
        if "\\n" in pem and "\n" not in pem:
            pem = pem.replace("\\n", "\n")
        return pem


def _secret(value: Any) -> str:
    """A setting that is a `SecretStr` (or a plain string, as `Settings.model_copy` may leave it)."""
    if isinstance(value, SecretStr):
        return value.get_secret_value()
    return str(value or "")


def github_credentials(settings: Settings, db: Session | None = None) -> GitHubCredentials:
    """The GitHub credentials this server uses. `db` is where stored credentials would be read from when
    the environment does not set them (see the module docstring); the environment always wins. Reads no
    file: the private key's is read when the App signs, and checked once at startup (`check_credentials`)."""
    key_file = settings.github_app_private_key_file
    return GitHubCredentials(
        client_id=settings.github_client_id.strip(),
        client_secret=_secret(settings.github_client_secret).strip(),
        app_id=settings.github_app_id.strip(),
        app_slug=settings.github_app_slug.strip(),
        private_key_pem=_secret(settings.github_app_private_key).strip(),
        private_key_file=Path(key_file) if key_file is not None else None,
        webhook_secret=_secret(settings.github_webhook_secret),
    )


def check_credentials(settings: Settings, db: Session | None = None) -> None:
    """Fail at startup, not on the first request that needs it, when the App's private key cannot be read
    or is not an RSA key: raises CredentialsError naming the variable (never the key)."""
    credentials = github_credentials(settings, db)
    if not credentials.app:
        return
    try:
        load_private_key(credentials.private_key())
    except JwtError as exc:
        variable = "COSMOS_GITHUB_APP_PRIVATE_KEY" + ("" if credentials.private_key_pem else "_FILE")
        raise CredentialsError(f"{variable}: {exc}") from None


def auth_mode(settings: Settings, db: Session | None = None) -> AuthMode:
    """COSMOS_GITHUB_AUTH, else `app` when a GitHub App id is configured, else `oauth` (v1's OAuth app).
    It reads no key, so it is cheap and cannot fail."""
    if settings.github_auth is not None:
        return settings.github_auth
    return "app" if github_credentials(settings, db).app_id else "oauth"


def install_url(settings: Settings, credentials: GitHubCredentials) -> str | None:
    """Where people install the App on their repositories (needs COSMOS_GITHUB_APP_SLUG)."""
    if not credentials.app_slug:
        return None
    return f"{settings.github_url}/apps/{credentials.app_slug}/installations/new"
