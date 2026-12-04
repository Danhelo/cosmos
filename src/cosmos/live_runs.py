"""Live runs (docs/specs/21-live-runs.md): a run cosmos knows about before its files are uploaded.

A live run is opened by an uploader (`POST /api/live-runs`) and is `running` until the upload of its files
adopts it (`manifest.live_run`, `adopt`), which moves it on to `uploading` and from there as any upload; or
until the worker's hourly `sweep` closes it as partial. Its sender (the Inspect plugin) authenticates with the
run key the opening returned: `cosk_<prefix8>_<secret32>`, stored hashed, valid for that one run only, and
dead 24 hours after the run ends (`end`, adoption, or closed as partial). The key is never logged or shown
again.

The events a sender posts are stored as received, one row per `(sample, seq)`, and count toward the project's
quota while they exist. The final parse of the run deletes them (`forget_events`). Members only: share links,
agents and MCP clients do not see a live run until it is ready (`cosmos.projects.Caller.hides`).

One seam for a later package: `announce` (the live stream of spec 15); until it is filled in, pages poll.
`batch_stored` queues the provisional parse of spec 21 §5.1 (`queue_parse`, run by `cosmos.live_parse`).
"""

from __future__ import annotations

import hmac
import logging
import secrets
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import HTTPException
from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.orm import Session

from cosmos import jobs
from cosmos.auth import TOKEN_ALPHABET, hash_token, utcnow
from cosmos.config import Settings
from cosmos.github_app.installations import ci_link, repo_ci
from cosmos.health import refresh_run_health
from cosmos.models import Job, LiveEval, LiveSample, Project, Run, RunEvent, RunKey, Sample, User
from cosmos.projects import Caller, has_role, project_roles

log = logging.getLogger(__name__)

KEY_PREFIX = "cosk_"
KEY_LIFETIME = timedelta(hours=24)
"""How long a run key keeps working after its run ends."""
PARTIAL_WARNING = "partial: this run did not finish uploading"
"""The run-level warning (and so the health notice) of a run closed as partial."""

LiveKind = Literal["run_live", "sample_live"]


# --- seams ------------------------------------------------------------------------------------


def announce(
    db: Session,
    kind: LiveKind,
    *,
    run: Run,
    sample: Sample | LiveSample | None = None,
    data: dict[str, Any] | None = None,
) -> None:
    """Tell open pages that a live run or one of its samples changed (spec 21 §3.3: `run_live` with the run's
    status and counts, `sample_live` with ids and counts only, never transcript text).

    Does nothing yet: it will call the live feed's `cosmos.live.emit` (spec 15 §4.7) when the live pages
    (21-D) register their kinds and their readers. Until then the pages poll."""


def batch_stored(db: Session, settings: Settings, live_sample: LiveSample) -> None:
    """Called after a batch of `live_sample`'s events is stored (and before the request commits): queues the
    provisional parse of its run (`queue_parse`)."""
    queue_parse(db, settings, live_sample.run_id)


def parse_again(db: Session, live_sample_id: int, seq: Any) -> None:
    """The live sample's next provisional parse reads it again from `seq` (an int, or a column such as
    `LiveSample.last_seq`): its `parsed_seq` is lowered below `seq` when it is not already. For events stored
    below what the last parse read (a retried batch that arrives late) and for a sample that ended (its last
    parse reads its scores and output). Done in SQL, on the row as it is now, so that a parse committing
    meanwhile cannot raise it back (`cosmos.live_parse.parse_one` holds the same row lock)."""
    db.execute(
        update(LiveSample)
        .where(LiveSample.id == live_sample_id, LiveSample.parsed_seq >= seq)
        .values(parsed_seq=seq - 1)
        .execution_options(synchronize_session=False)
    )


def parse_logs_again(db: Session, run_id: int, eval_paths: Iterable[str]) -> int:
    """Every live sample of the run's logs at `eval_paths` that has events is read again by the next
    provisional parse (`parse_again` from its `last_seq`): their names or header changed. So is every live
    sample of the run whose place depends on another log's names or header (`load.load_sample`): one that
    holds no row (another log's sample of its names is shown instead, and may have left those names now) and
    one shown under its log's path (`<condition> (<eval_path>)`) until a header told it from the sample that
    had its names. Two statements; returns how many were marked. The caller queues the parse."""
    paths = list(eval_paths)
    if not paths:
        return 0
    parsed = (
        LiveSample.run_id == run_id,
        LiveSample.last_seq > 0,
        LiveSample.parsed_seq >= LiveSample.last_seq,
    )
    again = {"parsed_seq": LiveSample.last_seq - 1}
    marked = db.execute(
        update(LiveSample)
        .where(*parsed, LiveSample.eval_path.in_(paths))
        .values(again)
        .execution_options(synchronize_session=False)
    ).rowcount
    under_its_path = exists().where(
        Sample.id == LiveSample.sample_fk,
        func.right(Sample.condition, func.length(LiveSample.eval_path) + 3)
        == func.concat(" (", LiveSample.eval_path, ")"),
    )
    return (
        marked
        + db.execute(
            update(LiveSample)
            .where(*parsed, or_(LiveSample.sample_fk.is_(None), under_its_path))
            .values(again)
            .execution_options(synchronize_session=False)
        ).rowcount
    )


def queue_parse(db: Session, settings: Settings, run_id: int, now: datetime | None = None) -> None:
    """Queue the provisional parse of the run's samples that changed (spec 21 §5.1: a `live_parse` job), at
    most one every LIVE_PARSE_SECONDS. Joins the caller's transaction.

    A `live_parse` job of the run that is still queued takes this change in too: it is locked here until the
    caller commits, and the worker claims with SKIP LOCKED, so it cannot start before the change is visible.
    Otherwise a new job is queued, due LIVE_PARSE_SECONDS after the last one started (or at once), so a parse
    that is running while events arrive is always followed by another: the tail is never left unparsed."""
    queued = db.scalar(
        select(Job.id)
        .where(Job.kind == jobs.LIVE_PARSE, Job.run_id == run_id, Job.status == "queued")
        .limit(1)
        .with_for_update()
    )
    if queued is not None:
        return
    now = now or utcnow()
    last = db.scalar(
        select(func.max(Job.started_at)).where(Job.kind == jobs.LIVE_PARSE, Job.run_id == run_id)
    )
    due = last + timedelta(seconds=settings.live_parse_seconds) if last is not None else None
    db.add(
        Job(
            kind=jobs.LIVE_PARSE,
            run_id=run_id,
            status="queued",
            attempts=0,
            run_after=due if due is not None and due > now else None,
        )
    )
    db.flush()


# --- run keys ---------------------------------------------------------------------------------


def _random(n: int) -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(n))


def create_run_key(db: Session, run: Run) -> str:
    """A new key for `run`; returns the plaintext, which is shown once and never stored."""
    while True:
        prefix = _random(8)
        if db.scalar(select(RunKey.id).where(RunKey.prefix == prefix)) is None:
            break
    plaintext = f"{KEY_PREFIX}{prefix}_{_random(32)}"
    db.add(RunKey(run_id=run.id, prefix=prefix, key_hash=hash_token(plaintext)))
    db.flush()
    return plaintext


def lookup_run_key(db: Session, token: str, now: datetime | None = None) -> RunKey | None:
    """The key `token` is, while it works (not expired), else None."""
    parts = token.split("_")
    if len(parts) != 3 or f"{parts[0]}_" != KEY_PREFIX or len(parts[1]) != 8:
        return None
    row = db.scalar(select(RunKey).where(RunKey.prefix == parts[1]))
    if row is None or not hmac.compare_digest(row.key_hash, hash_token(token)):
        return None
    if row.expires_at is not None and row.expires_at <= (now or utcnow()):
        return None
    return row


def expire_keys(db: Session, run_id: int, now: datetime | None = None) -> None:
    """The run ended: its keys stop working KEY_LIFETIME from now (a key that expires sooner keeps its time)."""
    until = (now or utcnow()) + KEY_LIFETIME
    db.execute(
        update(RunKey)
        .where(RunKey.run_id == run_id, (RunKey.expires_at.is_(None)) | (RunKey.expires_at > until))
        .values(expires_at=until)
    )


def opener_may_upload(db: Session, settings: Settings, run: Run) -> bool:
    """Whether the person (or CI link) that opened `run` could still upload to its project: the project is
    live, the user is not disabled, and they are an uploader there (a CI run: its repository's link is still
    active, in that project, and takes uploads). A run key is worth no more than its opener's access."""
    project = db.get(Project, run.project_id)
    user = db.get(User, run.uploader_id) if run.uploader_id is not None else None
    if project is None or project.deleted_at is not None or user is None or user.disabled:
        return False
    source = run.source or {}
    if source.get("via") == "ci":
        repository_id = source.get("repository_id")
        link = ci_link(db, repository_id) if isinstance(repository_id, int) else None
        return link is not None and link.project_id == run.project_id and repo_ci(link).upload
    opened = project_roles(db, settings, user).get(run.project_id)
    return opened is not None and has_role(opened.role, "uploader")


# --- state ------------------------------------------------------------------------------------


def set_live(run: Run, **fields: Any) -> None:
    """Change keys of `runs.live` (a new dict, so the change is saved)."""
    run.live = {**(run.live or {}), **fields}


def iso(when: datetime) -> str:
    return when.isoformat()


def counts(db: Session, run: Run) -> dict[str, int]:
    """`{total, running, done, error, dropped}`: the samples the sender announced, by state. `total` is
    `samples_total` when the sender gave it (the samples not started yet included), else the announced ones."""
    rows = dict(
        db.execute(
            select(LiveSample.state, func.count())
            .where(LiveSample.run_id == run.id)
            .group_by(LiveSample.state)
        ).all()
    )
    announced = sum(rows.values())
    total = (run.live or {}).get("samples_total")
    return {
        "total": total if isinstance(total, int) and total >= announced else announced,
        **{state: int(rows.get(state, 0)) for state in ("running", "done", "error", "dropped")},
    }


def refresh_counts(db: Session, run: Run) -> None:
    db.flush()
    set_live(run, counts=counts(db, run))


def adopt(db: Session, caller: Caller, project: Project, slug: str) -> Run:
    """The live run `slug` an upload continues (`manifest.live_run`), locked: a `running` run of the upload's
    project that the caller opened. Anything else is refused, so nobody attaches files to another person's
    live run (spec 21 §6)."""
    run = db.scalar(select(Run).where(Run.slug == slug, Run.deleted_at.is_(None)).with_for_update())
    if run is None or not caller.can(run.project_id):
        raise HTTPException(404, f"manifest.live_run: live run {slug} not found")
    if run.project_id != project.id:
        raise HTTPException(
            422, f"manifest.live_run: run {slug} is in another project than this upload ({project.slug})"
        )
    if run.uploader_id != caller.user.id:
        raise HTTPException(403, f"manifest.live_run: run {slug} was opened by someone else")
    if run.status != "running":
        raise HTTPException(409, f"manifest.live_run: run {slug} is {run.status}, not a running live run")
    return run


def mark_adopted(db: Session, run: Run, now: datetime | None = None) -> None:
    """An upload took the live run over: it is `uploading`, its stream is off and its key dies in 24 hours."""
    now = now or utcnow()
    run.status = "uploading"
    set_live(run, stream="off", ended_at=(run.live or {}).get("ended_at") or iso(now))
    expire_keys(db, run.id, now)
    announce(db, "run_live", run=run)


def forget_events(db: Session, run: Run) -> None:
    """The run's final parse committed: its stored events, live samples and log headers go, and its samples
    are no longer provisional (spec 21 §5.2). Joins the caller's transaction."""
    db.execute(delete(LiveSample).where(LiveSample.run_id == run.id))
    db.execute(delete(LiveEval).where(LiveEval.run_id == run.id))
    db.execute(update(Sample).where(Sample.run_id == run.id).values(live_state=None))
    db.execute(delete(Job).where(Job.kind == jobs.LIVE_PARSE, Job.run_id == run.id, Job.status != "running"))


# --- the worker's sweep -----------------------------------------------------------------------


def _last_activity(run: Run) -> datetime | None:
    live = run.live or {}
    times = [live.get(key) for key in ("last_event_at", "ended_at", "opened_at")]
    found = [datetime.fromisoformat(t) for t in times if isinstance(t, str)]
    return max(found) if found else None


def stream_now(run: Run, settings: Settings, now: datetime | None = None) -> Any:
    """`live.stream` as it is now: `stalled` for a `running` run quiet for LIVE_STALL_MINUTES (no batch, sample
    or end) as soon as it is, whether or not the hourly `sweep` has stored it yet; else what is stored."""
    stream = (run.live or {}).get("stream")
    if run.status != "running" or stream != "on":
        return stream
    last = _last_activity(run)
    quiet = last is not None and (now or utcnow()) - last >= timedelta(minutes=settings.live_stall_minutes)
    return "stalled" if quiet else stream


def close_partial(db: Session, run: Run, now: datetime | None = None) -> None:
    """Close a stalled live run that no upload adopted: `ready` and `partial`, with a health notice; what
    arrived is kept. Its events are deleted unless it is pinned (`drop_kept_events` does it once unpinned)."""
    now = now or utcnow()
    run.status = "ready"
    run.partial = True
    run.ready_at = run.ready_at or now
    set_live(run, stream="off")
    summary = run.summary or {}
    kept = summary.get("warnings") or []
    warnings = [*kept, PARTIAL_WARNING]
    # `warning_count` counts every warning (the list keeps the first few), and the API reads it first
    count = summary.get("warning_count")
    count = (count if isinstance(count, int) else len(kept)) + 1
    run.summary = {**summary, "warnings": warnings, "warning_count": count}
    refresh_run_health(db, run, warnings=warnings)
    expire_keys(db, run.id, now)
    if not run.pinned:
        _delete_events(db, run.id)
    from cosmos.agents.mentions import release_held  # the agents import much of the server

    release_held(db, run)  # mentions held while it was live (R15) go out now
    announce(db, "run_live", run=run)


def _delete_events(db: Session, run_id: int) -> None:
    db.execute(
        delete(RunEvent).where(
            RunEvent.live_sample_id.in_(select(LiveSample.id).where(LiveSample.run_id == run_id))
        )
    )
    db.execute(update(LiveSample).where(LiveSample.run_id == run_id).values(bytes=0, unzipped_bytes=0))


@contextmanager
def _isolated(db: Session, doing: str, run: str | int) -> Iterator[None]:
    """One run's part of the sweep, in a savepoint: an exception rolls back that run's changes only and is
    logged by its type (a database error's message holds its parameters, which may be a sender's data)."""
    try:
        with db.begin_nested():
            yield
    except Exception as exc:  # noqa: BLE001 - one bad run never stops the sweep
        log.error("live sweep: %s run %s failed (%s)", doing, run, type(exc).__name__)


def sweep(db: Session, settings: Settings, now: datetime | None = None) -> dict[str, int]:
    """The worker's hourly pass over live runs (spec 21 §5.3), committed:

    - a `running` run quiet for LIVE_STALL_MINUTES (no batch, sample or end) has `stream: stalled` stored
      (the API shows it stalled from that moment on, `stream_now`);
    - a stalled run quiet for LIVE_KEEP_DAYS is closed as partial (`close_partial`);
    - a partial run that is no longer pinned loses the events it kept while it was;
    - an adopted run whose parse failed loses its events LIVE_KEEP_DAYS after its last activity (its files
      are the record; until then a reindex can still use them).

    Runs another request holds (a batch, an adoption) are skipped until the next pass. Each run is changed in
    a savepoint of its own: one that raises is rolled back alone, logged, and tried again at the next pass,
    and the others go on. Returns the counts."""
    now = now or utcnow()
    stall_after = timedelta(minutes=settings.live_stall_minutes)
    keep_for = timedelta(days=settings.live_keep_days)
    done = {"stalled": 0, "closed": 0, "events_dropped": 0}
    running = db.scalars(
        select(Run)
        .where(Run.status == "running", Run.deleted_at.is_(None))
        .order_by(Run.id)
        .with_for_update(skip_locked=True)
    ).all()
    for run in running:
        last = _last_activity(run)
        if last is None or now - last < stall_after:
            continue
        with _isolated(db, "closing", run.slug):
            if now - last >= stall_after + keep_for:
                close_partial(db, run, now)
                done["closed"] += 1
                log.info(
                    "live run %s closed as partial: no upload for %d days", run.slug, settings.live_keep_days
                )
            elif (run.live or {}).get("stream") != "stalled":
                set_live(run, stream="stalled")
                announce(db, "run_live", run=run)
                done["stalled"] += 1
    kept = select(LiveSample.id).join(RunEvent, RunEvent.live_sample_id == LiveSample.id)
    unpinned = db.scalars(
        select(Run.id).where(
            Run.partial.is_(True),
            Run.status == "ready",
            Run.pinned.is_(False),
            exists(kept.where(LiveSample.run_id == Run.id)),
        )
    ).all()
    for run_id in unpinned:
        with _isolated(db, "dropping the kept events of", run_id):
            _delete_events(db, run_id)
            done["events_dropped"] += 1
    failed = db.scalars(
        select(Run).where(
            Run.status == "failed",
            Run.live.is_not(None),
            Run.deleted_at.is_(None),
            exists(kept.where(LiveSample.run_id == Run.id)),
        )
    ).all()
    for run in failed:
        last = _last_activity(run)
        if last is None or now - last >= keep_for:
            with _isolated(db, "dropping the events of", run.slug):
                _delete_events(db, run.id)
                done["events_dropped"] += 1
    db.commit()
    return done
