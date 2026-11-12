"""Intervention audit across runs, with facet counts.

Each facet is counted with every filter applied except its own, so the counts show what picking
another value of that facet would give. Only projects the caller can open are counted. `q` finds words in an
op's reason, payload, original or replacement (the search page's event mode and saved searches).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import APIRouter, Query
from sqlalchemy import ColumnElement, Select, Text, cast, func, or_, select
from sqlalchemy.orm import Session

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


@dataclass(frozen=True)
class AuditFilters:
    """The filters of `/api/interventions` (saved searches in event mode store the same)."""

    run: str | None = None
    pr: int | None = None
    sha: str | None = None
    scenario: str | None = None
    condition: str | None = None
    op: str | None = None
    outcome: str | None = None
    actor: str | None = None
    off_seat: bool | None = None
    include_replayed: bool = False
    q: str | None = None


def audit_clauses(
    project_ids: list[int], filters: AuditFilters
) -> tuple[list[ColumnElement[bool]], dict[str, ColumnElement[bool]]]:
    """(the filters that are not facets, {facet: its filter}) over interventions joined as `_joined` does."""
    common: list[ColumnElement[bool]] = [Run.project_id.in_(project_ids)]
    if not filters.include_replayed:
        common.append(Intervention.replayed.is_(False))
    if filters.run:
        common.append(Run.slug == filters.run)
    if filters.pr is not None:
        common.append(or_(Commit.pr == filters.pr, Run.manifest["pr"].astext == str(filters.pr)))
    if filters.sha and filters.sha.strip():
        common.append(Commit.sha.startswith(filters.sha.strip().lower()))
    if filters.scenario:
        common.append(Sample.scenario == filters.scenario)
    if filters.condition:
        common.append(Sample.condition == filters.condition)
    if filters.q and filters.q.strip():
        words = "%" + filters.q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        common.append(
            or_(
                Intervention.reason.ilike(words),
                cast(Intervention.payload, Text).ilike(words),
                cast(Intervention.original, Text).ilike(words),
                cast(Intervention.replacement, Text).ilike(words),
            )
        )
    chosen = {name: getattr(filters, name) for name in FACETS}
    facet_filters = {name: FACETS[name] == value for name, value in chosen.items() if value not in (None, "")}
    return common, facet_filters


def count_interventions(db: Session, project_ids: list[int], filters: AuditFilters) -> int:
    common, facet_filters = audit_clauses(project_ids, filters)
    return (
        db.scalar(_joined(select(func.count(Intervention.id))).where(*common, *facet_filters.values())) or 0
    )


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
    q: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    filters = AuditFilters(
        run, pr, sha, scenario, condition, op, outcome, actor, off_seat, include_replayed, q
    )
    common, facet_filters = audit_clauses(caller.scope(project), filters)
    common.append(caller.shown_runs())
    where = [*common, *facet_filters.values()]
    rows_query = _joined(
        select(
            Intervention,
            Run.project_id,
            Run.slug,
            Run.name,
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
            "run_name": run_name,
            "sample_id": sample_id,
            "scenario": sample_scenario,
            "condition": sample_condition,
            "epoch": epoch,
            "seat": seat,
        }
        for record, project_id, slug, run_name, sample_id, sample_scenario, sample_condition, epoch, seat in rows
    ]

    facets: dict[str, dict[str, int]] = {}
    for name, column in FACETS.items():
        others = [clause for other, clause in facet_filters.items() if other != name]
        counts = db.execute(
            _joined(select(column, func.count(Intervention.id))).where(*common, *others).group_by(column)
        )
        facets[name] = {_facet_key(value): n for value, n in sorted(counts, key=lambda r: (-r[1], str(r[0])))}
    return {"items": items, "total": total, "facets": facets}
