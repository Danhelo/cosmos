"""Background worker: parse uploaded runs into the derived tables, reindex, and apply retention.

`run_worker` claims `parse` jobs, materialises the run's stored files in a temp folder that mirrors
the uploaded paths, runs the parser, loads the result and marks the run `ready` (or `failed` with the
error). Uploaded blobs and `run_files` are never touched, so a failed run can always be reindexed. It also
claims `health` jobs, which recompute a ready run's health from its rows after its project's rules changed;
parse jobs go first, so a rules change on a big project does not hold up everyone's uploads.

It also runs the GitHub App's jobs (`process_github_job`): `github_event` handles the webhook deliveries
waiting, `github_check` brings a CI run's check run and PR comment up to date. They are claimed with the
parse jobs, ahead of health jobs.

Every hour it removes abandoned uploads and sweeps live runs (`cosmos.live_runs.sweep`: stalled, closed as
partial) and expired passkey enrolment challenges (`cosmos.passkeys.sweep_challenges`). It claims `live_parse`
jobs with the parse jobs: the provisional parse of a live run's samples (`cosmos.live_parse`). A live run's
stored events are deleted when its final parse commits.

A second thread runs the agents' jobs (`cosmos.agents.jobs`: hosted replies, webhook pushes, expiry); it
claims only those kinds, and the main loop never claims them.
"""

from __future__ import annotations

import _thread
import contextlib
import logging
import os
import signal
import stat
import tempfile
import threading
import time
import zipfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path, PurePosixPath
from typing import Any, Self

import httpx
from sqlalchemy import Select, delete, exists, func, not_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from cosmos import (
    jobs,
    live,
    live_parse,
    live_runs,
    notifications,
    oauth,
    passkeys,
    saved_searches,
    site_secrets,
)
from cosmos import threads as _threads  # noqa: F401  (registers the live kinds `live.sweep` clears)
from cosmos.agents import notify as agent_notify
from cosmos.api.uploads import idle_since
from cosmos.auth import purge_expired_sessions, utcnow
from cosmos.claims import refresh_claims
from cosmos.config import Settings
from cosmos.db import make_engine, make_sessionmaker
from cosmos.github import GitHubError
from cosmos.github_app import checks, webhooks
from cosmos.github_app.client import AppNotConfigured
from cosmos.github_app.credentials import check_credentials
from cosmos.health import forget_health, health_is_current, refresh_run_health
from cosmos.ingest.load import compact_samples, load_run
from cosmos.ingest.parse import ParsedRun, parse_run_dir
from cosmos.live_runs import forget_events
from cosmos.logfiles import read_whole
from cosmos.logs import quiet_http_clients
from cosmos.models import Blob, Commit, Feedback, Job, Project, Run, RunFile, Sample
from cosmos.reports.service import recompute_study
from cosmos.scan import TooLarge, scan_file, zip_declared_size
from cosmos.sharing import revoke_run_links
from cosmos.storage import BlobStore, fetch_blob, make_blob_store

log = logging.getLogger(__name__)

POLL_SECONDS = 2.0
STALE_AFTER = jobs.OLD_STALE_AFTER
"""A running job without a heartbeat (an older worker's) is taken for lost this long after it started; one
with a heartbeat after `jobs.LEASE`."""
STALE_CHECK_EVERY = timedelta(minutes=1)
HEARTBEAT_SECONDS = 30.0
"""How often the worker touches the jobs it runs and its heartbeat file; well under `jobs.LEASE`."""
HEARTBEAT_FILE = Path(tempfile.gettempdir()) / f"cosmos-{os.getuid()}" / "worker.heartbeat"
"""Touched after each heartbeat that reached the database; `cosmos worker --check` reads its age. In a directory
of the worker's user's own (mode 0700), and believed only there (`_private`): another local user cannot fake
the worker's health by making the file in the shared temporary directory."""
HEARTBEAT_MAX_AGE = 120.0
"""`cosmos worker --check` fails when the heartbeat file is older than this (seconds)."""
MAX_BACKOFF_SECONDS = 60.0
"""The longest the worker waits before trying again after rounds that failed (the database is down)."""
STOP_GRACE_SECONDS = 20.0
"""How long a worker asked to stop lets the job in progress finish before it puts it back in the queue; under
the compose file's `stop_grace_period` (30 s), so it happens before a SIGKILL."""
UPLOAD_SWEEP_EVERY = timedelta(hours=1)
"""How often the worker soft-deletes abandoned uploads (`remove_stale_uploads`)."""
PARSED_SUFFIXES = (".eval", ".json")
MAIN_BRANCHES = ("main", "master")
DELETE_GRACE = timedelta(days=30)
"""Soft-deleted runs and projects are purged for good after this long."""
ORPHAN_BLOB_GRACE = timedelta(days=1)
REINDEXABLE = ("queued", "parsing", "ready", "failed")
AGENTS_JOIN_SECONDS = 20.0
"""How long a stopping worker waits for the agents' thread to finish its job before it puts the job back in the
queue and exits; under the compose file's `stop_grace_period` (30 s), so it happens before a SIGKILL."""
MAX_ERROR = 10_000
MAIL_EVERY = timedelta(minutes=1)
"""How often the worker sends due notification emails (when COSMOS_SMTP_URL and COSMOS_MAIL_FROM are set)."""


class ParseFailure(Exception):
    """The run's files could not be turned into any samples."""


class SecretFound(ParseFailure):
    """A stored file contains a secret: the run is failed and nothing of it stays loaded."""


@contextmanager
def _sessions(settings: Settings) -> Iterator[sessionmaker[Session]]:
    engine = make_engine(
        settings.database_url, pool_size=settings.db_pool_size, max_overflow=settings.db_max_overflow
    )
    try:
        yield make_sessionmaker(engine)
    finally:
        engine.dispose()


# --- one job --------------------------------------------------------------------------------


def materialize_run(
    db: Session,
    store: BlobStore,
    run: Run,
    dest: Path,
    *,
    max_log_bytes: int | None = None,
    max_run_bytes: int | None = None,
) -> list[str]:
    """Write the run's parseable files under `dest` at their uploaded paths; returns those paths.

    Every file must have passed the secret scan (blobs stored before scanning covered `.eval` logs
    are scanned here), and no log may expand to more than `max_log_bytes`: the parser reads a `.eval`
    one sample at a time, but a single huge sample (or a `.json` file, read whole, whose size is
    therefore its uncompressed size) would still kill the worker instead of failing the run. All the logs
    together may not expand to more than `max_run_bytes`, as the whole run's parse is held in memory until
    it is loaded.
    """
    rows = db.execute(
        select(RunFile.path, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id)
        .order_by(RunFile.path)
    ).all()
    root = dest.resolve()
    written = []
    expanded = 0
    for path, blob in rows:
        if PurePosixPath(path).suffix.lower() not in PARSED_SUFFIXES:
            continue
        if blob.storage_key is None:
            raise ParseFailure(f"{path}: the file was announced but never uploaded")
        target = (root / path).resolve()
        if not target.is_relative_to(root):
            raise ParseFailure(f"{path}: invalid stored path")
        fetch_blob(store, blob.storage_key, target)
        _check_file(path, target, blob, max_log_bytes)
        written.append(path)
        expanded += _expanded_size(path, target)
        if max_run_bytes is not None and expanded > max_run_bytes:
            mb = 1024 * 1024
            raise ParseFailure(
                f"the run's logs expand to more than {max_run_bytes // mb} MB together (COSMOS_MAX_RUN_MB), "
                "more than the worker parses in one go; not parsed. Upload them as smaller runs, or ask the "
                "admin to raise COSMOS_MAX_RUN_MB along with the worker's memory"
            )
    return written


def _expanded_size(path: str, local: Path) -> int:
    """How many bytes the log takes once read: a `.eval`'s declared uncompressed size, a file's own size."""
    if path.lower().endswith(".eval"):
        try:
            return zip_declared_size(local)
        except (OSError, zipfile.BadZipFile):
            pass  # unreadable: the parser makes it a warning
    return local.stat().st_size


def _check_file(path: str, local: Path, blob: Blob, max_log_bytes: int | None) -> None:
    try:
        if max_log_bytes is not None and read_whole(path) and (size := local.stat().st_size) > max_log_bytes:
            raise TooLarge(f"is {size} bytes, more than {max_log_bytes}, and a .json file is read whole")
        if blob.scanned_at is None:
            if (hit := scan_file(local, max_unzipped=max_log_bytes)) is not None:
                raise SecretFound(f"{path}: contains a secret matching {hit.describe()}; not loaded")
            blob.scanned_at = utcnow()
        elif max_log_bytes is not None and path.lower().endswith(".eval"):
            if (size := zip_declared_size(local)) > max_log_bytes:
                raise TooLarge(f"declares {size} uncompressed bytes, more than {max_log_bytes}")
    except TooLarge as exc:
        raise ParseFailure(f"{path}: the log {exc} (COSMOS_MAX_LOG_MB); not parsed") from None
    except zipfile.BadZipFile:
        pass  # the parser reports unreadable logs as warnings


def _transient(exc: BaseException) -> bool:
    """Whether a parse failed for a reason worth trying again: the disk or S3 (botocore's errors are not
    OSErrors; checked by module, so the worker needs no boto3 unless it uses S3)."""
    if isinstance(exc, OSError):
        return True
    return type(exc).__module__.split(".")[0] in ("botocore", "boto3") and not isinstance(exc, ParseFailure)


def _check_parse(parsed: ParsedRun) -> None:
    """A run with logs (`.eval`, or `.json` Inspect logs) but not one sample from them failed to parse. A run
    without any log is loaded, with a warning saying it has no samples (it shows on the run page)."""
    if not parsed.logs:
        parsed.warnings.append(
            "no Inspect logs (.eval, or .json Inspect logs) were found in this run, so it has no samples"
        )
    if parsed.logs and not parsed.samples:
        detail = "\n".join(parsed.warnings[:20]) or "the logs contain no samples"
        raise ParseFailure(f"none of the {parsed.logs} log file(s) could be parsed:\n{detail}")


def process_job(
    db: Session,
    store: BlobStore,
    job: Job,
    *,
    max_log_bytes: int | None = None,
    max_run_bytes: int | None = None,
    settings: Settings | None = None,
) -> bool:
    """Parse and load the job's run. Returns True on success; failures are recorded on the run.

    A failed reindex of a `ready` run keeps it `ready` (its previous rows are untouched) and records
    the error as `summary.reindex_error` instead. With `settings`, a run that is ready for the first time
    or fails for the first time is announced (`after_run`), and one ready for the first time wakes the
    project's auto-triage agent (`agents.on_run_ready`).
    """
    claim = jobs.Claim.of(job)
    run = db.get(Run, job.run_id) if job.run_id is not None else None
    if run is None or run.deleted_at is not None or run.project.deleted_at is not None:
        jobs.finish(db, claim)  # a deleted project's runs are gone too: not parsed, not announced
        return True
    run_id, slug = run.id, run.slug
    was_ready = run.status == "ready"
    if not was_ready:  # a reindex of a ready run keeps serving the old rows meanwhile
        run.status = "parsing"
    db.commit()
    try:
        with tempfile.TemporaryDirectory(dir=store.staging_dir(), prefix="parse-") as tmp:
            materialize_run(
                db, store, run, Path(tmp), max_log_bytes=max_log_bytes, max_run_bytes=max_run_bytes
            )
            db.commit()  # end the read transaction; parsing can take a while
            parsed = parse_run_dir(tmp)
        _check_parse(parsed)
        result = load_run(db, run, parsed)
        if run.live is not None:
            forget_events(db, run)  # a live run's files are its record now (spec 21 §5.2)
        # A run is announced once, when it is first ready. Read under the lock the load holds: another
        # parse of the run (a reindex queued while this one ran) may have made it ready meanwhile.
        db.refresh(run, ["ready_at"])
        first_ready = run.ready_at is None
        run.status = "ready"
        run.error = None
        run.ready_at = run.ready_at or utcnow()
        if run.study_id is not None:
            refresh_claims(db, run.study_id)  # a run of a study changes what its claims resolve to
        checks.queue_check(db, run)  # a reindex may change what the check run says, too
        # the job ends in the same transaction as its result: a worker that lost its lease (its job went back
        # to the queue, another worker may hold it now) leaves the run to that worker, unannounced
        if not jobs.finish(db, claim, commit=False):
            raise LeaseLost
        db.commit()
    except LeaseLost:
        db.rollback()
        log.warning(
            "job %d: lost its lease while parsing run %s; left to the worker that holds it", claim.id, slug
        )
        return False
    except Exception as exc:
        db.rollback()
        if isinstance(exc, ParseFailure):
            message = str(exc)
            log.warning("run %s failed: %s", slug, message)
        else:
            message = f"{type(exc).__name__}: {exc}"
            log.exception("parsing run %s failed", slug)
        transient = _transient(exc)  # storage hiccups are retried, parse errors are not
        requeued = jobs.fail(db, claim, message, retry=transient)
        if requeued is None:  # lost its lease: the run is the business of the worker that holds the job now
            log.warning("job %d: lost its lease while parsing run %s", claim.id, slug)
            return False
        # Locked, so another parse of the run that finished meanwhile is seen (and waited for).
        run = db.scalar(
            select(Run).where(Run.id == run_id).with_for_update().execution_options(populate_existing=True)
        )
        if run is not None:
            # Announced once: when it first fails (a retried job's earlier attempt left its error on the run
            # without announcing it; a reindex of a failed run does not again). A run another parse made
            # ready meanwhile keeps its rows, as a failed reindex does.
            was_ready = was_ready or run.status == "ready"
            first_error = run.error is None or claim.attempts > 1
            if isinstance(exc, SecretFound):
                db.execute(delete(Sample).where(Sample.run_id == run_id))
                if run.live is not None:
                    forget_events(db, run)  # nothing of the run is kept, its live events neither
                forget_health(db, run)
                run.status, run.error = "failed", message[:MAX_ERROR]
            elif was_ready:
                run.summary = {**(run.summary or {}), "reindex_error": message[:MAX_ERROR]}
            else:
                run.status = "queued" if requeued else "failed"
                run.error = message[:MAX_ERROR]
            if run.status == "failed":
                checks.queue_check(db, run)
            db.commit()
            if settings is not None and run.status == "failed" and first_error:
                after_run(db, settings, run)
        return False
    if run.study_id is not None:
        # a study's write-up and pages are checked against its runs: in their own transaction, after the
        # parse committed, so a slow write-up never holds the run's lock (spec 16 §4.4)
        recompute_study(db, store, run.study_id, settings.public_url if settings is not None else None)
    if settings is not None and first_ready:
        after_run(db, settings, run)
        _on_run_ready(db, settings, run)
    log.info(
        "run %s ready: %d samples, %d messages, %d interventions, %d warnings",
        slug,
        result.samples,
        result.messages,
        result.interventions,
        len(result.warnings),
    )
    return True


def process_health_job(db: Session, job: Job) -> bool:
    """Recompute the health of the job's run, if it is still ready and its health was computed under other
    rules (a load or a reader may have brought it up to date meanwhile). Returns True on success."""
    claim = jobs.Claim.of(job)
    try:
        # Locked, so it takes turns with a load of the same run (which computes health too).
        run = db.scalar(
            select(Run)
            .where(Run.id == job.run_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            run is not None
            and run.deleted_at is None
            and run.project.deleted_at is None
            and run.status == "ready"
            and not health_is_current(db, run)
        ):
            _refresh_health(db, run)
        db.commit()
    except Exception as exc:
        db.rollback()
        log.exception("recomputing the health of run %s failed", job.run_id)
        jobs.fail(db, claim, f"{type(exc).__name__}: {exc}")
        return False
    return jobs.finish(db, claim)


def _refresh_health(db: Session, run: Run) -> None:
    """Recompute the run's health (the caller holds its row lock); a CI run whose health changed has its
    check run brought up to date too, as its summary is read from the health."""
    before = _shown(run.health)
    refresh_run_health(db, run)
    if _shown(run.health) != before:
        checks.queue_check(db, run)


def _shown(health: dict | None) -> dict:
    return {key: value for key, value in (health or {}).items() if key != "flags_hash"}


def process_github_job(db: Session, settings: Settings, job: Job) -> bool:
    """Run a `github_event` job (handle the webhook deliveries waiting) or a `github_check` job (sync the
    run's check run and PR comment). GitHub not answering is retried; returns True on success."""
    claim = jobs.Claim.of(job)
    try:
        if job.kind == jobs.GITHUB_EVENT:
            handled = webhooks.process_deliveries(db)
            log.info("job %d: handled %d GitHub webhook deliveries", job.id, handled)
        else:
            run = db.get(Run, job.run_id) if job.run_id is not None else None
            if run is not None:
                checks.sync_check_run(db, settings, run)
    except (GitHubError, httpx.HTTPError) as exc:
        db.rollback()
        log.warning("job %d (%s) failed: %s", job.id, job.kind, exc)
        jobs.fail(db, claim, str(exc), retry=not isinstance(exc, AppNotConfigured))
        return False
    except Exception as exc:
        db.rollback()
        log.exception("job %d (%s) failed", claim.id, job.kind)
        jobs.fail(db, claim, f"{type(exc).__name__}: {exc}")
        return False
    return jobs.finish(db, claim)


def after_run(db: Session, settings: Settings, run: Run) -> None:
    """Announce a run that is ready or failed for the first time: its uploader's notification, the project's
    chat webhook, and the saved searches that watch the project (docs/specs/08-researcher-ux.md). Best
    effort: a failure here is logged and never fails the run. Nothing is announced for a deleted project."""
    if run.project.deleted_at is not None:
        return
    try:
        notifications.run_finished(db, settings, run)
        if run.status == "ready":
            saved_searches.check_run(db, settings, run)
        db.commit()
    except Exception:
        db.rollback()
        log.exception("announcing run %s failed", run.slug)


def send_mail(db: Session, settings: Settings) -> int:
    """One pass of notification emails (`notifications.send_due_mail`); errors are logged."""
    try:
        return notifications.send_due_mail(db, settings)
    except Exception:
        db.rollback()
        log.exception("sending notification emails failed")
        return 0


def _on_run_ready(db: Session, settings: Settings, run: Run) -> None:
    """Wake the agents mentioned while the run was live (`release_held`) and the project's auto-triage agent;
    a failure here never fails the run."""
    from cosmos.agents.mentions import on_run_ready, release_held

    try:
        released = release_held(db, run)
        if on_run_ready(db, settings, run) is not None or released:
            db.commit()
    except Exception:
        db.rollback()
        log.exception("run %s: waking the auto-triage agent failed", run.slug)


# --- the loop -------------------------------------------------------------------------------


def _sweep(sessions: sessionmaker[Session], name: str, sweep: Callable[..., Any], *args: Any) -> None:
    """Run one of the hourly sweeps in a session of its own. One that raises is rolled back and logged, and
    the worker and the sweeps after it go on: it is tried again at the next pass. Only the exception's type
    is logged, never its message or traceback: a database error's message holds the statement's parameters,
    which may be a sender's data."""
    with sessions() as db:
        try:
            sweep(db, *args)
        except Exception as exc:  # noqa: BLE001 - one failing sweep never stops the worker
            db.rollback()
            log.error("the %s sweep failed (%s)", name, type(exc).__name__)


def _sweep_feed(db: Session, now: datetime) -> None:
    live.sweep(db, now)
    db.commit()


def _purge_tables(db: Session, now: datetime) -> None:
    purge_tables(db, now)
    db.commit()


class LeaseLost(Exception):
    """The job is no longer held under the worker's claim (`jobs.finish` found it requeued): its result is
    rolled back and left to the worker that holds it now."""


class Stopping(BaseException):
    """Raised in the main thread when the worker was asked to stop and its job did not end within
    `STOP_GRACE_SECONDS`: the job is put back in the queue without counting the attempt (`run_worker`).
    A BaseException, so the job's own `except Exception` does not record it as the job's failure."""


class Heartbeat:
    """Touches the jobs this worker runs (`jobs.heartbeat`) every `every` seconds, so `requeue_stale` tells a
    long job from one whose worker is gone, and, after each beat that reached the database, the file
    `cosmos worker --check` reads, so a container healthcheck sees a worker that cannot do its work."""

    def __init__(
        self,
        sessions: sessionmaker[Session],
        in_flight: list[jobs.InFlight],
        path: Path | None = None,
        every: float = HEARTBEAT_SECONDS,
    ) -> None:
        self.sessions = sessions
        self.in_flight = in_flight
        self.path = path
        self.every = every
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, name="cosmos-heartbeat", daemon=True)

    def beat(self) -> bool:
        held = [(f, f.claim) for f in self.in_flight if f.claim is not None]
        try:
            with self.sessions() as db:
                if held:
                    touched = jobs.heartbeat(db, [claim for _, claim in held])
                    for f, claim in held:
                        if claim.id not in touched and f.claim == claim and not f.lost:
                            f.lost = True
                            log.warning("job %d lost its lease (requeued as this worker's lapsed)", claim.id)
                else:
                    db.execute(select(1))
        except Exception as exc:  # noqa: BLE001 - any failure means no beat; the next one tries again
            log.warning("heartbeat: the database is not reachable (%s)", type(exc).__name__)
            return False
        if self.path is not None:
            try:
                touch_private(self.path)
            except OSError as exc:
                log.warning("heartbeat: cannot touch %s (%s)", self.path, exc)
        return True

    def run(self) -> None:
        self.beat()
        while not self.stop.wait(self.every):
            self.beat()

    def __enter__(self) -> Self:
        self.thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self.stop.set()
        self.thread.join(timeout=5)


def _private(path: Path, kind: int) -> bool:
    """Whether `path` is of `kind` (stat.S_IFDIR or S_IFREG), not a symlink, owned by this user and writable by
    no one else."""
    try:
        info = path.lstat()
    except OSError:
        return False
    return stat.S_IFMT(info.st_mode) == kind and info.st_uid == os.getuid() and not info.st_mode & 0o022


def touch_private(path: Path) -> None:
    """Touch the heartbeat file (mode 0600), making its directory (mode 0700) if need be; OSError when the
    directory or the file is not this user's own."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not _private(path.parent, stat.S_IFDIR):
        raise PermissionError(f"{path.parent} is not a directory of this user's own (mode 0700)")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        if not _private(path, stat.S_IFREG):
            raise PermissionError(f"{path} is not a file of this user's own")
        os.utime(fd)
    finally:
        os.close(fd)


def heartbeat_age(path: Path = HEARTBEAT_FILE) -> float | None:
    """Seconds since a worker on this machine last reached the database (its heartbeat file), or None when
    no worker of this user has written one (a file or directory someone else made is not believed)."""
    if not (_private(path.parent, stat.S_IFDIR) and _private(path, stat.S_IFREG)):
        return None
    try:
        return max(0.0, time.time() - path.stat().st_mtime)
    except OSError:
        return None


@dataclass
class _Rounds:
    """When the main loop last ran each of its periodic tasks."""

    stale_check: datetime | None = None
    upload_sweep: datetime | None = None
    mail: datetime | None = None


def _periodic(sessions: sessionmaker[Session], settings: Settings, last: _Rounds) -> None:
    """The main loop's periodic tasks, each when it is due: stale jobs, the hourly sweeps (abandoned uploads,
    live runs, passkey challenges, the live feed, old rows), emails."""
    now = utcnow()
    if last.stale_check is None or now - last.stale_check >= STALE_CHECK_EVERY:
        with sessions() as db:
            stale = jobs.requeue_stale(db, STALE_AFTER)
            if stale.requeued:
                log.warning("requeued %d job(s) whose worker was lost", stale.requeued)
            for run in db.scalars(select(Run).where(Run.id.in_(stale.failed))):
                checks.queue_check(db, run)  # a CI run's check run says the parse failed
            db.commit()
            for run_id in stale.failed_runs:
                if (run := db.get(Run, run_id)) is not None:
                    log.warning("run %s failed: %s", run.slug, run.error)
                    after_run(db, site_secrets.overlay(db, settings), run)
        last.stale_check = now
    if last.upload_sweep is None or now - last.upload_sweep >= UPLOAD_SWEEP_EVERY:
        _sweep(sessions, "uploads", remove_stale_uploads, settings.stale_upload_hours, now)
        # stalled live runs, and those closed as partial
        _sweep(sessions, "live runs", live_runs.sweep, settings, now)
        # enrolment challenges nobody used
        _sweep(sessions, "passkey challenges", passkeys.sweep_challenges, now)
        # the live feed's old events (spec 15 §4.7)
        _sweep(sessions, "live feed", _sweep_feed, now)
        _sweep(sessions, "tables", _purge_tables, now)
        last.upload_sweep = now
    if settings.mail_enabled and (last.mail is None or now - last.mail >= MAIL_EVERY):
        with sessions() as db:
            # re-checking repo access before an email needs the users' tokens, which are kept
            # under the App the first-run setup stored when the environment names none
            if sent := send_mail(db, site_secrets.overlay(db, settings)):
                log.info("sent %d notification email(s)", sent)
        last.mail = now


def _one_job(
    sessions: sessionmaker[Session], settings: Settings, store: BlobStore, in_flight: jobs.InFlight
) -> bool:
    """Claim and run one job of the main loop. Returns False when none is due. Raises Stopping when the worker
    gives the job up (it is back in the queue then)."""
    with sessions() as db:
        job = jobs.claim(
            db, [jobs.PARSE, jobs.LIVE_PARSE, jobs.GITHUB_EVENT, jobs.GITHUB_CHECK]
        ) or jobs.claim(db, [jobs.HEALTH])
        if job is None:
            return False
        claim = jobs.Claim.of(job)
        in_flight.hold(claim)
        try:
            if job.kind == jobs.PARSE:
                log.info("job %d: parsing run %s", job.id, job.run_id)
                process_job(
                    db,
                    store,
                    job,
                    max_log_bytes=settings.max_log_bytes,
                    max_run_bytes=settings.max_run_bytes,
                    settings=site_secrets.overlay(db, settings),
                )
            elif job.kind == jobs.LIVE_PARSE:
                live_parse.process_live_parse(db, settings, job)
            elif job.kind == jobs.HEALTH:
                process_health_job(db, job)
            else:
                # An App registered through /setup is stored, not in the environment (environment wins).
                process_github_job(db, site_secrets.overlay(db, settings), job)
        except Stopping:
            with contextlib.suppress(Exception):
                db.rollback()
            with sessions() as fresh:
                if jobs.release(fresh, claim):
                    log.warning("job %d was still running as the worker stopped: queued again", job.id)
            raise
        finally:
            in_flight.hold(None)
    return True


def run_worker(
    settings: Settings,
    *,
    once: bool = False,
    poll_interval: float = POLL_SECONDS,
    stop: threading.Event | None = None,
    heartbeat_file: Path | None = HEARTBEAT_FILE,
    heartbeat_every: float = HEARTBEAT_SECONDS,
    stop_grace: float = STOP_GRACE_SECONDS,
) -> int:
    """Process jobs (parse, GitHub and health) until stopped (SIGTERM/SIGINT or `stop`), or with `once` until
    the queue is empty, and the agents' jobs on a thread of their own (with `once`, after the other jobs).
    Returns the number of jobs processed.

    A database error does not end it: each round that fails is logged and tried again after a wait that
    doubles up to `MAX_BACKOFF_SECONDS` (with `once`, it is raised). The agents' thread is started again if
    it ever ends. A heartbeat thread keeps the leases of the jobs in flight and touches `heartbeat_file`
    (not with `once`). Asked to stop in the middle of a job, it lets the job finish for `stop_grace` seconds,
    then puts it back in the queue, attempt not counted, and exits."""
    from cosmos.agents.jobs import run_agents

    check_credentials(settings)
    quiet_http_clients()  # httpx logs each URL at INFO, chat webhooks' (their secret) too
    stop = stop or threading.Event()
    main = jobs.InFlight()
    agent_job = jobs.InFlight()
    giving_up = threading.Event()

    def give_up() -> None:
        if main.job_id is not None and not giving_up.is_set():
            giving_up.set()
            _thread.interrupt_main(signal.SIGINT)

    def on_signal(signum: int, frame: object) -> None:
        if giving_up.is_set():
            if main.job_id is not None:
                raise Stopping
            return
        if not stop.is_set():
            log.info("stopping: finishing the job in progress (at most %.0f s)", stop_grace)
            stop.set()
            timer = threading.Timer(stop_grace, give_up)
            timer.daemon = True
            timer.start()

    previous: dict[int, Any] = {}
    if not once and threading.current_thread() is threading.main_thread():
        for sig in (signal.SIGTERM, signal.SIGINT):
            previous[sig] = signal.signal(sig, on_signal)
    # an agent's answer posted here (a hosted agent) notifies people as one posted through the API does
    agent_notify.set_notifier(notifications.agent_notifier(settings))
    store = make_blob_store(settings)
    processed = 0
    last = _Rounds()
    failures = 0
    try:
        with (
            _sessions(settings) as sessions,
            Heartbeat(sessions, [main, agent_job], None if once else heartbeat_file, heartbeat_every),
        ):

            def start_agents() -> threading.Thread:
                thread = threading.Thread(
                    target=run_agents,
                    args=(settings, sessions, store, stop),
                    kwargs={"poll_interval": poll_interval, "in_flight": agent_job},
                    name="cosmos-agents",
                    daemon=True,
                )
                thread.start()
                return thread

            agents = None if once else start_agents()
            while not stop.is_set():
                if agents is not None and not agents.is_alive() and not stop.is_set():
                    log.error("the agents' thread ended unexpectedly; starting it again")
                    agents = start_agents()
                try:
                    _periodic(sessions, settings, last)
                    worked = _one_job(sessions, settings, store, main)
                except Stopping:
                    break
                except Exception:
                    if once:
                        raise
                    failures += 1
                    wait = min(MAX_BACKOFF_SECONDS, poll_interval * 2**failures)
                    log.exception("worker round failed (%d in a row); trying again in %.0f s", failures, wait)
                    stop.wait(wait)
                    continue
                failures = 0
                if worked:
                    processed += 1
                elif once:
                    break
                else:
                    stop.wait(poll_interval)
            if once:
                processed += run_agents(settings, sessions, store, stop, once=True)
            elif agents is not None:
                agents.join(timeout=AGENTS_JOIN_SECONDS)
                # a model call or webhook still in flight is abandoned: its job goes back to the queue now for
                # the next worker (the mention stays open), not after the lease as a lost worker's would
                if agents.is_alive() and (claim := agent_job.claim) is not None:
                    with sessions() as db:
                        if jobs.release(db, claim):
                            log.warning(
                                "agent job %d was still running as the worker stopped: queued again", claim.id
                            )
    finally:
        giving_up.set()  # a timer that fires after this must not interrupt whatever runs next
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return processed


# --- maintenance ----------------------------------------------------------------------------


def reindex(settings: Settings, slug: str | None = None) -> int:
    """Queue a re-parse of every stored run (or the run `slug`). Returns the number of runs queued."""
    with _sessions(settings) as sessions, sessions() as db:
        query = (
            select(Run).where(Run.deleted_at.is_(None), Run.project_id.in_(_live_projects())).order_by(Run.id)
        )
        if slug is not None:
            run = db.scalar(query.where(Run.slug == slug))
            if run is None:
                raise LookupError(f"run {slug} not found")
            if run.status not in REINDEXABLE:
                raise LookupError(f"run {slug} is still {run.status}")
            runs = [run]
        else:
            runs = list(db.scalars(query.where(Run.status.in_(REINDEXABLE))))
        for run in runs:
            jobs.enqueue(db, jobs.PARSE, run.id)
            if run.status == "failed":
                run.status = "queued"
        db.commit()
        return len(runs)


def recompute_health(settings: Settings, *, slug: str | None = None, project: str | None = None) -> int:
    """Recompute the health of ready runs from their rows, without re-parsing: every one, the run `slug`
    or the runs of the project `project`. Returns the number of runs."""
    with _sessions(settings) as sessions, sessions() as db:
        live = (Run.deleted_at.is_(None), Run.project_id.in_(_live_projects()))
        query = select(Run).where(*live, Run.status == "ready").order_by(Run.id)
        if slug is not None:
            query = query.where(Run.slug == slug)
            if db.scalar(select(Run.id).where(Run.slug == slug, *live)) is None:
                raise LookupError(f"run {slug} not found")
        if project is not None:
            project_id = db.scalar(
                select(Project.id).where(Project.slug == project, Project.deleted_at.is_(None))
            )
            if project_id is None:
                raise LookupError(f"project {project} not found")
            query = query.where(Run.project_id == project_id)
        ids = db.scalars(query.with_only_columns(Run.id)).all()
        for run_id in ids:
            run = db.scalar(select(Run).where(Run.id == run_id).with_for_update())
            if run is not None:
                _refresh_health(db, run)
            db.commit()
        return len(ids)


def _live_projects() -> Select[tuple[int]]:
    """The ids of the projects not deleted: a deleted project's runs disappeared with it."""
    return select(Project.id).where(Project.deleted_at.is_(None))


def purge_tables(db: Session, now: datetime) -> dict[str, int]:
    """Delete rows nothing needs any more, which would otherwise grow without end: expired web sessions,
    OAuth clients registered (anonymously) or fetched but never used, and jobs finished a month ago. Returns
    how many of each; the caller commits."""
    purged = {
        "sessions": purge_expired_sessions(db, now),
        "oauth_clients": oauth.purge_unused_clients(db, now),
        "jobs": jobs.purge_finished(db, now),
    }
    if any(purged.values()):
        log.info("purged %s", ", ".join(f"{n} {name}" for name, n in purged.items() if n))
    return purged


def remove_stale_uploads(db: Session, hours: int, now: datetime | None = None) -> int:
    """Soft-delete runs still `uploading` with nothing received for `hours`: abandoned uploads.

    Like an admin delete, they are purged with their unused blobs after DELETE_GRACE, and their share links
    are revoked. A run whose blob is streaming in right now is skipped (the PUT holds a lock on it). The
    check run of an abandoned CI upload is completed, so it does not stay "in progress" on the pull request.
    Returns the number removed.
    """
    now = now or utcnow()
    cutoff = now - timedelta(hours=hours)
    locked = db.scalars(
        select(Run.id).where(Run.deleted_at.is_(None), idle_since(cutoff)).with_for_update(skip_locked=True)
    ).all()
    stale: list[int] = []
    if locked:
        # Checked again under the lock: the select's snapshot predates it, so it misses a blob that a
        # PUT committed in between (a PUT only locks the run, so Postgres does not re-check the row).
        stale = db.scalars(
            update(Run)
            .where(Run.id.in_(locked), idle_since(cutoff))
            .values(deleted_at=now)
            .returning(Run.id)
            .execution_options(synchronize_session=False)
        ).all()
    if stale:
        revoke_run_links(db, list(stale), now)
        log.info("removed %d abandoned upload(s), idle for %d hours or more", len(stale), hours)
        for run in db.scalars(select(Run).where(Run.id.in_(stale))):
            checks.queue_check(db, run)
    db.commit()
    return len(stale)


@dataclass
class CompactResult:
    runs_compacted: int = 0
    samples_compacted: int = 0
    uploads_removed: int = 0
    runs_purged: int = 0
    projects_purged: int = 0
    blobs_deleted: int = 0
    bytes_freed: int = 0


def compact(settings: Settings, now: datetime | None = None) -> CompactResult:
    """Retention (docs/design.md):

    - ready runs older than RETENTION_DAYS that are unpinned and not on a main branch drop their message
      rows (re-parsed when a sample is opened);
    - uploads idle for STALE_UPLOAD_HOURS are soft-deleted (`remove_stale_uploads`);
    - runs and projects soft-deleted more than 30 days ago are removed (a project with all its runs,
      comments and tokens), then blobs no run and no feedback screenshot references are deleted.
    """
    now = now or utcnow()
    result = CompactResult()
    store = make_blob_store(settings)
    with _sessions(settings) as sessions, sessions() as db:
        branch = func.coalesce(Commit.branch, Run.manifest["branch"].astext, "")
        old = db.scalars(
            select(Run.id)
            .outerjoin(Commit, Commit.id == Run.commit_id)
            .where(
                Run.deleted_at.is_(None),
                Run.pinned.is_(False),
                Run.status == "ready",
                Run.created_at < now - timedelta(days=settings.retention_days),
                not_(branch.in_(MAIN_BRANCHES)),
                exists().where(Sample.run_id == Run.id, Sample.compacted.is_(False)),
            )
        ).all()
        result.samples_compacted = compact_samples(db, list(old))
        result.runs_compacted = len(old)
        db.commit()

        result.uploads_removed = remove_stale_uploads(db, settings.stale_upload_hours, now)

        purged = db.execute(delete(Run).where(Run.deleted_at < now - DELETE_GRACE).returning(Run.slug)).all()
        result.runs_purged = len(purged)
        gone = db.execute(
            delete(Project).where(Project.deleted_at < now - DELETE_GRACE).returning(Project.slug)
        ).all()
        result.projects_purged = len(gone)
        db.commit()

        orphaned = (
            delete(Blob)
            .where(
                Blob.created_at < now - ORPHAN_BLOB_GRACE,
                ~exists().where(RunFile.sha256 == Blob.sha256),
                ~exists().where(Feedback.screenshot_sha256 == Blob.sha256),
            )
            .returning(Blob.storage_key, Blob.size)
        )
        try:
            removed = db.execute(orphaned).all()
            db.commit()
        except IntegrityError:  # an upload claimed one of them meanwhile; try again next time
            db.rollback()
            removed = []
        for storage_key, size in removed:
            if storage_key:
                store.delete(storage_key)
            result.blobs_deleted += 1
            result.bytes_freed += size
    log.info("compaction: %s", result)
    return result
