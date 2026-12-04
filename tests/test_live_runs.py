"""Live runs, work package 21-A (docs/specs/21-live-runs.md): the run key, opening a live run, its samples,
events and end, the adoption by an upload, the worker's sweep, and the rules of §6 and spec 20 that this
package implements (R9 scan per batch, R10 the run key, R13 caps, R15 members only, R16 the site switch)."""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from conftest import bearer, collect_files, dev_login, project_id, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, delete, func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from cosmos import live_runs, migrations, oauth, worker
from cosmos.agents import inbox, mentions
from cosmos.agents.service import agent_caller
from cosmos.api import live_runs as live_api
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.health import refresh_run_health
from cosmos.mcp import registry
from cosmos.mcp.server import Principal, run_tool
from cosmos.models import (
    Agent,
    Branch,
    GitHubInstallation,
    Intervention,
    Job,
    LiveEval,
    LiveSample,
    Mention,
    Message,
    Project,
    ProjectMember,
    ProjectRepo,
    Run,
    RunEvent,
    RunKey,
    Sample,
    Study,
    User,
)
from cosmos.projects import usage_bytes
from cosmos.scan import scan_text
from cosmos.worker import run_worker


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs on: a server has them off unless COSMOS_LIVE_RUNS is set (spec 20, R16)."""
    return settings.model_copy(update={"live_runs": True})


FIXTURES = Path(__file__).parent / "fixtures"
EVAL = "release_team/l1/log.eval"
KEY = r"cosk_[a-z0-9]{8}_[a-z0-9]{32}"


# --- helpers ----------------------------------------------------------------------------------


def opened(http: TestClient, **body: Any) -> dict[str, Any]:
    response = http.post("/api/live-runs", json={"manifest": {"name": "live one"}, **body})
    assert response.status_code == 201, response.text
    return response.json()


def gz(lines: list[Any]) -> bytes:
    return gzip.compress("\n".join(json.dumps(line) for line in lines).encode())


def event(seq: int, sample: str = "s1", epoch: int = 1, path: str = EVAL, **data: Any) -> dict[str, Any]:
    return {
        "sample": [path, sample, epoch],
        "seq": seq,
        "event": {"event": "info", "data": data or {"n": seq}},
    }


def send(client: TestClient, run: dict[str, Any], lines: list[Any], key: str | None = None) -> Any:
    return client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=gz(lines), headers=bearer(key or run["run_key"])
    )


def samples(
    client: TestClient, run: dict[str, Any], items: list[dict[str, Any]], key: str | None = None
) -> Any:
    return client.post(
        f"/api/live-runs/{run['run_slug']}/samples", json=items, headers=bearer(key or run["run_key"])
    )


def announce(state: str = "running", sample: str = "s1", **extra: Any) -> dict[str, Any]:
    return {
        "eval_path": EVAL,
        "task": "release_team",
        "sample_id": sample,
        "epoch": 1,
        "state": state,
        **extra,
    }


def stored_bytes(db: Session, slug: str) -> int:
    return db.scalar(
        select(func.sum(func.octet_length(RunEvent.data)))
        .join(LiveSample, LiveSample.id == RunEvent.live_sample_id)
        .join(Run, Run.id == LiveSample.run_id)
        .where(Run.slug == slug)
    )


def run_row(db: Session, slug: str) -> Run:
    db.expire_all()
    found = db.scalar(select(Run).where(Run.slug == slug))
    assert found is not None
    return found


def stored(db: Session, slug: str) -> int:
    return db.scalar(
        select(func.count())
        .select_from(RunEvent)
        .join(LiveSample, LiveSample.id == RunEvent.live_sample_id)
        .join(Run, Run.id == LiveSample.run_id)
        .where(Run.slug == slug)
    )


def custom_client(
    make_app: Callable[..., FastAPI], settings: Settings, login: str | None = None, **update_: Any
):
    app = make_app(settings.model_copy(update=update_))
    client = TestClient(app)
    if login:
        dev_login(client, login, "uploader")
    return client


# --- open -------------------------------------------------------------------------------------


def test_open_returns_slug_url_and_key_once(uploader_client: TestClient, db: Session):
    body = opened(uploader_client, client={"inspect": "0.3.286", "plugin": "0.1"}, samples_total=36)
    assert set(body) == {"run_slug", "url", "run_key"}
    assert body["url"] == f"http://testserver/runs/{body['run_slug']}"
    assert re.fullmatch(KEY, body["run_key"])
    run = run_row(db, body["run_slug"])
    assert run.status == "running" and run.partial is False and run.name == "live one"
    assert run.live["samples_total"] == 36 and run.live["stream"] == "on"
    assert run.live["client"] == {"inspect": "0.3.286", "plugin": "0.1"}
    key = db.scalar(select(RunKey).where(RunKey.run_id == run.id))
    assert key.expires_at is None and body["run_key"] not in key.key_hash  # only the hash is stored

    detail = uploader_client.get(f"/api/runs/{body['run_slug']}").json()
    assert detail["status"] == "running" and detail["partial"] is False
    assert detail["live"]["samples_total"] == 36 and detail["live"]["counts"]["total"] == 36
    assert "steer" not in detail["live"]
    listed = uploader_client.get("/api/runs", params={"status": "running"}).json()
    assert [r["slug"] for r in listed["items"]] == [body["run_slug"]]
    for payload in (detail, listed):
        assert body["run_key"] not in json.dumps(payload)


def test_open_needs_the_uploader_role(viewer_client: TestClient, client: TestClient):
    assert viewer_client.post("/api/live-runs", json={"manifest": {}}).status_code == 403
    assert client.post("/api/live-runs", json={"manifest": {}}).status_code == 401


def test_open_with_an_upload_token(client: TestClient, make_user, make_token):
    token = make_token(make_user("uploady"), scope="upload")
    response = client.post("/api/live-runs", json={"manifest": {}}, headers=bearer(token))
    assert response.status_code == 201


def test_open_refuses_a_manifest_with_a_secret(uploader_client: TestClient, db: Session):
    response = uploader_client.post("/api/live-runs", json={"manifest": {"note": "AKIAABCDEFGHIJKLMNOP"}})
    assert response.status_code == 422
    assert "AKIA…" in response.json()["detail"] and "AKIAABCDEFGHIJKLMNOP" not in response.json()["detail"]
    assert db.scalar(select(func.count()).select_from(Run)) == 0


def test_site_switch_turns_the_endpoints_off(make_app, settings: Settings, uploader_client: TestClient):
    run = opened(uploader_client)
    off = custom_client(make_app, settings, "uli", live_runs=False)
    refused = off.post("/api/live-runs", json={"manifest": {}})
    assert refused.status_code == 409 and "COSMOS_LIVE_RUNS" in refused.json()["detail"]
    assert send(off, run, [event(1)]).status_code == 409
    assert samples(off, run, [announce()]).status_code == 409
    assert (
        off.post(
            f"/api/live-runs/{run['run_slug']}/end",
            json={"state": "finished"},
            headers=bearer(run["run_key"]),
        ).status_code
        == 409
    )


# --- the run key (R10) ------------------------------------------------------------------------


def test_key_opens_its_run_only(uploader_client: TestClient, client: TestClient, db: Session):
    first, second = opened(uploader_client), opened(uploader_client)
    assert send(client, first, [event(1)], key=second["run_key"]).status_code == 403
    assert (
        client.post(f"/api/live-runs/{first['run_slug']}/events", content=gz([event(1)])).status_code == 401
    )
    wrong = "cosk_abcd1234_" + "0" * 32
    assert send(client, first, [event(1)], key=wrong).status_code == 401
    # an upload or API token is not a run key
    assert send(client, first, [event(1)], key="cos_abcd1234_" + "0" * 32).status_code == 401
    # nor is a run key anything else: the read API refuses it
    assert client.get(f"/api/runs/{first['run_slug']}", headers=bearer(first["run_key"])).status_code == 401
    assert stored(db, first["run_slug"]) == 0


def test_key_expires_24_hours_after_the_end(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    ended = client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "finished"}, headers=bearer(run["run_key"])
    )
    assert ended.status_code == 200 and ended.json() == {"status": "running", "end_state": "finished"}
    again = client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "error"}, headers=bearer(run["run_key"])
    )
    assert again.json() == {"status": "running", "end_state": "finished"}  # the first end is kept
    row = run_row(db, run["run_slug"])
    assert row.live["end_state"] == "finished" and row.live["ended_at"]
    key = db.scalar(select(RunKey).where(RunKey.run_id == row.id))
    assert timedelta(hours=23) < key.expires_at - utcnow() <= timedelta(hours=24)
    assert send(client, run, [event(1)]).status_code == 200  # a late flush after the end still lands
    db.execute(update(RunKey).where(RunKey.id == key.id).values(expires_at=utcnow() - timedelta(seconds=1)))
    db.commit()
    assert send(client, run, [event(2)]).status_code == 401


@pytest.mark.parametrize("loss", ["disabled", "removed", "viewer", "project deleted"])
def test_key_dies_with_its_openers_access(
    uploader_client: TestClient, client: TestClient, db: Session, loss: str
):
    run = opened(uploader_client)
    assert send(client, run, [event(1)]).status_code == 200
    row = run_row(db, run["run_slug"])
    if loss == "disabled":
        db.execute(update(User).where(User.id == row.uploader_id).values(disabled=True))
    elif loss == "removed":
        db.execute(delete(ProjectMember).where(ProjectMember.user_id == row.uploader_id))
    elif loss == "viewer":
        db.execute(
            update(ProjectMember).where(ProjectMember.user_id == row.uploader_id).values(role="viewer")
        )
    else:
        db.execute(update(Project).where(Project.id == row.project_id).values(deleted_at=utcnow()))
    db.commit()
    refused = send(client, run, [event(2)])
    assert refused.status_code == 403 and "can no longer upload" in refused.json()["detail"]
    assert samples(client, run, [announce()]).status_code == 403
    end = client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "finished"}, headers=bearer(run["run_key"])
    )
    assert end.status_code == 403
    assert stored(db, run["run_slug"]) == 1


def test_a_ci_runs_key_needs_its_repository_link(
    uploader_client: TestClient, db: Session, settings: Settings
):
    run = run_row(db, opened(uploader_client)["run_slug"])
    run.source = {"via": "ci", "repository_id": 4242}
    db.add(GitHubInstallation(id=77, account_login="org", account_type="Organization"))
    link = ProjectRepo(
        project_id=run.project_id, full_name="org/evals", github_repo_id=4242, installation_id=77
    )
    db.add(link)
    db.commit()
    assert live_runs.opener_may_upload(db, settings, run)
    link.ci = {"upload": False}  # the repository no longer takes uploads from its workflows
    db.commit()
    assert not live_runs.opener_may_upload(db, settings, run)
    link.ci, link.active = {}, False
    db.commit()
    assert not live_runs.opener_may_upload(db, settings, run)


def test_key_is_never_logged(
    uploader_client: TestClient, client: TestClient, caplog: pytest.LogCaptureFixture
):
    caplog.set_level(logging.DEBUG)
    run = opened(uploader_client)
    samples(client, run, [announce()])
    send(client, run, [event(1)])
    client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "error"}, headers=bearer(run["run_key"])
    )
    assert run["run_key"] not in caplog.text
    assert scan_text(run["run_key"]) == "cosk_"


def test_rate_limit_per_key_not_the_users(make_app, settings: Settings):
    app_client = custom_client(make_app, settings, "uli", live_rate_per_minute=3, rate_limit_per_minute=3)
    run = opened(app_client)  # counted toward uli's own limit: 1 of 3
    for seq in (1, 2, 3):
        assert send(app_client, run, [event(seq)]).status_code == 200
    limited = send(app_client, run, [event(4)])
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) >= 1
    # the key's requests did not use uli's bucket
    assert app_client.get("/api/runs").status_code == 200
    assert app_client.get("/api/runs").status_code == 200


# --- samples ----------------------------------------------------------------------------------


def test_samples_announce_and_end(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client, samples_total=3)
    assert samples(client, run, [announce(), announce(sample="s2")]).status_code == 204
    assert (
        samples(client, run, [announce("done"), announce("error", sample="s2", error="boom")]).status_code
        == 204
    )
    rows = {s.sample_id: s for s in db.scalars(select(LiveSample).order_by(LiveSample.sample_id))}
    assert (
        rows["s1"].state == "done" and rows["s1"].ended_at is not None and rows["s1"].task == "release_team"
    )
    assert rows["s2"].state == "error"
    counts = run_row(db, run["run_slug"]).live["counts"]
    assert counts == {"total": 3, "running": 0, "done": 1, "error": 1, "dropped": 0}


def test_samples_refuse_bad_paths_and_secrets(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    assert samples(client, run, [{**announce(), "eval_path": "../etc/passwd.eval"}]).status_code == 400
    assert samples(client, run, [{**announce(), "eval_path": "logs/a.txt"}]).status_code == 400
    hit = samples(client, run, [announce("error", error="key AKIAABCDEFGHIJKLMNOP")])
    assert hit.status_code == 422 and "AKIA…" in hit.json()["detail"]
    assert "AKIAABCDEFGHIJKLMNOP" not in hit.text
    assert samples(client, run, [{**announce(), "extra": 1}]).status_code == 422
    assert db.scalar(select(func.count()).select_from(LiveSample)) == 0


def test_samples_carry_their_logs_header(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    header = {"task": "release_team", "model": "mockllm/model", "eval_id": "e1", "metadata": {"n": 1}}
    assert samples(client, run, [announce(eval=header), announce(sample="s2")]).status_code == 204
    (row,) = db.scalars(select(LiveEval)).all()
    assert (row.eval_path, row.header) == (EVAL, header)
    # a later header for the same log replaces it; another log gets its own
    other = "release_team/l0/log.eval"
    newer = {**header, "metadata": {"n": 2}}
    assert (
        samples(
            client, run, [announce("done", eval=newer), {**announce(eval=header), "eval_path": other}]
        ).status_code
        == 204
    )
    db.expire_all()
    assert {r.eval_path: r.header["metadata"]["n"] for r in db.scalars(select(LiveEval))} == {
        EVAL: 2,
        other: 1,
    }


def test_a_logs_header_is_scanned_and_capped(
    uploader_client: TestClient, client: TestClient, db: Session, monkeypatch
):
    run = opened(uploader_client)
    hit = samples(client, run, [announce(eval={"task_args": {"key": "AKIAABCDEFGHIJKLMNOP"}})])
    assert hit.status_code == 422 and "AKIAABCDEFGHIJKLMNOP" not in hit.text
    big = samples(client, run, [announce(eval={"metadata": {"pad": "x" * live_api.MAX_HEADER_BYTES}})])
    assert big.status_code == 413 and "eval header" in big.json()["detail"]
    # a refused call stores nothing of itself, its sample included
    assert db.scalar(select(func.count()).select_from(LiveEval)) == 0
    assert db.scalar(select(func.count()).select_from(LiveSample)) == 0
    monkeypatch.setattr(live_api, "MAX_LIVE_EVALS", 1)
    assert samples(client, run, [announce(eval={"task": "a"})]).status_code == 204
    more = samples(client, run, [{**announce(eval={"task": "b"}), "eval_path": "b/c/log.eval"}])
    assert more.status_code == 413 and "at most 1 logs" in more.json()["detail"]
    assert samples(client, run, [announce(eval={"task": "a2"})]).status_code == 204  # a known log: replaced


# --- events -----------------------------------------------------------------------------------


def test_events_are_stored_once_by_sample_and_seq(
    uploader_client: TestClient, client: TestClient, db: Session
):
    run = opened(uploader_client)
    samples(client, run, [announce()])
    first = send(client, run, [event(1), event(2), event(1, sample="s2")])
    assert first.status_code == 200 and first.json() == {"accepted": 3, "duplicate": 0, "ignored": 0}
    retried = send(client, run, [event(1), event(2), event(3), event(3)])
    assert retried.json() == {"accepted": 1, "duplicate": 3, "ignored": 0}
    assert stored(db, run["run_slug"]) == 4
    s1 = db.scalar(select(LiveSample).where(LiveSample.sample_id == "s1"))
    assert s1.last_seq == 3 and s1.bytes > 0
    data = db.scalar(select(RunEvent.data).where(RunEvent.live_sample_id == s1.id, RunEvent.seq == 2))
    assert json.loads(gzip.decompress(data)) == event(2)  # the line as received
    live = run_row(db, run["run_slug"]).live
    assert live["last_event_at"] and live["counts"]["running"] == 2  # s2 was created by its first event


def test_events_call_the_provisional_parse_seam(
    uploader_client: TestClient, client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    seen: list[str] = []
    monkeypatch.setattr(
        "cosmos.api.live_runs.batch_stored", lambda db, settings, sample: seen.append(sample.sample_id)
    )
    run = opened(uploader_client)
    send(client, run, [event(1), event(1, sample="s2")])
    send(client, run, [event(1)])  # all duplicates: nothing stored, no parse
    assert sorted(seen) == ["s1", "s2"]


# mtime=0: the bodies are the tests' ids, which must be the same in every pytest-xdist worker
@pytest.mark.parametrize(
    ("body", "status"),
    [
        (b"not gzip", 400),
        (gzip.compress(b"{not json", mtime=0), 400),
        (gzip.compress(b'{"sample": ["a.eval", "s", 1], "seq": 0, "event": {}}', mtime=0), 400),
        (gzip.compress(b'{"sample": ["a.eval", "s"], "seq": 1, "event": {}}', mtime=0), 400),
        (gzip.compress(b'{"sample": ["a.eval", "s", 1], "seq": 1, "event": "x"}', mtime=0), 400),
        (gzip.compress(b'{"sample": ["../a.eval", "s", 1], "seq": 1, "event": {}}', mtime=0), 400),
        (gzip.compress(b'{"sample": ["a.eval", "s", 1], "seq": 1, "event": {}, "more": 1}', mtime=0), 400),
        (gzip.compress(b"{}", mtime=0)[:-4], 400),
        (gzip.compress(b"", mtime=0) + b"trailing", 400),
    ],
)
def test_events_refuse_malformed_batches(
    uploader_client: TestClient, client: TestClient, db: Session, body: bytes, status: int
):
    run = opened(uploader_client)
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=body, headers=bearer(run["run_key"])
    )
    assert response.status_code == status, response.text
    assert stored(db, run["run_slug"]) == 0


def test_events_read_every_gzip_member(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    lines = [json.dumps(event(seq)).encode() + b"\n" for seq in (1, 2, 3)]
    body = b"".join(gzip.compress(line) for line in lines)
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=body, headers=bearer(run["run_key"])
    )
    assert response.json() == {"accepted": 3, "duplicate": 0, "ignored": 0}
    assert stored(db, run["run_slug"]) == 3
    # the cap holds across members
    half = gzip.compress(b" " * (33 * 1024 * 1024))
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=half + half, headers=bearer(run["run_key"])
    )
    assert response.status_code == 413 and "expands" in response.json()["detail"]


def test_events_take_more_than_the_default_body_limit(uploader_client: TestClient, client: TestClient):
    """A batch of events may be 4 MB (spec 21 §3.2), past COSMOS_MAX_REQUEST_MB's 2: the body limit leaves the
    route to bound its own body (`cosmos.api.body_limit.UNBOUNDED_ROUTES`)."""
    run = opened(uploader_client)
    lines = [event(seq, text=os.urandom(30_000).hex()) for seq in range(1, 101)]
    body = gz(lines)
    assert 3 * 1024 * 1024 < len(body) < 4 * 1024 * 1024
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=body, headers=bearer(run["run_key"])
    )
    assert response.status_code == 200, response.text
    assert response.json()["accepted"] == 100


def test_events_body_cap(uploader_client: TestClient, client: TestClient):
    run = opened(uploader_client)
    big = b"\x1f\x8b" + os.urandom(4 * 1024 * 1024)
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=big, headers=bearer(run["run_key"])
    )
    assert response.status_code == 413 and "4 MB" in response.json()["detail"]
    bomb = gzip.compress(b" " * (65 * 1024 * 1024))
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/events", content=bomb, headers=bearer(run["run_key"])
    )
    assert response.status_code == 413 and "expands" in response.json()["detail"]


def test_secret_in_an_event_refuses_the_batch_and_drops_the_sample(
    uploader_client: TestClient, client: TestClient, db: Session
):
    run = opened(uploader_client)
    samples(client, run, [announce(), announce(sample="s2")])
    planted = "sk-ant-api03-" + "Q" * 40
    response = send(client, run, [event(1), event(1, sample="s2", text=f"the key is {planted}")])
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert "sk-ant-" in detail and "sample s2" in detail and planted not in response.text
    assert stored(db, run["run_slug"]) == 0  # the whole batch, the clean line too
    states = dict(db.execute(select(LiveSample.sample_id, LiveSample.state)).all())
    assert states == {"s1": "running", "s2": "dropped"}
    # the dropped sample's stream is over; the other one goes on
    assert send(client, run, [event(1), event(2, sample="s2")]).json() == {
        "accepted": 1,
        "duplicate": 0,
        "ignored": 1,
    }
    assert samples(client, run, [announce(sample="s2")]).status_code == 204
    assert (
        db.scalar(
            select(LiveSample.state)
            .where(LiveSample.sample_id == "s2")
            .execution_options(populate_existing=True)
        )
        == "dropped"
    )


@pytest.mark.parametrize("where", ["sample_id", "eval_path"])
def test_secret_in_a_sample_key_is_neither_stored_nor_echoed(
    uploader_client: TestClient, client: TestClient, db: Session, where: str
):
    run = opened(uploader_client)
    planted = "sk-ant-api03-" + "Q" * 40
    line = event(1, sample=planted) if where == "sample_id" else event(1, path=f"t/{planted}/log.eval")
    response = send(client, run, [event(1), line])
    assert response.status_code == 422
    assert "sk-ant-" in response.json()["detail"] and "line 2" in response.json()["detail"]
    assert planted not in response.text
    assert db.scalar(select(func.count()).select_from(LiveSample)) == 0
    assert stored(db, run["run_slug"]) == 0


def test_sample_cap_drops_its_stream(make_app, settings: Settings, db: Session):
    capped = custom_client(make_app, settings, "uli", live_max_sample_mb=1)
    run = opened(capped)
    noise = os.urandom(1200 * 1024).hex()  # hex: incompressible past 1 MB, and matches no scan pattern
    response = send(capped, run, [event(1, blob=noise)])
    assert response.status_code == 413 and "COSMOS_LIVE_MAX_SAMPLE_MB" in response.json()["detail"]
    assert db.scalar(select(LiveSample.state)) == "dropped" and stored(db, run["run_slug"]) == 0


def test_run_cap_refuses_the_batch(make_app, settings: Settings, db: Session):
    capped = custom_client(make_app, settings, "uli", live_max_run_mb=1)
    run = opened(capped)
    noise = lambda: os.urandom(700 * 1024).hex()
    assert send(capped, run, [event(1, blob=noise())]).status_code == 200
    response = send(capped, run, [event(1, sample="s2", blob=noise())])
    assert response.status_code == 413 and "COSMOS_LIVE_MAX_RUN_MB" in response.json()["detail"]
    assert stored(db, run["run_slug"]) == 1


def test_unzipped_sample_cap_drops_its_stream(make_app, settings: Settings, db: Session):
    """Events that compress to almost nothing are capped by what they expand to: what the worker's parse of
    the sample reads and holds."""
    capped = custom_client(make_app, settings, "uli", live_max_sample_unzipped_mb=1)
    run = opened(capped)
    assert send(capped, run, [event(1, blob="x" * 600 * 1024)]).status_code == 200
    live = db.scalar(select(LiveSample))
    assert live.unzipped_bytes > 600 * 1024 and live.bytes < 16 * 1024
    response = send(capped, run, [event(2, blob="x" * 600 * 1024)])
    assert response.status_code == 413
    assert "COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB" in response.json()["detail"]
    db.expire_all()
    assert db.scalar(select(LiveSample.state)) == "dropped" and stored(db, run["run_slug"]) == 1
    assert send(capped, run, [event(3)]).json() == {"accepted": 0, "duplicate": 0, "ignored": 1}


def test_unzipped_run_cap_refuses_the_batch(make_app, settings: Settings, db: Session):
    capped = custom_client(make_app, settings, "uli", live_max_run_unzipped_mb=1)
    run = opened(capped)
    assert send(capped, run, [event(1, blob="x" * 600 * 1024)]).status_code == 200
    response = send(capped, run, [event(1, sample="s2", blob="x" * 600 * 1024)])
    assert response.status_code == 413 and "COSMOS_LIVE_MAX_RUN_UNZIPPED_MB" in response.json()["detail"]
    assert stored(db, run["run_slug"]) == 1
    assert db.scalar(select(LiveSample.id).where(LiveSample.sample_id == "s2")) is None  # nothing of it kept


def test_events_count_toward_the_quota(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    send(client, run, [event(1), event(2)])
    pid = project_id(db)
    held = db.scalar(select(func.sum(func.octet_length(RunEvent.data))))
    assert usage_bytes(db, [pid]) == {pid: held}
    db.execute(update(Project).where(Project.id == pid).values(quota_bytes=held + 10))
    db.commit()
    assert send(client, run, [event(3, blob="x" * 500)]).status_code == 507


def test_the_adopting_upload_does_not_pay_for_its_runs_own_events(
    uploader_client: TestClient, client: TestClient, db: Session
):
    """The live events count toward the quota until the final parse deletes them; the upload that adopts the
    run brings the files that replace them, so its quota checks (at the start and for each blob) leave them
    out. Any other upload pays for them, and for another live run's events."""
    ours, theirs = opened(uploader_client), opened(uploader_client)
    events = lambda: os.urandom(64 * 1024).hex()  # incompressible, matches no scan pattern
    send(client, ours, [event(1, blob=events())])
    send(client, theirs, [event(1, blob=events())])
    pid = project_id(db)
    ours_bytes, theirs_bytes = stored_bytes(db, ours["run_slug"]), stored_bytes(db, theirs["run_slug"])
    files = sum(len(data) for data in collect_files(FIXTURES / "rollback").values())
    assert usage_bytes(db, [pid]) == {pid: ours_bytes + theirs_bytes}

    def quota(size: int) -> None:
        db.execute(update(Project).where(Project.id == pid).values(quota_bytes=size))
        db.commit()

    body = _announce(FIXTURES / "rollback", {"live_run": ours["run_slug"]})
    quota(files + theirs_bytes - 1)  # another live run's events still count
    refused = uploader_client.post("/api/uploads", json=body)
    assert refused.status_code == 507, refused.text
    quota(files + theirs_bytes)  # the files, and the other run's events: ours are left out
    plain = uploader_client.post("/api/uploads", json=_announce(FIXTURES / "rollback", {}))
    assert plain.status_code == 507  # an upload that adopts nothing pays for every run's events
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": ours["run_slug"]})  # the blobs too
    assert slug == ours["run_slug"] and run_row(db, slug).status == "queued"


def test_ended_run_takes_no_more_events(uploader_client: TestClient, client: TestClient, db: Session):
    run = opened(uploader_client)
    db.execute(update(Run).where(Run.slug == run["run_slug"]).values(status="uploading"))
    db.commit()
    assert send(client, run, [event(1)]).status_code == 409
    assert samples(client, run, [announce()]).status_code == 409
    ended = client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "finished"}, headers=bearer(run["run_key"])
    )
    assert ended.json() == {"status": "uploading", "end_state": None}  # left as it is


def test_end_refuses_an_unknown_state(uploader_client: TestClient, client: TestClient):
    run = opened(uploader_client)
    response = client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "done"}, headers=bearer(run["run_key"])
    )
    assert response.status_code == 422


# --- adoption by the upload (§5.2) ------------------------------------------------------------


def test_upload_adopts_the_live_run(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client)
    samples(client, run, [announce()])
    send(client, run, [event(1), event(2)])
    client.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "finished"}, headers=bearer(run["run_key"])
    )
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": run["run_slug"]}, finish=False)
    assert slug == run["run_slug"]
    row = run_row(db, slug)
    assert row.status == "uploading" and row.live["stream"] == "off" and row.live["opened_at"]
    assert send(client, run, [event(3)]).status_code == 409  # a key cannot rewrite it now
    # an interrupted upload is resumed as usual
    resumed = uploader_client.post("/api/uploads", json=_announce(FIXTURES / "rollback", {"live_run": slug}))
    assert resumed.status_code == 200 and resumed.json()["resumed"] and resumed.json()["run_slug"] == slug
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"
    assert db.scalar(select(func.count()).select_from(Run)) == 1

    run_worker(settings, once=True)
    row = run_row(db, slug)
    assert row.status == "ready" and row.live["end_state"] == "finished"
    assert db.scalar(select(func.count()).select_from(LiveSample)) == 0 and stored(db, slug) == 0
    assert db.scalar(select(func.count()).where(Sample.run_id == row.id, Sample.live_state.is_not(None))) == 0
    assert db.scalar(select(func.count()).where(Sample.run_id == row.id)) == 3


def test_adoption_checks_project_user_and_status(
    uploader_client: TestClient, new_client, make_project, db: Session
):
    run = opened(uploader_client)
    files = FIXTURES / "rollback"
    other = new_client("ulla", "uploader")
    response = other.post("/api/uploads", json=_announce(files, {"live_run": run["run_slug"]}))
    assert response.status_code == 403 and "someone else" in response.json()["detail"]

    make_project("second")
    both = new_client("bo", "uploader")
    dev_login(both, "bo", "uploader", "second")
    theirs = opened(both, manifest={"project": "default"})
    response = both.post(
        "/api/uploads", json=_announce(files, {"live_run": theirs["run_slug"], "project": "second"})
    )
    assert response.status_code == 422 and "another project" in response.json()["detail"]

    response = uploader_client.post("/api/uploads", json=_announce(files, {"live_run": "nosuchrun"}))
    assert response.status_code == 404

    db.execute(update(Run).where(Run.slug == run["run_slug"]).values(status="ready"))
    db.commit()
    response = uploader_client.post("/api/uploads", json=_announce(files, {"live_run": run["run_slug"]}))
    assert response.status_code == 409 and "not a running live run" in response.json()["detail"]
    assert db.scalar(select(func.count()).select_from(Run)) == 2  # nothing new was made


def _announce(run_dir: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    files = collect_files(run_dir)
    return {
        "manifest": manifest,
        "files": [
            {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
            for path, data in files.items()
        ],
    }


# --- provisional rows (as 21-B will write them) -------------------------------------------------


def provisional_sample(db: Session, slug: str) -> Sample:
    """A live sample's provisional rows, as the provisional parse will write them: a sample, a branch, three
    messages and an intervention."""
    run = run_row(db, slug)
    sample = Sample(
        run_id=run.id, scenario="release_team", condition="l1", epoch=1, sample_id="s1", live_state="running"
    )
    db.add(sample)
    db.flush()
    db.add(Branch(sample_id=sample.id, branch_key="branch-0", idx=0))
    for seq in (1, 2, 3):
        db.add(
            Message(
                sample_fk=sample.id,
                branch_key="branch-0",
                seq=seq,
                kind="chat",
                role="user",
                content=f"zebra crossing {seq}",
            )
        )
    db.add(Intervention(sample_fk=sample.id, branch_key="branch-0", sequence=1, op="halt", outcome="applied"))
    db.commit()
    return sample


def test_sample_payloads_and_messages_after(uploader_client: TestClient, db: Session):
    run = opened(uploader_client)
    sample = provisional_sample(db, run["run_slug"])
    detail = uploader_client.get(f"/api/samples/{sample.id}").json()
    assert detail["live_state"] == "running"
    listed = uploader_client.get(f"/api/runs/{run['run_slug']}").json()["samples"]
    assert [s["live_state"] for s in listed] == ["running"]
    url = f"/api/samples/{sample.id}/branches/branch-0/messages"
    assert [m["seq"] for m in uploader_client.get(url).json()["items"]] == [1, 2, 3]
    after = uploader_client.get(url, params={"after": 1}).json()
    assert [m["seq"] for m in after["items"]] == [2, 3] and after["total"] == 2
    assert uploader_client.get(url, params={"after": 3}).json()["items"] == []
    assert uploader_client.get(url, params={"after": -1}).status_code == 422


# --- R15: members only ------------------------------------------------------------------------


@dataclass
class Live:
    run: dict[str, Any]
    sample: Sample
    uli: User
    agent_id: int


@pytest.fixture
def live(uploader_client: TestClient, admin_client: TestClient, db: Session) -> Iterator[Live]:
    run = opened(uploader_client)
    sample = provisional_sample(db, run["run_slug"])
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "triage", "runner": "bridge"})
    assert made.status_code == 201, made.text
    uli = db.scalar(select(User).where(User.login == "uli"))
    yield Live(run, sample, uli, db.scalar(select(Agent.id).where(Agent.handle == "triage")))


def tool(app: FastAPI, principal: Principal, name: str, **arguments: Any) -> dict[str, Any]:
    return run_tool(app.state, principal, name, arguments)


def principals(live: Live, db: Session) -> dict[str, Principal]:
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


def set_visible(admin_client: TestClient, on: bool) -> None:
    response = admin_client.patch(
        "/api/projects/default", json={"settings": {"live": {"visible_to_agents": on}}}
    )
    assert response.status_code == 200, response.text
    assert response.json()["settings"]["live"] == {"visible_to_agents": on}


def test_members_see_a_live_run(live: Live, uploader_client: TestClient, viewer_client: TestClient):
    for member in (uploader_client, viewer_client):
        assert member.get(f"/api/runs/{live.run['run_slug']}").status_code == 200
        assert member.get(f"/api/samples/{live.sample.id}").status_code == 200
        hits = member.get("/api/search", params={"q": "zebra"}).json()
        assert hits["total"] == 3
        assert member.get("/api/interventions").json()["total"] == 1


def test_apps_do_not_see_a_live_run(live: Live, app: FastAPI, db: Session, admin_client: TestClient):
    slug, sample = live.run["run_slug"], live.sample.id
    for name, principal in principals(live, db).items():
        with pytest.raises(registry.ToolError, match="not found"):
            tool(app, principal, "get_run", run=slug)
        with pytest.raises(registry.ToolError, match="not found"):
            tool(app, principal, "get_sample", sample=sample)
        with pytest.raises(registry.ToolError, match="not found"):
            tool(app, principal, "get_messages", sample=sample)
        with pytest.raises(registry.ToolError, match="not found"):
            tool(app, principal, "list_comments", run=slug)
        assert tool(app, principal, "list_runs")["items"] == [], name
        assert tool(app, principal, "list_runs", status="running")["items"] == [], name
        assert tool(app, principal, "search", q="zebra")["total"] == 0, name
        assert tool(app, principal, "list_interventions")["total"] == 0, name
        assert tool(app, principal, "list_highlights")["items"] == [], name

    # a hosted agent acts through the same caller
    agent = db.get(Agent, live.agent_id)
    caller = agent_caller(db, app.state.settings, agent)
    assert caller.app and caller.hides(run_row(db, slug))

    set_visible(admin_client, True)
    for name, principal in principals(live, db).items():
        assert tool(app, principal, "get_run", run=slug)["run"]["slug"] == slug, name
        assert tool(app, principal, "get_sample", sample=sample)["sample"]["live_state"] == "running", name
        assert [r["slug"] for r in tool(app, principal, "list_runs")["items"]] == [slug], name
        assert tool(app, principal, "search", q="zebra")["total"] == 3, name


def test_apps_do_not_count_a_live_run(
    live: Live,
    app: FastAPI,
    db: Session,
    uploader_client: TestClient,
    admin_client: TestClient,
    client: TestClient,
):
    """Project counts, the tag vocabulary and studies leave a hidden live run out, so an app or a share link
    does not learn that it exists."""
    slug = live.run["run_slug"]
    tagged = uploader_client.post("/api/tags", json={"target_type": "run", "target_id": slug, "tag": "zz"})
    assert tagged.status_code == 201, tagged.text
    study = Study(slug="st-live", project_id=project_id(db), external_id="audit-1", name="audit")
    db.add(study)
    db.flush()
    run = run_row(db, slug)
    run.study_id, run.study_role, run.study_experiment = study.id, "experiment", "exp-1"
    db.commit()

    def seen(principal: Principal) -> tuple[int, Any, int, int, int]:
        (project,) = tool(app, principal, "list_projects")["items"]
        tags = {t["tag"]: t["tagged"] for t in tool(app, principal, "list_tags")["items"]}
        (listed,) = tool(app, principal, "list_studies", project="default")["items"]
        detail = tool(app, principal, "get_study", study="st-live")
        return (
            project["runs"],
            project["last_run_at"],
            tags.get("zz", 0),
            listed["experiment_count"],
            len(detail["experiments"]) + detail["experiment_count"],
        )

    member = uploader_client.get("/api/projects").json()["items"][0]
    assert member["runs"] == 1 and member["last_run_at"] is not None  # members see it
    for name, principal in principals(live, db).items():
        assert seen(principal) == (0, None, 0, 0, 0), name

    # a share link of a ready run of the same study does not see the live one either
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    other = upload(uploader_client, FIXTURES / "rollback", {})
    run_worker(app.state.settings, once=True)
    db.execute(
        update(Run)
        .where(Run.slug == other)
        .values(study_id=study.id, study_role="experiment", study_experiment="exp-2")
    )
    db.commit()
    link = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": other})
    assert link.status_code == 201, link.text
    shared = client.get(f"/api/shared/{link.json()['token']}/studies/st-live")
    assert shared.status_code == 200, shared.text
    assert shared.json()["experiment_count"] == 1

    set_visible(admin_client, True)
    oauth_app = principals(live, db)["oauth"]
    assert seen(oauth_app)[0] == 2 and seen(oauth_app)[2:4] == (1, 2)


def test_agents_get_mentions_on_a_live_run_once_it_is_ready(
    live: Live, uploader_client: TestClient, db: Session, settings: Settings
):
    hook = {"webhook_url": "https://hooks.example.org/cosmos"}
    patched = uploader_client.patch("/api/projects/default/agents/triage", json={"settings": hook})
    assert patched.status_code == 200, patched.text
    slug = live.run["run_slug"]
    posted = uploader_client.post(
        "/api/comments", json={"target_type": "run", "target_id": slug, "body": "@triage look at this"}
    )
    assert posted.status_code == 201, posted.text
    agent = db.get(Agent, live.agent_id)
    webhooks = select(func.count()).select_from(Job).where(Job.kind == mentions.AGENT_WEBHOOK)
    assert db.scalar(webhooks) == 0  # not pushed
    assert inbox.take(db, settings, agent) == []  # not handed out: no slug, no thread text
    assert db.scalar(select(Mention.status)) == "pending"

    run = run_row(db, slug)
    run.status = "ready"
    db.commit()
    worker._on_run_ready(db, settings, run)
    assert db.scalar(webhooks) == 1
    items = inbox.take(db, settings, agent)
    assert [item["run"] for item in items] == [slug]


def test_apps_see_the_run_once_it_is_ready(live: Live, app: FastAPI, db: Session):
    slug = live.run["run_slug"]
    oauth_app = principals(live, db)["oauth"]
    db.execute(update(Run).where(Run.slug == slug).values(status="queued"))  # adopted, still to be parsed
    db.commit()
    with pytest.raises(registry.ToolError):
        tool(app, oauth_app, "get_run", run=slug)
    db.execute(update(Run).where(Run.slug == slug).values(status="ready"))
    db.commit()
    assert tool(app, oauth_app, "get_run", run=slug)["run"]["slug"] == slug


def test_share_links_open_once_the_run_is_ready(
    live: Live, uploader_client: TestClient, admin_client: TestClient, client: TestClient, db: Session
):
    slug = live.run["run_slug"]
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    set_visible(admin_client, True)  # "live for agents" never opens a share link
    links = {}
    for target_type, target_id in (("run", slug), ("sample", str(live.sample.id))):
        made = uploader_client.post(
            "/api/share-links", json={"target_type": target_type, "target_id": target_id}
        )
        assert made.status_code == 201, made.text
        links[target_type] = made.json()["token"]
    paths = [
        f"/api/shared/{links['run']}",
        f"/api/shared/{links['run']}/runs/{slug}",
        f"/api/shared/{links['run']}/runs/{slug}/samples",
        f"/api/shared/{links['sample']}/samples/{live.sample.id}",
        f"/api/shared/{links['sample']}/samples/{live.sample.id}/branches/branch-0/messages",
    ]
    for path in paths:
        assert client.get(path).status_code == 404, path
    db.execute(update(Run).where(Run.slug == slug).values(status="ready"))
    db.commit()
    for path in paths:
        assert client.get(path).status_code == 200, path


# --- the sweep (§5.3) -------------------------------------------------------------------------


def test_sweep_marks_stalled_then_closes_as_partial(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client)
    send(client, run, [event(1), event(2)])
    slug = run["run_slug"]
    now = utcnow()
    assert live_runs.sweep(db, settings, now + timedelta(minutes=29)) == {
        "stalled": 0,
        "closed": 0,
        "events_dropped": 0,
    }
    assert live_runs.sweep(db, settings, now + timedelta(minutes=31))["stalled"] == 1
    row = run_row(db, slug)
    assert row.status == "running" and row.live["stream"] == "stalled"
    assert uploader_client.get(f"/api/runs/{slug}").json()["live"]["stream"] == "stalled"
    # a batch brings it back
    assert send(client, run, [event(3)]).status_code == 200
    assert run_row(db, slug).live["stream"] == "on"

    worker.run_worker(settings, once=True)  # the provisional parse: its summary counts its warnings
    before = run_row(db, slug).summary
    assert before["warning_count"] == len(before["warnings"]) > 0  # info events and no `sample_init`

    later = utcnow() + timedelta(days=7, minutes=31)
    assert live_runs.sweep(db, settings, later)["closed"] == 1
    row = run_row(db, slug)
    assert row.status == "ready" and row.partial is True and row.ready_at is not None
    # the notice: the run's health is at least a notice, and it is not a parse warning (spec 21 §5.3)
    assert row.health["level"] in ("notice", "dirty")
    assert row.summary["warnings"] == before["warnings"]
    assert stored(db, slug) == 0 and db.scalar(select(func.count()).select_from(LiveSample)) == 1
    assert db.scalar(select(RunKey.expires_at)) is not None
    summary = uploader_client.get(f"/api/runs/{slug}").json()
    assert summary["partial"] is True and summary["status"] == "ready"
    # the count is the parse's own
    assert summary["warning_count"] == before["warning_count"]
    assert send(client, run, [event(4)]).status_code in (401, 409)


def test_a_run_closed_as_partial_is_a_notice_not_a_parse_warning(uploader_client: TestClient, db: Session):
    """The partial notice is the run's health (at least `notice`, spec 21 §5.3), not a parse warning that the
    `parse_warning` rule (dirty by default) would weigh; a later health refresh keeps it."""
    slug = opened(uploader_client)["run_slug"]
    row = run_row(db, slug)
    live_runs.close_partial(db, row)
    db.commit()
    row = run_row(db, slug)
    assert row.partial is True and row.health["level"] == "notice" and row.health["warnings"] == 0
    assert not (row.summary or {}).get("warnings")
    summary = uploader_client.get(f"/api/runs/{slug}").json()
    assert summary["warning_count"] == 0 and summary["health"]["level"] == "notice"
    refresh_run_health(db, row)  # a rules change or `cosmos health`
    db.commit()
    assert run_row(db, slug).health["level"] == "notice"


def test_a_quiet_run_reads_stalled_before_the_sweep_stores_it(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """The page reads `live.stream`; it says `stalled` once the run has been quiet for
    COSMOS_LIVE_STALL_MINUTES, though the hourly sweep has not run since."""
    run = opened(uploader_client)
    slug = run["run_slug"]
    send(client, run, [event(1)])

    def quiet_for(minutes: int) -> str:
        row = run_row(db, slug)
        when = (utcnow() - timedelta(minutes=minutes)).isoformat()
        row.live = {**row.live, "opened_at": when, "last_event_at": when}
        db.commit()
        return uploader_client.get(f"/api/runs/{slug}").json()["live"]["stream"]

    assert quiet_for(settings.live_stall_minutes - 1) == "on"
    assert quiet_for(settings.live_stall_minutes + 1) == "stalled"
    assert run_row(db, slug).live["stream"] == "on"  # stored by the sweep only
    listed = uploader_client.get("/api/runs", params={"status": "running"}).json()["items"]
    assert [item["live"]["stream"] for item in listed if item["slug"] == slug] == ["stalled"]
    assert send(client, run, [event(2)]).status_code == 200  # a batch brings it back
    assert uploader_client.get(f"/api/runs/{slug}").json()["live"]["stream"] == "on"


def test_sweep_keeps_a_pinned_runs_events_until_unpinned(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client)
    slug = run["run_slug"]
    send(client, run, [event(1)])
    assert uploader_client.post(f"/api/runs/{slug}/pin").status_code == 200
    later = utcnow() + timedelta(days=8)
    assert live_runs.sweep(db, settings, later)["closed"] == 1
    assert run_row(db, slug).partial and stored(db, slug) == 1
    assert live_runs.sweep(db, settings, later)["events_dropped"] == 0
    assert uploader_client.delete(f"/api/runs/{slug}/pin").status_code == 200
    assert live_runs.sweep(db, settings, later)["events_dropped"] == 1
    assert stored(db, slug) == 0


def test_stalled_run_can_still_be_adopted(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client)
    live_runs.sweep(db, settings, utcnow() + timedelta(hours=1))
    assert run_row(db, run["run_slug"]).live["stream"] == "stalled"
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": run["run_slug"]})
    assert slug == run["run_slug"] and run_row(db, slug).status == "queued"


def test_sweep_drops_the_events_of_a_failed_adopted_run(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    run = opened(uploader_client)
    send(client, run, [event(1), event(2)])
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": run["run_slug"]})
    db.execute(update(Run).where(Run.slug == slug).values(status="failed", error="the parse failed"))
    db.commit()
    now = utcnow()
    assert live_runs.sweep(db, settings, now + timedelta(days=6))["events_dropped"] == 0
    assert stored(db, slug) == 2  # a reindex can still use them
    assert live_runs.sweep(db, settings, now + timedelta(days=7, minutes=1))["events_dropped"] == 1
    assert stored(db, slug) == 0
    assert live_runs.sweep(db, settings, now + timedelta(days=8))["events_dropped"] == 0


def test_one_run_that_fails_in_the_sweep_does_not_stop_the_others(
    uploader_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    runs = [opened(uploader_client) for _ in range(3)]
    for run in runs:
        send(client, run, [event(1)])
    bad = runs[1]["run_slug"]
    close = live_runs.close_partial

    def close_or_fail(db: Session, run: Run, now: Any = None) -> None:
        close(db, run, now)
        if run.slug == bad:  # after it changed the run: its changes are rolled back, the others' kept
            raise DBAPIError("UPDATE runs SET ...", {"sender": "private data"}, Exception("the sender's"))

    monkeypatch.setattr(live_runs, "close_partial", close_or_fail)
    later = utcnow() + timedelta(days=8)
    with caplog.at_level(logging.ERROR, logger="cosmos.live_runs"):
        assert live_runs.sweep(db, settings, later)["closed"] == 2
    assert [run_row(db, run["run_slug"]).status for run in runs] == ["ready", "running", "ready"]
    assert stored(db, bad) == 1 and stored(db, runs[0]["run_slug"]) == 0
    assert bad in caplog.text and "DBAPIError" in caplog.text
    assert "private data" not in caplog.text and "the sender's" not in caplog.text
    # the next pass tries it again
    monkeypatch.setattr(live_runs, "close_partial", close)
    assert live_runs.sweep(db, settings, later)["closed"] == 1
    assert run_row(db, bad).status == "ready"


@pytest.mark.parametrize("failing", ["remove_stale_uploads", "live_runs", "passkeys"])
def test_a_failing_sweep_does_not_stop_the_worker(
    failing: str,
    uploader_client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    """The hourly sweeps run at the top of the worker's loop, and first thing at start: one that raises is
    rolled back and logged by its type, and the sweeps after it and the jobs still run."""
    from cosmos import passkeys

    slug = upload(uploader_client, FIXTURES / "rollback")
    called: list[str] = []

    def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("a message that may hold a sender's data")

    def spy(name: str, real: Callable[..., Any]) -> Callable[..., Any]:
        def wrapped(*args: Any, **kwargs: Any) -> Any:
            called.append(name)
            return real(*args, **kwargs)

        return wrapped

    targets = {
        "remove_stale_uploads": (worker, "remove_stale_uploads"),
        "live_runs": (live_runs, "sweep"),
        "passkeys": (passkeys, "sweep_challenges"),
    }
    for name, (module, attr) in targets.items():
        monkeypatch.setattr(module, attr, boom if name == failing else spy(name, getattr(module, attr)))
    with caplog.at_level(logging.ERROR, logger="cosmos.worker"):
        assert run_worker(settings, once=True) >= 1
    assert called == [name for name in targets if name != failing]
    assert run_row(db, slug).status == "ready"
    assert "RuntimeError" in caplog.text and "sender's data" not in caplog.text


def test_a_secret_found_at_parse_forgets_the_live_events(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings, monkeypatch
):
    run = opened(uploader_client)
    samples(client, run, [announce(eval={"task": "release_team"})])
    send(client, run, [event(1), event(2)])
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": run["run_slug"]})

    def leaky(path: str, *args: Any) -> None:
        raise worker.SecretFound(f"{path}: contains a secret matching pattern sk-ant-; not loaded")

    monkeypatch.setattr(worker, "_check_file", leaky)
    run_worker(settings, once=True)
    assert run_row(db, slug).status == "failed"
    assert stored(db, slug) == 0 and db.scalar(select(func.count()).select_from(LiveSample)) == 0
    assert db.scalar(select(func.count()).select_from(LiveEval)) == 0


def test_an_abandoned_adoption_is_removed_as_any_abandoned_upload(
    uploader_client: TestClient, client: TestClient, db: Session, settings: Settings
):
    """Decided: once an upload adopts a live run, the run is that upload. If the upload is abandoned it is
    removed after COSMOS_STALE_UPLOAD_HOURS like any other, events included; it is not closed as partial."""
    run = opened(uploader_client)
    send(client, run, [event(1)])
    slug = upload(uploader_client, FIXTURES / "rollback", {"live_run": run["run_slug"]}, finish=False)
    later = utcnow() + timedelta(hours=settings.stale_upload_hours, minutes=1)
    assert worker.remove_stale_uploads(db, settings.stale_upload_hours, later) == 1
    assert run_row(db, slug).deleted_at is not None
    assert live_runs.sweep(db, settings, later + timedelta(days=30))["closed"] == 0


# --- the migration ----------------------------------------------------------------------------


def test_live_runs_migration_round_trip(engine: Engine, pg_url: str):
    """0036 adds `running`, the live columns and tables; its downgrade fails running runs and takes them away."""
    name = "cosmos_migration_0036"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)
    tables = {"run_keys", "live_samples", "run_events"}

    def state() -> tuple[set[str], list[str]]:
        with scratch.connect() as conn:
            found = set(
                conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).scalars()
            )
            statuses = list(conn.execute(text("SELECT unnest(enum_range(NULL::run_status))::text")).scalars())
        return found & tables, statuses

    try:
        migrations.upgrade(url)
        assert state() == (tables, ["running", "uploading", "queued", "parsing", "ready", "failed"])
        with scratch.begin() as conn:
            project = conn.execute(text("SELECT id FROM projects ORDER BY id LIMIT 1")).scalar()
            conn.execute(
                text(
                    "INSERT INTO runs (slug, project_id, status, live) VALUES ('liverun1', :p, 'running', '{}')"
                ),
                {"p": project},
            )
        migrations.downgrade(url, "0035")
        assert state() == (set(), ["uploading", "queued", "parsing", "ready", "failed"])
        with scratch.connect() as conn:
            status, error = conn.execute(text("SELECT status, error FROM runs WHERE slug = 'liverun1'")).one()
        assert status == "failed" and "live run" in error
        migrations.upgrade(url)
        assert state()[0] == tables
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
