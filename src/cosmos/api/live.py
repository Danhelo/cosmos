"""The live feed (spec 15 §4.7): `GET /api/live`, the Server-Sent Events that say a stream moved, and
`GET /api/live/{kind}/{key}`, a stream's events after a cursor.

The event stream carries only stream names and numbers, never a payload: a client reads the events through
the read endpoint, which applies the kind's access rule and the veil (`live_stream.may_read`). The pump that
feeds the event stream is `cosmos.live_stream`, started by the app's lifespan.
"""

from __future__ import annotations

from typing import Annotated

import anyio
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from cosmos import live_stream
from cosmos.api.deps import CallerDep, DbSession
from cosmos.auth import SESSION_COOKIE, get_settings, optional_auth, unsign
from cosmos.models import LiveEvent, LiveStream
from cosmos.projects import load_caller

router = APIRouter(tags=["live"])


@router.get("/api/live")
async def live(request: Request) -> StreamingResponse:
    """Server-Sent Events for one to three scopes (`project`, `run`, `sample`, `study`, `ask`): `hello` at
    once, then `moved` (`{stream: "<kind>:<key>", seq}`) when a stream in the scopes reaches a new head, a
    `heartbeat` every 25 s and `closed` when the session ended, access was lost or the member opened more than
    `CONNECTIONS_PER_USER` (8; their oldest closes); the stream ends after 10 minutes. A browser session only
    (no tokens, no share links); 404 a scope the caller cannot open; 503 when live updates are off. Opening it
    holds no database connection."""
    settings = get_settings(request)
    pump: live_stream.Pump | None = getattr(request.app.state, "live_pump", None)
    if not settings.live or pump is None:
        raise HTTPException(503, "live updates are off")
    scopes = live_stream.parse_scopes(request.query_params.multi_items())
    session_id = unsign(settings, "session", request.cookies.get(SESSION_COOKIE))
    sessions = request.app.state.sessionmaker

    def authorize() -> live_stream.Access:
        with sessions() as db:
            ctx = optional_auth(request, db, settings)
            if ctx is None:
                raise HTTPException(401, "not authenticated")
            if ctx.via != "session" or session_id is None:
                raise HTTPException(403, "the live stream takes a browser session")
            return live_stream.access_for(db, load_caller(db, settings, ctx.user), scopes)

    access = await anyio.to_thread.run_sync(authorize)
    connection = live_stream.Connection(access)

    def recheck() -> tuple[live_stream.Access | None, str]:
        assert session_id is not None
        with sessions() as db:
            return live_stream.still_open(db, settings, session_id, scopes, connection.access.seen)

    return StreamingResponse(
        live_stream.events(pump, connection, lambda: anyio.to_thread.run_sync(recheck)),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/live/{kind}/{key:path}")
def read_stream(
    kind: str,
    key: str,
    caller: CallerDep,
    db: DbSession,
    after: Annotated[int, Query(ge=0, le=2**63 - 1)] = 0,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> dict:
    """A stream's events after `after`, oldest first: `{stream: {kind, key, seq}, events: [{seq, at, data}],
    reset}`. `reset` is true when events after the cursor were swept (the client reloads what it shows). 404
    for a stream the caller may not read, that does not exist, or whose kind is not registered. A project's
    stream (keyed by the project's id) may be named by the slug of a project the caller is a member of, as
    `/api/live` names it to them."""
    if "\x00" in kind or "\x00" in key:  # names no stream, and a Postgres text value cannot hold it
        raise HTTPException(404, "stream not found")
    stored = key
    if kind == "project" and (opened := caller.find(key)) is not None:
        stored = str(opened.project.id)
    stream = db.scalar(select(LiveStream).where(LiveStream.kind == kind, LiveStream.key == stored))
    if stream is None or not live_stream.may_read(db, caller, stream):
        raise HTTPException(404, "stream not found")
    rows = db.scalars(
        select(LiveEvent)
        .where(LiveEvent.stream_id == stream.id, LiveEvent.seq > after, LiveEvent.seq <= stream.seq)
        .order_by(LiveEvent.seq)
        .limit(limit)
    )
    return {
        "stream": {"kind": stream.kind, "key": key, "seq": stream.seq},
        "events": [{"seq": e.seq, "at": e.created_at, "data": e.data} for e in rows],
        "reset": after < stream.floor,
    }
