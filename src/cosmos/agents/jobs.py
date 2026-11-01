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
from cosmos.models import Job, Mention
from cosmos.storage import BlobStore

log = logging.getLogger(__name__)

KINDS = (mentions.AGENT_REPLY, mentions.AGENT_WEBHOOK)
SWEEP_EVERY = timedelta(minutes=1)
"""How often open mentions past AGENT_MENTION_HOURS are expired (inbox reads expire an agent's own too)."""


class InFlight:
    """The agent job the agents' thread is running (None between jobs), so a stopping worker that cannot wait
    for it to end puts it back in the queue (`cosmos.worker.run_worker`)."""

    def __init__(self) -> None:
        self.job_id: int | None = None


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
) -> bool:
    """Run one agent job. Returns True when it is done (whatever the mention's outcome), False when it
    failed or went back to the queue because the worker is stopping."""
    stop = stop or threading.Event()
    job_id, mention_id = job.id, job.mention_id
    try:
        if mention_id is None:
            outcome = "skipped"
        elif job.kind == mentions.AGENT_REPLY:
            outcome = hosted.answer(db, settings, store, mention_id, stopping=stop.is_set, sleep=stop.wait)
        elif job.kind == mentions.AGENT_WEBHOOK:
            outcome = webhooks.deliver(db, settings, mention_id, attempt=job.attempts)
            if outcome.startswith(webhooks.RETRY):  # queued again: the thread goes on with other jobs
                after = webhooks.retry_after(job.attempts)
                jobs.fail(db, job_id, outcome, retry=True, max_attempts=webhooks.ATTEMPTS, after=after)
                return False
        else:
            jobs.fail(db, job_id, f"unknown job kind {job.kind}")
            return False
    except hosted.Stopped:
        db.rollback()
        jobs.fail(
            db, job_id, "the worker stopped; queued again", retry=True, max_attempts=jobs.MAX_ATTEMPTS + 1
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
        jobs.fail(db, job_id, f"{type(exc).__name__}: {exc}")
        return False
    log.info("agent job %d (%s, mention %s): %s", job_id, job.kind, mention_id, outcome)
    jobs.finish(db, job_id)
    return True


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
    last_sweep: datetime | None = None
    while not stop.is_set():
        now = utcnow()
        if last_sweep is None or now - last_sweep >= SWEEP_EVERY:
            try:
                with sessions() as db:
                    sweep(db, settings)
            except Exception:  # pragma: no cover - logged; the next round tries again
                log.exception("expiring mentions failed")
            last_sweep = now
        with sessions() as db:
            job = jobs.claim(db, KINDS)
            if job is None:
                if once:
                    break
                stop.wait(poll_interval)
                continue
            if in_flight is not None:
                in_flight.job_id = job.id
            try:
                # the owner's access is re-checked with the App the first-run setup stored, as the API does
                process(db, site_secrets.overlay(db, settings), store, job, stop=stop)
            finally:
                if in_flight is not None:
                    in_flight.job_id = None
            processed += 1
    return processed
