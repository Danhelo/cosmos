"""A run's results by target, and the chance checks tried on them (spec 11 §11.4, docs/SPEC.md "v2: L2
results"): `GET /api/runs/{slug}/results`, `POST .../results/compare`, `GET .../results/checks` and `POST
.../results/holm`.

Any member who can open the run (a viewer too) reads the results and runs checks; every check is kept in
`result_checks`, so the run can say how many were tried. A share link reads the results only
(`cosmos.api.shared`), without checks. The counting is `cosmos.results`, the statistics `cosmos.stats`.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, load_only

from cosmos import stats
from cosmos.api.deps import CallerDep, DbSession
from cosmos.api.shapes import get_run
from cosmos.models import Agent, ResultCheck, Run, Sample, User
from cosmos.projects import Caller
from cosmos.results import ResultsError, Table, results

router = APIRouter(tags=["results"])

MAX_HOLM = 200
"""Checks one Holm family may hold."""
FactorValue = str | int | float | bool | None


def run_samples(db: Session, run: Run) -> list[Sample]:
    return list(
        db.scalars(
            select(Sample)
            .where(Sample.run_id == run.id)
            .options(
                load_only(
                    Sample.id,
                    Sample.scenario,
                    Sample.condition,
                    Sample.facets,
                    Sample.results,
                    Sample.scores,
                    Sample.agent_values,
                    Sample.agent_values_incomplete,
                )
            )
        )
    )


def run_table(
    db: Session,
    run: Run,
    *,
    measure: str | None = None,
    count_as: str | None = None,
    rows: str | None = None,
    cols: str | None = None,
    targets: list[str] | None = None,
) -> Table:
    """The results table of a run (422 for a measure, factor or count rule it does not have)."""
    try:
        return results(
            run_samples(db, run),
            run.factors,
            measure=measure,
            count_as=count_as,
            rows=rows,
            cols=cols,
            targets=targets,
        )
    except ResultsError as exc:
        raise HTTPException(422, str(exc)) from None


def check_count(db: Session, run: Run) -> int:
    return db.scalar(select(func.count()).select_from(ResultCheck).where(ResultCheck.run_id == run.id)) or 0


def _targets(value: str | None) -> list[str] | None:
    names = [t.strip() for t in (value or "").split(",") if t.strip()]
    return names or None


def results_json(db: Session, run: Run, table: Table, *, checks: bool) -> dict[str, Any]:
    """`Results`: the table, and how many checks were tried on the run (null through a share link)."""
    return {**table.json(), "checks": check_count(db, run) if checks else None}


@router.get("/api/runs/{slug}/results")
def get_results(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    measure: Annotated[str | None, Query(max_length=200)] = None,
    count_as: Annotated[str | None, Query(max_length=200)] = None,
    rows: Annotated[str | None, Query(max_length=200)] = None,
    cols: Annotated[
        str | None, Query(max_length=200, description="A factor key; empty for no columns.")
    ] = None,
    targets: Annotated[str | None, Query(max_length=2000, description="Agents, comma-separated.")] = None,
) -> dict:
    """The run's cells of one measure: k of n per row value x column value x target."""
    run = get_run(db, slug, caller)
    table = run_table(
        db, run, measure=measure, count_as=count_as, rows=rows, cols=cols, targets=_targets(targets)
    )
    return results_json(db, run, table, checks=caller.share is None)


# --- checks ---------------------------------------------------------------------------------


class Cell(BaseModel):
    model_config = ConfigDict(extra="forbid")

    row: FactorValue = None
    col: FactorValue = None


class CompareBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    measure: str = Field(min_length=1, max_length=200)
    count_as: str | None = Field(None, max_length=200)
    rows: str | None = Field(None, max_length=200)
    cols: str | None = Field(None, max_length=200)
    target: str = Field(min_length=1, max_length=200)
    a: Cell
    b: Cell


class HolmBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    check_ids: list[int] = Field(min_length=1, max_length=MAX_HOLM)


def _side(table: Table, cell: Cell) -> dict[str, Any]:
    """A check's cell as stored: its factor values and keys, their labels and the count rule."""

    def label(values: list[dict[str, Any]], value: Any) -> str:
        return next((v["label"] for v in values if v["value"] == value), str(value))

    return {
        "rows": table.rows_by.key if table.rows_by else None,
        "row": cell.row,
        "row_label": label(table.rows, cell.row),
        "cols": table.cols_by.key if table.cols_by else None,
        "col": cell.col,
        "col_label": label(table.cols, cell.col),
        "count_as": table.count_as,
    }


def compare(
    db: Session,
    run: Run,
    caller: Caller,
    body: CompareBody,
    *,
    agent_id: int | None = None,
) -> dict[str, Any]:
    """Fisher's exact test between two cells of one target, logged as a check by the caller (or `agent_id`).
    422 for a cell that is not in the table or has no samples."""
    table = run_table(
        db,
        run,
        measure=body.measure,
        count_as=body.count_as,
        rows=body.rows,
        cols=body.cols,
        targets=[body.target],
    )
    if body.target not in table.targets:
        raise HTTPException(422, f"target {body.target!r} has no values of {body.measure!r}")
    a, b = table.cell(body.target, body.a.row, body.a.col), table.cell(body.target, body.b.row, body.b.col)
    if a is None or b is None:
        raise HTTPException(422, "no such cell: pick a row and column value of the table")
    if (a["row"], a["col"]) == (b["row"], b["col"]):
        raise HTTPException(422, "pick two different cells")
    if not a["n"] or not b["n"]:
        raise HTTPException(422, "a cell has no samples with a value")
    p = stats.fisher_p(a["k"], a["n"], b["k"], b["n"])
    check = ResultCheck(
        run_id=run.id,
        user_id=caller.user.id if caller.user is not None and agent_id is None else None,
        agent_id=agent_id,
        measure=table.measure,
        target=body.target,
        a=_side(table, body.a),
        b=_side(table, body.b),
        k_a=a["k"],
        n_a=a["n"],
        k_b=b["k"],
        n_b=b["n"],
        p=p,
    )
    db.add(check)
    db.commit()
    return {
        "k_a": a["k"],
        "n_a": a["n"],
        "k_b": b["k"],
        "n_b": b["n"],
        "p": p,
        "smallest_k_a": stats.smallest_k(b["k"], b["n"], a["n"]),
        "check_id": check.id,
        "checks": check_count(db, run),
    }


def check_json(check: ResultCheck, users: dict[int, str], agents: dict[int, str]) -> dict[str, Any]:
    if check.agent_id is not None and check.agent_id in agents:
        author: dict[str, Any] | None = {"kind": "agent", "name": agents[check.agent_id]}
    elif check.user_id is not None and check.user_id in users:
        author = {"kind": "user", "name": users[check.user_id]}
    else:
        author = None
    return {
        "id": check.id,
        "measure": check.measure,
        "target": check.target,
        "count_as": (check.a or {}).get("count_as"),
        "a": check.a,
        "b": check.b,
        "k_a": check.k_a,
        "n_a": check.n_a,
        "k_b": check.k_b,
        "n_b": check.n_b,
        "p": check.p,
        # every check in cosmos is a lead until runs state pre-registered comparisons (spec 11, question 1)
        "label": "lead",
        "author": author,
        "created_at": check.created_at,
    }


def checks_of(db: Session, run: Run, ids: list[int] | None = None) -> list[dict[str, Any]]:
    query = select(ResultCheck).where(ResultCheck.run_id == run.id)
    if ids is not None:
        query = query.where(ResultCheck.id.in_(ids))
    rows = list(db.scalars(query.order_by(ResultCheck.created_at.desc(), ResultCheck.id.desc())))
    user_ids = {c.user_id for c in rows if c.user_id is not None}
    agent_ids = {c.agent_id for c in rows if c.agent_id is not None}
    users = (
        dict(db.execute(select(User.id, User.login).where(User.id.in_(user_ids))).all()) if user_ids else {}
    )
    agents = (
        dict(db.execute(select(Agent.id, Agent.handle).where(Agent.id.in_(agent_ids))).all())
        if agent_ids
        else {}
    )
    return [check_json(c, users, agents) for c in rows]


def holm_family(db: Session, run: Run, check_ids: list[int]) -> dict[str, Any]:
    """Holm-adjusted p of the run's checks `check_ids`, in the order given (422 for an id that repeats or
    is not one of the run's checks)."""
    if len(set(check_ids)) != len(check_ids):
        raise HTTPException(422, "a check is in the family twice")
    found = {c["id"]: c for c in checks_of(db, run, check_ids)}
    missing = [i for i in check_ids if i not in found]
    if missing:
        raise HTTPException(422, f"not checks of this run: {', '.join(map(str, missing))}")
    raw = [found[i]["p"] for i in check_ids]
    adjusted = stats.holm(raw)
    return {
        "items": [
            {"check_id": i, "p": p, "p_holm": h} for i, p, h in zip(check_ids, raw, adjusted, strict=True)
        ]
    }


def _member_run(db: Session, slug: str, caller: Caller) -> Run:
    """The run, for a member: a share link reads results only (its routes do not reach these)."""
    if caller.share is not None:
        raise HTTPException(404, "run not found")
    return get_run(db, slug, caller)


@router.post("/api/runs/{slug}/results/compare")
def compare_cells(slug: str, body: CompareBody, caller: CallerDep, db: DbSession) -> dict:
    """Fisher's exact test between two cells; logged as a check."""
    return compare(db, _member_run(db, slug, caller), caller, body)


@router.get("/api/runs/{slug}/results/checks")
def list_checks(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """Every check tried on the run, newest first."""
    items = checks_of(db, _member_run(db, slug, caller))
    return {"items": items, "total": len(items)}


@router.post("/api/runs/{slug}/results/holm")
def holm_checks(slug: str, body: HolmBody, caller: CallerDep, db: DbSession) -> dict:
    """Holm-adjusted p for a family of the run's checks."""
    return holm_family(db, _member_run(db, slug, caller), body.check_ids)
