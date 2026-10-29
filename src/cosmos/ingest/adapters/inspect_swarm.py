"""inspect_swarm (Meridian): a swarm of members replaces the task's solver.

Written against tests/fixtures/swarm, which is SYNTHETIC (scripts/make_inspect_fixtures.py): the real
package needs a newer ``inspect_ai`` than cosmos pins. Check these shapes against a real log before
relying on them. What the adapter reads, as the documentation describes it:

- a timeline per member, named after it, holding that member's events (model calls, tool calls);
- store ``inspect_swarm:result``: ``members[{name, status, state}]`` and which member's output is the
  answer (``answer``; also read: ``answer_member``, or ``is_answer`` on a member);
- store ``inspect_swarm:ledger``: ``version``, ``caps``, ``members[{name, status, bridged, meter, calls}]``
  (``meter``: the member's ``tokens`` and ``cost``), ``stop_reason``, ``ended_by``, ``total_complete``;
- store ``inspect_swarm:metrics``: swarm totals (``tokens``, ``cost``, ``running_time``,
  ``steps_to_answer``; top level or under ``totals``) and per-member ``tokens``, ``cost``,
  ``running_time`` and ``comm`` per channel (``records``, ``reads``, ``rejections``, ``waits``,
  ``idle_time``); ``members`` is a list or an object keyed by name;
- each of the three also as an info event with source ``inspect_swarm`` whose ``event`` names it (used
  when the store lacks the key).

The filesystem channel shows up only as members' tool events. Anything else from inspect_swarm (another
store key or info event, such as the shared-memory channel's records, whose shape is not documented
yet) becomes a warning, never an exception.
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.adapters.agents import agent_messages, conversation
from cosmos.ingest.context import SampleContext
from cosmos.ingest.output import ParsedSample, as_dict, brief

SOURCE = "inspect_swarm"
PREFIX = f"{SOURCE}:"
RECORDS = ("result", "ledger", "metrics")
TOTALS = ("tokens", "cost", "running_time", "steps_to_answer")
COMM_FIELDS = ("records", "reads", "rejections", "waits", "idle_time")


class InspectSwarmAdapter:
    name = SOURCE
    version = "1"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return any(str(key).startswith(PREFIX) for key in sample.store or {}) or any(
            e.event == "info" and getattr(e, "source", None) == SOURCE for e in sample.events
        )

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        records = self._records(ctx)
        result, ledger, metrics = (records.get(kind, {}) for kind in RECORDS)
        members = _members(result, ledger, metrics, ctx)
        answer = _answer(result)
        timelines = {t.name: t for t in ctx.sample.timelines or []}
        roster, conversations = [], []
        for name in members:
            events = _timeline_events(timelines[name].root) if name in timelines else []
            status = _member(result, name).get("status") or _member(ledger, name).get("status")
            roster.append(
                {
                    "name": name,
                    "role": "member",
                    "model": _main_model(events) or ctx.log.eval.model,
                    "status": status if isinstance(status, str) else None,
                    "is_answer": name == answer or _member(result, name).get("is_answer") is True,
                    "source": SOURCE,
                }
            )
            conversations += agent_messages(name, conversation(events), ctx.label)
        panels = []
        if ledger:
            panels.append(_panel("swarm.ledger", "Swarm budget", _ledger_panel(ledger, members)))
        if metrics:
            panels.append(_panel("swarm.metrics", "Swarm metrics", _metrics_panel(metrics, members)))
        out.agents = roster
        out.agent_messages += conversations
        out.panels += panels
        out.metrics.update(_metrics(ledger, metrics))

    def _records(self, ctx: SampleContext) -> dict[str, dict[str, Any]]:
        """The three documented records, from the store first, else from their info events."""
        records: dict[str, dict[str, Any]] = {}
        for key, value in (ctx.sample.store or {}).items():
            if not str(key).startswith(PREFIX):
                continue
            kind = str(key)[len(PREFIX) :]
            if kind not in RECORDS:
                ctx.warn(f"unknown inspect_swarm store key {key!r}")
            elif not isinstance(value, dict):
                ctx.warn(f"inspect_swarm store key {key!r} is not an object: {brief(value)}")
            else:
                records[kind] = value
        for _, event in ctx.events():
            if event.event != "info" or getattr(event, "source", None) != SOURCE:
                continue
            data = getattr(event, "data", None)
            kind = _record_kind(data)
            if kind is None:
                ctx.warn(f"unknown inspect_swarm event: {brief(data)}")
            elif kind not in records:
                records[kind] = {k: v for k, v in as_dict(data).items() if k not in ("event", "type", "kind")}
        return records


def _record_kind(data: Any) -> str | None:
    """``result``, ``ledger`` or ``metrics`` when an info event's data is one of those records."""
    if not isinstance(data, dict):
        return None
    for field in ("event", "type", "kind"):
        name = data.get(field)
        if isinstance(name, str):
            name = name.removeprefix(PREFIX)
            if name in RECORDS:
                return name
    return None


def _member_list(record: dict[str, Any]) -> list[dict[str, Any]]:
    """A record's members as ``[{name, ...}]``, whether listed or keyed by name."""
    members = record.get("members")
    if isinstance(members, dict):
        return [{"name": str(name), **as_dict(value)} for name, value in members.items()]
    if isinstance(members, list):
        return [m for m in members if isinstance(m, dict) and isinstance(m.get("name"), str)]
    return []


def _member(record: dict[str, Any], name: str) -> dict[str, Any]:
    return next((m for m in _member_list(record) if m["name"] == name), {})


def _members(
    result: dict[str, Any], ledger: dict[str, Any], metrics: dict[str, Any], ctx: SampleContext
) -> list[str]:
    """Member names in the order the records list them, then members only a timeline names."""
    names: dict[str, None] = {}
    for record in (result, ledger, metrics):
        for member in _member_list(record):
            names.setdefault(member["name"], None)
    for timeline in ctx.sample.timelines or []:
        if timeline.name not in names and any(e.event == "model" for e in _timeline_events(timeline.root)):
            names.setdefault(timeline.name, None)
    names.pop("default", None)
    return list(names)


def _answer(result: dict[str, Any]) -> str | None:
    for key in ("answer", "answer_member"):
        value = result.get(key)
        if isinstance(value, dict):
            value = value.get("member") or value.get("name")
        if isinstance(value, str):
            return value
    return None


def _timeline_events(span: Any) -> list[Any]:
    """The events of a timeline span and its child spans, in order (unresolved references skipped)."""
    events = []
    for item in getattr(span, "content", None) or []:
        if item.type == "span":
            events += _timeline_events(item)
        elif not isinstance(item.event, str):
            events.append(item.event)
    return events


def _main_model(events: list[Any]) -> str | None:
    models = Counter(e.model for e in events if e.event == "model" and e.model)
    return models.most_common(1)[0][0] if models else None


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


def _panel(key: str, title: str, data: dict[str, Any]) -> dict[str, Any]:
    return {"adapter": SOURCE, "key": key, "title": title, "data": data}


def _ledger_panel(ledger: dict[str, Any], names: list[str]) -> dict[str, Any]:
    """Caps, why the swarm stopped, and per-member status, usage and calls."""
    rows = []
    for name in names:
        member = _member(ledger, name)
        if not member:
            continue
        meter = as_dict(member.get("meter"))
        rows.append(
            {
                "name": name,
                "status": member.get("status"),
                "bridged": member.get("bridged"),
                "calls": member.get("calls"),
                "tokens": meter.get("tokens"),
                "cost": meter.get("cost"),
            }
        )
    return {
        "version": ledger.get("version"),
        "caps": as_dict(ledger.get("caps")),
        "stop_reason": ledger.get("stop_reason"),
        "ended_by": ledger.get("ended_by"),
        "total_complete": ledger.get("total_complete"),
        "members": rows,
    }


def _totals(metrics: dict[str, Any]) -> dict[str, Any]:
    nested = as_dict(metrics.get("totals")) or as_dict(metrics.get("swarm"))
    return {key: nested.get(key, metrics.get(key)) for key in TOTALS}


def _metrics_panel(metrics: dict[str, Any], names: list[str]) -> dict[str, Any]:
    """Swarm totals, per-member usage, and communication counts per member and channel."""
    rows, comm = [], []
    for name in names:
        member = _member(metrics, name)
        if not member:
            continue
        rows.append({"name": name, **{key: member.get(key) for key in ("tokens", "cost", "running_time")}})
        for channel, counts in as_dict(member.get("comm")).items():
            counts = as_dict(counts)
            comm.append({"member": name, "channel": str(channel), **{k: counts.get(k) for k in COMM_FIELDS}})
    return {"totals": _totals(metrics), "members": rows, "comm": comm}


def _metrics(ledger: dict[str, Any], metrics: dict[str, Any]) -> dict[str, float]:
    """Numbers worth comparing across runs: ``swarm.cost``, ``swarm.tokens``, ``swarm.steps_to_answer``..."""
    values = {f"swarm.{key}": _number(value) for key, value in _totals(metrics).items()}
    values["swarm.members_complete"] = _number(ledger.get("total_complete"))
    return {key: value for key, value in values.items() if value is not None}
