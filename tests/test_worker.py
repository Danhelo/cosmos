from __future__ import annotations

import json
import os
import shutil
import signal
import stat
import threading
import time
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient
from inspect_ai.log import read_eval_log, write_eval_log
from sqlalchemy import func, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from cosmos import cli, jobs, notifications, worker
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.db import make_engine, make_sessionmaker
from cosmos.ingest import parse
from cosmos.models import Blob, Job, Message, Project, Run, RunFile, Sample, User
from cosmos.storage import make_blob_store
from cosmos.worker import compact, process_job, recompute_health, reindex, run_worker

ROLLBACK = Path(__file__).parent / "fixtures" / "rollback"
SWARM_LOG = next((Path(__file__).parent / "fixtures" / "swarm").glob("*.eval"))


def run_row(db: Session, slug: str) -> Run:
    db.expire_all()
    return db.scalar(select(Run).where(Run.slug == slug))


def messages_of(db: Session, run: Run) -> int:
    return db.scalar(
        select(func.count())
        .select_from(Message)
        .join(Sample, Sample.id == Message.sample_fk)
        .where(Sample.run_id == run.id)
    )


@pytest.fixture
def broken_run(tmp_path: Path) -> Path:
    """The rollback fixture with one log replaced by garbage."""
    run_dir = tmp_path / "broken"
    shutil.copytree(ROLLBACK, run_dir)
    victim = next((run_dir / "release_team" / "plain").glob("*.eval"))
    victim.write_bytes(b"this is not a zip archive")
    return run_dir


def test_upload_then_worker_makes_run_ready(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {"sha": "c0ffee1234", "branch": "feat", "pr": 3})
    run = run_row(db, slug)
    assert run.status == "queued"
    assert db.scalar(select(Job.status).where(Job.run_id == run.id)) == "queued"

    assert run_worker(settings, once=True) == 1

    run = run_row(db, slug)
    assert run.status == "ready" and run.error is None and run.ready_at is not None
    assert run.summary["samples"] == 3 and run.summary["scenarios"] == ["release_team"]
    assert db.scalar(select(Job.status).where(Job.run_id == run.id)) == "done"
    body = uploader_client.get(f"/api/runs/{slug}").json()
    assert body["status"] == "ready" and len(body["samples"]) == 3
    assert run_worker(settings, once=True) == 0  # queue drained


def test_unparseable_logs_fail_the_run_but_keep_the_upload(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path
):
    run_dir = tmp_path / "garbage"
    (run_dir / "s" / "c").mkdir(parents=True)
    (run_dir / "s" / "c" / "x.eval").write_bytes(b"garbage")
    slug = upload_run(uploader_client, run_dir, {})
    run_worker(settings, once=True)

    run = run_row(db, slug)
    assert run.status == "failed"
    assert "could be parsed" in run.error and "s/c/x.eval" in run.error
    assert db.scalar(select(Job.status).where(Job.run_id == run.id)) == "failed"
    stored = db.scalars(
        select(Blob.storage_key).join(RunFile, RunFile.sha256 == Blob.sha256).where(RunFile.run_id == run.id)
    )
    assert all(key and (settings.blob_dir / key).is_file() for key in stored)
    body = uploader_client.get(f"/api/runs/{slug}").json()
    assert body["status"] == "failed" and "could be parsed" in body["error"]


def test_unparseable_json_logs_fail_the_run_too(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path
):
    run_dir = tmp_path / "logs"
    run_dir.mkdir()
    (run_dir / "broken.json").write_text('{"version": 2, "status": "success", "eval": {"task": "x", ')
    (run_dir / "results.json").write_text(json.dumps({"note": "not a log"}))
    slug = upload_run(uploader_client, run_dir, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "failed"
    assert "none of the 1 log file(s) could be parsed" in run.error and "broken.json" in run.error


def test_failed_reindex_of_a_json_log_run_keeps_its_samples(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path, monkeypatch
):
    log = tmp_path / "swarm.json"
    write_eval_log(read_eval_log(str(SWARM_LOG)), str(log), format="json")
    slug = upload_run(uploader_client, log, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready" and run.summary["samples"] == 2
    ids = set(db.scalars(select(Sample.id).where(Sample.run_id == run.id)))

    def unreadable(*args, **kwargs):
        raise ValueError("a format this cosmos cannot read")

    monkeypatch.setattr(parse, "read_eval_log", unreadable)
    assert reindex(settings, slug=slug) == 1
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready" and run.error is None
    assert "none of the 1 log file(s) could be parsed" in run.summary["reindex_error"]
    assert set(db.scalars(select(Sample.id).where(Sample.run_id == run.id))) == ids


def test_one_bad_log_is_a_warning(
    uploader_client: TestClient, upload_run, settings: Settings, db, broken_run
):
    slug = upload_run(uploader_client, broken_run, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready"
    assert run.summary["samples"] == 2
    assert any("plain" in w and "could not read log" in w for w in run.summary["warnings"])
    assert uploader_client.get(f"/api/runs/{slug}").json()["warnings"]


def test_missing_blob_fails_cleanly(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run = run_row(db, slug)
    key = db.scalar(
        select(Blob.storage_key)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run.id, RunFile.path.like("%.eval"))
        .limit(1)
    )
    (settings.blob_dir / key).unlink()
    run_worker(settings, once=True)
    run = run_row(db, slug)
    # A storage error is retried (later: each retry waits); once attempts run out, the run is failed with the
    # error.
    while run.status == "queued":
        assert run_worker(settings, once=True) == 0  # the retry is not due yet
        db.execute(update(Job).where(Job.run_id == run.id).values(run_after=func.now()))
        db.commit()
        run_worker(settings, once=True)
        run = run_row(db, slug)
    assert run.status == "failed" and "FileNotFoundError" in run.error
    assert db.scalar(select(Job.attempts).where(Job.run_id == run.id)) == 3
    # its uploader hears of it once, when it failed for good (not at the retried attempts)
    failed = uploader_client.get("/api/notifications").json()["items"]
    assert [(n["kind"], n["payload"]["status"]) for n in failed] == [("run_ready", "failed")]
    assert "FileNotFoundError" in failed[0]["payload"]["error"]


def test_reindex(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    ids = sorted(db.scalars(select(Sample.id).where(Sample.run_id == run.id)))
    messages = messages_of(db, run)

    assert reindex(settings) == 1
    assert run_row(db, slug).status == "ready"  # old rows keep being served until the new load commits
    assert run_worker(settings, once=True) == 1
    run = run_row(db, slug)
    assert run.status == "ready"
    assert sorted(db.scalars(select(Sample.id).where(Sample.run_id == run.id))) == ids
    assert messages_of(db, run) == messages

    assert reindex(settings, slug=slug) == 1
    with pytest.raises(LookupError):
        reindex(settings, slug="nosuchrun")


def test_reindex_requeues_failed_runs(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run = run_row(db, slug)
    run.status, run.error = "failed", "boom"
    db.commit()
    assert reindex(settings, slug=slug) == 1
    assert run_row(db, slug).status == "queued"
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready" and run.error is None


def test_uploading_runs_are_not_reindexed(uploader_client: TestClient, upload_run, settings: Settings):
    slug = upload_run(uploader_client, ROLLBACK, {}, finish=False)
    assert reindex(settings) == 0
    with pytest.raises(LookupError, match="uploading"):
        reindex(settings, slug=slug)


def test_deleted_run_jobs_are_skipped(uploader_client, admin_client, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    assert admin_client.delete(f"/api/runs/{slug}").status_code == 204
    assert run_worker(settings, once=True) == 1
    run = run_row(db, slug)
    assert run.status == "queued"
    assert db.scalar(select(Job.status).where(Job.run_id == run.id)) == "done"

    # restored, it is parsed after all (its parse job ended without parsing)
    restored = admin_client.post(f"/api/runs/{slug}/restore")
    assert restored.status_code == 200 and restored.json()["status"] == "queued"
    assert admin_client.post(f"/api/runs/{slug}/restore").status_code == 200  # no second job
    assert run_worker(settings, once=True) == 1
    run = run_row(db, slug)
    assert run.status == "ready" and run.summary["samples"] == 3
    statuses = db.scalars(select(Job.status).where(Job.run_id == run.id).order_by(Job.id)).all()
    assert statuses == ["done", "done"]


def test_restoring_a_run_whose_parse_is_still_to_come_queues_nothing(
    uploader_client, admin_client, upload_run, settings: Settings, db
):
    slug = upload_run(uploader_client, ROLLBACK, {})
    assert admin_client.delete(f"/api/runs/{slug}").status_code == 204
    assert admin_client.post(f"/api/runs/{slug}/restore").status_code == 200
    run = run_row(db, slug)
    assert db.scalars(select(Job.status).where(Job.run_id == run.id)).all() == ["queued"]
    assert run_worker(settings, once=True) == 1
    assert run_row(db, slug).status == "ready"


def test_two_parses_of_one_run_announce_it_once(
    uploader_client: TestClient, upload_run, settings: Settings, db, engine
):
    """`cosmos reindex` queued a second parse while the first ran, and another worker took it: both load the
    run, but it is announced once ("A run is announced once")."""
    slug = upload_run(uploader_client, ROLLBACK, {})
    with Session(engine) as session:
        first = jobs.claim(session, [jobs.PARSE]).id
        run_id = session.scalar(select(Run.id).where(Run.slug == slug))
        jobs.enqueue(session, jobs.PARSE, run_id)
        session.commit()
        second = jobs.claim(session, [jobs.PARSE]).id
    store = make_blob_store(settings)
    start = threading.Barrier(2)

    def work(job_id: int) -> None:
        with Session(engine, expire_on_commit=False) as session:
            job = session.get(Job, job_id)
            start.wait()
            assert process_job(session, store, job, settings=settings)

    threads = [threading.Thread(target=work, args=(job_id,)) for job_id in (first, second)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)
    assert run_row(db, slug).status == "ready"
    announced = uploader_client.get("/api/notifications").json()["items"]
    assert [(n["kind"], n["payload"]["status"]) for n in announced] == [("run_ready", "ready")]


def test_runs_of_a_deleted_project_are_neither_parsed_nor_announced(
    admin_client, new_client, upload_run, settings: Settings, db, monkeypatch: pytest.MonkeyPatch
):
    """Deleting a project makes its runs disappear at once: a run still queued is not parsed, its chat hears
    nothing, and `cosmos reindex` and `cosmos health` leave it alone."""
    assert admin_client.post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    webhook = "https://hooks.slack.com/services/T0/B0/x"
    saved = admin_client.patch("/api/projects/beta", json={"settings": {"notify_webhook_url": webhook}})
    assert saved.status_code == 200, saved.text
    monkeypatch.setattr(notifications, "_addresses", lambda host: ["93.184.216.34"])
    bert = new_client("bert", "uploader", "beta")
    ready = upload_run(bert, ROLLBACK, {"project": "beta", "sha": "b" * 40})
    run_worker(settings, once=True)
    queued = upload_run(bert, ROLLBACK, {"project": "beta", "sha": "a" * 40})
    assert admin_client.delete("/api/projects/beta").status_code == 204
    with respx.mock(assert_all_called=False) as router:
        chat = router.post(webhook).respond(200)
        assert run_worker(settings, once=True) == 1
        assert reindex(settings) == 0
        assert recompute_health(settings) == 0
        with pytest.raises(LookupError):
            reindex(settings, slug=ready)
    assert not chat.called
    assert run_row(db, queued).status == "queued"
    assert db.scalars(select(Job.status).where(Job.run_id == run_row(db, queued).id)).all() == ["done"]


def test_worker_stops_when_asked(settings: Settings, clean_db, tmp_path: Path):
    stop = threading.Event()
    stop.set()
    beat = tmp_path / "heartbeat"
    assert run_worker(settings, stop=stop, heartbeat_file=beat) == 0
    stop.clear()
    thread = threading.Thread(
        target=run_worker,
        args=(settings,),
        kwargs={"stop": stop, "poll_interval": 0.05, "heartbeat_file": beat},
    )
    thread.start()
    stop.set()
    thread.join(timeout=10)
    assert not thread.is_alive()


def test_compaction_and_reparse_on_open(uploader_client: TestClient, upload_run, settings: Settings, db):
    old = upload_run(uploader_client, ROLLBACK, {"sha": "aaaa1111", "branch": "feature"})
    pinned = upload_run(uploader_client, ROLLBACK, {"sha": "bbbb2222", "branch": "feature"})
    main = upload_run(uploader_client, ROLLBACK, {"sha": "cccc3333", "branch": "main"})
    run_worker(settings, once=True)
    assert uploader_client.post(f"/api/runs/{pinned}/pin").status_code == 200
    before = messages_of(db, run_row(db, old))
    l1 = db.scalar(select(Sample).where(Sample.run_id == run_row(db, old).id, Sample.condition == "l1"))
    l1_messages = db.scalar(select(func.count()).select_from(Message).where(Message.sample_fk == l1.id))

    assert compact(settings).runs_compacted == 0  # nothing is old yet
    result = compact(settings, now=utcnow() + timedelta(days=settings.retention_days + 1))
    assert result.runs_compacted == 1 and result.samples_compacted == 3
    run = run_row(db, old)
    assert messages_of(db, run) == 0
    assert all(db.scalars(select(Sample.compacted).where(Sample.run_id == run.id)))
    assert messages_of(db, run_row(db, pinned)) == before
    assert messages_of(db, run_row(db, main)) == before

    sample = l1
    detail = uploader_client.get(f"/api/samples/{sample.id}").json()
    assert detail["compacted"] is False
    assert all(b["messages"] > 0 for b in detail["branches"])
    page = uploader_client.get(f"/api/samples/{sample.id}/branches/branch-1/messages").json()
    assert page["total"] > 0
    # Only that log is re-parsed (here one sample per log); the rest stays compacted until opened.
    db.expire_all()
    compacted = dict(
        db.execute(select(Sample.condition, Sample.compacted).where(Sample.run_id == run.id)).all()
    )
    assert compacted == {"l0": True, "l1": False, "plain": True}
    restored = db.scalar(select(func.count()).select_from(Message).where(Message.sample_fk == sample.id))
    assert restored == l1_messages
    # Branch counts are transcripts only; the agents' own conversations come back too.
    transcript = db.scalar(
        select(func.count())
        .select_from(Message)
        .where(Message.sample_fk == sample.id, Message.kind != "agent")
    )
    assert 0 < transcript == sum(b["messages"] for b in detail["branches"]) < restored


def test_messages_endpoint_reparses_too(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings, once=True)
    compact(settings, now=utcnow() + timedelta(days=settings.retention_days + 1))
    sample = db.scalar(select(Sample).where(Sample.run_id == run_row(db, slug).id, Sample.condition == "l0"))
    page = uploader_client.get(
        f"/api/samples/{sample.id}/branches/branch-0/messages", params={"kind": "chat"}
    )
    assert page.status_code == 200 and page.json()["total"] > 0


def test_failed_reparse_keeps_the_sample_page_up(uploader_client, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings, once=True)
    compact(settings, now=utcnow() + timedelta(days=settings.retention_days + 1))
    sample = db.scalar(select(Sample).where(Sample.run_id == run_row(db, slug).id, Sample.condition == "l1"))
    key = db.scalar(
        select(Blob.storage_key)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == sample.run_id, RunFile.path == sample.eval_file)
    )
    (settings.blob_dir / key).write_bytes(b"corrupted")

    detail = uploader_client.get(f"/api/samples/{sample.id}")
    assert detail.status_code == 200 and detail.json()["compacted"] is True
    messages = uploader_client.get(f"/api/samples/{sample.id}/branches/branch-0/messages")
    assert messages.status_code == 409 and "compacted" in messages.json()["detail"]
    events = uploader_client.get(f"/api/samples/{sample.id}/branches/branch-0/events")
    assert events.status_code == 200 and events.json()["interventions"]  # kept through compaction


def test_purge_soft_deleted_runs_and_orphan_blobs(
    uploader_client, admin_client, upload_run, settings: Settings, db
):
    shared = upload_run(uploader_client, ROLLBACK, {})
    doomed = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings, once=True)
    assert admin_client.delete(f"/api/runs/{doomed}").status_code == 204

    assert compact(settings).runs_purged == 0  # still inside the 30-day grace period
    result = compact(settings, now=utcnow() + timedelta(days=31))
    assert result.runs_purged == 1
    assert result.blobs_deleted == 0  # every blob is still used by the other run
    assert run_row(db, doomed) is None and run_row(db, shared) is not None

    assert admin_client.delete(f"/api/runs/{shared}").status_code == 204
    keys = list(db.scalars(select(Blob.storage_key)))
    result = compact(settings, now=utcnow() + timedelta(days=62))
    assert result.runs_purged == 1 and result.blobs_deleted == len(keys) > 0
    assert result.bytes_freed > 0
    assert not any((settings.blob_dir / key).exists() for key in keys)
    assert db.scalar(select(func.count()).select_from(Blob)) == 0


def test_cli_server_commands(uploader_client, upload_run, settings: Settings, db, monkeypatch):
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    runner = CliRunner()
    slug = upload_run(uploader_client, ROLLBACK, {})

    result = runner.invoke(cli.app, ["worker", "--once"])
    assert result.exit_code == 0 and "processed 1 job" in result.output, result.output
    assert run_row(db, slug).status == "ready"

    result = runner.invoke(cli.app, ["reindex", "--run", slug])
    assert result.exit_code == 0 and "queued 1 run" in result.output
    result = runner.invoke(cli.app, ["reindex", "--run", "missing1"])
    assert result.exit_code == 1 and "not found" in result.output

    result = runner.invoke(cli.app, ["compact"])
    assert result.exit_code == 0 and "compacted 0 run" in result.output

    result = runner.invoke(cli.app, ["create-admin", "root"])
    assert result.exit_code == 0 and "root is a site admin" in result.output, result.output
    assert db.scalar(select(func.count()).select_from(Run)) == 1
    assert db.scalar(select(User.role).where(User.login == "root")) == "site_admin"

    result = runner.invoke(
        cli.app, ["create-project", "lab", "--name", "Lab", "--repo", "org/lab", "--repo", "org/lab"]
    )
    assert result.exit_code == 0 and "http://testserver/p/lab" in result.output, result.output
    lab = db.scalar(select(Project).where(Project.slug == "lab"))
    assert lab.name == "Lab" and [r.full_name for r in lab.repos] == ["org/lab"]
    for args, said in (
        (["create-project", "lab"], "taken"),
        (["create-project", "admin"], "reserved"),
        (["create-project", "lab2", "--repo", "org/lab"], "already linked to project lab"),
        (["create-project", "lab3", "--repo", "nope"], "not a GitHub repository"),
    ):
        result = runner.invoke(cli.app, args)
        assert result.exit_code == 1 and said in result.output, result.output


def test_cli_backup(uploader_client, upload_run, settings: Settings, monkeypatch, tmp_path: Path):
    pg_dump = shutil.which("pg_dump") or next(
        iter(sorted(Path("/usr/lib/postgresql").glob("*/bin/pg_dump"))), None
    )
    if pg_dump is None:
        pytest.skip("pg_dump not available")
    monkeypatch.setenv("PATH", f"{Path(pg_dump).parent}:{os.environ['PATH']}")
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    upload_run(uploader_client, ROLLBACK, {})

    result = CliRunner().invoke(cli.app, ["backup", str(tmp_path / "backup")])
    assert result.exit_code == 0, result.output
    dumps = list((tmp_path / "backup").glob("cosmos-*.dump"))
    lists = list((tmp_path / "backup").glob("blobs-*.tsv"))
    assert len(dumps) == 1 and dumps[0].read_bytes().startswith(b"PGDMP")
    assert stat.S_IMODE(dumps[0].stat().st_mode) == 0o600 and stat.S_IMODE(lists[0].stat().st_mode) == 0o600
    lines = lists[0].read_text().splitlines()
    assert lines[0] == "sha256\tsize\tstorage_key" and len(lines) > 1


def test_pg_dump_gets_the_password_in_its_environment(tmp_path: Path):
    url = "postgresql+psycopg://cosmos:s3cr%40t@db.internal:5433/cosmos"
    argv, env = cli.pg_dump_command(url, tmp_path / "x.dump")
    assert env == {"PGPASSWORD": "s3cr@t"}
    assert argv[-1] == "postgresql://cosmos@db.internal:5433/cosmos"
    assert not any("s3cr" in part for part in argv)
    assert cli.pg_dump_command("postgresql://cosmos@db/cosmos", tmp_path / "x.dump")[1] == {}


def test_failed_reindex_keeps_a_ready_run_ready(
    uploader_client: TestClient, upload_run, settings: Settings, db
):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    for key in db.scalars(
        select(Blob.storage_key).join(RunFile, RunFile.sha256 == Blob.sha256).where(RunFile.run_id == run.id)
    ):
        (settings.blob_dir / key).unlink()
    assert reindex(settings, slug=slug) == 1
    while db.scalar(select(func.count()).select_from(Job).where(Job.status == "queued")):
        db.execute(update(Job).where(Job.status == "queued").values(run_after=None))  # retries wait
        db.commit()
        run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready" and run.error is None
    assert "FileNotFoundError" in run.summary["reindex_error"]
    assert db.scalar(select(func.count()).select_from(Sample).where(Sample.run_id == run.id)) == 3


def test_oversized_logs_are_not_parsed(uploader_client: TestClient, upload_run, settings: Settings, db):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run_worker(settings.model_copy(update={"max_log_mb": 0}), once=True)
    run = run_row(db, slug)
    assert run.status == "failed" and "COSMOS_MAX_LOG_MB" in run.error


def test_unscanned_legacy_blob_with_a_secret_fails_the_run(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path
):
    """Blobs stored before .eval logs were scanned are scanned before they are parsed."""
    run_dir = tmp_path / "run"
    shutil.copytree(ROLLBACK, run_dir)
    slug = upload_run(uploader_client, run_dir, {})
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert run.status == "ready"
    leaky = json.dumps({"results": [], "note": "sk-or-v1-" + "c" * 40}).encode()
    key = db.scalar(
        select(Blob.storage_key)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == "results.json")
    )
    (settings.blob_dir / key).write_bytes(leaky)  # as if stored unscanned by an older server
    db.execute(
        Blob.__table__.update().where(Blob.storage_key == key).values(scanned_at=None, size=len(leaky))
    )
    db.commit()
    reindex(settings, slug=slug)
    run_worker(settings, once=True)
    run = run_row(db, slug)
    assert (
        run.status == "failed" and "results.json: contains a secret matching pattern sk-or-v1-" in run.error
    )
    assert "c" * 40 not in run.error
    assert db.scalar(select(func.count()).select_from(Sample).where(Sample.run_id == run.id)) == 0
    # nothing of it stays loaded, its health included
    assert run.health == {} and uploader_client.get(f"/api/runs/{slug}").json()["health"] is None
    assert uploader_client.get("/api/runs", params={"health": "notice"}).json()["items"] == []
    refused = uploader_client.get(f"/api/runs/{slug}/files/results.json")
    assert refused.status_code == 403 and "c" * 40 not in refused.text

    # a clean unscanned blob is scanned once on download, then served
    other = db.scalar(
        select(Blob.sha256)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run.id, RunFile.path.like("%.eval"))
    )
    db.execute(Blob.__table__.update().where(Blob.sha256 == other).values(scanned_at=None))
    db.commit()
    path = db.scalar(select(RunFile.path).where(RunFile.run_id == run.id, RunFile.sha256 == other))
    served = uploader_client.get(f"/api/runs/{slug}/files/{path}")
    assert served.status_code == 200 and served.content[:2] == b"PK"
    db.expire_all()
    assert db.get(Blob, other).scanned_at is not None


def test_a_run_without_logs_is_ready_with_a_warning(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path
):
    folder = tmp_path / "notinspect"
    folder.mkdir()
    (folder / "hello.json").write_text('{"hello": "world"}')
    slug = upload_run(uploader_client, folder, {})
    assert run_worker(settings, once=True) == 1
    run = run_row(db, slug)
    assert run.status == "ready" and run.summary["samples"] == 0
    warnings = uploader_client.get(f"/api/runs/{slug}").json()["warnings"]
    assert any("no Inspect logs" in w for w in warnings)


# --- staying up -----------------------------------------------------------------------------


def _wait_for(condition: Callable[[], bool], seconds: float = 10.0) -> None:
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.02)


def _outage(real: Callable[..., Any], failures: int, calls: list[int]) -> Callable[..., Any]:
    """`jobs.claim` that fails as if the database were down for its first `failures` calls."""

    def claim(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        if len(calls) <= failures:
            raise OperationalError("SELECT", {}, Exception("connection refused"))
        return real(*args, **kwargs)

    return claim


def test_worker_survives_a_database_outage(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path, monkeypatch, caplog
):
    """A failing claim is logged and tried again after a wait; the worker then parses the waiting run."""
    slug = upload_run(uploader_client, ROLLBACK, {})
    calls: list[int] = []
    monkeypatch.setattr(worker.jobs, "claim", _outage(jobs.claim, 2, calls))
    stop = threading.Event()
    kwargs = {"stop": stop, "poll_interval": 0.01, "heartbeat_file": tmp_path / "beat"}
    thread = threading.Thread(target=run_worker, args=(settings,), kwargs=kwargs)
    thread.start()
    try:
        _wait_for(lambda: run_row(db, slug).status == "ready")
    finally:
        stop.set()
        thread.join(timeout=10)
    assert not thread.is_alive()
    assert "round failed (1 in a row)" in caplog.text  # the main loop's or the agents' thread's claim
    # with --once (cron, tests) the error is raised, as before
    calls.clear()
    with pytest.raises(OperationalError):
        run_worker(settings, once=True)


def test_worker_started_while_the_database_is_down_keeps_trying(settings: Settings, tmp_path: Path, caplog):
    down = settings.model_copy(update={"database_url": "postgresql+psycopg://cosmos:x@127.0.0.1:9/cosmos"})
    stop = threading.Event()
    beat = tmp_path / "beat"
    kwargs = {"stop": stop, "poll_interval": 0.01, "heartbeat_file": beat, "heartbeat_every": 0.05}
    thread = threading.Thread(target=run_worker, args=(down,), kwargs=kwargs)
    thread.start()
    try:
        _wait_for(lambda: "worker round failed (2 in a row)" in caplog.text)
        assert thread.is_alive()
        assert not beat.exists()  # no heartbeat while the database is out of reach: unhealthy
    finally:
        stop.set()
        thread.join(timeout=10)
    assert not thread.is_alive()


def test_agents_thread_survives_a_failing_claim(settings: Settings, clean_db, monkeypatch, caplog):
    from cosmos.agents import jobs as agent_jobs

    calls: list[int] = []
    real = _outage(jobs.claim, 1, calls)
    stop = threading.Event()

    def claim(*args: Any, **kwargs: Any) -> Any:
        if len(calls) >= 2:
            stop.set()
        return real(*args, **kwargs)

    monkeypatch.setattr(agent_jobs.jobs, "claim", claim)
    engine = make_engine(settings.database_url)
    try:
        sessions = make_sessionmaker(engine)
        store = make_blob_store(settings)
        assert agent_jobs.run_agents(settings, sessions, store, stop, poll_interval=0.01) == 0
    finally:
        engine.dispose()
    assert len(calls) >= 2  # it claimed again after the error instead of dying
    assert "agent jobs: round failed (1 in a row)" in caplog.text


def test_worker_restarts_an_agents_thread_that_ended(
    settings: Settings, clean_db, tmp_path: Path, monkeypatch
):
    from cosmos.agents import jobs as agent_jobs

    starts: list[int] = []

    def short_lived(*args: Any, **kwargs: Any) -> int:
        starts.append(1)  # ends at once, as a thread killed by a bug would
        return 0

    monkeypatch.setattr(agent_jobs, "run_agents", short_lived)
    stop = threading.Event()
    kwargs = {"stop": stop, "poll_interval": 0.01, "heartbeat_file": tmp_path / "beat"}
    thread = threading.Thread(target=run_worker, args=(settings,), kwargs=kwargs)
    thread.start()
    try:
        _wait_for(lambda: len(starts) >= 3)
    finally:
        stop.set()
        thread.join(timeout=10)


def test_heartbeat_file_and_check(settings: Settings, clean_db, tmp_path: Path, monkeypatch):
    beat = tmp_path / "beat"
    stop = threading.Event()
    kwargs = {"stop": stop, "poll_interval": 0.01, "heartbeat_file": beat, "heartbeat_every": 0.05}
    thread = threading.Thread(target=run_worker, args=(settings,), kwargs=kwargs)
    thread.start()
    try:
        _wait_for(beat.exists)
    finally:
        stop.set()
        thread.join(timeout=10)
    age = worker.heartbeat_age(beat)
    assert age is not None and age < 5
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", beat)
    result = CliRunner().invoke(cli.app, ["worker", "--check"])
    assert result.exit_code == 0, result.output
    os.utime(beat, (time.time() - 600, time.time() - 600))
    result = CliRunner().invoke(cli.app, ["worker", "--check"])
    assert result.exit_code == 1 and "60" in result.output and "seconds ago" in result.output
    beat.unlink()
    result = CliRunner().invoke(cli.app, ["worker", "--check"])
    assert result.exit_code == 1 and "no heartbeat" in result.output


def test_the_heartbeat_file_is_the_workers_own(tmp_path: Path):
    """In the shared temporary directory another local user could make the file and fake the worker's health:
    it lives in a directory of the user's own, and a file or directory anyone else can write is not believed."""
    assert worker.HEARTBEAT_FILE.parent.name == f"cosmos-{os.getuid()}"
    beat = tmp_path / "own" / "worker.heartbeat"
    worker.touch_private(beat)
    assert stat.S_IMODE(beat.parent.stat().st_mode) == 0o700 and stat.S_IMODE(beat.stat().st_mode) == 0o600
    assert worker.heartbeat_age(beat) is not None
    shared = tmp_path / "shared"
    shared.mkdir()
    shared.chmod(0o777)
    (shared / "worker.heartbeat").touch()
    assert worker.heartbeat_age(shared / "worker.heartbeat") is None
    with pytest.raises(PermissionError):
        worker.touch_private(shared / "worker.heartbeat")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.touch()
    (beat.parent / "linked").symlink_to(elsewhere)
    assert worker.heartbeat_age(beat.parent / "linked") is None
    with pytest.raises(OSError):
        worker.touch_private(beat.parent / "linked")


def test_heartbeat_keeps_a_long_job_from_being_requeued(settings: Settings, db, tmp_path: Path):
    jobs.enqueue(db, jobs.GITHUB_EVENT)
    db.commit()
    job_id = jobs.claim(db).id
    db.execute(
        update(Job).values(
            started_at=func.now() - timedelta(minutes=10), heartbeat_at=func.now() - timedelta(minutes=5)
        )
    )
    db.commit()
    in_flight = jobs.InFlight()
    in_flight.hold(jobs.Claim.of(db.get(Job, job_id, populate_existing=True)))
    engine = make_engine(settings.database_url)
    try:
        assert worker.Heartbeat(make_sessionmaker(engine), [in_flight], tmp_path / "beat").beat()
    finally:
        engine.dispose()
    assert jobs.requeue_stale(db).requeued == 0
    assert (tmp_path / "beat").exists()


def test_stopping_mid_parse_puts_the_job_back(
    uploader_client: TestClient, upload_run, settings: Settings, db, tmp_path: Path, monkeypatch
):
    """SIGTERM in the middle of a parse: the parse gets `stop_grace` seconds, then its job goes back to the
    queue, its attempt not counted, and the worker exits."""
    slug = upload_run(uploader_client, ROLLBACK, {})
    parsing = threading.Event()

    def slow(*args: Any, **kwargs: Any) -> bool:
        parsing.set()
        for _ in range(500):
            time.sleep(0.02)
        raise AssertionError("the parse was not stopped")

    monkeypatch.setattr(worker, "process_job", slow)

    def terminate() -> None:
        parsing.wait(10)
        os.kill(os.getpid(), signal.SIGTERM)

    before = signal.getsignal(signal.SIGTERM)
    killer = threading.Thread(target=terminate)
    killer.start()
    started = time.monotonic()
    processed = run_worker(settings, poll_interval=0.01, heartbeat_file=tmp_path / "beat", stop_grace=0.3)
    killer.join()
    assert processed == 0 and time.monotonic() - started < 8
    job = db.scalar(select(Job).where(Job.run_id == run_row(db, slug).id))
    assert (job.status, job.attempts) == ("queued", 0)
    assert signal.getsignal(signal.SIGTERM) is before  # the worker's handlers are taken back


def test_heartbeat_marks_a_lost_lease(settings: Settings, db, tmp_path: Path):
    """The job was requeued as this worker's heartbeats lapsed: the next beat says so (`InFlight.lost`)."""
    jobs.enqueue(db, jobs.GITHUB_EVENT)
    db.commit()
    in_flight = jobs.InFlight()
    in_flight.hold(jobs.Claim.of(jobs.claim(db)))
    db.execute(
        update(Job).values(
            started_at=func.now() - timedelta(minutes=10), heartbeat_at=func.now() - timedelta(minutes=5)
        )
    )
    db.commit()
    assert jobs.requeue_stale(db).requeued == 1
    jobs.claim(db)  # another worker holds it now
    engine = make_engine(settings.database_url)
    try:
        assert worker.Heartbeat(make_sessionmaker(engine), [in_flight], tmp_path / "beat").beat()
    finally:
        engine.dispose()
    assert in_flight.lost


def test_a_parse_that_lost_its_lease_leaves_the_run_to_the_next_worker(
    uploader_client: TestClient, upload_run, settings: Settings, db, monkeypatch
):
    """The job goes back to the queue while worker A parses (its lease ran out): A's load is rolled back and
    nothing is announced; the worker that claims the job next loads the run."""
    slug = upload_run(uploader_client, ROLLBACK, {})
    real = worker.parse_run_dir
    announced: list[str] = []
    monkeypatch.setattr(worker, "after_run", lambda db, settings, run: announced.append(run.slug))

    def lapsed(path: Any) -> Any:
        with Session(db.get_bind()) as other:  # requeue_stale, on another worker
            other.execute(update(Job).values(status="queued", heartbeat_at=None))
            other.commit()
        return real(path)

    monkeypatch.setattr(worker, "parse_run_dir", lapsed)
    store = make_blob_store(settings)
    job = jobs.claim(db, [jobs.PARSE])
    assert process_job(db, store, job, settings=settings) is False
    run = run_row(db, slug)
    assert run.ready_at is None and run.status != "ready" and announced == []
    assert db.scalar(select(func.count()).select_from(Sample).where(Sample.run_id == run.id)) == 0
    monkeypatch.setattr(worker, "parse_run_dir", real)
    job = jobs.claim(db, [jobs.PARSE])
    assert job.attempts == 2
    assert process_job(db, store, job, settings=settings) is True
    assert run_row(db, slug).status == "ready" and announced == [slug]
    assert db.scalar(select(Job.status).where(Job.id == job.id)) == "done"


def test_a_run_too_big_in_total_fails_at_once(
    uploader_client: TestClient, upload_run, settings: Settings, db
):
    slug = upload_run(uploader_client, ROLLBACK, {})
    run = run_row(db, slug)
    job = jobs.claim(db, [jobs.PARSE])
    assert job is not None
    assert process_job(db, make_blob_store(settings), job, max_run_bytes=1000) is False
    run = run_row(db, slug)
    assert run.status == "failed" and "COSMOS_MAX_RUN_MB" in run.error
    assert db.scalar(select(Job.status).where(Job.id == job.id)) == "failed"  # not retried


def test_s3_errors_are_retried(uploader_client: TestClient, upload_run, settings: Settings, db, monkeypatch):
    class EndpointConnectionError(Exception):
        pass

    EndpointConnectionError.__module__ = "botocore.exceptions"

    def unreachable(*args: Any, **kwargs: Any) -> list[str]:
        raise EndpointConnectionError("Could not connect to the endpoint URL")

    monkeypatch.setattr(worker, "materialize_run", unreachable)
    slug = upload_run(uploader_client, ROLLBACK, {})
    job = jobs.claim(db, [jobs.PARSE])
    assert job is not None
    assert process_job(db, make_blob_store(settings), job) is False
    assert run_row(db, slug).status == "queued"
    assert db.scalar(select(Job.status).where(Job.id == job.id)) == "queued"


# --- configuration and start-up -------------------------------------------------------------


def test_nonsensical_settings_are_refused(settings: Settings):
    base = settings.model_dump()
    for change, said in (
        ({"max_log_mb": 0}, "max_log_mb"),
        ({"retention_days": 0}, "retention_days"),
        ({"session_days": -1}, "session_days"),
        ({"disk_warn_pct": 0}, "disk_warn_pct"),
        ({"disk_warn_pct": 95, "disk_refuse_pct": 90}, "COSMOS_DISK_REFUSE_PCT"),
        ({"storage": "s3", "s3_bucket": ""}, "COSMOS_S3_BUCKET"),
        ({"db_pool_size": 0}, "db_pool_size"),
        ({"max_run_mb": 0}, "max_run_mb"),
    ):
        with pytest.raises(ValueError, match=said):
            Settings(**{**base, **change})
    assert Settings(**{**base, "max_run_mb": 1, "max_log_mb": 8}).max_run_bytes == 8 * 1024 * 1024


def test_server_commands_explain_a_bad_configuration_in_one_line(settings: Settings, monkeypatch):
    runner = CliRunner()
    base = settings.model_dump()

    def bad(**change: Any) -> Callable[[], Settings]:
        return lambda: Settings(**{**base, **change})

    monkeypatch.setattr(cli, "_settings", bad(secret_key="", dev_login=False))
    result = runner.invoke(cli.app, ["migrate"])
    assert result.exit_code == 1 and "COSMOS_SECRET_KEY is required" in result.output, result.output
    assert "Traceback" not in result.output and len(result.output.splitlines()) <= 3
    monkeypatch.setattr(cli, "_settings", bad(max_log_mb=0))
    result = runner.invoke(cli.app, ["worker", "--once"])
    assert (
        result.exit_code == 1
        and "COSMOS_MAX_LOG_MB: Input should be greater than or equal to 1" in result.output
    )
    down = settings.model_copy(update={"database_url": "postgresql+psycopg://cosmos:pw@127.0.0.1:9/cosmos"})
    monkeypatch.setattr(cli, "_settings", lambda: down)
    result = runner.invoke(cli.app, ["migrate"])
    assert result.exit_code == 1, result.output
    assert "cannot reach the database at 127.0.0.1:9/cosmos" in result.output and "pw" not in result.output
    assert len(result.output.splitlines()) <= 3


def test_migrate_says_what_it_did(settings: Settings, clean_db, monkeypatch):
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    result = CliRunner().invoke(cli.app, ["migrate"])
    assert result.exit_code == 0 and "already up to date" in result.output, result.output


def test_an_unwritable_blob_store_stops_the_start(settings: Settings, tmp_path: Path, monkeypatch):
    blocked = tmp_path / "a-file"
    blocked.write_text("not a folder")
    monkeypatch.setattr(cli, "_settings", lambda: settings.model_copy(update={"blob_dir": blocked / "blobs"}))
    result = CliRunner().invoke(cli.app, ["worker", "--once"])
    assert (
        result.exit_code == 1 and "cannot keep files" in result.output and "COSMOS_BLOB_DIR" in result.output
    )


def test_readyz_checks_the_database(client: TestClient, make_app, settings: Settings):
    assert client.get("/readyz").json() == {"ok": True, "database": "ok"}
    down = settings.model_copy(update={"database_url": "postgresql+psycopg://cosmos:pw@127.0.0.1:9/cosmos"})
    with TestClient(make_app(down)) as offline:
        response = offline.get("/readyz")
        assert response.status_code == 503 and response.json() == {
            "ok": False,
            "database": "OperationalError",
        }
        assert offline.get("/healthz").status_code == 200  # liveness never touches the database


def test_the_hourly_sweep_purges_what_nothing_needs(db: Session, settings: Settings, make_user):
    """Expired web sessions, OAuth clients that never got a token, and jobs finished a month ago go; what is
    still live stays. The worker's hourly sweep runs it."""
    from cosmos.models import OAuthClient, OAuthGrant, WebSession
    from cosmos.worker import purge_tables, run_worker

    now = utcnow()
    user = make_user("sam", "user")
    db.add_all(
        [
            WebSession(id="old", user_id=user.id, expires_at=now - timedelta(minutes=1)),
            WebSession(id="live", user_id=user.id, expires_at=now + timedelta(days=1)),
        ]
    )
    stale = now - timedelta(days=2)
    unused = OAuthClient(client_id="unused", kind="dcr", created_at=stale)
    fresh = OAuthClient(client_id="fresh", kind="dcr", created_at=now)
    used = OAuthClient(client_id="used", kind="dcr", created_at=stale, last_used_at=stale)
    granted = OAuthClient(client_id="granted", kind="dcr", created_at=stale)
    db.add_all([unused, fresh, used, granted])
    db.flush()
    db.add(OAuthGrant(client_id=granted.id, user_id=user.id, scope="", resource=settings.mcp_url))
    month = now - jobs.FINISHED_KEPT - timedelta(hours=1)
    db.add_all(
        [
            Job(kind="health", status="done", finished_at=month),
            Job(kind="health", status="failed", finished_at=month),
            Job(kind="health", status="done", finished_at=now),
            Job(kind="health", status="queued"),
        ]
    )
    db.commit()
    assert purge_tables(db, now) == {"sessions": 1, "oauth_clients": 1, "jobs": 2}
    db.commit()
    assert set(db.scalars(select(WebSession.id))) == {"live"}
    assert set(db.scalars(select(OAuthClient.client_id))) == {"fresh", "used", "granted"}
    assert db.scalar(select(func.count()).select_from(Job)) == 2
    db.add(WebSession(id="old2", user_id=user.id, expires_at=now - timedelta(minutes=1)))
    db.commit()
    run_worker(settings, once=True)
    db.expire_all()
    assert set(db.scalars(select(WebSession.id))) == {"live"}
