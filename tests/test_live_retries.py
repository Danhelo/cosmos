"""Two or more logs of one eval while its run is live (a retry keeps the `task_id`): the provisional parse
shows what the final parse of the same files keeps, the later file's sample on one row, in whichever order the
logs and their headers arrive (docs/specs/21-live-runs.md §5.1, `cosmos.ingest.load.load_sample`)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from conftest import upload
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from test_live_parse import (
    FIXTURES,
    LiveLog,
    _keyed_rows,
    _parse,
    _rows,
    _sample_item,
    logs_under,
    opened,
    post,
    run_id,
    send,
    wire,
)

from cosmos.config import Settings
from cosmos.live_runs import queue_parse
from cosmos.models import LiveSample, Run, Sample
from cosmos.worker import run_worker


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs on: a server has them off unless COSMOS_LIVE_RUNS is set (spec 20, R16)."""
    return settings.model_copy(update={"live_runs": True})


def _copies(tmp_path: Path, names: list[str]) -> tuple[Path, dict[str, LiveLog]]:
    source = next(p for p in sorted((FIXTURES / "inspect").glob("*.eval")) if "capitals" in p.name)
    root = tmp_path / "run"
    for name in names:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(source.read_bytes())
    return root, {log.eval_path: log for log in logs_under(root)}


def _held(db: Session, slug: str, sample_id: str) -> dict[str, int | None]:
    db.expire_all()
    return dict(
        db.execute(
            select(LiveSample.eval_path, LiveSample.sample_fk).where(
                LiveSample.run_id == run_id(db, slug), LiveSample.sample_id == sample_id
            )
        ).all()
    )


def _stream(client, run, log: LiveLog, sample, *, header: bool = True, state: str = "done") -> None:
    extra: dict[str, Any] = {"eval": log.header} if header else {}
    post(client, run, "samples", json=[_sample_item(log, sample, "running", **extra)])
    send(client, run, wire(sample, log.eval_path))
    if state != "running":
        post(client, run, "samples", json=[_sample_item(log, sample, state)])


def _comment(http: TestClient, row: int, body: str) -> None:
    posted = http.post("/api/comments", json={"target_type": "sample", "target_id": str(row), "body": body})
    assert posted.status_code == 201, posted.text


def _finish(client, uploader_client, settings, db, run, root, manifest=None) -> dict:
    slug = run["run_slug"]
    post(client, run, "end", json={"state": "finished"})
    upload(uploader_client, root, {**(manifest or {}), "live_run": slug})
    run_worker(settings, once=True)
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    return _keyed_rows(db, slug)


@pytest.mark.parametrize(
    "order",
    ["abc", "acb", "bac", "bca", "cab", "cba"],
)
def test_three_logs_any_order(
    order: str,
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    tmp_path: Path,
):
    root, logs = _copies(tmp_path, ["a.eval", "b.eval", "c.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    for letter in order:
        _stream(client, run, logs[f"{letter}.eval"], sample)
        _parse(db, settings)
    rows = _keyed_rows(db, slug)
    key = ("capitals", "beta", sample.epoch, str(sample.id))
    assert {k[:2] for k in rows} == {("capitals", "beta")}
    row = rows[key]
    assert _held(db, slug, str(sample.id)) == {"a.eval": None, "b.eval": None, "c.eval": row}
    assert db.scalar(select(Sample.eval_file).where(Sample.id == row)) == "c.eval"
    # earlier logs receive more events / reparsed: nothing changes
    db.execute(update(LiveSample).values(parsed_seq=0))
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _parse(db, settings)
    assert _keyed_rows(db, slug) == rows
    _comment(uploader_client, row, "on c")
    final = _finish(client, uploader_client, settings, db, run, root)
    assert final[key] == row
    assert db.scalar(select(Sample.eval_file).where(Sample.id == row)) == "c.eval"


@pytest.mark.parametrize("state", ["running", "error", "dropped"])
def test_later_log_unfinished(
    state: str,
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    tmp_path: Path,
):
    root, logs = _copies(tmp_path, ["a.eval", "b.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    _stream(client, run, logs["a.eval"], sample)
    _parse(db, settings)
    _stream(client, run, logs["b.eval"], sample, state=state)
    _parse(db, settings)
    rows = _keyed_rows(db, slug)
    assert len(rows) == 1
    row = next(iter(rows.values()))
    assert _held(db, slug, str(sample.id)) == {"a.eval": None, "b.eval": row}
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert summary["samples"] == 1
    final = _finish(client, uploader_client, settings, db, run, root)
    assert final[("capitals", "beta", sample.epoch, str(sample.id))] == row


@pytest.mark.parametrize(
    "names", [("x/a.eval", "b.eval"), ("a/x.eval", "a-b/x.eval"), ("a-b/x.eval", "a/x.eval")]
)
@pytest.mark.parametrize("reverse", [False, True])
def test_nested_paths_follow_final_order(
    names: tuple[str, str],
    reverse: bool,
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    tmp_path: Path,
):
    root, logs = _copies(tmp_path, list(names))
    first = logs[names[0]]
    sample = first.samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    for name in reversed(names) if reverse else names:
        _stream(client, run, logs[name], sample)
        _parse(db, settings)
    rows = _keyed_rows(db, slug)
    held = _held(db, slug, str(sample.id))
    [shown_path] = [p for p, fk in held.items() if fk is not None]
    row = next(iter(v for k, v in rows.items() if k[3] == str(sample.id)))
    _comment(uploader_client, row, "here")
    final = _finish(client, uploader_client, settings, db, run, root)
    final_row = [v for k, v in final.items() if k[3] == str(sample.id) and k[2] == sample.epoch]
    assert final_row == [row], (rows, final)
    assert db.scalar(select(Sample.eval_file).where(Sample.id == row)) == shown_path


def test_earlier_header_after_both_fell_back_to_path(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, tmp_path: Path
):
    """a and b stream without headers (b falls back to '(b.eval)'); b's header arrives, then a's. Both headers
    are now known, so the two are one sample to the final parse; the provisional parse should agree."""
    _, logs = _copies(tmp_path, ["a.eval", "b.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    _stream(client, run, logs["a.eval"], sample, header=False)
    _stream(client, run, logs["b.eval"], sample, header=False)
    _parse(db, settings)
    rows = _rows(db, slug)
    assert rows.keys() == {("capitals", "beta"), ("capitals", "beta (b.eval)")}
    _comment(uploader_client, rows[("capitals", "beta (b.eval)")], "on b")
    for path in ("b.eval", "a.eval"):
        log = logs[path]
        post(client, run, "samples", json=[_sample_item(log, sample, "done", eval=log.header)])
        _parse(db, settings)
    after = _rows(db, slug)
    # the final parse has one row, b's sample: the provisional one should too
    assert after.keys() == {("capitals", "beta")}, after
    held = _held(db, slug, str(sample.id))
    assert held == {"a.eval": None, "b.eval": after[("capitals", "beta")]}, held


def test_partial_close_keeps_one_row(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, tmp_path: Path
):
    _, logs = _copies(tmp_path, ["a.eval", "b.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    _stream(client, run, logs["b.eval"], sample)
    _parse(db, settings)
    _stream(client, run, logs["a.eval"], sample)
    _parse(db, settings)
    rows = _keyed_rows(db, slug)
    from cosmos.live_runs import close_partial

    close_partial(db, db.get(Run, run_id(db, slug)))
    db.commit()
    _parse(db, settings)
    assert _keyed_rows(db, slug) == rows and len(rows) == 1
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    assert summary["samples"] == 1


def test_results_layout_two_logs_in_one_folder(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, tmp_path: Path
):
    """ma-auto-evals layout: <scenario>/<condition>/*.eval with a manifest listing scenarios."""
    root, logs = _copies(tmp_path, ["sc/cond/a.eval", "sc/cond/b.eval"])
    import json

    (root / "results.json").write_text(
        json.dumps({"results": [{"scenario": "sc", "condition": "cond", "epoch": 1, "log": "b.eval"}]})
    )
    sample = logs["sc/cond/a.eval"].samples[0]
    manifest = {"scenarios": ["sc"]}
    run = opened(uploader_client, manifest)
    slug = run["run_slug"]
    for path in ("sc/cond/b.eval", "sc/cond/a.eval"):
        _stream(client, run, logs[path], sample)
        _parse(db, settings)
    rows = _keyed_rows(db, slug)
    assert len(rows) == 1, rows
    row = next(iter(rows.values()))
    assert _held(db, slug, str(sample.id)) == {"sc/cond/a.eval": None, "sc/cond/b.eval": row}
    _comment(uploader_client, row, "x")
    final = _finish(client, uploader_client, settings, db, run, root, manifest)
    key = next(iter(rows))
    assert final.get(key) == row, (rows, final)


@pytest.mark.parametrize("order", ["ab", "ba"])
def test_provisional_duplicate_warnings_match_final(
    order: str,
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    tmp_path: Path,
):
    root, logs = _copies(tmp_path, ["a.eval", "b.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    for letter in order:
        _stream(client, run, logs[f"{letter}.eval"], sample)
        _parse(db, settings)
    # a gets parsed again (more events) after it lost the row
    db.execute(update(LiveSample).values(parsed_seq=0))
    queue_parse(db, settings, run_id(db, slug))
    db.commit()
    _parse(db, settings)
    summary = db.scalar(select(Run.summary).where(Run.slug == slug))
    mine = [w for w in summary["warnings"] if f"duplicate sample {sample.id} " in w]
    _finish(client, uploader_client, settings, db, run, root)
    final = db.scalar(select(Run.summary).where(Run.slug == slug))
    theirs = [w for w in final["warnings"] if f"duplicate sample {sample.id} " in w]
    assert mine == theirs, (mine, theirs)


def test_kept_log_renamed_later_gives_the_earlier_sample_back(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, tmp_path: Path
):
    """a and b one sample (b kept, a not loaded). b's header is then sent again naming it otherwise: the two
    are no longer one sample to the final parse, so a's sample must show again on its own row."""
    _, logs = _copies(tmp_path, ["a.eval", "b.eval"])
    sample = logs["a.eval"].samples[0]
    run = opened(uploader_client, {})
    slug = run["run_slug"]
    for path in ("a.eval", "b.eval"):
        _stream(client, run, logs[path], sample)
        _parse(db, settings)
    assert _held(db, slug, str(sample.id))["a.eval"] is None
    b = logs["b.eval"]
    header = {**b.header, "metadata": {"cosmos": {"scenario": "s", "condition": "c"}}}
    post(client, run, "samples", json=[_sample_item(b, sample, "done", eval=header)])
    _parse(db, settings)
    rows = _rows(db, slug)
    assert rows.keys() == {("capitals", "beta"), ("s", "c")}, rows
    held = _held(db, slug, str(sample.id))
    assert held["a.eval"] is not None and held["b.eval"] is not None, held
