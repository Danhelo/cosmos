"""Frame URLs and the cookie-less frames endpoint (docs/specs/16-reports.md, 4.2)."""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(tags=["frames"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["frames"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""
