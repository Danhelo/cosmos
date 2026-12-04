"""The provisional parse of a live sample (docs/specs/21-live-runs.md §5.1): the events a sender has sent so
far, as an Inspect `EvalSample`, parsed as a log's sample is (`parse_sample`, with the adapters as they are).

Pure, like the rest of `cosmos.ingest`: the worker (`cosmos.live_parse`) reads the stored lines and loads the
result. Never raises on what a sender sent: an event that refers to a value its stream never held
(`livewire.Unresolved`), a line that is not JSON and an event that does not validate as one of Inspect's own
event types (or makes them raise: Inspect's `Sample` raises `TypeError` on a key it does not know) are each
skipped with a warning.

The sample is built from the events alone:

- `events`: as received, in `seq` order; an event sent again with the uuid of one before it (Inspect
  notifies a pending model call again when it completes) replaces that one in place;
- `id`, `input`, `target`, `metadata` and the rest of the dataset sample from the `sample_init` event, when
  it is in the stream (its `state.metadata` is the task state's, which Orbit adds to);
- `messages`: the newest of the task state (the `sample_init` state with each `state` event's changes
  applied, as Inspect records it) and the newest completed model call of the default conversation (no
  agent, auditor or scorer span around it, and no model role), as that call's input plus its output;
- `store`: the `sample_init` state's store with each `store` event's changes applied in order. A store
  event holds the changes of one span, so an outer span repeats what an inner one recorded; a change that is
  already there, or that no longer applies, is applied as far as it goes (`_patch`), never raised;
- `scores` (each scorer's last final `score` event), `output` (the task state's), `error` (the last `error`
  event) and `limit` (the last `sample_limit` event) only once the sample ended (`ended`): until then they
  are empty, as the spec says.

The log's header is the one the sender announced for the log (Inspect's `EvalSpec`, `live_evals`); without
one, or one that does not validate, the smallest header that works (`live_header`), with a warning.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Any

from inspect_ai.event import (
    ErrorEvent,
    Event,
    ModelEvent,
    SampleInitEvent,
    SampleLimitEvent,
    ScoreEvent,
    SpanBeginEvent,
    StateEvent,
    StoreEvent,
)
from inspect_ai.log import EvalConfig, EvalDataset, EvalLog, EvalSample, EvalSampleLimit, EvalSpec
from inspect_ai.model import ChatMessage, ModelOutput, ModelUsage
from inspect_ai.scorer import Score
from pydantic import TypeAdapter, ValidationError

from cosmos.ingest.context import DEFAULT_BRANCH
from cosmos.ingest.output import ParsedSample
from cosmos.ingest.parse import (
    GridLog,
    cosmos_names,
    keep_evals_apart,
    log_named_by_path,
    parse_sample,
    sample_names,
    short_model,
)
from cosmos.ingest.values import index_agent_values
from cosmos.livewire import Unresolved, unpack

EVENT = TypeAdapter(Event)
MESSAGE = TypeAdapter(ChatMessage)
MESSAGES = TypeAdapter(list[ChatMessage])
UNKNOWN = "unknown"
"""The task or model of a header made without the sender's (`live_header`)."""
HIDDEN_SPANS = ("agent", "orbit_audit", "scorer")
"""Span types (prefixes) whose model calls are not the default conversation's."""
MAX_ERRORS = 3
"""Validation errors named in one warning."""

Warn = Callable[[str], None]
Line = tuple[int, bytes]
"""(seq, the NDJSON line as received: `{sample, seq, event}`)."""


# ------------------------------------------------------------------ events
def read_events(lines: Iterable[Line], warn: Warn) -> list[Event]:
    """The sample's events from its stored lines, in the order given (`seq`): references resolved
    (`livewire.unpack`), each validated with Inspect's event types. What cannot be read is skipped with a
    warning. An event with the uuid of an earlier one replaces it in place."""
    table: dict[str, Any] = {}
    messages: dict[int, Any] = {}
    events: list[Event] = []
    at: dict[str, int] = {}
    for seq, raw in lines:
        try:
            item = json.loads(raw)
        except ValueError:
            warn(f"event {seq}: not JSON; skipped")
            continue
        wire = item.get("event") if isinstance(item, dict) else None
        if not isinstance(wire, dict):
            warn(f"event {seq}: not an object; skipped")
            continue
        kind = wire.get("event")
        name = kind if isinstance(kind, str) else "?"
        try:
            data = unpack(wire, table)
        except Unresolved as error:
            warn(f"event {seq} ({name[:40]}): {error}; skipped")
            continue
        try:
            event = _validate(data, messages)
        except Exception as error:  # noqa: BLE001 - Inspect's types raise more than ValidationError
            warn(f"event {seq} ({name[:40]}): not an Inspect event ({_why(error)}); skipped")
            continue
        if event.uuid is not None and event.uuid in at:
            events[at[event.uuid]] = event
            continue
        if event.uuid is not None:
            at[event.uuid] = len(events)
        events.append(event)
    return events


def _validate(data: dict[str, Any], messages: dict[int, Any]) -> Event:
    """An event as Inspect's type, validated. A model call's `input` repeats the conversation so far, whose
    messages are the same objects on every call after `unpack` (a reference resolves to the value the table
    holds): each is validated once (`messages`, by object) rather than once per call, so a long sample is not
    quadratic in its messages."""
    if data.get("event") != "model" or not isinstance(data.get("input"), list):
        return EVENT.validate_python(data)
    event = EVENT.validate_python({**data, "input": []})
    found = []
    for item in data["input"]:
        known = messages.get(id(item)) if isinstance(item, dict) else None
        if known is None:
            known = MESSAGE.validate_python(item)
            if isinstance(item, dict):
                messages[id(item)] = known  # the item lives on in the reference table
        found.append(known)
    event.input = found
    return event


def _why(error: Exception) -> str:
    """Why a value does not validate: a `ValidationError`'s locations (`_errors`), any other error by its type
    alone (its message may hold the sender's values)."""
    return _errors(error) if isinstance(error, ValidationError) else type(error).__name__


def _errors(error: ValidationError) -> str:
    """Where and why an event does not validate, without the values (they are the sender's data)."""
    found = error.errors(include_url=False, include_input=False, include_context=False)
    named = [f"{'.'.join(str(part) for part in e['loc'])[:80]}: {e['msg'][:80]}" for e in found[:MAX_ERRORS]]
    more = f"; {len(found) - MAX_ERRORS} more" if len(found) > MAX_ERRORS else ""
    return "; ".join(named) + more


# ------------------------------------------------------------------ the sample
def build_sample(events: list[Event], *, sample_id: str, epoch: int, ended: bool, warn: Warn) -> EvalSample:
    """An `EvalSample` from a live sample's events (see the module's docstring). `ended`: the sender
    announced the sample done or errored, so its scores, output, error and limit are read too."""
    init = next((e for e in events if isinstance(e, SampleInitEvent)), None)
    if init is None:
        warn("no sample_init event yet: the sample's input, target and metadata are unknown")
    state: dict[str, Any] = (
        copy.deepcopy(init.state) if init is not None and isinstance(init.state, dict) else {}
    )
    store: dict[str, Any] = copy.deepcopy(state.get("store")) if isinstance(state.get("store"), dict) else {}
    spans: dict[str, tuple[str | None, str]] = {}
    messages: list[Any] = []
    usage: dict[str, ModelUsage] = {}
    for event in events:
        if isinstance(event, SpanBeginEvent):
            spans[event.id] = (event.parent_id, event.type or "")
        elif isinstance(event, StateEvent):
            state = _patch(state, _changes(event))
            messages = _messages(state.get("messages"), warn) or messages
        elif isinstance(event, StoreEvent):
            store = _patch(store, _changes(event))
        elif isinstance(event, ModelEvent) and not event.pending and event.output and event.output.choices:
            if event.output.usage is not None:
                usage[event.model] = (
                    usage[event.model] + event.output.usage if event.model in usage else event.output.usage
                )
            if event.role is None and _default_conversation(event.span_id, spans):
                messages = [*event.input, event.output.choices[0].message]
    dataset = init.sample if init is not None else None
    sample = EvalSample(
        id=dataset.id if dataset is not None and dataset.id is not None else sample_id,
        epoch=epoch,
        input=dataset.input if dataset is not None else "",
        target=dataset.target if dataset is not None else "",
        choices=dataset.choices if dataset is not None else None,
        metadata=state.get("metadata") if isinstance(state.get("metadata"), dict) else _metadata(dataset),
        messages=messages or _messages(state.get("messages"), warn),
        store=store,
        events=events,
        model_usage=usage,
        started_at=init.timestamp if init is not None else None,
    )
    if ended:
        _ended(sample, events, state, warn)
    return sample


def _metadata(dataset: Any) -> dict[str, Any]:
    return dict(dataset.metadata or {}) if dataset is not None else {}


def _default_conversation(span_id: str | None, spans: dict[str, tuple[str | None, str]]) -> bool:
    """Whether a model call in span `span_id` is the default conversation's: no span around it is an
    agent's, the auditor's or a scorer's."""
    seen: set[str] = set()
    while span_id is not None and span_id in spans and span_id not in seen:
        seen.add(span_id)
        parent, kind = spans[span_id]
        if kind.startswith(HIDDEN_SPANS):
            return False
        span_id = parent
    return True


def _messages(value: Any, warn: Warn) -> list[Any]:
    if not isinstance(value, list):
        return []
    try:
        return MESSAGES.validate_python(value)
    except Exception as error:  # noqa: BLE001 - as in read_events
        warn(f"the task state's messages are not Inspect messages ({_why(error)})")
        return []


def _ended(sample: EvalSample, events: list[Event], state: dict[str, Any], warn: Warn) -> None:
    """What only an ended sample has: its scores, output, error and limit."""
    scores: dict[str, Score] = {}
    for event in events:
        if isinstance(event, ScoreEvent) and not event.intermediate:
            scores[event.scorer or f"score{len(scores) + 1}"] = event.score
        elif isinstance(event, ErrorEvent):
            sample.error = event.error
        elif isinstance(event, SampleLimitEvent):
            sample.limit = EvalSampleLimit(type=event.type, limit=event.limit or 0, reason=event.message)
    sample.scores = scores or None
    if isinstance(state.get("output"), dict):
        try:
            sample.output = ModelOutput.model_validate(state["output"])
        except Exception as error:  # noqa: BLE001 - as in read_events
            warn(f"the task state's output is not an Inspect model output ({_why(error)})")


# ------------------------------------------------------------------ JSON patches, as far as they go
def _changes(event: StateEvent | StoreEvent) -> list[dict[str, Any]]:
    return [change.model_dump(mode="json", by_alias=True) for change in event.changes]


def _patch(document: dict[str, Any], changes: list[dict[str, Any]]) -> dict[str, Any]:
    """`document` with JSON patch `changes` applied, each as far as it goes: an `add` of a value that is
    already there is skipped (an outer span's store event repeats an inner one's), an `add` or `replace` whose
    target is missing sets it, a `remove` of nothing does nothing, and a change whose parent is missing is
    skipped. A `move`, `copy` or `test` is skipped too (Inspect's diffs hold none). Works on a copy."""
    out = copy.deepcopy(document)
    for change in changes:
        path, op = change.get("path"), change.get("op")
        parts = _pointer(path) if isinstance(path, str) else None
        if parts is None:
            continue
        if not parts:  # the whole document
            if op in ("add", "replace") and isinstance(change.get("value"), dict):
                out = copy.deepcopy(change["value"])
            continue
        parent: Any = out
        for part in parts[:-1]:
            parent = _child(parent, part)
            if parent is None:
                break
        if not isinstance(parent, dict | list):
            continue
        _apply(parent, parts[-1], op, copy.deepcopy(change.get("value")))
    return out


def _pointer(path: str) -> list[str] | None:
    if path == "":
        return []
    if not path.startswith("/"):
        return None
    return [part.replace("~1", "/").replace("~0", "~") for part in path[1:].split("/")]


def _child(node: Any, part: str) -> Any:
    if isinstance(node, dict):
        return node.get(part)
    if isinstance(node, list) and part.isdigit() and int(part) < len(node):
        return node[int(part)]
    return None


def _apply(parent: dict[str, Any] | list[Any], key: str, op: Any, value: Any) -> None:
    if isinstance(parent, dict):
        if op in ("add", "replace"):
            parent[key] = value
        elif op == "remove":
            parent.pop(key, None)
        return
    if key == "-":
        if op == "add":
            parent.append(value)
        return
    if not key.isdigit():
        return
    index = int(key)
    if op == "add":
        if index < len(parent) and parent[index] == value:
            return  # already there: an outer span repeating an inner one's change
        parent.insert(min(index, len(parent)), value)
    elif op == "replace":
        if index < len(parent):
            parent[index] = value
        else:
            parent.append(value)
    elif op == "remove" and index < len(parent):
        del parent[index]


# ------------------------------------------------------------------ the header
def live_header(header: Any, task: str | None, events: list[Event], warn: Warn) -> EvalLog:
    """The log's header: the `EvalSpec` the sender announced (`live_evals`), else the smallest one that works,
    named by the task the sender gave and the model of the sample's first model call. `header` is left as it
    is: Inspect's `EvalSpec` validator fills defaults into the dict it is given, and the caller compares the
    stored header with the one it parsed under (`cosmos.live_parse.parse_one`)."""
    if isinstance(header, dict):
        try:
            return EvalLog(eval=EvalSpec.model_validate(copy.deepcopy(header)))
        except Exception as error:  # noqa: BLE001 - as in read_events
            warn(f"the log's header is not an Inspect eval spec ({_why(error)}); using the task name")
    else:
        warn("no header was sent for this log; using the task name")
    model = next((e.model for e in events if isinstance(e, ModelEvent) and e.model), None)
    created = next((e.timestamp for e in events if e.timestamp is not None), None) or datetime.now(UTC)
    spec = EvalSpec(
        created=created.isoformat(),
        task=task or UNKNOWN,
        dataset=EvalDataset(),
        model=model or UNKNOWN,
        config=EvalConfig(),
    )
    return EvalLog(eval=spec)


# ------------------------------------------------------------------ names across logs
@dataclass
class LiveEvalNames:
    """What `keep_evals_apart` reads of one log of a live run: its path, the fields of its header that name
    its samples (`task`, `model`, `task_args`, `task_id`, `metadata`), and the `(epoch, sample_id)` of the
    samples announced so far (only needed where `sample_keys_needed` says)."""

    eval_path: str
    header: Mapping[str, Any]
    keys: set[tuple[int, str]] = field(default_factory=set)


@dataclass
class _Named:
    """A stand-in sample for `keep_evals_apart`: a key, and the names it is given."""

    epoch: int
    sample_id: str
    scenario: str | None = None
    condition: str | None = None


def _gridded(log: LiveEvalNames, results: bool) -> tuple[str, str] | None:
    """The task and model of a log that its task and model name (not its folders, not `metadata.cosmos`),
    when its header has them; else None."""
    task, model = log.header.get("task"), log.header.get("model")
    if not isinstance(task, str) or not isinstance(model, str):
        return None
    if log_named_by_path(log.eval_path, task, results=results) or cosmos_names(log.header.get("metadata")):
        return None
    return task, model


def sample_keys_needed(logs: Sequence[LiveEvalNames], *, results: bool) -> list[str]:
    """The logs whose samples' keys can change their names: those that the other rules of `keep_evals_apart`
    leave under the names of an eval with another `task_id` (it tells such evals apart by the samples they
    share). For every other log the keys need not be read."""
    cells: dict[tuple[str, str], list[tuple[str, str]]] = {}
    for path, (names, _, task_id) in _apart(logs, results, keys=False).items():
        cells.setdefault(names, []).append((path, task_id))
    return sorted(
        path for found in cells.values() if len({task_id for _, task_id in found}) > 1 for path, _ in found
    )


def renamed_logs(logs: Sequence[LiveEvalNames], *, results: bool) -> dict[str, tuple[str, str]]:
    """The `(scenario, condition)` of each log of a live run that the parse of the run folder will name
    otherwise than the log alone does (`sample_names`): `keep_evals_apart` over the headers known so far, in
    the order the parse of the folder reads the logs. Logs without a usable header are left out."""
    return {
        path: names for path, (names, alone, _) in _apart(logs, results, keys=True).items() if names != alone
    }


def _apart(
    logs: Sequence[LiveEvalNames], results: bool, *, keys: bool
) -> dict[str, tuple[tuple[str, str], tuple[str, str], str]]:
    """`keep_evals_apart` over the logs that their task and model name: for each, its names across the run,
    its names alone and its `task_id`. Without `keys`, no samples are shared, so evals are never numbered."""
    grids: list[tuple[str, tuple[str, str], _Named, GridLog]] = []
    for log in sorted(logs, key=lambda log: PurePosixPath(log.eval_path)):
        if (grid := _gridded(log, results)) is None:
            continue
        task, model = grid
        own = _Named(-1, log.eval_path)  # a key no sample has: it takes the log's names, and shares none
        task_args = log.header.get("task_args")
        stand_ins = [own, *(_Named(epoch, sample_id) for epoch, sample_id in (log.keys if keys else ()))]
        grids.append(
            (
                log.eval_path,
                (task, short_model(model)),
                own,
                GridLog(
                    stand_ins,  # type: ignore[arg-type]  # read for their keys, given names
                    task,
                    dict(task_args) if isinstance(task_args, dict) else {},
                    model,
                    str(log.header.get("task_id") or ""),
                    False,
                ),
            )
        )
    keep_evals_apart([grid for *_, grid in grids])
    return {
        path: ((str(own.scenario), str(own.condition)), alone, grid.task_id)
        for path, alone, own, grid in grids
    }


# ------------------------------------------------------------------ the whole parse
def parse_live_sample(
    lines: Iterable[Line],
    *,
    eval_path: str,
    sample_id: str,
    epoch: int,
    task: str | None,
    header: Any,
    ended: bool,
    results: bool,
    warnings: list[str],
    names: tuple[str, str] | None = None,
) -> ParsedSample:
    """The provisional `ParsedSample` of one live sample: its events so far (`lines`, in `seq` order) under
    its log's `header`, named from `eval_path` as the parse of the run folder will name it (`sample_names`;
    `results`: the run will have ma-auto-evals results; `names`: the names `renamed_logs` gives the log
    across the run's logs, which take the place of its own grid names). Problems are appended to `warnings`,
    prefixed with the sample. May raise only where `parse_sample` does (the worker turns that into a warning too)."""
    where = f"{eval_path}: sample {sample_id} epoch {epoch}"

    def warn(message: str) -> None:
        warnings.append(f"{where}: {message}")

    events = read_events(lines, warn)
    sample = build_sample(events, sample_id=sample_id, epoch=epoch, ended=ended, warn=warn)
    log = live_header(header, task, events, warn)
    scenario, condition, by_path = sample_names(eval_path, log, results=results)
    if names is not None and not by_path:
        scenario, condition = names
    parsed = parse_sample(log, sample, scenario, condition, eval_path, warnings, provisional=True)
    if not ended:
        for branch in parsed.branches:
            # the one branch of a sample without branch records: no status until the sample ends
            if branch.key == DEFAULT_BRANCH and branch.status == "completed" and len(parsed.branches) == 1:
                branch.status = None
                branch.output = None
    index_agent_values([parsed], warnings)
    return parsed
