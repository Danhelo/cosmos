"""Run health and comparison (docs/SPEC.md "v2: Run health"; docs/specs/06-health.md).

Every sample gets flags (an error, a limit hit, an incomplete score, parse warnings, rejected or off-seat
ops, ...) and a level, `clean`, `notice` or `dirty`, under its project's rules; a run is as bad as its
worst sample. A run is compared with a baseline cell by cell, and regression rules say what moved too far.

- `cosmos.health.rules`: the rules (`settings.health`), with their defaults;
- `cosmos.health.flags`: `sample_health` and `run_health`, pure;
- `cosmos.health.compare`: `compare`, pure;
- `cosmos.health.store`: the database side, including `comparison` (the API's and the MCP tools' run
  comparison) and `check_summary` (the GitHub App's check run).
"""

from cosmos.health.compare import SamplePoint, compare
from cosmos.health.flags import SampleFacts, run_health, sample_flags, sample_health
from cosmos.health.rules import DEFAULT_REGRESSIONS, FLAG_SEVERITY, HealthRules, RegressionRule, stored_rules
from cosmos.health.store import (
    NotComparable,
    auto_baseline,
    base_label,
    check_summary,
    compare_runs,
    comparison,
    ensure_health,
    forget_health,
    health_is_current,
    refresh_run_health,
)

__all__ = [
    "DEFAULT_REGRESSIONS",
    "FLAG_SEVERITY",
    "HealthRules",
    "NotComparable",
    "RegressionRule",
    "SampleFacts",
    "SamplePoint",
    "auto_baseline",
    "base_label",
    "check_summary",
    "compare",
    "compare_runs",
    "comparison",
    "ensure_health",
    "forget_health",
    "health_is_current",
    "refresh_run_health",
    "run_health",
    "sample_flags",
    "sample_health",
    "stored_rules",
]
