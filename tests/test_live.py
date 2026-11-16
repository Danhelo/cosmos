"""The live feed's read side (spec 15 §4.7): the pump sends `moved` for every new head, also when two
transactions commit out of insert order; streams reach only the connections of their scopes (private ones
their user, study-bound ones only members who have seen the study); `GET /api/live` says `hello` first,
closes when it falls too far behind or loses access and ends after 10 minutes; `GET /api/live/{kind}/{key}`
reads after a cursor with each kind's access rule."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import aclosing
from datetime import timedelta
from typing import Any

import anyio
import pytest
from conftest import bearer, begin_blind, dev_login
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, select, update
from sqlalchemy.orm import Session, sessionmaker
from test_home import T0, add_audit, add_run, add_study, answer

from cosmos import live, live_stream
from cosmos import threads as _threads  # noqa: F401  (registers the kinds `thread` and `project`)
from cosmos.config import Settings
from cosmos.models import Agent, Ask, LiveEvent, LiveStream, Run, Sample, StudyReveal, User, WebSession
from cosmos.projects import load_caller
from cosmos.studies import blind_state, blind_states, has_seen, seen_studies

Access = live_stream.Access


@pytest.fixture
def test_kind(monkeypatch: pytest.MonkeyPatch) -> live.Kind:
    """A kind a later feature registers (anyone in the project may read it)."""
    monkeypatch.setattr(live, "KINDS", dict(live.KINDS))
    return live.register_kind("test", readable=lambda db, caller, s: True)


@pytest.fixture
def pump(clean_db: Engine) -> live_stream.Pump:
    return live_stream.Pump(sessionmaker(clean_db, expire_on_commit=False))


def connect(pump: live_stream.Pump, **access: Any) -> live_stream.Connection:
    connection = live_stream.Connection(Access(user_id=access.pop("user_id", 1), **access))
    pump.add(connection)
    return connection


def poll(pump: live_stream.Pump) -> int:
    return pump.route(pump.read())


def heads(pump: live_stream.Pump, **access: Any) -> dict[str, int]:
    return dict(connect(pump, **access).take())


# --- the pump -----------------------------------------------------------------------------------


def test_two_transactions_that_commit_out_of_insert_order_both_arrive(
    clean_db: Engine, pump: live_stream.Pump, test_kind: live.Kind
):
    reader = connect(pump, projects=frozenset({1}), project_scopes=frozenset({1}))
    poll(pump)
    reader.take()
    with Session(clean_db) as x, Session(clean_db) as y:
        live.emit(x, "test", "x", [{"n": 1}], scope=live.Scope(1))  # X's transaction stays open
        live.emit(y, "test", "y", [{"n": 1}], scope=live.Scope(1))
        y.commit()
        assert poll(pump) == 1
        assert reader.take() == [("test:y", 1)]
        x.commit()  # inserted first, committed last: its row's updated_at is before the previous poll
    assert poll(pump) == 1
    assert reader.take() == [("test:x", 1)]
    assert poll(pump) == 0  # the overlap re-reads both rows, and their heads were sent already
    assert reader.take() == []


def test_two_writers_of_one_stream_commit_in_seq_order(
    clean_db: Engine, pump: live_stream.Pump, test_kind: live.Kind
):
    reader = connect(pump, projects=frozenset({1}), project_scopes=frozenset({1}))
    first = Session(clean_db)
    assert live.emit(first, "test", "k", [{"by": "first"}], scope=live.Scope(1)) == 1
    heads_seen: list[int] = []

    def second() -> None:
        with Session(clean_db) as db:
            heads_seen.append(live.emit(db, "test", "k", [{"by": "second"}], scope=live.Scope(1)))
            db.commit()

    writer = threading.Thread(target=second)
    writer.start()
    time.sleep(0.3)
    assert writer.is_alive()  # waits for the first writer's row lock
    assert poll(pump) == 0 and reader.take() == []  # nothing committed yet
    first.commit()
    first.close()
    writer.join(5)
    assert heads_seen == [2]
    assert poll(pump) == 1
    assert reader.take() == [("test:k", 2)]
    with Session(clean_db) as db:
        stream = db.scalar(select(LiveStream).where(LiveStream.kind == "test"))
        assert stream is not None
        rows = db.scalars(select(LiveEvent).where(LiveEvent.stream_id == stream.id).order_by(LiveEvent.seq))
        assert [(e.seq, e.data["by"]) for e in rows] == [(1, "first"), (2, "second")]


def test_an_emit_rolled_back_sends_nothing(clean_db: Engine, pump: live_stream.Pump, test_kind: live.Kind):
    reader = connect(pump, projects=frozenset({1}), project_scopes=frozenset({1}))
    with Session(clean_db) as db:
        live.emit(db, "test", "k", [{"n": 1}], scope=live.Scope(1))
        db.rollback()
    assert poll(pump) == 0
    assert reader.take() == []


def test_a_stream_moving_twice_before_it_is_sent_goes_once_with_its_newest_head(
    clean_db: Engine, pump: live_stream.Pump, test_kind: live.Kind
):
    reader = connect(pump, projects=frozenset({1}), project_scopes=frozenset({1}))
    for n in range(2):
        with Session(clean_db) as db:
            live.emit(db, "test", "k", [{"n": n}, {"n": n}], scope=live.Scope(1))
            db.commit()
        poll(pump)
    assert reader.take() == [("test:k", 4)]


# --- routing ------------------------------------------------------------------------------------


def head(**fields: Any) -> live_stream.Head:
    row: dict[str, Any] = {
        "id": 1,
        "kind": "thread",
        "key": "run:abc",
        "project_id": 1,
        "run_id": None,
        "sample_id": None,
        "study_id": None,
        "ask_id": None,
        "private_user_id": None,
        "seq": 1,
    }
    return live_stream.Head(**(row | fields))


def test_streams_reach_the_scopes_they_belong_to():
    one = frozenset({1})
    project = Access(user_id=7, projects=one, project_scopes=one)
    run = Access(user_id=7, projects=one, runs=frozenset({10}))
    sample = Access(user_id=7, projects=one, samples=frozenset({20}))
    study = Access(user_id=7, projects=one, studies=frozenset({30}), seen=frozenset({30}))
    ask = Access(user_id=7, projects=one, asks=frozenset({40}))
    everyone = (project, run, sample, study, ask)

    def reached(h: live_stream.Head) -> list[bool]:
        return [live_stream.reaches(h, a) for a in everyone]

    assert reached(head(kind="project", key="1")) == [True, False, False, False, False]
    assert reached(head(run_id=10)) == [False, True, False, False, False]
    assert reached(head(run_id=10, sample_id=20)) == [False, True, True, False, False]
    assert reached(head(run_id=11, sample_id=21)) == [False] * 5
    assert reached(head(study_id=30)) == [False, False, False, True, False]
    # a run scope that has not seen the run's study hears none of its study-bound streams
    assert reached(head(run_id=10, study_id=30)) == [False, False, False, True, False]
    # an ask's streams reach only an ask scope of their asker
    assert reached(head(kind="ask", key="40", ask_id=40, private_user_id=7)) == [False] * 4 + [True]
    assert reached(head(kind="ask", key="41", ask_id=41, private_user_id=7)) == [False] * 5
    # a stream of another project reaches nobody here
    assert reached(head(kind="project", key="2", project_id=2)) == [False] * 5
    # a kind registered later routes by the same columns
    assert reached(head(kind="run_live", key="abc", run_id=10)) == [False, True, False, False, False]


def test_private_streams_reach_only_their_user():
    one = frozenset({1})
    mine = Access(user_id=7, projects=one, project_scopes=one, runs=frozenset({10}))
    theirs = Access(user_id=8, projects=one, project_scopes=one, runs=frozenset({10}))
    private = head(run_id=10, private_user_id=7)
    assert live_stream.reaches(private, mine)
    assert not live_stream.reaches(private, theirs)
    assert not live_stream.reaches(head(kind="project", key="1", private_user_id=7), theirs)


def test_a_study_bound_stream_reaches_only_members_who_have_seen_the_study():
    one = frozenset({1})
    unseen = Access(user_id=7, projects=one, runs=frozenset({10}), studies=frozenset({30}))
    seen = Access(
        user_id=7, projects=one, runs=frozenset({10}), studies=frozenset({30}), seen=frozenset({30})
    )
    for bound in (head(study_id=30), head(run_id=10, study_id=30)):
        assert not live_stream.reaches(bound, unseen)
        assert live_stream.reaches(bound, seen)
    # the project stream's line about a study thread carries no study and no ids, and reaches every member
    assert live_stream.reaches(
        head(kind="project", key="1"), Access(user_id=7, projects=one, project_scopes=one)
    )


def test_the_pump_routes_each_stream_to_the_connections_it_reaches(
    clean_db: Engine, pump: live_stream.Pump, test_kind: live.Kind
):
    one = frozenset({1})
    on_run = connect(pump, projects=one, runs=frozenset({10}))
    on_project = connect(pump, projects=one, project_scopes=one)
    other_user = connect(pump, user_id=2, projects=one, runs=frozenset({10}))
    with Session(clean_db) as db:
        live.emit(db, "test", "a", [{"n": 1}], scope=live.Scope(1, run_id=10))
        live.emit(db, "test", "b", [{"n": 1}], scope=live.Scope(1))
        live.emit(db, "test", "c", [{"n": 1}], scope=live.Scope(1, run_id=10, private_user_id=1))
        db.commit()
    assert poll(pump) == 3
    assert dict(on_run.take()) == {"test:a": 1, "test:c": 1}
    assert dict(on_project.take()) == {"test:b": 1}
    assert dict(other_user.take()) == {"test:a": 1}


# --- a connection's access ----------------------------------------------------------------------


def test_access_of_each_scope_and_the_veil(
    db: Session, settings: Settings, make_user: Callable[..., User], make_project: Callable[..., Any]
):
    vera = make_user("vera", "viewer")
    otto = make_user("otto", "uploader")
    make_project("elsewhere")
    run = add_run(db)
    sample = Sample(run_id=run.id, scenario="s", condition="c", epoch=1, sample_id="1")
    db.add(sample)
    study = add_study(db, "drift")
    add_audit(db, study, claims=2)
    agent = Agent(project_id=1, handle="helper", display_name="Helper", owner_id=otto.id, runner="bridge")
    db.add(agent)
    db.flush()
    ask = Ask(
        project_id=1,
        user_id=vera.id,
        agent_id=agent.id,
        context_type="project",
        context_id="default",
        context_url="http://testserver/p/default",
    )
    db.add(ask)
    db.commit()

    def access(user: User, *scopes: tuple[str, str]) -> Access:
        return live_stream.access_for(db, load_caller(db, settings, user), list(scopes))

    found = access(vera, ("project", "default"), ("run", run.slug), ("sample", str(sample.id)))
    assert found.projects == {1} and found.project_scopes == {1}
    assert found.runs == {run.id} and found.samples == {sample.id}
    assert access(vera, ("ask", str(ask.id))).asks == {ask.id}
    assert access(vera, ("study", study.slug)).seen == {study.id}  # never started blind review
    begin_blind(db, vera.id, study.id)
    unseen = access(vera, ("study", study.slug))
    assert unseen.studies == {study.id} and unseen.seen == frozenset()
    bound = head(kind="thread", key=f"study:{study.slug}", study_id=study.id)
    assert not live_stream.reaches(bound, unseen)
    db.add(StudyReveal(study_id=study.id, user_id=vera.id, via="chose"))
    db.commit()
    seen = access(vera, ("study", study.slug))
    assert seen.seen == {study.id}
    assert live_stream.reaches(bound, seen)
    # a scope the caller cannot open is 404, as on its own endpoint; another member's ask too
    for scope in (
        ("project", "elsewhere"),
        ("run", "nope"),
        ("sample", "999999"),
        ("sample", "x"),
        ("sample", "9" * 30),  # past a bigint: 404, not a database error
        ("study", "nope"),
        ("ask", "999999"),
        ("ask", "9" * 30),
        ("project", "default\x00"),  # a NUL names nothing: 404, not a database error
        ("run", f"{run.slug}\x00"),
        ("study", f"{study.slug}\x00"),
        ("sample", f"{sample.id}\x00"),
        ("ask", f"{ask.id}\x00"),
    ):
        with pytest.raises(HTTPException) as refused:
            access(vera, scope)
        assert refused.value.status_code == 404, scope
    with pytest.raises(HTTPException) as refused:
        access(otto, ("ask", str(ask.id)))
    assert refused.value.status_code == 404


def test_access_is_lost_when_the_session_ends(
    db: Session, settings: Settings, new_client: Callable[..., TestClient]
):
    new_client("vera", "viewer")
    session = db.scalar(select(WebSession))
    assert session is not None
    access, reason = live_stream.still_open(db, settings, session.id, [("project", "default")])
    assert access is not None and access.project_scopes == {1} and reason == ""
    assert live_stream.still_open(db, settings, session.id, [("project", "nope")]) == (
        None,
        "access was lost",
    )
    db.delete(session)
    db.commit()
    assert live_stream.still_open(db, settings, session.id, [("project", "default")]) == (
        None,
        "the session ended",
    )


def test_a_heartbeat_asks_again_of_every_study(
    db: Session, settings: Settings, new_client: Callable[..., TestClient]
):
    """Seen is asked anew at each heartbeat: a member who starts blind review of a study stops hearing it."""
    new_client("vera", "viewer")
    vera = db.scalars(select(User).where(User.login == "vera")).one()
    drift, other = add_study(db, "drift"), add_study(db, "other")
    add_audit(db, drift, claims=2)
    db.commit()
    session = db.scalar(select(WebSession))
    assert session is not None
    access, _ = live_stream.still_open(db, settings, session.id, [("project", "default")])
    assert access is not None and access.seen == {drift.id, other.id}
    begin_blind(db, vera.id, drift.id)
    access, _ = live_stream.still_open(db, settings, session.id, [("project", "default")])
    assert access is not None and access.seen == {other.id}


def test_an_ask_held_from_its_asker_is_not_heard(
    db: Session, settings: Settings, make_user: Callable[..., User]
):
    """An ask about a study its asker reviews blind (spec 15 §4.12): its scope stays open, and nothing of its
    stream is sent until they have seen the study."""
    vera = make_user("vera", "viewer")
    otto = make_user("otto", "uploader")
    study = add_study(db, "drift")
    add_audit(db, study, claims=2)
    agent = Agent(project_id=1, handle="helper", display_name="Helper", owner_id=otto.id, runner="bridge")
    db.add(agent)
    db.flush()
    ask = Ask(
        project_id=1,
        user_id=vera.id,
        agent_id=agent.id,
        context_type="study",
        context_id=study.slug,
        context_url=f"/studies/{study.slug}",
    )
    db.add(ask)
    db.commit()
    moved = head(kind="ask", key=str(ask.id), ask_id=ask.id, private_user_id=vera.id)

    def access() -> Access:
        return live_stream.access_for(db, load_caller(db, settings, vera), [("ask", str(ask.id))])

    assert access().asks == {ask.id} and live_stream.reaches(moved, access())
    begin_blind(db, vera.id, study.id)
    held = access()
    assert held.asks == frozenset() and held.projects == {1}
    assert not live_stream.reaches(moved, held)
    db.add(StudyReveal(study_id=study.id, user_id=vera.id, via="chose"))
    db.commit()
    assert live_stream.reaches(moved, access())


def test_seen_studies_answers_as_has_seen_does(db: Session, new_client: Callable[..., TestClient]):
    """Every case of `has_seen`: revealed, every claim answered, some answered, none; claimless with a ready
    audit run, with one whose claims were not read, with only an older one that was, with none, with a deleted
    one; and another member's answers and reveals."""
    new_client("vera", "viewer")
    new_client("otto", "viewer")
    vera, otto = (db.scalars(select(User).where(User.login == name)).one() for name in ("vera", "otto"))
    revealed, answered, partly, unanswered = (add_study(db, n) for n in ("rv", "all", "some", "none"))
    for study in (revealed, answered, partly, unanswered):
        add_audit(db, study, claims=2)
    db.add(StudyReveal(study_id=revealed.id, user_id=vera.id, via="chose"))
    db.add(StudyReveal(study_id=unanswered.id, user_id=otto.id, via="chose"))
    db.commit()
    answer(db, vera, answered, 1, 2)
    answer(db, vera, partly, 1)
    answer(db, otto, partly, 2)
    read, unread, older, bare, deleted = (add_study(db, n) for n in ("read", "unread", "old", "bare", "del"))
    add_audit(db, read)
    add_audit(db, unread, summary={"study": {"warnings": {"claims": ["no claims.json"]}}})
    add_audit(db, older, ready_at=T0)
    add_audit(db, older, ready_at=T0 + timedelta(hours=2), summary={"study": {"warnings": {"claims": ["x"]}}})
    add_audit(db, deleted, deleted_at=T0)
    add_audit(db, deleted, status="parsing")
    studies = [revealed, answered, partly, unanswered, read, unread, older, bare, deleted]
    ids = [s.id for s in studies]
    # never started blind review: every study shows
    assert {s.id for s in studies if has_seen(db, vera.id, s)} == set(ids) == seen_studies(db, vera.id, ids)
    for study in studies:
        begin_blind(db, vera.id, study.id)
    for study in (partly, unanswered, read):
        begin_blind(db, otto.id, study.id)
    expected = {s.id for s in studies if has_seen(db, vera.id, s)}
    assert expected == {revealed.id, answered.id, read.id}
    assert seen_studies(db, vera.id, ids) == expected
    assert seen_studies(db, otto.id, ids) == {s.id for s in studies if has_seen(db, otto.id, s)}
    assert seen_studies(db, otto.id, ids) == set(ids) - {partly.id}
    for user in (vera, otto):
        assert blind_states(db, user.id, ids) == {s.id: blind_state(db, user.id, s) for s in studies}
    assert blind_states(db, otto.id, ids)[unanswered.id] == "closed"
    assert blind_states(db, otto.id, ids)[bare.id] == "none"


def test_access_asks_a_constant_number_of_queries_whatever_the_studies(
    db: Session, settings: Settings, new_client: Callable[..., TestClient]
):
    new_client("vera", "viewer")
    session = db.scalar(select(WebSession))
    assert session is not None

    def statements() -> int:
        count = [0]

        def counted(*_: Any) -> None:
            count[0] += 1

        engine = db.get_bind()
        event.listen(engine, "before_cursor_execute", counted)
        try:
            live_stream.still_open(db, settings, session.id, [("project", "default")])
        finally:
            event.remove(engine, "before_cursor_execute", counted)
        return count[0]

    vera = db.scalars(select(User).where(User.login == "vera")).one()
    for n in range(10):
        study = add_study(db, f"s{n}")
        add_audit(db, study, claims=n % 2)
        begin_blind(db, vera.id, study.id)
    few = statements()
    for n in range(30):
        study = add_study(db, f"t{n}")
        add_audit(db, study, claims=n % 2)
        begin_blind(db, vera.id, study.id)
    assert statements() == few <= 12


def test_scopes_are_one_to_three():
    assert live_stream.parse_scopes([("project", "a"), ("other", "x")]) == [("project", "a")]
    for items in ([], [("other", "x")], [("run", "a"), ("run", "b"), ("sample", "1"), ("study", "s")]):
        with pytest.raises(HTTPException) as refused:
            live_stream.parse_scopes(items)
        assert refused.value.status_code == 400


# --- the event stream ---------------------------------------------------------------------------


def parse(text: str) -> list[tuple[str, Any]]:
    out = []
    for block in text.strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        if "event" in fields:
            out.append((fields["event"], json.loads(fields["data"])))
        else:
            out.append(("retry", int(fields["retry"])))
    return out


def collect(
    connection: live_stream.Connection,
    recheck: Callable[[], Any] | None = None,
    *,
    until: Callable[[list[tuple[str, Any]]], bool] = lambda _: False,
) -> list[tuple[str, Any]]:
    pump = live_stream.Pump(sessionmaker())

    async def again() -> tuple[Access | None, str]:
        return recheck() if recheck is not None else (connection.access, "")

    async def main() -> list[tuple[str, Any]]:
        got: list[tuple[str, Any]] = []
        async with aclosing(live_stream.events(pump, connection, again)) as stream:
            async for chunk in stream:
                got += parse(chunk)
                if until(got):
                    break
        assert not pump.connections
        return got

    return anyio.run(main)


def test_hello_first_then_heartbeats_and_the_end(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(live_stream, "HEARTBEAT_SECONDS", 0.05)
    monkeypatch.setattr(live_stream, "STREAM_SECONDS", 0.3)
    got = collect(live_stream.Connection(Access(user_id=1)))
    assert got[0] == ("retry", 3000)
    assert got[1][0] == "hello" and isinstance(got[1][1]["at"], int)
    assert {kind for kind, _ in got[2:]} == {"heartbeat"}  # then it ends by itself


def test_moved_carries_only_the_stream_and_its_head():
    connection = live_stream.Connection(Access(user_id=1))
    connection.push("thread:run:abc", 3)
    connection.push("project:1", 7)
    got = collect(connection, until=lambda got: len(got) >= 4)
    assert got[2:] == [
        ("moved", {"stream": "thread:run:abc", "seq": 3}),
        ("moved", {"stream": "project:1", "seq": 7}),
    ]


def test_a_connection_too_far_behind_is_closed(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(live_stream, "QUEUE_LIMIT", 3)
    connection = live_stream.Connection(Access(user_id=1))
    for n in range(4):
        connection.push(f"test:{n}", 1)
    assert connection.overflow
    got = collect(connection)
    assert got[2:] == [("closed", {"detail": "too far behind"})]


def test_a_connection_that_lost_access_is_closed_at_its_heartbeat(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(live_stream, "HEARTBEAT_SECONDS", 0.05)
    got = collect(live_stream.Connection(Access(user_id=1)), lambda: (None, "the session ended"))
    assert got[2:] == [("closed", {"detail": "the session ended"})]


def test_a_ninth_connection_of_a_member_closes_their_oldest():
    pump = live_stream.Pump(sessionmaker())
    mine = [live_stream.Connection(Access(user_id=1)) for _ in range(live_stream.CONNECTIONS_PER_USER)]
    theirs = live_stream.Connection(Access(user_id=2))
    for connection in (mine[0], theirs, *mine[1:]):
        pump.add(connection)
    assert pump.connections == {theirs, *mine}
    ninth = live_stream.Connection(Access(user_id=1))
    pump.add(ninth)
    assert pump.connections == {theirs, *mine[1:], ninth}
    assert mine[0].closing == "opened elsewhere" and mine[0].wake.is_set()
    assert all(c.closing is None for c in (theirs, *mine[1:], ninth))


def test_a_connection_opened_elsewhere_is_closed():
    connection = live_stream.Connection(Access(user_id=1))
    connection.close("opened elsewhere")
    got = collect(connection)
    assert got[2:] == [("closed", {"detail": "opened elsewhere"})]


# --- GET /api/live through the app --------------------------------------------------------------


@pytest.fixture
def browser(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """A signed-in browser with the app's lifespan (and so the pump) running."""
    monkeypatch.setattr(live_stream, "POLL_SECONDS", 0.05)
    monkeypatch.setattr(live_stream, "HEARTBEAT_SECONDS", 0.2)
    monkeypatch.setattr(live_stream, "STREAM_SECONDS", 10)
    with TestClient(app) as client:
        dev_login(client, "vera", "viewer")
        yield client


def test_a_new_head_arrives_as_moved(browser: TestClient, db: Session, test_kind: live.Kind):
    run = add_run(db)
    with browser.stream("GET", f"/api/live?run={run.slug}") as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["x-accel-buffering"] == "no"
        lines = response.iter_lines()
        assert next(lines) == "retry: 3000"
        assert next(lines) == ""
        assert next(lines) == "event: hello"
        live.emit(
            db, "test", "secret-free", [{"body": "never sent over SSE"}], scope=live.Scope(1, run_id=run.id)
        )
        db.commit()
        deadline, seen = time.monotonic() + 5, []
        while time.monotonic() < deadline:
            line = next(lines)
            seen.append(line)
            if seen[-2:-1] == ["event: moved"]:
                break
        assert seen[-2:] == ["event: moved", 'data: {"stream":"test:secret-free","seq":1}']
        assert not any("never sent" in line for line in seen)


def test_a_project_stream_is_named_by_its_slug(
    browser: TestClient, db: Session, make_project: Callable[..., Any]
):
    """The web app knows a project by its slug: a member subscribed with `project=<slug>` hears the project's
    stream as `project:<slug>` and reads it by that name; a project they are not a member of is 404."""
    run = add_run(db)
    elsewhere = make_project("elsewhere")
    live.emit(
        db, "project", str(elsewhere.id), [{"type": "agent", "handle": "x"}], scope=live.Scope(elsewhere.id)
    )
    db.commit()
    with browser.stream("GET", "/api/live?project=default") as response:
        assert response.status_code == 200
        lines = response.iter_lines()
        assert [next(lines) for _ in range(3)] == ["retry: 3000", "", "event: hello"]
        posted = browser.post(
            "/api/comments", json={"target_type": "run", "target_id": run.slug, "body": "hi"}
        )
        assert posted.status_code == 201, posted.text
        deadline, seen = time.monotonic() + 5, []
        while time.monotonic() < deadline:
            seen.append(next(lines))
            if seen[-1].startswith("data:") and '"project:' in seen[-1]:
                break
        assert seen[-2:] == ["event: moved", 'data: {"stream":"project:default","seq":1}']
    read = browser.get("/api/live/project/default").json()
    assert read["stream"] == {"kind": "project", "key": "default", "seq": 1}
    assert [e["data"] for e in read["events"]] == [
        {"type": "thread", "target_type": "run", "target_id": run.slug}
    ]
    assert browser.get("/api/live/project/elsewhere").status_code == 404
    assert browser.get(f"/api/live/project/{elsewhere.id}").status_code == 404
    assert browser.get("/api/live?project=elsewhere").status_code == 404


def test_the_live_stream_refuses(
    app: FastAPI,
    browser: TestClient,
    make_app: Callable[..., FastAPI],
    settings: Settings,
    db: Session,
    make_token: Callable[..., str],
):
    assert browser.get("/api/live").status_code == 400
    assert browser.get("/api/live?project=nope").status_code == 404
    assert browser.get("/api/live?run=nope%00").status_code == 404
    assert browser.get("/api/live?run=a&run=b&study=c&sample=1").status_code == 400
    with TestClient(app) as anonymous:
        assert anonymous.get("/api/live?project=default").status_code == 401
        vera = db.scalar(select(User).where(User.login == "vera"))
        assert vera is not None
        refused = anonymous.get("/api/live?project=default", headers=bearer(make_token(vera)))
        assert refused.status_code == 403
    with TestClient(make_app(settings.model_copy(update={"live": False}))) as off:
        dev_login(off, "vera", "viewer")
        refused = off.get("/api/live?project=default")
        assert refused.status_code == 503
        assert refused.json() == {"detail": "live updates are off"}


# --- GET /api/live/{kind}/{key} -----------------------------------------------------------------


def test_reading_a_stream_after_a_cursor(
    viewer_client: TestClient, db: Session, make_token: Callable[..., str], make_project: Callable[..., Any]
):
    run = add_run(db)
    events = [{"type": "comment", "id": n, "action": "posted"} for n in range(1, 6)]
    live.emit(db, "thread", f"run:{run.slug}", events, scope=live.Scope(1, run_id=run.id))
    db.commit()
    url = f"/api/live/thread/run%3A{run.slug}"
    read = viewer_client.get(url).json()
    assert read["stream"] == {"kind": "thread", "key": f"run:{run.slug}", "seq": 5}
    assert [e["seq"] for e in read["events"]] == [1, 2, 3, 4, 5]
    assert read["events"][0]["data"] == events[0] and read["events"][0]["at"]
    assert read["reset"] is False
    page = viewer_client.get(url, params={"after": 2, "limit": 2}).json()
    assert [e["seq"] for e in page["events"]] == [3, 4]
    assert viewer_client.get(url, params={"after": 5}).json()["events"] == []
    assert viewer_client.get(url, params={"limit": 501}).status_code == 422
    assert viewer_client.get(url, params={"after": 2**63}).status_code == 422  # past a bigint
    # events below the floor were swept: the reader reloads
    db.execute(update(LiveStream).where(LiveStream.kind == "thread").values(floor=3))
    db.commit()
    assert viewer_client.get(url, params={"after": 1}).json()["reset"] is True
    assert viewer_client.get(url, params={"after": 3}).json()["reset"] is False
    # a user token reads it too
    vera = db.scalar(select(User).where(User.login == "vera"))
    assert vera is not None
    with TestClient(viewer_client.app) as cli:
        assert cli.get(url, headers=bearer(make_token(vera))).status_code == 200


def test_reading_a_stream_checks_its_kinds_access(
    viewer_client: TestClient,
    db: Session,
    make_project: Callable[..., Any],
    test_kind: live.Kind,
):
    elsewhere = make_project("elsewhere")
    theirs = add_run(db, project_id=elsewhere.id)
    hidden = add_run(db)
    db.execute(update(Run).where(Run.id == hidden.id).values(deleted_at=hidden.created_at))
    study = add_study(db, "drift")
    add_audit(db, study, claims=2)
    db.commit()
    vera = db.scalar(select(User).where(User.login == "vera"))
    assert vera is not None
    live.emit(
        db, "thread", f"run:{theirs.slug}", [{"n": 1}], scope=live.Scope(elsewhere.id, run_id=theirs.id)
    )
    live.emit(db, "thread", f"run:{hidden.slug}", [{"n": 1}], scope=live.Scope(1, run_id=hidden.id))
    live.emit(db, "thread", f"study:{study.slug}", [{"n": 1}], scope=live.Scope(1, study_id=study.id))
    live.emit(db, "test", "mine", [{"n": 1}], scope=live.Scope(1, private_user_id=vera.id))
    live.emit(db, "test", "not-mine", [{"n": 1}], scope=live.Scope(1, private_user_id=vera.id + 100))
    live.emit(db, "test", "open", [{"n": 1}], scope=live.Scope(1))
    db.commit()

    def status(kind: str, key: str) -> int:
        return viewer_client.get(f"/api/live/{kind}/{key.replace(':', '%3A')}").status_code

    assert status("thread", f"run:{theirs.slug}") == 404  # another project's run
    assert status("thread", f"run:{hidden.slug}") == 404  # a deleted run
    assert status("thread", f"study:{study.slug}") == 200  # vera never started blind review
    begin_blind(db, vera.id, study.id)
    assert status("thread", f"study:{study.slug}") == 404  # veiled: vera reviews the study blind
    assert status("thread", "run:nothing") == 404
    assert status("nope", "1") == 404
    assert status("test", "open%00") == 404  # a NUL names no stream: 404, not a database error
    assert status("test%00", "open") == 404
    assert status("test", "mine") == 200
    assert status("test", "not-mine") == 404
    assert status("test", "open") == 200
    db.add(StudyReveal(study_id=study.id, user_id=vera.id, via="chose"))
    db.commit()
    assert status("thread", f"study:{study.slug}") == 200
    # a kind that is not registered any more is not read, whatever is stored
    del live.KINDS["test"]
    assert status("test", "open") == 404


def test_writer_seqs_past_a_gap_are_not_read_yet(
    viewer_client: TestClient, db: Session, test_kind: live.Kind
):
    live.emit(db, "test", "w", [{"n": 1}, {"n": 3}], scope=live.Scope(1), writer="tok", seqs=[1, 3])
    db.commit()
    read = viewer_client.get("/api/live/test/w").json()
    assert read["stream"]["seq"] == 1
    assert [e["seq"] for e in read["events"]] == [1]
