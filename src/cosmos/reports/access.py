"""Who reaches a report (docs/specs/16-reports.md §7): the reach rule every report, frame and page route asks,
private and shared.

Project members reach every report of the projects they open. A share link reaches, with `include_files`, its
own run's report files (whole-run links only) and, for a whole-run link to any run of a study, the study's
current audit run's files of kind `markdown`, `image` and `report`; with `include_comments`, the pages of its
run or of that study. Sample, branch and range links reach no report. The veil (spec 17) is not decided here:
a member who reaches a document may still have it veiled; `veiled_study` asks spec 17's rule for it (§2.8), and
`veiled_run_file` answers for a run's file, also while the run has not joined its study: both ask spec 17's
`studies.veiled_file`, as the files endpoint does.
"""

from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from cosmos import studies
from cosmos.models import Page, Run, RunFile, Study
from cosmos.projects import Caller
from cosmos.studies import OPEN_FILES, awaits_study, current_audit, has_seen, veiled_file

REPORT_KINDS = ("markdown", "image", "report")
"""The run file kinds that are reports: on the shelf, in a report view or a frame."""
MAX_PATH = 1024
PAGE_ID = re.compile(r"[1-9][0-9]{0,9}")
MAX_PAGE_ID = 2**31 - 1
"""`pages.id` is a Postgres `integer`: a larger number in a key names no page (and must not reach the query)."""
VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
"""The body of every veiled read's 409 (spec 17 §4.1): the files endpoint, frame URLs and the frames endpoint."""


def reaches_report_file(db: Session, caller: Caller, run: Run, kind: str) -> bool:
    """Whether the caller reaches a report file of kind `kind` of `run` (False for any other kind, and for a
    live run hidden from the caller: spec 20, rule R15)."""
    if kind not in REPORT_KINDS or run.deleted_at is not None or not caller.can(run.project_id):
        return False
    if caller.hides(run):
        return False
    share = caller.share
    if share is None:
        return True
    if not share.files or share.sample_id is not None:
        return False
    if share.run_id == run.id:
        return True
    study_id = _shared_study(db, share.run_id)
    if study_id is None or run.study_id != study_id:
        return False
    current = current_audit(_audit_runs(db, study_id))
    return current is not None and current.id == run.id


def reaches_page(db: Session, caller: Caller, page: Page) -> bool:
    """Whether the caller reaches the page, deleted or not (a deleted page's route answers 410 itself). A page
    on a live run hidden from the caller is not reached (spec 20, rule R15)."""
    if not caller.can(page.project_id):
        return False
    if page.run_id is not None:
        run = db.get(Run, page.run_id)
        if run is None or run.deleted_at is not None or caller.hides(run):
            return False
    share = caller.share
    if share is None:
        return True
    if not share.comments or share.sample_id is not None:
        return False
    if page.run_id is not None:
        return page.run_id == share.run_id
    study_id = _shared_study(db, share.run_id)
    return study_id is not None and page.study_id == study_id


def reaches_doc(db: Session, caller: Caller, doc_key: str) -> bool:
    """Whether the document `doc_key` (§4.7: `study:{slug}:{path}`, `run:{slug}:{path}` or `page:{id}`) exists
    and the caller reaches it. A `study:` key names a file of the study's audit runs, the current one first; a
    `run:` key a file of a run that is not the current audit run of a study (an earlier audit run's files are
    keyed by their run, as the shelf lists them). A file of a run that awaits its study (`studies.awaits_study`)
    is no document: it will be the study's. A deleted page is still reached, so its threads stay readable."""
    kind, _, rest = doc_key.partition(":")
    if kind == "page":
        page = db.get(Page, int(rest)) if PAGE_ID.fullmatch(rest) and int(rest) <= MAX_PAGE_ID else None
        return page is not None and reaches_page(db, caller, page)
    slug, sep, path = rest.partition(":")
    if kind not in ("study", "run") or not sep or not slug or not path or len(path) > MAX_PATH:
        return False
    if "\x00" in rest:  # names no file, and a Postgres text value cannot hold it
        return False
    found = _study_file(db, slug, path) if kind == "study" else _run_file(db, slug, path)
    if found is None or awaits_study(found.run):
        return False
    return reaches_report_file(db, caller, found.run, found.kind)


def veiled_study(
    db: Session, caller: Caller, run: Run | None = None, path: str | None = None, page: Page | None = None
) -> Study | None:
    """The study whose veil hides this from the caller, or None (§2.8). Decides nothing itself: a file of a
    run is veiled when spec 17's `studies.veiled_file` says so (any audit run of the study, the current one or
    an earlier one); a page on a study while `studies.has_seen` is false. A share link passes no user, so it
    is never veiled."""
    user_id = _user_id(caller)
    if run is not None and path is not None:
        if run.study_id is not None and veiled_file(db, user_id, run, path):
            return db.get(Study, run.study_id)
        return None
    if page is not None and page.study_id is not None:
        study = db.get(Study, page.study_id)
        if study is not None and not has_seen(db, user_id, study):
            return study
    return None


def veiled_run_file(db: Session, caller: Caller, run: Run, path: str) -> bool:
    """Whether the veil hides this file of the run from the caller: what every read of a run's file asks,
    `studies.veiled_file` deciding, for a run that has joined its study and for one that awaits it. A share
    link passes no user, so it is never veiled."""
    return veiled_file(db, _user_id(caller), run, path)


def awaited_veil(db: Session, caller: Caller, run: Run) -> bool:
    """Whether a run that awaits its study keeps its result files (all but the raw record) from the caller:
    `studies.awaited_veil`, asked once for a whole run."""
    return studies.awaited_veil(db, _user_id(caller), run)


def note_seen(db: Session, caller: Caller, run: Run, path: str | None = None) -> bool:
    """`studies.note_seen` once a run's veiled content (its page's findings, or the file at `path`) is served
    to the caller: a study read while it had no claims stays seen. The raw record is open whoever asks, so
    reading it is no reading of the study. Returns whether it recorded a reveal; the caller commits then."""
    return (path is None or not raw_record(path)) and studies.note_seen(db, _user_id(caller), run=run)


def _user_id(caller: Caller) -> int | None:
    return caller.user.id if caller.share is None and caller.user is not None else None


def raw_record(path: str) -> bool:
    """A file of an audit run that is open whoever asks, as `studies.veiled_file` has it."""
    return path in OPEN_FILES or path.endswith(".eval")


def _shared_study(db: Session, run_id: int) -> int | None:
    """The study of a share link's run, when the run is live."""
    run = db.get(Run, run_id)
    return run.study_id if run is not None and run.deleted_at is None else None


def _audit_runs(db: Session, study_id: int) -> list[Run]:
    return list(
        db.scalars(
            select(Run).where(Run.study_id == study_id, Run.study_role == "audit", Run.deleted_at.is_(None))
        )
    )


def _study_file(db: Session, slug: str, path: str) -> RunFile | None:
    study = db.scalar(select(Study).where(Study.slug == slug).options(joinedload(Study.project)))
    if study is None or study.project.deleted_at is not None:
        return None
    runs = _audit_runs(db, study.id)
    current = current_audit(runs)
    ordered = sorted(runs, key=lambda r: (r is not current, -r.id))
    files = {
        f.run_id: f
        for f in db.scalars(
            select(RunFile).where(RunFile.run_id.in_([r.id for r in runs]), RunFile.path == path)
        )
    }
    return next((files[r.id] for r in ordered if r.id in files), None)


def _run_file(db: Session, slug: str, path: str) -> RunFile | None:
    """The file of a `run:` key: of any run but a study's current audit run, whose files are the study's."""
    run = db.scalar(select(Run).where(Run.slug == slug, Run.deleted_at.is_(None)))
    if run is None:
        return None
    if run.study_id is not None and run.study_role == "audit":
        current = current_audit(_audit_runs(db, run.study_id))
        if current is None or current.id == run.id:
            return None
    return db.get(RunFile, (run.id, path))
