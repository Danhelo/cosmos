"""Figure twins (docs/specs/16-reports.md §4.4): a comparison figure of the auditor's, drawn again from the logs.
Pure: the service hands in what the study's logs say through `TwinFacts`.

An image listed in the audit's `study/figures.json` (§4.6) has a twin. For each target of the entry (then any
other target with values in side a's samples, as `Results.compare` orders them; `MAX_TARGETS` in all), side a
and side b are counted as a claim's recount counts them (`claims.measure_of`, `claims.count`), with the 95%
Wilson interval (`stats.wilson`). `differs` lists every target and side whose `{k, n}` is not the entry's. When
cosmos cannot count the comparison the twin is not drawable, with a reason classified from the entry's basis,
never from `measure_of`'s words: `rounds`, `counts` (the counts scorer), `scorer` (another scorer with no k of
n), `no_runs` (no ready experiment run has a variant) or `adoption` (a probe with no adopting answer for a
target). An image not in `figures.json` has no twin. Every name a twin sends (variants, targets, the measure,
a reason's scorer) is cut to `refs.MAX_NAME`: `figures.json` is uploaded.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from cosmos import stats
from cosmos.claims import Basis
from cosmos.reports.refs import name

SIDES = ("a", "b")
MAX_TARGETS = 50
"""Targets one twin counts: the entry's first, then side a's others. A scenario has a handful of agents;
figures.json is uploaded, so what it lists must not decide how much a read counts."""


@dataclass
class TwinFacts:
    variants: set[str]
    """Variants with samples in the study's ready experiment runs."""
    targets_of: Callable[[str], list[str]]
    """The target agents with values in a variant's samples, in the order they first appear."""
    count: Callable[[Basis, str, str], dict[str, Any] | None]
    """`(basis, variant, target)` → `{k, n, incomplete, measure, url}`, or None when it cannot be counted."""
    call_url: Callable[[int], str | None]


def entries(figures: Any) -> dict[str, dict[str, Any]]:
    """`study/figures.json`'s entries by path: those with a path and two sides."""
    out: dict[str, dict[str, Any]] = {}
    for entry in figures if isinstance(figures, list) else []:
        if (
            isinstance(entry, dict)
            and isinstance(entry.get("path"), str)
            and isinstance(entry.get("a"), str)
            and isinstance(entry.get("b"), str)
        ):
            out.setdefault(entry["path"], entry)
    return out


def _whole(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _drawn(cell: Any) -> tuple[int, int] | None:
    """The `{k, n}` an entry's side was drawn from."""
    if not isinstance(cell, Mapping):
        return None
    k, n = _whole(cell.get("k")), _whole(cell.get("n"))
    return (k, n) if k is not None and n is not None else None


def reason(entry: Mapping[str, Any], facts: TwinFacts, targets: list[str]) -> dict[str, Any] | None:
    """Why the comparison cannot be counted, or None."""
    scorer, field, rounds = entry.get("scorer"), entry.get("field"), entry.get("rounds")
    if rounds is not None:
        return {"code": "rounds", "rounds": rounds if _whole(rounds) is not None else None}
    if scorer == "counts":
        return {"code": "counts"}
    if scorer != "probe" and not (scorer == "outcome" and isinstance(field, str) and field):
        return {"code": "scorer", "scorer": name(str(scorer)) if scorer is not None else None}
    for variant in (entry["a"], entry["b"]):
        if variant not in facts.variants:
            return {"code": "no_runs", "variant": name(variant)}
    basis = Basis(None, scorer, field if isinstance(field, str) else None, None)
    for target in targets:
        for variant in (entry["a"], entry["b"]):
            if facts.count(basis, variant, target) is None:
                return {"code": "adoption", "target": name(target)}
    return None


def twin(entry: Mapping[str, Any], facts: TwinFacts) -> dict[str, Any]:
    """The `FigureTwin` of one figures.json entry, without `image_url` (the caller's, filled at read time)."""
    a, b = entry["a"], entry["b"]
    drawn = entry.get("targets") if isinstance(entry.get("targets"), Mapping) else {}
    targets = [str(t) for t in drawn][:MAX_TARGETS]
    targets += [t for t in facts.targets_of(a) if t not in targets] if a in facts.variants else []
    targets = targets[:MAX_TARGETS]
    call = _whole(entry.get("call"))
    out: dict[str, Any] = {
        "path": entry["path"],
        "image_url": None,
        "a": name(a),
        "b": name(b),
        "measure": name(str(entry.get("measure") or entry.get("scorer") or "")),
        "call": {"seq": call, "url": facts.call_url(call)} if call is not None else None,
        "drawable": False,
        "reason": reason(entry, facts, targets),
        "targets": [],
        "differs": [],
    }
    if out["reason"] is not None:
        return out
    field = entry.get("field")
    basis = Basis(call, entry.get("scorer"), field if isinstance(field, str) else None, None)
    for target in targets:
        row: dict[str, Any] = {"name": name(target)}
        for side, variant in zip(SIDES, (a, b), strict=True):
            got = facts.count(basis, variant, target)
            assert got is not None  # `reason` counted every target already
            low, high = stats.wilson(got["k"], got["n"])
            row[side] = {
                "variant": name(variant),
                "k": got["k"],
                "n": got["n"],
                "incomplete": got["incomplete"],
                "low": low,
                "high": high,
                "url": got["url"],
            }
            image = _drawn(
                (drawn.get(target) or {}).get(side) if isinstance(drawn.get(target), Mapping) else None
            )
            if target in drawn and image != (got["k"], got["n"]):
                out["differs"].append(
                    {
                        "target": name(target),
                        "side": side,
                        "variant": name(variant),
                        "image": {"k": image[0], "n": image[1]} if image is not None else None,
                        "logs": {"k": got["k"], "n": got["n"]},
                    }
                )
        out["targets"].append(row)
    out["drawable"] = True
    return out
