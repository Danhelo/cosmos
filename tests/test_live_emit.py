"""The live feed's write side (spec 15 §4.7): `cosmos.live.emit` numbers each stream's events without gaps,
deduplicates a writer's retried batch, scans every batch for secrets and refuses what it cannot write;
`live.sweep` deletes old events by their kind's `keep` and raises the stream's floor."""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from cosmos import live
from cosmos import threads as _threads  # noqa: F401  (registers the kinds `thread` and `project`)
from cosmos.auth import utcnow
from cosmos.models import LiveEvent, LiveStream

SCOPE = live.Scope(1)
FAKE_KEY = "sk-ant-" + "fake" * 6


def stream(db: Session, kind: str, key: str) -> LiveStream | None:
    return db.scalar(select(LiveStream).where(LiveStream.kind == kind, LiveStream.key == key))


def seqs(db: Session, kind: str, key: str) -> list[tuple[int, str, dict]]:
    found = stream(db, kind, key)
    if found is None:
        return []
    return [
        (e.seq, e.writer, e.data)
        for e in db.scalars(select(LiveEvent).where(LiveEvent.stream_id == found.id).order_by(LiveEvent.seq))
    ]


@pytest.fixture
def test_kind(monkeypatch: pytest.MonkeyPatch) -> live.Kind:
    """A kind a later feature registers, with its own size and lifetime."""
    monkeypatch.setattr(live, "KINDS", dict(live.KINDS))  # the registry as it was, after the test
    return live.register_kind(
        "test", readable=lambda db, caller, s: True, max_event_bytes=64, keep=timedelta(minutes=10)
    )


def test_emit_numbers_each_stream_without_gaps(db: Session):
    assert (
        live.emit(db, "thread", "run:abc", [{"type": "comment", "id": 1, "action": "posted"}], scope=SCOPE)
        == 1
    )
    assert (
        live.emit(db, "thread", "run:abc", [{"type": "state", "status": "resolved"}, {"n": 3}], scope=SCOPE)
        == 3
    )
    assert live.emit(db, "thread", "run:other", [{"n": 1}], scope=live.Scope(1, run_id=7)) == 1
    db.commit()
    assert [s for s, _, _ in seqs(db, "thread", "run:abc")] == [1, 2, 3]
    assert seqs(db, "thread", "run:abc")[0] == (1, "server", {"type": "comment", "id": 1, "action": "posted"})
    other = stream(db, "thread", "run:other")
    assert other is not None and other.seq == 1 and other.run_id == 7 and other.floor == 0


def test_writer_seqs_make_a_retried_batch_safe(db: Session, test_kind: live.Kind):
    events = [{"n": 1}, {"n": 2}]
    assert live.emit(db, "test", "k", events, scope=SCOPE, writer="tok", seqs=[1, 2]) == 2
    assert live.emit(db, "test", "k", events, scope=SCOPE, writer="tok", seqs=[1, 2]) == 2
    # a batch past a gap is stored, but the head waits for the gap to fill
    assert live.emit(db, "test", "k", [{"n": 4}], scope=SCOPE, writer="tok", seqs=[4]) == 2
    assert live.emit(db, "test", "k", [{"n": 3}], scope=SCOPE, writer="tok", seqs=[3]) == 4
    db.commit()
    assert [(s, w) for s, w, _ in seqs(db, "test", "k")] == [(1, "tok"), (2, "tok"), (3, "tok"), (4, "tok")]
    with pytest.raises(live.Refused):
        live.emit(db, "test", "k", [{"n": 5}], scope=SCOPE, seqs=[0])
    with pytest.raises(live.Refused):
        live.emit(db, "test", "k", [{"n": 5}, {"n": 6}], scope=SCOPE, seqs=[5, 5])


def test_every_batch_is_scanned_and_a_secret_refuses_all_of_it(db: Session, test_kind: live.Kind):
    for kind in ("thread", "test"):  # a server batch too
        with pytest.raises(live.Refused) as refused:
            live.emit(db, kind, "s", [{"ok": 1}, {"label": f"key {FAKE_KEY}"}], scope=SCOPE)
        assert "sk-ant-" in str(refused.value) and FAKE_KEY not in str(refused.value)
        assert refused.value.status_code == 422 and refused.value.detail == str(refused.value)
    db.commit()
    assert db.scalar(select(func.count()).select_from(LiveStream)) == 0
    assert db.scalar(select(func.count()).select_from(LiveEvent)) == 0


def test_an_unknown_kind_and_an_event_over_its_size_are_refused(db: Session, test_kind: live.Kind):
    with pytest.raises(live.Refused, match="unknown kind"):
        live.emit(db, "nope", "k", [{"n": 1}], scope=SCOPE)
    with pytest.raises(live.Refused, match="over 64 bytes"):
        live.emit(db, "test", "k", [{"text": "x" * 64}], scope=SCOPE)
    with pytest.raises(live.Refused, match="over 4096 bytes"):
        live.emit(db, "thread", "run:abc", [{"text": "x" * 4100}], scope=SCOPE)
    assert live.emit(db, "test", "k", [{"text": "x" * 40}], scope=SCOPE) == 1


def test_an_emit_rolled_back_leaves_nothing(db: Session):
    live.emit(db, "thread", "run:abc", [{"n": 1}], scope=SCOPE)
    db.rollback()
    assert db.scalar(select(func.count()).select_from(LiveStream)) == 0
    assert db.scalar(select(func.count()).select_from(LiveEvent)) == 0


def test_the_sweep_follows_each_kinds_keep_and_raises_the_floor(db: Session, test_kind: live.Kind):
    now = utcnow()
    live.emit(db, "test", "k", [{"n": 1}, {"n": 2}, {"n": 3}], scope=SCOPE)
    live.emit(db, "thread", "run:abc", [{"n": 1}, {"n": 2}], scope=SCOPE)
    db.commit()
    test_stream, thread_stream = stream(db, "test", "k"), stream(db, "thread", "run:abc")
    assert test_stream is not None and thread_stream is not None
    # 20 minutes old: past the test kind's keep (10 minutes), not the thread kind's (an hour)
    old = now - timedelta(minutes=20)
    db.execute(update(LiveEvent).where(LiveEvent.seq <= 2).values(created_at=old))
    db.commit()
    assert live.sweep(db, now) == 2
    db.commit()
    db.expire_all()
    assert [s for s, _, _ in seqs(db, "test", "k")] == [3]
    assert test_stream.floor == 2 and test_stream.seq == 3
    assert [s for s, _, _ in seqs(db, "thread", "run:abc")] == [1, 2] and thread_stream.floor == 0
    # two hours on, every event is gone; an empty stream row stays until it has been still for a day
    assert live.sweep(db, now + timedelta(hours=2)) == 3
    db.commit()
    db.expire_all()
    assert thread_stream.floor == 2 and stream(db, "test", "k") is not None
    live.sweep(db, now + timedelta(days=2))
    db.commit()
    assert db.scalar(select(func.count()).select_from(LiveStream)) == 0
