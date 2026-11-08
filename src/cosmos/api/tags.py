"""Tags (docs/specs/13-tags.md): list, add and remove tags on runs, samples, branches and messages, and import
L2's annotations into a run.

The work happens in `cosmos.tags` and `cosmos.annotations`, which the MCP tools share; every call goes
through the `Caller`, so a target in a project the caller cannot open is a 404.
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from cosmos import annotations
from cosmos import tags as tag_service
from cosmos.agents.service import TOKEN_PREFIX
from cosmos.api.agents import agent_auth
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import get_run
from cosmos.auth import optional_auth
from cosmos.projects import load_caller

router = APIRouter(tags=["tags"])

TargetType = Literal["run", "sample", "branch", "message"]


class TagCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=300)
    tag: str = Field(min_length=1, max_length=41)


class AnnotationsBody(BaseModel):
    records: list[Any] = Field(max_length=annotations.MAX_RECORDS)
    """`annotations.Record`s, each checked on its own: a malformed one is reported, the rest are kept."""


@router.get("/api/tags")
def list_tags(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    target_type: TargetType | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
) -> dict:
    """One target's tags, a run's (every target in it) or a sample's (the sample, its branches and their
    messages: what its page shows, in one request), oldest first."""
    rows, _ = tag_service.list_tags(
        db, caller, target_type=target_type, target_id=target_id, run=run or None, sample=sample
    )
    return {"items": tag_service.tags_json(db, settings, rows)}


@router.post("/api/tags", status_code=201)
def add_tag(body: TagCreate, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Tag a target as the caller; the same tag by the same author again returns the one already there."""
    row = tag_service.add_tags(db, caller, body.target_type, body.target_id, [body.tag])[0]
    return tag_service.tags_json(db, settings, [row])[0]


@router.delete("/api/tags/{tag_id}", status_code=204)
def remove_tag(tag_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Its author, its agent's owner or a project admin removes a tag."""
    tag_service.remove_tag(db, caller, tag_id)
    return Response(status_code=204)


@router.post("/api/runs/{slug}/annotations")
def import_annotations(
    slug: str, body: AnnotationsBody, request: Request, db: DbSession, settings: SettingsDep
) -> dict:
    """Import `annotations.jsonl` records into the run (`cosmos.annotations`): an uploader of its project, or
    an agent token of its project (whose agent is the records' `l2`). `{created, unchanged, problems}`."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer ") and header[7:].strip().startswith(TOKEN_PREFIX):
        auth = agent_auth(request, db, settings)
        run = get_run(db, slug, auth.caller)
        return annotations.import_records(db, settings, auth.caller, run, body.records, agent=auth.agent)
    ctx = optional_auth(request, db, settings)
    if ctx is None:
        raise HTTPException(401, "not authenticated")
    if ctx.scope != "full":
        raise HTTPException(403, "this token may only be used for uploads")
    caller = load_caller(db, settings, ctx.user, ctx.project_id)
    run = get_run(db, slug, caller)
    caller.require(run.project_id, "uploader")
    return annotations.import_records(db, settings, caller, run, body.records)
