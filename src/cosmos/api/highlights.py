"""Highlights (docs/specs/08-researcher-ux.md "Highlights board") and project tag vocabularies.

The work happens in `cosmos.highlights`, which the MCP tools share; every call goes through the `Caller`,
so a highlight in a project the caller cannot open is a 404.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from cosmos import highlights
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.config import Settings
from cosmos.highlights import Confirmed, ExportFormat, HighlightFilters
from cosmos.models import Highlight
from cosmos.projects import Caller

router = APIRouter(tags=["highlights"])


class HighlightCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sample_id: int
    branch_key: str = Field(min_length=1, max_length=200)
    seq_from: int = Field(ge=0, le=highlights.MAX_SEQ)
    seq_to: int | None = Field(None, ge=0, le=highlights.MAX_SEQ)
    quote: str | None = Field(None, max_length=highlights.MAX_QUOTE * 2)
    quote_start: int | None = Field(None, ge=0)
    quote_end: int | None = Field(None, ge=0)
    tags: list[str] = Field(default_factory=list, max_length=highlights.MAX_TAGS * 2)
    note: str = Field("", max_length=highlights.MAX_NOTE * 2)


class HighlightPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tags: list[str] | None = Field(None, max_length=highlights.MAX_TAGS * 2)
    note: str | None = Field(None, max_length=highlights.MAX_NOTE * 2)


class TagItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tag: str = Field(min_length=1, max_length=41)
    color: str = "gray"
    description: str = Field("", max_length=300)


class TagsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[TagItem] = Field(max_length=100)


def filters(
    project: str | None = None,
    run: str | None = None,
    sample: int | None = None,
    branch: str | None = None,
    tag: str | None = None,
    author: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    q: str | None = Query(None, max_length=200),
    confirmed: Confirmed = "true",
) -> HighlightFilters:
    """The board's filters, shared by the list and the export."""
    return HighlightFilters(
        project=project or None,
        run=run or None,
        sample=sample,
        branch=branch or None,
        tag=tag or None,
        author=author or None,
        scenario=scenario or None,
        condition=condition or None,
        q=q or None,
        confirmed=confirmed,
    )


Filters = Annotated[HighlightFilters, Depends(filters)]


@router.get("/api/highlights")
def list_highlights(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    chosen: Filters,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    with_facets: bool = Query(False, alias="facets"),
) -> dict:
    """Newest first. `facets=1` adds what the board's filters can pick (`tags`, `runs`, `scenarios`,
    `authors` with counts, and `unconfirmed`: proposals waiting for a person)."""
    rows, total = highlights.list_highlights(db, caller, chosen, limit=limit, offset=offset)
    handles = highlights.agent_handles(
        db, {r.highlight.author_agent_id for r in rows if r.highlight.author_agent_id}
    )
    out: dict = {"items": [highlights.highlight_json(r, settings, handles) for r in rows], "total": total}
    if with_facets:
        out["facets"] = highlights.facets(db, caller, chosen)
    return out


@router.get("/api/highlights/export")
def export_highlights(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    chosen: Filters,
    format: ExportFormat = "md",
) -> Response:
    """The highlights the same filters list, as a download: Markdown for a write-up, CSV or JSON lines."""
    text, media_type, filename = highlights.export(db, settings, caller, chosen, format)
    return Response(
        text,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


@router.post("/api/highlights", status_code=201)
def create_highlight(
    body: HighlightCreate, caller: CallerDep, db: DbSession, settings: SettingsDep, store: BlobStoreDep
) -> dict:
    row = highlights.create_highlight(
        db,
        caller,
        sample_id=body.sample_id,
        branch_key=body.branch_key,
        seq_from=body.seq_from,
        seq_to=body.seq_to,
        quote=body.quote,
        quote_start=body.quote_start,
        quote_end=body.quote_end,
        tags=body.tags,
        note=body.note,
        store=store,
        max_log_bytes=settings.max_log_bytes,
    )
    return highlights.highlight_json(highlights.row_for(db, caller, row), settings)


@router.patch("/api/highlights/{highlight_id}")
def patch_highlight(
    highlight_id: int, body: HighlightPatch, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    row = highlights.update_highlight(db, caller, highlight_id, tags=body.tags, note=body.note)
    return _one(db, caller, settings, row)


@router.delete("/api/highlights/{highlight_id}", status_code=204)
def delete_highlight(highlight_id: int, caller: CallerDep, db: DbSession) -> Response:
    highlights.delete_highlight(db, caller, highlight_id)
    return Response(status_code=204)


@router.post("/api/highlights/{highlight_id}/confirm")
def confirm_highlight(highlight_id: int, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Anyone in the project vouches for a proposed highlight (from an agent or an MCP client)."""
    row = highlights.confirm_highlight(db, settings, caller, highlight_id)
    return _one(db, caller, settings, row)


@router.post("/api/highlights/{highlight_id}/reject")
def reject_highlight(highlight_id: int, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Anyone in the project says a proposed highlight is not right: it leaves the unconfirmed list and stays
    on record (docs/specs/12-l2-review.md §12.4)."""
    row = highlights.reject_highlight(db, caller, highlight_id)
    return _one(db, caller, settings, row)


def _one(db: Session, caller: Caller, settings: Settings, row: Highlight) -> dict:
    handles = highlights.agent_handles(db, {row.author_agent_id} if row.author_agent_id else set())
    return highlights.highlight_json(highlights.row_for(db, caller, row), settings, handles)


@router.get("/api/projects/{slug}/tags")
def get_tags(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """The project's tag vocabulary, then the other tags its highlights use; `colors` lists the palette."""
    project = caller.project(slug)
    return {"items": highlights.project_tags(db, project), "colors": list(highlights.TAG_COLORS)}


@router.put("/api/projects/{slug}/tags")
def put_tags(slug: str, body: TagsBody, caller: CallerDep, db: DbSession) -> dict:
    """Replace the vocabulary (uploader role or above). Highlights keep their tags."""
    project = caller.project(slug, "uploader")
    highlights.set_project_tags(db, project, [item.model_dump() for item in body.items])
    return {"items": highlights.project_tags(db, project), "colors": list(highlights.TAG_COLORS)}
