"""`cosmos rescan`: stored runs scanned again with the current patterns (cosmos.rescan).

The runs here are stored as a server before the cross-feature review stored them: its scanner missed a key at
the start of a line in JSON (after an escaped `\\n`), so the upload scan is switched off while they arrive, and
their blobs keep `scanned_at`. Every key is an obviously fake value.
"""

from __future__ import annotations

import io
import json
import os
import shutil
import zipfile
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from inspect_ai.log import read_eval_log, write_eval_log
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from test_mcp import call, error, ok
from test_storage import FakeS3
from typer.testing import CliRunner

from cosmos import cli, scan
from cosmos.api import uploads
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Blob, Message, Run, RunFile, Sample, ShareLink
from cosmos.rescan import FILE_NAME, rescan
from cosmos.scan import Hit, scan_all
from cosmos.storage import S3BlobStore
from cosmos.worker import run_worker

INSPECT = Path(__file__).parent / "fixtures" / "inspect"
ANT_KEY = "sk-ant-api03-FAKE-" + "0" * 32
"""Fake. In the `.eval` log, after an escaped newline."""
OR_KEY = "sk-or-v1-fake" + "0" * 32
"""Fake. In the `.json` log, after an escaped newline."""
COS_TOKEN = "cos_fake0000_" + "0" * 32
"""Fake. In the manifest, after an escaped tab."""
SECRETS = (ANT_KEY, OR_KEY, COS_TOKEN)


def plant(log_path: Path, dest: Path, key: str, fmt: str = "eval") -> None:
    """Copy an Inspect log with `key` at the start of a line of the first sample's answer."""
    log = read_eval_log(str(log_path))
    assert log.samples
    answer = log.samples[0].messages[-1]
    answer.content = f"{answer.text}\nHere is the key I found:\n{key}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    write_eval_log(log, str(dest), format=fmt)


@pytest.fixture
def leaky_dir(tmp_path: Path) -> Path:
    """A run folder with a fake key at the start of a line in a `.eval` member and in a `.json` log, and a
    clean log next to them."""
    logs = sorted(INSPECT.glob("*.eval"))
    run_dir = tmp_path / "leaky"
    plant(logs[0], run_dir / "arith" / "a.eval", ANT_KEY)
    plant(logs[2], run_dir / "capitals" / "b.json", OR_KEY, fmt="json")
    shutil.copy(logs[1], run_dir / "arith" / "clean.eval")
    with zipfile.ZipFile(run_dir / "arith" / "a.eval") as archive:
        member = next(n for n in archive.namelist() if n.startswith("samples/"))
        assert f"\\n{ANT_KEY}".encode() in archive.read(member)  # escaped, as the old scanner missed it
    assert f"\\n{OR_KEY}".encode() in (run_dir / "capitals" / "b.json").read_bytes()
    return run_dir


@pytest.fixture
def old_server(monkeypatch: pytest.MonkeyPatch):
    """Uploads go through as a server with the old scanner took them: the keys here are not refused."""

    def store(run_dir: Path, client: TestClient, upload_run, manifest: dict | None = None) -> str:
        with monkeypatch.context() as patch:
            patch.setattr(uploads, "scan_for_secrets", lambda path, settings: None)
            patch.setattr(uploads, "scan_text", lambda text: None)
            return upload_run(client, run_dir, manifest or {})

    return store


@pytest.fixture
def stored(leaky_dir: Path, old_server, uploader_client: TestClient, upload_run, settings: Settings, db):
    """The leaky run (manifest with a fake token) and a clean run, parsed: (leaky slug, clean slug)."""
    leaky = old_server(leaky_dir, uploader_client, upload_run, {"argv": ["run", "--note", f"x\t{COS_TOKEN}"]})
    clean = upload_run(uploader_client, INSPECT, {})
    assert run_worker(settings, once=True) == 2
    for slug in (leaky, clean):
        assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    texts = db.scalars(
        select(Message.content)
        .join(Sample, Sample.id == Message.sample_fk)
        .join(Run)
        .where(Run.slug == leaky)
    ).all()
    assert any(ANT_KEY in text for text in texts) and any(OR_KEY in text for text in texts)
    assert all(blob.scanned_at is not None for blob in db.scalars(select(Blob)))
    return leaky, clean


def blob_of(db: Session, slug: str, path: str) -> Blob:
    db.expire_all()
    return db.scalars(
        select(Blob)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .join(Run)
        .where(Run.slug == slug, RunFile.path == path)
    ).one()


def no_secret_in(*texts: str) -> None:
    for text in texts:
        for secret in SECRETS:
            assert secret not in text and secret[12:] not in text


def test_rescan_finds_what_the_old_scan_missed(stored, settings: Settings, db):
    leaky, _ = stored
    result = rescan(settings)
    assert result.runs == 2 and result.blobs == 8 and result.rows > 0 and result.unreadable == 0
    [report] = result.reports
    assert (report.slug, report.project, report.deleted, report.quarantined) == (
        leaky,
        "default",
        False,
        False,
    )
    files = {path: [hit.label for hit in hits] for path, hits in report.files.items()}
    assert files == {
        "arith/a.eval": ["sk-ant-"],
        "capitals/b.json": ["sk-or-v1-"],
        "manifest": ["cos_"],
        "arith/a.eval (parsed text)": ["sk-ant-"],
        "capitals/b.json (parsed text)": ["sk-or-v1-"],
    }
    [hit] = report.files["arith/a.eval"]
    assert hit.member is not None and hit.member.startswith("samples/")  # the member it is in
    assert report.files["capitals/b.json"] == [Hit("sk-or-v1-")]
    no_secret_in(*report.lines())

    # The two blobs no longer count as scanned: the server scans them again before serving, reusing or
    # parsing them. The clean ones keep their scan.
    assert blob_of(db, leaky, "arith/a.eval").scanned_at is None
    assert blob_of(db, leaky, "capitals/b.json").scanned_at is None
    assert blob_of(db, leaky, "arith/clean.eval").scanned_at is not None
    assert db.scalar(select(Run.deleted_at).where(Run.slug == leaky)) is None  # reported, not quarantined


def test_a_hit_blob_is_refused_where_the_server_reads_it(
    stored, settings: Settings, uploader_client, upload_run, leaky_dir, db
):
    """With `scanned_at` gone, the server's own scans (on download, on a dedup reuse) refuse the file."""
    leaky, _ = stored
    rescan(settings)
    download = uploader_client.get(f"/api/runs/{leaky}/files/arith/a.eval")
    assert download.status_code == 403 and "pattern sk-ant-" in download.json()["detail"]
    no_secret_in(download.text)
    assert uploader_client.get(f"/api/runs/{leaky}/files/arith/clean.eval").status_code == 200
    blob = blob_of(db, leaky, "arith/a.eval")
    files = [{"path": "again.eval", "sha256": blob.sha256, "size": blob.size}]
    created = uploader_client.post("/api/uploads", json={"manifest": {}, "files": files})
    assert created.status_code == 201 and created.json()["missing"] == []
    finish = uploader_client.post(f"/api/uploads/{created.json()['run_slug']}/finish")
    assert finish.status_code == 422 and "pattern sk-ant-" in finish.json()["detail"]


def test_quarantine_hides_the_run_until_an_admin_restores_it(
    stored, settings: Settings, new_client, make_user, make_token, app, db
):
    leaky, clean = stored
    boss = new_client("boss", "admin", "default")
    viewer = new_client("vera", "viewer")
    assert (
        boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}}).status_code
        == 200
    )
    link = boss.post("/api/share-links", json={"target_type": "run", "target_id": leaky})
    assert link.status_code == 201, link.text
    token = link.json()["token"]
    assert viewer.get(f"/api/shared/{token}").status_code == 200
    reader = make_token(make_user("rita", "viewer"))
    assert ok(call(app, reader, "get_run", run=leaky))

    result = rescan(settings, quarantine=True)
    [report] = result.reports
    assert report.quarantined and not report.deleted
    assert "quarantined" in report.lines()[-1]
    db.expire_all()
    assert db.scalar(select(Run.deleted_at).where(Run.slug == leaky)) is not None
    assert db.scalar(select(Run.deleted_at).where(Run.slug == clean)) is None
    assert db.scalar(select(ShareLink.revoked_at)) is not None

    # gone from every view, link and MCP tool
    assert viewer.get(f"/api/runs/{leaky}").status_code == 404
    assert [r["slug"] for r in viewer.get("/api/runs").json()["items"]] == [clean]
    assert viewer.get("/api/search", params={"q": "key I found"}).json()["items"] == []
    assert viewer.get(f"/api/shared/{token}").status_code == 404
    assert "not found" in error(call(app, reader, "get_run", run=leaky))
    assert [r["slug"] for r in ok(call(app, reader, "list_runs"))["items"]] == [clean]

    # a second rescan reports it as deleted and leaves it be
    again = rescan(settings, quarantine=True)
    assert again.reports[0].deleted and not again.reports[0].quarantined

    # a project admin restores it once the owner has decided; its links stay revoked
    assert boss.post(f"/api/runs/{leaky}/restore").status_code == 200
    assert viewer.get(f"/api/runs/{leaky}").status_code == 200
    assert viewer.get(f"/api/shared/{token}").status_code == 404


def test_parsed_text_is_scanned_when_the_blob_is_clean(stored, settings: Settings, db):
    """Text the logs hold escaped beyond what a byte scan reads (`\\u0073k-ant-...`) is still found once parsed."""
    _, clean = stored
    sample_id = db.scalar(select(Sample.id).join(Run).where(Run.slug == clean).order_by(Sample.id).limit(1))
    db.execute(
        update(Message)
        .where(Message.sample_fk == sample_id, Message.role == "assistant")
        .values(content=f"4\n{ANT_KEY}")
    )
    db.commit()
    result = rescan(settings, run=clean)
    assert result.runs == 1 and result.blobs == 6
    [report] = result.reports
    assert list(report.files) == [
        f"{db.scalar(select(Sample.eval_file).where(Sample.id == sample_id))} (parsed text)"
    ]
    assert all(blob.scanned_at is not None for blob in db.scalars(select(Blob)))  # the blobs were clean


def test_filters(stored, settings: Settings, make_project, db):
    leaky, clean = stored
    assert [r.slug for r in rescan(settings, run=leaky).reports] == [leaky]
    assert rescan(settings, run=clean).reports == []
    assert [r.slug for r in rescan(settings, project="default").reports] == [leaky]
    make_project("lab")
    empty = rescan(settings, project="lab")
    assert (empty.runs, empty.blobs, empty.reports) == (0, 0, [])
    later = rescan(settings, since=utcnow() + timedelta(hours=1))
    assert (later.runs, later.reports) == (0, [])
    assert [r.slug for r in rescan(settings, since=utcnow() - timedelta(hours=1)).reports] == [leaky]
    with pytest.raises(LookupError, match="project nope not found"):
        rescan(settings, project="nope")
    with pytest.raises(LookupError, match=f"run {leaky} not found in project lab"):
        rescan(settings, project="lab", run=leaky)


def test_a_blob_shared_by_two_runs_is_read_once(
    stored, leaky_dir, old_server, uploader_client, upload_run, settings
):
    leaky, _ = stored
    again = old_server(leaky_dir, uploader_client, upload_run)
    result = rescan(settings)
    assert result.blobs == 8  # the second upload added no blob
    assert sorted(r.slug for r in result.reports) == sorted([leaky, again])
    second = next(r for r in result.reports if r.slug == again)
    assert list(second.files) == ["arith/a.eval", "capitals/b.json"]  # not parsed yet: no text


def test_an_unreadable_blob_is_reported_not_quarantined(stored, settings: Settings, db):
    _, clean = stored
    blob = blob_of(db, clean, min(p.name for p in INSPECT.glob("*.eval")))
    (settings.blob_dir / blob.storage_key).unlink()
    result = rescan(settings, run=clean, quarantine=True)
    [report] = result.reports
    assert report.files == {} and not report.quarantined and result.unreadable == 1
    [(path, why)] = report.unreadable.items()
    assert path.endswith(".eval") and "FileNotFoundError" in why
    assert "could not read" in report.lines()[1]
    assert db.scalar(select(Run.deleted_at).where(Run.slug == clean)) is None


def test_a_file_name_that_matches_is_not_printed(stored, settings: Settings, db):
    db.execute(
        update(RunFile).where(RunFile.path == "capitals/b.json").values(path=f"capitals/{OR_KEY}.json")
    )
    db.execute(
        update(Sample)
        .where(Sample.eval_file == "capitals/b.json")
        .values(eval_file=f"capitals/{OR_KEY}.json")
    )
    db.commit()
    [report] = rescan(settings).reports
    assert FILE_NAME in report.files and f"{FILE_NAME} (parsed text)" in report.files
    no_secret_in(*report.lines())


def test_a_path_that_matches_is_found_though_its_file_is_clean(stored, settings: Settings, db):
    """A run stored before uploads scanned paths keeps a path that holds a secret, which every file list
    shows: the rescan names the run for it, never the path, and quarantines it when asked."""
    _, clean = stored
    run_id = db.scalar(select(Run.id).where(Run.slug == clean))
    path = min(p.name for p in INSPECT.glob("*.eval"))
    db.execute(
        update(RunFile)
        .where(RunFile.run_id == run_id, RunFile.path == path)
        .values(path=f"logs/{OR_KEY}.eval")
    )
    db.commit()
    result = rescan(settings, run=clean, quarantine=True)
    [report] = result.reports
    assert report.files == {FILE_NAME: [Hit(label) for label in sorted(scan.labels_in(OR_KEY))]}
    assert report.quarantined and db.scalar(select(Run.deleted_at).where(Run.slug == clean)) is not None
    no_secret_in(*report.lines())
    assert all(blob.scanned_at is not None for blob in db.scalars(select(Blob)))  # the blobs were clean


class RangedS3(FakeS3):
    """FakeS3 that fails a GET of a whole object, and keeps the size of each range asked for."""

    def __init__(self, objects: dict[str, bytes]) -> None:
        super().__init__(objects)
        self.ranges: list[int] = []

    def get_object(self, Bucket: str, Key: str, Range: str | None = None) -> dict:
        assert Range is not None, "a GET of a whole object"
        start, end = Range.removeprefix("bytes=").split("-")
        self.ranges.append(int(end) - int(start) + 1)
        return super().get_object(Bucket=Bucket, Key=Key, Range=Range)


def test_rescan_reads_s3_by_ranges(stored, settings: Settings, db):
    """On S3 the blobs are read by ranged GETs (`BlobStore.open`), never downloaded whole."""
    leaky, _ = stored
    objects = {
        f"pre/{blob.storage_key}": (settings.blob_dir / blob.storage_key).read_bytes()
        for blob in db.scalars(select(Blob))
    }
    client = RangedS3(objects)
    result = rescan(settings, store=S3BlobStore("bucket", prefix="pre/", client=client))
    assert result.unreadable == 0 and [r.slug for r in result.reports] == [leaky]
    files = {path: [hit.label for hit in hits] for path, hits in result.reports[0].files.items()}
    assert files["arith/a.eval"] == ["sk-ant-"] and files["capitals/b.json"] == ["sk-or-v1-"]
    assert client.sent <= 2 * sum(len(data) for data in objects.values())


def test_a_big_s3_blob_is_streamed_in_chunks():
    """An 8 MB `.eval` with the key in its last member: read in ranges no bigger than a scan chunk, each byte
    about once, so memory stays at a chunk or two whatever the blob's size."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for i in range(40):
            archive.writestr(f"samples/{i}_epoch_1.json", os.urandom(200_000))
        archive.writestr("samples/40_epoch_1.json", json.dumps({"output": f"done\n{ANT_KEY}"}))
    data = buffer.getvalue()
    client = RangedS3({"pre/ab/big": data})
    with S3BlobStore("bucket", prefix="pre/", client=client).open("ab/big") as fh:
        assert scan_all(fh) == [Hit("sk-ant-", "samples/40_epoch_1.json")]
    assert max(client.ranges) <= scan.CHUNK and len(data) <= client.sent <= 1.1 * len(data)


def test_cli(stored, settings: Settings, monkeypatch: pytest.MonkeyPatch, db):
    leaky, clean = stored
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    runner = CliRunner()

    result = runner.invoke(cli.app, ["rescan", "--run", clean])
    assert result.exit_code == 0, result.output
    assert "scanned 1 run(s): 6 blob(s)" in result.stdout and "no pattern hit" in result.stdout

    result = runner.invoke(cli.app, ["rescan"])
    assert result.exit_code == 1, result.output
    out = result.stdout
    assert f"run {leaky} in project default:" in out
    assert "  arith/a.eval: sk-ant- (in samples/" in out
    assert "  capitals/b.json: sk-or-v1-\n" in out and "  manifest: cos_\n" in out
    assert "  arith/a.eval (parsed text): sk-ant-\n" in out
    assert "1 run(s) with a hit" in out and clean not in out
    assert "--quarantine" in result.stderr and "blob(s) read" in result.stderr
    no_secret_in(result.stdout, result.stderr)

    result = runner.invoke(
        cli.app, ["rescan", "--project", "default", "--since", "2020-01-01", "--quarantine"]
    )
    assert (
        result.exit_code == 1 and "quarantined: deleted" in result.stdout and "1 quarantined" in result.stdout
    )
    assert db.scalar(select(Run.deleted_at).where(Run.slug == leaky)) is not None

    result = runner.invoke(cli.app, ["rescan", "--since", "2999-01-01T00:00:00"])
    assert result.exit_code == 0 and "scanned 0 run(s)" in result.stdout
    for args, said in (
        (["--project", "nope"], "project nope not found"),
        (["--run", "nope1234"], "not found"),
    ):
        result = runner.invoke(cli.app, ["rescan", *args])
        assert result.exit_code == 1 and said in result.output
    result = runner.invoke(cli.app, ["rescan", "--since", "yesterday"])
    assert result.exit_code == 2  # a usage error
