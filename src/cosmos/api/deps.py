"""Dependencies for routers: database session, settings, blob store and auth.

Prefer the `Annotated` aliases in handler signatures:

    from cosmos.api.deps import AdminUser, BlobStoreDep, CurrentUser, DbSession, SettingsDep

    @router.get("/api/things")
    def things(user: CurrentUser, db: DbSession) -> dict: ...

`require_role("uploader")` builds a role check for other roles; `optional_auth` yields None for anonymous calls.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from cosmos.auth import (
    AdminUser,
    AuthContext,
    CurrentUser,
    SettingsDep,
    UploadUser,
    current_auth,
    current_user,
    get_settings,
    has_role,
    optional_auth,
    require_role,
    require_upload,
)
from cosmos.db import DbSession, get_db
from cosmos.storage import BlobStore


def get_blob_store(request: Request) -> BlobStore:
    return request.app.state.blob_store


BlobStoreDep = Annotated[BlobStore, Depends(get_blob_store)]

__all__ = [
    "AdminUser",
    "AuthContext",
    "BlobStoreDep",
    "CurrentUser",
    "DbSession",
    "SettingsDep",
    "UploadUser",
    "current_auth",
    "current_user",
    "get_blob_store",
    "get_db",
    "get_settings",
    "has_role",
    "optional_auth",
    "require_role",
    "require_upload",
]
