"""Pages by people and agents (docs/specs/16-reports.md, 4.8).

`POST /api/pages`, `GET`, `PATCH` and `DELETE /api/pages/{id}`, and `GET /api/shared/{token}/pages/{id}` for a
share link with `include_comments` that reaches the page. A person calls them with a session or a full-scope
token; an agent with its own token (`Authorization: Bearer cosa_...`), acting for its project only. The work is
in `cosmos.reports.pages`; a page on a study the caller has not seen comes without its document, and an edit of
it answers spec 17's 409.
"""

from __future__ import annotations

from dataclasses import replace

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from cosmos.agents.service import TOKEN_PREFIX
from cosmos.api.agents import agent_auth
from cosmos.api.deps import DbSession, SettingsDep
from cosmos.api.shapes import get_run
from cosmos.api.shared import SharedLink
from cosmos.api.studies import get_study
from cosmos.auth import optional_auth
from cosmos.config import Settings
from cosmos.models import Agent, Study
from cosmos.projects import Caller, load_caller
from cosmos.reports import pages, service
from cosmos.reports.access import VEILED
from cosmos.studies import note_seen

router = APIRouter(tags=["pages"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["pages"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""


class PageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    study: str | None = Field(None, min_length=1, max_length=100)
    run: str | None = Field(None, min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=pages.MAX_TITLE)
    body: str = Field(min_length=1, max_length=pages.MAX_BODY)


class PageEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(None, min_length=1, max_length=pages.MAX_TITLE)
    body: str | None = Field(None, min_length=1, max_length=pages.MAX_BODY)


def _who(request: Request, db: Session, settings: Settings) -> tuple[Caller, Agent | None]:
    """The person calling, or the agent whose token this is (with the caller it acts as)."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer ") and header[7:].strip().startswith(TOKEN_PREFIX):
        auth = agent_auth(request, db, settings)
        return auth.caller, auth.agent
    ctx = optional_auth(request, db, settings)
    if ctx is None:
        raise HTTPException(401, "not authenticated")
    if ctx.scope != "full":
        raise HTTPException(403, "this token may only be used for uploads")
    return load_caller(db, settings, ctx.user, ctx.project_id), None


def _reader(caller: Caller, token: str | None = None, agent: Agent | None = None) -> service.Reader:
    """An agent reads as its caller without the user, as over MCP: no level or `seen` in the document follows
    its owner's reveal (spec 15 §4.12)."""
    reader = replace(caller, user=None) if agent is not None else caller
    return service.Reader(reader, f"/api/shared/{token}" if token is not None else "/api")


@router.post("/api/pages", status_code=201)
def create_page(body: PageCreate, request: Request, db: DbSession, settings: SettingsDep) -> dict:
    """A page on a study or a run (exactly one): uploaders and admins of its project, and its agents."""
    caller, agent = _who(request, db, settings)
    if (body.study is None) == (body.run is None):
        raise HTTPException(422, "pass exactly one of study and run")
    study = get_study(db, body.study, caller) if body.study is not None else None
    run = get_run(db, body.run, caller) if body.run is not None else None
    if run is not None and run.deleted_at is not None:
        raise HTTPException(404, "run not found")
    page = pages.create(
        db,
        caller,
        title=body.title,
        body=body.body,
        study=study,
        run=run,
        agent=agent,
        origin=settings.public_url,
    )
    return pages.page_json(db, caller, page, _reader(caller, agent=agent), settings.public_url, agent)


@router.get("/api/pages/{page_id}", response_model=None)
def get_page(page_id: int, request: Request, db: DbSession, settings: SettingsDep) -> dict | Response:
    """`Page`; 410 `{detail: "page deleted", target}` once deleted."""
    caller, agent = _who(request, db, settings)
    page = pages.find(db, caller, page_id)
    if page.deleted_at is not None:
        return pages.gone(db, page)
    body = pages.page_json(db, caller, page, _reader(caller, agent=agent), settings.public_url, agent)
    reader = caller.user.id if agent is None and caller.share is None and caller.user is not None else None
    if page.study_id is not None and note_seen(db, reader, db.get(Study, page.study_id)):
        db.commit()  # a page on a study is veiled until seen
    return body


@router.patch("/api/pages/{page_id}", response_model=None)
def patch_page(
    page_id: int, body: PageEdit, request: Request, db: DbSession, settings: SettingsDep
) -> dict | Response:
    """A new title or body: its author or a project admin; 409 on a study the caller has not seen."""
    caller, agent = _who(request, db, settings)
    page = pages.find(db, caller, page_id)
    if page.deleted_at is not None:
        return pages.gone(db, page)
    try:
        pages.update(
            db, caller, page, title=body.title, body=body.body, agent=agent, origin=settings.public_url
        )
    except pages.Veiled:
        return JSONResponse(VEILED, status_code=409)
    return pages.page_json(db, caller, page, _reader(caller, agent=agent), settings.public_url, agent)


@router.delete("/api/pages/{page_id}", status_code=204)
def delete_page(page_id: int, request: Request, db: DbSession, settings: SettingsDep) -> Response:
    """Project admins only (a soft delete: its threads stay readable)."""
    caller, agent = _who(request, db, settings)
    page = pages.find(db, caller, page_id)
    if agent is not None:
        raise HTTPException(403, "only a project admin deletes a page")
    pages.delete(db, caller, page)
    return Response(status_code=204)


@shared_router.get("/pages/{page_id}", response_model=None)
def shared_page(
    token: str, page_id: int, link: SharedLink, db: DbSession, settings: SettingsDep
) -> dict | Response:
    """A page the link reaches (its run's, or its run's study's, with `include_comments`); read-only."""
    page = pages.find(db, link.caller, page_id)
    if page.deleted_at is not None:
        return pages.gone(db, page)
    return pages.page_json(db, link.caller, page, _reader(link.caller, token), settings.public_url)
