"""Frame URLs and the cookie-less frames endpoint (docs/specs/16-reports.md, 4.2).

The SPA never frames the files endpoint: it asks `GET /api/runs/{slug}/frame?path=` (or its shared twin) for a
frame URL, `/api/frames/{token}/{path}`, minted for that view (`cosmos.reports.frames`). The frames endpoint
reads no cookie and no `Authorization` header. On every request it checks the token's MAC and expiry, that
the run and its project are live, that the minting user still opens the project or the share link still opens,
and that the caller still reaches the file (`reports.access.reaches_report_file`); then it serves a `report`
under the frame CSP, or an `image` of the same run (the report's own figures, resolved against the frame URL).
Everything else is a 404. A file of a study's audit run that the member has not seen answers spec 17's 409,
both here and when minting (`reports.access.veiled_run_file`); a share link is never veiled. The project's
`reports.scripts` is read on every request, and every request counts toward a rate limit (`_token_caller`).
Asked for a `theme`, it serves a report that brings no styles of its own in cosmos's reader style
(`cosmos.reports.reader`); the frame URL answer says whether the report is such a page (`reader`).
"""

from __future__ import annotations

import math
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from cosmos import filetypes, page_style
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.runs import file_response
from cosmos.api.shared import SharedLink, client_ip
from cosmos.auth import count_request, ensure_access
from cosmos.config import Settings
from cosmos.models import Blob, Run, RunFile, ShareLink, User
from cosmos.projects import Caller, load_caller, project_settings
from cosmos.reports import frames, reader
from cosmos.reports.access import VEILED, note_seen, reaches_report_file, veiled_run_file
from cosmos.sharing import open_row
from cosmos.storage import BlobStore

router = APIRouter(tags=["frames"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["frames"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""

FRAME_KINDS = ("report", "image")
"""What the frames endpoint serves: the report itself and its run's images."""
NOT_FOUND = "not found"
SHARE_FRAMES_PER_MINUTE = 2 * (filetypes.MAX_IMAGES + 1)
"""The least a share-link address may load through frames in a minute (its own bucket, apart from its shared
requests): a report and every image a run may hold, twice."""
FramePath = Annotated[str, Query(min_length=1, max_length=1024)]

FRAME_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: {images}; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
)
FRAME_CSP_STATIC = (
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: {images}; font-src data:; "
    "form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
)
# What these headers and the CSP above guarantee for an uploaded page: no request of its own to another server
# (fetch, XHR, WebSocket, images, styles, fonts, scripts), no form, no pop-up, no navigation of the app around
# it, and an opaque origin with no cookie or API access. What no header can stop: the page navigating its own
# frame elsewhere (a clicked link, or a script setting `location`), which CSP has no directive for, and WebRTC.
# A frame token in the URL it leaves with serves only this run's report and images, for TTL_SECONDS.
FRAME_HEADERS = {
    "Referrer-Policy": "no-referrer",
    "X-DNS-Prefetch-Control": "off",
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=(), payment=()",
}
EXPIRED_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"
EXPIRED_PAGE = page_style.page("Link expired", "<p>Open the page again from cosmos.</p>", icon="link")


# --- frame URLs -------------------------------------------------------------------------------


def frame_url(
    db: Session,
    settings: Settings,
    store: BlobStore,
    caller: Caller,
    slug: str,
    path: str,
    link: ShareLink | None = None,
) -> dict | Response:
    """`{url, expires_at, scripts, reader}` for a `report` file of the run that the caller reaches; 404
    otherwise (the same for a run the caller cannot open, so slugs do not leak); 409 while the file is veiled.
    `reader` is true when the report brings no styles of its own, so the frame shows it in the reader style
    (`reader.is_bare`)."""
    if "\x00" in slug or "\x00" in path:  # names no run or file, and a Postgres text value cannot hold it
        raise HTTPException(404, "report not found")
    row = db.execute(
        select(Run, RunFile.kind, Blob)
        .join(RunFile, RunFile.run_id == Run.id)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(Run.slug == slug, RunFile.path == path)
        .options(joinedload(Run.project))
    ).first()
    if row is None or row[1] != "report" or not reaches_report_file(db, caller, row[0], "report"):
        raise HTTPException(404, "report not found")
    run = row[0]
    if veiled_run_file(db, caller, run, path):
        return JSONResponse(VEILED, status_code=409)
    if note_seen(db, caller, run, path):
        db.commit()
    token, frame = frames.mint(
        settings.secret_key,
        run_id=run.id,
        project_id=run.project_id,
        user_id=caller.user.id if caller.share is None and caller.user is not None else None,
        link_id=caller.share.link_id if caller.share is not None else None,
        link_expires=link.expires_at if link is not None else None,
    )
    return {
        "url": f"/api/frames/{token}/{quote(path)}",
        "expires_at": frame.expires_at,
        "scripts": project_settings(run.project).reports.scripts,
        "reader": _bare(store, row[2]),
    }


def _bare(store: BlobStore, blob: Blob) -> bool:
    """Whether the report brings no styles of its own (`reader.is_bare`), unread past `reader.MAX_BYTES`."""
    if blob.storage_key is None or blob.size > reader.MAX_BYTES:
        return False
    return reader.is_bare(store.get_bytes(blob.storage_key))


@router.get("/api/runs/{slug}/frame", response_model=None)
def run_frame(
    slug: str, path: FramePath, caller: CallerDep, db: DbSession, settings: SettingsDep, store: BlobStoreDep
) -> dict | Response:
    return frame_url(db, settings, store, caller, slug, path)


@shared_router.get("/runs/{slug}/frame", response_model=None)
def shared_run_frame(
    slug: str, path: FramePath, link: SharedLink, db: DbSession, settings: SettingsDep, store: BlobStoreDep
) -> dict | Response:
    """The same, for a link with `include_files` that reaches the file (`reaches_report_file`)."""
    return frame_url(db, settings, store, link.caller, slug, path, link.link)


# --- the frames endpoint ----------------------------------------------------------------------


def _token_caller(
    request: Request, db: Session, settings: Settings, frame: frames.FrameToken
) -> Caller | None:
    """Who the token was minted for, as they stand now: the user while they are enabled and their access
    holds (`cosmos.auth.ensure_access`), or the share link while it opens; None otherwise.

    The request counts as theirs (429 over the limit): toward a rate limit of the user's frames, apart from
    their own requests, which a report asking for image after image must not use up; or, through a share
    link, toward the address's frames, apart from its shared requests (`COSMOS_SHARE_RATE_PER_MINUTE`), for
    the same reason (`SHARE_FRAMES_PER_MINUTE`, or that limit when it is higher)."""
    if frame.user_id is not None:
        user = db.get(User, frame.user_id)
        if user is None or user.disabled:
            return None
        count_request(request, user, ("frame", user.id))
        try:
            # as a request of theirs would: a membership through a linked repo is checked again every
            # ACCESS_CHECK_MINUTES, so the URL stops once they lost the repo, even if they never come back
            ensure_access(db, settings, user)
        except HTTPException:
            return None
        return load_caller(db, settings, user)
    if frame.link_id is not None:
        _limit_link_frames(request)
        link = db.get(ShareLink, frame.link_id)
        opened = open_row(db, settings, link) if link is not None else None
        return opened.caller if opened is not None else None
    return None


def _limit_link_frames(request: Request) -> None:
    """429 once this address has loaded its bucket's worth of share-link frames in a minute."""
    wait = request.app.state.share_frame_limiter.hit(client_ip(request))
    if wait is not None:
        raise HTTPException(
            429,
            "too many requests through share links; try again in a minute",
            headers={"Retry-After": str(max(1, math.ceil(wait)))},
        )


def _safe(path: str) -> bool:
    """A relative path without `..`, `.` or empty parts (as `uploads.check_path` accepts), and no NUL."""
    return (
        "\\" not in path
        and "\x00" not in path
        and not PurePosixPath(path).is_absolute()
        and all(part not in ("", ".", "..") for part in path.split("/"))
    )


@router.get("/api/frames/{token}/{path:path}")
def frame_file(
    token: str,
    path: str,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    store: BlobStoreDep,
    theme: Literal["dark", "light"] | None = None,
) -> Response:
    """The report or image; with `theme`, a report that brings no styles of its own in the reader style for
    that theme (`reader.dress`)."""
    frame = frames.read(settings.secret_key, token)
    if frame is None:
        raise HTTPException(404, NOT_FOUND)
    if frame.expired(datetime.now(UTC)):
        headers = {**FRAME_HEADERS, "Content-Security-Policy": EXPIRED_CSP}
        return HTMLResponse(EXPIRED_PAGE, status_code=410, headers=headers)
    caller = _token_caller(request, db, settings, frame)
    run = db.scalar(select(Run).where(Run.id == frame.run_id).options(joinedload(Run.project)))
    if (
        caller is None
        or run is None
        or run.deleted_at is not None
        or run.project_id != frame.project_id
        or run.project.deleted_at is not None
        or not _safe(path)
    ):
        raise HTTPException(404, NOT_FOUND)
    row = db.execute(
        select(RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == path)
    ).first()
    if row is None or row[0] not in FRAME_KINDS or not reaches_report_file(db, caller, run, row[0]):
        raise HTTPException(404, NOT_FOUND)
    if veiled_run_file(db, caller, run, path):
        return JSONResponse(VEILED, status_code=409, headers=FRAME_HEADERS)
    kind, blob = row
    images = f"{request.url.scheme}://{request.url.netloc}/api/frames/{token}/"
    csp = FRAME_CSP if project_settings(run.project).reports.scripts else FRAME_CSP_STATIC
    response = file_response(db, store, path, kind, blob, report_csp=csp.format(images=images))
    if kind == "report" and theme is not None and blob.size <= reader.MAX_BYTES and blob.storage_key:
        # file_response checked the blob (scanned, stored); the page is read whole only to dress it
        page = reader.dress(store.get_bytes(blob.storage_key), theme)
        headers = {k: v for k, v in response.headers.items() if k not in ("content-length", "content-type")}
        response = Response(page, media_type=response.media_type, headers=headers)
    if "cross-origin-resource-policy" in response.headers:
        # an opaque origin is never same-origin: the header would block the report's own images
        del response.headers["cross-origin-resource-policy"]
    response.headers.update(FRAME_HEADERS)
    return response
