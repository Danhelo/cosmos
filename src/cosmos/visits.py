"""Project visits (docs/specs/14 §4.2): when a person last opened a project, and the start of their "since you
were here", which Home's "New since you were here" counts from.

A visit at `now` after a gap of over `GAP` moves `since` to the previous visit; a tab left open keeps the same
`since`. Visits closer than `QUIET` to the last one write nothing. Only session callers record visits, so a CLI
or MCP read never moves a person's `since`.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.models import ProjectVisit

QUIET = timedelta(seconds=60)
"""A visit this soon after the last one writes nothing."""
GAP = timedelta(minutes=30)
"""A visit more than this after the last one starts a new "since you were here"."""


def since_at(visit: ProjectVisit | None, now: datetime) -> datetime | None:
    """`since` as a visit at `now` would leave it: null on a first visit."""
    if visit is None:
        return None
    return visit.seen_at if now - visit.seen_at > GAP else visit.since


def find(db: Session, user_id: int, project_id: int, *, lock: bool = False) -> ProjectVisit | None:
    query = select(ProjectVisit).where(ProjectVisit.user_id == user_id, ProjectVisit.project_id == project_id)
    return db.scalar(query.with_for_update() if lock else query)


def record(db: Session, user_id: int, project_id: int, now: datetime) -> None:
    """Apply a visit at `now` (the rule of §4.2) and commit when it wrote anything."""
    # Two tabs can record a first visit at once: the insert that loses the race does nothing.
    inserted = db.scalar(
        insert(ProjectVisit)
        .values(user_id=user_id, project_id=project_id, seen_at=now, since=None)
        .on_conflict_do_nothing(index_elements=["user_id", "project_id"])
        .returning(ProjectVisit.user_id)
    )
    if inserted is not None:
        db.commit()
        return
    visit = find(db, user_id, project_id, lock=True)
    if visit is None or now - visit.seen_at < QUIET:
        db.rollback()
        return
    visit.since = since_at(visit, now)
    visit.seen_at = now
    db.commit()
