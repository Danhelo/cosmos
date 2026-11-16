"""Share links (docs/specs/09-share-links.md): read-only links to a run, a sample, a branch or a range of a
transcript, for people without an account.

A link's token is `css_<prefix8>_<secret32>`. Only its sha256 is stored; the prefix finds the row and names
the link in lists. A visitor through a link is a `cosmos.projects.Caller` with a `ShareScope`: a viewer of
the link's project who reaches its target and nothing else (`share_caller`). A link opens while it is
neither revoked nor expired, its project is live with sharing turned on, its run (and sample) still exist,
its run is not a live run that is still to be ready (spec 20, rule R15), and its creator could still create it (an enabled account with `uploader` in the project); otherwise it is
"no longer available", the same for every reason.

Tokens are never logged: `cosmos.logs.RedactSecrets` blanks their secret part (`redact`) in uvicorn's access
log, where the `/s/<token>` page and the `/api/shared/<token>/...` calls would otherwise show them.

A link's life is capped by its project's `sharing.max_days`, counted from its creation: lowering the cap
shortens the live links at once (`cap_links`). Deleting a run revokes its live links (`revoke_run_links`),
so restoring the run does not reopen them.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import string
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, and_, or_, select, update
from sqlalchemy.orm import Session, joinedload

from cosmos.config import Settings
from cosmos.models import Branch, Project, Run, Sample, ShareLink
from cosmos.projects import (
    Caller,
    ShareScope,
    has_role,
    live_until_ready,
    project_roles,
    project_settings,
    share_caller,
)

TOKEN_ALPHABET = string.ascii_lowercase + string.digits
TOKEN_PATTERN = re.compile(r"css_([a-z0-9]{8})_[a-z0-9]{32}")
REDACT_PATTERN = re.compile(r"(css_[a-z0-9]{8}_)[a-z0-9]+", re.IGNORECASE)
"""What logs blank: anything that starts like a token, so a link cut short, re-cased or run on into other
text does not leave most of its secret in clear either."""
GONE = "This link is no longer available"
"""What every shared endpoint answers (404) for a link that is unknown, expired, revoked, turned off, or
whose run, sample or project was deleted."""
VIEW_WINDOW = 3600.0
"""A link's views are counted at most once per IP address in this many seconds."""


def utcnow() -> datetime:
    return datetime.now(UTC)


# --- tokens -----------------------------------------------------------------------------------


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _random(n: int) -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(n))


def new_token(db: Session) -> tuple[str, str]:
    """A fresh token and its prefix (unused by any link)."""
    while True:
        prefix = _random(8)
        if db.scalar(select(ShareLink.id).where(ShareLink.prefix == prefix)) is None:
            return f"css_{prefix}_{_random(32)}", prefix


def find_link(db: Session, token: str) -> ShareLink | None:
    """The link a well-formed token names, whatever its state; None for anything else."""
    match = TOKEN_PATTERN.fullmatch(token)
    if match is None:
        return None
    link = db.scalar(
        select(ShareLink)
        .where(ShareLink.prefix == match.group(1))
        .options(joinedload(ShareLink.project), joinedload(ShareLink.run), joinedload(ShareLink.creator))
    )
    if link is None or not hmac.compare_digest(link.token_hash, hash_token(token)):
        return None
    return link


def redact(text: str) -> str:
    """`text` with the secret part of every share token, or what looks like one, replaced
    (`css_<prefix>_…`)."""
    return REDACT_PATTERN.sub(r"\1…", text)


# --- targets ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Target:
    """A share link's target, parsed from `target_type` and `target_id` (`ShareLink.target_id`)."""

    type: str
    sample_id: int | None = None
    branch_key: str | None = None
    first: int | None = None
    last: int | None = None
    """The range's first and last message seq."""


def parse_target(target_type: str, target_id: str) -> Target | None:
    """None when `target_id` does not have the shape `target_type` needs (a run's id is its slug)."""
    if target_type == "run":
        return Target("run") if target_id else None
    parts = target_id.split(":")
    expected = {"sample": 1, "branch": 2, "range": 3}.get(target_type)
    if expected is None or len(parts) != expected or not parts[0].isdigit():
        return None
    if target_type == "sample":
        return Target("sample", int(parts[0]))
    if not parts[1]:
        return None
    if target_type == "branch":
        return Target("branch", int(parts[0]), parts[1])
    bounds = re.fullmatch(r"(\d+)-(\d+)", parts[2])
    if bounds is None or int(bounds.group(1)) > int(bounds.group(2)):
        return None
    return Target("range", int(parts[0]), parts[1], int(bounds.group(1)), int(bounds.group(2)))


def link_state(link: ShareLink, now: datetime | None = None) -> str:
    """`revoked`, `expired` or `live` (the link itself; its project and run are checked on opening)."""
    if link.revoked_at is not None:
        return "revoked"
    if link.expires_at is not None and link.expires_at <= (now or utcnow()):
        return "expired"
    return "live"


@dataclass(frozen=True)
class OpenedLink:
    """A link that opens: the row, its parsed target and the caller it gives its visitors."""

    link: ShareLink
    target: Target
    scope: ShareScope
    caller: Caller


def creator_shares(db: Session, settings: Settings, link: ShareLink) -> bool:
    """Whether the link's creator could create it now: an account that is not disabled, with `uploader` in the
    link's project. Removing them from the project, a lower role or disabling the account closes their links
    (a `repo` member's role is as their last access check left it); their role back reopens the live ones."""
    creator = link.creator
    if creator is None or creator.disabled:
        return False
    opened = project_roles(db, settings, creator).get(link.project_id)
    return opened is not None and has_role(opened.role, "uploader")


def open_link(db: Session, settings: Settings, token: str) -> OpenedLink | None:
    """The link `token` names when it opens now (see the module docstring), else None."""
    link = find_link(db, token)
    return None if link is None else open_row(db, settings, link)


def open_row(db: Session, settings: Settings, link: ShareLink) -> OpenedLink | None:
    """`link` when it opens now, else None: what a frame token minted through it re-checks on every request
    (`cosmos.api.frames`), with no token to hand."""
    if link_state(link) != "live":
        return None
    project: Project = link.project
    run: Run = link.run
    if project.deleted_at is not None or not project_settings(project).sharing.enabled:
        return None
    if not creator_shares(db, settings, link):
        return None
    if run.deleted_at is not None or run.project_id != project.id:
        return None
    if live_until_ready(run):  # a live run's links open once it is ready (spec 20, rule R15)
        return None
    target = parse_target(link.target_type, link.target_id)
    if target is None or (target.type == "run" and link.target_id != run.slug):
        return None
    if target.sample_id is not None:
        sample = db.get(Sample, target.sample_id)
        if sample is None or sample.run_id != run.id:
            return None
        if target.branch_key is not None and not branch_exists(db, sample.id, target.branch_key):
            return None
    scope = ShareScope(
        link_id=link.id,
        run_id=run.id,
        sample_id=target.sample_id,
        # a range link shows the whole sample, landing on the range
        branch_key=target.branch_key if target.type == "branch" else None,
        comments=link.include_comments,
        files=link.include_files,
    )
    return OpenedLink(link, target, scope, share_caller(project, scope))


def branch_exists(db: Session, sample_id: int, key: str) -> bool:
    return (
        db.scalar(select(Branch.id).where(Branch.sample_id == sample_id, Branch.branch_key == key))
        is not None
    )


def live_at(now: datetime) -> ColumnElement[bool]:
    """Links that are neither revoked nor expired at `now` (`link_state` says `live`)."""
    return and_(
        ShareLink.revoked_at.is_(None), or_(ShareLink.expires_at.is_(None), ShareLink.expires_at > now)
    )


def cap_links(db: Session, project_id: int, max_days: int, now: datetime | None = None) -> int:
    """Shorten the project's live links to at most `max_days` from their creation (one older than that
    expires at once), so that a lowered `sharing.max_days` holds for the links already made. Returns how many
    changed; the caller commits."""
    cap = ShareLink.created_at + timedelta(days=max_days)
    changed = db.execute(
        update(ShareLink)
        .where(
            ShareLink.project_id == project_id,
            live_at(now or utcnow()),
            or_(ShareLink.expires_at.is_(None), ShareLink.expires_at > cap),
        )
        .values(expires_at=cap)
        .execution_options(synchronize_session=False)
    )
    return changed.rowcount or 0


def revoke_run_links(db: Session, run_ids: list[int], now: datetime | None = None) -> int:
    """Revoke the live links of runs being deleted, so that restoring a run does not reopen them. Returns how
    many were revoked; the caller commits."""
    if not run_ids:
        return 0
    now = now or utcnow()
    revoked = db.execute(
        update(ShareLink)
        .where(ShareLink.run_id.in_(run_ids), live_at(now))
        .values(revoked_at=now)
        .execution_options(synchronize_session=False)
    )
    return revoked.rowcount or 0


def count_view(db: Session, link: ShareLink) -> None:
    """One more view of the link (commits)."""
    db.execute(
        update(ShareLink)
        .where(ShareLink.id == link.id)
        .values(views=ShareLink.views + 1, last_viewed_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    db.commit()


# --- per-process limits ---------------------------------------------------------------------


class RateLimiter:
    """At most `per_minute` hits per key in any 60 seconds (a sliding window), in this process."""

    WINDOW = 60.0

    def __init__(self, per_minute: int, clock: Callable[[], float] = time.monotonic) -> None:
        self.per_minute = per_minute
        self.clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._calls = 0

    def hit(self, key: str) -> float | None:
        """Count a hit; None when it is allowed, else the seconds until the next one would be."""
        now = self.clock()
        with self._lock:
            self._calls += 1
            if self._calls % 1000 == 0:
                self._forget(now)
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - self.WINDOW:
                hits.popleft()
            if len(hits) >= self.per_minute:
                return max(hits[0] + self.WINDOW - now, 0.0)
            hits.append(now)
            return None

    def _forget(self, now: float) -> None:
        """Drop the keys with no hit in the window, so the table does not grow without bound."""
        for key in [k for k, hits in self._hits.items() if not hits or hits[-1] <= now - self.WINDOW]:
            del self._hits[key]


class ViewCounter:
    """Decides whether a visit counts as a view: once per (link, IP address) per `VIEW_WINDOW`, in this
    process."""

    def __init__(self, window: float = VIEW_WINDOW, clock: Callable[[], float] = time.monotonic) -> None:
        self.window = window
        self.clock = clock
        self._seen: dict[tuple[int, str], float] = {}
        self._lock = threading.Lock()

    def first_visit(self, link_id: int, ip: str) -> bool:
        now = self.clock()
        with self._lock:
            if len(self._seen) > 10_000:
                self._seen = {k: t for k, t in self._seen.items() if t > now - self.window}
            last = self._seen.get((link_id, ip))
            if last is not None and last > now - self.window:
                return False
            self._seen[(link_id, ip)] = now
            return True
