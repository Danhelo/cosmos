"""Dependencies for routers: database session, settings, blob store and auth.

Prefer the `Annotated` aliases in handler signatures:

    from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep

    @router.get("/api/things")
    def things(caller: CallerDep, db: DbSession) -> dict: ...

`CallerDep` is a `cosmos.projects.Caller`: the user and the projects they can open, with their role in each
(`caller.require(project_id, "uploader")`, `caller.scope(slug)`). `SiteAdmin` is a site admin caller,
`UploadCaller` also accepts upload-scope tokens, and `optional_auth` yields None for anonymous calls.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from cosmos.auth import (
    AuthContext,
    CallerDep,
    CurrentUser,
    SettingsDep,
    SiteAdmin,
    UploadCaller,
    current_auth,
    current_caller,
    current_user,
    get_settings,
    optional_auth,
    require_site_admin,
    upload_caller,
)
from cosmos.db import DbSession, get_db
from cosmos.storage import BlobStore


def get_blob_store(request: Request) -> BlobStore:
    return request.app.state.blob_store


BlobStoreDep = Annotated[BlobStore, Depends(get_blob_store)]

__all__ = [
    "AuthContext",
    "BlobStoreDep",
    "CallerDep",
    "CurrentUser",
    "DbSession",
    "SettingsDep",
    "SiteAdmin",
    "UploadCaller",
    "current_auth",
    "current_caller",
    "current_user",
    "get_blob_store",
    "get_db",
    "get_settings",
    "optional_auth",
    "require_site_admin",
    "upload_caller",
]
