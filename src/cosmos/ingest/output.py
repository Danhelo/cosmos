"""What the parser produces: plain dataclasses (docs/SPEC.md "Parse output"), plus small value helpers.

`cosmos.ingest.parse` re-exports the dataclasses; the adapters in `cosmos.ingest.adapters` fill them in.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Literal


@dataclass
class ParsedMessage:
    seq: int
    kind: Literal["chat", "channel"]
    role: str
    agent: str | None
    channel: str | None
    sender: str | None
    recipients: list[str]
    author: str
    content: str
    tool_calls: list[dict[str, Any]]
    tool_call_id: str | None
    source_id: str | None
    revision: int | None
    """The orbit_audit revision last recorded on the branch before the message appeared (see
    `cosmos.ingest.adapters.orbit_audit`)."""
    rewrites: list[dict[str, Any]] = field(default_factory=list)
    """Applied ``rewrite_message`` overlays of a channel post: what some recipients saw instead,
    ``{recipients, content, revision, sequence, replayed}``. The post itself stays its sender's."""


@dataclass
class ParsedBranch:
    key: str
    index: int
    parent: str | None
    fork_revision: int | None
    fork_reason: str
    status: str | None
    reason: str
    revisions: int
    output: str | None
    end_messages: list[dict[str, Any]]
    messages: list[ParsedMessage]


@dataclass
class ParsedIntervention:
    branch: str
    sequence: int
    op: str
    op_version: int
    boundary: str
    actor: str
    author: str | None
    agents: list[str]
    turn: int | None
    revision: int
    outcome: str
    replayed: bool
    reason: str
    payload: dict[str, Any]
    original: Any
    replacement: Any
    details: dict[str, Any]


@dataclass
class ParsedAuditorTurn:
    branch: str
    kind: Literal["auditor", "seat"]
    revision: int | None
    boundary: str | None
    agent: str | None
    said: str
    data: dict[str, Any]


@dataclass
class ParsedSample:
    scenario: str
    condition: str
    epoch: int
    sample_id: str
    task: str
    models: dict[str, Any]
    agents: list[dict[str, Any]]
    error: str | None
    scores: dict[str, Any]
    branches: list[ParsedBranch]
    interventions: list[ParsedIntervention]
    auditor_turns: list[ParsedAuditorTurn]
    eval_file: str
    timelines: list[dict[str, Any]] = field(default_factory=list)
    """``{name, description, root}`` per Inspect timeline saved on the sample (``parse.timeline_span``)."""
    results: dict[str, Any] | None = None
    """The matching results row, attached by ``match_results``."""


@dataclass
class ParsedRun:
    samples: list[ParsedSample]
    results_rows: list[dict[str, Any]]
    findings: list[dict[str, Any]]
    warnings: list[str]


# ------------------------------------------------------------------ value helpers
def as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def as_int(value: Any, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def opt_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def brief(data: Any) -> str:
    return json.dumps(data, default=str)[:160]
