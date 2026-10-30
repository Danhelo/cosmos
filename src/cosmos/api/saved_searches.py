"""Saved searches (docs/specs/08-researcher-ux.md "Saved searches"): each user's own, per project.

Another user's saved search, or one in a project the caller cannot open, is a 404.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import saved_searches
from cosmos.api.deps import CallerDep, DbSession
from cosmos.models import SavedSearch
from cosmos.projects import Caller
from cosmos.saved_searches import SearchQuery, check_name, saved_search_json

router = APIRouter(tags=["saved-searches"])


class SavedSearchCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=100)
    query: SearchQuery
    notify: bool = False


class SavedSearchPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=100)
    query: SearchQuery | None = None
    notify: bool | None = None


def _own(db: Session, caller: Caller, search_id: int) -> SavedSearch:
    row = db.get(SavedSearch, search_id)
    if row is None or row.user_id != caller.user.id or not caller.can(row.project_id):
        raise HTTPException(404, "saved search not found")
    return row


@router.get("/api/saved-searches")
def list_saved_searches(caller: CallerDep, db: DbSession, project: str | None = None) -> dict:
    """The caller's saved searches in `project` (or every project they can open), by name."""
    rows = db.scalars(
        select(SavedSearch)
        .where(SavedSearch.user_id == caller.user.id, SavedSearch.project_id.in_(caller.scope(project)))
        .order_by(func.lower(SavedSearch.name), SavedSearch.id)
    )
    return {"items": [saved_search_json(row, caller.slug(row.project_id)) for row in rows]}


@router.post("/api/saved-searches", status_code=201)
def create_saved_search(body: SavedSearchCreate, caller: CallerDep, db: DbSession) -> dict[str, Any]:
    project = caller.project(body.project)
    count = db.scalar(
        select(func.count(SavedSearch.id)).where(
            SavedSearch.user_id == caller.user.id, SavedSearch.project_id == project.id
        )
    )
    if (count or 0) >= saved_searches.MAX_PER_PROJECT:
        raise HTTPException(
            409, f"you have {saved_searches.MAX_PER_PROJECT} saved searches in this project; delete one first"
        )
    row = SavedSearch(
        project_id=project.id,
        user_id=caller.user.id,
        name=check_name(db, caller.user.id, project.id, body.name),
        query=body.query.compact(),
        notify=body.notify,
    )
    db.add(row)
    db.commit()
    return saved_search_json(row, project.slug)


@router.patch("/api/saved-searches/{search_id}")
def patch_saved_search(search_id: int, body: SavedSearchPatch, caller: CallerDep, db: DbSession) -> dict:
    """Rename it, change its query, or turn `notify` on or off."""
    row = _own(db, caller, search_id)
    if body.name is not None:
        row.name = check_name(db, caller.user.id, row.project_id, body.name, exclude=row.id)
    if body.query is not None:
        row.query = body.query.compact()
    if body.notify is not None:
        row.notify = body.notify
    db.commit()
    return saved_search_json(row, caller.slug(row.project_id))


@router.delete("/api/saved-searches/{search_id}", status_code=204)
def delete_saved_search(search_id: int, caller: CallerDep, db: DbSession) -> Response:
    db.delete(_own(db, caller, search_id))
    db.commit()
    return Response(status_code=204)
