"""L2 studies (docs/SPEC.md "v2: L2 studies"): a project's studies and one study's page."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from cosmos.api.deps import CallerDep, DbSession
from cosmos.models import Project, Study
from cosmos.projects import Caller
from cosmos.studies import study_detail, study_runs, study_summary

router = APIRouter(tags=["studies"])


def get_study(db: Session, slug: str, caller: Caller) -> Study:
    """A study in a project the caller can open (404 otherwise, as for an unknown slug). Share links do not
    reach studies."""
    study = db.scalar(select(Study).where(Study.slug == slug).options(joinedload(Study.project)))
    if study is None or caller.share is not None or not caller.can(study.project_id):
        raise HTTPException(404, "study not found")
    if study.project.deleted_at is not None:
        raise HTTPException(404, "study not found")
    return study


@router.get("/api/projects/{slug}/studies")
def list_studies(slug: str, caller: CallerDep, db: DbSession) -> dict:
    opened = caller.find(slug)
    if opened is None:
        raise HTTPException(404, "project not found")
    project: Project = opened.project
    studies = db.scalars(
        select(Study)
        .where(Study.project_id == project.id)
        .options(joinedload(Study.project))
        .order_by(Study.created_at.desc(), Study.id.desc())
    ).all()
    return {"items": [study_summary(db, s, study_runs(db, s)) for s in studies]}


@router.get("/api/studies/{slug}")
def get_study_detail(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    blind: Annotated[
        bool, Query(description="Leave out L2's conclusions and review while there are claims to answer.")
    ] = False,
) -> dict:
    return study_detail(db, get_study(db, slug, caller), blind=blind)
