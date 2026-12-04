"""Request body limits: a body over its route's limit is refused with 413 before it is read or parsed.

FastAPI reads and parses a JSON body before it resolves a route's dependencies, authentication included, so
without a limit anyone could make the server hold an arbitrarily large body. `BodyLimit` checks the declared
`Content-Length` first, then counts the bytes as the route reads them, so a chunked body without a length is
cut off at the same point.

Most requests are small JSON and get `COSMOS_MAX_REQUEST_MB`. A few routes take more (`LARGE_ROUTES`), and a
blob's PUT is bounded by its handler instead, at the size the upload announced, and a live run's batch of events
at 4 MB (`UNBOUNDED_ROUTES`).
"""

from __future__ import annotations

import json
import re

from fastapi import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from cosmos.github_app.webhooks import MAX_PAYLOAD_BYTES as WEBHOOK_BYTES

MB = 1024 * 1024

UNBOUNDED_ROUTES = (
    # Streamed to disk by the handler, which refuses more than the announced size (itself checked against
    # COSMOS_MAX_LOG_MB and the project's quota).
    (("PUT",), re.compile(r"^/api/uploads/[^/]+/blobs/[^/]+$")),
    # Read by the handler, at most 16 KB, refused with the error OAuth clients expect (RFC 7591).
    (("POST",), re.compile(r"^/oauth/register$")),
    # A live run's batch of events: read by the handler, at most 4 MB of gzip, refused with the error the
    # Inspect plugin's sender reads (`cosmos.api.live_runs.MAX_BODY_BYTES`, spec 21 §3.2).
    (("POST",), re.compile(r"^/api/live-runs/[^/]+/events$")),
)
"""Routes that bound their own body as they read it."""

LARGE_ROUTES = (
    # The upload's manifest and file list: up to 50,000 entries.
    (("POST",), re.compile(r"^/api/uploads$"), 32 * MB),
    # Up to 5,000 annotation records.
    (("POST",), re.compile(r"^/api/runs/[^/]+/annotations$"), 16 * MB),
    # A bug report with its screenshot (5 MB of PNG, sent as base64).
    (("POST",), re.compile(r"^/api/feedback$"), 8 * MB),
    # GitHub's own limit for a webhook delivery.
    (("POST",), re.compile(r"^/api/github/webhook$"), WEBHOOK_BYTES),
    # Up to 1,000 samples of a live run, the first of each log with its eval header (up to 64 KB each).
    (("POST",), re.compile(r"^/api/live-runs/[^/]+/samples$"), 16 * MB),
)
"""Routes allowed more than the default; COSMOS_MAX_REQUEST_MB raises them too when it is larger."""


def route_limit(method: str, path: str, default: int) -> int | None:
    """The most bytes a request to `path` may send; None when the route bounds its body itself."""
    for methods, pattern in UNBOUNDED_ROUTES:
        if method in methods and pattern.match(path):
            return None
    for methods, pattern, limit in LARGE_ROUTES:
        if method in methods and pattern.match(path):
            return max(limit, default)
    return default


class BodyTooLarge(HTTPException):
    def __init__(self, limit: int) -> None:
        super().__init__(413, f"the request body is larger than {_size(limit)}")


def _size(limit: int) -> str:
    return f"{limit // MB} MB" if limit % MB == 0 else f"{limit // 1024} KB"


class BodyLimit:
    """Refuses a request whose body is over `route_limit`: at once when its Content-Length says so, else as
    soon as the route has read that many bytes."""

    def __init__(self, app: ASGIApp, default_bytes: int) -> None:
        self.app = app
        self.default_bytes = default_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = route_limit(scope["method"], scope["path"], self.default_bytes)
        if limit is None:
            await self.app(scope, receive, send)
            return
        declared = _content_length(scope)
        if declared is not None and declared > limit:
            await _refuse(send, limit)
            return

        received = 0
        started = False

        async def counting_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise BodyTooLarge(limit)
            return message

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, tracking_send)
        except BodyTooLarge:
            # The routes' exception handler answers it; this is for a reader outside that (none today).
            if started:
                raise
            await _refuse(send, limit)


def _content_length(scope: Scope) -> int | None:
    for name, value in scope.get("headers", []):
        if name == b"content-length":
            return int(value) if value.isdigit() else None
    return None


async def _refuse(send: Send, limit: int) -> None:
    body = json.dumps({"detail": BodyTooLarge(limit).detail}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": 413,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"connection", b"close"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
