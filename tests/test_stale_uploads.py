"""Abandoned uploads: stale detection, the compact and worker sweeps, the stalled flag, resume and re-upload."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from datetime import timedelta
from pathlib import Path
from typing import Self

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import and_, func, literal_column, select, true, update
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from cosmos import cli, jobs, worker
from cosmos.api.uploads import idle_since
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Blob, Job, Run, RunFile
from cosmos.storage import blob_key
from cosmos.worker import compact, remove_stale_uploads, run_worker

KEY = "test-secret-key-at-least-32-characters"

FIRST, SECOND = b'{"rows": [1]}', b'{"rows": [2]}'
FILES = {"s/c/results-s-c.json": FIRST, "results.json": SECOND}
MANIFEST = {"sha": "20c9798", "branch": "feat/x", "pr": 22}
SERVER = "https://cosmos.test"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def announce(
    client: TestClient, files: dict[str, bytes] = FILES, manifest: dict = MANIFEST
) -> httpx.Response:
    body = {
        "manifest": manifest,
        "files": [{"path": p, "sha256": sha(d), "size": len(d)} for p, d in files.items()],
    }
    return client.post("/api/uploads", json=body)


def put(client: TestClient, slug: str, data: bytes) -> httpx.Response:
    return client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)


def run_row(db: Session, slug: str) -> Run:
    db.expire_all()
    return db.scalar(select(Run).where(Run.slug == slug))


def idle_for(db: Session, slug: str, hours: float) -> None:
    """Move the run's announce and every blob it received `hours` further into the past."""
    run_id = run_row(db, slug).id
    back = timedelta(hours=hours)
    db.execute(update(Run).where(Run.id == run_id).values(created_at=Run.created_at - back))
    received = select(RunFile.sha256).where(RunFile.run_id == run_id)
    db.execute(update(Blob).where(Blob.sha256.in_(received)).values(scanned_at=Blob.scanned_at - back))
    db.commit()


# --- stale detection ------------------------------------------------------------------------


def test_stale_after_the_configured_hours(uploader_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    idle_for(db, slug, 23)
    assert remove_stale_uploads(db, 24) == 0
    idle_for(db, slug, 2)
    assert remove_stale_uploads(db, 48) == 0
    assert remove_stale_uploads(db, 24) == 1
    run = run_row(db, slug)
    assert run.deleted_at is not None and run.status == "uploading"
    assert remove_stale_uploads(db, 24) == 0  # already gone


def test_finished_uploads_are_never_stale(uploader_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    put(uploader_client, slug, FIRST)
    put(uploader_client, slug, SECOND)
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"
    idle_for(db, slug, 100)
    assert remove_stale_uploads(db, 24) == 0
    assert run_row(db, slug).deleted_at is None


def test_an_upload_receiving_blobs_is_not_stale(uploader_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    idle_for(db, slug, 25)
    assert put(uploader_client, slug, FIRST).status_code == 204
    assert remove_stale_uploads(db, 24) == 0  # a blob arrived just now

    # Everything old again, but the second blob is streaming in: the PUT holds the run.
    idle_for(db, slug, 25)
    started, release = threading.Event(), threading.Event()

    def body():
        yield SECOND[:4]
        started.set()
        release.wait(10)
        yield SECOND[4:]

    responses: list[httpx.Response] = []
    url = f"/api/uploads/{slug}/blobs/{sha(SECOND)}"
    thread = threading.Thread(target=lambda: responses.append(uploader_client.put(url, content=body())))
    thread.start()
    try:
        assert started.wait(10)
        assert remove_stale_uploads(db, 24) == 0
    finally:
        release.set()
        thread.join(10)
    assert responses[0].status_code == 204
    assert run_row(db, slug).deleted_at is None
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"


def test_a_blob_landing_while_the_sweep_runs_keeps_the_run(
    uploader_client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
):
    """The sweep's snapshot predates its row lock: a PUT that commits in between must still count."""
    slug = announce(uploader_client).json()["run_slug"]
    idle_for(db, slug, 25)
    calls: list[None] = []

    def slow_first_select(cutoff):  # the sweep's select pauses after taking its snapshot
        calls.append(None)
        pause = literal_column("(SELECT true FROM pg_sleep(1.5))") if len(calls) == 1 else true()
        return and_(idle_since(cutoff), pause)

    monkeypatch.setattr(worker, "idle_since", slow_first_select)
    started, release = threading.Event(), threading.Event()

    def body():
        yield FIRST[:4]
        started.set()
        release.wait(10)
        yield FIRST[4:]

    responses: list[httpx.Response] = []
    url = f"/api/uploads/{slug}/blobs/{sha(FIRST)}"
    thread = threading.Thread(target=lambda: responses.append(uploader_client.put(url, content=body())))
    thread.start()
    assert started.wait(10)
    threading.Timer(0.5, release.set).start()  # the PUT commits while the sweep's select pauses
    try:
        assert remove_stale_uploads(db, 24) == 0
    finally:
        release.set()
        thread.join(10)
    assert len(calls) == 2 and responses[0].status_code == 204
    assert run_row(db, slug).deleted_at is None


def test_stale_upload_hours_setting(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("COSMOS_STALE_UPLOAD_HOURS", "6")
    assert Settings(secret_key=KEY).stale_upload_hours == 6
    assert Settings(secret_key=KEY, stale_upload_hours=48).stale_upload_hours == 48
    assert Settings(secret_key=KEY, stale_upload_hours=24 * 365 * 10).stale_upload_hours == 87_600
    for hours in (0, 24 * 365 * 10 + 1, 99_999_999):  # a huge value would overflow `now - hours`
        with pytest.raises(ValidationError):
            Settings(secret_key=KEY, stale_upload_hours=hours)


# --- compact and the worker -----------------------------------------------------------------


def test_compact_deletes_abandoned_uploads(
    uploader_client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
):
    stale = announce(uploader_client).json()["run_slug"]
    put(uploader_client, stale, FIRST)
    idle_for(db, stale, 25)
    fresh = announce(uploader_client, {"other.json": b"{}"}).json()["run_slug"]

    assert compact(settings.model_copy(update={"stale_upload_hours": 48})).uploads_removed == 0
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    result = CliRunner().invoke(cli.app, ["compact"])
    assert result.exit_code == 0, result.output
    assert "deleted 1 abandoned upload(s)" in result.output
    assert run_row(db, stale).deleted_at is not None and run_row(db, fresh).deleted_at is None
    assert compact(settings).uploads_removed == 0

    # Purged like any deleted run once the grace period is over, with the blobs only it used.
    stored = settings.blob_dir / blob_key(sha(FIRST))
    assert stored.exists()
    later = compact(settings, now=utcnow() + timedelta(days=31))
    assert (later.uploads_removed, later.runs_purged, later.blobs_deleted) == (1, 1, 2)
    assert run_row(db, stale) is None and not stored.exists()


def test_worker_deletes_abandoned_uploads(uploader_client: TestClient, db: Session, settings: Settings):
    stale = announce(uploader_client).json()["run_slug"]
    idle_for(db, stale, 25)
    fresh = announce(uploader_client, {"other.json": b"{}"}).json()["run_slug"]
    assert run_worker(settings, once=True) == 0
    assert run_row(db, stale).deleted_at is not None and run_row(db, fresh).deleted_at is None


def test_worker_sweeps_at_most_once_an_hour(settings: Settings, clean_db, monkeypatch: pytest.MonkeyPatch):
    sweeps: list[int] = []
    monkeypatch.setattr(worker, "remove_stale_uploads", lambda db, hours, now: sweeps.append(hours) or 0)
    claims: list[None] = []
    claim = jobs.claim
    monkeypatch.setattr(jobs, "claim", lambda db, kinds: claims.append(None) or claim(db, kinds))

    def run_until(enough) -> None:
        claims.clear()
        stop = threading.Event()
        thread = threading.Thread(
            target=run_worker, args=(settings,), kwargs={"stop": stop, "poll_interval": 0.01}
        )
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not enough() and time.monotonic() < deadline:
                time.sleep(0.01)
        finally:
            stop.set()
            thread.join(10)

    run_until(lambda: len(claims) >= 5)
    assert sweeps == [24]  # once at start, then not again within the hour

    sweeps.clear()
    monkeypatch.setattr(worker, "UPLOAD_SWEEP_EVERY", timedelta(0))
    run_until(lambda: len(sweeps) >= 3)
    assert len(sweeps) >= 3


# --- the stalled flag -----------------------------------------------------------------------


def test_stalled_flag(uploader_client: TestClient, admin_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    done = announce(uploader_client, {"other.json": b"{}"}).json()["run_slug"]
    put(uploader_client, done, b"{}")
    uploader_client.post(f"/api/uploads/{done}/finish")

    def stalled() -> dict[str, bool]:
        items = uploader_client.get("/api/runs").json()["items"]
        return {item["slug"]: item["stalled"] for item in items}

    assert stalled() == {slug: False, done: False}
    idle_for(db, slug, 0.9)
    assert stalled()[slug] is False
    idle_for(db, done, 2)
    idle_for(db, slug, 0.2)
    assert stalled() == {slug: True, done: False}
    assert uploader_client.get(f"/api/runs/{slug}").json()["stalled"] is True
    assert uploader_client.get("/api/runs?status=uploading").json()["items"][0]["stalled"] is True

    put(uploader_client, slug, FIRST)  # activity again
    assert stalled()[slug] is False
    assert admin_client.post(f"/api/runs/{slug}/pin").json()["stalled"] is False


# --- re-running the same upload -------------------------------------------------------------


def test_rerun_resumes_a_stalled_upload(uploader_client: TestClient, db: Session):
    created = announce(uploader_client)
    assert created.status_code == 201 and created.json()["resumed"] is False
    slug = created.json()["run_slug"]
    assert put(uploader_client, slug, FIRST).status_code == 204
    idle_for(db, slug, 5)
    assert uploader_client.get(f"/api/runs/{slug}").json()["stalled"] is True

    again = announce(uploader_client)
    assert again.status_code == 200
    assert again.json() == {
        "run_slug": slug,
        "missing": [sha(SECOND)],
        "url": f"http://testserver/runs/{slug}",
        "resumed": True,
        "same_as": None,
    }
    # The resume is activity: no longer stalled, and not swept before its first blob lands.
    assert uploader_client.get(f"/api/runs/{slug}").json()["stalled"] is False
    assert remove_stale_uploads(db, 1) == 0
    assert put(uploader_client, slug, SECOND).status_code == 204
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"
    assert [r["slug"] for r in uploader_client.get("/api/runs").json()["items"]] == [slug]


def test_only_the_same_unfinished_upload_is_resumed(uploader_client: TestClient, new_client):
    slug = announce(uploader_client).json()["run_slug"]
    others = [
        announce(uploader_client, manifest={**MANIFEST, "name": "another"}),
        announce(uploader_client, {**FILES, "extra.json": b"[]"}),
        announce(uploader_client, {"s/c/results-s-c.json": SECOND, "results.json": FIRST}),
        announce(new_client("mallory", "uploader")),
    ]
    assert all(r.status_code == 201 and r.json()["run_slug"] != slug for r in others)

    put(uploader_client, slug, FIRST)
    put(uploader_client, slug, SECOND)
    uploader_client.post(f"/api/uploads/{slug}/finish")
    again = announce(uploader_client)  # a finished run is uploaded again as a new run, as before
    assert again.status_code == 201 and again.json()["run_slug"] != slug
    assert again.json()["missing"] == []


def test_identical_uploads_at_once_both_succeed(uploader_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    second = announce(uploader_client).json()  # the same upload started again while the first runs
    assert second["resumed"] is True and second["run_slug"] == slug

    put(uploader_client, slug, FIRST)
    put(uploader_client, slug, SECOND)
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"
    # The slower one: its blobs are stored already, so its PUTs and finish are no-ops.
    assert all(put(uploader_client, slug, FILES[p]).status_code == 204 for p in FILES)
    finish = uploader_client.post(f"/api/uploads/{slug}/finish")
    assert finish.status_code == 200 and finish.json()["status"] == "queued"
    assert db.scalar(select(func.count()).select_from(Job)) == 1


def test_a_second_finish_waits_for_the_first(uploader_client: TestClient, db: Session):
    slug = announce(uploader_client).json()["run_slug"]
    put(uploader_client, slug, FIRST)
    put(uploader_client, slug, SECOND)

    # A first finish, still open: it queued the run, and the worker claimed the job at once.
    run = db.scalar(select(Run).where(Run.slug == slug).with_for_update(key_share=True))
    run.status = "queued"
    jobs.enqueue(db, jobs.PARSE, run.id).status = "running"
    db.flush()
    responses: list[httpx.Response] = []
    url = f"/api/uploads/{slug}/finish"
    thread = threading.Thread(target=lambda: responses.append(uploader_client.post(url)))
    thread.start()
    try:
        thread.join(0.5)
        assert thread.is_alive()  # waits for the first finish to commit
    finally:
        db.commit()
        thread.join(10)
    assert responses[0].json()["status"] == "queued"
    assert db.scalar(select(func.count()).select_from(Job)) == 1  # no second parse


def test_a_resume_racing_the_sweep_starts_a_fresh_run(uploader_client: TestClient, db: Session):
    old = announce(uploader_client).json()["run_slug"]
    # The sweep holds the run and is deleting it when the same upload is announced again.
    run = db.scalar(select(Run).where(Run.slug == old).with_for_update())
    run.deleted_at = utcnow()
    db.flush()
    responses: list[httpx.Response] = []
    thread = threading.Thread(target=lambda: responses.append(announce(uploader_client)))
    thread.start()
    try:
        thread.join(0.5)
        assert thread.is_alive()  # waits for the sweep to commit
    finally:
        db.commit()
        thread.join(10)
    assert responses[0].status_code == 201
    assert responses[0].json()["run_slug"] != old and responses[0].json()["resumed"] is False


def test_restoring_an_abandoned_upload_gives_it_time(
    uploader_client: TestClient, admin_client: TestClient, db: Session
):
    slug = announce(uploader_client).json()["run_slug"]
    idle_for(db, slug, 25)
    assert remove_stale_uploads(db, 24) == 1
    restored = admin_client.post(f"/api/runs/{slug}/restore")
    assert restored.status_code == 200 and restored.json()["stalled"] is False
    assert remove_stale_uploads(db, 24) == 0  # not swept straight away again
    again = announce(uploader_client).json()
    assert again["run_slug"] == slug and again["resumed"] is True


def test_upload_after_cleanup_starts_a_fresh_run(
    uploader_client: TestClient, admin_client: TestClient, db: Session, settings: Settings
):
    old = announce(uploader_client).json()["run_slug"]
    put(uploader_client, old, FIRST)
    idle_for(db, old, 25)
    assert remove_stale_uploads(db, settings.stale_upload_hours) == 1
    assert put(uploader_client, old, SECOND).status_code == 404
    assert uploader_client.post(f"/api/uploads/{old}/finish").status_code == 404
    assert uploader_client.get(f"/api/runs/{old}").status_code == 404
    deleted = admin_client.get("/api/runs?deleted=true").json()["items"]
    assert [(r["slug"], r["status"]) for r in deleted] == [(old, "uploading")]

    created = announce(uploader_client)
    assert created.status_code == 201
    body = created.json()
    assert body["run_slug"] != old and body["resumed"] is False
    assert body["missing"] == [sha(SECOND)]  # what the abandoned upload received is reused
    assert put(uploader_client, body["run_slug"], SECOND).status_code == 204
    assert uploader_client.post(f"/api/uploads/{body['run_slug']}/finish").json()["status"] == "queued"

    # Purging the abandoned run later keeps the blobs the new run uses.
    later = compact(settings, now=utcnow() + timedelta(days=31))
    assert (later.runs_purged, later.blobs_deleted) == (1, 0)
    assert run_row(db, body["run_slug"]).deleted_at is None


# --- the CLI against the real app -----------------------------------------------------------


class Interrupted:
    """Wraps the app's TestClient; the `fail_on`-th blob PUT drops the connection."""

    def __init__(self, client: TestClient, fail_on: int) -> None:
        self.client, self.fail_on, self.puts = client, fail_on, 0

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        pass

    def post(self, *args, **kwargs) -> httpx.Response:
        return self.client.post(*args, **kwargs)

    def put(self, *args, **kwargs) -> httpx.Response:
        self.puts += 1
        if self.puts == self.fail_on:
            raise httpx.RemoteProtocolError("connection reset")
        return self.client.put(*args, **kwargs)


def _run_dir(root: Path, tag: str) -> Path:
    root.mkdir()
    (root / "manifest.json").write_text(json.dumps({"sha": "abc1234", "branch": "feat", "pr": 3}))
    for name in ("a", "b", "c"):
        (root / f"{name}.json").write_text(json.dumps({"file": name, "tag": tag}))
    return root


def test_cli_rerun_resumes_and_starts_fresh_after_cleanup(
    make_app, make_user, make_token, settings: Settings, db: Session, tmp_path: Path, monkeypatch
):
    token = make_token(make_user("uli", role="uploader"), scope="upload")
    client = TestClient(
        make_app(settings.model_copy(update={"allowed_hosts": "cosmos.test"})), base_url=SERVER
    )
    client.headers["Authorization"] = f"Bearer {token}"
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    runner = CliRunner()

    def upload(run_dir: Path, fail_on: int = 0):
        monkeypatch.setattr(cli, "_client", lambda url, tok: Interrupted(client, fail_on))
        return runner.invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--token", token])

    def slug_of(result) -> str:
        return result.stdout.strip().rsplit("/", 1)[-1]

    # Interrupted after one blob; the re-run continues the same run.
    first_dir = _run_dir(tmp_path / "first", "1")
    result = upload(first_dir, fail_on=2)
    assert result.exit_code == 1 and "the upload was interrupted" in result.output
    [stalled] = db.scalars(select(Run.slug).where(Run.status == "uploading")).all()
    assert f"run {stalled} is kept: run the same command again to resume it" in result.output
    result = upload(first_dir)
    assert result.exit_code == 0, result.output
    assert "(resuming its unfinished upload): 3 of 4 blob(s)" in result.stderr
    assert slug_of(result) == stalled and run_row(db, stalled).status == "queued"

    # Interrupted and then abandoned: compact deletes it, and the re-run is a new run.
    second_dir = _run_dir(tmp_path / "second", "2")
    assert upload(second_dir, fail_on=2).exit_code == 1
    [abandoned] = db.scalars(select(Run.slug).where(Run.status == "uploading")).all()
    idle_for(db, abandoned, 25)
    compacted = runner.invoke(cli.app, ["compact"])
    assert "deleted 1 abandoned upload(s)" in compacted.output, compacted.output
    result = upload(second_dir)
    assert result.exit_code == 0, result.output
    assert "resuming" not in result.stderr and "2 of 4 blob(s)" in result.stderr
    assert slug_of(result) != abandoned and run_row(db, slug_of(result)).status == "queued"
