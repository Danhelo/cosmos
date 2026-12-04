"""FastAPI application factory."""

from __future__ import annotations

import importlib
import mimetypes
import re
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DataError, SQLAlchemyError
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from cosmos import MIN_CLI_VERSION, __version__, feedback, filetypes, notifications, page_style, site_secrets
from cosmos.agents import notify as agent_notify
from cosmos.api import frames as frames_api
from cosmos.api.body_limit import MB, BodyLimit
from cosmos.api.passkeys import ENROL_PER_HOUR
from cosmos.api.previews import anonymous_head_tags, head_tags, render_index
from cosmos.api.shared import limit_rate
from cosmos.auth import CurrentUser
from cosmos.config import Settings, get_settings
from cosmos.db import DbSession, make_engine, make_sessionmaker
from cosmos.github_app.credentials import check_credentials
from cosmos.github_app.issues import can_open_issues, create_issue
from cosmos.live_stream import lifespan as live_lifespan
from cosmos.logs import quiet_http_clients, redact_access_logs
from cosmos.oauth import FETCHES_PER_HOST, FETCHES_PER_USER, MetadataFetcher
from cosmos.ratelimit import RateLimiter
from cosmos.sharing import GONE, ViewCounter, open_link
from cosmos.sharing import RateLimiter as ShareRateLimiter
from cosmos.storage import make_blob_store

ROUTERS = (
    "auth",
    "tokens",
    "uploads",
    "live_runs",
    "passkeys",
    "admin",
    "projects",
    "home",
    "runs",
    "results",
    "studies",
    "study_review",
    "judge_audits",
    "samples",
    "compare",
    "reproduce",
    "interventions",
    "comments",
    "threads",
    "live",
    "search",
    "connect",
    "feedback",
    "share_links",
    "shared",
    "setup",
    "github",
    "highlights",
    "tags",
    "notifications",
    "saved_searches",
    "agents",
    "mentions",
    "asks",
    "reports",
    "reports:shared_router",
    "frames",
    "frames:shared_router",
    "pages",
    "pages:shared_router",
)
"""Modules of `cosmos.api` whose `router` is mounted; `module:name` mounts another router of the module."""
MCP_ROUTERS = ("oauth",)
"""Mounted only with COSMOS_MCP on (with `/mcp` itself)."""
MCP_PATHS = (
    "/mcp",
    "/oauth/authorize",
    "/oauth/token",
    "/oauth/register",
    "/oauth/revoke",
    "/api/oauth/consent",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
)
"""With COSMOS_MCP off these are 404 for every method (the web app's GET catch-all would make a POST 405)."""
FULL_PATH_PREFIXES = ("/api/", "/auth/", "/oauth/", "/.well-known/")
FULL_PATHS = ("/llms.txt",)

SPA_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: https://avatars.githubusercontent.com; font-src 'self' data:; "
    "connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self' {github}; object-src 'none'"
)
"""`{github}`: GitHub's origin, where `/setup` posts the App manifest (GitHub's App manifest flow)."""
API_CSP = "default-src 'none'; frame-ancestors 'none'"
HSTS = b"max-age=31536000"
"""Sent when PUBLIC_URL is https: browsers then never try the server over plain http for a year. No
`includeSubDomains`: other names under the same domain are not this server's to decide."""
# Server endpoints outside /api and /auth; /oauth/consent is a page of the web app.
SERVER_PATHS = ("/oauth/", "/.well-known/", "/mcp", "/llms.txt")
SPA_PATHS = ("/oauth/consent",)
SPA_VARY = "Cookie, Authorization"
"""Pages are titled for whoever asks (`previews.head_tags`), so a cache must keep one copy per caller."""
# Stored run files (HTML reports) are embedded in the SPA's sandboxed iframe, as are frame URLs.
FRAMEABLE = re.compile(r"^/api/((shared/[^/]+/)?runs/[^/]+/files/|frames/)")
# What a share link shows (docs/specs/09-share-links.md): never indexed, cached or passed on as a referrer.
SHARED = re.compile(r"^/(api/shared|s)/")
SHARED_HEADERS = {
    b"x-robots-tag": b"noindex, nofollow",
    b"referrer-policy": b"no-referrer",
    b"cache-control": b"private, no-store",
}
GONE_PAGE = page_style.page(
    GONE,
    "<p>It expired, was revoked, or what it showed was removed. Ask the person who shared it for a new link.</p>",
    icon="link",
    action=page_style.button("/auth/login?next=/", "Sign in to cosmos"),
    head='<meta name="robots" content="noindex, nofollow">\n',
    tab="Link not available",
)


class SecurityHeaders:
    """Adds CSP, X-Frame-Options, Referrer-Policy and nosniff, and on an https server HSTS; keeps a CSP the
    route already set. What a share link shows also gets `SHARED_HEADERS`, in place of the route's own. API
    responses also say the server's version and the oldest CLI it supports, which the CLI warns about."""

    def __init__(self, app: ASGIApp, github_url: str = "https://github.com", https: bool = False) -> None:
        self.app = app
        self.https = https
        parts = urlsplit(github_url)
        self.spa_csp = SPA_CSP.format(github=f"{parts.scheme}://{parts.netloc}")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope["path"]
        frameable = bool(FRAMEABLE.match(path))
        is_api = path.startswith(("/api/", "/auth/")) or path in ("/healthz", "/readyz")
        is_api = is_api or (path.startswith(SERVER_PATHS) and not path.startswith(SPA_PATHS))
        shared = bool(SHARED.match(path))

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                if shared:
                    headers = [(k, v) for k, v in headers if k.lower() not in SHARED_HEADERS]
                    headers += list(SHARED_HEADERS.items())
                present = {name.lower() for name, _ in headers}
                extra = {
                    b"x-frame-options": b"SAMEORIGIN" if frameable else b"DENY",
                    b"referrer-policy": b"same-origin",
                    b"x-content-type-options": b"nosniff",
                    b"content-security-policy": (API_CSP if is_api else self.spa_csp).encode(),
                }
                if self.https:
                    extra[b"strict-transport-security"] = HSTS
                if is_api:
                    extra[b"x-cosmos-version"] = __version__.encode()
                    extra[b"x-cosmos-min-cli"] = MIN_CLI_VERSION.encode()
                headers += [(k, v) for k, v in extra.items() if k not in present]
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_with_headers)


# Endpoints that agents, MCP clients and their browser-based tools call from any origin. None of them reads
# cookies: they take a bearer token, a client's credentials or nothing.
CORS_PATHS = ("/.well-known/", "/oauth/token", "/oauth/register", "/oauth/revoke", "/mcp", "/llms.txt")
CORS_HEADERS = [
    (b"access-control-allow-origin", b"*"),
    (
        b"access-control-expose-headers",
        b"WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version, Retry-After",
    ),
]
CORS_PREFLIGHT = [
    *CORS_HEADERS,
    (b"access-control-allow-methods", b"GET, POST, OPTIONS"),
    (
        b"access-control-allow-headers",
        b"Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
    ),
    (b"access-control-max-age", b"86400"),
]


class PublicCors:
    """CORS for the public, cookie-less endpoints (`CORS_PATHS`): any origin; preflights are answered here."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(CORS_PATHS):
            await self.app(scope, receive, send)
            return
        if scope["method"] == "OPTIONS":
            await send({"type": "http.response.start", "status": 204, "headers": CORS_PREFLIGHT})
            await send({"type": "http.response.body", "body": b""})
            return

        async def send_with_cors(message: Message) -> None:
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), *CORS_HEADERS]
            await send(message)

        await self.app(scope, receive, send_with_cors)


async def _not_served(_: Request) -> JSONResponse:
    return JSONResponse({"detail": "Not Found"}, status_code=404)


def _include(app: FastAPI, name: str) -> None:
    module_name, _, attribute = name.partition(":")
    router: APIRouter = getattr(importlib.import_module(f"cosmos.api.{module_name}"), attribute or "router")
    app.include_router(router, prefix="" if _declares_full_paths(router) else "/api")


def _declares_full_paths(router: APIRouter) -> bool:
    """Routers should declare `/api/...` paths; tolerate ones written relative to `/api`."""
    if router.prefix.startswith(("/api", "/auth")):
        return True
    paths = [route.path for route in router.routes if isinstance(getattr(route, "path", None), str)]
    return all(p == "/api" or p in FULL_PATHS or p.startswith(FULL_PATH_PREFIXES) for p in paths)


CHECKOUT_WEB = Path(__file__).resolve().parents[3] / "web" / "dist"
"""`web/dist` of the checkout the server runs from."""
PACKAGED_WEB = Path(__file__).resolve().parents[1] / "web"
"""The web app inside an installed `cosmos-evals` package: the release copies `web/dist` there."""


def _default_web_dist() -> Path | None:
    for candidate in (Path.cwd() / "web" / "dist", CHECKOUT_WEB, PACKAGED_WEB):
        if (candidate / "index.html").is_file():
            return candidate
    return None


def web_dist(settings: Settings) -> Path | None:
    """The built web app the server serves: COSMOS_WEB_DIST, else `web/dist` of the working directory or
    the checkout, else the one in the installed package. None when there is none (the API still works)."""
    dist = settings.web_dist or _default_web_dist()
    return dist if dist is not None and (dist / "index.html").is_file() else None


# The guide's screenshots (`web/public/guide/*.webp`): Python's own table has `.webp` only from 3.13, and a file
# served as `text/plain` under nosniff would not show.
mimetypes.add_type("image/webp", ".webp")


def _mount_spa(app: FastAPI, dist: Path, settings: Settings) -> None:
    dist = dist.resolve()
    template = (dist / "index.html").read_text(encoding="utf-8")

    @app.get("/s/{token}", include_in_schema=False)
    @app.get("/s/{token}/{rest:path}", include_in_schema=False)
    def shared_page(token: str, request: Request, db: DbSession) -> Response:
        """A share link's pages: the app, or a plain 404 page once the link does not open."""
        limit_rate(request)
        if open_link(db, settings, token) is None:
            return HTMLResponse(GONE_PAGE, status_code=404)
        # Titled as for someone logged out, whoever opens it: the link is what gets pasted around.
        page = render_index(template, anonymous_head_tags(request.url.path, settings))
        return HTMLResponse(page)

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str, request: Request) -> Response:
        if path in ("api", "mcp") or path.startswith(("api/", "auth/", ".well-known/", "mcp/")):
            raise HTTPException(404, "Not Found")
        if path.startswith("oauth/") and path != "oauth/consent":
            raise HTTPException(404, "Not Found")
        if path:
            candidate = (dist / path).resolve()
            if candidate.is_relative_to(dist) and candidate.is_file() and candidate.name != "index.html":
                cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
                return FileResponse(candidate, headers={"Cache-Control": cache})
        # The page's title and link preview depend on who asks (docs/specs/08-researcher-ux.md, 8.2). Who
        # asks is checked as the API checks it: with the GitHub App the first-run setup stored, if any.
        page = render_index(template, head_tags(request, site_secrets.current(request.app.state)))
        return HTMLResponse(page, headers={"Cache-Control": "private, no-cache", "Vary": SPA_VARY})


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    check_credentials(settings)  # an unreadable App key stops the start, not every signed-in request
    # No Swagger/ReDoc pages (they load scripts from a CDN, which the CSP below blocks), and the schema
    # is served by an authenticated route below: nothing is readable without login.
    app = FastAPI(
        title="cosmos",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=live_lifespan,  # the live stream's pump, one per process (spec 15 §4.7)
    )
    app.state.settings = settings
    app.state.engine = make_engine(
        settings.database_url, pool_size=settings.db_pool_size, max_overflow=settings.db_max_overflow
    )
    app.state.sessionmaker = make_sessionmaker(app.state.engine)
    app.state.blob_store = make_blob_store(settings)
    app.state.rate_limiter = RateLimiter(settings.rate_limit_per_minute, 60)
    app.state.registration_limiter = RateLimiter(10, 3600)
    app.state.oauth_fetcher = MetadataFetcher()
    app.state.fetch_user_limiter = RateLimiter(FETCHES_PER_USER, 3600)
    app.state.fetch_host_limiter = RateLimiter(FETCHES_PER_HOST, 3600)
    app.state.share_limiter = ShareRateLimiter(settings.share_rate_per_minute)
    app.state.live_limiter = RateLimiter(settings.live_rate_per_minute, 60)
    app.state.passkey_limiter = RateLimiter(ENROL_PER_HOUR, 3600)
    app.state.share_frame_limiter = ShareRateLimiter(
        max(settings.share_rate_per_minute, frames_api.SHARE_FRAMES_PER_MINUTE)
    )
    app.state.share_views = ViewCounter()
    redact_access_logs()
    quiet_http_clients()
    if not feedback.issue_creator_installed():  # once per process (a test may have installed its own)
        feedback.set_issue_creator(create_issue, available=can_open_issues)
    # a status change notifies the reporter (the bell, and email in the daily digest)
    feedback.set_status_notifier(notifications.feedback_status_changed)
    # a comment's mentions of people, and an agent's answer, go to the bell and email (docs/specs/05-agents.md)
    agent_notify.set_notifier(notifications.agent_notifier(settings))

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        parts = []
        for error in exc.errors():
            loc = ".".join(str(p) for p in error.get("loc", ()) if p != "body")
            parts.append(f"{loc}: {error.get('msg')}" if loc else str(error.get("msg")))
        return JSONResponse({"detail": "; ".join(parts) or "invalid request"}, status_code=422)

    @app.exception_handler(DataError)
    async def value_postgres_cannot_hold(request: Request, exc: DataError) -> JSONResponse:
        """A value Postgres cannot hold is the caller's mistake, not a server error. A NUL in a query value or
        a body (no text or jsonb value holds it): 400. A whole number past a bigint: 404 where it is an id in
        the path, which names nothing, else 400. Any other data error stays one."""
        if "NUL" in str(exc.orig) or "\\u0000" in str(exc.orig):
            return JSONResponse({"detail": "holds a NUL character"}, status_code=400)
        if getattr(exc.orig, "sqlstate", None) == "22003":
            ids = (str(v) for v in request.path_params.values())
            if any(v.isascii() and v.isdigit() and int(v) >= 2**63 for v in ids):
                return JSONResponse({"detail": "not found"}, status_code=404)
            return JSONResponse({"detail": "a number is out of range"}, status_code=400)
        raise exc

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict:
        return {
            "ok": True,
            "version": __version__,
            "min_cli": MIN_CLI_VERSION,
            "uploads": list(filetypes.UPLOAD_SUFFIXES),
        }

    @app.get("/readyz", include_in_schema=False)
    def readyz(request: Request) -> JSONResponse:
        """Readiness: 200 when the database answers, 503 when it does not (`/healthz` only says the process
        is up, and stays cheap for a liveness probe)."""
        try:
            with request.app.state.sessionmaker() as db:
                db.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            return JSONResponse({"ok": False, "database": type(exc).__name__}, status_code=503)
        return JSONResponse({"ok": True, "database": "ok"})

    @app.get("/api/openapi.json", include_in_schema=False)
    def openapi_schema(_: CurrentUser) -> dict:
        return app.openapi()

    for name in ROUTERS + (MCP_ROUTERS if settings.mcp else ()):
        _include(app, name)
    if settings.mcp:
        from cosmos.mcp.server import McpEndpoint  # the MCP SDK is imported only when /mcp is served

        app.add_route("/mcp", McpEndpoint(app.state), include_in_schema=False)
    else:
        for path in MCP_PATHS:
            methods = ["GET", "POST", "PUT", "PATCH", "DELETE"]
            app.add_route(path, _not_served, methods=methods, include_in_schema=False)

    if (dist := web_dist(settings)) is not None:
        _mount_spa(app, dist, settings)

    # Refuse an oversized body before a route reads or parses it; inside the others (added first), so its own
    # 413 carries the security headers too.
    app.add_middleware(BodyLimit, default_bytes=settings.max_request_mb * MB)
    app.add_middleware(PublicCors)
    app.add_middleware(SecurityHeaders, github_url=settings.github_url, https=settings.is_https)
    # Stored .eval files are zips and are skipped by content type; JSON pages compress about 10x.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)
    # Only answer to our own host names: a DNS-rebound page must not reach a local instance.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.trusted_hosts)
    return app
