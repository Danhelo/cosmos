"""Runtime configuration, read from `COSMOS_*` environment variables."""

from __future__ import annotations

import ipaddress
import logging
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger(__name__)

DEV_SECRET_KEY = "cosmos-dev-insecure-secret-key"
MIN_SECRET_KEY_LENGTH = 32
"""The key signs sessions and CI upload tokens and encrypts stored GitHub tokens; a short one can be guessed
offline from any session cookie. Only a local dev-login instance may use a shorter one."""
GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com"
GITHUB_URL = "https://github.com"
GITHUB_API_URL = "https://api.github.com"
PRIVATE_NETWORKS = "127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"


def _split_logins(value: str) -> frozenset[str]:
    return frozenset(_login_entries(value))


def _check_forwarded(value: str) -> str:
    """FORWARDED_ALLOW_IPS normalised; a value that is not `*`, an address or a network stops the start
    (uvicorn would otherwise compare it as text and never match)."""
    items = [item.strip() for item in value.split(",") if item.strip()]
    if not items:  # compose passes an unset variable as empty
        return PRIVATE_NETWORKS
    if items == ["*"]:
        return "*"
    for item in items:
        try:
            ipaddress.ip_network(item, strict=False) if "/" in item else ipaddress.ip_address(item)
        except ValueError:
            raise ValueError(
                f"COSMOS_FORWARDED_ALLOW_IPS: {item!r} is not an IP address or network"
            ) from None
    return ",".join(items)


def _login_entries(value: str) -> dict[str, int | None]:
    """A comma list of `login` or `login:github_id` entries, by lower-cased login. A bare login is held by
    the GitHub account first seen with it; with an id, by that account only."""
    entries: dict[str, int | None] = {}
    for item in value.split(","):
        login, _, github_id = item.strip().partition(":")
        if not login.strip():
            continue
        github_id = github_id.strip()
        if github_id and not github_id.isdigit():
            raise ValueError(f"{item.strip()!r}: write a login, or login:numeric-github-id")
        entries[login.strip().lower()] = int(github_id) if github_id else None
    return entries


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="COSMOS_", extra="ignore")

    database_url: str = "postgresql+psycopg://cosmos:cosmos@db:5432/cosmos"
    db_pool_size: int = Field(5, ge=1, le=200)
    """Database connections each server or worker process keeps open."""
    db_max_overflow: int = Field(10, ge=0, le=500)
    """Connections a process may open beyond DB_POOL_SIZE under load (closed again when idle)."""
    public_url: str = "http://localhost:8000"
    secret_key: str = ""

    github_auth: Literal["app", "oauth"] | None = None
    """Which login flow is used: `app` (the GitHub App, docs/specs/02-github-app.md) or `oauth` (v1's OAuth
    app). Unset: `app` when a GitHub App id is configured, else `oauth`."""
    github_client_id: str = ""
    """The OAuth app's client id, or the GitHub App's when the App is used."""
    github_client_secret: SecretStr = SecretStr("")
    github_app_id: str = ""
    github_app_slug: str = ""
    """The App's URL name (github.com/apps/<slug>), for install links."""
    github_app_private_key: SecretStr = SecretStr("")
    """PEM of the App's private key (for installation tokens); `github_app_private_key_file` instead."""
    github_app_private_key_file: Path | None = None
    github_webhook_secret: SecretStr = SecretStr("")
    """HMAC secret of the App's webhooks; webhooks are refused without it."""
    github_url: str = GITHUB_URL
    """GitHub's web URL (GitHub Enterprise Server: https://<host>); empty: github.com."""
    github_api_url: str = GITHUB_API_URL
    """GitHub's API URL (GitHub Enterprise Server: https://<host>/api/v3); empty: api.github.com."""
    oidc_audience: str = ""
    """The `aud` GitHub Actions OIDC tokens must carry to upload; empty: PUBLIC_URL."""
    oidc_issuer: str = GITHUB_ACTIONS_ISSUER
    """Issuer of the CI OIDC tokens (GitHub Enterprise Server: https://<host>/_services/token)."""
    access_repo: str = ""
    """Read by the migration to projects (0005), which creates the first project linked to this repo."""
    allowed_logins: str = ""
    """Logins that may always open the first project (the one the migration created), without a repo
    check; once that project is deleted they open nothing. `login` or `login:github_id` entries."""
    admin_logins: str = ""
    """Logins that get the site admin role when they log in: `login` (the GitHub account first seen with
    that login) or `login:github_id` entries."""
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

    smtp_url: str = ""
    """Optional: `smtps://user:password@host:465` (TLS) or `smtp://user:password@host:587` (STARTTLS) for
    notification emails; without it (or MAIL_FROM) there are none. The password is never logged."""
    mail_from: str = ""
    """The From address of notification emails, e.g. `cosmos <cosmos@example.org>`."""
    mail_digest_hour: int = Field(7, ge=0, le=23)
    """The hour (UTC) after which each day's digest email goes out."""

    storage: Literal["disk", "s3"] = "disk"
    blob_dir: Path = Path("/data/blobs")
    s3_bucket: str = ""
    s3_endpoint: str = ""
    s3_prefix: str = ""

    retention_days: int = Field(90, ge=1, le=36_500)
    max_log_mb: int = Field(512, ge=1, le=1_048_576)
    """Largest uncompressed size of one log (a `.eval`'s members; a `.json` file's bytes, as it is read whole):
    bigger uploads are refused, and never parsed."""
    max_run_mb: int = Field(1024, ge=1, le=1_048_576)
    """Largest uncompressed size of all of a run's logs together (at least MAX_LOG_MB): the worker holds a
    run's parse in memory while it loads it, so a bigger run fails at once with a message instead of
    killing the worker. Size the worker's memory above it."""
    stale_upload_hours: int = Field(24, ge=1, le=24 * 365 * 10)
    """An upload still `uploading` with nothing received for this long is abandoned and soft-deleted."""
    max_request_mb: int = Field(2, ge=1, le=1024)
    """Largest request body most routes accept (413 past it, before it is read). Upload creation, annotation
    imports, bug reports and GitHub webhooks get more (`cosmos.api.body_limit`); a file's bytes are bounded by
    MAX_LOG_MB instead."""
    disk_warn_pct: float = Field(70.0, gt=0, le=100)
    disk_refuse_pct: float = Field(90.0, gt=0, le=100)

    dev_login: bool = False
    web_dist: Path | None = None
    session_days: int = Field(30, ge=1, le=3650)
    allowed_hosts: str = ""
    """Extra Host header values accepted besides PUBLIC_URL's host and localhost (comma list)."""
    forwarded_allow_ips: str = PRIVATE_NETWORKS
    """Peers whose `X-Forwarded-For` and `X-Forwarded-Proto` are believed (comma list of addresses and
    networks, or `*`): the proxy in front. The default, loopback and private networks, covers a proxy on the
    same host or Docker network (the bundled Caddy, Coolify's Traefik), while a client reaching the server
    from the internet cannot set the address the per-IP limits count."""

    mcp: bool = True
    """Serve the MCP endpoint (`/mcp`) and the OAuth authorization server in front of it."""
    oauth_dcr: bool = True
    """Allow OAuth dynamic client registration (RFC 7591) for clients without a metadata document."""
    rate_limit_per_minute: int = Field(600, ge=0)
    """Requests per user per minute across the API and MCP (uploads excepted), counted by each server
    process; 0 turns the limit off."""

    agent_mention_hours: int = Field(24, ge=1, le=720)
    """An agent mention nobody answered for this long expires ("@x didn't answer")."""
    agent_private_urls: bool = False
    """Let agent webhooks and hosted agents' OpenAI-compatible URLs reach private and loopback addresses (a
    model server on the local network) and use http; off, they must be https and resolve to public addresses
    only."""
    live: bool = True
    """Serve the live stream (`/api/live`, Server-Sent Events); off, the web app polls every 4 s (for a proxy
    that buffers streams)."""

    live_runs: bool = False
    """Serve the live-run endpoints (`/api/live-runs`, docs/specs/21-live-runs.md); off (the default, spec 20
    R16), opening a live run and sending to one is refused with 409."""
    live_max_sample_mb: int = Field(64, ge=1, le=100_000)
    """Stored event bytes (gzip) per live sample before its stream is dropped."""
    live_max_run_mb: int = Field(1024, ge=1, le=1_000_000)
    """Stored event bytes (gzip) per live run before its batches are refused."""
    live_max_sample_unzipped_mb: int = Field(256, ge=1, le=100_000)
    """Event bytes as received (unzipped) per live sample before its stream is dropped: what one provisional
    parse of the sample reads and holds."""
    live_max_run_unzipped_mb: int = Field(4096, ge=1, le=1_000_000)
    """Event bytes as received (unzipped) per live run before its batches are refused."""
    live_stall_minutes: int = Field(30, ge=1, le=7 * 24 * 60)
    """A `running` run that received no batch, sample or end for this long shows as stalled."""
    live_keep_days: int = Field(7, ge=1, le=365)
    """A stalled live run that no upload adopted for this long is closed as partial: `ready`, its rows kept,
    its stored events deleted (a pinned run keeps them until it is unpinned)."""
    live_parse_seconds: int = Field(3, ge=1, le=3600)
    """Least time between two provisional parses of one live sample."""
    live_rate_per_minute: int = Field(120, ge=1, le=100_000)
    """Requests one run key may make per minute (per server process); not counted toward its user's limit."""
    passkeys: bool = False
    """Serve the passkey endpoints (`/api/passkeys*`, `/api/users/{login}/passkeys`,
    docs/specs/26-signed-requests.md); off (the default, until the web app can enrol a key), they answer
    404."""

    @field_validator("github_auth", "github_app_private_key_file", mode="before")
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        """An empty variable (compose passes `${VAR:-}`) means the default, not "" or the current directory."""
        return None if isinstance(value, str) and not value.strip() else value

    @model_validator(mode="after")
    def _check(self) -> Settings:
        self.public_url = _normalise_url(self.public_url)
        self.oidc_issuer = self.oidc_issuer.strip().rstrip("/") or GITHUB_ACTIONS_ISSUER
        self.github_url = self.github_url.strip().rstrip("/") or GITHUB_URL
        self.github_api_url = self.github_api_url.strip().rstrip("/") or GITHUB_API_URL
        if self.disk_refuse_pct < self.disk_warn_pct:
            raise ValueError(
                f"COSMOS_DISK_REFUSE_PCT ({self.disk_refuse_pct:g}) must not be below COSMOS_DISK_WARN_PCT "
                f"({self.disk_warn_pct:g})"
            )
        if self.storage == "s3" and not self.s3_bucket.strip():
            raise ValueError("COSMOS_STORAGE=s3 needs COSMOS_S3_BUCKET")
        self.forwarded_allow_ips = _check_forwarded(self.forwarded_allow_ips)
        _login_entries(self.admin_logins)  # a malformed entry stops the start
        _login_entries(self.allowed_logins)
        if not self.secret_key:
            if not self._local_dev:
                raise ValueError(
                    "COSMOS_SECRET_KEY is required (generate one with `openssl rand -hex 32`); "
                    "only a local COSMOS_DEV_LOGIN instance without GitHub OAuth may run without it"
                )
            log.warning("COSMOS_SECRET_KEY is not set; using an insecure development key (dev login only)")
            self.secret_key = DEV_SECRET_KEY
        elif len(self.secret_key) < MIN_SECRET_KEY_LENGTH and not self._local_dev:
            raise ValueError(
                f"COSMOS_SECRET_KEY is {len(self.secret_key)} characters; use at least {MIN_SECRET_KEY_LENGTH} "
                "random ones (generate one with `openssl rand -hex 32`). Changing it signs everyone out."
            )
        return self

    @property
    def _local_dev(self) -> bool:
        """A local dev-login instance without GitHub sign-in: the only kind that may run without a strong
        SECRET_KEY."""
        return self.dev_login and not self.is_https and not (self.github_client_id or self.github_app_id)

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
    def allowed_login_entries(self) -> dict[str, int | None]:
        return _login_entries(self.allowed_logins)

    @property
    def admin_login_entries(self) -> dict[str, int | None]:
        return _login_entries(self.admin_logins)

    @property
    def dev_login_enabled(self) -> bool:
        return self.dev_login and not self.is_https

    @property
    def max_log_bytes(self) -> int:
        return self.max_log_mb * 1024 * 1024

    @property
    def live_max_sample_bytes(self) -> int:
        return self.live_max_sample_mb * 1024 * 1024

    @property
    def live_max_run_bytes(self) -> int:
        return self.live_max_run_mb * 1024 * 1024

    @property
    def live_max_sample_unzipped_bytes(self) -> int:
        return self.live_max_sample_unzipped_mb * 1024 * 1024

    @property
    def live_max_run_unzipped_bytes(self) -> int:
        return self.live_max_run_unzipped_mb * 1024 * 1024

    @property
    def max_run_bytes(self) -> int:
        return max(self.max_run_mb, self.max_log_mb) * 1024 * 1024

    @property
    def mail_enabled(self) -> bool:
        """Notification emails are configured (an SMTP server and a From address)."""
        return bool(self.smtp_url and self.mail_from)

    @property
    def default_quota_bytes(self) -> int | None:
        """The default project quota in bytes; None when unlimited."""
        return int(self.default_project_quota_gb * 1024**3) or None

    @property
    def mcp_url(self) -> str:
        """The MCP endpoint, which is also the OAuth resource its tokens are bound to."""
        return f"{self.public_url}/mcp"

    @property
    def ci_audience(self) -> str:
        """The `aud` a GitHub Actions OIDC token must carry: OIDC_AUDIENCE, else PUBLIC_URL."""
        return self.oidc_audience.strip() or self.public_url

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
