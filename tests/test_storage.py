"""`BlobStore.open`: a blob as a seekable file. On S3 it fetches only the bytes read (ranged GETs), so the
header of a big `.eval` log costs a few small requests, not a download of the log."""

from __future__ import annotations

import io
import json
import os
import re
import zipfile
from pathlib import Path

import pytest

from cosmos.logfiles import HEAD_BYTES, read_log_head
from cosmos.storage import RANGE_CHUNK, BlobReadError, DiskBlobStore, S3BlobStore, S3RangeReader

FIXTURES = Path(__file__).parent / "fixtures"
SPEC = {"task": "grade", "task_file": "evals/grade.py", "model": "openai/gpt-4o"}


class Body:
    def __init__(self, data: bytes) -> None:
        self._data, self.read_bytes, self.closed = data, 0, False

    def read(self, amt: int | None = None) -> bytes:
        out = self._data if amt is None else self._data[:amt]
        self._data = self._data[len(out) :]
        self.read_bytes += len(out)
        return out

    def close(self) -> None:
        self.closed = True


class FakeS3:
    """The calls `S3BlobStore.open` makes, on objects in memory, counting the bytes it sends."""

    def __init__(self, objects: dict[str, bytes], *, honour_ranges: bool = True) -> None:
        self.objects, self.honour_ranges = objects, honour_ranges
        self.sent, self.gets, self.bodies = 0, 0, []

    def head_object(self, Bucket: str, Key: str) -> dict:
        if Key not in self.objects:
            raise LookupError(f"NoSuchKey {Key}")  # boto3 raises its own ClientError, no OSError
        return {"ContentLength": len(self.objects[Key])}

    def get_object(self, Bucket: str, Key: str, Range: str | None = None) -> dict:
        data = self.objects[Key]
        self.gets += 1
        match = re.fullmatch(r"bytes=(\d+)-(\d+)", Range or "")
        if not self.honour_ranges or match is None:
            body = Body(data)
            self.bodies.append(body)
            return {"Body": body}
        start, end = int(match[1]), int(match[2])
        body = Body(data[start : end + 1])
        self.bodies.append(body)
        self.sent += len(body._data)
        return {"Body": body, "ContentRange": f"bytes {start}-{end}/{len(data)}"}


def big_eval(samples: int = 40, size: int = 200_000) -> bytes:
    """An `.eval` log of about `samples * size` bytes: incompressible sample members, then the header."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "_journal/start.json", json.dumps({"version": 2, "eval": SPEC, "plan": {"steps": []}})
        )
        for i in range(samples):
            archive.writestr(f"samples/{i}_epoch_1.json", os.urandom(size))
        archive.writestr("header.json", json.dumps({"version": 2, "status": "success", "eval": SPEC}))
    return buf.getvalue()


def s3(objects: dict[str, bytes], **kwargs: bool) -> tuple[S3BlobStore, FakeS3]:
    client = FakeS3({f"pre/{key}": data for key, data in objects.items()}, **kwargs)
    return S3BlobStore("bucket", prefix="pre/", client=client), client


def test_s3_reads_a_big_eval_logs_header_without_downloading_it():
    log = big_eval()
    store, client = s3({"ab/log": log})
    with store.open("ab/log") as fh:
        head = read_log_head(fh, ".eval")
    assert head is not None and head["eval"] == SPEC
    assert len(log) > 8_000_000 and client.sent < 4 * RANGE_CHUNK and client.gets <= 6
    assert all(body.closed for body in client.bodies)


def test_s3_reads_the_start_of_a_json_log():
    start = json.dumps({"version": 2, "status": "success", "eval": SPEC, "plan": {"steps": []}})
    log = start[:-1].encode() + b', "samples": [' + b'"x",' * 1_000_000 + b'"x"]}'
    store, client = s3({"cd/log": log})
    with store.open("cd/log") as fh:
        head = read_log_head(fh, ".json")
    assert head is not None and head["eval"] == SPEC and head["plan"] == {"steps": []}
    assert len(log) > 3 * HEAD_BYTES and client.sent <= HEAD_BYTES + RANGE_CHUNK


def test_s3_reader_seeks_like_a_file():
    _, client = s3({"k": bytes(range(256)) * 4})
    raw = S3RangeReader(client, "bucket", "pre/k")
    assert raw.size == 1024 and raw.seekable() and raw.readable()
    assert raw.seek(-24, io.SEEK_END) == 1000 and raw.read(8) == bytes(range(232, 240))
    assert raw.tell() == 1008 and raw.seek(8, io.SEEK_CUR) == 1016 and raw.read(100) == bytes(range(248, 256))
    assert raw.read(10) == b"" and client.gets == 2  # nothing is asked for past the end
    with pytest.raises(OSError):
        raw.seek(-2000, io.SEEK_END)
    with pytest.raises(ValueError):
        raw.seek(0, 7)
    # a blob too small for a zip is no log, as on disk
    tiny, _ = s3({"t": b"PK"})
    with tiny.open("t") as fh:
        assert read_log_head(fh, ".eval") is None


def test_s3_refuses_a_store_that_ignores_the_range():
    store, client = s3({"ab/log": big_eval(samples=4)}, honour_ranges=False)
    with pytest.raises(BlobReadError, match="ignored the byte range"), store.open("ab/log") as fh:
        read_log_head(fh, ".eval")
    assert client.bodies and all(body.read_bytes == 0 and body.closed for body in client.bodies)


class FailingBody(Body):
    def read(self, amt: int | None = None) -> bytes:
        raise TimeoutError("read timed out")  # an OSError, which zipfile would take for a bad file


def test_s3_store_errors_are_raised_not_taken_for_an_unreadable_log():
    store, _ = s3({})
    with pytest.raises(BlobReadError, match="NoSuchKey"), store.open("missing") as fh:
        read_log_head(fh, ".eval")
    store, client = s3({"ab/log": big_eval(samples=2)})
    real = client.get_object
    client.get_object = lambda **kw: {**real(**kw), "Body": FailingBody(b"")}
    with pytest.raises(BlobReadError, match="read timed out"), store.open("ab/log") as fh:
        read_log_head(fh, ".eval")


def test_disk_store_opens_the_blob(tmp_path: Path):
    store = DiskBlobStore(tmp_path)
    log = next((FIXTURES / "swarm").glob("*.eval"))
    store.put_bytes("ab/log", log.read_bytes())
    with store.open("ab/log") as fh:
        head = read_log_head(fh, ".eval")
    assert head is not None and head["eval"]["task"] == "swarm_quiz"
    with pytest.raises(ValueError):
        store.open("../outside").__enter__()
