"""Run and sample health for the MCP tools (`get_health`, the `health` filters, the run grid).

Spec 06 (docs/specs/06-health.md) computes health at load time and stores it (`samples.health`,
`runs.health`), with project rules and a baseline comparison. Until it is in, this module derives the flags
the stored data already shows, on the fly, with 06's default severities:

- dirty: `error` (the sample errored), `limit` (an Inspect limit stopped it), `parse_warning` (run warnings);
- notice: `rejected_ops` and `off_seat` (non-replayed interventions);

and `comparison` is None. Every result says `source: "derived"`.

TODO(integrator): with spec 06 merged, read `Sample.health` / `Run.health` here (`source: "stored"`), filter
on their `level`, and fill `comparison` from 06's `compare` (auto baseline). The functions' names and shapes
are the seam: the tools only call `sample_health`, `run_health`, `sample_condition` and `run_condition`.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Any, Literal

from sqlalchemy import ColumnElement, and_, case, exists, func, not_, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from cosmos.models import Intervention, Run, Sample

Level = Literal["clean", "notice", "dirty"]
LEVELS: tuple[Level, ...] = ("clean", "notice", "dirty")
SOURCE = "derived"


def _limit_hit() -> ColumnElement[bool]:
    return and_(Sample.limit_hit.is_not(None), Sample.limit_hit != func.cast("null", JSONB))


def _dirty_sample() -> ColumnElement[bool]:
    return or_(and_(Sample.error.is_not(None), Sample.error != ""), _limit_hit())


def _noticed_ops() -> ColumnElement[bool]:
    return exists(
        select(Intervention.id).where(
            Intervention.sample_fk == Sample.id,
            Intervention.replayed.is_(False),
            or_(Intervention.outcome == "rejected", Intervention.off_seat.is_(True)),
        )
    )


def _warnings() -> ColumnElement[int]:
    counted = Run.summary["warning_count"].as_integer()
    listed = func.jsonb_array_length(func.coalesce(Run.summary["warnings"], func.cast("[]", JSONB)))
    return func.coalesce(counted, listed, 0)


def sample_condition(level: Level) -> ColumnElement[bool]:
    """Samples at `level` (a filter on `Sample`)."""
    dirty = _dirty_sample()
    if level == "dirty":
        return dirty
    if level == "notice":
        return and_(not_(dirty), _noticed_ops())
    return and_(not_(dirty), not_(_noticed_ops()))


def run_condition(level: Level) -> ColumnElement[bool]:
    """Runs at `level` (a filter on `Run`): dirty with a dirty sample or warnings, notice with a noticed one."""
    dirty = or_(_warnings() > 0, exists(select(Sample.id).where(Sample.run_id == Run.id, _dirty_sample())))
    noticed = exists(select(Sample.id).where(Sample.run_id == Run.id, _noticed_ops()))
    if level == "dirty":
        return dirty
    if level == "notice":
        return and_(not_(dirty), noticed)
    return and_(not_(dirty), not_(noticed))


def _level(flags: dict[str, int]) -> Level:
    if flags.get("error") or flags.get("limit") or flags.get("parse_warning"):
        return "dirty"
    if flags.get("rejected_ops") or flags.get("off_seat"):
        return "notice"
    return "clean"


def _op_counts(db: Session, sample_ids: Sequence[int]) -> dict[int, tuple[int, int]]:
    """{sample id: (rejected ops, off-seat ops)}, replayed records left out."""
    if not sample_ids:
        return {}
    rows = db.execute(
        select(
            Intervention.sample_fk,
            func.count(case((Intervention.outcome == "rejected", 1))),
            func.count(case((Intervention.off_seat.is_(True), 1))),
        )
        .where(Intervention.sample_fk.in_(sample_ids), Intervention.replayed.is_(False))
        .group_by(Intervention.sample_fk)
    )
    return {sample_id: (rejected, off_seat) for sample_id, rejected, off_seat in rows}


def sample_health(db: Session, samples: Iterable[Sample]) -> dict[int, dict[str, Any]]:
    """{sample id: {level, flags: {name: count}, source}} for each sample."""
    samples = list(samples)
    ops = _op_counts(db, [s.id for s in samples])
    result = {}
    for sample in samples:
        rejected, off_seat = ops.get(sample.id, (0, 0))
        flags = {
            "error": int(bool(sample.error)),
            "limit": int(bool(sample.limit_hit)),
            "rejected_ops": rejected,
            "off_seat": off_seat,
        }
        flags = {name: n for name, n in flags.items() if n}
        result[sample.id] = {"level": _level(flags), "flags": flags, "source": SOURCE}
    return result


def run_health(db: Session, runs: Iterable[Run]) -> dict[int, dict[str, Any]]:
    """{run id: {level, flags: {name: count}, samples: {clean, notice, dirty}, source}} for each run."""
    runs = list(runs)
    if not runs:
        return {}
    dirty, noticed = _dirty_sample(), _noticed_ops()
    rows = db.execute(
        select(
            Sample.run_id,
            func.count(Sample.id),
            func.count(case((dirty, 1))),
            func.count(case((and_(not_(dirty), noticed), 1))),
            func.count(case((and_(Sample.error.is_not(None), Sample.error != ""), 1))),
            func.count(case((_limit_hit(), 1))),
        )
        .where(Sample.run_id.in_([run.id for run in runs]))
        .group_by(Sample.run_id)
    )
    counts = {row[0]: row[1:] for row in rows}
    ops = dict(
        db.execute(
            select(Sample.run_id, func.count(Intervention.id))
            .join(Intervention, Intervention.sample_fk == Sample.id)
            .where(
                Sample.run_id.in_([run.id for run in runs]),
                Intervention.replayed.is_(False),
                Intervention.off_seat.is_(True),
            )
            .group_by(Sample.run_id)
        ).all()
    )
    result = {}
    for run in runs:
        total, n_dirty, n_notice, errors, limits = counts.get(run.id, (0, 0, 0, 0, 0))
        summary = run.summary or {}
        flags = {
            "error": errors,
            "limit": limits,
            "parse_warning": summary.get("warning_count", len(summary.get("warnings", []))),
            "rejected_ops": (summary.get("interventions") or {}).get("rejected", 0),
            "off_seat": ops.get(run.id, 0),
        }
        flags = {name: n for name, n in flags.items() if n}
        samples = {"clean": total - n_dirty - n_notice, "notice": n_notice, "dirty": n_dirty}
        result[run.id] = {"level": _level(flags), "flags": flags, "samples": samples, "source": SOURCE}
    return result
