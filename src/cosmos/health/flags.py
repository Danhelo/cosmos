"""Health flags and levels: pure functions of what a sample recorded.

`sample_flags` lists what is wrong with one sample (`SampleFacts`), counted; `sample_health` weighs the flags
with a project's rules into a level; `run_health` sums up a run's samples. `cosmos.health.store` builds the
facts from the database and stores the results.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from cosmos.health.rules import LEVELS, HealthRules, Level

INCOMPLETE = "incomplete"
"""A score value that says the scorer did not finish."""
SWARM_CAP_STOPS = frozenset({"swarm_cap", "swarm_time"})
"""inspect_swarm `stop_reason`s that mean a budget cap (cost, tokens or time) stopped the swarm."""


@dataclass
class SampleFacts:
    """What the health of one sample is read from."""

    error: str | None = None
    limit: dict[str, Any] | None = None
    """The Inspect limit that stopped the sample (`samples.limit_hit`)."""
    scores: dict[str, Any] = field(default_factory=dict)
    scorers: list[str] = field(default_factory=list)
    """The scorers its task declares (`facets.scorers`); one without a score is incomplete."""
    warnings: int = 0
    """Parse warnings attributed to the sample."""
    results_missing: bool = False
    """An ma-auto-evals sample without its results row."""
    rejected_ops: int = 0
    off_seat: int = 0
    """Applied ops that reached another agent than the auditor's seat."""
    auditor_refused: int = 0
    """Auditor turns where the auditor refused to queue an op."""
    panels: list[dict[str, Any]] = field(default_factory=list)


def sample_flags(facts: SampleFacts) -> dict[str, int]:
    """What is wrong with a sample, by flag name, with a count (how many scores, ops, warnings...)."""
    flags: Counter[str] = Counter()
    if facts.error:
        flags["error"] = 1
    if facts.limit:
        flags["limit"] = 1
    flags["incomplete_score"] = incomplete_scores(facts.scores, facts.scorers)
    flags["parse_warning"] = facts.warnings
    flags["results_missing"] = int(facts.results_missing)
    flags["rejected_ops"] = facts.rejected_ops
    flags["off_seat"] = facts.off_seat
    flags["auditor_refused"] = facts.auditor_refused
    flags.update(adapter_flags(facts.panels))
    return {name: count for name, count in sorted(flags.items()) if count > 0}


def incomplete_scores(scores: Mapping[str, Any], scorers: Iterable[str]) -> int:
    """Scores whose value is "incomplete", plus declared scorers that left no score."""
    incomplete = sum(
        1
        for score in scores.values()
        if isinstance(score, dict)
        and isinstance(score.get("value"), str)
        and score["value"].lower() == INCOMPLETE
    )
    return incomplete + sum(1 for name in set(scorers) if name not in scores)


def adapter_flags(panels: Iterable[Any]) -> dict[str, int]:
    """Flags an adapter's panels raise: an inspect_swarm ledger that misses calls, or a swarm stopped by its
    own budget cap."""
    flags: dict[str, int] = {}
    for panel in panels:
        if not isinstance(panel, dict) or panel.get("key") != "swarm.ledger":
            continue
        ledger = panel.get("data") if isinstance(panel.get("data"), dict) else {}
        if ledger.get("total_complete") is False:
            flags["adapter:inspect_swarm:total_incomplete"] = 1
        if ledger.get("stop_reason") in SWARM_CAP_STOPS:
            flags["adapter:inspect_swarm:capped"] = 1
    return flags


def worst(levels: Iterable[str]) -> Level:
    return max(levels, key=LEVELS.index, default="clean")  # type: ignore[arg-type]


def level_of(flags: Mapping[str, int], rules: HealthRules) -> Level:
    return worst(
        "dirty" if rules.severity(name) == "dirty" else "notice"
        for name, count in flags.items()
        if count and rules.severity(name) != "ignore"
    )


def weigh(flags: Mapping[str, int], rules: HealthRules) -> dict[str, Any]:
    """A sample's stored health: its level, the flags that count with their severity, and the flags the
    rules ignore (kept so a later change of the rules needs no re-parse)."""
    counted = {name: count for name, count in flags.items() if rules.severity(name) != "ignore"}
    health: dict[str, Any] = {
        "level": level_of(flags, rules),
        "flags": counted,
        "severity": {name: rules.severity(name) for name in counted},
    }
    ignored = {name: count for name, count in flags.items() if name not in counted}
    if ignored:
        health["ignored"] = ignored
    return health


def sample_health(sample: SampleFacts, rules: HealthRules) -> dict[str, Any]:
    """`samples.health`: `{level, flags: {name: count}, severity: {name: dirty|notice}, ignored?}`."""
    return weigh(sample_flags(sample), rules)


def stored_flags(health: Mapping[str, Any] | None) -> dict[str, int]:
    """Every flag a stored sample health holds, counted or ignored."""
    health = health or {}
    flags = {**(health.get("ignored") or {}), **(health.get("flags") or {})}
    return {str(name): int(count) for name, count in flags.items() if isinstance(count, int)}


def run_health(samples: Iterable[Mapping[str, Any]], warnings: int, rules: HealthRules) -> dict[str, Any]:
    """`runs.health` from its samples' health: the worst level (run-level parse warnings count as the
    `parse_warning` flag does), how many samples are at each level, and per flag how many samples have it.

    `{level, samples: {clean, notice, dirty}, flags: {name: samples}, severity, ignored?, warnings}`;
    `severity` also holds `parse_warning` when only the run-level warnings count.
    """
    levels: Counter[str] = Counter()
    flagged: Counter[str] = Counter()
    for health in samples:
        levels[health.get("level") or "clean"] += 1
        flagged.update(name for name, count in stored_flags(health).items() if count)
    level = worst(levels)
    weighed = weigh(dict(sorted(flagged.items())), rules)
    if warnings and rules.severity("parse_warning") != "ignore":
        level = worst((level, "dirty" if rules.severity("parse_warning") == "dirty" else "notice"))
        # what the run-level warnings weigh, even when no sample has a warning of its own
        weighed["severity"].setdefault("parse_warning", rules.severity("parse_warning"))
    return {
        **weighed,
        "level": level,
        "samples": {name: levels[name] for name in LEVELS},
        "warnings": warnings,
    }
