"""The live feed's read side (spec 15 §4.7): the pump, the connections of `/api/live` and their routing.

The SSE endpoint only says "stream X moved to sequence N"; a client reads the events themselves through
`GET /api/live/{kind}/{key}`, which checks the kind's access rule (`may_read`). Nothing here reads a payload.

One pump runs per server process (started by the app's lifespan). Twice a second it reads the heads of the
streams that moved since its previous poll (with a 60 s overlap) and compares each with the last head it
sent: a stream's seqs commit in order (`emit` holds the stream row until commit), so comparing heads never
misses an event, and the overlap re-reads a row whose transaction committed late. A higher head goes to the
connections whose scopes the stream reaches (`reaches`). Database load is one indexed query per process per
poll, whatever the number of viewers; an idle connection holds no database connection and no thread.

A connection's access (`Access`) is worked out when it opens and again at each heartbeat: the projects,
runs, samples, studies and asks of its scopes, and the studies whose conclusions its member has seen. A
stream with a `study_id` reaches nobody who has not seen that study (§4.12); a stream with a
`private_user_id` reaches only that user; an ask's streams reach only an `ask` scope of their asker. Kinds
registered later route by the same scope columns.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import logging
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import anyio
from fastapi import FastAPI, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from cosmos import live
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Ask, Claim, ClaimReview, LiveStream, Run, Study, StudyReveal, User, WebSession
from cosmos.projects import Caller, load_caller

log = logging.getLogger(__name__)

POLL_SECONDS = 0.5
OVERLAP = timedelta(seconds=60)
"""Each poll re-reads the streams that moved this long before the previous poll started."""
HEARTBEAT_SECONDS = 25
STREAM_SECONDS = 600
"""A connection ends after this long; the browser reconnects and access is checked again."""
QUEUE_LIMIT = 500
"""Streams waiting to be sent on one connection; past that it closes ("too far behind")."""
CONNECTIONS_PER_USER = 8
"""Open connections of one member in one process; one more closes their oldest ("opened elsewhere")."""
HEADS_KEPT = 100_000
"""The pump remembers the last head it sent of this many streams (least recently moved forgotten first)."""
SCOPES = ("project", "run", "sample", "study", "ask")
MAX_SCOPES = 3
RETRY_MS = 3000


@dataclass(frozen=True)
class Head:
    """One stream's row as the pump reads it: its name, scope columns and head."""

    id: int
    kind: str
    key: str
    project_id: int
    run_id: int | None
    sample_id: int | None
    study_id: int | None
    ask_id: int | None
    private_user_id: int | None
    seq: int

    @property
    def name(self) -> str:
        return f"{self.kind}:{self.key}"


@dataclass(frozen=True)
class Access:
    """What one connection may hear: its member, its scopes by kind and the studies the member has seen."""

    user_id: int
    projects: frozenset[int] = frozenset()
    """Projects of the scopes (any stream outside them reaches nothing)."""
    project_scopes: frozenset[int] = frozenset()
    runs: frozenset[int] = frozenset()
    samples: frozenset[int] = frozenset()
    studies: frozenset[int] = frozenset()
    asks: frozenset[int] = frozenset()
    seen: frozenset[int] = frozenset()
    """Studies of those projects whose conclusions the member has seen."""
    slugs: dict[int, str] = field(default_factory=dict)
    """The slugs of the project scopes, by id: a `project` stream is sent as `project:<slug>` (`name_for`)."""


def reaches(head: Head, access: Access) -> bool:
    """Whether a stream reaches a connection (§4.7 "Which streams reach which scope")."""
    if head.project_id not in access.projects:
        return False
    if head.private_user_id is not None and head.private_user_id != access.user_id:
        return False
    if head.study_id is not None and head.study_id not in access.seen:
        return False
    if head.ask_id is not None:
        return head.ask_id in access.asks
    if head.run_id is not None and head.run_id in access.runs:
        return True
    if head.sample_id is not None and head.sample_id in access.samples:
        return True
    if head.study_id is not None and head.study_id in access.studies:
        return True
    bound = head.run_id is not None or head.sample_id is not None or head.study_id is not None
    return not bound and head.project_id in access.project_scopes


def name_for(head: Head, access: Access) -> str:
    """The stream's name as a connection hears it: a project's stream by the slug the browser knows it by (its
    key is the project's id), any other by `<kind>:<key>`."""
    if head.kind == "project" and head.project_id in access.slugs:
        return f"project:{access.slugs[head.project_id]}"
    return head.name


def parse_scopes(items: Iterable[tuple[str, str]]) -> list[tuple[str, str]]:
    """The scopes of a query string: one to three of `SCOPES` (400 otherwise); other parameters are ignored."""
    scopes = [(name, value) for name, value in items if name in SCOPES]
    if not 1 <= len(scopes) <= MAX_SCOPES:
        raise HTTPException(400, f"pass one to {MAX_SCOPES} scopes from {', '.join(SCOPES)}")
    return scopes


def _number(value: str, what: str) -> int:
    # ids are bigints: a longer number cannot name one (and would overflow the query)
    if not value.isascii() or not value.isdigit() or len(value) > 18:
        raise HTTPException(404, f"{what} not found")
    return int(value)


def access_for(
    db: Session, caller: Caller, scopes: list[tuple[str, str]], seen: frozenset[int] = frozenset()
) -> Access:
    """The access of a connection with these scopes: 404 for a scope the caller cannot open, as its own
    endpoint answers. `seen`: studies the connection already knows the member has seen (asked again only for
    the others: until the connection ends, a study once seen stays seen)."""
    from cosmos.api.shapes import get_run, get_sample
    from cosmos.api.studies import get_study

    user = caller.user
    if user is None or caller.share is not None:
        raise HTTPException(404, "not found")
    found: dict[str, set[int]] = {name: set() for name in SCOPES}
    projects: set[int] = set()
    slugs: dict[int, str] = {}
    for name, value in scopes:
        if "\x00" in value:  # names nothing, and a Postgres text value cannot hold it
            raise HTTPException(404, "not found")
        if name == "project":
            project = caller.project(value)
            found[name].add(project.id)
            projects.add(project.id)
            slugs[project.id] = project.slug
        elif name == "run":
            run = get_run(db, value, caller)
            found[name].add(run.id)
            projects.add(run.project_id)
        elif name == "sample":
            sample, run = get_sample(db, _number(value, "sample"), caller)
            found[name].add(sample.id)
            projects.add(run.project_id)
        elif name == "study":
            study = get_study(db, value, caller)
            found[name].add(study.id)
            projects.add(study.project_id)
        else:
            ask = db.get(Ask, _number(value, "ask"))
            # an ask is its asker's alone: 404 to everyone else, admins included (§4.11)
            if ask is None or ask.user_id != user.id or not caller.can(ask.project_id):
                raise HTTPException(404, "ask not found")
            found[name].add(ask.id)
            projects.add(ask.project_id)
    ids = set(db.scalars(select(Study.id).where(Study.project_id.in_(projects)))) if projects else set()
    return Access(
        user_id=user.id,
        projects=frozenset(projects),
        project_scopes=frozenset(found["project"]),
        runs=frozenset(found["run"]),
        samples=frozenset(found["sample"]),
        studies=frozenset(found["study"]),
        asks=frozenset(found["ask"]),
        seen=frozenset((ids & seen) | seen_studies(db, user.id, ids - seen)),
        slugs=slugs,
    )


def seen_studies(db: Session, user_id: int, study_ids: Iterable[int]) -> set[int]:
    """The studies of `study_ids` the member has seen, as `studies.has_seen` answers each, in three queries
    whatever their number: the member's reveals; each study's claim count against the member's answered count;
    and, for a study without claims, its audit runs' few columns that pick the current one (`current_audit`)
    and say whether its claims were read."""
    wanted = set(study_ids)
    if not wanted:
        return set()
    seen = set(
        db.scalars(
            select(StudyReveal.study_id).where(
                StudyReveal.user_id == user_id, StudyReveal.study_id.in_(wanted)
            )
        )
    )
    rest = wanted - seen
    if not rest:
        return seen
    answered = (
        select(ClaimReview.claim_id)
        .where(ClaimReview.user_id == user_id)
        .distinct()
        .subquery()
    )
    counts = db.execute(
        select(Claim.study_id, func.count(Claim.id), func.count(answered.c.claim_id))
        .outerjoin(answered, answered.c.claim_id == Claim.id)
        .where(Claim.study_id.in_(rest))
        .group_by(Claim.study_id)
    ).all()
    seen |= {study for study, claims, done in counts if done == claims}
    claimless = rest - {study for study, _, _ in counts}
    if not claimless:
        return seen
    audits = db.execute(
        select(Run.study_id, Run.ready_at, Run.id, Run.summary["study"]["warnings"]["claims"]).where(
            Run.study_id.in_(claimless),
            Run.study_role == "audit",
            Run.status == "ready",
            Run.deleted_at.is_(None),
        )
    ).all()
    current: dict[int, tuple[Any, ...]] = {}
    for study, ready_at, run_id, warned in audits:
        key = (ready_at or datetime.min.replace(tzinfo=UTC), run_id)
        if study not in current or key > current[study][0]:
            current[study] = (key, warned)
    return seen | {study for study, (_, warned) in current.items() if not warned}


def still_open(
    db: Session,
    settings: Settings,
    session_id: str,
    scopes: list[tuple[str, str]],
    seen: frozenset[int] = frozenset(),
) -> tuple[Access | None, str]:
    """A connection's access again (at each heartbeat): None and the reason when its session ended or a scope
    is out of reach now. `seen` is what the connection's access already had."""
    web_session = db.get(WebSession, session_id)
    if web_session is None or web_session.expires_at <= utcnow():
        return None, "the session ended"
    user = db.get(User, web_session.user_id)
    if user is None or user.disabled:
        return None, "the session ended"
    try:
        return access_for(db, load_caller(db, settings, user), scopes, seen), ""
    except HTTPException:
        return None, "access was lost"


def may_read(db: Session, caller: Caller, stream: LiveStream) -> bool:
    """Whether the caller may read a stream's events: its kind is registered, the caller is a member of its
    project, a private stream is theirs, and the kind's own rule (with the veil) lets them."""
    kind = live.KINDS.get(stream.kind)
    if kind is None or caller.user is None or caller.share is not None:
        return False
    if not caller.can(stream.project_id):
        return False
    if stream.private_user_id is not None and stream.private_user_id != caller.user.id:
        return False
    return bool(kind.readable(db, caller, stream))


# --- connections and the pump -----------------------------------------------------------------


@dataclass(eq=False)
class Connection:
    """One open `/api/live`: the streams that moved since it last sent, by name (a stream that moves again
    before it is sent only raises its seq)."""

    access: Access
    pending: OrderedDict[str, int] = field(default_factory=OrderedDict)
    overflow: bool = False
    closing: str | None = None
    """Why the pump closed it (`close`), sent as `closed`."""
    opened: int = 0
    """When the pump added it, as a count (the oldest has the smallest)."""
    wake: asyncio.Event = field(default_factory=asyncio.Event)

    def push(self, name: str, seq: int) -> None:
        if self.overflow:
            return
        if name not in self.pending and len(self.pending) >= QUEUE_LIMIT:
            self.overflow = True
            self.pending.clear()
        else:
            self.pending[name] = max(seq, self.pending.get(name, 0))
        self.wake.set()

    def close(self, reason: str) -> None:
        self.closing = reason
        self.wake.set()

    def take(self) -> list[tuple[str, int]]:
        moved = list(self.pending.items())
        self.pending.clear()
        self.wake.clear()
        return moved


class Pump:
    """Reads the heads of moved streams and tells the connections they reach."""

    def __init__(self, sessions: sessionmaker[Session]) -> None:
        self.sessions = sessions
        self.connections: set[Connection] = set()
        self.heads: OrderedDict[int, int] = OrderedDict()
        self.since: datetime | None = None
        self.count = itertools.count(1)

    def add(self, connection: Connection) -> None:
        """Adds a connection; past `CONNECTIONS_PER_USER` of its member, their oldest is closed."""
        user_id = connection.access.user_id
        mine = sorted((c for c in self.connections if c.access.user_id == user_id), key=lambda c: c.opened)
        for oldest in mine[: max(0, len(mine) - CONNECTIONS_PER_USER + 1)]:
            self.connections.discard(oldest)
            oldest.close("opened elsewhere")
        connection.opened = next(self.count)
        self.connections.add(connection)

    def remove(self, connection: Connection) -> None:
        self.connections.discard(connection)

    def read(self) -> list[Head]:
        """The streams that moved since the previous poll started, less the overlap (blocking: run it in a
        thread)."""
        table = LiveStream.__table__.c
        with self.sessions() as db:
            started = db.scalar(select(func.clock_timestamp()))
            since = self.since if self.since is not None else started - OVERLAP
            rows = db.execute(
                select(
                    table.id,
                    table.kind,
                    table.key,
                    table.project_id,
                    table.run_id,
                    table.sample_id,
                    table.study_id,
                    table.ask_id,
                    table.private_user_id,
                    table.seq,
                ).where(table.updated_at > since)
            ).all()
        self.since = started - OVERLAP
        return [Head(*row) for row in rows]

    def route(self, heads: Iterable[Head]) -> int:
        """Send each stream whose head is new to the connections it reaches; returns how many moved."""
        moved = 0
        for head in heads:
            last = self.heads.get(head.id)
            if last is not None:
                self.heads.move_to_end(head.id)
                if head.seq <= last:
                    continue
            self.heads[head.id] = head.seq
            if len(self.heads) > HEADS_KEPT:
                self.heads.popitem(last=False)
            if head.seq == 0:
                continue
            moved += 1
            for connection in self.connections:
                if reaches(head, connection.access):
                    connection.push(name_for(head, connection.access), head.seq)
        return moved

    async def run(self) -> None:
        while True:
            try:
                self.route(await anyio.to_thread.run_sync(self.read))
            except Exception:  # a database hiccup must not stop live updates for the process
                log.exception("the live stream's pump could not read the streams")
            await anyio.sleep(POLL_SECONDS)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Starts the process's pump with the app (when `COSMOS_LIVE` is on) and stops it with the app."""
    settings: Settings = app.state.settings
    if not settings.live:
        app.state.live_pump = None
        yield
        return
    pump = Pump(app.state.sessionmaker)
    app.state.live_pump = pump
    task = asyncio.create_task(pump.run())
    try:
        yield
    finally:
        if getattr(app.state, "live_pump", None) is pump:
            app.state.live_pump = None
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


# --- the event stream ---------------------------------------------------------------------------


def sse(kind: str, data: Any) -> str:
    return f"event: {kind}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


async def events(
    pump: Pump, connection: Connection, recheck: Callable[[], Awaitable[tuple[Access | None, str]]]
) -> AsyncIterator[str]:
    """One connection's events: `retry`, `hello` at once, then `moved` as streams move, a `heartbeat` every
    25 s (when access is checked again; `closed` if it was lost), and the end after 10 minutes. No `id:`
    lines: after `hello` the client reloads what it shows."""
    pump.add(connection)
    try:
        yield f"retry: {RETRY_MS}\n\n"
        yield sse("hello", {"at": int(time.time())})
        started = beat = time.monotonic()
        while True:
            now = time.monotonic()
            left = STREAM_SECONDS - (now - started)
            if left <= 0:
                return
            with anyio.move_on_after(max(0.0, min(left, HEARTBEAT_SECONDS - (now - beat)))):
                await connection.wake.wait()
            if connection.closing is not None:
                yield sse("closed", {"detail": connection.closing})
                return
            if connection.overflow:
                yield sse("closed", {"detail": "too far behind"})
                return
            for name, seq in connection.take():
                yield sse("moved", {"stream": name, "seq": seq})
            if time.monotonic() - beat >= HEARTBEAT_SECONDS:
                beat = time.monotonic()
                access, reason = await recheck()
                if access is None:
                    yield sse("closed", {"detail": reason})
                    return
                connection.access = access
                yield sse("heartbeat", {"at": int(time.time())})
    finally:
        pump.remove(connection)
