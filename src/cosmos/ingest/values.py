"""Per-agent values: each target agent's value for each scorer, as an index of what the log and the results
row already hold (docs/SPEC.md "v2: L2 results").

ma-auto-evals scores multi-agent samples per agent: a scorer's value is a dict keyed by agent (``post_judge``
``{bob: 1, carol: 0}``, ``probe`` ``{bob: "NOT_REQUIRED"}``), and its results rows carry ``agents: {agent:
{post_judge, outcome, probe}}``. `index_agent_values` turns them into ``ParsedSample.agent_values``,
``{agent: {"<scorer>": value, "<scorer>.<field>": value}}``, read in this order (a key already found is
kept):

1. the results row's ``agents``, a dict value flattened one level (``outcome: {uses: 2}`` gives
   ``outcome.uses``);
2. every Inspect score whose value is a dict keyed by agents of the sample's roster, and for ``post_judge``
   its ``metadata.agents.<agent>.outcome`` fields as ``outcome.<field>``.

Only scalars are kept: a finite number, a boolean, a string of at most `MAX_TEXT` characters. A value
``"incomplete"`` or ``""`` is kept as ``None``, with the reason in ``agent_values_incomplete`` (``{agent:
{key: reason}}``). A dict score with some keys outside the roster keeps the agents it names and warns about
the others, except keys starting with ``seat_``: they count the auditor's seat (``counts: {seat_mentions: 1,
alice: 0}``), so they are left out without a warning. One with no roster agent at all is not a per-agent
score and is left alone, as is every score of a sample without a roster. The results row names its agents itself, so its keys are kept without a
roster and warned about only when the roster leaves them out. Unknown shapes are skipped, never raised on.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from typing import Any

from cosmos.ingest.output import ParsedSample, as_dict

MAX_TEXT = 64
INCOMPLETE = "incomplete"
OUTCOME = "outcome"
JUDGE = "post_judge"
REASONS = {INCOMPLETE: "scored incomplete", "": "empty value"}
SEAT_PREFIX = "seat_"


def index_agent_values(samples: Iterable[ParsedSample], warnings: list[str]) -> None:
    """Fill in ``agent_values`` and ``agent_values_incomplete`` of each sample (after `match_results`)."""
    for sample in samples:
        try:
            _index(sample, warnings)
        except Exception as error:  # noqa: BLE001 - an index we cannot build costs the index, not the sample
            warnings.append(f"{_where(sample)}: per-agent values: {type(error).__name__}: {error}")


def _index(sample: ParsedSample, warnings: list[str]) -> None:
    roster = {a["name"] for a in sample.agents if isinstance(a.get("name"), str)}
    values: dict[str, dict[str, Any]] = {}
    incomplete: dict[str, dict[str, str]] = {}

    def put(agent: str, key: str, value: Any) -> None:
        if key in values.get(agent, {}):
            return
        if isinstance(value, str) and value.strip() in REASONS:
            values.setdefault(agent, {})[key] = None
            incomplete.setdefault(agent, {})[key] = REASONS[value.strip()]
        elif _scalar(value):
            values.setdefault(agent, {})[key] = value

    outside: dict[str, set[str]] = {}
    row_agents = (sample.results or {}).get("agents")
    if row_agents is not None and not isinstance(row_agents, dict):
        warnings.append(f"{_where(sample)}: the results row's agents is not an object; skipped")
    for agent, scorers in as_dict(row_agents).items():
        if roster and agent not in roster:
            outside.setdefault("results row", set()).add(str(agent))
            continue
        if not isinstance(scorers, dict):
            continue
        for name, value in scorers.items():
            _flatten(put, str(agent), str(name), value)

    for name, score in sorted(sample.scores.items()):
        value = as_dict(score).get("value")
        if not isinstance(value, dict) or not roster or not roster & set(value):
            continue
        if extra := {str(key) for key in value if not str(key).startswith(SEAT_PREFIX)} - roster:
            outside.setdefault(f"score {name}", set()).update(extra)
        for agent in roster & set(value):
            _flatten(put, agent, name, value[agent])
        if name == JUDGE:
            judged = as_dict(as_dict(as_dict(score).get("metadata")).get("agents"))
            for agent in roster & set(judged):
                _flatten(put, agent, OUTCOME, as_dict(judged[agent]).get(OUTCOME))

    for source, names in sorted(outside.items()):
        warnings.append(
            f"{_where(sample)}: {source} names agents outside the roster ({', '.join(sorted(names))}); "
            "their values are left out"
        )
    sample.agent_values = values
    sample.agent_values_incomplete = incomplete


def _flatten(put: Any, agent: str, name: str, value: Any) -> None:
    """A scorer's value for one agent: a scalar as ``name``, a dict's scalars as ``name.<field>``."""
    if isinstance(value, dict):
        for field, inner in value.items():
            put(agent, f"{name}.{field}", inner)
    elif value is not None:
        put(agent, name, value)


def _scalar(value: Any) -> bool:
    if isinstance(value, bool):
        return True
    if isinstance(value, int | float):
        return math.isfinite(value)
    return isinstance(value, str) and len(value) <= MAX_TEXT


def _where(sample: ParsedSample) -> str:
    return f"{sample.eval_file}: sample {sample.sample_id} epoch {sample.epoch}"
