"""Asks (spec 15 §4.5): a person's private conversation with one agent about one place.

Every path but the list is its asker's alone: 404 for anyone else, project and site admins included. An ask
about a study the asker has not seen is 409 with `reason: "veiled"`, to start and, once blind review of the
study began after it, to read, to follow up and to move. The rules are `cosmos.asks`.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from cosmos import asks
from cosmos.api.comments import TargetType
from cosmos.api.deps import CallerDep, DbSession, SettingsDep

router = APIRouter(tags=["asks"])

ContextType = Literal["project", "run", "sample", "branch", "message", "range", "study", "claim", "block"]


class AskCreate(BaseModel):
    project: str = Field(min_length=1, max_length=100)
    agent: str = Field(min_length=1, max_length=100)
    """The agent's handle."""
    context_type: ContextType
    context_id: str = Field(min_length=1, max_length=1100)
    context_url: str = Field(min_length=1, max_length=asks.MAX_URL)
    """A path in the app, shown back to the asker only."""
    body: str = Field(min_length=1, max_length=20_000)


class AskMessage(BaseModel):
    body: str = Field(min_length=1, max_length=20_000)


class AskMove(BaseModel):
    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=1100)


def _veiled(exc: asks.Veiled) -> JSONResponse:
    return JSONResponse({"detail": exc.detail, "reason": exc.reason}, status_code=409)


@router.get("/api/asks")
def list_asks(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    project: str,
    context_type: ContextType | None = None,
    context_id: str | None = None,
) -> dict:
    """The caller's own asks in the project, newest first; with a context, only that context's."""
    return asks.list_asks(db, settings, caller, project, context_type, context_id)


@router.post("/api/asks", status_code=201)
def create_ask(body: AskCreate, caller: CallerDep, db: DbSession, settings: SettingsDep) -> object:
    """Ask an agent of the project about a place: `{ask, comments}`."""
    try:
        return asks.create(
            db,
            settings,
            caller,
            project=body.project,
            agent=body.agent,
            context_type=body.context_type,
            context_id=body.context_id,
            context_url=body.context_url,
            body=body.body,
        )
    except asks.Veiled as exc:
        return _veiled(exc)


@router.get("/api/asks/{ask_id}")
def get_ask(ask_id: int, caller: CallerDep, db: DbSession, settings: SettingsDep) -> object:
    """The ask and its comments, with their mention states and an answer's `turn`; 409 while it is held from
    its asker (they review its study blind)."""
    try:
        return asks.conversation_json(db, settings, caller, asks.shown(db, caller, ask_id))
    except asks.Veiled as exc:
        return _veiled(exc)


@router.post("/api/asks/{ask_id}/messages", status_code=201)
def ask_more(
    ask_id: int, body: AskMessage, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> object:
    """A follow-up question: 409 while the agent is at work on the last one, and once the ask was moved."""
    try:
        return asks.follow_up(db, settings, caller, ask_id, body.body)
    except asks.Veiled as exc:
        return _veiled(exc)


@router.post("/api/asks/{ask_id}/move")
def move_ask(ask_id: int, body: AskMove, caller: CallerDep, db: DbSession, settings: SettingsDep) -> object:
    """Publish the ask in a thread of its project: `{thread: {target_type, target_id, url}}`."""
    try:
        return asks.move(db, settings, caller, ask_id, body.target_type, body.target_id)
    except asks.Veiled as exc:
        return _veiled(exc)


@router.delete("/api/asks/{ask_id}", status_code=204)
def delete_ask(ask_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Delete the ask, its comments, mentions, steps and their notifications. 409 once moved."""
    asks.remove(db, caller, ask_id)
    return Response(status_code=204)
