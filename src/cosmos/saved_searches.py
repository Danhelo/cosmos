"""Saved searches (docs/specs/08-researcher-ux.md "Saved searches"): a user's search in one project, kept by
name, and with `notify` run again on every new run of the project once it is ready (`check_run`, called by
the worker), which tells its owner about the new run's hits (`saved_search` notification).

A search is a message search (`mode` `messages`, the words of `/api/search` and its filters) or an event
search (`mode` `events`, the filters and words of `/api/interventions`). Its `url` opens the search page
with the same query.
"""

from __future__ import annotations

import logging
from typing import Any, Literal
from urllib.parse import urlencode

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import notifications
from cosmos.api.interventions import AuditFilters, count_interventions
from cosmos.api.search import AuthorFilter, KindFilter, MessageFilters, message_matches
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.links import project_path
from cosmos.models import Project, Run, SavedSearch, User

log = logging.getLogger(__name__)

MAX_PER_PROJECT = 50
"""Saved searches one user keeps in one project."""


class SearchQuery(BaseModel):
    """What a saved search stores in `query`: the search page's state."""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["messages", "events"] = "messages"
    q: str = Field("", max_length=500)
    run: str | None = Field(None, max_length=200)
    scenario: str | None = Field(None, max_length=200)
    condition: str | None = Field(None, max_length=200)
    author: AuthorFilter | None = None
    agent: str | None = Field(None, max_length=200)
    kind: KindFilter | None = None
    op: str | None = Field(None, max_length=100)
    outcome: str | None = Field(None, max_length=100)
    actor: str | None = Field(None, max_length=200)
    off_seat: bool | None = None

    @model_validator(mode="after")
    def _something(self) -> SearchQuery:
        if self.mode == "messages" and not self.q.strip():
            raise ValueError("a message search needs words (q)")
        if self.mode == "events" and not (self.q.strip() or self.op or self.outcome or self.actor):
            raise ValueError("an event search needs words (q) or an op, outcome or actor")
        return self

    def compact(self) -> dict[str, Any]:
        """The fields that narrow the search (what is stored and put in the URL)."""
        return {k: v for k, v in self.model_dump().items() if v not in (None, "") and k != "mode"} | {
            "mode": self.mode
        }


def parse_query(raw: Any) -> SearchQuery | None:
    """A stored query, or None when it no longer validates (it is then skipped, not an error)."""
    try:
        return SearchQuery.model_validate(raw if isinstance(raw, dict) else {})
    except ValueError:
        return None


def search_path(project_slug: str, query: dict[str, Any], run: str | None = None) -> str:
    """The search page showing `query` (optionally narrowed to one run). A message search without an author
    searches every author's messages, which the page's URL writes as `author=any` (without it the page shows
    only what the agents and the auditor wrote), so the link opens the query that was saved."""
    params = {k: ("true" if v is True else "false" if v is False else v) for k, v in query.items()}
    messages = params.get("mode", "messages") == "messages"
    if messages:
        params.pop("mode", None)
    if run:
        params["run"] = run
    if messages and not params.get("author"):
        params["author"] = "any"
    return project_path(project_slug, "/search") + ("?" + urlencode(params) if params else "")


def saved_search_json(row: SavedSearch, project_slug: str) -> dict[str, Any]:
    return {
        "id": row.id,
        "project": project_slug,
        "name": row.name,
        "query": row.query,
        "notify": row.notify,
        "last_run_at": row.last_run_at,
        "created_at": row.created_at,
        "url": search_path(project_slug, row.query or {}),
    }


def check_name(db: Session, user_id: int, project_id: int, name: str, exclude: int | None = None) -> str:
    name = " ".join(name.split())
    if not name:
        raise HTTPException(422, "a saved search needs a name")
    clash = select(SavedSearch.id).where(
        SavedSearch.user_id == user_id,
        SavedSearch.project_id == project_id,
        func.lower(SavedSearch.name) == name.lower(),
    )
    if exclude is not None:
        clash = clash.where(SavedSearch.id != exclude)
    if db.scalar(clash) is not None:
        raise HTTPException(409, f"you already have a saved search called {name!r} in this project")
    return name


def count_hits(db: Session, project_id: int, query: SearchQuery, run_slug: str | None = None) -> int:
    """How many messages (or interventions) in the project match the query (in one run, if given)."""
    run = run_slug or query.run
    if query.mode == "events":
        filters = AuditFilters(
            run=run,
            scenario=query.scenario,
            condition=query.condition,
            op=query.op,
            outcome=query.outcome,
            actor=query.actor,
            off_seat=query.off_seat,
            q=query.q or None,
        )
        return count_interventions(db, [project_id], filters)
    filters = MessageFilters(run, query.scenario, query.condition, query.author, query.agent, query.kind)
    matches = message_matches([project_id], query.q, filters)
    return db.scalar(select(func.count()).select_from(matches.subquery())) or 0


def check_run(db: Session, settings: Settings, run: Run) -> int:
    """Run the project's saved searches that have `notify` against a run that just became ready, and tell
    each owner who can still open the project how many hits it has. Returns the notifications created
    (flushed; the caller commits). A search fixed to another run is skipped."""
    project = db.get(Project, run.project_id)
    if project is None:
        return 0
    rows = db.scalars(
        select(SavedSearch)
        .where(SavedSearch.project_id == run.project_id, SavedSearch.notify.is_(True))
        .order_by(SavedSearch.id)
    ).all()
    created = 0
    now = utcnow()
    for row in rows:
        query = parse_query(row.query)
        if query is None or (query.run and query.run != run.slug):
            continue
        user = db.get(User, row.user_id)
        if user is None or not notifications.can_open(db, settings, user, run.project_id):
            continue
        hits = count_hits(db, run.project_id, query, run.slug)
        row.last_run_at = now
        if not hits:
            continue
        payload = {
            "search_id": row.id,
            "name": row.name,
            "run_slug": run.slug,
            "run_name": run.name or None,
            "pr": notifications.run_pr(run),
            "hits": hits,
            "mode": query.mode,
        }
        url = search_path(project.slug, query.compact(), run.slug)
        if notifications.notify(db, user.id, run.project_id, "saved_search", payload, url):
            created += 1
    db.flush()
    return created
