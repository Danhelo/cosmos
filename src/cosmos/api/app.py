"""FastAPI application factory."""

from __future__ import annotations

import importlib
import re
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from cosmos import __version__
from cosmos.api.shared import limit_rate
from cosmos.auth import CurrentUser
from cosmos.config import Settings, get_settings
from cosmos.db import DbSession, make_engine, make_sessionmaker
from cosmos.sharing import GONE, RateLimiter, ViewCounter, open_link, redact_access_logs
from cosmos.storage import make_blob_store

ROUTERS = (
    "auth",
    "tokens",
    "uploads",
    "admin",
    "projects",
    "runs",
    "samples",
    "interventions",
    "comments",
    "search",
    "share_links",
    "shared",
)

SPA_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: https://avatars.githubusercontent.com; font-src 'self' data:; "
    "connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'; object-src 'none'"
)
API_CSP = "default-src 'none'; frame-ancestors 'none'"
# Stored run files (HTML reports) are embedded in the SPA's sandboxed iframe.
FRAMEABLE = re.compile(r"^/api/(shared/[^/]+/)?runs/[^/]+/files/")
# What a share link shows (docs/specs/09-share-links.md): never indexed, cached or passed on as a referrer.
SHARED = re.compile(r"^/(api/shared|s)/")
SHARED_HEADERS = {
    b"x-robots-tag": b"noindex, nofollow",
    b"referrer-policy": b"no-referrer",
    b"cache-control": b"private, no-store",
}
GONE_PAGE = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Link not available · cosmos</title>
<style>
  :root {{ color-scheme: light dark; --bg: #f7f7f8; --fg: #1d1f24; --muted: #5d6270; --card: #fff; --line: #e2e4e9; }}
  @media (prefers-color-scheme: dark) {{
    :root {{ --bg: #111317; --fg: #e7e9ee; --muted: #9aa0ad; --card: #181b21; --line: #2a2e37; }}
  }}
  body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg);
    color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }}
  main {{ max-width: 26rem; margin: 16px; padding: 28px 24px; background: var(--card);
    border: 1px solid var(--line); border-radius: 10px; }}
  h1 {{ font-size: 1.15rem; margin: 0 0 8px; }}
  p {{ margin: 0; color: var(--muted); }}
</style>
</head>
<body>
<main>
<h1>{GONE}</h1>
<p>It expired, was revoked, or what it showed was removed. Ask the person who shared it for a new link.</p>
</main>
</body>
</html>
"""


class SecurityHeaders:
    """Adds CSP, X-Frame-Options, Referrer-Policy and nosniff; keeps a CSP the route already set. What a
    share link shows also gets `SHARED_HEADERS`, in place of the route's own."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope["path"]
        frameable = bool(FRAMEABLE.match(path))
        is_api = path.startswith(("/api/", "/auth/")) or path == "/healthz"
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
                    b"content-security-policy": (API_CSP if is_api else SPA_CSP).encode(),
                }
                headers += [(k, v) for k, v in extra.items() if k not in present]
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_with_headers)


def _include(app: FastAPI, module_name: str) -> None:
    router: APIRouter = importlib.import_module(f"cosmos.api.{module_name}").router
    app.include_router(router, prefix="" if _declares_full_paths(router) else "/api")


def _declares_full_paths(router: APIRouter) -> bool:
    """Routers should declare `/api/...` paths; tolerate ones written relative to `/api`."""
    if router.prefix.startswith(("/api", "/auth")):
        return True
    paths = [route.path for route in router.routes if isinstance(getattr(route, "path", None), str)]
    return all(p == "/api" or p.startswith(("/api/", "/auth/")) for p in paths)


def _default_web_dist() -> Path | None:
    for candidate in (Path.cwd() / "web" / "dist", Path(__file__).resolve().parents[3] / "web" / "dist"):
        if (candidate / "index.html").is_file():
            return candidate
    return None


def _mount_spa(app: FastAPI, dist: Path) -> None:
    dist = dist.resolve()
    index = dist / "index.html"

    @app.get("/s/{token}", include_in_schema=False)
    @app.get("/s/{token}/{rest:path}", include_in_schema=False)
    def shared_page(token: str, request: Request, db: DbSession) -> Response:
        """A share link's pages: the app, or a plain 404 page once the link does not open."""
        limit_rate(request)
        if open_link(db, token) is None:
            return HTMLResponse(GONE_PAGE, status_code=404)
        return FileResponse(index)

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        if path == "api" or path.startswith(("api/", "auth/")):
            raise HTTPException(404, "Not Found")
        if path:
            candidate = (dist / path).resolve()
            if candidate.is_relative_to(dist) and candidate.is_file():
                cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
                return FileResponse(candidate, headers={"Cache-Control": cache})
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    # No Swagger/ReDoc pages (they load scripts from a CDN, which the CSP below blocks), and the schema
    # is served by an authenticated route below: nothing is readable without login.
    app = FastAPI(title="cosmos", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.engine = make_engine(settings.database_url)
    app.state.sessionmaker = make_sessionmaker(app.state.engine)
    app.state.blob_store = make_blob_store(settings)
    app.state.share_limiter = RateLimiter(settings.share_rate_per_minute)
    app.state.share_views = ViewCounter()
    redact_access_logs()

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        parts = []
        for error in exc.errors():
            loc = ".".join(str(p) for p in error.get("loc", ()) if p != "body")
            parts.append(f"{loc}: {error.get('msg')}" if loc else str(error.get("msg")))
        return JSONResponse({"detail": "; ".join(parts) or "invalid request"}, status_code=422)

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict:
        return {"ok": True}

    @app.get("/api/openapi.json", include_in_schema=False)
    def openapi_schema(_: CurrentUser) -> dict:
        return app.openapi()

    for name in ROUTERS:
        _include(app, name)

    dist = settings.web_dist or _default_web_dist()
    if dist is not None and (dist / "index.html").is_file():
        _mount_spa(app, dist)

    app.add_middleware(SecurityHeaders)
    # Stored .eval files are zips and are skipped by content type; JSON pages compress about 10x.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)
    # Only answer to our own host names: a DNS-rebound page must not reach a local instance.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.trusted_hosts)
    return app
