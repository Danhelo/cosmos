"""Postgres-backed job queue.

`enqueue` joins the caller's transaction (commit it yourself, so the job appears atomically with the
change that caused it). `claim`, `finish`, `fail`, `release` and `requeue_stale` commit, because queue state
transitions must be durable and must release row locks immediately.

A worker holds the job it claimed by its `Claim` (the job's id, its attempt number and when it was claimed).
`heartbeat`, `finish`, `fail` and `release` act only while the job is still `running` under that claim, so a
worker that lost its lease (its job was requeued by `requeue_stale` and maybe claimed again) can neither
extend nor complete the job the next worker now holds.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.orm import Session

from cosmos.models import Job, Run

PARSE = "parse"
HEALTH = "health"
"""Recompute a run's health from its rows (the project's rules changed); no re-parse."""
GITHUB_EVENT = "github_event"
"""Handle the GitHub App webhook deliveries waiting (`cosmos.github_app.webhooks`)."""
GITHUB_CHECK = "github_check"
"""Bring a CI run's check run and PR comment up to date (`cosmos.github_app.checks`)."""
LIVE_PARSE = "live_parse"
"""The provisional parse of the samples of a live run that changed (`cosmos.live_parse`), queued debounced by
`cosmos.live_runs.queue_parse`."""
FINISHED_KEPT = timedelta(days=30)
"""How long a done or failed job's row is kept (for looking into a failure) before the worker deletes it."""
MAX_ATTEMPTS = 3
LEASE = timedelta(minutes=2)
"""A running job whose worker has not touched it (`heartbeat`) for this long lost its worker (`requeue_stale`);
the worker touches its jobs every `cosmos.worker.HEARTBEAT_SECONDS`."""
LOST_PARSE_ATTEMPTS = 2
"""A parse job whose worker was lost this many times fails (`requeue_stale`): a run that kills its worker
twice (out of memory, most likely) would do so every time."""
OLD_STALE_AFTER = timedelta(minutes=30)
"""The same, for a job with no heartbeat (claimed by a worker of a version without them): after it started."""
RETRY_AFTER = timedelta(seconds=30)
"""A retried job waits this long after its first attempt, ten times as long after each later one (`fail`)."""


@dataclass(frozen=True)
class Claim:
    """A worker's hold on the job it claimed: the job, its attempt number and when it was claimed, read once
    when it was claimed (the row may change under the worker later)."""

    id: int
    attempts: int
    started_at: datetime

    @classmethod
    def of(cls, job: Job) -> Claim:
        """The claim of a job `claim` just returned (call it before anything else reloads the row)."""
        return cls(job.id, job.attempts, job.started_at)


def _held(claim: Claim) -> tuple:
    """The condition that the job is still running under `claim`. The attempt number alone is not enough:
    `release` gives the attempt back, so the next claim has the same one, but never the same claim time."""
    return (
        Job.id == claim.id,
        Job.status == "running",
        Job.attempts == claim.attempts,
        Job.started_at == claim.started_at,
    )


class InFlight:
    """The job a worker thread is running (None between jobs): its heartbeat keeps the job's lease, and a
    stopping worker that cannot wait for it to end puts it back in the queue (`cosmos.worker.run_worker`).
    `lost` turns true when a heartbeat found the job no longer held under its claim (the lease ran out and
    the job was requeued): the thread then stops what it can of the job's side effects."""

    def __init__(self) -> None:
        self.claim: Claim | None = None
        self.lost = False

    @property
    def job_id(self) -> int | None:
        return None if self.claim is None else self.claim.id

    def hold(self, claim: Claim | None) -> None:
        self.claim, self.lost = claim, False


def enqueue(db: Session, kind: str, run_id: int | None = None, *, mention_id: int | None = None) -> Job:
    """Queue a job (about a run, or an agent mention), reusing an identical job that is still queued."""
    same_run = Job.run_id.is_(None) if run_id is None else Job.run_id == run_id
    same_mention = Job.mention_id.is_(None) if mention_id is None else Job.mention_id == mention_id
    existing = db.scalar(
        select(Job).where(Job.kind == kind, same_run, same_mention, Job.status == "queued").limit(1)
    )
    if existing is not None:
        return existing
    job = Job(kind=kind, run_id=run_id, mention_id=mention_id, status="queued", attempts=0)
    db.add(job)
    db.flush()
    return job


def in_flight(db: Session, kind: str, run_id: int) -> bool:
    """Whether a job of `kind` for the run is queued or running."""
    return (
        db.scalar(
            select(Job.id)
            .where(Job.kind == kind, Job.run_id == run_id, Job.status.in_(("queued", "running")))
            .limit(1)
        )
        is not None
    )


def claim(db: Session, kinds: Sequence[str] | None = None) -> Job | None:
    """Atomically take the oldest queued job that is due (FOR UPDATE SKIP LOCKED) and mark it running."""
    due = or_(Job.run_after.is_(None), Job.run_after <= func.now())
    candidate = select(Job.id).where(Job.status == "queued", due).order_by(Job.id).limit(1)
    if kinds:
        candidate = candidate.where(Job.kind.in_(kinds))
    candidate = candidate.with_for_update(skip_locked=True).scalar_subquery()
    job = db.scalar(
        update(Job)
        .where(Job.id == candidate)
        .values(
            status="running",
            started_at=func.now(),
            heartbeat_at=func.now(),
            finished_at=None,
            attempts=Job.attempts + 1,
        )
        .returning(Job)
        .execution_options(synchronize_session=False, populate_existing=True)
    )
    db.commit()
    return job


def heartbeat(db: Session, claims: Sequence[Claim]) -> set[int]:
    """Show that this worker is still running these jobs: only those still `running` under the claim. Commits;
    returns the ids of the jobs it touched (a claim missing from them lost its lease)."""
    touched: set[int] = set()
    for claim in claims:
        touched.update(
            db.scalars(
                update(Job)
                .where(*_held(claim))
                .values(heartbeat_at=func.now())
                .returning(Job.id)
                .execution_options(synchronize_session=False)
            ).all()
        )
    db.commit()
    return touched


def finish(db: Session, claim: Claim, *, commit: bool = True) -> bool:
    """Mark the job done, if it is still held under `claim`; returns whether it was. With `commit=False` it
    joins the caller's transaction (which then commits the job's result and its end together)."""
    done = db.execute(
        update(Job)
        .where(*_held(claim))
        .values(status="done", error=None, finished_at=func.now(), heartbeat_at=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    if commit:
        db.commit()
    return bool(done)


def fail(
    db: Session,
    claim: Claim,
    error: str,
    *,
    retry: bool = False,
    max_attempts: int = MAX_ATTEMPTS,
    after: timedelta | None = None,
) -> bool | None:
    """Record a failure. With `retry`, requeue while attempts < max_attempts, due RETRY_AFTER after the first
    attempt and ten times as long after each later one (or `after` from now), so a service that does not
    answer for a moment does not use them all up at once. Returns True if requeued, False if failed, and None
    (changing nothing) when the job is no longer held under `claim`."""
    requeue = retry and claim.attempts < max_attempts
    values: dict = {
        "status": "queued" if requeue else "failed",
        "error": error[:10_000],
        "heartbeat_at": None,
    }
    if requeue:
        values["finished_at"] = None
        values["run_after"] = func.now() + (
            after if after is not None else RETRY_AFTER * 10 ** max(claim.attempts - 1, 0)
        )
    else:
        values["finished_at"] = func.now()
    changed = db.execute(
        update(Job).where(*_held(claim)).values(**values).execution_options(synchronize_session=False)
    ).rowcount
    db.commit()
    return requeue if changed else None


def release(db: Session, claim: Claim) -> bool:
    """Put back in the queue, due at once, a job its worker is leaving unfinished because it is stopping (a
    deploy), without counting the attempt, so the next worker takes it up rather than `requeue_stale` half an
    hour later. Only a job still held under `claim`; returns whether it was."""
    released = db.execute(
        update(Job)
        .where(*_held(claim))
        .values(
            status="queued", run_after=None, heartbeat_at=None, attempts=func.greatest(Job.attempts - 1, 0)
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    db.commit()
    return bool(released)


@dataclass
class Stale:
    """What `requeue_stale` did."""

    requeued: int = 0
    """Jobs put back in the queue."""
    failed_runs: list[int] = field(default_factory=list)
    """Runs that failed for the first time because their job kept killing its worker (to announce)."""
    failed: list[int] = field(default_factory=list)
    """Every run it failed, announced or not (a CI run's check run is completed)."""


def requeue_stale(
    db: Session,
    older_than: timedelta = OLD_STALE_AFTER,
    *,
    lease: timedelta = LEASE,
    max_attempts: int = MAX_ATTEMPTS,
) -> Stale:
    """Put `running` jobs whose worker vanished back in the queue: their heartbeat is older than `lease`, or,
    for a job without one (a worker of an older version), it started before `older_than`. A heartbeat older
    than the claim (left from an earlier attempt, when a worker of an older version, which never clears it,
    requeued or claimed the job) counts as none. Requeued jobs have their heartbeat cleared.

    A job that already used `max_attempts` (a parse job: `LOST_PARSE_ATTEMPTS`) probably killed its worker
    (e.g. out of memory on a huge run) and would do so forever: it fails instead, and so does its run (for a parse job) unless the run
    is `ready` (a reindex that died leaves the previous rows in place). Such a run is in `failed_runs`, to be
    announced, by the rule `cosmos.worker.process_job` uses for the runs it fails: a run without an error yet,
    or a job that was retried (its earlier attempts' error was never announced).
    """
    no_heartbeat = or_(Job.heartbeat_at.is_(None), Job.heartbeat_at < Job.started_at)
    lost = or_(
        and_(Job.heartbeat_at >= Job.started_at, Job.heartbeat_at < func.now() - lease),
        and_(no_heartbeat, Job.started_at < func.now() - older_than),
    )
    stale = (Job.status == "running", lost)
    gave_up = or_(
        Job.attempts >= max_attempts,
        and_(Job.kind == PARSE, Job.attempts >= min(LOST_PARSE_ATTEMPTS, max_attempts)),
    )
    dead = db.execute(
        update(Job)
        .where(*stale, gave_up)
        .values(
            status="failed",
            finished_at=func.now(),
            heartbeat_at=None,
            error=func.concat(
                "the worker died while processing this job (",
                Job.attempts,
                " attempts); a run this large may need more memory than the worker has",
            ),
        )
        .returning(Job.kind, Job.run_id, Job.error, Job.attempts)
        .execution_options(synchronize_session=False)
    ).all()
    result = Stale()
    for kind, run_id, error, attempts in dead:
        run = db.get(Run, run_id) if run_id is not None and kind == PARSE else None
        if run is None:
            continue
        if run.status == "ready":
            run.summary = {**(run.summary or {}), "reindex_error": error}
            continue
        if run.deleted_at is None and (run.error is None or attempts > 1):
            result.failed_runs.append(run.id)
        result.failed.append(run.id)
        run.status, run.error = "failed", error
    requeued = db.execute(
        update(Job)
        .where(*stale)
        .values(status="queued", heartbeat_at=None)
        .execution_options(synchronize_session=False)
    )
    db.commit()
    result.requeued = requeued.rowcount or 0
    return result


def purge_finished(db: Session, now: datetime) -> int:
    """Delete jobs that finished (done or failed) more than FINISHED_KEPT ago; returns how many."""
    result = db.execute(
        delete(Job).where(Job.status.in_(("done", "failed")), Job.finished_at < now - FINISHED_KEPT)
    )
    return result.rowcount or 0
