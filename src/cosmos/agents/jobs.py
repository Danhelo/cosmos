"""The worker's agent jobs: hosted replies (`agent_reply`), webhook pushes (`agent_webhook`) and expiry.

They run on their own thread of the worker (`run_agents`), so a model taking minutes to answer never holds
up parsing an upload. `cosmos worker --once` runs them after the parse jobs, until both queues are empty.
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta

from sqlalchemy.orm import Session, sessionmaker

from cosmos import jobs, site_secrets
from cosmos.agents import hosted, mentions, webhooks
from cosmos.agents.service import OPEN_STATUSES, utcnow
from cosmos.config import Settings
from cosmos.jobs import InFlight
from cosmos.models import Job, Mention
from cosmos.storage import BlobStore

log = logging.getLogger(__name__)

KINDS = (mentions.AGENT_REPLY, mentions.AGENT_WEBHOOK)
MAX_BACKOFF_SECONDS = 60.0
"""The longest the thread waits before trying again after rounds that failed (the database is down)."""
SWEEP_EVERY = timedelta(minutes=1)
"""How often open mentions past AGENT_MENTION_HOURS are expired (inbox reads expire an agent's own too)."""


def sweep(db: Session, settings: Settings) -> int:
    """Expire every overdue mention. Commits; returns how many."""
    expired = mentions.expire_overdue(db, settings)
    db.commit()
    if expired:
        log.info("expired %d mention(s) nobody answered", expired)
    return expired


def process(
    db: Session,
    settings: Settings,
    store: BlobStore,
    job: Job,
    *,
    stop: threading.Event | None = None,
    in_flight: InFlight | None = None,
) -> bool:
    """Run one agent job. Returns True when it is done (whatever the mention's outcome), False when it
    failed or went back to the queue because the worker is stopping. A hosted reply also stops between two
    model calls when the worker's heartbeat found the job's lease lost (`in_flight.lost`): the worker now
    holding the job answers the mention instead."""
    stop = stop or threading.Event()
    claim = jobs.Claim.of(job)
    job_id, mention_id = job.id, job.mention_id

    def stopping() -> bool:
        return stop.is_set() or (in_flight is not None and in_flight.lost)

    try:
        if mention_id is None:
            outcome = "skipped"
        elif job.kind == mentions.AGENT_REPLY:
            outcome = hosted.answer(db, settings, store, mention_id, stopping=stopping, sleep=stop.wait)
        elif job.kind == mentions.AGENT_WEBHOOK:
            outcome = webhooks.deliver(db, settings, mention_id, attempt=claim.attempts)
            if outcome.startswith(webhooks.RETRY):  # queued again: the thread goes on with other jobs
                after = webhooks.retry_after(claim.attempts)
                jobs.fail(db, claim, outcome, retry=True, max_attempts=webhooks.ATTEMPTS, after=after)
                return False
        else:
            jobs.fail(db, claim, f"unknown job kind {job.kind}")
            return False
    except hosted.Stopped:
        db.rollback()
        if in_flight is not None and in_flight.lost and not stop.is_set():
            log.warning("agent job %d lost its lease: left to the worker that holds it", job_id)
            return False
        jobs.fail(
            db, claim, "the worker stopped; queued again", retry=True, max_attempts=jobs.MAX_ATTEMPTS + 1
        )
        return False
    except Exception as exc:
        db.rollback()
        log.exception("agent job %d (%s, mention %s) failed", job_id, job.kind, mention_id)
        if job.kind == mentions.AGENT_REPLY and mention_id is not None:
            mention = db.get(Mention, mention_id, populate_existing=True)
            if mention is not None and mention.status in OPEN_STATUSES:
                mention.status, mention.note = "failed", f"internal error ({type(exc).__name__})"
                db.commit()
        jobs.fail(db, claim, f"{type(exc).__name__}: {exc}")
        return False
    log.info("agent job %d (%s, mention %s): %s", job_id, job.kind, mention_id, outcome)
    return jobs.finish(db, claim)


def run_agents(
    settings: Settings,
    sessions: sessionmaker[Session],
    store: BlobStore,
    stop: threading.Event,
    *,
    once: bool = False,
    poll_interval: float = 2.0,
    in_flight: InFlight | None = None,
) -> int:
    """Process agent jobs until `stop` is set (or, with `once`, until none is queued). Returns how many. The
    job being run is in `in_flight`."""
    processed = 0
    failures = 0
    last_sweep: datetime | None = None
    while not stop.is_set():
        now = utcnow()
        if last_sweep is None or now - last_sweep >= SWEEP_EVERY:
            try:
                with sessions() as db:
                    sweep(db, settings)
            except Exception:
                log.exception("expiring mentions failed")
            last_sweep = now
        try:
            with sessions() as db:
                job = jobs.claim(db, KINDS)
                if job is not None:
                    if in_flight is not None:
                        in_flight.hold(jobs.Claim.of(job))
                    try:
                        # the owner's access is re-checked with the App the first-run setup stored, as the
                        # API does
                        settings_now = site_secrets.overlay(db, settings)
                        process(db, settings_now, store, job, stop=stop, in_flight=in_flight)
                    finally:
                        if in_flight is not None:
                            in_flight.hold(None)
        except Exception:
            # the database went away (a restart, a failover): this thread must outlive it, or hosted agents
            # and webhooks stop until the worker restarts. A job claimed before the error is left running
            # and goes back to the queue when its lease runs out.
            if once:
                raise
            failures += 1
            wait = min(MAX_BACKOFF_SECONDS, poll_interval * 2**failures)
            log.exception("agent jobs: round failed (%d in a row); trying again in %.0f s", failures, wait)
            stop.wait(wait)
            continue
        failures = 0
        if job is None:
            if once:
                break
            stop.wait(poll_interval)
            continue
        processed += 1
    return processed
