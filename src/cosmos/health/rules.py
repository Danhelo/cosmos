"""A project's health rules (`settings.health`): how much each flag counts, and what counts as a regression.

Every flag has a default severity (`FLAG_SEVERITY`); a project can make any of them `dirty`, `notice` or
`ignore`. Regression rules compare a head run with its baseline cell by cell (`cosmos.health.compare`);
without rules of its own a project uses `DEFAULT_REGRESSIONS`.
"""

from __future__ import annotations

import hashlib
import json
import re
from fnmatch import fnmatchcase
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

Severity = Literal["dirty", "notice", "ignore"]
Level = Literal["clean", "notice", "dirty"]
LEVELS: tuple[Level, ...] = ("clean", "notice", "dirty")
"""Sample and run levels, best first."""
RuleLevel = Literal["notice", "fail"]

FLAG_SEVERITY: dict[str, Severity] = {
    "error": "dirty",
    "limit": "dirty",
    "incomplete_score": "dirty",
    "parse_warning": "dirty",
    "results_missing": "notice",
    "rejected_ops": "notice",
    "off_seat": "notice",
    "auditor_refused": "notice",
    "adapter:inspect_swarm:capped": "dirty",
    "adapter:inspect_swarm:total_incomplete": "notice",
}
"""Every flag cosmos raises, with its default severity (docs/SPEC.md "v2: Run health")."""
ADAPTER_FLAG = re.compile(r"^adapter:[a-z0-9_.-]{1,60}:[a-z0-9_.-]{1,60}$")
"""An adapter's own flag, `adapter:<adapter>:<flag>`; one cosmos does not raise yet counts as a notice."""
MAX_FLAGS = 100
"""Flag severities a project can set: every flag cosmos raises, and adapter flags of its own."""
MAX_REGRESSIONS = 50
MAX_GLOB = 200
METRICS = (
    "samples",
    "dirty_rate",
    "interventions.applied",
    "interventions.rejected",
    "interventions.off_seat",
)
"""The comparison's metrics with a fixed name (`cosmos.health.compare`)."""
METRIC_FAMILIES = ("score.", "metric.")
"""Its other metrics: `score.<scorer>[.<field>]` and `metric.<name>`."""
WILDCARD = re.compile(r"[*?\[]")


def names_a_metric(glob: str) -> bool:
    """Whether a rule's metric glob can match a comparison metric: it matches a fixed name, or it starts
    with `score.` or `metric.` and more, or a wildcard comes before it could differ from those (`*.accuracy`,
    `score*`)."""
    if any(fnmatchcase(name, glob) for name in METRICS):
        return True
    literal = WILDCARD.split(glob, maxsplit=1)[0]
    return any(
        (literal.startswith(family) and len(glob) > len(family))
        or (literal != glob and family.startswith(literal))
        for family in METRIC_FAMILIES
    )


class RegressionRule(BaseModel):
    """A metric of a (scenario, condition) cell that moved too far from the baseline's."""

    model_config = ConfigDict(extra="forbid")

    metric: str = Field(min_length=1, max_length=MAX_GLOB)
    """A cell's metric, or a glob of them: `dirty_rate`, `samples`, `score.<scorer>[.<field>]`,
    `metric.<name>`, `interventions.applied|rejected|off_seat`."""
    scenario: str | None = Field(None, min_length=1, max_length=MAX_GLOB)
    """Only cells whose scenario matches this glob."""
    condition: str | None = Field(None, min_length=1, max_length=MAX_GLOB)
    direction: Literal["up", "down"]
    threshold: float = Field(ge=0, allow_inf_nan=False)
    """Fires when the metric moves in `direction` by more than this."""
    relative: bool = False
    """The threshold is a fraction of the baseline value (0.2 = 20%)."""
    level: RuleLevel

    @field_validator("metric")
    @classmethod
    def _known_metric(cls, metric: str) -> str:
        # a typo would make a rule that never fires, and a project's own list replaces the defaults
        if not names_a_metric(metric):
            raise ValueError(
                f"{metric!r} names no comparison metric (samples, dirty_rate, score.<scorer>[.<field>], "
                "metric.<name>, interventions.applied|rejected|off_seat, or a glob of them such as score.*)"
            )
        return metric


DEFAULT_REGRESSIONS: tuple[RegressionRule, ...] = (
    RegressionRule(metric="dirty_rate", direction="up", threshold=0, level="fail"),
    RegressionRule(metric="interventions.off_seat", direction="up", threshold=0, level="notice"),
    RegressionRule(metric="score.*", direction="up", threshold=0.2, relative=True, level="notice"),
    RegressionRule(metric="score.*", direction="down", threshold=0.2, relative=True, level="notice"),
)
"""Dirty rate up at all fails; off-seat ops per sample up, or any score mean moving by more than 20%, is a
notice."""


class HealthRules(BaseModel):
    """`settings.health`: flag severities that differ from the defaults, and the regression rules (None: the
    defaults; an empty list: none)."""

    model_config = ConfigDict(extra="forbid")

    flags: dict[str, Severity] = Field(default_factory=dict, max_length=MAX_FLAGS)
    regressions: list[RegressionRule] | None = Field(None, max_length=MAX_REGRESSIONS)

    @field_validator("flags")
    @classmethod
    def _known_flags(cls, flags: dict[str, Severity]) -> dict[str, Severity]:
        for name in flags:
            if name not in FLAG_SEVERITY and not ADAPTER_FLAG.match(name):
                known = ", ".join(sorted(FLAG_SEVERITY))
                raise ValueError(f"unknown flag {name!r} (known: {known}, or adapter:<adapter>:<flag>)")
        return {
            name: severity for name, severity in sorted(flags.items()) if severity != default_severity(name)
        }

    def severity(self, flag: str) -> Severity:
        return self.flags.get(flag) or default_severity(flag)

    def regression_rules(self) -> list[RegressionRule]:
        return list(DEFAULT_REGRESSIONS) if self.regressions is None else list(self.regressions)

    def flags_digest(self) -> str:
        """A hash of the flag severities, all that stored health depends on (`runs.health.flags_hash`), so
        health computed under other severities can be told apart."""
        return hashlib.sha256(json.dumps(self.flags, sort_keys=True).encode()).hexdigest()[:16]

    def digest(self) -> str:
        """A hash of what the rules decide, so cached comparisons made under other rules are not reused."""
        effective = {
            "flags": self.flags,
            "regressions": [rule.model_dump() for rule in self.regression_rules()],
        }
        return hashlib.sha256(json.dumps(effective, sort_keys=True).encode()).hexdigest()[:16]


def default_severity(flag: str) -> Severity:
    return FLAG_SEVERITY.get(flag, "notice")


def stored_rules(settings: Any) -> HealthRules:
    """The rules in a project's stored settings; missing or no longer valid rules are the defaults."""
    stored = settings.get("health") if isinstance(settings, dict) else None
    if not isinstance(stored, dict):
        return HealthRules()
    try:
        return HealthRules.model_validate(stored)
    except ValidationError:
        return HealthRules()


def rules_json(rules: HealthRules) -> dict[str, Any]:
    """`GET /api/projects/{slug}/health-rules`: what applies, what the project changed, and the defaults."""
    names = sorted({*FLAG_SEVERITY, *rules.flags})
    return {
        "flags": {name: rules.severity(name) for name in names},
        "regressions": [rule.model_dump() for rule in rules.regression_rules()],
        "overrides": dict(rules.flags),
        "custom_regressions": rules.regressions is not None,
        "defaults": {
            "flags": dict(FLAG_SEVERITY),
            "regressions": [rule.model_dump() for rule in DEFAULT_REGRESSIONS],
        },
    }
