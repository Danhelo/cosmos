"""Runs browser: PRs, commits, runs, run detail, pins, soft delete and stored files."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session, joinedload
from sqlalchemy.sql.elements import ColumnElement

from cosmos.api.deps import AdminUser, BlobStoreDep, CurrentUser, DbSession, SettingsDep, require_role
from cosmos.api.shapes import (
    MAX_LIMIT,
    branch_counts,
    get_run,
    intervention_counts,
    run_summary,
    sample_summary,
)
from cosmos.api.uploads import stalled_uploads
from cosmos.auth import has_role, utcnow
from cosmos.config import Settings
from cosmos.models import Blob, Commit, Run, RunFile, Sample, User
from cosmos.scan import scan_file

router = APIRouter(tags=["runs"])

Limit = Annotated[int, Query(ge=1, le=MAX_LIMIT)]
Offset = Annotated[int, Query(ge=0)]
RunStatus = Literal["uploading", "queued", "parsing", "ready", "failed"]
UploaderUser = Annotated[User, Depends(require_role("uploader"))]

# Stored reports (experiments.report) draw their findings and charts with inline scripts. They run in a
# sandbox without allow-same-origin, i.e. in an opaque origin with no access to cosmos' cookies or API,
# and may not load or send anything (default-src 'none', no forms, popups or top navigation).
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
)
MEDIA_TYPES = {
    "report": "text/html; charset=utf-8",
    "eval": "application/zip",
    "results": "application/json",
    "findings": "application/json",
    "manifest": "application/json",
}


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _contains(value: str) -> str:
    return f"%{_escape_like(value)}%"


def _has_sample(condition: ColumnElement[bool]) -> ColumnElement[bool]:
    """Runs with at least one sample matching ``condition``."""
    return exists(select(Sample.id).where(Sample.run_id == Run.id, condition))


def _summaries(db: Session, runs: Sequence[Run], settings: Settings) -> list[dict]:
    """RunSummary of each run, with `stalled`: an upload that has received nothing for an hour."""
    stalled = stalled_uploads(db, runs)
    return [{**run_summary(run, settings), "stalled": run.id in stalled} for run in runs]


# --- PRs and commits ------------------------------------------------------------------------


@router.get("/api/prs")
def list_prs(_: CurrentUser, db: DbSession) -> dict:
    ranked = (
        select(
            Commit.pr,
            Commit.id.label("commit_id"),
            Commit.sha,
            Run.created_at,
            func.row_number().over(partition_by=Commit.pr, order_by=Run.created_at.desc()).label("rank"),
        )
        .join(Run, Run.commit_id == Commit.id)
        .where(Commit.pr.is_not(None), Run.deleted_at.is_(None))
        .subquery()
    )
    latest = select(ranked.c.pr, ranked.c.sha).where(ranked.c.rank == 1).subquery()
    rows = db.execute(
        select(
            ranked.c.pr,
            func.count(func.distinct(ranked.c.commit_id)),
            func.max(ranked.c.created_at),
            latest.c.sha,
        )
        .join(latest, latest.c.pr == ranked.c.pr)
        .group_by(ranked.c.pr, latest.c.sha)
        .order_by(func.max(ranked.c.created_at).desc())
    )
    return {
        "items": [
            {"pr": pr, "commits": commits, "last_run_at": last, "latest_sha": sha}
            for pr, commits, last, sha in rows
        ]
    }


@router.get("/api/commits")
def list_commits(
    _: CurrentUser,
    db: DbSession,
    pr: int | None = None,
    branch: str | None = None,
    q: str | None = None,
    limit: Limit = 50,
    offset: Offset = 0,
) -> dict:
    query = (
        select(Commit, func.count(Run.id).label("runs"), func.max(Run.created_at).label("last_run_at"))
        .join(Run, Run.commit_id == Commit.id)
        .where(Run.deleted_at.is_(None))
        .group_by(Commit.id)
    )
    if pr is not None:
        query = query.where(Commit.pr == pr)
    if branch:
        query = query.where(Commit.branch == branch)
    if q and q.strip():
        needle = q.strip()
        query = query.where(
            or_(
                Commit.sha.startswith(needle.lower()),
                Commit.message.ilike(_contains(needle), escape="\\"),
                Commit.branch.ilike(_contains(needle), escape="\\"),
            )
        )
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(
        query.order_by(func.max(Run.created_at).desc(), Commit.id.desc()).limit(limit).offset(offset)
    )
    return {
        "items": [
            {
                "sha": commit.sha,
                "short_sha": commit.short_sha,
                "branch": commit.branch,
                "pr": commit.pr,
                "message": commit.message,
                "runs": runs,
                "last_run_at": last_run_at,
            }
            for commit, runs, last_run_at in rows
        ],
        "total": total,
    }


# --- runs -----------------------------------------------------------------------------------


@router.get("/api/runs")
def list_runs(
    user: CurrentUser,
    db: DbSession,
    settings: SettingsDep,
    pr: int | None = None,
    sha: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    status: RunStatus | None = None,
    has_rejected: bool | None = None,
    pinned: bool | None = None,
    q: str | None = None,
    adapter: str | None = None,
    task: str | None = None,
    model: str | None = None,
    deleted: Annotated[bool, Query(description="Admins only: list soft-deleted runs instead.")] = False,
    limit: Limit = 50,
    offset: Offset = 0,
) -> dict:
    if deleted and not has_role(user, "admin"):
        raise HTTPException(403, "requires admin role")
    query = select(Run).outerjoin(Commit, Commit.id == Run.commit_id)
    query = query.where(Run.deleted_at.is_not(None) if deleted else Run.deleted_at.is_(None))
    if pr is not None:
        query = query.where(or_(Commit.pr == pr, Run.manifest["pr"].astext == str(pr)))
    if sha and sha.strip():
        query = query.where(Commit.sha.startswith(sha.strip().lower()))
    if scenario:
        query = query.where(Run.summary.contains({"scenarios": [scenario]}))
    if condition:
        query = query.where(Run.summary.contains({"conditions": [condition]}))
    if status:
        query = query.where(Run.status == status)
    if has_rejected is not None:
        rejected = func.coalesce(Run.summary[("interventions", "rejected")].as_integer(), 0)
        query = query.where(rejected > 0 if has_rejected else rejected == 0)
    if pinned is not None:
        query = query.where(Run.pinned.is_(pinned))
    if adapter:
        query = query.where(Run.summary["adapters"].has_key(adapter))
    if task:
        query = query.where(_has_sample(Sample.facets["task"].astext == task))
    if model:
        name = Sample.facets["model"].astext
        query = query.where(
            _has_sample(or_(name == model, name.like(f"%/{_escape_like(model)}", escape="\\")))
        )
    if q and q.strip():
        needle = _contains(q.strip())
        query = query.where(
            or_(
                Run.name.ilike(needle, escape="\\"),
                Run.slug.ilike(needle, escape="\\"),
                Commit.branch.ilike(needle, escape="\\"),
                Commit.sha.ilike(needle, escape="\\"),
                Commit.message.ilike(needle, escape="\\"),
            )
        )
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    runs = db.scalars(
        query.options(joinedload(Run.commit), joinedload(Run.uploader))
        .order_by(Run.created_at.desc(), Run.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return {"items": _summaries(db, runs, settings), "total": total}


@router.get("/api/runs/{slug}")
def run_detail(slug: str, user: CurrentUser, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug, user)
    files = db.execute(
        select(RunFile.path, RunFile.kind, Blob.size)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id)
        .order_by(RunFile.path)
    )
    samples = db.scalars(
        select(Sample)
        .where(Sample.run_id == run.id)
        .order_by(Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id)
    ).all()
    ids = [s.id for s in samples]
    branches, interventions = branch_counts(db, ids), intervention_counts(db, ids)
    summary = run.summary or {}
    return {
        **_summaries(db, [run], settings)[0],
        "manifest": run.manifest,
        "files": [{"path": path, "kind": kind, "size": size} for path, kind, size in files],
        "samples": [
            sample_summary(s, run.slug, branches.get(s.id, 0), interventions.get(s.id)) for s in samples
        ],
        "error": run.error,
        "warnings": summary.get("warnings", []),
        "reindex_error": summary.get("reindex_error"),
        "findings": summary.get("findings", []),
        "deleted_at": run.deleted_at,
    }


def _set_pinned(slug: str, pinned: bool, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug)
    run.pinned = pinned
    db.commit()
    return _summaries(db, [run], settings)[0]


@router.post("/api/runs/{slug}/pin")
def pin_run(slug: str, _: UploaderUser, db: DbSession, settings: SettingsDep) -> dict:
    return _set_pinned(slug, True, db, settings)


@router.delete("/api/runs/{slug}/pin")
def unpin_run(slug: str, _: UploaderUser, db: DbSession, settings: SettingsDep) -> dict:
    return _set_pinned(slug, False, db, settings)


@router.delete("/api/runs/{slug}", status_code=204)
def delete_run(slug: str, _: AdminUser, db: DbSession) -> Response:
    """Soft delete: hidden at once, purged by `cosmos compact` after 30 days."""
    run = get_run(db, slug)
    run.deleted_at = utcnow()
    db.commit()
    return Response(status_code=204)


@router.post("/api/runs/{slug}/restore")
def restore_run(slug: str, admin: AdminUser, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug, admin)
    run.deleted_at = None
    if run.status == "uploading":
        # Restoring an abandoned upload counts as activity: its uploader gets a full STALE_UPLOAD_HOURS
        # to resume it before the sweep removes it again.
        run.created_at = utcnow()
    db.commit()
    return _summaries(db, [run], settings)[0]


@router.get("/api/runs/{slug}/files/{path:path}")
def run_file(slug: str, path: str, user: CurrentUser, db: DbSession, store: BlobStoreDep) -> Response:
    run = get_run(db, slug, user)
    row = db.execute(
        select(RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == path)
    ).first()
    if row is None:
        raise HTTPException(404, "file not found")
    kind, blob = row
    storage_key, size = blob.storage_key, blob.size
    if storage_key is None:
        raise HTTPException(404, "file was never uploaded")
    if blob.scanned_at is None:
        # Stored before every file was scanned: scan once now, and never hand out a file with a secret.
        with store.local_file(storage_key) as local:
            hit = scan_file(local)
        if hit is not None:
            raise HTTPException(403, f"{path}: contains a secret matching {hit.describe()}; not served")
        blob.scanned_at = utcnow()
        db.commit()
    name = path.rsplit("/", 1)[-1].replace('"', "")
    headers = {"Content-Length": str(size)}
    if kind == "report":
        headers["Content-Security-Policy"] = REPORT_CSP
    elif kind in ("eval", "other"):
        headers["Content-Disposition"] = f'attachment; filename="{name}"'
    return StreamingResponse(
        store.iter_chunks(storage_key),
        media_type=MEDIA_TYPES.get(kind, "application/octet-stream"),
        headers=headers,
    )
