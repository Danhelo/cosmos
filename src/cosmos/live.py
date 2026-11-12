"""The live feed's write side (spec 15 §4.7): named streams of small JSON events, numbered 1, 2, 3, … in each.

A stream is named by `kind` and `key`. Kinds are an open set: a feature registers its kind at import with
`register_kind` (its access check, its largest event and how long its events are kept), with no migration.
`emit` appends a batch of events to a stream in the caller's transaction, as its last statement before the
commit: the stream row it updates stays locked until then, so two writers of one stream commit in `seq` order
and a reader comparing heads never misses an event. Every batch is scanned for secrets first, whoever writes
it; a hit refuses the whole batch (`Refused`) and nothing is written. Payloads are opaque here: the reader of
each kind gives them meaning. The read side (the pump, `/api/live`) is `cosmos.live_stream`.

`sweep`, run hourly by the worker, deletes each kind's events older than its `keep` and raises the stream's
`floor` to the highest `seq` it deleted, so a reader that asks for events below it knows to reload.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from fastapi import HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.models import LiveEvent, LiveStream
from cosmos.scan import scan_text

STREAM_IDLE = timedelta(days=1)
"""A stream row with no events left is deleted once it has not moved for this long."""


class Refused(HTTPException):
    """A batch `emit` would not write: an unknown kind, an event over the kind's size, a secret (named by its
    pattern, never the match) or bad writer seqs. Raised inside a request, it is answered 422 with its
    detail."""

    def __init__(self, detail: str) -> None:
        super().__init__(422, detail)

    def __str__(self) -> str:
        return self.detail


@dataclass(frozen=True)
class Kind:
    name: str
    readable: Callable[[Session, Any, LiveStream], bool]
    """`readable(db, caller, stream)`: whether the caller may read the stream."""
    max_event_bytes: int = 4096
    keep: timedelta = timedelta(hours=1)


@dataclass(frozen=True)
class Scope:
    """What a stream belongs to; the pump routes it to the connections of these scopes."""

    project_id: int
    run_id: int | None = None
    sample_id: int | None = None
    study_id: int | None = None
    ask_id: int | None = None
    private_user_id: int | None = None


KINDS: dict[str, Kind] = {}


def register_kind(
    name: str,
    *,
    readable: Callable[[Session, Any, LiveStream], bool],
    max_event_bytes: int = 4096,
    keep: timedelta = timedelta(hours=1),
) -> Kind:
    """Add a kind of stream (at import; registering a name again replaces it)."""
    kind = Kind(name, readable, max_event_bytes, keep)
    KINDS[name] = kind
    return kind


def _encoded(kind: Kind, events: Sequence[Any]) -> None:
    for event in events:
        text = json.dumps(event, ensure_ascii=False, separators=(",", ":"), default=str)
        if len(text.encode()) > kind.max_event_bytes:
            raise Refused(f"an event of kind {kind.name} is over {kind.max_event_bytes} bytes")
        if (label := scan_text(text)) is not None:
            raise Refused(f"an event contains a secret matching pattern {label}")


def emit(
    db: Session,
    kind: str,
    key: str,
    events: Sequence[Any],
    *,
    scope: Scope,
    writer: str = "server",
    seqs: Sequence[int] | None = None,
) -> int:
    """Append `events` to the stream `kind`/`key` and return its new head. With `seqs` (a writer that numbers
    its own events), events already stored are skipped, so a retried batch is safe, and the head is the
    largest `seq` stored without a gap. Flushes; the caller commits (or rolls back, and nothing was sent)."""
    found = KINDS.get(kind)
    if found is None:
        raise Refused(f"unknown kind of live stream {kind!r}")
    _encoded(found, events)
    if seqs is not None and (
        len(seqs) != len(events) or len(set(seqs)) != len(seqs) or any(s < 1 for s in seqs)
    ):
        raise Refused("seqs must be distinct numbers from 1, one per event")
    table = LiveStream.__table__
    n = len(events) if seqs is None else 0
    stmt = insert(LiveStream).values(
        kind=kind,
        key=key,
        project_id=scope.project_id,
        run_id=scope.run_id,
        sample_id=scope.sample_id,
        study_id=scope.study_id,
        ask_id=scope.ask_id,
        private_user_id=scope.private_user_id,
        seq=n,
        updated_at=func.clock_timestamp(),
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=["kind", "key"],
        set_={"seq": table.c.seq + n, "updated_at": func.clock_timestamp()},
    ).returning(table.c.id, table.c.seq)
    stream_id, head = db.execute(stmt).one()
    if not events:
        return head
    if seqs is None:
        rows = [
            {"stream_id": stream_id, "seq": head - n + 1 + i, "writer": writer, "data": event}
            for i, event in enumerate(events)
        ]
        db.execute(insert(LiveEvent), rows)
        db.flush()
        return head
    rows = [
        {"stream_id": stream_id, "seq": seq, "writer": writer, "data": event}
        for seq, event in zip(seqs, events, strict=True)
    ]
    db.execute(insert(LiveEvent).on_conflict_do_nothing(index_elements=["stream_id", "seq"]), rows)
    stored = db.scalars(
        select(LiveEvent.seq)
        .where(LiveEvent.stream_id == stream_id, LiveEvent.seq > head)
        .order_by(LiveEvent.seq)
    )
    for seq in stored:
        if seq != head + 1:
            break
        head = seq
    db.execute(update(LiveStream).where(LiveStream.id == stream_id).values(seq=head))
    db.flush()
    return head


def sweep(db: Session, now: datetime) -> int:
    """Delete each registered kind's events older than its `keep`, raising each stream's `floor` to the
    highest `seq` deleted; then delete stream rows with no events that have not moved for a day. Returns the
    number of events deleted. Flushes; the caller commits."""
    deleted = 0
    for kind in list(KINDS.values()):
        gone = db.execute(
            delete(LiveEvent)
            .where(
                LiveEvent.stream_id.in_(select(LiveStream.id).where(LiveStream.kind == kind.name)),
                LiveEvent.created_at < now - kind.keep,
            )
            .returning(LiveEvent.stream_id, LiveEvent.seq)
            .execution_options(synchronize_session=False)
        ).all()
        deleted += len(gone)
        floors: dict[int, int] = {}
        for stream_id, seq in gone:
            floors[stream_id] = max(seq, floors.get(stream_id, 0))
        for stream_id, floor in floors.items():
            db.execute(
                update(LiveStream)
                .where(LiveStream.id == stream_id)
                .values(floor=func.greatest(LiveStream.floor, floor))
                .execution_options(synchronize_session=False)
            )
    db.execute(
        delete(LiveStream)
        .where(
            LiveStream.updated_at < now - STREAM_IDLE,
            ~select(LiveEvent.seq).where(LiveEvent.stream_id == LiveStream.id).exists(),
        )
        .execution_options(synchronize_session=False)
    )
    db.flush()
    return deleted
