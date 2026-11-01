"""Telling people about mentions: one pluggable function (the seam to spec 08's notifications).

A person is notified when a comment @-mentions them (`mention`, by a person or an agent) and when an agent
answers a mention they wrote (`agent_reply`). Spec 08 owns the notifications table and the header bell
(`cosmos.notifications`); this module only calls the notifier it is given. Until one is set, `notify` does
nothing (it logs at debug level).

`create_app` and `run_worker` install spec 08's at startup:

    set_notifier(notifications.agent_notifier(settings))

which records a `mention` as a `mention` and an `agent_reply` as a `reply` (with `mention_id`).

The notifier runs inside the transaction that posts the comment, before the commit, so a notification row is
stored with the comment or not at all. It must not commit or roll back. An exception in it is logged and
swallowed: a broken notifier never stops a comment.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy.orm import Session

log = logging.getLogger(__name__)

NotificationKind = Literal["mention", "agent_reply"]


@dataclass(frozen=True)
class Notification:
    """One thing to tell one person."""

    kind: NotificationKind
    """`mention`: a comment @-mentions them; `agent_reply`: an agent answered a mention they wrote."""
    user_id: int
    """Who is told."""
    project_id: int
    comment_id: int
    """The comment that mentions them, or the agent's reply."""
    actor: dict[str, Any]
    """Who did it: {"kind": "user", "login"} or {"kind": "agent", "handle", "owner"}."""
    text: str
    """One line for a list: "@codex-dan answered you on run k7q2m4xa"."""
    url: str
    """The thread's page."""
    extra: dict[str, Any] = field(default_factory=dict)
    """The mention id of an `agent_reply` (`mention_id`), the thread's target (`target_type`, `target_id`)."""


Notifier = Callable[[Session, Notification], None]


def _log_only(_: Session, notification: Notification) -> None:
    log.debug("notification for user %s: %s", notification.user_id, notification.kind)


_notifier: Notifier = _log_only


def set_notifier(fn: Notifier | None) -> Notifier | None:
    """Use `fn` for every notification from now on (None: back to doing nothing). Returns the notifier it
    replaces (None when there was none), so a caller can put it back."""
    global _notifier
    previous = None if _notifier is _log_only else _notifier
    _notifier = fn or _log_only
    return previous


def notify(db: Session, notification: Notification) -> None:
    """Hand one notification to the notifier; its failures are logged, never raised. A notifier runs in a
    savepoint, so what it wrote before failing is rolled back and the comment is still stored."""
    if _notifier is _log_only:
        _log_only(db, notification)
        return
    try:
        with db.begin_nested():
            _notifier(db, notification)
    except Exception:
        log.exception("the notifier failed for a %s notification", notification.kind)
