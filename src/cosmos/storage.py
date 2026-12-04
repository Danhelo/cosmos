"""Blob storage: content-addressed files on local disk or in an S3-compatible bucket."""

from __future__ import annotations

import errno
import io
import os
import secrets
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO, Protocol, runtime_checkable

if TYPE_CHECKING:
    from cosmos.config import Settings

CHUNK = 1024 * 1024
RANGE_CHUNK = 256 * 1024
"""What an S3 blob opened with `S3BlobStore.open` fetches at least per read: one ranged GET."""


def blob_key(sha256: str) -> str:
    """Storage key of a blob: `ab/abcdef...`."""
    return f"{sha256[:2]}/{sha256}"


@runtime_checkable
class BlobStore(Protocol):
    def put_file(self, key: str, src: Path) -> None:
        """Store the file at `src` under `key`. `src` may be moved or deleted."""

    def put_bytes(self, key: str, data: bytes) -> None: ...

    def exists(self, key: str) -> bool: ...

    def get_bytes(self, key: str) -> bytes: ...

    def iter_chunks(self, key: str, chunk_size: int = CHUNK) -> Iterator[bytes]: ...

    def delete(self, key: str) -> None: ...

    def local_file(self, key: str) -> AbstractContextManager[Path]:
        """Context manager yielding a local `Path` with the blob's content (temp copy for S3)."""

    def open(self, key: str) -> AbstractContextManager[BinaryIO]:
        """Context manager yielding the blob as a seekable binary file. S3 fetches only the bytes read, so
        reading one member of a big zip does not download the whole blob, and raises BlobReadError when the
        store fails."""

    def staging_dir(self) -> Path:
        """Directory for temporary upload files (on the same filesystem as the store when possible)."""


class DiskBlobStore:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)

    def _path(self, key: str) -> Path:
        path = (self.root / key).resolve()
        if not path.is_relative_to(self.root.resolve()):
            raise ValueError(f"invalid blob key {key!r}")
        return path

    def put_file(self, key: str, src: Path) -> None:
        dest = self._path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.replace(src, dest)
        except OSError:
            shutil.copyfile(src, dest)
            Path(src).unlink(missing_ok=True)

    def put_bytes(self, key: str, data: bytes) -> None:
        dest = self._path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=dest.parent, prefix=".tmp-")
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, dest)

    def exists(self, key: str) -> bool:
        return self._path(key).is_file()

    def get_bytes(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def iter_chunks(self, key: str, chunk_size: int = CHUNK) -> Iterator[bytes]:
        with self._path(key).open("rb") as fh:
            while chunk := fh.read(chunk_size):
                yield chunk

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)

    @contextmanager
    def local_file(self, key: str) -> Iterator[Path]:
        yield self._path(key)

    @contextmanager
    def open(self, key: str) -> Iterator[BinaryIO]:
        with self._path(key).open("rb") as fh:
            yield fh

    def staging_dir(self) -> Path:
        path = self.root / ".staging"
        path.mkdir(parents=True, exist_ok=True)
        return path


class S3BlobStore:
    def __init__(
        self,
        bucket: str,
        prefix: str = "",
        endpoint_url: str | None = None,
        staging: Path | None = None,
        client: Any = None,
    ):
        if client is None:
            import boto3  # optional dependency: `pip install cosmos-evals[s3]`

            client = boto3.client("s3", endpoint_url=endpoint_url or None)
        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self.client = client
        self._staging = staging

    def _key(self, key: str) -> str:
        return f"{self.prefix}/{key}" if self.prefix else key

    def put_file(self, key: str, src: Path) -> None:
        self.client.upload_file(str(src), self.bucket, self._key(key))
        Path(src).unlink(missing_ok=True)

    def put_bytes(self, key: str, data: bytes) -> None:
        self.client.put_object(Bucket=self.bucket, Key=self._key(key), Body=data)

    def exists(self, key: str) -> bool:
        from botocore.exceptions import ClientError

        try:
            self.client.head_object(Bucket=self.bucket, Key=self._key(key))
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
                return False
            raise
        return True

    def get_bytes(self, key: str) -> bytes:
        return self.client.get_object(Bucket=self.bucket, Key=self._key(key))["Body"].read()

    def iter_chunks(self, key: str, chunk_size: int = CHUNK) -> Iterator[bytes]:
        body = self.client.get_object(Bucket=self.bucket, Key=self._key(key))["Body"]
        yield from body.iter_chunks(chunk_size)

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self._key(key))

    @contextmanager
    def local_file(self, key: str) -> Iterator[Path]:
        with tempfile.TemporaryDirectory(dir=self._staging) as tmp:
            path = Path(tmp) / Path(key).name
            self.client.download_file(self.bucket, self._key(key), str(path))
            yield path

    @contextmanager
    def open(self, key: str) -> Iterator[BinaryIO]:
        raw = S3RangeReader(self.client, self.bucket, self._key(key))
        with io.BufferedReader(raw, RANGE_CHUNK) as fh:
            yield fh

    def staging_dir(self) -> Path:
        path = self._staging or Path(tempfile.gettempdir()) / "cosmos-staging"
        path.mkdir(parents=True, exist_ok=True)
        return path


class BlobReadError(Exception):
    """The store failed to give a blob's bytes. Not an OSError, so that a reader such as `zipfile` does not
    take a failing store for a bad file."""


class S3RangeReader(io.RawIOBase):
    """An S3 object as a seekable raw file: each read is one ranged GET of the bytes asked for (wrap it in a
    `BufferedReader` for small reads), so nothing is fetched that is not read."""

    def __init__(self, client: Any, bucket: str, key: str) -> None:
        super().__init__()
        self._client, self._bucket, self._key = client, bucket, key
        try:
            self.size = int(client.head_object(Bucket=bucket, Key=key)["ContentLength"])
        except Exception as exc:
            raise BlobReadError(f"could not open {key}: {exc}") from exc
        self._pos = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        if whence == io.SEEK_SET:
            pos = offset
        elif whence == io.SEEK_CUR:
            pos = self._pos + offset
        elif whence == io.SEEK_END:
            pos = self.size + offset
        else:
            raise ValueError(f"invalid whence {whence!r}")
        if pos < 0:
            raise OSError(errno.EINVAL, "negative seek position")  # as a file says (zipfile relies on it)
        self._pos = pos
        return pos

    def readinto(self, buffer: Any) -> int:
        view = memoryview(buffer).cast("B")
        want = min(len(view), self.size - self._pos)
        if want <= 0:
            return 0
        try:
            response = self._client.get_object(
                Bucket=self._bucket, Key=self._key, Range=f"bytes={self._pos}-{self._pos + want - 1}"
            )
        except Exception as exc:
            raise BlobReadError(f"could not read {self._key}: {exc}") from exc
        body = response["Body"]
        if not response.get("ContentRange"):  # the store sends the whole object: do not read it
            body.close()
            raise BlobReadError(f"the store ignored the byte range asked for {self._key}")
        try:
            data = body.read(want)
        except Exception as exc:
            raise BlobReadError(f"could not read {self._key}: {exc}") from exc
        finally:
            body.close()
        view[: len(data)] = data
        self._pos += len(data)
        return len(data)


def fetch_blob(store: BlobStore, key: str, dest: Path) -> None:
    """Materialise a blob at `dest`: a hard link when the store is on the same filesystem, else a copy."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    with store.local_file(key) as src:
        try:
            os.link(src, dest)
        except OSError:
            shutil.copyfile(src, dest)


PROBE_PREFIX = ".cosmos-probe"
"""Key prefix of the small file `probe` writes and deletes again."""


def probe(store: BlobStore) -> str | None:
    """None when the store keeps and returns a file and its staging folder takes one, else what went wrong
    (no stored content in it)."""
    key = f"{PROBE_PREFIX}-{secrets.token_hex(8)}"
    data = secrets.token_bytes(64)
    try:
        with tempfile.NamedTemporaryFile(dir=store.staging_dir(), prefix=".probe-") as fh:
            fh.write(data)
        store.put_bytes(key, data)
        if store.get_bytes(key) != data:
            return "the file read back differs from the one written"
        store.delete(key)
        if store.exists(key):
            return "the file could not be deleted"
    except Exception as exc:  # noqa: BLE001 - any backend error (OSError, botocore) is the answer
        return f"{exc.__class__.__name__}: {exc}"[:500]
    return None


def make_blob_store(settings: Settings) -> BlobStore:
    if settings.storage == "s3":
        if not settings.s3_bucket:
            raise ValueError("COSMOS_S3_BUCKET is required when COSMOS_STORAGE=s3")
        return S3BlobStore(
            settings.s3_bucket,
            prefix=settings.s3_prefix,
            endpoint_url=settings.s3_endpoint,
            staging=settings.blob_dir / ".staging",
        )
    return DiskBlobStore(settings.blob_dir)
