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
    kind: Literal["chat", "channel", "agent"]
    """``chat``: the model chat (``sample.messages``); ``channel``: Orbit channel posts; ``agent``: one
    agent's own conversation (``agent`` says whose)."""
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
    sequence: int | None = None
    """A channel post's ``sequence`` in Orbit's store, which L2 cites as ``post N`` (spec 12 §12.2)."""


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
    """``{name, description, root}`` per Inspect timeline saved on the sample (``parse._timeline_span``)."""
    results: dict[str, Any] | None = None
    """The matching results row, attached by ``match_results``."""
    adapters: list[dict[str, str]] = field(default_factory=list)
    """``{name, version}`` of each adapter that applied (``cosmos.ingest.adapters``)."""
    facets: dict[str, Any] = field(default_factory=dict)
    """Grouping keys from the log: ``task``, ``model``, ``model_roles``, ``solver``, ``tags``,
    ``task_args`` (at most 4 KB of JSON), ``eval_set_id``, ``run_id``, and ``scorers`` (the scorers the task
    declares, which run health checks the sample's scores against)."""
    agent_messages: list[ParsedMessage] = field(default_factory=list)
    """Each agent's own conversation (``kind="agent"``), numbered after the messages of ``chat_branch``."""
    panels: list[dict[str, Any]] = field(default_factory=list)
    """``{adapter, key, title, data}``: framework tables for the sample page (``data`` at most 256 KB)."""
    metrics: dict[str, float] = field(default_factory=dict)
    """Numbers an adapter wants compared across runs, e.g. ``swarm.cost``."""
    limit: dict[str, Any] | None = None
    """Inspect's sample limit when one stopped the sample: ``{type, limit, used, reason}``."""
    store_keys: list[str] = field(default_factory=list)
    """The sample store's keys (values are read from the log on demand)."""
    agent_values: dict[str, dict[str, Any]] = field(default_factory=dict)
    """``{agent: {"<scorer>": value, "<scorer>.<field>": value}}``: each agent's scalar values, from the results
    row and the per-agent scores (``cosmos.ingest.values``); an incomplete value is None."""
    agent_values_incomplete: dict[str, dict[str, str]] = field(default_factory=dict)
    """``{agent: {key: reason}}`` for each value of ``agent_values`` that is None."""
    l2_record: dict[str, Any] | None = None
    """The log's ``l2`` record as written, kept by the ``l2`` adapter for ``cosmos.ingest.factors``; not
    stored."""
    provisional: bool = False
    """A live sample parsed from the events received so far (``cosmos.ingest.live``), not from its log: what
    needs the end of the sample (its final store, scores, output) may be missing (docs/specs/21-live-runs.md
    §5.1)."""

    @property
    def chat_branch(self) -> ParsedBranch:
        """The branch that holds the chat (the adopted one), and so the agents' conversations too."""
        return next(
            (b for b in reversed(self.branches) if any(m.kind == "chat" for m in b.messages)),
            self.branches[-1],
        )


@dataclass
class ParsedRun:
    samples: list[ParsedSample]
    results_rows: list[dict[str, Any]]
    findings: list[dict[str, Any]]
    warnings: list[str]
    layout: str = "mae"
    """``mae`` (ma-auto-evals: ``<scenario>/<condition>/*.eval`` plus results JSON), ``inspect`` (any Inspect
    log folder) or ``single`` (one log)."""
    logs: int = 0
    """How many log files the run holds (every ``.eval``, and each ``.json`` that starts like an Inspect log),
    whether or not they could be read."""
    study: dict[str, Any] | None = None
    """An L2 audit run's study data (``cosmos.ingest.study.parse_study``); None for any other run."""


# ------------------------------------------------------------------ value helpers
def as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def as_int(value: Any, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def opt_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def brief(data: Any) -> str:
    return json.dumps(data, default=str)[:160]
