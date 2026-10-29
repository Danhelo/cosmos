"""Personal API tokens: list, create (plaintext returned once), revoke.

A token may be bound to a project and then sees only that project; upload-scope tokens must be bound.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import joinedload

from cosmos.auth import CallerDep, create_api_token, utcnow
from cosmos.db import DbSession
from cosmos.models import ApiToken

router = APIRouter(prefix="/api/tokens", tags=["tokens"])


class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    scope: Literal["full", "upload"] = "full"
    project: str | None = Field(None, max_length=100)
    """Bind the token to this project (slug); required for upload tokens."""


def _token_json(row: ApiToken) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "prefix": row.prefix,
        "scope": row.scope,
        "project": row.project.slug if row.project else None,
        "created_at": row.created_at,
        "last_used_at": row.last_used_at,
        "revoked_at": row.revoked_at,
    }


@router.get("")
def list_tokens(caller: CallerDep, db: DbSession) -> dict:
    rows = db.scalars(
        select(ApiToken)
        .where(ApiToken.user_id == caller.user.id, ApiToken.revoked_at.is_(None))
        .options(joinedload(ApiToken.project))
        .order_by(ApiToken.created_at.desc())
    )
    return {"items": [_token_json(row) for row in rows]}


@router.post("", status_code=201)
def create_token(body: TokenCreate, caller: CallerDep, db: DbSession) -> dict:
    project_id = None
    if body.scope == "upload" and not body.project:
        raise HTTPException(422, "an upload token must be bound to a project: pass `project`")
    if body.project:
        project_id = caller.project(body.project, "uploader" if body.scope == "upload" else "viewer").id
    row, plaintext = create_api_token(db, caller.user, body.name.strip(), body.scope, project_id)
    db.commit()
    db.refresh(row)
    return {"token": plaintext, **_token_json(row)}


@router.delete("/{token_id}", status_code=204)
def revoke_token(token_id: int, caller: CallerDep, db: DbSession) -> Response:
    row = db.get(ApiToken, token_id)
    if row is None or (row.user_id != caller.user.id and not caller.site_admin):
        raise HTTPException(404, "token not found")
    if row.revoked_at is None:
        row.revoked_at = utcnow()
        db.commit()
    return Response(status_code=204)
