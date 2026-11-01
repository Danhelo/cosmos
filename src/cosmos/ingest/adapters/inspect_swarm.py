"""inspect_swarm (Meridian): a swarm of members replaces the task's solver.

Checked against a real log, ``inspect_swarm`` 0.2.1 on ``inspect_ai`` 0.3.286 (tests/fixtures/swarm,
written by scripts/make_swarm_log.py; the weekly compat job parses a fresh one with the latest releases).
The records it writes (format ``version`` 1), as this adapter reads them:

- a timeline per member, named after it (description ``Swarm member``), holding that member's agent span:
  its model calls and tool spans;
- store ``inspect_swarm:result``: ``members[{name, role, state, status, submitted, time, sandbox,
  gate_checks, gate_passes, first_pass_time}]`` in roster order and ``final{mode, member, reason,
  provisional}``, ``member`` being the member whose output is the answer (``None`` without one). A
  member's ``status`` is how it ended: ``submitted``, ``unsubmitted``, ``stopped``, ``cancelled``,
  ``errored``, ``member_limit:<type>``, ...;
- store ``inspect_swarm:ledger``: ``version``, ``budget``, ``caps`` (``cost``, ``tokens``, ``time``),
  ``sample_limits``, ``members[{name, status, bridged, meter{usage{total_tokens, ...}, cost,
  suspended_cost}, calls{calls, cache_replays, errored, no_usage, unpriced}, cancelled, ...}]``,
  ``runtime``, ``final`` and ``swarm`` meters, ``calls``, ``stop_reason`` (why the swarm stopped its
  members), ``ended_by`` (``sample_limit:<type>``, ``operator``, ``unknown`` or ``None``),
  ``interrupted`` and ``total_complete`` (no call missing from its usage and cost);
- store ``inspect_swarm:metrics``: ``tokens``, ``cost``, ``wall_clock``, ``steps_to_answer``,
  ``longest_member_steps``, ``never_acted``, ``tools_unwired`` and ``members[{name, tokens, cost,
  running_time, gate_checks, gate_passes, comm{<channel>: {records, record_bytes, rejections{<control>:
  n}, reads, listings}}, waits, waits_by_outcome, wait_time, idle_time}]``;
- info events with source ``inspect_swarm``: the ledger and the metrics again (``type`` ``ledger`` or
  ``metrics`` and the record's fields; read when the store lacks the key), and evidence ``{version,
  type, kind, member, span_id, ...}``: ``result`` (``member_result`` with the member's ``status``,
  ``final`` with the chosen ``member``) and ``comm`` (``sent``, ``delivered``, ``read``, ``waited``: the
  channels' traffic, which the metrics count).

A store key or an info event ``type`` other than these, or a record version other than 1, is a warning,
never an exception. Older field names are still read where they are unambiguous (an ``answer`` member
name, ``meter.tokens``, a ``members`` object keyed by name, totals under ``totals``).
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
EVIDENCE = frozenset({"result", "comm"})
"""Info event types that are evidence, not records: the store and the metrics already sum them up."""
VERSIONS = frozenset({1})
TOTALS = ("tokens", "cost", "wall_clock", "steps_to_answer", "longest_member_steps")
COMM_FIELDS = ("records", "record_bytes", "reads", "listings")


class InspectSwarmAdapter:
    name = SOURCE
    version = "1"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return any(str(key).startswith(PREFIX) for key in sample.store or {}) or any(
            e.event == "info" and getattr(e, "source", None) == SOURCE for e in sample.events
        )

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        records, evidence = self._records(ctx)
        result, ledger, metrics = (records.get(kind, {}) for kind in RECORDS)
        members = _members(result, ledger, metrics, ctx)
        answer = _answer(result, evidence)
        timelines = {t.name: t for t in ctx.sample.timelines or []}
        roster, conversations = [], []
        for name in members:
            events = _timeline_events(timelines[name].root) if name in timelines else []
            status = (
                _member(result, name).get("status")
                or evidence.get(name)
                or _member(ledger, name).get("status")
            )
            role = _member(result, name).get("role")
            roster.append(
                {
                    "name": name,
                    "role": role if isinstance(role, str) and role else "member",
                    "model": _main_model(events) or ctx.log.eval.model,
                    "status": status if isinstance(status, str) else None,
                    "is_answer": name == answer or _member(result, name).get("is_answer") is True,
                    "source": SOURCE,
                }
            )
            conversations += agent_messages(name, conversation(events), ctx.label)
        panels = []
        if ledger:
            panels.append(_panel("swarm.ledger", "Swarm budget", _ledger_panel(ledger, members, answer)))
        if metrics:
            panels.append(_panel("swarm.metrics", "Swarm metrics", _metrics_panel(metrics, members)))
        out.agents = roster
        out.agent_messages += conversations
        out.panels += panels
        out.metrics.update(_metrics(metrics))
        ctx.annotators.append(_annotate)
        ctx.sources.add(SOURCE)

    def _records(self, ctx: SampleContext) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
        """The three records, from the store first, else from their info events; and what the ``result``
        evidence says: each member's ``status`` by name, and the chosen member under ``None``."""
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
                _check_version(ctx, key, value)
                records[kind] = value
        evidence: dict[Any, Any] = {}
        for _, event in ctx.events():
            if event.event != "info" or getattr(event, "source", None) != SOURCE:
                continue
            data = as_dict(getattr(event, "data", None))
            kind = _record_kind(data)
            if kind in RECORDS:
                if kind not in records:
                    _check_version(ctx, f"{kind} event", data)
                    records[kind] = {k: v for k, v in data.items() if k not in ("event", "type", "kind")}
            elif kind in EVIDENCE:
                if kind == "result" and data.get("kind") == "member_result" and data.get("member"):
                    evidence[data["member"]] = data.get("status")
                elif kind == "result" and data.get("kind") == "final":
                    evidence[None] = data.get("member")
            else:
                ctx.warn(f"unknown inspect_swarm event: {brief(getattr(event, 'data', None))}")
        return records, evidence


def _annotate(event: Any) -> dict[str, Any] | None:
    """Timeline fields of an inspect_swarm event: its source and a one-line ``summary`` of what happened
    (``sent on shared_memory``, ``react-2 submitted``, ``answer: react-2``) instead of the raw record."""
    data = getattr(event, "data", None)
    if getattr(event, "source", None) != SOURCE or not isinstance(data, dict):
        return None
    kind, sub = _record_kind(data), data.get("kind")
    if kind == "comm":
        summary = f"{sub or 'comm'} on {data.get('channel') or 'a channel'}"
        if data.get("rejected"):
            summary += " (rejected)"
    elif kind == "result" and sub == "final":
        summary = f"answer: {data['member']}" if data.get("member") else "no answer"
    elif kind == "result":
        summary = f"{data.get('member') or 'member'} {data.get('status') or 'finished'}"
    else:
        summary = str(kind or "record")
    return {"source": SOURCE, "summary": summary, "member": data.get("member")}


def _check_version(ctx: SampleContext, what: str, record: dict[str, Any]) -> None:
    version = record.get("version")
    if version is not None and version not in VERSIONS:
        ctx.warn(f"inspect_swarm {what} has format version {version!r}; this adapter reads version 1")


def _record_kind(data: dict[str, Any]) -> str | None:
    """An info event's ``type`` (``ledger``, ``metrics``, ``result``, ``comm``, ...), else None."""
    for field in ("type", "event"):
        name = data.get(field)
        if isinstance(name, str):
            return name.removeprefix(PREFIX)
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
    """Member names in roster order (as the records list them), then members only a timeline names."""
    names: dict[str, None] = {}
    for record in (result, ledger, metrics):
        for member in _member_list(record):
            names.setdefault(member["name"], None)
    for timeline in ctx.sample.timelines or []:
        if timeline.name not in names and any(e.event == "model" for e in _timeline_events(timeline.root)):
            names.setdefault(timeline.name, None)
    names.pop("default", None)
    return list(names)


def _answer(result: dict[str, Any], evidence: dict[Any, Any]) -> str | None:
    """The member whose output is the answer: ``final.member``, else the ``final`` evidence."""
    for value in (as_dict(result.get("final")).get("member"), result.get("answer"), evidence.get(None)):
        if isinstance(value, dict):
            value = value.get("member") or value.get("name")
        if isinstance(value, str) and value:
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


def _ledger_panel(ledger: dict[str, Any], names: list[str], answer: str | None) -> dict[str, Any]:
    """Caps, why the swarm stopped, and per-member status, model calls, tokens and cost."""
    rows = []
    for name in names:
        member = _member(ledger, name)
        if not member:
            continue
        meter = as_dict(member.get("meter"))
        calls = member.get("calls")
        rows.append(
            {
                "name": name,
                "status": member.get("status"),
                "bridged": member.get("bridged"),
                "cancelled": member.get("cancelled"),
                "calls": as_dict(calls).get("calls") if isinstance(calls, dict) else calls,
                "tokens": as_dict(meter.get("usage")).get("total_tokens", meter.get("tokens")),
                "cost": meter.get("cost"),
            }
        )
    swarm = as_dict(ledger.get("swarm"))
    return {
        "version": ledger.get("version"),
        "caps": as_dict(ledger.get("caps")),
        "stop_reason": ledger.get("stop_reason"),
        "ended_by": ledger.get("ended_by"),
        "interrupted": ledger.get("interrupted"),
        "total_complete": ledger.get("total_complete"),
        "tokens": as_dict(swarm.get("usage")).get("total_tokens"),
        "cost": swarm.get("cost"),
        "answer": answer,
        "members": rows,
    }


def _totals(metrics: dict[str, Any]) -> dict[str, Any]:
    nested = as_dict(metrics.get("totals"))
    return {key: nested.get(key, metrics.get(key)) for key in TOTALS}


def _rejections(value: Any) -> Any:
    """Rejected attempts: a count by control (summed), or a plain count."""
    if isinstance(value, dict):
        return sum(n for n in value.values() if isinstance(n, int | float) and not isinstance(n, bool))
    return value


def _metrics_panel(metrics: dict[str, Any], names: list[str]) -> dict[str, Any]:
    """Swarm totals, per-member usage and waits, and communication counts per member and channel."""
    rows, comm = [], []
    for name in names:
        member = _member(metrics, name)
        if not member:
            continue
        rows.append(
            {
                "name": name,
                **{k: member.get(k) for k in ("tokens", "cost", "running_time", "waits", "idle_time")},
            }
        )
        for channel, counts in as_dict(member.get("comm")).items():
            counts = as_dict(counts)
            comm.append(
                {
                    "member": name,
                    "channel": str(channel),
                    **{k: counts.get(k) for k in COMM_FIELDS},
                    "rejections": _rejections(counts.get("rejections")),
                }
            )
    extra = {k: metrics.get(k) for k in ("never_acted", "tools_unwired") if metrics.get(k)}
    return {"totals": _totals(metrics), **extra, "members": rows, "comm": comm}


def _metrics(metrics: dict[str, Any]) -> dict[str, float]:
    """Numbers worth comparing across runs: ``swarm.cost``, ``swarm.tokens``, ``swarm.steps_to_answer``..."""
    values = {f"swarm.{key}": _number(value) for key, value in _totals(metrics).items()}
    return {key: value for key, value in values.items() if value is not None}
