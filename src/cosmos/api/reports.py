"""Report reads: shelves, report views and write-ups (docs/specs/16-reports.md, 4.3)."""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(tags=["reports"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["reports"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""
