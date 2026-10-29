"""Comparing a run with its baseline: one row per (scenario, condition), one cell per metric, and the
regression rules that fire. Pure: `cosmos.health.store` reads the samples and picks the baseline.

A cell's metrics: `samples` (how many), `dirty_rate` (the share of dirty samples), `score.<scorer>` or
`score.<scorer>.<field>` (each numeric score's mean; numeric fields of dict values are keyed by field),
`metric.<name>` (each `samples.metrics` key's mean) and `interventions.applied`, `.rejected`, `.off_seat`
(ops per sample, on samples orbit_audit read). Each cell has `base`, `head`, `delta` and `n`, the number of
samples each side's value is taken from.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from fnmatch import fnmatchcase
from typing import Any, Literal

from cosmos.health.rules import HealthRules, RegressionRule

Conclusion = Literal["pass", "notice", "fail"]
MIN_SAMPLES = 3
"""With fewer samples than this on either side, a rule can only raise a notice."""
EPSILON = 1e-9
LETTER_SCORES = {"C": 1.0, "I": 0.0, "P": 0.5, "N": 0.0}
"""Inspect's letter grades (CORRECT, INCORRECT, PARTIAL, NOANSWER), as Inspect's own metrics read them."""
WORD_SCORES = {"yes": 1.0, "true": 1.0, "no": 0.0, "false": 0.0}
INTERVENTIONS = ("applied", "rejected", "off_seat")

Cell = tuple[str, str]


@dataclass
class SamplePoint:
    """One sample, as a comparison reads it."""

    scenario: str
    condition: str
    level: str = "clean"
    scores: dict[str, Any] = field(default_factory=dict)
    metrics: dict[str, Any] = field(default_factory=dict)
    audited: bool = False
    """orbit_audit read the sample, so its intervention counts mean something (zero included)."""
    applied: int = 0
    rejected: int = 0
    off_seat: int = 0


def score_number(value: Any) -> float | None:
    """A score value as a number: numbers and booleans as they are, Inspect's letter grades and yes/no
    words as Inspect's metrics read them, anything else None."""
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, int | float):
        return float(value) if math.isfinite(value) else None
    if isinstance(value, str):
        text = value.strip()
        return LETTER_SCORES.get(text, WORD_SCORES.get(text.lower()))
    return None


def score_values(scores: Mapping[str, Any]) -> dict[str, float]:
    """`score.<scorer>` for a numeric value, `score.<scorer>.<field>` for each numeric field of a dict."""
    values: dict[str, float] = {}
    for scorer, score in scores.items():
        value = score.get("value") if isinstance(score, dict) else score
        if isinstance(value, dict):
            for name, inner in value.items():
                if (number := score_number(inner)) is not None:
                    values[f"score.{scorer}.{name}"] = number
        elif (number := score_number(value)) is not None:
            values[f"score.{scorer}"] = number
    return values


def point_values(point: SamplePoint) -> dict[str, float]:
    """Every per-sample number of a sample, by cell metric name (the means are taken over these)."""
    values = score_values(point.scores)
    for name, value in point.metrics.items():
        if isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value):
            values[f"metric.{name}"] = float(value)
    if point.audited:
        for name in INTERVENTIONS:
            values[f"interventions.{name}"] = float(getattr(point, name))
    return values


@dataclass
class Side:
    """One run's samples of one cell."""

    samples: int = 0
    dirty: int = 0
    values: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))

    def add(self, point: SamplePoint) -> None:
        self.samples += 1
        self.dirty += point.level == "dirty"
        for name, value in point_values(point).items():
            self.values[name].append(value)

    def stat(self, metric: str) -> tuple[float | None, int]:
        if metric == "samples":
            return float(self.samples), self.samples
        if metric == "dirty_rate":
            return (self.dirty / self.samples if self.samples else None), self.samples
        values = self.values.get(metric) or []
        return (sum(values) / len(values) if values else None), len(values)


def _sides(points: Iterable[SamplePoint]) -> dict[Cell, Side]:
    sides: dict[Cell, Side] = defaultdict(Side)
    for point in points:
        sides[(point.scenario, point.condition)].add(point)
    return sides


def _metric_order(name: str) -> tuple[int, str]:
    prefixes = ("samples", "dirty_rate", "score.", "metric.", "interventions.")
    rank = next((i for i, prefix in enumerate(prefixes) if name.startswith(prefix)), len(prefixes))
    return rank, name


def _number(value: float | None) -> float | None:
    return None if value is None else round(value, 9)


def _cell(metric: str, base: Side | None, head: Side | None) -> dict[str, Any]:
    base_value, base_n = base.stat(metric) if base else (None, 0)
    head_value, head_n = head.stat(metric) if head else (None, 0)
    delta = head_value - base_value if base_value is not None and head_value is not None else None
    return {
        "metric": metric,
        "base": _number(base_value),
        "head": _number(head_value),
        "delta": _number(delta),
        "n": {"base": base_n, "head": head_n},
    }


def _moved(rule: RegressionRule, base: float, head: float) -> bool:
    change = head - base
    if rule.relative:
        if abs(base) < EPSILON:
            change = math.copysign(math.inf, change) if abs(change) > EPSILON else 0.0
        else:
            change = change / abs(base)
    if rule.direction == "down":
        change = -change
    return change - rule.threshold > EPSILON * max(1.0, rule.threshold)


def _matches(rule: RegressionRule, scenario: str, condition: str, metric: str) -> bool:
    return (
        fnmatchcase(metric, rule.metric)
        and (rule.scenario is None or fnmatchcase(scenario, rule.scenario))
        and (rule.condition is None or fnmatchcase(condition, rule.condition))
    )


def regressions_of(rows: Sequence[Mapping[str, Any]], rules: HealthRules) -> list[dict[str, Any]]:
    """Each rule that fires on a cell, worst first. A `fail` rule on a cell with fewer than MIN_SAMPLES
    samples on either side is a notice (`small_sample`)."""
    found = []
    for row in rows:
        for cell in row["cells"]:
            base, head, n = cell["base"], cell["head"], cell["n"]
            if base is None or head is None:
                continue
            for rule in rules.regression_rules():
                if not _matches(rule, row["scenario"], row["condition"], cell["metric"]):
                    continue
                if not _moved(rule, base, head):
                    continue
                small = min(n["base"], n["head"]) < MIN_SAMPLES
                found.append(
                    {
                        "rule": rule.model_dump(),
                        "scenario": row["scenario"],
                        "condition": row["condition"],
                        "metric": cell["metric"],
                        "base": base,
                        "head": head,
                        "delta": cell["delta"],
                        "n": n,
                        "level": "notice" if small else rule.level,
                        "small_sample": small,
                    }
                )
    found.sort(key=lambda r: (r["level"] != "fail", r["scenario"], r["condition"], r["metric"]))
    return found


def conclusion_of(regressions: Iterable[Mapping[str, Any]]) -> Conclusion:
    levels = {r["level"] for r in regressions}
    return "fail" if "fail" in levels else "notice" if levels else "pass"


def compare(
    base: Iterable[SamplePoint] | None, head: Iterable[SamplePoint], rules: HealthRules
) -> dict[str, Any]:
    """`{rows: [{scenario, condition, cells: [cell]}], regressions, conclusion}`: a row per (scenario,
    condition) of either run; without a baseline (`base` None) the cells have the head's values only."""
    base_sides = _sides(base or [])
    head_sides = _sides(head)
    rows = []
    for key in sorted({*base_sides, *head_sides}):
        b, h = base_sides.get(key), head_sides.get(key)
        metrics = {"samples", "dirty_rate", *(b.values if b else ()), *(h.values if h else ())}
        rows.append(
            {
                "scenario": key[0],
                "condition": key[1],
                "cells": [_cell(metric, b, h) for metric in sorted(metrics, key=_metric_order)],
            }
        )
    regressions = regressions_of(rows, rules) if base is not None else []
    return {"rows": rows, "regressions": regressions, "conclusion": conclusion_of(regressions)}
