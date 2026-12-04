"""Report reads: shelves, report views and write-ups (docs/specs/16-reports.md, 4.3).

Every read follows the reach rule (`reports.access`): a member reaches the reports of the projects they open; a
whole-run share link with `include_files` reaches its run's report files and, for a run of a study, the
study's write-up and the current audit run's report files. Anything the caller cannot open, and any path that is
not a `markdown`, `image` or `report` file of the run, is a 404. The veil is spec 17's: for a member who has not
seen the study a report view of its audit runs is `{kind, study, veiled: true}`, the write-up and a raw file
answer 409, and shelf items carry kind, title and author only (`reports.service`). A file that no longer passes
the secret scan is not read as a document: 403, as the files endpoint answers.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.runs import file_response, report_csp
from cosmos.api.shared import SharedLink
from cosmos.api.studies import get_study
from cosmos.config import Settings
from cosmos.models import Blob, Run, RunFile, Study
from cosmos.projects import Caller
from cosmos.reports import service
from cosmos.reports.access import VEILED, note_seen, reaches_report_file, veiled_run_file
from cosmos.storage import BlobStore
from cosmos.studies import current_audit

router = APIRouter(tags=["reports"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["reports"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""

Limit = Annotated[int, Query(ge=1, le=service.MAX_ITEMS)]
Raw = Annotated[bool, Query(description="The file itself, with the files endpoint's headers and veil.")]
NOT_FOUND = "report not found"


def _run(db: Session, caller: Caller, slug: str) -> Run:
    """A live run the caller opens. A share link opens its own run and, when it is a whole-run link to a run of
    a study, the study's current audit run; nothing else."""
    if "\x00" in slug:
        raise HTTPException(404, "run not found")
    run = db.scalar(select(Run).where(Run.slug == slug).options(joinedload(Run.project)))
    if run is None or run.deleted_at is not None or run.project.deleted_at is not None:
        raise HTTPException(404, "run not found")
    if not caller.can(run.project_id) or caller.hides(run):  # a live run an app does not see (R15)
        raise HTTPException(404, "run not found")
    share = caller.share
    if share is None or run.id == share.run_id and share.sample_id is None:
        return run
    shared = db.get(Run, share.run_id)
    if share.sample_id is not None or shared is None or shared.study_id is None:
        raise HTTPException(404, "run not found")
    current = current_audit(
        db.scalars(select(Run).where(Run.study_id == shared.study_id, Run.deleted_at.is_(None)))
    )
    if current is None or current.id != run.id:
        raise HTTPException(404, "run not found")
    return run


def _study(db: Session, caller: Caller, slug: str) -> Study:
    """A study the caller opens (`get_study`); a slug with a NUL names none, and no text value can hold it."""
    if "\x00" in slug:
        raise HTTPException(404, "study not found")
    return get_study(db, slug, caller)


def _reader(caller: Caller, token: str | None = None) -> service.Reader:
    return service.Reader(caller, f"/api/shared/{token}" if token is not None else "/api")


def _origin(settings: Settings) -> str:
    return settings.public_url


# --- shelves ----------------------------------------------------------------------------------


def run_reports(
    db: Session,
    store: BlobStore,
    settings: Settings,
    caller: Caller,
    slug: str,
    limit: int,
    token: str | None,
) -> dict:
    run = _run(db, caller, slug)
    return service.run_shelf(db, store, run, _reader(caller, token), _origin(settings), limit)


def study_reports(
    db: Session,
    store: BlobStore,
    settings: Settings,
    caller: Caller,
    slug: str,
    limit: int,
    token: str | None,
) -> dict:
    study = _study(db, caller, slug)
    return service.study_shelf(db, store, study, _reader(caller, token), _origin(settings), limit)


@router.get("/api/runs/{slug}/reports")
def get_run_reports(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    limit: Limit = 500,
) -> dict:
    """ "Made by this run": `{items: [ReportItem], total}`, ordered."""
    return run_reports(db, store, settings, caller, slug, limit, None)


@router.get("/api/studies/{slug}/reports")
def get_study_reports(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    limit: Limit = 500,
) -> dict:
    """ "Made by this audit": `{items: [ReportItem], total}`, ordered."""
    return study_reports(db, store, settings, caller, slug, limit, None)


@shared_router.get("/runs/{slug}/reports")
def shared_run_reports(
    token: str,
    slug: str,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    limit: Limit = 500,
) -> dict:
    return run_reports(db, store, settings, link.caller, slug, limit, token)


@shared_router.get("/studies/{slug}/reports")
def shared_study_reports(
    token: str,
    slug: str,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    limit: Limit = 500,
) -> dict:
    return study_reports(db, store, settings, link.caller, slug, limit, token)


# --- one report -------------------------------------------------------------------------------


def run_report(
    db: Session,
    store: BlobStore,
    settings: Settings,
    caller: Caller,
    slug: str,
    path: str,
    raw: bool,
    token: str | None,
) -> dict | Response:
    """`ReportView` of one report file, or with `raw` the file itself."""
    if "\x00" in path or len(path) > 1024:
        raise HTTPException(404, NOT_FOUND)
    run = _run(db, caller, slug)
    row = db.execute(
        select(RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == path)
    ).first()
    if row is None or not reaches_report_file(db, caller, run, row[0]):
        raise HTTPException(404, NOT_FOUND)
    kind, blob = row
    if raw:
        if veiled_run_file(db, caller, run, path):
            return JSONResponse(VEILED, status_code=409)
        if note_seen(db, caller, run, path):
            db.commit()
        return file_response(db, store, path, kind, blob, report_csp=report_csp(run.project))
    try:
        view = service.report_view(
            db, store, run, path, kind, blob, _reader(caller, token), _origin(settings)
        )
    except service.Refused as refused:
        raise HTTPException(403, str(refused)) from None
    if not view["veiled"] and note_seen(db, caller, run, path):
        db.commit()
    return view


@router.get("/api/runs/{slug}/reports/{path:path}", response_model=None)
def get_run_report(
    slug: str,
    path: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    raw: Raw = False,
) -> dict | Response:
    return run_report(db, store, settings, caller, slug, path, raw, None)


@shared_router.get("/runs/{slug}/reports/{path:path}", response_model=None)
def shared_run_report(
    token: str,
    slug: str,
    path: str,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    raw: Raw = False,
) -> dict | Response:
    return run_report(db, store, settings, link.caller, slug, path, raw, token)


# --- the write-up -----------------------------------------------------------------------------


def writeup(
    db: Session, store: BlobStore, settings: Settings, caller: Caller, slug: str, token: str | None
) -> dict | Response:
    """`ReportDoc` of the study's write-up; 404 without one; 409 for a member who has not seen the study."""
    study = _study(db, caller, slug)
    audit = service.audit_of(db, study)
    row = (
        db.execute(
            select(RunFile.kind, Blob)
            .join(Blob, Blob.sha256 == RunFile.sha256)
            .where(RunFile.run_id == audit.id, RunFile.path == service.WRITEUP)
        ).first()
        if audit is not None
        else None
    )
    if row is None or row[0] != "markdown" or not reaches_report_file(db, caller, audit, "markdown"):
        raise HTTPException(404, "this study has no write-up")
    if veiled_run_file(db, caller, audit, service.WRITEUP):
        return JSONResponse(VEILED, status_code=409)
    if note_seen(db, caller, audit, service.WRITEUP):
        db.commit()
    try:
        return service.writeup_doc(db, store, study, audit, row[1], _reader(caller, token), _origin(settings))
    except service.Refused as refused:
        raise HTTPException(403, str(refused)) from None


@router.get("/api/studies/{slug}/writeup", response_model=None)
def get_writeup(
    slug: str, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict | Response:
    return writeup(db, store, settings, caller, slug, None)


@shared_router.get("/studies/{slug}/writeup", response_model=None)
def shared_writeup(
    token: str, slug: str, link: SharedLink, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict | Response:
    return writeup(db, store, settings, link.caller, slug, token)
