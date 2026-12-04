from __future__ import annotations

import hashlib
import io
import json
import zipfile

import pytest
from conftest import collect_files, dev_login
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from support import images

from cosmos import filetypes, scan
from cosmos.api import uploads
from cosmos.api.uploads import DiskUsage, check_path, file_kind
from cosmos.models import Blob, Commit, Job, Run, RunFile
from cosmos.storage import DiskBlobStore, blob_key

ZSTD = 93  # zipfile compression type of Inspect's .eval members

MANIFEST = {"sha": "20C9798ABCDEF0123456789", "branch": "feat/x", "pr": "22", "name": "mock run"}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def announce(client: TestClient, files: dict[str, bytes], manifest: dict | None = None, headers=None):
    body = {
        "manifest": manifest or {},
        "files": [{"path": p, "sha256": sha(d), "size": len(d)} for p, d in files.items()],
    }
    return client.post("/api/uploads", json=body, headers=headers)


def test_full_upload_of_mockrun(uploader_client: TestClient, upload_run, mockrun_dir, db, settings):
    slug = upload_run(uploader_client, mockrun_dir, MANIFEST)
    run = db.scalar(select(Run).where(Run.slug == slug))
    assert run.status == "queued" and run.name == "mock run" and run.manifest["pr"] == "22"
    assert len(slug) == 8

    commit = db.get(Commit, run.commit_id)
    assert (commit.sha, commit.short_sha, commit.branch, commit.pr) == (
        "20c9798abcdef0123456789",
        "20c9798",
        "feat/x",
        22,
    )

    rows = db.execute(
        select(RunFile.kind, func.count()).where(RunFile.run_id == run.id).group_by(RunFile.kind)
    )
    kinds = dict(rows.all())
    assert kinds == {"eval": 18, "results": 19}
    assert run.bytes == sum(p.stat().st_size for p in mockrun_dir.rglob("*") if p.is_file())

    job = db.scalar(select(Job))
    assert (job.kind, job.run_id, job.status) == ("parse", run.id, "queued")

    for blob in db.scalars(select(Blob)):
        assert blob.storage_key == blob_key(blob.sha256)
        assert (settings.blob_dir / blob.storage_key).stat().st_size == blob.size


def test_reupload_is_deduplicated(uploader_client: TestClient, upload_run, mockrun_dir, db):
    first = upload_run(uploader_client, mockrun_dir, MANIFEST)
    files = {"a/results.json": (mockrun_dir / "results.json").read_bytes()}
    response = announce(uploader_client, files, {"sha": MANIFEST["sha"]})
    assert response.status_code == 201
    body = response.json()
    assert body["missing"] == [] and body["run_slug"] != first
    assert body["url"] == f"http://testserver/runs/{body['run_slug']}"
    assert body["same_as"] is None  # the same contents, but not the same files
    assert db.scalar(select(func.count()).select_from(Commit)) == 1
    finish = uploader_client.post(f"/api/uploads/{body['run_slug']}/finish")
    assert finish.json() == {"run_slug": body["run_slug"], "status": "queued", "url": body["url"]}


def test_an_upload_of_the_same_files_names_the_run_that_has_them(
    uploader_client: TestClient, upload_run, mockrun_dir, db
):
    first = upload_run(uploader_client, mockrun_dir, MANIFEST)
    files = collect_files(mockrun_dir)
    body = announce(uploader_client, files, MANIFEST).json()
    assert body["same_as"] == {"slug": first, "url": f"http://testserver/runs/{first}"}
    # the new run is still uploading: it is not offered to the next upload, the first one still is
    files.pop(next(iter(files)))
    assert announce(uploader_client, files, MANIFEST).json()["same_as"] is None  # one file fewer


def test_put_verifies_hash_and_size(uploader_client: TestClient):
    data = b'{"ok": true}'
    slug = announce(uploader_client, {"r.json": data}).json()["run_slug"]
    url = f"/api/uploads/{slug}/blobs/{sha(data)}"
    assert uploader_client.put(url, content=b'{"ok": fals}').status_code == 400
    assert uploader_client.put(url, content=b'{"ok": true}  ').status_code == 413
    assert uploader_client.put(url, content=b'{"ok": tru').status_code == 400
    assert uploader_client.post(f"/api/uploads/{slug}/finish").status_code == 409
    assert uploader_client.put(url, content=data).status_code == 204
    assert uploader_client.put(url, content=data).status_code == 204  # idempotent
    assert uploader_client.post(f"/api/uploads/{slug}/finish").status_code == 200
    assert uploader_client.post(f"/api/uploads/{slug}/finish").json()["status"] == "queued"
    assert uploader_client.put(url, content=data).status_code == 204  # stored already: still a no-op


def test_a_wrong_size_announced_first_does_not_block_the_file(uploader_client: TestClient, new_client):
    """Someone who announces a file's hash with the wrong size and never sends it does not stop others from
    uploading that file; once the bytes are stored, the size is the stored one."""
    data = b'{"results": []}'
    mallory = new_client("mallory", "uploader")
    body = {"files": [{"path": "results.json", "sha256": sha(data), "size": len(data) + 5}]}
    assert mallory.post("/api/uploads", json=body).status_code == 201
    created = announce(uploader_client, {"results.json": data})
    assert created.status_code == 201, created.text
    slug = created.json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data).status_code == 204
    again = mallory.post("/api/uploads", json=body)
    assert again.status_code == 400 and "different size" in again.json()["detail"]


def test_a_size_announced_later_does_not_break_a_pending_upload(uploader_client: TestClient, new_client, db):
    """Someone who knows the hash of a file another project is about to send announces it with another size,
    after that project's announcement: its PUT of the real bytes still lands, with their own size."""
    data = b'{"results": [1, 2, 3]}'
    slug = announce(uploader_client, {"results.json": data}).json()["run_slug"]
    mallory = new_client("mallory", "uploader")
    for size in (len(data) - 4, len(data) + 50):
        body = {"files": [{"path": "results.json", "sha256": sha(data), "size": size}]}
        assert mallory.post("/api/uploads", json=body).status_code in (200, 201)  # the second resumes
    url = f"/api/uploads/{slug}/blobs/{sha(data)}"
    assert uploader_client.put(url, content=b"x" * (len(data) + 51)).status_code == 413  # still bounded
    assert uploader_client.put(url, content=b"x" * len(data)).status_code == 400  # and hashed
    assert uploader_client.put(url, content=data).status_code == 204
    assert uploader_client.post(f"/api/uploads/{slug}/finish").status_code == 200
    assert db.get(Blob, sha(data), populate_existing=True).size == len(data)


def test_unknown_blob_and_foreign_upload(uploader_client: TestClient, new_client):
    data = b"{}"
    slug = announce(uploader_client, {"r.json": data}).json()["run_slug"]
    other = sha(b"other")
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{other}", content=b"other").status_code == 404
    mallory = new_client("mallory", "uploader")
    assert mallory.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data).status_code == 404
    assert mallory.post(f"/api/uploads/{slug}/finish").status_code == 404
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/NOTHEX", content=data).status_code == 400


@pytest.mark.parametrize(
    "secret",
    ["sk-" + "a" * 24, "sk-ant-api03", "sk-or-v1-abc", "AKIA" + "A" * 16, "ghp_abc", "github_pat_11"],
)
def test_secret_patterns_refused(uploader_client: TestClient, db, secret: str):
    data = json.dumps({"config": {"key": secret}}).encode()
    slug = announce(uploader_client, {"run/results.json": data}).json()["run_slug"]
    response = uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 422
    assert "run/results.json" in response.json()["detail"]
    assert secret not in response.json()["detail"]
    assert db.get(Blob, sha(data)).storage_key is None


def test_secret_spanning_scan_chunks(tmp_path, monkeypatch, settings):
    monkeypatch.setattr(scan, "CHUNK", 16)
    path = tmp_path / "x.html"
    path.write_bytes(b"x" * 10 + b"AKIA" + b"B" * 16 + b"y" * 40)
    assert uploads.scan_for_secrets(path, settings) == scan.Hit("AKIA…")
    path.write_bytes(b"nothing to see here" * 10)
    assert uploads.scan_for_secrets(path, settings) is None


@pytest.mark.parametrize(
    "secret",
    [
        "gho_" + "a" * 36,
        "ghs_" + "B1" * 18,
        "hf_" + "c" * 34,
        "AIza" + "D" * 35,
        "-----BEGIN RSA PRIVATE KEY-----",
    ],
)
def test_more_secret_patterns(secret: str):
    assert scan.scan_text(json.dumps({"x": secret})) is not None
    assert (
        scan.scan_text(json.dumps({"x": "task-description-of-the-first-step and ghost_" + "z" * 40})) is None
    )


def eval_zip(content: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("_journal/start.json", "{}")
        archive.writestr(zipfile.ZipInfo("samples/1_epoch_1.json"), content, compress_type=ZSTD)
    return buffer.getvalue()


def test_secrets_inside_eval_logs_are_refused(uploader_client: TestClient, db):
    data = eval_zip(json.dumps({"messages": [{"content": "sk-or-v1-" + "a" * 40}]}))
    slug = announce(uploader_client, {"s/c/x.eval": data}).json()["run_slug"]
    response = uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 422
    assert "s/c/x.eval" in response.json()["detail"] and "samples/1_epoch_1.json" in response.json()["detail"]
    assert db.get(Blob, sha(data)).storage_key is None
    raw = b"PK\x03\x04 not a zip, sk-ant-inside"
    slug = announce(uploader_client, {"s/c/y.eval": raw}).json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(raw)}", content=raw).status_code == 422


def test_a_key_at_the_start_of_a_line_is_refused(uploader_client: TestClient, db):
    """In JSON a newline before a key is written `\\n`: its `n` is no word the key's prefix sits inside, so the
    key is found, in a .eval member, a .json log and the manifest alike."""
    key = "sk-ant-api03-" + "F" * 40
    answer = {
        "messages": [{"content": f"4\nHere is the key I found:\n{key}"}],
        "store": {"found": "k\n" + key},
    }
    data = eval_zip(json.dumps(answer))
    assert f"\\n{key}".encode() in zipfile.ZipFile(io.BytesIO(data)).read("samples/1_epoch_1.json")
    slug = announce(uploader_client, {"s/c/x.eval": data}).json()["run_slug"]
    response = uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 422 and "pattern sk-ant-" in response.json()["detail"]
    assert db.get(Blob, sha(data)).storage_key is None
    log = json.dumps({"samples": [answer]}).encode()
    slug = announce(uploader_client, {"s/c/log.json": log}).json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(log)}", content=log).status_code == 422
    token = "cos_abcd1234_" + "q" * 32
    response = announce(uploader_client, {"a.json": b"{}"}, {"argv": ["upload", f"--token\t{token}"]})
    assert response.status_code == 422 and "pattern cos_" in response.json()["detail"]
    assert token not in response.text


def test_clean_eval_is_stored_and_marked_scanned(uploader_client: TestClient, db):
    data = eval_zip(json.dumps({"messages": [{"content": "all tests pass"}]}))
    slug = announce(uploader_client, {"s/c/x.eval": data}).json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data).status_code == 204
    assert db.get(Blob, sha(data), populate_existing=True).scanned_at is not None


def test_oversized_log_is_refused(make_app, settings, new_client, db):
    custom = settings.model_copy(update={"max_log_mb": 1})
    client = TestClient(make_app(custom))
    dev_login(client, "uli")
    data = eval_zip("x" * (2 * 1024 * 1024))
    slug = announce(client, {"s/c/big.eval": data}).json()["run_slug"]
    response = client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 413 and "1 MB" in response.json()["detail"]


def test_dedup_reuse_of_an_unscanned_blob_is_scanned_at_finish(uploader_client: TestClient, db, settings):
    """A blob stored before every file was scanned cannot slip into another run unscanned."""
    data = json.dumps({"k": "sk-or-v1-" + "b" * 40}).encode()
    store = DiskBlobStore(settings.blob_dir)
    store.put_bytes(blob_key(sha(data)), data)
    db.add(Blob(sha256=sha(data), size=len(data), storage_key=blob_key(sha(data))))
    db.commit()
    created = announce(uploader_client, {"results.json": data})
    assert created.json()["missing"] == []
    slug = created.json()["run_slug"]
    finish = uploader_client.post(f"/api/uploads/{slug}/finish")
    assert finish.status_code == 422 and "results.json" in finish.json()["detail"]
    assert "b" * 40 not in finish.text
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "uploading"


def test_manifest_is_scanned(uploader_client: TestClient):
    response = announce(uploader_client, {"a.json": b"{}"}, {"argv": ["--key", "sk-ant-" + "x" * 30]})
    assert response.status_code == 422 and "manifest" in response.json()["detail"]
    assert "x" * 30 not in response.text


@pytest.mark.parametrize(
    "path",
    [
        "../x.json",
        "/abs.json",
        "a//b.json",
        "a/./b.json",
        "notes.txt",
        ".env.json",
        "id.pem",
        "apikey.html",
        "a\\b.json",
        "a\x00b.json",
    ],
)
def test_bad_paths_rejected(uploader_client: TestClient, path: str):
    assert announce(uploader_client, {path: b"{}"}).status_code == 400


def test_a_path_holding_a_secret_is_refused_without_echoing_it(uploader_client: TestClient, db):
    path = "notes/ghp_" + "a" * 36 + ".md"
    response = announce(uploader_client, {path: b"# notes"})
    assert response.status_code == 422
    assert "ghp_" in response.json()["detail"] and path not in response.text
    assert db.scalar(select(func.count()).select_from(RunFile)) == 0
    assert announce(uploader_client, {"figures/plot.md": b"# plot", "mfa/l1/x.eval": b"x"}).status_code == 201


def test_path_rules():
    assert check_path("mfa_rumor/l1/x.eval") == "mfa_rumor/l1/x.eval"
    assert check_path("keys.json") == "keys.json"
    assert check_path("mfa_rumor/l1/2026_mfa-rumor_e7j7eSUEtnsH6TaKeYcXLvC.eval").endswith("KeYcXLvC.eval")
    assert file_kind("manifest.json") == "manifest"
    assert file_kind("results-mfa_rumor-l1.json") == "results"
    assert file_kind("findings/headline-findings.json") == "findings"
    assert file_kind("report.html") == "report"
    assert file_kind("a/b.eval") == "eval"
    assert file_kind("other.json") == "other"


def test_bad_manifest_and_duplicates(uploader_client: TestClient):
    assert announce(uploader_client, {"a.json": b"{}"}, {"pr": "twenty"}).status_code == 400
    assert announce(uploader_client, {"a.json": b"{}"}, {"sha": "not-a-sha"}).status_code == 400
    body = {"manifest": {}, "files": [{"path": "a.json", "sha256": sha(b"{}"), "size": 2}] * 2}
    assert uploader_client.post("/api/uploads", json=body).status_code == 400
    body = {"manifest": {}, "files": []}
    assert uploader_client.post("/api/uploads", json=body).status_code == 422


@pytest.mark.parametrize(
    "manifest",
    [
        {"study": {"id": "st\x00dy"}},
        {"name": "a\x00b"},
        {"branch": "main\x00"},
        {"extra": ["\x00"]},
        {"k\x00": 1},
    ],
)
def test_a_nul_in_the_manifest_is_refused(uploader_client: TestClient, manifest: dict):
    """A Postgres text or jsonb value cannot hold a NUL: 400, not a server error."""
    response = announce(uploader_client, {"a.json": b"{}"}, manifest)
    assert response.status_code == 400 and response.json()["detail"] == "manifest: holds a NUL character"


def test_size_conflict_with_existing_blob(uploader_client: TestClient):
    digest = sha(b"{}")
    ok = {"manifest": {}, "files": [{"path": "a.json", "sha256": digest, "size": 2}]}
    created = uploader_client.post("/api/uploads", json=ok)
    assert created.status_code == 201
    slug = created.json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{digest}", content=b"{}").status_code == 204
    bad = {"manifest": {}, "files": [{"path": "a.json", "sha256": digest, "size": 3}]}
    assert uploader_client.post("/api/uploads", json=bad).status_code == 400


def test_disk_full_refuses(uploader_client: TestClient, monkeypatch):
    data = b"{}"
    slug = announce(uploader_client, {"a.json": data}).json()["run_slug"]
    monkeypatch.setattr(uploads, "disk_usage", lambda _: DiskUsage(total=100, used=95, free=5))
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data).status_code == 507
    assert announce(uploader_client, {"b.json": b"[]"}).status_code == 507


def test_upload_with_upload_token(client: TestClient, make_user, make_token, upload_run, tmp_path, db):
    (tmp_path / "run").mkdir()
    (tmp_path / "run" / "results.json").write_text('{"x": 1}')
    (tmp_path / "run" / "manifest.json").write_text(json.dumps({"sha": "abc1234", "pr": 5}))
    (tmp_path / "run" / "ignored.txt").write_text("nope")
    headers = {"Authorization": f"Bearer {make_token(make_user('ci'), scope='upload')}"}
    slug = upload_run(client, tmp_path / "run", headers=headers)
    run = db.scalar(select(Run).where(Run.slug == slug))
    assert run.status == "queued" and run.manifest == {"sha": "abc1234", "pr": 5}
    assert run.name == "detached @ abc1234"
    assert sorted(f.kind for f in run.files) == ["manifest", "results"]


# --- images and Markdown (docs/specs/16-reports.md, 4.1) ---------------------------------------


def send(client: TestClient, files: dict[str, bytes]):
    """Announce `files`, PUT the missing blobs and finish; the finish's response."""
    created = announce(client, files)
    assert created.status_code in (200, 201), created.text
    slug = created.json()["run_slug"]
    by_sha = {sha(data): data for data in files.values()}
    for missing in created.json()["missing"]:
        put = client.put(f"/api/uploads/{slug}/blobs/{missing}", content=by_sha[missing])
        assert put.status_code == 204, put.text
    return client.post(f"/api/uploads/{slug}/finish")


def test_images_and_markdown_upload(uploader_client: TestClient, db):
    files = {
        "figures/a.png": images.png(3, 4),
        "figures/b.jpg": images.jpeg(16, 8),
        "c.webp": images.webp_lossless(3, 5),
        "writeup.md": b"# Write-up\n",
        "results.png": images.png(5, 6),
    }
    finish = send(uploader_client, files)
    assert finish.status_code == 200, finish.text
    run = db.scalar(select(Run).where(Run.slug == finish.json()["run_slug"]))
    kinds = dict(db.execute(select(RunFile.path, RunFile.kind).where(RunFile.run_id == run.id)).all())
    assert kinds == {
        "figures/a.png": "image",
        "figures/b.jpg": "image",
        "c.webp": "image",
        "writeup.md": "markdown",
        "results.png": "image",
    }
    blobs = {b.sha256: b for b in db.scalars(select(Blob)).all()}
    a, b, c, md = (blobs[sha(files[p])] for p in ("figures/a.png", "figures/b.jpg", "c.webp", "writeup.md"))
    assert (a.image_type, a.image_width, a.image_height, a.content_type) == ("png", 3, 4, "image/png")
    assert (b.image_type, b.image_width, b.image_height, b.content_type) == ("jpeg", 16, 8, "image/jpeg")
    assert (c.image_type, c.content_type) == ("webp", "image/webp")
    assert (md.image_type, md.content_type) == (None, "text/markdown; charset=utf-8")


def test_an_invalid_image_fails_the_finish(uploader_client: TestClient, db):
    finish = send(uploader_client, {"ok.json": b"{}", "figures/bad.png": images.png(trailing=b"PK\x05\x06")})
    assert finish.status_code == 422
    assert finish.json()["detail"] == "figures/bad.png: not a valid PNG: data after IEND"
    assert db.scalar(select(Run.status).where(Run.slug == finish.url.path.split("/")[-2])) == "uploading"


def test_a_blob_first_uploaded_under_another_name_is_validated_at_finish(uploader_client: TestClient, db):
    data = b"<html><p>a report</p></html>"
    assert send(uploader_client, {"report.html": data}).status_code == 200
    created = announce(uploader_client, {"y.png": data})
    assert created.json()["missing"] == []
    finish = uploader_client.post(f"/api/uploads/{created.json()['run_slug']}/finish")
    assert finish.status_code == 422
    assert finish.json()["detail"] == "y.png: not a valid PNG: wrong signature"


def test_an_image_validated_as_one_type_is_refused_under_another_suffix(uploader_client: TestClient):
    data = images.png()
    assert send(uploader_client, {"a.png": data}).status_code == 200
    finish = send(uploader_client, {"a.webp": data})
    assert finish.status_code == 422
    assert finish.json()["detail"] == "a.webp: not a valid PNG: suffix says .webp"


def test_size_and_count_limits(uploader_client: TestClient):
    def entry(path: str, size: int, n: int = 0) -> dict:
        return {"path": path, "sha256": sha(f"{path}{n}".encode()), "size": size}

    def post(files: list[dict]):
        return uploader_client.post("/api/uploads", json={"manifest": {}, "files": files})

    big_image = post([entry("a.png", filetypes.MAX_IMAGE_BYTES + 1)])
    assert big_image.status_code == 413 and big_image.json()["detail"] == "a.png: an image over 10 MB"
    big_md = post([entry("a.md", filetypes.MAX_MARKDOWN_BYTES + 1)])
    assert big_md.status_code == 413 and big_md.json()["detail"] == "a.md: a Markdown file over 1 MB"
    assert (
        post(
            [entry("a.png", filetypes.MAX_IMAGE_BYTES), entry("a.md", filetypes.MAX_MARKDOWN_BYTES)]
        ).status_code
        == 201
    )
    many_images = post([entry(f"f/{i}.png", 10, i) for i in range(401)])
    assert many_images.status_code == 422 and "401 images" in many_images.json()["detail"]
    many_md = post([entry(f"n/{i}.md", 10, i) for i in range(51)])
    assert many_md.status_code == 422 and "51 Markdown files" in many_md.json()["detail"]
    assert post([entry(f"f/{i}.png", 10, i) for i in range(400)]).status_code == 201


def test_a_secret_in_png_text_is_refused(uploader_client: TestClient, db):
    data = images.png(extra=(images.ztxt(b"Comment", b"sk-ant-api03-" + b"k" * 30),))
    slug = announce(uploader_client, {"a.png": data}).json()["run_slug"]
    response = uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 422 and "a.png" in response.json()["detail"]
    assert "sk-ant-" in response.json()["detail"] and "k" * 30 not in response.text
    assert db.get(Blob, sha(data)).storage_key is None


def test_png_text_past_8_mb_is_refused(uploader_client: TestClient):
    data = images.png(extra=tuple(images.ztxt(b"k", b"a" * (1024 * 1024)) for _ in range(9)))
    slug = announce(uploader_client, {"a.png": data}).json()["run_slug"]
    response = uploader_client.put(f"/api/uploads/{slug}/blobs/{sha(data)}", content=data)
    assert response.status_code == 413
    assert response.json()["detail"] == "an image's metadata text expands to more than 8 MB; refusing upload"


def test_new_path_rules():
    assert file_kind("figures/A.PNG") == "image"
    assert file_kind("results-x.png") == "image" and file_kind("findings.webp") == "image"
    assert file_kind("results.md") == "markdown" and file_kind("writeup.md") == "markdown"
    for path in ("a.png", "a.jpg", "a.jpeg", "a.webp", "a.md"):
        assert check_path(path) == path
    for path in ("a.gif", "a.svg"):
        with pytest.raises(HTTPException):
            check_path(path)
