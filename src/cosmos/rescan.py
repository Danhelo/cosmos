"""`cosmos rescan`: scan stored runs again with the current secret patterns (`cosmos.scan`).

The server scans a blob once, when it arrives (`blobs.scanned_at`), and parses its text into the derived tables,
so a run stored before a pattern was added or fixed keeps whatever the scan of its day missed. `rescan` reads
the chosen runs' blobs again as the upload scan does (`.eval` members decompressed, an image's compressed
metadata text too), streamed from the store in chunks (`BlobStore.open`: ranged reads on S3, nothing downloaded
whole), then each run's manifest, the paths of its files (a run stored before uploads scanned them) and the
parsed text of its samples, and reports per run and file the patterns that hit, never the matched text.

A blob that hits loses its `scanned_at`, so the server scans it again, and refuses it, before it serves the file,
reuses it for another upload or parses it; what the report views computed from it (`report_docs`: a Markdown
file's blocks) is dropped with it, and the heading and excerpt block threads keep of it are blanked, so no part
of it is served from there. With `quarantine`, each run with a hit
is soft-deleted as a project admin's delete does (`DELETE /api/runs/{slug}`): hidden from every page, search,
share link and MCP tool, its share links revoked. A project admin restores it (`POST /api/runs/{slug}/restore`) once its owner has decided;
otherwise `cosmos compact` purges it 30 days later. cosmos keeps no audit trail of runs, so the command's output
is the record of why a run was quarantined.

The rescan reads the database a page at a time in short transactions, so it can run next to a live server.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import ColumnElement, Select, delete, exists, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.db import make_engine, make_sessionmaker
from cosmos.github_app.checks import queue_check
from cosmos.models import (
    AuditorTurn,
    Blob,
    Branch,
    Intervention,
    Message,
    Project,
    ReportDoc,
    Run,
    RunFile,
    Sample,
)
from cosmos.reports.threads import blank_anchors
from cosmos.scan import Hit, labels_in, scan_all
from cosmos.sharing import revoke_run_links
from cosmos.storage import BlobStore, make_blob_store

PAGE = 100
"""Blobs, or runs, read per query; each page is a transaction of its own."""
ROWS = 1000
"""Rows of parsed text fetched at a time (a server-side cursor)."""

SAMPLE_TEXT = "sample_id task error scores results models agents timelines facets panels limit_hit store_keys"
PARSED_TEXT: tuple[tuple[Any, str | None, tuple[str, ...]], ...] = (
    (Sample, None, tuple(SAMPLE_TEXT.split())),
    (Message, "sample_fk", ("content", "tool_calls", "rewrites")),
    (Branch, "sample_id", ("output", "end_messages", "reason", "fork_reason")),
    (Intervention, "sample_fk", ("reason", "payload", "original", "replacement", "details")),
    (AuditorTurn, "sample_fk", ("said", "data")),
)
"""The text the parser derives from a run's logs, by table: (model, its sample key, columns). A JSON column is
scanned as `json.dumps` writes it, as a log holds it."""

RUN = (Run.id, Run.slug, Project.slug, Run.deleted_at)
"""What a report names a run by (`_Rescan._report`)."""

FILE_NAME = "(a file whose name matches)"
"""What a report shows instead of a path that matches a pattern: the path would show the secret."""
PARSED = " (parsed text)"


@dataclass
class RunReport:
    """A run where a pattern hit or a blob could not be read."""

    id: int
    slug: str
    project: str
    deleted: bool
    """Deleted before the rescan reached it (a project admin can still restore it)."""
    files: dict[str, list[Hit]] = field(default_factory=dict)
    """By file (its path, `manifest`, or `<log> (parsed text)`): the patterns that hit, and where in a zip."""
    unreadable: dict[str, str] = field(default_factory=dict)
    """By path: why the file's blob could not be read."""
    quarantined: bool = False

    def add(self, path: str, hits: Iterable[Hit], suffix: str = "") -> None:
        named = labels_in(path)
        found = self.files.setdefault((FILE_NAME if named else path) + suffix, [])
        for hit in [*(Hit(label) for label in sorted(named)), *hits]:
            if hit not in found:
                found.append(hit)

    def lines(self) -> list[str]:
        """What `cosmos rescan` prints for the run: pattern names and zip members, never the matched text."""
        state = " (deleted before this rescan)" if self.deleted else ""
        out = [f"run {self.slug} in project {self.project}{state}:"]
        out += [f"  {path}: {_labels(hits)}" for path, hits in self.files.items()]
        out += [f"  could not read {path}: {why}" for path, why in self.unreadable.items()]
        if self.quarantined:
            out.append("  quarantined: deleted and its share links revoked; a project admin can restore it")
        return out


@dataclass
class RescanResult:
    runs: int = 0
    """Runs chosen."""
    blobs: int = 0
    """Distinct blobs scanned (a blob several runs share is read once)."""
    bytes: int = 0
    rows: int = 0
    """Rows of parsed text scanned."""
    reports: list[RunReport] = field(default_factory=list)
    """The runs with a hit or an unreadable file, by project and slug."""

    @property
    def hit(self) -> list[RunReport]:
        return [report for report in self.reports if report.files]

    @property
    def unreadable(self) -> int:
        return sum(len(report.unreadable) for report in self.reports)


def _labels(hits: list[Hit]) -> str:
    """`sk-ant- (in samples/1_epoch_1.json, samples/2_epoch_1.json); ghp_` for the hits of one file."""
    members: dict[str, list[str]] = {}
    for hit in hits:
        names = members.setdefault(hit.label, [])
        if hit.member and hit.member not in names:
            names.append(hit.member)
    parts = []
    for label, names in members.items():
        more = f" and {len(names) - 3} more" if len(names) > 3 else ""
        parts.append(f"{label} (in {', '.join(names[:3])}{more})" if names else label)
    return "; ".join(parts)


def _text(value: Any) -> str | None:
    if value is None:
        return None
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def select_runs(
    db: Session, *, project: str | None = None, run: str | None = None, since: datetime | None = None
) -> Select[tuple[int]]:
    """The ids of the runs to scan: those of live projects (soft-deleted runs too, since a project admin can
    restore them), narrowed by the filters. LookupError for an unknown project or run."""
    query = select(Run.id).join(Project, Project.id == Run.project_id).where(Project.deleted_at.is_(None))
    if project is not None:
        if db.scalar(select(Project.id).where(Project.slug == project, Project.deleted_at.is_(None))) is None:
            raise LookupError(f"project {project} not found")
        query = query.where(Project.slug == project)
    if run is not None:
        query = query.where(Run.slug == run)
        if db.scalar(query) is None:
            raise LookupError(f"run {run} not found" + (f" in project {project}" if project else ""))
    if since is not None:
        query = query.where(Run.created_at >= (since if since.tzinfo else since.replace(tzinfo=UTC)))
    return query


def parsed_text(db: Session, run_id: int) -> Iterator[tuple[str | None, list[str]]]:
    """For each row of the run's parsed text (`PARSED_TEXT`): its sample's log and its texts."""
    for model, key, columns in PARSED_TEXT:
        query = select(Sample.eval_file, *(getattr(model, column) for column in columns))
        if key is not None:
            query = query.join(Sample, Sample.id == getattr(model, key))
        query = query.where(Sample.run_id == run_id).execution_options(yield_per=ROWS)
        for log, *values in db.execute(query):
            yield log, [text for value in values if (text := _text(value))]


class _Rescan:
    def __init__(
        self,
        sessions: sessionmaker[Session],
        store: BlobStore,
        selected: Select[tuple[int]],
        quarantine: bool,
        say: Callable[[str], None],
    ) -> None:
        self.sessions, self.store, self.selected = sessions, store, selected
        self.quarantine, self.say = quarantine, say
        self.result = RescanResult()
        self.reports: dict[int, RunReport] = {}

    def _stored(self) -> tuple[ColumnElement[bool], ...]:
        """The stored blobs of the chosen runs."""
        used = exists().where(RunFile.sha256 == Blob.sha256, RunFile.run_id.in_(self.selected))
        return Blob.storage_key.is_not(None), used

    def _report(self, run_id: int, slug: str, project: str, deleted_at: datetime | None) -> RunReport:
        if (report := self.reports.get(run_id)) is None:
            report = self.reports[run_id] = RunReport(run_id, slug, project, deleted_at is not None)
        return report

    def blobs(self) -> None:
        """Scan every stored blob of the chosen runs once, a page at a time, and tell the runs that use it."""
        with self.sessions() as db:
            total = db.scalar(select(func.count()).select_from(Blob).where(*self._stored()))
        done, last = 0, ""
        while True:
            with self.sessions() as db:
                page = db.execute(
                    select(Blob.sha256, Blob.storage_key, Blob.size)
                    .where(Blob.sha256 > last, *self._stored())
                    .order_by(Blob.sha256)
                    .limit(PAGE)
                ).all()
            if not page:
                return
            last = page[-1].sha256
            hits: dict[str, list[Hit]] = {}
            failed: dict[str, str] = {}
            for sha, key, size in page:
                try:
                    with self.store.open(key) as fh:
                        found = scan_all(fh)
                except Exception as exc:  # noqa: BLE001 - one unreadable blob must not end the whole rescan
                    failed[sha] = f"{type(exc).__name__}: {exc}"
                    continue
                self.result.blobs += 1
                self.result.bytes += size
                if found:
                    hits[sha] = found
            if hits or failed:
                self._record(hits, failed)
            done += len(page)
            self.say(f"rescan: {done} of {total} blob(s) read")

    def _record(self, hits: dict[str, list[Hit]], failed: dict[str, str]) -> None:
        with self.sessions() as db:
            if hits:  # it no longer passes: scanned again, and refused, before it is served, reused or parsed
                db.execute(
                    update(Blob)
                    .where(Blob.sha256.in_(hits))
                    .values(scanned_at=None)
                    .execution_options(synchronize_session=False)
                )
                blank_anchors(db, hits)
                db.execute(
                    delete(ReportDoc)
                    .where(ReportDoc.source_sha256.in_(hits))
                    .execution_options(synchronize_session=False)
                )
            files = db.execute(
                select(RunFile.path, RunFile.sha256, *RUN)
                .join(Run, Run.id == RunFile.run_id)
                .join(Project, Project.id == Run.project_id)
                .where(RunFile.sha256.in_([*hits, *failed]), RunFile.run_id.in_(self.selected))
                .order_by(Run.id, RunFile.path)
            ).all()
            for path, sha, *run in files:
                report = self._report(*run)
                if sha in hits:
                    report.add(path, hits[sha])
                else:
                    report.unreadable[FILE_NAME if labels_in(path) else path] = failed[sha]
            db.commit()
        self._quarantine()

    def texts(self) -> None:
        """Scan each chosen run's manifest, its files' paths and the parsed text of its samples, a run at a
        time."""
        done, last = 0, 0
        while True:
            with self.sessions() as db:
                runs = db.execute(
                    select(Run.manifest, *RUN)
                    .join(Project, Project.id == Run.project_id)
                    .where(Run.id.in_(self.selected), Run.id > last)
                    .order_by(Run.id)
                    .limit(PAGE)
                ).all()
            if not runs:
                return
            last = runs[-1].id
            for manifest, *run in runs:
                run_id = run[0]
                found: dict[str, set[str]] = {}
                if named := labels_in(json.dumps(manifest or {}, ensure_ascii=False)):
                    found["manifest"] = named
                with self.sessions() as db:
                    in_paths: set[str] = set()
                    for path in db.scalars(select(RunFile.path).where(RunFile.run_id == run_id)):
                        in_paths |= labels_in(path)
                    if in_paths:
                        self._report(*run).add(FILE_NAME, [Hit(label) for label in sorted(in_paths)])
                    for log, texts in parsed_text(db, run_id):
                        self.result.rows += 1
                        for text in texts:
                            if named := labels_in(text):
                                found.setdefault(log or "(no log)", set()).update(named)
                    for path, labels in found.items():
                        hits = [Hit(label) for label in sorted(labels)]
                        self._report(*run).add(path, hits, "" if path == "manifest" else PARSED)
                    db.commit()
            self.result.runs += len(runs)
            self._quarantine()
            done += len(runs)
            self.say(f"rescan: parsed text of {done} run(s) read")

    def _quarantine(self) -> None:
        """Soft-delete the runs with a hit that are not deleted yet, as `DELETE /api/runs/{slug}` does."""
        if not self.quarantine:
            return
        due = [r for r in self.reports.values() if r.files and not r.deleted and not r.quarantined]
        if not due:
            return
        now = utcnow()
        with self.sessions() as db:
            deleted = set(
                db.scalars(
                    update(Run)
                    .where(Run.id.in_([report.id for report in due]), Run.deleted_at.is_(None))
                    .values(deleted_at=now)
                    .returning(Run.id)
                    .execution_options(synchronize_session=False)
                ).all()
            )
            revoke_run_links(db, list(deleted), now)
            for run in db.scalars(select(Run).where(Run.id.in_(deleted))):
                queue_check(db, run)  # a CI run's check run says it was deleted
            db.commit()
        for report in due:
            report.quarantined = report.id in deleted
            report.deleted = not report.quarantined  # deleted by someone else meanwhile


def rescan(
    settings: Settings,
    *,
    project: str | None = None,
    run: str | None = None,
    since: datetime | None = None,
    quarantine: bool = False,
    store: BlobStore | None = None,
    progress: Callable[[str], None] | None = None,
) -> RescanResult:
    """Scan the stored blobs, manifests and parsed text of every run of a live project (or of the project
    `project`, the run `run`, the runs uploaded since `since`) with the current patterns. With `quarantine`,
    soft-delete each run with a hit. `progress` hears a line after each page. LookupError for an unknown
    project or run."""
    store = store or make_blob_store(settings)
    engine = make_engine(settings.database_url)
    try:
        sessions = make_sessionmaker(engine)
        with sessions() as db:
            selected = select_runs(db, project=project, run=run, since=since)
        scan = _Rescan(sessions, store, selected, quarantine, progress or (lambda _line: None))
        scan.blobs()
        scan.texts()
    finally:
        engine.dispose()
    result = scan.result
    result.reports = sorted(scan.reports.values(), key=lambda report: (report.project, report.slug))
    return result
