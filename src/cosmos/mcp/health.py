"""Run and sample health for the MCP tools (`get_health`, `compare_runs`, the `health` filters, the run grid).

The health is what spec 06 stores (docs/SPEC.md "v2: Run health"): `samples.health` and `runs.health`,
computed under the project's rules at load time and when the rules change. These functions only read and
shape it (`source: "stored"`); a tool that shows one run's health calls `cosmos.health.ensure_health`
first, so a run loaded before `0009_health`, or one that missed a rules change, is brought up to date, as
the run and sample pages do. Lists show the stored level, as `GET /api/runs` does.
"""

from __future__ import annotations

from typing import Any, Literal

from sqlalchemy import ColumnElement, and_

from cosmos.models import Run, Sample

Level = Literal["clean", "notice", "dirty"]
LEVELS: tuple[Level, ...] = ("clean", "notice", "dirty")
SOURCE = "stored"


def sample_condition(level: Level) -> ColumnElement[bool]:
    """Samples at `level` (a filter on `Sample`), as `GET /api/runs/{slug}/samples?health=` filters."""
    return Sample.health["level"].astext == level


def run_condition(level: Level) -> ColumnElement[bool]:
    """Ready runs at `level` (a filter on `Run`), as `GET /api/runs?health=` filters."""
    return and_(Run.status == "ready", Run.health["level"].astext == level)


def sample_health(sample: Sample) -> dict[str, Any] | None:
    """`{level, flags: {name: count}, severity: {name: dirty|notice}, source}`, or None until computed."""
    health = sample.health or {}
    if not health:
        return None
    return {
        "level": health.get("level", "clean"),
        "flags": health.get("flags") or {},
        "severity": health.get("severity") or {},
        "source": SOURCE,
    }


def run_health(run: Run) -> dict[str, Any] | None:
    """`{level, flags: {name: samples with it}, severity, samples: {clean, notice, dirty}, warnings, source}`,
    or None until computed and while the run is not ready."""
    health = run.health or {}
    if not health or run.status != "ready":
        return None
    samples = health.get("samples") or {}
    return {
        "level": health.get("level", "clean"),
        "flags": health.get("flags") or {},
        "severity": health.get("severity") or {},
        "samples": {level: samples.get(level, 0) for level in LEVELS},
        "warnings": health.get("warnings", 0),
        "source": SOURCE,
    }
