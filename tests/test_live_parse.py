"""The provisional parse of a live sample (docs/specs/21-live-runs.md §5.1, §5.2, §5.4; work package 21-B).

The events are the real fixture logs' (rollback, schedule, inspect, swarm): each sample is read with Inspect,
its events dumped as the sender dumps them (`model_dump(mode="json", exclude_none=True)`, attachments
resolved), packed with `livewire.pack` and posted through the live-run endpoints with the run key; then the
worker parses them.
"""

from __future__ import annotations

import gzip
import json
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from conftest import bearer, project_id, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from inspect_ai.event import InfoEvent
from inspect_ai.log import EvalSample, read_eval_log, read_eval_log_sample, read_eval_log_sample_summaries
from inspect_ai.model import ChatMessageUser, ModelOutput
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from cosmos import jobs, live_parse, livewire, oauth
from cosmos.agents.service import agent_caller
from cosmos.api.shapes import get_sample
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.ingest.live import (
    LiveEvalNames,
    live_header,
    parse_live_sample,
    renamed_logs,
    sample_keys_needed,
)
from cosmos.ingest.load import load_sample
from cosmos.live_runs import queue_parse
from cosmos.mcp import registry
from cosmos.mcp.server import Principal, run_tool
from cosmos.models import (
    Agent,
    Branch,
    Comment,
    Intervention,
    Job,
    LiveSample,
    Message,
    Run,
    Sample,
    Tag,
    User,
)
from cosmos.worker import run_worker


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs on: a server has them off unless COSMOS_LIVE_RUNS is set (spec 20, R16)."""
    return settings.model_copy(update={"live_runs": True})


FIXTURES = Path(__file__).parent / "fixtures"
FOLDERS = {
    # the manifest the live run is opened with, as ma-auto-evals writes it: `scenarios` says results will
    # follow, `seats` names the agent the auditor plays (the results rows name it too)
    "rollback": {"scenarios": ["release_team"], "seats": {"release_team": "pm"}},
    "schedule": json.loads((FIXTURES / "schedule" / "manifest.json").read_text()),
    "inspect": {},
    "swarm": {},
}


# --- the sender, as the plugin will be ---------------------------------------------------------


@dataclass
class LiveLog:
    eval_path: str
    path: Path
    header: dict[str, Any]
    samples: list[EvalSample]


def fixture_logs(folder: str) -> list[LiveLog]:
    return logs_under(FIXTURES / folder)


def logs_under(root: Path) -> list[LiveLog]:
    found = []
    for path in sorted(root.rglob("*.eval")):
        header = read_eval_log(str(path), header_only=True).eval.model_dump(mode="json", exclude_none=True)
        samples = [
            read_eval_log_sample(str(path), s.id, s.epoch, resolve_attachments=True)
            for s in read_eval_log_sample_summaries(str(path))
        ]
        found.append(LiveLog(path.relative_to(root).as_posix(), path, header, samples))
    return found


def wire(sample: EvalSample, eval_path: str) -> list[dict[str, Any]]:
    """The sample's events as the sender puts them on the wire: `{sample, seq, event}`, packed."""
    sent: set[str] = set()
    key = [eval_path, str(sample.id), sample.epoch]
    return [
        {
            "sample": key,
            "seq": seq,
            "event": livewire.pack(e.model_dump(mode="json", exclude_none=True), sent),
        }
        for seq, e in enumerate(sample.events, start=1)
    ]


def lines(items: list[dict[str, Any]]) -> list[tuple[int, bytes]]:
    return [(item["seq"], json.dumps(item).encode()) for item in items]


def opened(http: TestClient, manifest: dict[str, Any]) -> dict[str, Any]:
    response = http.post("/api/live-runs", json={"manifest": manifest})
    assert response.status_code == 201, response.text
    return response.json()


def post(client: TestClient, run: dict[str, Any], path: str, **kwargs: Any) -> Any:
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/{path}", headers=bearer(run["run_key"]), **kwargs
    )
    assert response.status_code in (200, 204), response.text
    return response


def announce(
    client: TestClient,
    run: dict[str, Any],
    log: LiveLog,
    sample: EvalSample,
    state: str,
    header: bool = False,
) -> None:
    item: dict[str, Any] = {
        "eval_path": log.eval_path,
        "task": log.header["task"],
        "sample_id": str(sample.id),
        "epoch": sample.epoch,
        "state": state,
    }
    if header:
        item["eval"] = log.header
    post(client, run, "samples", json=[item])


def send(client: TestClient, run: dict[str, Any], items: list[dict[str, Any]], batch: int = 100) -> None:
    for start in range(0, len(items), batch):
        body = gzip.compress("\n".join(json.dumps(i) for i in items[start : start + batch]).encode())
        post(client, run, "events", content=body)


def stream(client: TestClient, run: dict[str, Any], logs: list[LiveLog]) -> None:
    """Every sample of `logs` from start to end, then the run's end."""
    for log in logs:
        for n, sample in enumerate(log.samples):
            announce(client, run, log, sample, "running", header=n == 0)
            send(client, run, wire(sample, log.eval_path))
            announce(client, run, log, sample, "done")
    post(client, run, "end", json={"state": "finished"})


def run_id(db: Session, slug: str) -> int:
    return db.scalars(select(Run.id).where(Run.slug == slug)).one()


# --- what a sample shows -----------------------------------------------------------------------


def _columns(row: Any, *skip: str) -> dict[str, Any]:
    return {c.key: getattr(row, c.key) for c in row.__mapper__.column_attrs if c.key not in skip}


def shown(db: Session, slug: str) -> dict[tuple[str, str, int, str], dict[str, Any]]:
    """Each sample of the run by key: its row id, live state, agents, branches, messages and interventions.

    A tool result the `agents` adapter rebuilds for an agent's own conversation has a new random id at every
    parse, final or provisional (Inspect makes one when the event names no message id): left out."""
    db.expire_all()
    out = {}
    for sample in db.scalars(select(Sample).where(Sample.run_id == run_id(db, slug))):
        messages = [
            _columns(m, "id", "sample_fk")
            for m in db.scalars(
                select(Message)
                .where(Message.sample_fk == sample.id)
                .order_by(Message.branch_key, Message.kind, Message.seq)
            )
        ]
        for m in messages:
            if m["kind"] == "agent" and m["role"] == "tool":
                m["source_id"] = None
        out[(sample.scenario, sample.condition, sample.epoch, sample.sample_id)] = {
            "id": sample.id,
            "live_state": sample.live_state,
            "agents": sample.agents,
            "branches": [
                _columns(b, "id", "sample_id")
                for b in db.scalars(
                    select(Branch).where(Branch.sample_id == sample.id).order_by(Branch.branch_key)
                )
            ],
            "messages": messages,
            "interventions": [
                _columns(i, "id", "sample_fk")
                for i in db.scalars(
                    select(Intervention)
                    .where(Intervention.sample_fk == sample.id)
                    .order_by(Intervention.branch_key, Intervention.sequence, Intervention.id)
                )
            ],
        }
    return out


# --- (a) all events: the provisional sample is the final one ------------------------------------


@pytest.mark.parametrize("folder", list(FOLDERS))
def test_all_events_give_the_final_parse(
    folder: str, uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """With every event of a sample, its provisional messages, branches, interventions and agents are those of
    the final parse of its log, on the same sample row. What only the end of a sample has is left out here
    (`cosmos.live_parse`): the timelines Inspect saves on a finished sample, its results row and health."""
    manifest = FOLDERS[folder]
    run = opened(uploader_client, manifest)
    logs = fixture_logs(folder)
    stream(client, run, logs)
    run_worker(settings, once=True)
    provisional = shown(db, run["run_slug"])
    assert len(provisional) == sum(len(log.samples) for log in logs)
    assert {s["live_state"] for s in provisional.values()} == {"done"}
    summary = db.scalar(select(Run.summary).where(Run.slug == run["run_slug"]))
    assert summary["provisional"] and summary["warnings"] == [], summary["warnings"]

    slug = upload(uploader_client, FIXTURES / folder, {**manifest, "live_run": run["run_slug"]})
    assert slug == run["run_slug"]
    run_worker(settings, once=True)
    final = shown(db, slug)
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    assert provisional.keys() == final.keys()
    for key, sample in final.items():
        assert sample["live_state"] is None
        assert provisional[key] == {**sample, "live_state": "done"}, key
    # the run page lays a live run out as it will the finished one (scenario by condition, or task by model)
    assert summary.get("layout") == db.scalar(select(Run.summary).where(Run.slug == slug))["layout"]


# --- (b) every prefix parses and loads ----------------------------------------------------------


def _prefixes(n: int) -> list[int]:
    """A spread of prefix lengths of `n` events: the first few, every seventh, the last few."""
    return sorted({k for k in (0, 1, 2, 3, n - 2, n - 1, n, *range(0, n, 7)) if 0 <= k <= n})


def test_every_prefix_parses_loads_and_shows_nothing_later(uploader_client: TestClient, db: Session):
    """A property over prefix lengths: the provisional parse of the first k events of any fixture sample
    never raises, loads, and shows no message whose id the first k events do not hold."""
    run = opened(uploader_client, {"scenarios": ["release_team"]})
    the_run = db.get(Run, run_id(db, run["run_slug"]))
    for folder in FOLDERS:
        for log in fixture_logs(folder):
            for sample in log.samples:
                items = wire(sample, log.eval_path)
                for k in _prefixes(len(items)):
                    prefix = items[:k]
                    warnings: list[str] = []
                    parsed = parse_live_sample(
                        lines(prefix),
                        eval_path=log.eval_path,
                        sample_id=str(sample.id),
                        epoch=sample.epoch,
                        task=log.header["task"],
                        header=log.header if k % 2 else None,  # with and without the log's header
                        ended=k == len(items),
                        results=folder in ("rollback", "schedule"),
                        warnings=warnings,
                    )
                    assert parsed.provisional
                    text = json.dumps(prefix)
                    messages = [m for b in parsed.branches for m in b.messages] + parsed.agent_messages
                    for message in messages:
                        if message.source_id and not (message.kind == "agent" and message.role == "tool"):
                            assert message.source_id in text, (folder, log.eval_path, k, message)
                    row, _ = load_sample(db, the_run, parsed, live_state="running")
                    assert row.id is not None
                    stored = db.scalar(select(func.count()).where(Message.sample_fk == row.id))
                    assert stored == len(messages), (folder, k)
    db.rollback()


# --- (c) what cannot be read becomes a warning ---------------------------------------------------


def test_malformed_unknown_and_unresolved_events_become_warnings():
    log = fixture_logs("inspect")[0]
    sample = log.samples[0]
    items = wire(sample, log.eval_path)
    model = next(i for i in items if i["event"]["event"] == "model")
    unresolved = json.loads(json.dumps(model))
    unresolved["event"]["input"] = [{"$ref": "0" * 32}]
    bad_model = json.loads(json.dumps(model))
    bad_model["event"]["output"] = "not an output"
    init = next(i for i in items if i["event"]["event"] == "sample_init")
    bad_init = json.loads(json.dumps(init))
    bad_init["event"]["sample"] = {"a": 1}  # Inspect's Sample raises TypeError, not a ValidationError
    extra = [
        (1001, b"{not json"),
        (1002, json.dumps({"sample": [], "seq": 1002, "event": "text"}).encode()),
        (1003, json.dumps({"event": {"event": "no_such_kind", "data": 1}}).encode()),
        (1004, json.dumps({**unresolved, "seq": 1004}).encode()),
        (1005, json.dumps({**bad_model, "seq": 1005}).encode()),
        (1006, json.dumps({**bad_init, "seq": 1006}).encode()),
    ]
    warnings: list[str] = []
    parsed = parse_live_sample(
        [*lines(items), *extra],
        eval_path=log.eval_path,
        sample_id=str(sample.id),
        epoch=sample.epoch,
        task="arithmetic",
        header=None,
        ended=True,
        results=False,
        warnings=warnings,
    )
    said = "\n".join(warnings)
    assert "event 1001: not JSON" in said
    assert "event 1002: not an object" in said
    assert "event 1003 (no_such_kind): not an Inspect event" in said
    assert "event 1004 (model): input: no value 000" in said
    assert "event 1005 (model): not an Inspect event" in said and "not an output" not in said
    assert "event 1006 (sample_init): not an Inspect event (TypeError); skipped" in said
    assert "no header was sent for this log" in said
    assert all(w.startswith(f"{log.eval_path}: sample {sample.id} epoch 1: ") for w in warnings)
    # the rest of the sample is all there, under a header made from the task and the first model call
    assert parsed.task == "arithmetic" and parsed.models["default"] == "mockllm/alpha"
    assert [m.content for m in parsed.chat_branch.messages] == [m.text for m in sample.messages]

    warnings = []
    parse_live_sample(
        lines(items[2:]),  # no sample_init, and a header that is not an eval spec
        eval_path=log.eval_path,
        sample_id=str(sample.id),
        epoch=sample.epoch,
        task=None,
        header={"task": 3},
        ended=False,
        results=False,
        warnings=warnings,
    )
    said = "\n".join(warnings)
    assert "no sample_init event yet" in said and "the log's header is not an Inspect eval spec" in said


def test_warnings_reach_the_runs_summary(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client, {})
    log = fixture_logs("inspect")[0]
    sample = log.samples[0]
    announce(client, run, log, sample, "running")  # no header
    items = wire(sample, log.eval_path)
    items.append({"sample": items[0]["sample"], "seq": len(items) + 1, "event": {"event": "no_such_kind"}})
    send(client, run, items)
    run_worker(settings, once=True)
    detail = uploader_client.get(f"/api/runs/{run['run_slug']}").json()
    assert any("no_such_kind" in w for w in detail["warnings"])
    assert any("no header was sent" in w for w in detail["warnings"])
    assert [s["live_state"] for s in detail["samples"]] == ["running"]


# --- (d) debounce, and the tail ----------------------------------------------------------------


def _jobs(db: Session, slug: str, status: str | None = None) -> list[Job]:
    db.expire_all()
    query = select(Job).where(Job.kind == jobs.LIVE_PARSE, Job.run_id == run_id(db, slug)).order_by(Job.id)
    return list(db.scalars(query.where(Job.status == status) if status else query))


def _live(db: Session, slug: str) -> LiveSample:
    db.expire_all()
    return db.scalars(select(LiveSample).where(LiveSample.run_id == run_id(db, slug))).one()


def _due_now(db: Session, slug: str) -> None:
    db.execute(
        update(Job)
        .where(Job.kind == jobs.LIVE_PARSE, Job.run_id == run_id(db, slug), Job.status == "queued")
        .values(run_after=utcnow() - timedelta(seconds=1))
    )
    db.commit()


def test_debounce_never_leaves_the_tail_unparsed(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    log = fixture_logs("swarm")[0]
    sample = log.samples[0]
    items = wire(sample, log.eval_path)
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    announce(client, run, log, sample, "running", header=True)

    send(client, run, items[:20])
    send(client, run, items[20:30])  # a parse already queued takes this batch in too
    (queued,) = _jobs(db, slug)
    assert queued.status == "queued" and queued.run_after is None
    run_worker(settings, once=True)
    assert _live(db, slug).parsed_seq == 30 and _jobs(db, slug)[0].status == "done"

    send(client, run, items[30:50])  # within COSMOS_LIVE_PARSE_SECONDS of the last parse: debounced
    (later,) = _jobs(db, slug, "queued")
    first = _jobs(db, slug, "done")[0]
    assert later.run_after == first.started_at + timedelta(seconds=settings.live_parse_seconds)
    run_worker(settings, once=True)  # not due yet
    assert _live(db, slug).parsed_seq == 30
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert _live(db, slug).parsed_seq == 50
    assert len(_jobs(db, slug, "done")) == 1  # the older finished jobs are dropped

    # a batch that lands while a parse runs is followed by another parse
    _due_now(db, slug)
    send(client, run, items[50:60])
    _due_now(db, slug)
    claimed = jobs.claim(db, [jobs.LIVE_PARSE])
    assert claimed is not None
    send(client, run, items[60:])  # the claimed job may or may not see these
    assert len(_jobs(db, slug, "queued")) == 1
    seen: list[int] = []
    monkeypatch.setattr(  # sees nothing
        live_parse, "parse_one", lambda db, run_id, live_id, **_: seen.append(live_id) or False
    )
    assert live_parse.process_live_parse(db, settings, claimed)  # the job ran, and failed nothing
    monkeypatch.undo()
    assert seen == [_live(db, slug).id] and _live(db, slug).parsed_seq == 50
    assert db.get(Job, claimed.id).status == "done"
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert _live(db, slug).parsed_seq == len(items)

    # nothing new: the sample is not read again
    calls: list[int] = []
    real = live_parse.parse_one
    monkeypatch.setattr(
        live_parse,
        "parse_one",
        lambda *a, **k: calls.append(1) or real(*a, **k),  # type: ignore[func-returns-value]
    )
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert calls == []

    # the end of the sample brings its last parse (scores, output), and so does the end of the run
    announce(client, run, log, sample, "done")
    assert len(_jobs(db, slug, "queued")) == 1
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert calls == [1]
    row = db.get(Sample, _live(db, slug).sample_fk)
    assert row is not None and row.live_state == "done" and row.scores
    post(client, run, "end", json={"state": "finished"})
    assert len(_jobs(db, slug, "queued")) == 1
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert calls == [1]  # the end of the run found nothing left to parse


def _as_the_plugin_sends(header: dict[str, Any]) -> dict[str, Any]:
    """A header as the plugin sends it (`_as_logged`: a running eval's spec, `exclude_none`): without the
    `*_args_passed` fields, which Inspect fills in only when it reads a log back. Inspect's own `EvalSpec`
    validator adds them to the dict it is given."""
    return {k: v for k, v in header.items() if k not in ("task_args_passed", "solver_args_passed")}


def test_live_header_leaves_the_stored_header_as_it_is():
    log = fixture_logs("swarm")[0]
    header = _as_the_plugin_sends(log.header)
    before = json.loads(json.dumps(header))
    warnings: list[str] = []
    live_header(header, log.header["task"], [], warnings.append)
    assert warnings == [] and header == before


def test_a_parse_with_nothing_new_settles_and_queues_nothing(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """With the header the plugin sends and Inspect's real validator: one parse marks the sample parsed
    (`parsed_seq == last_seq`) and queues nothing; a later job reads nothing and queues nothing; a stalled
    or ended run with nothing new is not parsed again."""
    log = fixture_logs("swarm")[0]
    sample = log.samples[0]
    items = wire(sample, log.eval_path)
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    item = {**_sample_item(log, sample, "running"), "eval": _as_the_plugin_sends(log.header)}
    post(client, run, "samples", json=[item])
    send(client, run, items)
    _parse(db, settings)
    live = _live(db, slug)
    assert live.last_seq == len(items) and live.parsed_seq == live.last_seq
    assert _jobs(db, slug, "queued") == []

    calls: list[int] = []
    real = live_parse.parse_one
    monkeypatch.setattr(
        live_parse,
        "parse_one",
        lambda *a, **k: calls.append(1) or real(*a, **k),  # type: ignore[func-returns-value]
    )
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _parse(db, settings)
    assert calls == [] and _jobs(db, slug, "queued") == []

    post(client, run, "samples", json=[_sample_item(log, sample, "done")])
    _parse(db, settings)
    assert calls == [1] and _jobs(db, slug, "queued") == []
    live = _live(db, slug)
    assert live.parsed_seq == live.last_seq

    post(client, run, "end", json={"state": "finished"})
    _parse(db, settings)
    assert calls == [1] and _jobs(db, slug, "queued") == []
    row = db.scalars(select(Run).where(Run.slug == slug)).one()
    row.live = {**(row.live or {}), "stream": "stalled"}
    queue_parse(db, settings, row.id)  # as a sample announced again would
    db.commit()
    _parse(db, settings)
    assert calls == [1] and _jobs(db, slug, "queued") == []


def _padded(sample: EvalSample, eval_path: str, pad: int) -> list[dict[str, Any]]:
    """The sample's events on the wire, then one info event of `pad` bytes (it compresses to almost nothing:
    what the parse reads is what counts)."""
    items = wire(sample, eval_path)
    info = InfoEvent(source="bench", data={"pad": "x" * pad}).model_dump(mode="json", exclude_none=True)
    return [
        *items,
        {"sample": items[0]["sample"], "seq": len(items) + 1, "event": livewire.pack(info, set())},
    ]


def _reads(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The live samples each `parse_one` from now on reads, in order."""
    read: list[int] = []
    real = live_parse.parse_one
    monkeypatch.setattr(
        live_parse,
        "parse_one",
        lambda db, run_id, live_id, **k: read.append(live_id) or real(db, run_id, live_id, **k),
    )
    return read


def test_one_job_reads_at_most_the_unzipped_cap(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """A parse job reads at most COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB of events in all, least recently parsed
    samples first (the first whatever its size); the others wait for the next job, which is queued. A sample
    with nothing new is not read again."""
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    run = opened(uploader_client, {})
    slug, rid = run["run_slug"], run_id(db, run["run_slug"])
    for n, sample in enumerate(log.samples[:2]):
        announce(client, run, log, sample, "running", header=n == 0)
        send(client, run, _padded(sample, log.eval_path, 700 * 1024))
    first, second = db.scalars(select(LiveSample.id).where(LiveSample.run_id == rid).order_by(LiveSample.id))
    assert all(_live_row(db, i).unzipped_bytes > 700 * 1024 for i in (first, second))
    assert all(
        _live_row(db, i).bytes < 64 * 1024 for i in (first, second)
    )  # gzip: the stored size says little

    capped = settings.model_copy(update={"live_max_sample_unzipped_mb": 1})
    read = _reads(monkeypatch)
    assert live_parse.parse_changed(db, capped, rid) == 1
    assert read == [first]
    assert live_parse.changed(db, rid) == [second] and len(_jobs(db, slug, "queued")) == 1
    live_parse.parse_changed(db, capped, rid)
    assert read == [first, second] and live_parse.changed(db, rid) == []

    live_parse.parse_changed(db, capped, rid)  # nothing new: nothing is read
    assert read == [first, second]


def test_a_large_sample_waits_longer_between_parses(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """A sample is parsed again COSMOS_LIVE_PARSE_SECONDS later for every PARSE_STEP_BYTES it holds, so a
    large one that keeps growing is not read whole every few seconds; once its wait is over it is."""
    monkeypatch.setattr(live_parse, "PARSE_STEP_BYTES", 100 * 1024)
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    items = _padded(sample, log.eval_path, 700 * 1024)  # 7 steps: 21 s at 3 s each
    run = opened(uploader_client, {})
    slug, rid = run["run_slug"], run_id(db, run["run_slug"])
    announce(client, run, log, sample, "running", header=True)
    send(client, run, items)
    read = _reads(monkeypatch)
    live_parse.parse_changed(db, settings, rid)  # never parsed: read at once
    assert len(read) == 1 and _live(db, slug).parsed_at is not None

    more = InfoEvent(source="bench", data={"n": 1}).model_dump(mode="json", exclude_none=True)
    send(client, run, [{"sample": items[0]["sample"], "seq": len(items) + 1, "event": more}])
    live_parse.parse_changed(db, settings, rid)
    assert len(read) == 1  # its wait is not over: not read, but another job is queued for it
    assert live_parse.changed(db, rid) == [_live(db, slug).id] and len(_jobs(db, slug, "queued")) == 1

    db.execute(
        update(LiveSample).values(parsed_at=utcnow() - timedelta(seconds=7 * settings.live_parse_seconds))
    )
    db.commit()
    live_parse.parse_changed(db, settings, rid)
    assert len(read) == 2 and _live(db, slug).parsed_seq == len(items) + 1


def _live_row(db: Session, live_id: int) -> LiveSample:
    db.expire_all()
    row = db.get(LiveSample, live_id)
    assert row is not None
    return row


def test_a_parse_that_raises_counts_as_parsed(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """A sample whose events make the parse raise is not parsed again until something new arrives: no
    `live_parse` job queues the next one for ever."""
    log = fixture_logs("inspect")[0]
    sample = log.samples[0]
    items = wire(sample, log.eval_path)
    calls: list[int] = []

    def broken(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        raise TypeError("cannot")

    monkeypatch.setattr(live_parse, "parse_live_sample", broken)
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    announce(client, run, log, sample, "running", header=True)
    send(client, run, items)
    run_worker(settings, once=True)
    assert calls == [1] and _live(db, slug).sample_fk is None
    assert _jobs(db, slug, "queued") == []
    summary = db.scalar(select(Run.summary).where(Run.slug == slug)) or {}
    assert any("could not parse its events: TypeError" in w for w in summary["warnings"])

    announce(client, run, log, sample, "done")  # its end is new: one more parse, and no more
    post(client, run, "end", json={"state": "finished"})
    for _ in range(3):
        _due_now(db, slug)
        run_worker(settings, once=True)
    assert calls == [1, 1]
    assert _jobs(db, slug, "queued") == []


def test_a_sample_that_fails_to_load_leaves_the_others(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """A sample whose rows the database refuses (an intervention `sequence` past the integer column) gets a
    warning naming the error's type; the run's other samples are loaded in the same job, and nothing the
    sender sent reaches the job's error or the warning."""
    run = opened(uploader_client, FOLDERS["rollback"])
    slug = run["run_slug"]
    marker = "sender-marker-7f3a"
    first = True
    for log in fixture_logs("rollback"):
        for sample in log.samples:
            items = wire(sample, log.eval_path)
            if first:
                record = next(
                    i["event"]["data"]
                    for i in items
                    if i["event"]["event"] == "info"
                    and isinstance(i["event"].get("data"), dict)
                    and i["event"]["data"].get("event") == "orbit_audit_intervention"
                )
                record.update(sequence=2**40, reason=marker)
                first = False
            announce(client, run, log, sample, "running", header=True)
            send(client, run, items)
    run_worker(settings, once=True)
    db.expire_all()
    rid = run_id(db, slug)
    lives = list(db.scalars(select(LiveSample).where(LiveSample.run_id == rid).order_by(LiveSample.id)))
    assert [live.sample_fk is None for live in lives] == [True, False, False]
    assert all(live.parsed_seq == live.last_seq for live in lives)
    (job,) = _jobs(db, slug)
    assert job.status == "done" and not job.error
    summary = db.scalar(select(Run.summary).where(Run.id == rid)) or {}
    said = "\n".join(summary["warnings"])
    assert "could not load its rows: DataError" in said and marker not in said
    assert _jobs(db, slug, "queued") == []


def test_a_failed_live_parse_job_records_the_errors_type_only(
    db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
):
    def broken(*args: Any, **kwargs: Any) -> int:
        raise ValueError("sender-marker-7f3a")

    monkeypatch.setattr(live_parse, "parse_changed", broken)
    job = jobs.enqueue(db, jobs.LIVE_PARSE)
    db.commit()
    held = jobs.claim(db, [jobs.LIVE_PARSE])
    assert held is not None and held.id == job.id
    # held under the worker's claim (`jobs.fail` acts on nothing else), as if about a run, so it parses
    claimed = SimpleNamespace(id=held.id, run_id=1, attempts=held.attempts, started_at=held.started_at)
    assert live_parse.process_live_parse(db, settings, claimed) is False  # type: ignore[arg-type]
    db.expire_all()
    failed = db.get(Job, job.id)
    assert failed is not None and (failed.status, failed.error) == ("failed", "ValueError")


def test_a_late_batch_below_the_parsed_seq_is_parsed(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """A batch that fills a gap below what the last parse read (a retried request, sent late) brings
    another parse, which shows its events."""
    log = fixture_logs("inspect")[0]
    sample = log.samples[0]
    items = wire(sample, log.eval_path)
    n = len(items)
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    announce(client, run, log, sample, "running", header=True)
    send(client, run, items[:2] + items[n - 2 :])
    run_worker(settings, once=True)
    live = _live(db, slug)
    assert (live.parsed_seq, live.last_seq) == (n, n)
    before = db.scalar(select(func.count()).where(Message.sample_fk == live.sample_fk))

    send(client, run, items[2 : n - 2])
    assert _live(db, slug).parsed_seq == 2
    _due_now(db, slug)
    run_worker(settings, once=True)
    live = _live(db, slug)
    assert live.parsed_seq == n
    after = db.scalar(select(func.count()).where(Message.sample_fk == live.sample_fk))
    assert after == len(sample.messages) > before


def test_a_parse_of_a_few_thousand_events(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """How long the provisional parse of a large sample takes, read from the database, parsed and loaded: the
    inspect `capitals` sample grown to 600 model calls whose conversation grows by two messages each (1,200
    messages at the end, each ~400 characters), with a span and an info event around each call: 2,401 events.
    """
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    init = next(e for e in sample.events if e.event == "sample_init")
    model = next(e for e in sample.events if e.event == "model")
    begin = next(e for e in sample.events if e.event == "span_begin")
    end = next(e for e in sample.events if e.event == "span_end")
    info = InfoEvent(source="bench", data={"n": 0})
    history = list(model.input)
    many: list[Any] = [init]
    for n in range(600):
        output = ModelOutput.from_content(model=model.model, content=f"answer {n} " + "x" * 400)
        call = model.model_copy(update={"uuid": f"m{n}", "input": list(history), "output": output})
        many += [
            begin.model_copy(update={"uuid": f"b{n}", "id": f"s{n}", "name": f"step {n}"}),
            call,
            info.model_copy(update={"uuid": f"i{n}", "data": {"n": n}}),
            end.model_copy(update={"uuid": f"e{n}", "id": f"s{n}"}),
        ]
        history += [output.choices[0].message, ChatMessageUser(content=f"next {n} " + "y" * 400)]
    items = wire(sample.model_copy(update={"events": many}), log.eval_path)
    assert len(items) > 2400
    run = opened(uploader_client, {})
    announce(client, run, log, sample, "running", header=True)
    send(client, run, items, batch=200)
    started = time.monotonic()
    loaded = live_parse.parse_changed(db, settings, run_id(db, run["run_slug"]))
    took = time.monotonic() - started
    assert loaded == 1
    row = db.scalars(select(Sample).where(Sample.run_id == run_id(db, run["run_slug"]))).one()
    assert db.scalar(select(func.count()).where(Message.sample_fk == row.id)) == 1200
    print(f"provisional parse of {len(items)} events (1,200 messages): {took:.2f} s")
    assert took < 60


# --- (e) a comment on a provisional sample survives the upload -----------------------------------


@pytest.mark.parametrize(
    ("folder", "manifest"),
    [
        ("inspect", {}),  # opened by the plugin: no argv, so the commands come from the logs' headers
        ("rollback", {**FOLDERS["rollback"], "sha": "abc1234", "argv": ["--mock", "--epochs", "1"]}),
    ],
)
def test_reproduce_while_live_is_the_finished_runs(
    folder: str,
    manifest: dict[str, Any],
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
):
    """SPEC "Loading": the provisional summary has the finished run's layout "so the run page and the commands
    to run it again are the finished run's". A log not uploaded yet gives the header its sender sent."""
    run = opened(uploader_client, manifest)
    stream(client, run, fixture_logs(folder))
    run_worker(settings, once=True)
    slug = run["run_slug"]

    def lines() -> tuple[dict[str, Any], dict[int, dict[str, Any]]]:
        whole = uploader_client.get(f"/api/runs/{slug}/reproduce")
        assert whole.status_code == 200, whole.text
        samples = uploader_client.get(f"/api/runs/{slug}/samples").json()["items"]
        return whole.json(), {
            s["id"]: uploader_client.get(f"/api/samples/{s['id']}/reproduce").json() for s in samples
        }

    live, live_samples = lines()
    upload(uploader_client, FIXTURES / folder, {**manifest, "live_run": slug})
    run_worker(settings, once=True)
    final, final_samples = lines()

    assert final["lines"] and all(answer["lines"] for answer in final_samples.values())
    assert live == final
    assert live_samples == final_samples  # the same rows, the same commands


def test_comment_on_a_provisional_sample_survives_adoption(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    manifest = FOLDERS["rollback"]
    run = opened(uploader_client, manifest)
    stream(client, run, fixture_logs("rollback"))
    run_worker(settings, once=True)
    slug = run["run_slug"]
    db.expire_all()
    sample = db.scalars(
        select(Sample).where(Sample.run_id == run_id(db, slug), Sample.condition == "l1")
    ).one()
    assert sample.live_state == "done"
    posted = uploader_client.post(
        "/api/comments", json={"target_type": "sample", "target_id": str(sample.id), "body": "look here"}
    )
    assert posted.status_code == 201, posted.text
    tagged = uploader_client.post(
        "/api/tags", json={"target_type": "sample", "target_id": str(sample.id), "tag": "odd"}
    )
    assert tagged.status_code == 201, tagged.text

    upload(uploader_client, FIXTURES / "rollback", {**manifest, "live_run": slug})
    run_worker(settings, once=True)
    db.expire_all()
    final = db.get(Sample, sample.id)
    assert final is not None and final.live_state is None and final.condition == "l1"
    comment = db.scalars(select(Comment)).one()
    assert (comment.target_type, comment.target_id, comment.run_id) == (
        "sample",
        str(sample.id),
        final.run_id,
    )
    assert db.scalars(select(Tag.target_id)).one() == str(sample.id)
    thread = uploader_client.get("/api/comments", params={"sample": sample.id}).json()["items"]
    assert [c["body"] for c in thread] == ["look here"]
    assert db.scalar(select(func.count()).select_from(LiveSample)) == 0
    assert _jobs(db, slug) == []


# --- (g) names across logs: a late header, evals the final parse keeps apart -------------------------


def _rows(db: Session, slug: str) -> dict[tuple[str, str], int]:
    """The run's sample rows: (scenario, condition) -> id."""
    db.expire_all()
    return {
        (scenario, condition): sid
        for scenario, condition, sid in db.execute(
            select(Sample.scenario, Sample.condition, Sample.id).where(Sample.run_id == run_id(db, slug))
        )
    }


def _keyed_rows(db: Session, slug: str) -> dict[tuple[str, str, int, str], int]:
    """The run's sample rows: (scenario, condition, epoch, sample_id) -> id."""
    db.expire_all()
    rows = db.execute(
        select(Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id, Sample.id).where(
            Sample.run_id == run_id(db, slug)
        )
    )
    return {(scenario, condition, epoch, sid): row for scenario, condition, epoch, sid, row in rows}


def _parse(db: Session, settings: Settings) -> None:
    """Run the queued provisional parses now, whatever their debounce."""
    db.execute(update(Job).where(Job.status == "queued").values(run_after=None))
    db.commit()
    run_worker(settings, once=True)


def _sample_item(log: LiveLog, sample: EvalSample, state: str, **extra: Any) -> dict[str, Any]:
    return {
        "eval_path": log.eval_path,
        "task": log.header["task"],
        "sample_id": str(sample.id),
        "epoch": sample.epoch,
        "state": state,
        **extra,
    }


def test_a_late_header_renames_the_logs_samples_in_place(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """A header that arrives after its log's samples were parsed has them parsed again: they take the names
    it gives on the rows they had (a thread on them stays) and lose the "no header" warning. The same header
    sent again changes nothing and queues nothing."""
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    post(client, run, "samples", json=[_sample_item(log, sample, "running")])
    send(client, run, wire(sample, log.eval_path))
    post(client, run, "samples", json=[_sample_item(log, sample, "done")])
    run_worker(settings, once=True)
    [(names, row)] = _rows(db, slug).items()
    assert names == ("capitals", "beta")  # the task, and the model of its first call
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert any("no header was sent" in w for w in summary["warnings"])

    header = {**log.header, "metadata": {"cosmos": {"scenario": "capitals-s", "condition": "capitals-c"}}}
    post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=header)])
    assert len(_jobs(db, slug, "queued")) == 1
    _parse(db, settings)
    assert _rows(db, slug) == {("capitals-s", "capitals-c"): row}
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert not any("no header was sent" in w for w in summary["warnings"]), summary["warnings"]

    post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=header)])
    assert _jobs(db, slug, "queued") == [] and _live(db, slug).parsed_seq == _live(db, slug).last_seq


def _same_short_model(tmp_path: Path) -> Path:
    """A run folder of the two capitals logs, run on `openai/gpt-4o` and `azure/gpt-4o`: models with one short
    name, which the parse of the folder keeps apart by their full names."""
    from inspect_ai.log import write_eval_log

    root = tmp_path / "run"
    root.mkdir()
    sources = sorted(log for log in (FIXTURES / "inspect").glob("*.eval") if "capitals" in log.name)
    for name, source, model in zip(
        ("a.eval", "b.eval"), sources, ("openai/gpt-4o", "azure/gpt-4o"), strict=True
    ):
        log = read_eval_log(str(source))
        log.eval.model = model
        write_eval_log(log, str(root / name))
    return root


def test_evals_the_final_parse_keeps_apart_stay_apart_while_live(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, tmp_path: Path
):
    """Two logs whose models share a short name: alone, the first is named by the short name; once the second
    log's header comes, both take their full names as the final parse gives them, the first on the rows it
    had (so a comment on it stays), and the upload's final parse keeps the same rows under the same names."""
    root = _same_short_model(tmp_path)
    first, second = logs_under(root)
    run = opened(uploader_client, {})
    slug = run["run_slug"]

    def stream_log(log: LiveLog) -> None:
        for n, sample in enumerate(log.samples):
            announce(client, run, log, sample, "running", header=n == 0)
            send(client, run, wire(sample, log.eval_path))

    stream_log(first)
    run_worker(settings, once=True)
    alone = _keyed_rows(db, slug)
    assert {key[:2] for key in alone} == {("capitals", "gpt-4o")} and len(alone) == len(first.samples)
    key = next(iter(alone))
    commented = alone[key]
    posted = uploader_client.post(
        "/api/comments", json={"target_type": "sample", "target_id": str(commented), "body": "look here"}
    )
    assert posted.status_code == 201, posted.text

    stream_log(second)
    _parse(db, settings)
    live = _keyed_rows(db, slug)
    assert {key[:2] for key in live} == {("capitals", "openai/gpt-4o"), ("capitals", "azure/gpt-4o")}
    assert len(live) == len(first.samples) + len(second.samples) == len(set(live.values()))
    assert live[("capitals", "openai/gpt-4o", *key[2:])] == commented  # renamed in place
    fks = db.scalars(select(LiveSample.sample_fk).where(LiveSample.run_id == run_id(db, slug))).all()
    assert sorted(fks) == sorted(live.values())
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert summary["warnings"] == [] and summary["samples"] == len(live)

    post(client, run, "end", json={"state": "finished"})
    upload(uploader_client, root, {"live_run": slug})
    run_worker(settings, once=True)
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    assert _keyed_rows(db, slug) == live
    assert db.scalars(select(Comment.target_id)).one() == str(commented)


def test_a_sample_whose_names_another_log_takes_keeps_its_row(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """A second eval of the same task and model (another `task_id`) that shares samples with the first is
    `<model> (2)` in the final parse, and the log that sorts first keeps the plain name. When the log that
    sorts first comes second, the sample already parsed moves to `(2)` on its own row, though the newcomer's
    sample (parsed first) asks for the row's old names."""
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    early = LiveLog("a.eval", log.path, {**log.header, "task_id": "second"}, [sample])
    later = LiveLog("b.eval", log.path, {**log.header, "task_id": "first"}, [sample])
    post(client, run, "samples", json=[_sample_item(early, sample, "running")])  # a's live sample first
    post(client, run, "samples", json=[_sample_item(later, sample, "running", eval=later.header)])
    send(client, run, wire(sample, later.eval_path))
    run_worker(settings, once=True)
    [(names, row)] = _rows(db, slug).items()
    assert names == ("capitals", "beta")

    post(client, run, "samples", json=[_sample_item(early, sample, "running", eval=early.header)])
    send(client, run, wire(sample, early.eval_path))
    _parse(db, settings)
    rows = _rows(db, slug)
    assert rows.keys() == {("capitals", "beta"), ("capitals", "beta (2)")}
    assert rows[("capitals", "beta (2)")] == row  # b's sample, on its row
    by_path = dict(
        db.execute(
            select(LiveSample.eval_path, LiveSample.sample_fk).where(LiveSample.run_id == run_id(db, slug))
        ).all()
    )
    assert by_path == {"a.eval": rows[("capitals", "beta")], "b.eval": row}


def test_two_logs_no_header_tells_apart_never_share_a_row(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """Two logs without a header, of one task and model: the same sample of both would take one row. The
    second is told apart by its log's path in its condition, with a warning, until a header tells them apart."""
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    for path in ("a.eval", "b.eval"):
        named = LiveLog(path, log.path, log.header, [sample])
        post(client, run, "samples", json=[_sample_item(named, sample, "running")])
        send(client, run, wire(sample, path))
    run_worker(settings, once=True)
    rows = _rows(db, slug)
    assert rows.keys() == {("capitals", "beta"), ("capitals", "beta (b.eval)")}
    fks = db.scalars(select(LiveSample.sample_fk).where(LiveSample.run_id == run_id(db, slug))).all()
    assert sorted(fks) == sorted(rows.values())
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert any("a sample of another log has the same names" in w for w in summary["warnings"])

    # each is parsed again (more events): neither takes the other's row
    db.execute(update(LiveSample).values(parsed_seq=0))
    db.commit()
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _parse(db, settings)
    assert _rows(db, slug) == rows

    # b's header names it otherwise: it leaves the condition it was told apart by
    other = LiveLog("b.eval", log.path, {**log.header, "model": "mockllm/gamma"}, [sample])
    post(client, run, "samples", json=[_sample_item(other, sample, "running", eval=other.header)])
    _parse(db, settings)
    assert _rows(db, slug) == {
        ("capitals", "beta"): rows[("capitals", "beta")],
        ("capitals", "gamma"): rows[("capitals", "beta (b.eval)")],
    }


def test_a_header_that_lands_while_its_sample_is_parsed_is_applied(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """The header arrives after the job read the old one and before it loads the sample: the re-mark finds
    the sample not yet parsed and leaves it, so the job must not mark it parsed under the old header."""
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    run = opened(uploader_client, {})
    post(client, run, "samples", json=[_sample_item(log, sample, "running")])
    send(client, run, wire(sample, log.eval_path))
    post(client, run, "samples", json=[_sample_item(log, sample, "done")])

    header = {**log.header, "metadata": {"cosmos": {"scenario": "capitals-s", "condition": "capitals-c"}}}
    original = live_parse.parse_live_sample
    sent = []

    def header_lands_meanwhile(*args: Any, **kwargs: Any) -> Any:
        if not sent:
            sent.append(True)
            post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=header)])
        return original(*args, **kwargs)

    monkeypatch.setattr(live_parse, "parse_live_sample", header_lands_meanwhile)
    run_worker(settings, once=True)
    assert sent and list(_rows(db, run["run_slug"])) != [("capitals-s", "capitals-c")]  # the old header's
    live = _live(db, run["run_slug"])
    assert live.parsed_seq < live.last_seq  # still to parse
    monkeypatch.setattr(live_parse, "parse_live_sample", original)
    _parse(db, settings)
    live = _live(db, run["run_slug"])
    assert live.parsed_seq == live.last_seq
    assert list(_rows(db, run["run_slug"])) == [("capitals-s", "capitals-c")]


def _capitals_run(uploader_client: TestClient, client: TestClient):
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    sample = log.samples[0]
    run = opened(uploader_client, {})
    post(client, run, "samples", json=[_sample_item(log, sample, "running")])
    send(client, run, wire(sample, log.eval_path))
    post(client, run, "samples", json=[_sample_item(log, sample, "done")])
    return log, sample, run


def test_a_header_landing_mid_parse_queues_the_next_job_by_itself(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """No manual re-queue: the job that saw the header land leaves a queued job, and that job applies it."""
    log, sample, run = _capitals_run(uploader_client, client)
    slug = run["run_slug"]
    header = {**log.header, "metadata": {"cosmos": {"scenario": "s2", "condition": "c2"}}}
    original = live_parse.parse_live_sample
    sent: list[bool] = []

    def lands(*args: Any, **kwargs: Any) -> Any:
        if not sent:
            sent.append(True)
            post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=header)])
        return original(*args, **kwargs)

    monkeypatch.setattr(live_parse, "parse_live_sample", lands)
    run_worker(settings, once=True)
    assert len(_jobs(db, slug, "queued")) == 1
    _due_now(db, slug)
    run_worker(settings, once=True)
    assert list(_rows(db, slug)) == [("s2", "c2")]
    live = _live(db, slug)
    assert live.parsed_seq == live.last_seq and _jobs(db, slug, "queued") == []


def test_the_same_header_resent_mid_parse_in_another_key_order_does_not_loop(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    log, sample, run = _capitals_run(uploader_client, client)
    slug = run["run_slug"]
    post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=log.header)])
    reordered = dict(reversed(list(log.header.items())))
    original = live_parse.parse_live_sample

    def lands(*args: Any, **kwargs: Any) -> Any:
        post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=reordered)])
        return original(*args, **kwargs)

    monkeypatch.setattr(live_parse, "parse_live_sample", lands)
    _parse(db, settings)
    live = _live(db, slug)
    assert live.parsed_seq == live.last_seq and _jobs(db, slug, "queued") == []


@pytest.mark.parametrize("order", ["retry last", "retry first"])
def test_an_eval_and_its_retry_are_one_sample_as_at_the_final_parse(
    order: str,
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    tmp_path: Path,
):
    """Two logs of one eval (a retry keeps the `task_id`) have the same names whatever their headers say. The
    final parse keeps the later file's sample; so does the provisional one, on one row, in whichever order
    the two arrive, and a thread on that row is still on its sample after the upload."""
    source = next(p for p in sorted((FIXTURES / "inspect").glob("*.eval")) if "capitals" in p.name)
    root = tmp_path / "run"
    root.mkdir()
    (root / "a.eval").write_bytes(source.read_bytes())
    (root / "b.eval").write_bytes(source.read_bytes())
    first, retry = logs_under(root)
    assert first.header["task_id"] == retry.header["task_id"]
    sample = first.samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]

    def held() -> dict[str, int | None]:
        db.expire_all()
        rows = db.execute(
            select(LiveSample.eval_path, LiveSample.sample_fk).where(
                LiveSample.run_id == run_id(db, slug), LiveSample.sample_id == str(sample.id)
            )
        )
        return dict(rows.all())

    for log in (first, retry) if order == "retry last" else (retry, first):
        post(client, run, "samples", json=[_sample_item(log, sample, "running", eval=log.header)])
        send(client, run, wire(sample, log.eval_path))
        post(client, run, "samples", json=[_sample_item(log, sample, "done")])
        _parse(db, settings)
    rows = _rows(db, slug)
    assert [names for names in rows if names[0] == "capitals"] == [("capitals", "beta")], rows
    row = rows[("capitals", "beta")]
    assert held() == {"a.eval": None, "b.eval": row}  # the later file's sample is the one shown
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert any("b.eval: duplicate sample" in w and "also in a.eval" in w for w in summary["warnings"])

    # the earlier log's sample, parsed again, does not take the row back
    db.execute(update(LiveSample).where(LiveSample.eval_path == "a.eval").values(parsed_seq=0))
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _parse(db, settings)
    assert held() == {"a.eval": None, "b.eval": row} and _rows(db, slug) == rows

    posted = uploader_client.post(
        "/api/comments", json={"target_type": "sample", "target_id": str(row), "body": "on the retry"}
    )
    assert posted.status_code == 201, posted.text
    post(client, run, "end", json={"state": "finished"})
    upload(uploader_client, root, {"live_run": slug})
    run_worker(settings, once=True)
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    final = _keyed_rows(db, slug)  # the log's other sample was never streamed: the upload brings it
    assert final[("capitals", "beta", sample.epoch, str(sample.id))] == row  # the same row, the same names
    assert {names[:2] for names in final} == {("capitals", "beta")}
    assert db.scalar(select(Sample.eval_file).where(Sample.id == row)) == "b.eval"
    target = db.scalars(select(Comment.target_id)).one()
    assert int(target) == row and db.get(Sample, row) is not None


def test_names_across_logs_follow_the_final_parses_rule():
    """`renamed_logs` gives only the names that differ from a log's own, as `keep_evals_apart` does for the
    parse of the folder; the samples' keys are read only for evals of one task and model with other ids."""

    def named(path: str, model: str, task_id: str, **header: Any) -> LiveEvalNames:
        return LiveEvalNames(path, {"task": "t", "model": model, "task_id": task_id, **header})

    logs = [
        named("a.eval", "openai/gpt-4o", "1"),
        named("b.eval", "azure/gpt-4o", "2"),
        named("c.eval", "mockllm/m", "3", task_args={"level": 1}),
        named("d.eval", "mockllm/m", "4", task_args={"level": 2}),
        named("e.eval", "mockllm/x", "5", metadata={"cosmos": {"condition": "mine"}}),
        named("f/g.eval", "mockllm/y", "6"),
        LiveEvalNames("h.eval", {"task": "t"}),  # no model: not usable
    ]
    assert renamed_logs(logs, results=False) == {
        "a.eval": ("t", "openai/gpt-4o"),
        "b.eval": ("t", "azure/gpt-4o"),
        "c.eval": ("t (level=1)", "m"),
        "d.eval": ("t (level=2)", "m"),
    }
    assert renamed_logs(logs, results=True) == {}  # the folders name every log
    assert sample_keys_needed(logs, results=False) == []

    retry = [named("a.eval", "mockllm/m", "1"), named("b.eval", "mockllm/m", "1")]
    assert sample_keys_needed(retry, results=False) == [] and renamed_logs(retry, results=False) == {}
    again = [named("b.eval", "mockllm/m", "1"), named("a.eval", "mockllm/m", "2")]
    assert sample_keys_needed(again, results=False) == ["a.eval", "b.eval"]
    assert renamed_logs(again, results=False) == {}  # no samples shared (shards of one eval, as far as known)
    again[0].keys, again[1].keys = {(1, "s1")}, {(1, "s1"), (1, "s2")}
    assert renamed_logs(again, results=False) == {"b.eval": ("t", "m (2)")}  # a sorts first


# --- (f) no message anchors while live (§5.4) ---------------------------------------------------


def _one_live_sample(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
) -> tuple[dict[str, Any], Sample]:
    log = next(log for log in fixture_logs("inspect") if "capitals" in log.eval_path)
    run = opened(uploader_client, {})
    announce(client, run, log, log.samples[0], "running", header=True)
    send(client, run, wire(log.samples[0], log.eval_path))
    run_worker(settings, once=True)
    db.expire_all()
    sample = db.scalars(select(Sample).where(Sample.run_id == run_id(db, run["run_slug"]))).one()
    assert sample.live_state == "running"
    return run, sample


def test_message_anchors_wait_for_the_end(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run, sample = _one_live_sample(uploader_client, client, db, settings)
    slug, sid = run["run_slug"], sample.id

    def comment(target_type: str, target_id: str) -> Any:
        return uploader_client.post(
            "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": "hm"}
        )

    for target_type, target_id in (("message", f"{sid}:branch-0:1"), ("range", f"{sid}:branch-0:0-2")):
        refused = comment(target_type, target_id)
        assert refused.status_code == 409 and "when its run's files are uploaded" in refused.json()["detail"]
    tag = uploader_client.post(
        "/api/tags", json={"target_type": "message", "target_id": f"{sid}:branch-0:1", "tag": "x"}
    )
    assert tag.status_code == 409
    highlight = uploader_client.post(
        "/api/highlights", json={"sample_id": sid, "branch_key": "branch-0", "seq_from": 1}
    )
    assert highlight.status_code == 409
    for target_type, target_id in (("sample", str(sid)), ("run", slug), ("branch", f"{sid}:branch-0")):
        assert comment(target_type, target_id).status_code == 201, target_type
    assert (
        uploader_client.post(
            "/api/tags", json={"target_type": "sample", "target_id": str(sid), "tag": "x"}
        ).status_code
        == 201
    )

    # nor through an import of annotation records (comments and tags alike)
    target = {
        "type": "message",
        "scenario": sample.scenario,
        "condition": sample.condition,
        "epoch": sample.epoch,
        "branch": "branch-0",
        "seq": 1,
    }
    records = [
        {"id": "c-1", "kind": "comment", "target": target, "body": "imported", "author": "someone"},
        {"id": "t-1", "kind": "tag", "target": target, "tags": ["x"], "author": "someone"},
    ]
    imported = uploader_client.post(f"/api/runs/{slug}/annotations", json={"records": records}).json()
    assert imported["created"] == 0
    assert [p["id"] for p in imported["problems"]] == ["c-1", "t-1"]
    assert all("when its run's files are uploaded" in p["reason"] for p in imported["problems"])
    assert db.scalar(select(func.count()).where(Comment.target_type == "message")) == 0

    db.execute(
        update(Run).where(Run.slug == slug).values(status="ready")
    )  # a partial run: closed, its rows kept
    db.commit()
    assert comment("message", f"{sid}:branch-0:1").status_code == 201
    imported = uploader_client.post(f"/api/runs/{slug}/annotations", json={"records": records}).json()
    assert (imported["created"], imported["problems"]) == (2, [])


# --- (g) R15: members only, on every path -------------------------------------------------------


@dataclass
class Live:
    run: dict[str, Any]
    sample: Sample
    uli: User
    agent_id: int


@pytest.fixture
def live(uploader_client: TestClient, client: TestClient, db: Session, settings: Settings) -> Iterator[Live]:
    run, sample = _one_live_sample(uploader_client, client, db, settings)
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "triage", "runner": "bridge"})
    assert made.status_code == 201, made.text
    uli = db.scalars(select(User).where(User.login == "uli")).one()
    yield Live(run, sample, uli, db.scalars(select(Agent.id).where(Agent.handle == "triage")).one())


def _principals(live: Live, db: Session) -> dict[str, Principal]:
    scopes = frozenset({oauth.READ, oauth.COMMENT})
    return {
        "oauth": Principal(user_id=live.uli.id, scopes=scopes, via="Codex", grant_id=None),
        "api token on /mcp": Principal(user_id=live.uli.id, scopes=scopes, via="MCP"),
        "agent token": Principal(
            user_id=live.uli.id,
            scopes=frozenset({oauth.READ, oauth.COMMENT, registry.AGENT}),
            token_project_id=project_id(db),
            agent_id=live.agent_id,
        ),
    }


def _tool(app: FastAPI, principal: Principal, name: str, **arguments: Any) -> dict[str, Any]:
    return run_tool(app.state, principal, name, arguments)


def _visible(admin_client: TestClient, on: bool) -> None:
    response = admin_client.patch(
        "/api/projects/default", json={"settings": {"live": {"visible_to_agents": on}}}
    )
    assert response.status_code == 200, response.text


def test_members_see_the_provisional_sample(
    live: Live, uploader_client: TestClient, viewer_client: TestClient
):
    sid = live.sample.id
    for member in (uploader_client, viewer_client):
        assert member.get(f"/api/samples/{sid}").json()["live_state"] == "running"
        listed = member.get(f"/api/runs/{live.run['run_slug']}").json()["samples"]
        assert [s["live_state"] for s in listed] == ["running"]
        assert member.get(f"/api/samples/{sid}/branches/branch-0/messages").json()["total"] > 0
        assert member.get(f"/api/samples/{sid}/branches/branch-0/events").status_code == 200
        assert member.get(f"/api/samples/{sid}/timelines").status_code == 200
        assert member.get("/api/search", params={"q": "capital"}).json()["total"] > 0


def test_apps_do_not_see_the_provisional_sample(
    live: Live, app: FastAPI, db: Session, admin_client: TestClient
):
    sid = live.sample.id
    for name, principal in _principals(live, db).items():
        for tool, arguments in (
            ("get_sample", {"sample": sid}),
            ("get_messages", {"sample": sid}),
            ("get_timeline", {"sample": sid}),
            ("get_branch_tree", {"sample": sid}),
        ):
            with pytest.raises(registry.ToolError, match="not found"):
                _tool(app, principal, tool, **arguments)
        assert _tool(app, principal, "search", q="capital")["total"] == 0, name
        assert _tool(app, principal, "list_runs")["items"] == [], name
    agent = db.get(Agent, live.agent_id)
    caller = agent_caller(db, app.state.settings, agent)
    with pytest.raises(Exception, match="sample not found"):
        get_sample(db, sid, caller)

    _visible(admin_client, True)
    db.expire_all()
    for name, principal in _principals(live, db).items():
        assert _tool(app, principal, "get_sample", sample=sid)["sample"]["live_state"] == "running", name
        assert _tool(app, principal, "get_messages", sample=sid)["total"] > 0, name
        assert _tool(app, principal, "search", q="capital")["total"] > 0, name
    caller = agent_caller(db, app.state.settings, db.get(Agent, live.agent_id))
    assert get_sample(db, sid, caller)[0].id == sid


def test_share_links_do_not_open_the_provisional_sample(
    live: Live, uploader_client: TestClient, admin_client: TestClient, client: TestClient
):
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    _visible(admin_client, True)  # never opens a share link
    sid = live.sample.id
    made = uploader_client.post("/api/share-links", json={"target_type": "sample", "target_id": str(sid)})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    for path in (
        f"/api/shared/{token}",
        f"/api/shared/{token}/samples/{sid}",
        f"/api/shared/{token}/samples/{sid}/branches/branch-0/messages",
        f"/api/shared/{token}/samples/{sid}/branches/branch-0/events",
    ):
        assert client.get(path).status_code == 404, path
