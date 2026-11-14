"""What a share link shows, to anyone holding it (docs/specs/09-share-links.md): `/api/shared/{token}/...`.

Every endpoint answers like its private twin, through the same handler and with a share-link caller
(`cosmos.sharing.open_link`), so the lookups in `cosmos.api.shapes` keep it to the link's target: anything
else is a 404, like a row of a project the caller cannot open. On top of that, comments need the link's
`include_comments`, stored files and store values its `include_files`, and comment authors are shown
without avatars. A link that does not open (unknown, expired, revoked, turned off, its run deleted) is a 404
"This link is no longer available" everywhere. Requests are limited per IP address
(`COSMOS_SHARE_RATE_PER_MINUTE`); the security headers (no indexing, no referrer, no caching) are set by
the app's middleware for every `/api/shared/` and `/s/` response.
"""

from __future__ import annotations

import math
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import threads
from cosmos.api import comments, results, runs, samples, studies
from cosmos.api.deps import BlobStoreDep, DbSession, SettingsDep
from cosmos.api.samples import DiffKind, Kind
from cosmos.models import Intervention, Project, Run
from cosmos.projects import ShareScope, project_settings
from cosmos.sharing import GONE, OpenedLink, count_view, open_link

router = APIRouter(prefix="/api/shared/{token}", tags=["shared"])

Offset = Annotated[int, Query(ge=0)]
MessageLimit = Annotated[int, Query(ge=1, le=samples.MAX_MESSAGES)]


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def limit_rate(request: Request) -> None:
    """429 once this IP address has made `COSMOS_SHARE_RATE_PER_MINUTE` shared requests in a minute."""
    wait = request.app.state.share_limiter.hit(client_ip(request))
    if wait is not None:
        raise HTTPException(
            429,
            "too many requests through share links; try again in a minute",
            headers={"Retry-After": str(max(1, math.ceil(wait)))},
        )


def opened_link(token: str, request: Request, db: DbSession, settings: SettingsDep) -> OpenedLink:
    limit_rate(request)
    opened = open_link(db, settings, token)
    if opened is None:
        raise HTTPException(404, GONE)
    return opened


SharedLink = Annotated[OpenedLink, Depends(opened_link)]


# --- the link ---------------------------------------------------------------------------------


@router.get("")
def shared_info(link: SharedLink, request: Request, db: DbSession) -> dict:
    """What the link shows, who shared it and until when. Counts a view (once per IP address an hour)."""
    row, target = link.link, link.target
    if request.app.state.share_views.first_visit(row.id, client_ip(request)):
        count_view(db, row)
    return {
        "target_type": row.target_type,
        "target_id": row.target_id,
        "project": {"name": row.project.name, "grid": _grid(row.project)},
        "expires_at": row.expires_at,
        "created_at": row.created_at,
        "shared_by": row.creator.login if row.creator else None,
        "run_slug": row.run.slug if target.type == "run" else None,
        "sample_id": target.sample_id,
        "branch": target.branch_key,
        "range": {"from": target.first, "to": target.last} if target.type == "range" else None,
        "include_comments": row.include_comments,
        "include_files": row.include_files,
    }


def _grid(project: Project) -> dict | None:
    """The project's run grid, which a shared run page lays out like its members see it."""
    grid = project_settings(project).grid
    return grid.model_dump() if grid else None


# --- runs -------------------------------------------------------------------------------------


@router.get("/runs/{slug}")
def shared_run(slug: str, link: SharedLink, db: DbSession, settings: SettingsDep) -> dict:
    detail = runs.run_detail(slug, link.caller, db, settings)
    if not link.scope.files:
        detail["files"] = []
    if not link.scope.comments:  # tags are people's notes: shared with the comments
        detail["tags"] = []
        detail["samples"] = [{**s, "tags": []} for s in detail["samples"]]
    return detail


@router.get("/runs/{slug}/results")
def shared_results(
    slug: str,
    link: SharedLink,
    db: DbSession,
    measure: Annotated[str | None, Query(max_length=200)] = None,
    count_as: Annotated[str | None, Query(max_length=200)] = None,
    rows: Annotated[str | None, Query(max_length=200)] = None,
    cols: Annotated[str | None, Query(max_length=200)] = None,
    targets: Annotated[str | None, Query(max_length=2000)] = None,
) -> dict:
    """The Results tab, read-only: the cells, without checks (`checks` is null)."""
    return results.get_results(slug, link.caller, db, measure, count_as, rows, cols, targets)


@router.get("/runs/{slug}/samples")
def shared_run_samples(
    slug: str,
    link: SharedLink,
    db: DbSession,
    values: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=runs.MAX_LIMIT)] = runs.MAX_LIMIT,
    offset: Offset = 0,
) -> dict:
    """The run's samples, as `GET /api/runs/{slug}/samples` without its filters: what the run page colours its
    grid by (`values`)."""
    return runs.run_samples(slug, link.caller, db, values=values, limit=limit, offset=offset)


@router.get("/runs/{slug}/files/{path:path}")
def shared_file(slug: str, path: str, link: SharedLink, db: DbSession, store: BlobStoreDep) -> Response:
    if not link.scope.files:
        raise HTTPException(404, "file not found")
    return runs.run_file(slug, path, link.caller, db, store)


# --- studies ----------------------------------------------------------------------------------


@router.get("/studies/{slug}")
def shared_study(slug: str, link: SharedLink, db: DbSession) -> dict:
    """The study of the shared run, read-only (spec 12 Contract): the page as members see it, without the
    blind route."""
    return studies.detail_json(db, studies.get_study(db, slug, link.caller), link.caller, blind=False)


@router.get("/studies/{slug}/claims")
def shared_claims(slug: str, link: SharedLink, db: DbSession) -> dict:
    """The study's claims in the Read view, without anyone's answers; never veiled (a share link is a
    deliberate showing)."""
    study = studies.get_study(db, slug, link.caller)
    return {"items": studies.claims_json(db, study, link.caller, blind=False), "seen": True, "blind": "none"}


# --- samples ----------------------------------------------------------------------------------


def _branch_ops(db: Session, sample_id: int, key: str) -> dict[str, int]:
    """Applied and rejected ops of one branch, replayed records left out (SampleSummary.interventions)."""
    counts = dict(
        db.execute(
            select(Intervention.outcome, func.count())
            .where(
                Intervention.sample_fk == sample_id,
                Intervention.branch_key == key,
                Intervention.replayed.is_(False),
            )
            .group_by(Intervention.outcome)
        ).all()
    )
    return {"applied": counts.get("applied", 0), "rejected": counts.get("rejected", 0)}


@router.get("/samples/{sample_id}")
def shared_sample(
    sample_id: int, link: SharedLink, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict:
    """SampleDetail; a branch link's lists only its branch (and none of what spans them all)."""
    detail = samples.sample_detail(sample_id, link.caller, db, store, settings)
    scope = link.scope
    if scope.branch_key is not None:
        detail["branches"] = [b for b in detail["branches"] if b["key"] == scope.branch_key]
        detail["timelines"] = []
        detail["interventions"] = _branch_ops(db, sample_id, scope.branch_key)
    if scope.branch_key is not None or not scope.files:
        detail["store_keys"] = []
    if scope.branch_key is not None or not scope.comments:
        detail["tags"] = []
    return detail


@router.get("/samples/{sample_id}/branches/{key}/messages")
def shared_messages(
    sample_id: int,
    key: str,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
    agent: str | None = None,
    offset: Offset = 0,
    limit: MessageLimit = 500,
) -> dict:
    return samples.branch_messages(
        sample_id, key, link.caller, db, store, settings, kind=kind, agent=agent, offset=offset, limit=limit
    )


@router.get("/samples/{sample_id}/branches/{key}/messages/{seq}")
def shared_message(
    sample_id: int,
    key: str,
    seq: samples.Seq,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
) -> dict:
    return samples.branch_message(sample_id, key, seq, link.caller, db, store, settings, kind=kind)


@router.get("/samples/{sample_id}/branches/{key}/events")
def shared_events(
    sample_id: int, key: str, link: SharedLink, db: DbSession, include_replayed: bool = False
) -> dict:
    return samples.branch_events(sample_id, key, link.caller, db, include_replayed=include_replayed)


@router.get("/samples/{sample_id}/timelines")
def shared_timelines(sample_id: int, link: SharedLink, db: DbSession) -> dict:
    return samples.sample_timelines(sample_id, link.caller, db)


@router.get("/samples/{sample_id}/diff")
def shared_diff(
    sample_id: int,
    link: SharedLink,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    a: str | None = None,
    b: str | None = None,
    kind: DiffKind = "channel",
) -> dict:
    return samples.branch_diff(sample_id, link.caller, db, store, settings, a=a, b=b, kind=kind)


@router.get("/samples/{sample_id}/store")
def shared_store_value(
    sample_id: int, key: str, link: SharedLink, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> Response:
    """Store values are read from the sample's stored log: shared with the files."""
    if not link.scope.files:
        raise HTTPException(404, f"store key {key!r} not found")
    return samples.sample_store_value(sample_id, key, link.caller, db, store, settings)


# --- comments ---------------------------------------------------------------------------------


def _under(scope: ShareScope, comment: dict) -> bool:
    """A branch link shows the comments on its branch and the branch's messages, not the sample's own."""
    if scope.branch_key is None:
        return True
    branch = f"{scope.sample_id}:{scope.branch_key}"
    return comment["target_id"] == branch or comment["target_id"].startswith(f"{branch}:")


@router.get("/comments")
def shared_comments(
    link: SharedLink,
    db: DbSession,
    target_type: comments.TargetType | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
) -> dict:
    """As `GET /api/comments`, when the link includes comments; authors without their avatars. An agent's
    reply shows as one (`author.kind` agent, its handle, name and model label), with the mention states of
    the comments that woke it. `threads` gives the state of each listed thread. Never veiled."""
    scope = link.scope
    if not scope.comments:
        raise HTTPException(404, "comments are not shared")
    listed = comments.list_comments(link.caller, db, target_type, target_id, run, sample)
    items = [
        {**item, "author": {**item["author"], "avatar_url": None}}
        for item in listed["items"]
        if _under(scope, item)
    ]
    shared_run = db.get(Run, scope.run_id)
    keys = list(dict.fromkeys((item["target_type"], item["target_id"]) for item in items))
    found = threads.states(db, [(shared_run.project_id, tt, tid) for tt, tid in keys]) if shared_run else {}
    states = {(tt, tid): row for (_, tt, tid), row in found.items()}
    return {
        "items": items,
        "threads": [
            {
                "target_type": tt,
                "target_id": tid,
                "status": states[(tt, tid)].status if (tt, tid) in states else "open",
                "resolved_at": states[(tt, tid)].resolved_at
                if (tt, tid) in states and states[(tt, tid)].status == "resolved"
                else None,
            }
            for tt, tid in keys
        ],
    }
