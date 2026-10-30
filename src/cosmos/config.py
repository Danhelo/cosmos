"""Runtime configuration, read from `COSMOS_*` environment variables."""

from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger(__name__)

DEV_SECRET_KEY = "cosmos-dev-insecure-secret-key"


def _split_logins(value: str) -> frozenset[str]:
    return frozenset(item.strip().lower() for item in value.split(",") if item.strip())


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="COSMOS_", extra="ignore")

    database_url: str = "postgresql+psycopg://cosmos:cosmos@db:5432/cosmos"
    public_url: str = "http://localhost:8000"
    secret_key: str = ""

    github_client_id: str = ""
    github_client_secret: str = ""
    github_url: str = "https://github.com"
    github_api_url: str = "https://api.github.com"
    access_repo: str = ""
    """Read by the migration to projects (0005), which creates the first project linked to this repo."""
    allowed_logins: str = ""
    """Logins that may always open the first project (the one the migration created), without a repo
    check; once that project is deleted they open nothing."""
    admin_logins: str = ""
    """Logins that get the site admin role when they log in."""
    access_check_minutes: int = Field(60, ge=1, le=1440)
    """How long a repo-access check (project membership through a linked repo) is trusted."""
    project_creation: Literal["approval", "admin", "open"] = "approval"
    """`approval`: anyone may request a project and a site admin approves it; `admin`: only site admins
    create projects, and people without a project cannot sign in; `open`: requests are approved at once."""
    default_project_quota_gb: float = Field(20, ge=0)
    """Storage quota of a project without its own; 0 means unlimited."""
    admin_webhook_url: str = ""
    """Optional: gets a JSON message (`{"text": ...}`) for every new project request."""
    feedback_repo: str = Field("", pattern=r"^$|^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
    """`owner/name` of the repository site admins turn feedback into GitHub issues on (needs the GitHub App
    installed there with Issues write; docs/specs/07-feedback.md)."""
    feedback_auto_issue: bool = False
    """Bug reports become GitHub issues as they arrive (with FEEDBACK_REPO and the App), not only by hand."""
    share_rate_per_minute: int = Field(120, ge=1, le=100_000)
    """Requests one IP address may make through share links per minute (per server process)."""

    storage: Literal["disk", "s3"] = "disk"
    blob_dir: Path = Path("/data/blobs")
    s3_bucket: str = ""
    s3_endpoint: str = ""
    s3_prefix: str = ""

    retention_days: int = 90
    max_log_mb: int = 512
    """Largest uncompressed size of one log (a `.eval`'s members; a `.json` file's bytes, as it is read whole):
    bigger uploads are refused, and never parsed."""
    stale_upload_hours: int = Field(24, ge=1, le=24 * 365 * 10)
    """An upload still `uploading` with nothing received for this long is abandoned and soft-deleted."""
    disk_warn_pct: float = 70.0
    disk_refuse_pct: float = 90.0

    dev_login: bool = False
    web_dist: Path | None = None
    session_days: int = 30
    allowed_hosts: str = ""
    """Extra Host header values accepted besides PUBLIC_URL's host and localhost (comma list)."""

    mcp: bool = True
    """Serve the MCP endpoint (`/mcp`) and the OAuth authorization server in front of it."""
    oauth_dcr: bool = True
    """Allow OAuth dynamic client registration (RFC 7591) for clients without a metadata document."""
    rate_limit_per_minute: int = Field(600, ge=0)
    """Requests per user per minute across the API and MCP (uploads excepted), counted by each server
    process; 0 turns the limit off."""

    @model_validator(mode="after")
    def _check(self) -> Settings:
        self.public_url = _normalise_url(self.public_url)
        if not self.secret_key:
            if self.is_https or self.github_client_id or not self.dev_login:
                raise ValueError(
                    "COSMOS_SECRET_KEY is required (generate one with `openssl rand -hex 32`); "
                    "only a local COSMOS_DEV_LOGIN instance without GitHub OAuth may run without it"
                )
            log.warning("COSMOS_SECRET_KEY is not set; using an insecure development key (dev login only)")
            self.secret_key = DEV_SECRET_KEY
        return self

    @property
    def is_https(self) -> bool:
        return urlsplit(self.public_url).scheme == "https"

    @property
    def public_host(self) -> str:
        """`host[:port]` of PUBLIC_URL, lower-cased."""
        return urlsplit(self.public_url).netloc

    @property
    def trusted_hosts(self) -> list[str]:
        """Host header values the app answers to: PUBLIC_URL's host, loopback names, ALLOWED_HOSTS."""
        hosts = {urlsplit(self.public_url).hostname or "localhost", "localhost", "127.0.0.1"}
        hosts |= {h.strip().lower() for h in self.allowed_hosts.split(",") if h.strip()}
        return sorted(hosts)

    @property
    def allowed_login_set(self) -> frozenset[str]:
        return _split_logins(self.allowed_logins)

    @property
    def admin_login_set(self) -> frozenset[str]:
        return _split_logins(self.admin_logins)

    @property
    def dev_login_enabled(self) -> bool:
        return self.dev_login and not self.is_https

    @property
    def max_log_bytes(self) -> int:
        return self.max_log_mb * 1024 * 1024

    @property
    def default_quota_bytes(self) -> int | None:
        """The default project quota in bytes; None when unlimited."""
        return int(self.default_project_quota_gb * 1024**3) or None

    @property
    def mcp_url(self) -> str:
        """The MCP endpoint, which is also the OAuth resource its tokens are bound to."""
        return f"{self.public_url}/mcp"

    def run_url(self, slug: str) -> str:
        return f"{self.public_url}/runs/{slug}"

    def project_url(self, slug: str) -> str:
        return f"{self.public_url}/p/{slug}"

    def share_url(self, token: str) -> str:
        return f"{self.public_url}/s/{token}"


def _normalise_url(url: str) -> str:
    """Strip the trailing slash and lower-case the scheme and host."""
    parts = urlsplit(url.strip().rstrip("/"))
    if not parts.scheme or not parts.netloc:
        return url.strip().rstrip("/")
    return parts._replace(scheme=parts.scheme.lower(), netloc=parts.netloc.lower()).geturl()


@lru_cache
def get_settings() -> Settings:
    """Process-wide settings loaded from the environment (cached)."""
    return Settings()
