"""Webhook pushes: an agent with `settings.webhook_url` hears of each new mention without polling.

The worker POSTs `{"event": "mention", "mention_id": ..., "agent": ..., "project": ...}` to the URL, signed
with the agent's webhook secret (shown once when it is made): `X-Cosmos-Signature: sha256=<hex HMAC-SHA256
of the raw body>`. Each attempt ends within 10 seconds however slowly the receiver answers, and only its
status is read, never its body. A failed delivery (a network error, a timeout or any status but 2xx) is
retried 3 times, after 2, 10 and 30 seconds. The push only says that something is waiting: the agent then
reads its inbox with its token, so a forged or replayed push gains nothing.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable

import httpx
from sqlalchemy.orm import Session

from cosmos.agents.service import OPEN_STATUSES, agent_settings, decrypt, https_problem, outbound_client
from cosmos.config import Settings
from cosmos.models import Mention

log = logging.getLogger(__name__)

SIGNATURE_HEADER = "X-Cosmos-Signature"
RETRY_AFTER = (2.0, 10.0, 30.0)
"""Seconds before each retry: 3 retries after the first attempt."""
TIMEOUT = 10.0
"""Seconds one attempt may take in all."""


def sign(secret: str, body: bytes) -> str:
    """The `X-Cosmos-Signature` value of `body`."""
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def verify(secret: str, body: bytes, header: str | None) -> bool:
    """Whether `header` is the signature of `body` (what a receiver checks; constant time)."""
    return header is not None and hmac.compare_digest(sign(secret, body), header)


def deliver(
    db: Session,
    settings: Settings,
    mention_id: int,
    *,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """Push the mention to its agent's webhook. Returns what happened: `sent`, `skipped` (no webhook, or the
    mention was already finished) or `failed: <why>` (after the retries)."""
    mention = db.get(Mention, mention_id)
    if mention is None or mention.status not in OPEN_STATUSES:
        return "skipped"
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
    db.commit()  # no transaction stays open across the network calls
    why = ""
    for attempt, pause in enumerate((0.0, *RETRY_AFTER)):
        if pause:
            sleep(pause)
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
        log.info("webhook of @%s: attempt %d for mention %d failed: %s", handle, attempt + 1, mention_id, why)
    log.warning("webhook of @%s: mention %d not delivered: %s", handle, mention_id, why)
    return f"failed: {why}"
