"""Personal API tokens: list, create (plaintext returned once), revoke."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from cosmos.auth import CurrentUser, create_api_token, has_role, utcnow
from cosmos.db import DbSession
from cosmos.models import ApiToken

router = APIRouter(prefix="/api/tokens", tags=["tokens"])


class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    scope: Literal["full", "upload"] = "full"


def _token_json(row: ApiToken) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "prefix": row.prefix,
        "scope": row.scope,
        "created_at": row.created_at,
        "last_used_at": row.last_used_at,
        "revoked_at": row.revoked_at,
    }


@router.get("")
def list_tokens(user: CurrentUser, db: DbSession) -> dict:
    rows = db.scalars(
        select(ApiToken)
        .where(ApiToken.user_id == user.id, ApiToken.revoked_at.is_(None))
        .order_by(ApiToken.created_at.desc())
    )
    return {"items": [_token_json(row) for row in rows]}


@router.post("", status_code=201)
def create_token(body: TokenCreate, user: CurrentUser, db: DbSession) -> dict:
    if body.scope == "upload" and not has_role(user, "uploader"):
        raise HTTPException(403, "upload tokens require the uploader role")
    row, plaintext = create_api_token(db, user, body.name.strip(), body.scope)
    db.commit()
    return {"token": plaintext, **_token_json(row)}


@router.delete("/{token_id}", status_code=204)
def revoke_token(token_id: int, user: CurrentUser, db: DbSession) -> Response:
    row = db.get(ApiToken, token_id)
    if row is None or (row.user_id != user.id and user.role != "admin"):
        raise HTTPException(404, "token not found")
    if row.revoked_at is None:
        row.revoked_at = utcnow()
        db.commit()
    return Response(status_code=204)
