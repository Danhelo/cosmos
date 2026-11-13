"""Threads (spec 15 §4.1): the threads of a project or a page, in the server's order, and resolving or
reopening one.

A thread is every comment on one target (`cosmos.api.comments`); `cosmos.threads` keeps its state, its marks
and the veil (§4.12): a study-bound thread a member has not seen is left out of every list and 404 by target.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from cosmos import threads
from cosmos.api.comments import TargetType, resolve_target
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import get_run, get_sample
from cosmos.models import Comment
from cosmos.notifications import is_ci_user
from cosmos.projects import Caller

router = APIRouter(tags=["threads"])


class ThreadRef(BaseModel):
    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=1100)


@router.get("/api/threads")
def list_threads(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    project: str | None = None,
    run: str | None = None,
    sample: int | None = None,
    study: str | None = None,
    doc: str | None = None,
    target_type: TargetType | None = None,
    target_id: str | None = None,
    status: Literal["open", "resolved", "all"] = "open",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    """The threads of one scope (a project, a run, a sample, a study, a document or one target), veiled ones
    left out: `{items, total, counts: {open, resolved}, truncated}`. A project's are newest first and paged;
    a page's are all of them (at most 500), threads with an agent at work first, then those that mention
    you, then by their place on the page."""
    target = target_type is not None or target_id is not None
    given = [
        project is not None,
        run is not None,
        sample is not None,
        study is not None,
        doc is not None,
        target,
    ]
    if sum(given) != 1:
        raise HTTPException(
            400, "pass one scope: project, run, sample, study, doc, or target_type and target_id"
        )
    if project is not None:
        found = caller.project(project)
        return threads.list_threads(
            db,
            settings,
            caller,
            [Comment.project_id == found.id],
            status=status,
            project_scope=True,
            limit=limit,
            offset=offset,
        )
    return threads.list_threads(
        db,
        settings,
        caller,
        _where(db, caller, run, sample, study, doc, target_type, target_id),
        status=status,
    )


def _where(
    db: Session,
    caller: Caller,
    run: str | None,
    sample: int | None,
    study: str | None,
    doc: str | None,
    target_type: str | None,
    target_id: str | None,
) -> list:
    """The comments of a page scope (404 for one the caller cannot open)."""
    if run is not None:
        return [Comment.run_id == get_run(db, run, caller).id]
    if sample is not None:
        the_sample, the_run = get_sample(db, sample, caller)
        return [
            Comment.run_id == the_run.id,
            or_(
                and_(Comment.target_type == "sample", Comment.target_id == str(the_sample.id)),
                and_(
                    Comment.target_type.in_(threads.SAMPLE_PARTS),
                    Comment.target_id.startswith(f"{the_sample.id}:"),
                ),
            ),
        ]
    if study is not None:
        from cosmos.api.studies import get_study

        return [Comment.study_id == get_study(db, study, caller).id]
    if doc is not None:
        from cosmos.reports.access import reaches_doc  # spec 16 (16-L)
        from cosmos.reports.threads import in_doc

        if not reaches_doc(db, caller, doc):
            raise HTTPException(404, "document not found")
        return [Comment.target_type == "block", in_doc(Comment.target_id, doc)]
    if not target_type or not target_id:
        raise HTTPException(400, "pass target_type and target_id together")
    found = resolve_target(db, target_type, target_id.strip(), caller)
    owner = found.run or found.study
    assert owner is not None
    return [
        Comment.project_id == owner.project_id,
        Comment.target_type == target_type,
        Comment.target_id == found.id,
    ]


def _may_change(caller: Caller) -> None:
    """Resolving and reopening are for those who may comment: members and site admins signed in as
    themselves, not a CI bot user (agents and share links never reach these routes)."""
    if caller.user is None or caller.share is not None or is_ci_user(caller.user):
        raise HTTPException(403, "only members can resolve and reopen threads")


def _change(db: Session, caller: Caller, ref: ThreadRef, status: str) -> dict:
    _may_change(caller)
    target = resolve_target(db, ref.target_type, ref.target_id.strip(), caller)
    project_id = target.project_id
    if status == "resolved":
        live = db.scalar(
            select(Comment.id)
            .where(
                Comment.project_id == project_id,
                Comment.target_type == ref.target_type,
                Comment.target_id == target.id,
                Comment.deleted_at.is_(None),
            )
            .limit(1)
        )
        if live is None:
            raise HTTPException(422, "nothing to resolve")
    assert caller.user is not None
    if threads.set_status(db, project_id, ref.target_type, target.id, status, user_id=caller.user.id):
        threads.emit_thread(
            db,
            project_id,
            ref.target_type,
            target.id,
            [{"type": "state", "status": status}],
            run_id=target.run.id if target.run is not None else None,
            study_id=target.study.id if target.study is not None else None,
        )
    db.commit()
    return threads.state_json(db, project_id, ref.target_type, target.id)


@router.post("/api/threads/resolve")
def resolve_thread(ref: ThreadRef, caller: CallerDep, db: DbSession) -> dict:
    """Resolve a thread (idempotent); it notifies nobody. 422 when it has no comment."""
    return _change(db, caller, ref, "resolved")


@router.post("/api/threads/reopen")
def reopen_thread(ref: ThreadRef, caller: CallerDep, db: DbSession) -> dict:
    """Reopen a resolved thread (idempotent)."""
    return _change(db, caller, ref, "open")
