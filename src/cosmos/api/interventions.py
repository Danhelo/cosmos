"""Intervention audit across runs, with facet counts.

Each facet is counted with every filter applied except its own, so the counts show what picking
another value of that facet would give. Only projects the caller can open are counted.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Query
from sqlalchemy import ColumnElement, Select, func, or_, select

from cosmos.api.deps import CallerDep, DbSession
from cosmos.api.shapes import MAX_LIMIT, intervention_json
from cosmos.models import Commit, Intervention, Run, Sample

router = APIRouter(tags=["interventions"])

FACETS = {
    "op": Intervention.op,
    "outcome": Intervention.outcome,
    "actor": Intervention.actor,
    "off_seat": Intervention.off_seat,
}


def _joined(query: Select) -> Select:
    return (
        query.join(Sample, Sample.id == Intervention.sample_fk)
        .join(Run, Run.id == Sample.run_id)
        .outerjoin(Commit, Commit.id == Run.commit_id)
        .where(Run.deleted_at.is_(None))
    )


def _facet_key(value: Any) -> str:
    return str(value).lower() if isinstance(value, bool) else str(value)


@router.get("/api/interventions")
def list_interventions(
    caller: CallerDep,
    db: DbSession,
    project: str | None = None,
    run: str | None = None,
    pr: int | None = None,
    sha: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    op: str | None = None,
    outcome: str | None = None,
    actor: str | None = None,
    off_seat: bool | None = None,
    include_replayed: bool = False,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    common: list[ColumnElement[bool]] = [Run.project_id.in_(caller.scope(project))]
    if not include_replayed:
        common.append(Intervention.replayed.is_(False))
    if run:
        common.append(Run.slug == run)
    if pr is not None:
        common.append(or_(Commit.pr == pr, Run.manifest["pr"].astext == str(pr)))
    if sha and sha.strip():
        common.append(Commit.sha.startswith(sha.strip().lower()))
    if scenario:
        common.append(Sample.scenario == scenario)
    if condition:
        common.append(Sample.condition == condition)
    chosen = {"op": op, "outcome": outcome, "actor": actor, "off_seat": off_seat}
    facet_filters = {name: FACETS[name] == value for name, value in chosen.items() if value not in (None, "")}

    where = [*common, *facet_filters.values()]
    rows_query = _joined(
        select(
            Intervention,
            Run.project_id,
            Run.slug,
            Sample.id,
            Sample.scenario,
            Sample.condition,
            Sample.epoch,
            Sample.seat,
        )
    ).where(*where)
    total = db.scalar(_joined(select(func.count(Intervention.id))).where(*where))
    rows = db.execute(
        rows_query.order_by(
            Run.created_at.desc(),
            Run.id.desc(),
            Sample.scenario,
            Sample.condition,
            Sample.epoch,
            Sample.id,
            Intervention.branch_key,
            Intervention.sequence,
            Intervention.id,
        )
        .limit(limit)
        .offset(offset)
    )
    items = [
        {
            **intervention_json(record),
            "project": caller.slug(project_id),
            "run_slug": slug,
            "sample_id": sample_id,
            "scenario": sample_scenario,
            "condition": sample_condition,
            "epoch": epoch,
            "seat": seat,
        }
        for record, project_id, slug, sample_id, sample_scenario, sample_condition, epoch, seat in rows
    ]

    facets: dict[str, dict[str, int]] = {}
    for name, column in FACETS.items():
        others = [clause for other, clause in facet_filters.items() if other != name]
        counts = db.execute(
            _joined(select(column, func.count(Intervention.id))).where(*common, *others).group_by(column)
        )
        facets[name] = {_facet_key(value): n for value, n in sorted(counts, key=lambda r: (-r[1], str(r[0])))}
    return {"items": items, "total": total, "facets": facets}
