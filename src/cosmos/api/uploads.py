"""Upload protocol: announce a run (manifest + file hashes), PUT missing blobs, finish to queue parsing.

A run goes to the project the token is bound to, else the one `manifest.project` names, else the only
project the caller can upload to. The caller needs the uploader role there, and the project's storage
quota must hold the new blobs.

GitHub Actions upload with an OIDC token instead (`cosmos.github_app.oidc`): the run goes to the project
that links the workflow's repository, its commit is checked against the workflow run, and `runs.source`
records that run. Other uploads have `source = {"via": "cli"}`.

An upload whose `manifest.live_run` names a live run continues that run instead of making a new one: a
`running` run of the same project that the same caller opened (`cosmos.live_runs.adopt`; anything else is
refused). It moves on to `uploading`, and from there as any upload.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import tempfile
from base64 import b32encode
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import ColumnElement, and_, func, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from cosmos import filetypes, jobs
from cosmos.api.deps import BlobStoreDep
from cosmos.auth import SettingsDep, utcnow
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github_app.checks import queue_check
from cosmos.github_app.oidc import CiCaller, UploadCaller, check_ci_run, ci_upload, issue_upload_token
from cosmos.images import LABELS, ImageError, validate
from cosmos.live_runs import adopt, mark_adopted
from cosmos.logfiles import read_whole
from cosmos.models import Blob, Commit, Project, Run, RunFile
from cosmos.projects import Caller, effective_quota, has_role, usage_bytes
from cosmos.scan import Hit, MetadataTooLarge, TooLarge, scan_file, scan_text, secret_like_name
from cosmos.storage import BlobStore, blob_key

router = APIRouter(prefix="/api/uploads", tags=["uploads"])

ALLOWED_SUFFIXES = filetypes.UPLOAD_SUFFIXES
STALLED_AFTER = timedelta(hours=1)
"""An `uploading` run that has received nothing for this long is shown as stalled."""


class FileEntry(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    size: int = Field(ge=0)


MAX_MANIFEST_BYTES = 1024 * 1024
"""Largest manifest an upload may announce, as JSON (a manifest is a few KB; it is stored with the run)."""


class UploadCreate(BaseModel):
    manifest: dict[str, Any] = Field(default_factory=dict)
    files: list[FileEntry] = Field(min_length=1, max_length=50_000)


# --- helpers --------------------------------------------------------------------------------


def check_path(path: str) -> str:
    """Validate an uploaded relative path; returns the normalised POSIX path or raises 400. A path that holds
    a secret is 422 naming the pattern, never the path."""
    if label := scan_text(path):
        raise HTTPException(422, f"a file's path contains a secret matching pattern {label}; refusing upload")
    pure = PurePosixPath(path)
    if (
        "\\" in path
        or "\x00" in path
        or pure.is_absolute()
        or any(part in ("", ".", "..") for part in path.split("/"))
    ):
        raise HTTPException(400, f"invalid path {path!r}")
    name = pure.name.lower()
    if pure.suffix.lower() not in ALLOWED_SUFFIXES:
        raise HTTPException(400, f"{path}: only {', '.join(ALLOWED_SUFFIXES)} files may be uploaded")
    if secret_like_name(name):
        raise HTTPException(400, f"{path}: refusing a file that looks like a secret")
    return str(pure)


def file_kind(path: str) -> str:
    name = PurePosixPath(path).name.lower()
    if name == "manifest.json":
        return "manifest"
    if name.endswith(".eval"):
        return "eval"
    if name.endswith(".html"):
        return "report"
    if filetypes.is_image(name):
        return "image"
    if filetypes.is_markdown(name):
        return "markdown"
    if name.startswith("results"):
        return "results"
    if "findings" in name:
        return "findings"
    return "other"


def new_slug() -> str:
    return b32encode(secrets.token_bytes(5)).decode().lower()


@dataclass
class DiskUsage:
    total: int
    used: int
    free: int

    @property
    def pct(self) -> float:
        return round(self.used / self.total * 100, 2) if self.total else 0.0

    def as_dict(self) -> dict[str, float | int]:
        return {"total": self.total, "used": self.used, "free": self.free, "pct": self.pct}


def disk_usage(path: Path) -> DiskUsage:
    """Usage of the filesystem holding `path` (or its nearest existing ancestor)."""
    path = Path(path).absolute()
    while not path.exists() and path != path.parent:
        path = path.parent
    usage = shutil.disk_usage(path)
    return DiskUsage(total=usage.total, used=usage.used, free=usage.free)


def check_disk(settings: Settings) -> None:
    usage = disk_usage(settings.blob_dir)
    if usage.pct >= settings.disk_refuse_pct:
        raise HTTPException(507, f"server disk is {usage.pct:.0f}% full; uploads are paused")


def check_quota(
    db: Session,
    settings: Settings,
    project: Project,
    sizes: dict[str, int],
    adopting: ColumnElement[bool] | None = None,
) -> None:
    """507 when the project's stored bytes plus the blobs in `sizes` it does not hold yet pass its quota.
    `adopting` (a condition on `Run`) picks the live run the upload continues: its stored events are left out,
    as the upload's files replace them and its final parse deletes them (spec 21 §6)."""
    limit = effective_quota(settings, project)
    if limit is None:
        return
    held = set(
        db.scalars(
            select(RunFile.sha256)
            .join(Run, Run.id == RunFile.run_id)
            .where(Run.project_id == project.id, Run.deleted_at.is_(None), RunFile.sha256.in_(sizes))
        )
    )
    total = usage_bytes(db, [project.id], without_events_of=adopting).get(project.id, 0)
    total += sum(size for sha, size in sizes.items() if sha not in held)
    if total > limit:
        raise HTTPException(507, f"project {project.slug} is over its storage quota")


def upload_project(caller: Caller, manifest: dict[str, Any]) -> Project:
    """The project an upload goes to: the token's binding, else `manifest.project`, else the only project
    the caller can upload to (422 when that is ambiguous). The caller must be an uploader there."""
    named = _str_or_none(manifest.get("project"))
    if caller.token_project_id is not None:
        opened = caller.opened.get(caller.token_project_id)
        if opened is None:
            raise HTTPException(404, "project not found")
        if named is not None and named != opened.project.slug:
            raise HTTPException(
                422, f"this token is bound to project {opened.project.slug}; it cannot upload to {named}"
            )
        project = opened.project
    elif named is not None:
        project = caller.project(named, "uploader")
    else:
        uploadable = [o.project for o in caller.opened.values() if has_role(o.role, "uploader")]
        if not uploadable:
            raise HTTPException(403, "you cannot upload to any project (requires the uploader role)")
        if len(uploadable) > 1:
            slugs = ", ".join(p.slug for p in uploadable)
            raise HTTPException(422, f"say which project: --project (you can upload to {slugs})")
        project = uploadable[0]
    caller.require(project.id, "uploader")
    return project


def scan_for_secrets(path: Path, settings: Settings) -> Hit | None:
    """The first secret in the file (zip members decompressed, an image's metadata text too), or None; 413 for
    an oversized log or an image whose metadata text expands too far."""
    try:
        return scan_file(path, max_unzipped=settings.max_log_bytes)
    except MetadataTooLarge as exc:
        raise HTTPException(413, f"an image's {exc}; refusing upload") from None
    except TooLarge as exc:
        raise HTTPException(
            413, f"the log {exc}; this server parses logs up to {settings.max_log_mb} MB uncompressed"
        ) from None


def _refuse_secret(path: str, hit: Hit) -> HTTPException:
    return HTTPException(422, f"{path}: contains a secret matching {hit.describe()}; refusing upload")


def scan_stored_blobs(db: Session, store: BlobStore, settings: Settings, run: Run) -> None:
    """Scan the run's stored blobs that were received before every file was scanned (dedup reuse)."""
    rows = db.execute(
        select(RunFile.path, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, Blob.storage_key.is_not(None), Blob.scanned_at.is_(None))
        .order_by(RunFile.path)
    ).all()
    done: set[str] = set()
    for path, blob in rows:
        if blob.sha256 in done:
            continue
        with store.local_file(blob.storage_key) as local:
            hit = scan_for_secrets(local, settings)
        if hit is not None:
            raise _refuse_secret(path, hit)
        blob.scanned_at = utcnow()
        done.add(blob.sha256)


def check_limits(files: dict[str, FileEntry]) -> None:
    """413 for an image over 10 MB or a Markdown file over 1 MB; 422 for more than 400 images or 50 Markdown
    files in one run (`cosmos.filetypes`). The CLI leaves these out before it announces, so it never meets them."""
    images = markdown = 0
    for path, entry in files.items():
        if filetypes.is_image(path):
            images += 1
            if entry.size > filetypes.MAX_IMAGE_BYTES:
                raise HTTPException(
                    413, f"{path}: an image over {filetypes.MAX_IMAGE_BYTES // filetypes.MB} MB"
                )
        elif filetypes.is_markdown(path):
            markdown += 1
            if entry.size > filetypes.MAX_MARKDOWN_BYTES:
                raise HTTPException(
                    413, f"{path}: a Markdown file over {filetypes.MAX_MARKDOWN_BYTES // filetypes.MB} MB"
                )
    if images > filetypes.MAX_IMAGES:
        raise HTTPException(422, f"{images} images; a run takes at most {filetypes.MAX_IMAGES}")
    if markdown > filetypes.MAX_MARKDOWN:
        raise HTTPException(422, f"{markdown} Markdown files; a run takes at most {filetypes.MAX_MARKDOWN}")


def validate_images(db: Session, store: BlobStore, run: Run) -> None:
    """Validate the run's image files whose blob is not validated yet (`cosmos.images`), reading each from the
    store, and record its type, width and height, and the sniffed media type, on the blob; 422 naming the path
    for one that fails. A blob is deduplicated by sha256, so it may first have arrived under another name (an
    `.html`), and a blob validated as one image type is refused under another type's suffix."""
    rows = db.execute(
        select(RunFile.path, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.kind == "image")
        .order_by(RunFile.path)
    ).all()
    for path, blob in rows:
        suffix = filetypes.suffix(path)
        try:
            if blob.image_type is None:
                info = validate(store.get_bytes(blob.storage_key), suffix)
                blob.image_type, blob.image_width, blob.image_height = info.type, info.width, info.height
                blob.content_type = filetypes.IMAGE_TYPES[info.type]
            elif filetypes.IMAGE_SUFFIXES[suffix] != blob.image_type:
                raise ImageError(LABELS[blob.image_type], f"suffix says {suffix}")
        except ImageError as exc:
            raise HTTPException(422, f"{path}: {exc}") from None


def _int_or_none(value: Any, field: str) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise HTTPException(400, f"manifest.{field} must be an integer") from None


def _holds_nul(manifest: dict[str, Any]) -> bool:
    """Whether a NUL is in any key or string of the manifest (a Postgres text or jsonb value cannot hold one)."""
    stack: list[Any] = [manifest]
    while stack:
        value = stack.pop()
        if isinstance(value, str):
            if "\x00" in value:
                return True
        elif isinstance(value, dict):
            stack.extend(value.keys())
            stack.extend(value.values())
        elif isinstance(value, list):
            stack.extend(value)
    return False


def _str_or_none(value: Any) -> str | None:
    if value is None:
        return None
    return str(value).strip() or None


def run_name(manifest: dict[str, Any], commit: Commit | None, slug: str) -> str:
    """A new run's name: the manifest's, else `<branch> @ <short sha>`, else `run <slug>`."""
    return _str_or_none(manifest.get("name")) or (
        f"{commit.branch or 'detached'} @ {commit.short_sha}" if commit else f"run {slug}"
    )


def upsert_commit(
    db: Session, manifest: dict[str, Any], project_id: int, *, verified: bool = False
) -> Commit | None:
    """The project's row for the manifest's commit. An upload fills in what the row lacks, so the first
    upload's branch and PR stand; a CI upload's come from GitHub (`verified`) and replace them."""
    pr = _int_or_none(manifest.get("pr"), "pr")
    sha = _str_or_none(manifest.get("sha"))
    if sha is None:
        return None
    if not re.fullmatch(r"[0-9a-fA-F]{4,64}", sha):
        raise HTTPException(400, "manifest.sha must be a hex git sha")
    sha = sha.lower()
    branch = _str_or_none(manifest.get("branch"))
    message = _str_or_none(manifest.get("message") or manifest.get("commit_message"))
    db.execute(
        insert(Commit)
        .values(project_id=project_id, sha=sha, short_sha=sha[:7])
        .on_conflict_do_nothing(index_elements=["project_id", "sha"])
    )
    commit = db.scalars(select(Commit).where(Commit.project_id == project_id, Commit.sha == sha)).one()
    if verified:
        commit.branch = branch or commit.branch
        commit.pr = pr if pr is not None else commit.pr  # a push says nothing about the commit's PR
    else:
        commit.branch = commit.branch or branch
        commit.pr = commit.pr if commit.pr is not None else pr
    commit.message = commit.message or message
    return commit


def _run_for_upload(
    db: Session, slug: str, caller: Caller, *, lock: Literal["key share", "no key update"] | None = None
) -> Run:
    query = select(Run).where(Run.slug == slug, Run.deleted_at.is_(None))
    if lock is not None:
        # Held until the request commits (for a PUT, until the blob has streamed in): the stale-upload
        # sweep skips runs it cannot lock, so an upload that is receiving a blob is never abandoned.
        # Blob PUTs share theirs; `finish` takes NO KEY UPDATE, so two finishes of one run take turns.
        query = query.with_for_update(read=lock == "key share", key_share=True)
    run = db.scalar(query)
    if run is None or not caller.can(run.project_id, "uploader"):
        raise HTTPException(404, "upload not found")
    if run.uploader_id != caller.user.id and not caller.can(run.project_id, "admin"):
        raise HTTPException(404, "upload not found")
    check_ci_run(caller, run)
    return run


def _unfinished_upload(
    db: Session,
    caller: Caller,
    project: Project,
    manifest: dict[str, Any],
    files: dict[str, str],
    source: dict[str, Any],
) -> Run | None:
    """The caller's still `uploading` run in `project` with exactly this manifest, source (a CI upload: the
    same workflow run) and these `{path: sha256}` files.

    Re-running an interrupted `cosmos upload` resumes that run instead of leaving it behind. The resume
    is upload activity: it moves `created_at` to now, so the run is neither stalled nor swept meanwhile.
    """
    candidates = db.scalars(
        select(Run)
        .where(
            Run.uploader_id == caller.user.id,
            Run.project_id == project.id,
            Run.status == "uploading",
            Run.deleted_at.is_(None),
            Run.manifest == manifest,
            Run.source == source,
        )
        .order_by(Run.id.desc())
        # Waits for a `finish` or stale-upload sweep of these runs to commit; the runs they finished or
        # deleted then no longer match.
        .with_for_update(key_share=True)
    ).all()
    for run in candidates:
        announced = db.execute(select(RunFile.path, RunFile.sha256).where(RunFile.run_id == run.id))
        if dict(announced.all()) == files:
            run.created_at = utcnow()
            return run
    return None


def idle_since(cutoff: datetime) -> ColumnElement[bool]:
    """Runs still `uploading` that have seen no upload activity since `cutoff`.

    A run has no updated_at; its activity is the announce or latest resume (`created_at`) and each blob
    it receives (`blobs.scanned_at`, set when a PUT stores the blob). A blob shared with another run
    counts for both, which can only make a run look more recent.
    """
    received = (
        select(RunFile.run_id)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == Run.id, Blob.scanned_at >= cutoff)
    )
    return and_(Run.status == "uploading", Run.created_at < cutoff, ~received.exists())


def stalled_uploads(db: Session, runs: Iterable[Run], now: datetime | None = None) -> set[int]:
    """Ids of the `uploading` runs among `runs` that have received nothing for STALLED_AFTER."""
    ids = [run.id for run in runs if run.status == "uploading"]
    if not ids:
        return set()
    cutoff = (now or utcnow()) - STALLED_AFTER
    return set(db.scalars(select(Run.id).where(Run.id.in_(ids), idle_since(cutoff))))


def _missing(db: Session, run: Run) -> list[str]:
    rows = db.scalars(
        select(Blob.sha256)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run.id, Blob.storage_key.is_(None))
        .distinct()
        .order_by(Blob.sha256)
    )
    return list(rows)


# --- endpoints ------------------------------------------------------------------------------


@router.post("", status_code=201)
def create_upload(
    body: UploadCreate,
    response: Response,
    caller: UploadCaller,
    db: DbSession,
    settings: SettingsDep,
) -> dict:
    if len(json.dumps(body.manifest, default=str)) > MAX_MANIFEST_BYTES:
        raise HTTPException(413, f"manifest: larger than {MAX_MANIFEST_BYTES // 1024 // 1024} MB")
    if _holds_nul(body.manifest):
        raise HTTPException(400, "manifest: holds a NUL character")
    project = upload_project(caller, body.manifest)
    manifest, source = body.manifest, {"via": "cli"}
    if isinstance(caller, CiCaller):
        manifest, source = ci_upload(db, settings, caller, manifest)
    live_slug = _str_or_none(manifest.get("live_run"))
    check_disk(settings)
    if label := scan_text(json.dumps(manifest, default=str)):
        raise HTTPException(422, f"manifest: contains a secret matching pattern {label}; refusing upload")
    files: dict[str, FileEntry] = {}
    for entry in body.files:
        path = check_path(entry.path)
        if path in files:
            raise HTTPException(400, f"duplicate path {path}")
        if read_whole(path) and entry.size > settings.max_log_bytes:
            raise HTTPException(
                413,
                f"{path}: {entry.size} bytes; this server parses logs up to {settings.max_log_mb} MB "
                "uncompressed, and a .json file is read whole",
            )
        files[path] = entry
    check_limits(files)

    sizes: dict[str, int] = {}
    content_types: dict[str, str | None] = {}
    for path, entry in files.items():
        if sizes.setdefault(entry.sha256, entry.size) != entry.size:
            raise HTTPException(400, f"{path}: same sha256 announced with different sizes")
        content_types.setdefault(entry.sha256, filetypes.CONTENT_TYPES.get(filetypes.suffix(path)))

    check_quota(db, settings, project, sizes, adopting=Run.slug == live_slug if live_slug else None)
    commit = upsert_commit(db, manifest, project.id, verified=isinstance(caller, CiCaller))
    for sha, size in sizes.items():
        db.execute(
            insert(Blob)
            .values(sha256=sha, size=size, content_type=content_types[sha])
            .on_conflict_do_nothing(index_elements=["sha256"])
        )
    known = {b.sha256: b for b in db.scalars(select(Blob).where(Blob.sha256.in_(sizes)))}
    for sha, size in sizes.items():
        if known[sha].size == size:
            continue
        if known[sha].storage_key is None:
            # Nobody has sent these bytes yet, so no announced size proves anything: an upload that announced
            # a wrong size (before or after this one) must not block anyone else's upload of the file. The
            # largest size announced is kept, as the most the PUT reads; the PUT stores bytes whose hash
            # matches, with their own size.
            known[sha].size = max(known[sha].size, size)
            continue
        raise HTTPException(400, f"blob {sha[:12]}… already exists with a different size")

    announced = {path: entry.sha256 for path, entry in files.items()}
    if (run := _unfinished_upload(db, caller, project, manifest, announced, source)) is not None:
        missing = _missing(db, run)
        db.commit()
        response.status_code = 200
        return _created(settings, caller, run, missing, resumed=True)

    if live_slug is not None:
        # the upload continues the live run the manifest names (docs/specs/21-live-runs.md §5.2)
        run = adopt(db, caller, project, live_slug)
        run.commit_id = commit.id if commit else run.commit_id
        run.name = _str_or_none(manifest.get("name")) or run.name
        run.manifest = manifest
        run.source = source
        run.bytes = sum(sizes.values())
        run.created_at = utcnow()  # upload activity, as a resume is; `live.opened_at` keeps the opening
        mark_adopted(db, run)
    else:
        slug = new_slug()
        while db.scalar(select(Run.id).where(Run.slug == slug)) is not None:
            slug = new_slug()
        run = Run(
            slug=slug,
            project_id=project.id,
            commit_id=commit.id if commit else None,
            uploader_id=caller.user.id,
            name=run_name(manifest, commit, slug),
            status="uploading",
            manifest=manifest,
            source=source,
            bytes=sum(sizes.values()),
        )
        db.add(run)
    db.flush()
    for path, entry in files.items():
        db.add(RunFile(run_id=run.id, path=path, sha256=entry.sha256, kind=file_kind(path)))
    db.flush()
    missing = _missing(db, run)
    queue_check(db, run)
    same = _same_files(db, run, announced)
    db.commit()
    return _created(settings, caller, run, missing, resumed=False, same=same)


def _same_files(db: Session, run: Run, announced: dict[str, str]) -> Run | None:
    """The latest other live run of the project with exactly these files (paths and contents), if any."""
    if not announced:
        return None
    pairs = tuple_(RunFile.path, RunFile.sha256).in_(list(announced.items()))
    holding = (
        select(RunFile.run_id).where(pairs).group_by(RunFile.run_id).having(func.count() == len(announced))
    )
    total = select(func.count()).select_from(RunFile).where(RunFile.run_id == Run.id).scalar_subquery()
    return db.scalar(
        select(Run)
        .where(
            Run.id.in_(holding),
            Run.id != run.id,
            Run.project_id == run.project_id,
            Run.deleted_at.is_(None),
            Run.status != "uploading",
            total == len(announced),
        )
        .order_by(Run.id.desc())
        .limit(1)
    )


def _created(
    settings: Settings,
    caller: Caller,
    run: Run,
    missing: list[str],
    *,
    resumed: bool,
    same: Run | None = None,
) -> dict:
    """The answer of `POST /api/uploads`; a CI upload also gets the token that continues it."""
    created: dict[str, Any] = {
        "run_slug": run.slug,
        "missing": missing,
        "url": settings.run_url(run.slug),
        "resumed": resumed,
        "same_as": {"slug": same.slug, "url": settings.run_url(same.slug)} if same is not None else None,
    }
    if isinstance(caller, CiCaller):
        created["upload_token"] = issue_upload_token(settings, run.slug, caller.ci)
    return created


@router.put("/{slug}/blobs/{sha256}", status_code=204)
async def put_blob(
    slug: str,
    sha256: str,
    request: Request,
    caller: UploadCaller,
    db: DbSession,
    settings: SettingsDep,
    store: BlobStoreDep,
) -> Response:
    if not re.fullmatch(r"[0-9a-f]{64}", sha256):
        raise HTTPException(400, "invalid sha256")

    def load() -> tuple[Blob, list[str], Run]:
        run = _run_for_upload(db, slug, caller, lock="key share")
        paths = list(
            db.scalars(select(RunFile.path).where(RunFile.run_id == run.id, RunFile.sha256 == sha256))
        )
        if not paths:
            raise HTTPException(404, "this blob is not part of the upload")
        blob = db.get(Blob, sha256)
        assert blob is not None
        # A stored blob is a no-op even once the run is finished: two identical uploads share one run
        # (the second resumes it), and the slower one must not fail because the faster one finished.
        if run.status != "uploading" and blob.storage_key is None:
            raise HTTPException(409, f"run is {run.status}, not uploading")
        return blob, paths, run

    blob, paths, run = await run_in_threadpool(load)
    if blob.storage_key is not None:
        return Response(status_code=204)  # stored already; `finish` scans it if it never was
    await run_in_threadpool(check_disk, settings)
    # an adopted live run's events are left out: these files replace them (a run that never streamed has none)
    await run_in_threadpool(check_quota, db, settings, run.project, {}, Run.id == run.id)

    fd, tmp_name = tempfile.mkstemp(dir=store.staging_dir(), prefix="upload-")
    tmp = Path(tmp_name)
    try:
        digest = hashlib.sha256()
        received = 0
        with os.fdopen(fd, "wb") as fh:
            async for chunk in request.stream():
                received += len(chunk)
                if received > blob.size:
                    raise HTTPException(413, "body larger than the announced size")
                digest.update(chunk)
                fh.write(chunk)
        if digest.hexdigest() != sha256:
            if received != blob.size:
                raise HTTPException(400, f"size mismatch: announced {blob.size}, received {received}")
            raise HTTPException(400, "sha256 mismatch")
        hit = await run_in_threadpool(scan_for_secrets, tmp, settings)
        if hit is not None:
            raise _refuse_secret(paths[0], hit)

        def store_blob() -> None:
            key = blob_key(sha256)
            store.put_file(key, tmp)
            blob.size = received  # the bytes' own size, whatever another upload announced
            blob.storage_key = key
            blob.scanned_at = utcnow()
            db.commit()

        await run_in_threadpool(store_blob)
    finally:
        tmp.unlink(missing_ok=True)
    return Response(status_code=204)


@router.post("/{slug}/finish")
def finish_upload(
    slug: str,
    caller: UploadCaller,
    db: DbSession,
    settings: SettingsDep,
    store: BlobStoreDep,
) -> dict:
    run = _run_for_upload(db, slug, caller, lock="no key update")
    if run.status == "uploading":
        missing = _missing(db, run)
        if missing:
            raise HTTPException(409, f"{len(missing)} blob(s) still missing")
        scan_stored_blobs(db, store, settings, run)
        validate_images(db, store, run)
        run.status = "queued"
        jobs.enqueue(db, jobs.PARSE, run.id)
        db.commit()
    return {"run_slug": run.slug, "status": run.status, "url": settings.run_url(run.slug)}
