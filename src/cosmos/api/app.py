"""FastAPI application factory."""

from __future__ import annotations

import importlib
import re
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from cosmos import __version__
from cosmos.api.previews import head_tags, render_index
from cosmos.auth import CurrentUser
from cosmos.config import Settings, get_settings
from cosmos.db import make_engine, make_sessionmaker
from cosmos.storage import make_blob_store

ROUTERS = (
    "auth",
    "tokens",
    "uploads",
    "admin",
    "projects",
    "runs",
    "samples",
    "compare",
    "reproduce",
    "interventions",
    "comments",
    "search",
)

SPA_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: https://avatars.githubusercontent.com; font-src 'self' data:; "
    "connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'; object-src 'none'"
)
API_CSP = "default-src 'none'; frame-ancestors 'none'"
SPA_VARY = "Cookie, Authorization"
"""Pages are titled for whoever asks (`previews.head_tags`), so a cache must keep one copy per caller."""
# Stored run files (HTML reports) are embedded in the SPA's sandboxed iframe.
FRAMEABLE = re.compile(r"^/api/runs/[^/]+/files/")


class SecurityHeaders:
    """Adds CSP, X-Frame-Options, Referrer-Policy and nosniff; keeps a CSP the route already set."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope["path"]
        frameable = bool(FRAMEABLE.match(path))
        is_api = path.startswith(("/api/", "/auth/")) or path == "/healthz"

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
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


def _mount_spa(app: FastAPI, dist: Path, settings: Settings) -> None:
    dist = dist.resolve()
    template = (dist / "index.html").read_text(encoding="utf-8")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str, request: Request) -> Response:
        if path == "api" or path.startswith(("api/", "auth/")):
            raise HTTPException(404, "Not Found")
        if path:
            candidate = (dist / path).resolve()
            if candidate.is_relative_to(dist) and candidate.is_file() and candidate.name != "index.html":
                cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
                return FileResponse(candidate, headers={"Cache-Control": cache})
        # The page's title and link preview depend on who asks (docs/specs/08-researcher-ux.md, 8.2).
        page = render_index(template, head_tags(request, settings))
        return HTMLResponse(page, headers={"Cache-Control": "private, no-cache", "Vary": SPA_VARY})


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    # No Swagger/ReDoc pages (they load scripts from a CDN, which the CSP below blocks), and the schema
    # is served by an authenticated route below: nothing is readable without login.
    app = FastAPI(title="cosmos", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.engine = make_engine(settings.database_url)
    app.state.sessionmaker = make_sessionmaker(app.state.engine)
    app.state.blob_store = make_blob_store(settings)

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
        _mount_spa(app, dist, settings)

    app.add_middleware(SecurityHeaders)
    # Stored .eval files are zips and are skipped by content type; JSON pages compress about 10x.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)
    # Only answer to our own host names: a DNS-rebound page must not reach a local instance.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.trusted_hosts)
    return app
