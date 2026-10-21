"""Blob storage: content-addressed files on local disk or in an S3-compatible bucket."""

from __future__ import annotations

import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Protocol, runtime_checkable

if TYPE_CHECKING:
    from cosmos.config import Settings

CHUNK = 1024 * 1024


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

    def staging_dir(self) -> Path:
        path = self.root / ".staging"
        path.mkdir(parents=True, exist_ok=True)
        return path


class S3BlobStore:
    def __init__(
        self, bucket: str, prefix: str = "", endpoint_url: str | None = None, staging: Path | None = None
    ):
        import boto3  # optional dependency: `pip install cosmos-evals[s3]`

        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self.client = boto3.client("s3", endpoint_url=endpoint_url or None)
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

    def staging_dir(self) -> Path:
        path = self._staging or Path(tempfile.gettempdir()) / "cosmos-staging"
        path.mkdir(parents=True, exist_ok=True)
        return path


def fetch_blob(store: BlobStore, key: str, dest: Path) -> None:
    """Materialise a blob at `dest`: a hard link when the store is on the same filesystem, else a copy."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    with store.local_file(key) as src:
        try:
            os.link(src, dest)
        except OSError:
            shutil.copyfile(src, dest)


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
