"""Webhook pushes: an agent with `settings.webhook_url` hears of each new mention without polling.

The worker POSTs `{"event": "mention", "mention_id": ..., "agent": ..., "project": ...}` to the URL, signed
with the agent's webhook secret (shown once when it is made): `X-Cosmos-Signature: sha256=<hex HMAC-SHA256
of the raw body>`. Each attempt ends within 10 seconds however slowly the receiver answers, and only its
status is read, never its body. A failed attempt (a network error, a timeout or any status but 2xx) is
retried 3 times, after 2, 10 and 30 seconds: each retry is the job queued again (`run_after`), never a pause
on the worker's agents thread, so a receiver that keeps failing holds up no other agent's job. The push only
says that something is waiting: the agent then reads its inbox with its token, so a forged or replayed push
gains nothing.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
from datetime import timedelta

import httpx
from sqlalchemy.orm import Session

from cosmos.agents.mentions import held_run
from cosmos.agents.service import OPEN_STATUSES, agent_settings, decrypt, https_problem, outbound_client
from cosmos.config import Settings
from cosmos.models import Mention

log = logging.getLogger(__name__)

SIGNATURE_HEADER = "X-Cosmos-Signature"
RETRY_AFTER = (2.0, 10.0, 30.0)
"""Seconds before each retry: 3 retries after the first attempt."""
ATTEMPTS = 1 + len(RETRY_AFTER)
RETRY = "retry: "
"""How `deliver` says that an attempt failed and the job should run again (`retry_after`)."""
TIMEOUT = 10.0
"""Seconds one attempt may take in all."""


def sign(secret: str, body: bytes) -> str:
    """The `X-Cosmos-Signature` value of `body`."""
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def verify(secret: str, body: bytes, header: str | None) -> bool:
    """Whether `header` is the signature of `body` (what a receiver checks; constant time)."""
    return header is not None and hmac.compare_digest(sign(secret, body), header)


def retry_after(attempt: int) -> timedelta:
    """How long after its failed `attempt` (1, 2, ...) a push is tried again."""
    return timedelta(seconds=RETRY_AFTER[min(attempt, len(RETRY_AFTER)) - 1])


def deliver(db: Session, settings: Settings, mention_id: int, *, attempt: int = 1) -> str:
    """Push the mention to its agent's webhook, once (this is its `attempt`-th try). Returns what happened:
    `sent`, `skipped` (no webhook, or the mention was already finished), `retry: <why>` (this attempt failed
    and another is due after `retry_after(attempt)`) or `failed: <why>` (the last attempt failed, or the URL
    cannot be used)."""
    mention = db.get(Mention, mention_id)
    if mention is None or mention.status not in OPEN_STATUSES:
        return "skipped"
    if held_run(db, mention.comment) is not None:
        return "skipped"  # a live run agents do not see yet: queued again when it is ready (R15)
    agent = mention.agent
    url = agent_settings(agent).webhook_url
    secret = decrypt(settings, agent.webhook_secret_enc)
    if agent.disabled_at is not None or not url or not secret:
        return "skipped"
    if problem := https_problem(settings, url):  # stored before AGENT_PRIVATE_URLS was turned off
        log.warning("webhook of @%s: mention %d not delivered: %s", agent.handle, mention_id, problem)
        return f"failed: {problem}"
    body = json.dumps(
        {"event": "mention", "mention_id": mention.id, "agent": agent.handle, "project": agent.project.slug},
        separators=(",", ":"),
    ).encode()
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "cosmos-webhook",
        "X-Cosmos-Event": "mention",
        SIGNATURE_HEADER: sign(secret, body),
    }
    handle = agent.handle
    db.commit()  # no transaction stays open across the network call
    try:
        with (
            outbound_client(settings, TIMEOUT, deadline=time.monotonic() + TIMEOUT) as client,
            client.stream("POST", url, content=body, headers=headers) as response,
        ):
            status = response.status_code  # the body is never read
    except httpx.HTTPError as exc:
        why = type(exc).__name__
    else:
        if 200 <= status < 300:
            log.info("webhook of @%s: mention %d sent", handle, mention_id)
            return "sent"
        why = f"HTTP {status}"
    if attempt < ATTEMPTS:
        log.info("webhook of @%s: attempt %d for mention %d failed: %s", handle, attempt, mention_id, why)
        return RETRY + why
    log.warning("webhook of @%s: mention %d not delivered: %s", handle, mention_id, why)
    return f"failed: {why}"
