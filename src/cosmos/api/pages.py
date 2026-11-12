"""Pages by people and agents (docs/specs/16-reports.md, 4.8)."""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(tags=["pages"])
shared_router = APIRouter(prefix="/api/shared/{token}", tags=["pages"])
"""Its routes for a share link, with `SharedLink` from `api/shared.py`."""
