"""A run's results by target (spec 11 §11.4): per-agent values counted into cells of two factors.

Pure: it reads samples' `agent_values`, `agent_values_incomplete`, `facets`, `results`, `scenario` and
`condition`, and the run's `factors`, and touches no database. `cosmos.api.results` and the MCP tools
`get_results` and `compare_cells` call it.

- **Measures**: every key of the samples' `agent_values` (`post_judge`, `outcome.uses`, ...), with its kind
  (`number`, `bool` or `text`, from the values it takes) and the scorers it comes from.
- **Factors**: the run's `factors` (spec 11 §11.3), each sample's value in `facets.factors`. A run without
  them falls back to one factor `variant` (the `l2.variant_id` facet) when its samples have one, else to
  `scenario` and `condition`.
- **Count as**: which values count as a hit: `>0` (or `>=`, `<`, `<=`, `=` and a number) for numbers, `true`
  or `false` for booleans, an answer for text.
- **Cells**: one per row value x column value x target: `k` hits of `n` samples with a value for the
  target, `incomplete` the samples whose value is null (scored incomplete), and the ids of the `n` samples.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

Kind = Literal["number", "bool", "text"]
COMPARISON = re.compile(r"^\s*(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*$")
MAX_TARGETS = 50


class ResultsError(ValueError):
    """A request the results cannot answer (an unknown measure or factor, a bad count rule): a 422."""


class SampleLike(Protocol):
    id: int
    scenario: str
    condition: str
    facets: dict[str, Any] | None
    results: dict[str, Any] | None
    scores: dict[str, Any] | None
    agent_values: dict[str, Any] | None
    agent_values_incomplete: dict[str, Any] | None


@dataclass(frozen=True)
class Factor:
    key: str
    label: str
    values: list[dict[str, Any]]
    """[{value, label}] in the order the run gives them."""
    source: str

    def json(self) -> dict[str, Any]:
        return {"key": self.key, "label": self.label, "values": self.values, "source": self.source}


def _number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _kind(values: Iterable[Any]) -> Kind:
    seen = [v for v in values if v is not None]
    if seen and all(isinstance(v, bool) for v in seen):
        return "bool"
    if seen and all(_number(v) for v in seen):
        return "number"
    return "text"


def _values(samples: Iterable[SampleLike], measure: str) -> list[Any]:
    out = []
    for sample in samples:
        for values in (sample.agent_values or {}).values():
            if isinstance(values, dict) and measure in values:
                out.append(values[measure])
    return out


def measures(samples: Sequence[SampleLike]) -> list[dict[str, Any]]:
    """`RunDetail.measures`: `[{key, kind, scorers}]`, by key. `scorers` are the sample scores the key
    comes from: its first part when that is a scorer (`post_judge`, `probe`), and for an `outcome.*` field
    the scorers whose metadata carries the agents' outcome (else none: it comes from the results rows)."""
    keys: set[str] = set()
    names: set[str] = set()
    outcome_from: set[str] = set()
    for sample in samples:
        for values in (sample.agent_values or {}).values():
            if isinstance(values, dict):
                keys.update(k for k in values if isinstance(k, str))
        for name, carries in scorer_sources(sample.scores).items():
            names.add(name)
            if carries:
                outcome_from.add(name)
    out = []
    for key in sorted(keys):
        head = key.split(".", 1)[0]
        scorers = sorted(outcome_from) if head == "outcome" else ([head] if head in names else [])
        out.append({"key": key, "kind": _kind(_values(samples, key)), "scorers": scorers})
    return out


def scorer_sources(scores: dict[str, Any] | None) -> dict[str, bool]:
    """{scorer: carries metadata.agents.<agent>.outcome} of one sample's scores, for `measures`."""
    out = {}
    for name, score in (scores or {}).items():
        meta = score.get("metadata") if isinstance(score, dict) else None
        agents = meta.get("agents") if isinstance(meta, dict) else None
        out[name] = isinstance(agents, dict) and any(
            isinstance(v, dict) and isinstance(v.get("outcome"), dict) for v in agents.values()
        )
    return out


def default_measure(found: Sequence[dict[str, Any]]) -> str | None:
    """The first numeric `outcome.*` field, else `post_judge`, else the first measure."""
    keys = [m["key"] for m in found]
    numeric = [m["key"] for m in found if m["kind"] == "number" and m["key"].startswith("outcome.")]
    if numeric:
        return numeric[0]
    if "post_judge" in keys:
        return "post_judge"
    return keys[0] if keys else None


# --- counting -------------------------------------------------------------------------------


def default_count_as(kind: Kind, values: Iterable[Any]) -> str:
    if kind == "number":
        return ">0"
    if kind == "bool":
        return "true"
    common = Counter(v for v in values if isinstance(v, str))
    if not common:
        return ""
    return min(common.items(), key=lambda item: (-item[1], item[0]))[0]


def hit_rule(kind: Kind, count_as: str) -> Any:
    """`value -> counts as a hit`, for a measure of `kind`; ResultsError for a rule that does not fit it."""
    if kind == "number":
        match = COMPARISON.match(count_as)
        if not match:
            raise ResultsError(f"count_as {count_as!r} is not a comparison like >0 or >=2")
        op, bound = match.group(1), float(match.group(2))
        compare = {
            ">": lambda v: v > bound,
            ">=": lambda v: v >= bound,
            "<": lambda v: v < bound,
            "<=": lambda v: v <= bound,
            "=": lambda v: v == bound,
        }[op]
        return lambda v: _number(v) and compare(v)
    if kind == "bool":
        if count_as not in ("true", "false"):
            raise ResultsError(f"count_as {count_as!r} must be true or false for this measure")
        wanted = count_as == "true"
        return lambda v: isinstance(v, bool) and v is wanted
    return lambda v: str(v) == count_as


# --- factors --------------------------------------------------------------------------------


def _label(value: Any) -> str:
    return value if isinstance(value, str) else str(value)


def _fallback(samples: Sequence[SampleLike]) -> list[Factor]:
    variants = [(s.facets or {}).get("l2.variant_id") for s in samples]
    if any(isinstance(v, str) for v in variants):
        values = sorted({v for v in variants if isinstance(v, str)})
        return [Factor("variant", "variant", [{"value": v, "label": v} for v in values], "l2.variant_id")]
    out = []
    for key in ("scenario", "condition"):
        values = sorted({getattr(s, key) for s in samples})
        out.append(Factor(key, key, [{"value": v, "label": v} for v in values], key))
    return out


def run_factors(stored: Any, samples: Sequence[SampleLike]) -> list[Factor]:
    """The run's factors (`runs.factors`), else the fallback; malformed entries are left out."""
    out = []
    for entry in stored if isinstance(stored, list) else []:
        if not isinstance(entry, dict) or not isinstance(entry.get("key"), str):
            continue
        values = [
            {"value": v["value"], "label": _label(v.get("label", v["value"]))}
            for v in entry.get("values") or []
            if isinstance(v, dict) and "value" in v
        ]
        source = entry.get("source")
        out.append(
            Factor(
                entry["key"],
                _label(entry.get("label") or entry["key"]),
                values,
                source if isinstance(source, str) else "",
            )
        )
    return out or _fallback(samples)


def factor_value(sample: SampleLike, factor: Factor) -> Any:
    if factor.source == "l2.variant_id" and factor.key == "variant":
        return (sample.facets or {}).get("l2.variant_id")
    if factor.key in ("scenario", "condition") and factor.source == factor.key:
        return getattr(sample, factor.key)
    stored = (sample.facets or {}).get("factors")
    return stored.get(factor.key) if isinstance(stored, dict) else None


def ranked(factors: Sequence[Factor]) -> list[str]:
    """Factor keys, most values first (the defaults take the first two); the run's order breaks ties."""
    order = sorted(range(len(factors)), key=lambda i: (-len(factors[i].values), i))
    return [factors[i].key for i in order]


def seats(samples: Iterable[SampleLike]) -> set[str]:
    out = set()
    for sample in samples:
        seat = (sample.results or {}).get("seat") if isinstance(sample.results, dict) else None
        if isinstance(seat, str):
            out.add(seat)
    return out


# --- the table ------------------------------------------------------------------------------


@dataclass
class Table:
    measure: str
    kind: Kind
    count_as: str
    rows_by: Factor | None
    cols_by: Factor | None
    factors: list[Factor]
    agents: list[dict[str, Any]]
    rows: list[dict[str, Any]]
    cols: list[dict[str, Any]]
    targets: list[str]
    cells: list[dict[str, Any]]

    def json(self) -> dict[str, Any]:
        return {
            "measure": self.measure,
            "kind": self.kind,
            "count_as": self.count_as,
            "rows_by": self.rows_by.key if self.rows_by else None,
            "cols_by": self.cols_by.key if self.cols_by else None,
            "factors": [f.json() for f in self.factors],
            "agents": self.agents,
            "rows": self.rows,
            "cols": self.cols,
            "targets": self.targets,
            "cells": self.cells,
        }

    def cell(self, target: str, row: Any, col: Any) -> dict[str, Any] | None:
        return next(
            (c for c in self.cells if c["target"] == target and c["row"] == row and c["col"] == col), None
        )


ALL = {"value": None, "label": "all"}


def _pick(factors: Sequence[Factor], key: str | None, what: str) -> Factor | None:
    if key is None:
        return None
    found = next((f for f in factors if f.key == key), None)
    if found is None:
        raise ResultsError(f"{what}: no factor {key!r} in this run")
    return found


def results(
    samples: Sequence[SampleLike],
    stored_factors: Any,
    *,
    measure: str | None = None,
    count_as: str | None = None,
    rows: str | None = None,
    cols: str | None = None,
    targets: Sequence[str] | None = None,
) -> Table:
    """The cells of `measure` by `rows` x `cols` for each target. Defaults: `default_measure`, its kind's
    `default_count_as`, the two factors `ranked` first, and every agent with a value but the seats. `cols` may be the empty
    string for no column factor (one column, `all`)."""
    found = measures(samples)
    measure = measure or default_measure(found)
    if measure is None or measure not in {m["key"] for m in found}:
        raise ResultsError(f"measure {measure!r}: no sample has a value for it" if measure else "no measures")
    kind = next(m["kind"] for m in found if m["key"] == measure)
    seen = _values(samples, measure)
    count_as = default_count_as(kind, seen) if count_as is None or count_as == "" else count_as
    hit = hit_rule(kind, count_as)
    factors = run_factors(stored_factors, samples)
    order = ranked(factors)
    rows_by = _pick(factors, rows or (order[0] if order else None), "rows")
    if cols == "":
        cols_by = None
    elif cols:
        cols_by = _pick(factors, cols, "cols")
    else:
        cols_by = _pick(
            factors, next((k for k in order if rows_by is None or k != rows_by.key), None), "cols"
        )
    if rows_by is not None and cols_by is not None and rows_by.key == cols_by.key:
        raise ResultsError("rows and cols must be different factors")
    seat_names = seats(samples)
    names = sorted(
        {
            agent
            for s in samples
            for agent, values in (s.agent_values or {}).items()
            if isinstance(values, dict) and measure in values
        }
        | {
            agent
            for s in samples
            for agent, reasons in (s.agent_values_incomplete or {}).items()
            if isinstance(reasons, dict) and measure in reasons
        }
    )
    agents = [{"name": n, "seat": n in seat_names} for n in names]
    if targets:
        chosen = [t for t in dict.fromkeys(targets) if t in names][:MAX_TARGETS]
    else:
        chosen = [n for n in names if n not in seat_names]
    row_values = rows_by.values if rows_by else [ALL]
    col_values = cols_by.values if cols_by else [ALL]
    cells: dict[tuple[str, Any, Any], dict[str, Any]] = {}
    for target in chosen:
        for r in row_values:
            for c in col_values:
                cells[(target, _hashable(r["value"]), _hashable(c["value"]))] = {
                    "row": r["value"],
                    "col": c["value"],
                    "target": target,
                    "k": 0,
                    "n": 0,
                    "incomplete": 0,
                    "sample_ids": [],
                }
    for sample in sorted(samples, key=lambda s: s.id):
        r = factor_value(sample, rows_by) if rows_by else None
        c = factor_value(sample, cols_by) if cols_by else None
        values = sample.agent_values or {}
        missing = sample.agent_values_incomplete or {}
        for target in chosen:
            cell = cells.get((target, _hashable(r), _hashable(c)))
            if cell is None:
                continue
            mine = values.get(target) if isinstance(values.get(target), dict) else {}
            reasons = missing.get(target) if isinstance(missing.get(target), dict) else {}
            if measure in mine and mine[measure] is not None:
                cell["n"] += 1
                cell["sample_ids"].append(sample.id)
                if hit(mine[measure]):
                    cell["k"] += 1
            elif measure in mine or measure in reasons:
                cell["incomplete"] += 1
    return Table(
        measure=measure,
        kind=kind,
        count_as=count_as,
        rows_by=rows_by,
        cols_by=cols_by,
        factors=factors,
        agents=agents,
        rows=list(row_values),
        cols=list(col_values),
        targets=chosen,
        cells=list(cells.values()),
    )


def _hashable(value: Any) -> Any:
    """A factor value as a dict key (values are JSON scalars; anything else is compared as its text)."""
    return value if value is None or isinstance(value, str | int | float | bool) else repr(value)


def measure_values(sample: SampleLike, measure: str) -> dict[str, Any]:
    """`SampleSummary.agent_values` for one measure: `{agent: value}`, null when incomplete; agents without
    the measure are left out."""
    out: dict[str, Any] = {}
    for agent, values in (sample.agent_values or {}).items():
        if isinstance(values, dict) and measure in values:
            out[agent] = values[measure]
    for agent, reasons in (sample.agent_values_incomplete or {}).items():
        if isinstance(reasons, dict) and measure in reasons:
            out.setdefault(agent, None)
    return out
