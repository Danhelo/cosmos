"""Orbit's schedule as a timeline: ``agents``, one lane per agent, one bar per activation.

Orbit (the ``Danhelo/orbit`` fork ma-auto-evals pins) writes these info events, none with a ``source``:

- ``{"orbit_schedule": {schema_version: 1, sequence, kind, revision, ...}}`` from ``ScheduleRuntime._emit``
  (``orbit/execution/plans.py``), of ``kind``:
  ``step_started`` (``step_execution_id``, ``step_id``, ``cycle``, ``agents``), ``activation_started``
  (``activation_id``, ``step_execution_id``, ``agent``), ``activation_finished`` (the same plus ``status``:
  ``completed``, ``skipped``, ``failed`` or ``cancelled``, and ``reason``), ``step_finished``
  (``step_execution_id``, ``status``: ``completed``, ``failed``, ``cancelled`` or ``unrunnable``), and the
  plan amendments ``remaining_agents_replaced`` and ``pending_steps_replaced`` (``actor``, ``reason``). Their
  ``revision`` is the plan's own (amendments move it), kept as ``plan_revision``;
- ``{"orbit_agent_started": {agent, turn, schedule_activation_id, ...}}`` when an agent's turn begins;
- the orchestrator's lines ``Turn N: k agents, complete=...``, ``Starting experiment: <name>`` and
  ``Experiment complete: N turns, 1.2s, halt_reason=<reason>``.

The timeline's root holds a lane span per agent (roster order, then any other agent the records name),
each holding its activations as spans, and after the lanes the sample-level markers (turns, the start and
end of the experiment, a step that did not complete, a plan amendment) as events. Channel posts (the
``orbit.communication`` ``sent`` events) are events inside the activation that sent them, or on the
sender's lane when none was running. Under orbit_audit every record sits in a ``span(type="branch")``,
and a rollback's child runs the schedule again: each node carries its ``branch``, and an activation's
``revision`` is the first orbit_audit revision recorded on its branch while it ran, else the last before.

The records the timeline shows are ``SampleContext.consumed``, so they stay out of ``info``. A record it
cannot read (another ``schema_version``, an unknown ``kind``, a field missing or of the wrong type) stays
in ``info`` and is counted in one warning per problem. An ``orbit_agent_started`` that starts no scheduled
activation (an agent called as a tool, an unscheduled invocation) is not shown, so it stays in ``info``
too, without a warning. Over ``MAX_TIMELINE_NODES`` the tree is cut breadth first, the lanes sharing what
is left, and only the records of the nodes kept are consumed.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Hashable
from itertools import zip_longest
from typing import Any

from cosmos.ingest.context import MAX_TIMELINE_NODES, SampleContext
from cosmos.ingest.output import as_dict, opt_int

NAME = "agents"
DESCRIPTION = (
    "Orbit's schedule: a lane per agent, a bar per activation with the posts it sent, turns on the axis"
)
SCHEDULE_KEY = "orbit_schedule"
AGENT_STARTED_KEY = "orbit_agent_started"
SCHEMA_VERSION = 1
AUDIT_SOURCE = "orbit_audit"
COMMUNICATION_SOURCE = "orbit.communication"
LANE_SPAN = "orbit.agent"
ACTIVATION_SPAN = "orbit.activation"
POST_CHARS = 2000
"""A post's text is kept up to this many characters on the timeline (the transcript has all of it)."""

AMENDMENTS = frozenset({"remaining_agents_replaced", "pending_steps_replaced"})
KINDS = frozenset({"step_started", "activation_started", "activation_finished", "step_finished"}) | AMENDMENTS
TURN = re.compile(r"Turn (\d+): (\d+) agents, complete=(True|False)")
START = re.compile(r"Starting experiment: (.+)")
COMPLETE = re.compile(r"Experiment complete: (\d+) turns, (\d+(?:\.\d+)?)s, halt_reason=(.*)")


def schedule_timeline(
    ctx: SampleContext, roster: list[str], posts: dict[str, dict[str, Any]]
) -> dict[str, Any] | None:
    """The ``agents`` timeline of an Orbit sample, or None when it has no schedule records; marks the
    records it shows as consumed. ``posts`` are the channel posts by id (store and branch records)."""
    builder = _Builder(roster, posts)
    for scope, event in ctx.events():
        if event.event == "info":
            builder.read(scope.branch, event)
    for issue, count in sorted(builder.issues.items()):
        ctx.warn(f"{SCHEDULE_KEY}: {count} record(s) {issue}; left in the info timeline")
    if not builder.activations:
        return None
    root = builder.root()
    if (size := _size(root)) > MAX_TIMELINE_NODES:
        ctx.warn(f"timeline {NAME!r} has {size} nodes, over {MAX_TIMELINE_NODES}; the rest is cut")
        _cut(root, MAX_TIMELINE_NODES)
    ctx.consumed.update(builder.shown(root))
    return {"name": NAME, "description": DESCRIPTION, "root": root}


class _Builder:
    def __init__(self, roster: list[str], posts: dict[str, dict[str, Any]]) -> None:
        self.posts = posts
        self.lanes: dict[str, dict[str, Any]] = {}
        for agent in roster:
            self._lane(agent)
        self.markers: list[dict[str, Any]] = []
        self.activations: list[dict[str, Any]] = []
        self.steps: dict[tuple[str | None, str], dict[str, Any]] = {}
        self.open: dict[tuple[str | None, str], dict[str, Any]] = {}
        """(branch, activation id) -> the running activation."""
        self.inside: set[int] = set()
        """Running activations (by id()) that have seen an orbit_audit revision of their own."""
        self.revision: dict[str | None, int] = {}
        """The orbit_audit revision last recorded on each branch."""
        self.consumed: dict[str, Hashable] = {}
        """Record uuid -> what shows it: a node (by id()) or a step run ``(branch, step_execution_id)``."""
        self.issues: Counter[str] = Counter()

    # -------------------------------------------------------------- reading
    def read(self, branch: str | None, event: Any) -> None:
        source = getattr(event, "source", None)
        data = getattr(event, "data", None)
        if source == AUDIT_SOURCE:
            self._audit(branch, data)
        elif source == COMMUNICATION_SOURCE:
            self._sent(branch, event, data)
        elif source is not None:
            return
        elif isinstance(data, dict) and SCHEDULE_KEY in data:
            self._consume(event, self._schedule(branch, event, data[SCHEDULE_KEY]))
        elif isinstance(data, dict) and AGENT_STARTED_KEY in data:
            self._consume(event, self._agent_started(branch, data[AGENT_STARTED_KEY]))
        elif isinstance(data, str) and (marker := _text_marker(data)) is not None:
            self.markers.append(node := {**self._event(event), "branch": branch, **marker})
            self._consume(event, id(node))

    def _consume(self, event: Any, holder: Hashable | None) -> None:
        if event.uuid and holder is not None:
            self.consumed[event.uuid] = holder

    def shown(self, root: dict[str, Any]) -> set[str]:
        """The records whose node is still in ``root`` (all of them unless it was cut)."""
        kept: set[Hashable] = set()
        for node in _walk(root):
            kept.add(id(node))
            if node.get("span_type") == ACTIVATION_SPAN or node.get("record") == "orbit.step":
                kept.add((node.get("branch"), node.get("step_execution")))
        return {uuid for uuid, holder in self.consumed.items() if holder in kept}

    def _audit(self, branch: str | None, data: Any) -> None:
        revision = opt_int(as_dict(data).get("revision"))
        if revision is None:
            return
        self.revision[branch] = revision
        for (open_branch, _), node in self.open.items():
            if open_branch == branch and id(node) not in self.inside:
                node["revision"] = revision
                self.inside.add(id(node))

    def _schedule(self, branch: str | None, event: Any, record: Any) -> Hashable | None:
        """Read one ``orbit_schedule`` record; what shows it, or None when it cannot be read."""
        if not isinstance(record, dict):
            self.issues["that are not an object"] += 1
            return None
        if not _is_version(record.get("schema_version")):
            self.issues[f"of schema_version {repr(record.get('schema_version'))[:40]}"] += 1
            return None
        kind = record.get("kind")
        if not isinstance(kind, str) or kind not in KINDS:
            self.issues[f"of unknown kind {str(kind)[:40]!r}"] += 1
            return None
        if kind in AMENDMENTS:
            self.markers.append(
                node := {
                    **self._event(event),
                    "record": "orbit.plan",
                    "branch": branch,
                    "kind": kind,
                    "actor": _text(record.get("actor")),
                    "reason": _text(record.get("reason")),
                    "plan_revision": opt_int(record.get("revision")),
                }
            )
            return id(node)
        step_run = record.get("step_execution_id")
        if not isinstance(step_run, str):
            self.issues[f"of kind {kind!r} without a step_execution_id"] += 1
            return None
        if kind == "step_started":
            self.steps[(branch, step_run)] = {
                "step": _text(record.get("step_id")),
                "cycle": opt_int(record.get("cycle")),
            }
            return (branch, step_run)  # shown by its activations (or the marker of a step that failed)
        if kind == "step_finished":
            status = _text(record.get("status"))
            if status != "completed":  # a step that did not complete ends the schedule: a marker
                step = self.steps.get((branch, step_run), {})
                self.markers.append(
                    {
                        **self._event(event),
                        "record": "orbit.step",
                        "branch": branch,
                        "status": status,
                        "step": step.get("step"),
                        "step_execution": step_run,
                    }
                )
            return (branch, step_run)
        activation, agent = record.get("activation_id"), record.get("agent")
        if not (isinstance(activation, str) and isinstance(agent, str)):
            self.issues[f"of kind {kind!r} without an activation_id or agent"] += 1
            return None
        if kind == "activation_started":
            return self._start(branch, event, record, step_run, activation, agent)
        node = self.open.pop((branch, activation), None)
        if node is None:
            self.issues["of kind 'activation_finished' for an activation that never started"] += 1
            return None
        self.inside.discard(id(node))
        node["end"] = self._at(event)
        node["status"] = _text(record.get("status"))
        node["reason"] = _text(record.get("reason"))
        return id(node)

    def _start(
        self,
        branch: str | None,
        event: Any,
        record: dict[str, Any],
        step_run: str,
        activation: str,
        agent: str,
    ) -> Hashable | None:
        if (branch, activation) in self.open:
            self.issues["of kind 'activation_started' for an activation already running"] += 1
            return None
        step = self.steps.get((branch, step_run), {})
        node: dict[str, Any] = {
            "type": "span",
            "id": f"{branch}/{activation}" if branch else activation,
            "name": step.get("step") or activation,
            "span_type": ACTIVATION_SPAN,
            "start": self._at(event),
            "end": None,
            "items": [],
            "activation": activation,
            "agent": agent,
            "step": step.get("step"),
            "step_execution": step_run,
            "cycle": step.get("cycle"),
            "turn": None,
            "status": None,
            "reason": None,
            "branch": branch,
            "revision": self.revision.get(branch),
            "plan_revision": opt_int(record.get("revision")),
        }
        self.open[(branch, activation)] = node
        self.activations.append(node)
        self._lane(agent)["items"].append(node)
        return id(node)

    def _agent_started(self, branch: str | None, record: Any) -> Hashable | None:
        """Give a running activation its turn. Shown only then: a nested or unscheduled invocation (no
        ``schedule_activation_id``) is left to the info timeline."""
        if not isinstance(record, dict):
            self.issues[f"of {AGENT_STARTED_KEY} that are not an object"] += 1
            return None
        if not _is_version(record.get("schema_version")):
            version = repr(record.get("schema_version"))[:40]
            self.issues[f"of {AGENT_STARTED_KEY} of schema_version {version}"] += 1
            return None
        activation = record.get("schedule_activation_id")
        node = self.open.get((branch, activation)) if isinstance(activation, str) else None
        if node is None or node["turn"] is not None or (turn := opt_int(record.get("turn"))) is None:
            return None
        node["turn"] = turn
        return id(node)

    def _sent(self, branch: str | None, event: Any, data: Any) -> None:
        data = as_dict(data)
        if data.get("kind") != "sent" or not isinstance(data.get("agent_id"), str):
            return
        agent = data["agent_id"]
        running = [n for (b, _), n in self.open.items() if b == branch and n["agent"] == agent]
        into = running[-1]["items"] if running else self._lane(agent)["items"]
        ids = data.get("message_ids")
        for message_id in ids if isinstance(ids, list) else []:
            post = as_dict(self.posts.get(str(message_id)))
            text = str(post.get("content") or "")
            recipients = post.get("recipients")
            node = {
                **self._event(event),
                "record": "orbit.post",
                "branch": branch,
                "agent": agent,
                "message_id": str(message_id),
                "channel": _text(post.get("channel_id") or data.get("channel_id")),
                "recipients": [str(r) for r in recipients] if isinstance(recipients, list) else [],
                "text": text[:POST_CHARS],
            }
            if len(text) > POST_CHARS:
                node["truncated"] = True
            into.append(node)

    # -------------------------------------------------------------- building
    def _lane(self, agent: str) -> dict[str, Any]:
        if agent not in self.lanes:
            self.lanes[agent] = {
                "type": "span",
                "id": f"agent:{agent}",
                "name": agent,
                "span_type": LANE_SPAN,
                "start": None,
                "end": None,
                "items": [],
            }
        return self.lanes[agent]

    @staticmethod
    def _at(event: Any) -> str | None:
        return event.timestamp.isoformat() if event.timestamp else None

    def _event(self, event: Any) -> dict[str, Any]:
        return {"type": "event", "event": "info", "uuid": event.uuid, "at": self._at(event)}

    def root(self) -> dict[str, Any]:
        for lane in self.lanes.values():
            times = [t for node in lane["items"] for t in _times(node)]
            lane["start"], lane["end"] = min(times, default=None), max(times, default=None)
        times = [t for lane in self.lanes.values() for t in (lane["start"], lane["end"]) if t]
        times += [m["at"] for m in self.markers if m["at"]]
        return {
            "type": "span",
            "id": NAME,
            "name": NAME,
            "span_type": None,
            "start": min(times, default=None),
            "end": max(times, default=None),
            "items": [*self.lanes.values(), *self.markers],
        }


def _text_marker(text: str) -> dict[str, Any] | None:
    """A turn, start or end line of Orbit's orchestrator as a marker's fields."""
    if match := TURN.fullmatch(text):
        return {
            "record": "orbit.turn",
            "turn": int(match[1]),
            "count": int(match[2]),
            "complete": match[3] == "True",
        }
    if match := START.fullmatch(text):
        return {"record": "orbit.start", "summary": match[1][:160]}
    if match := COMPLETE.fullmatch(text):
        return {
            "record": "orbit.complete",
            "turns": int(match[1]),
            "seconds": float(match[2]),
            "halt_reason": match[3][:160],
        }
    return None


def _is_version(value: Any) -> bool:
    return type(value) is int and value == SCHEMA_VERSION


def _text(value: Any) -> str | None:
    return str(value)[:400] if value is not None else None


def _times(node: dict[str, Any]) -> list[str]:
    if node["type"] == "event":
        return [node["at"]] if node["at"] else []
    return [t for t in (node["start"], node["end"]) if t] + [
        t for child in node["items"] for t in _times(child)
    ]


def _walk(node: dict[str, Any]):
    yield node
    for child in node.get("items", ()):
        yield from _walk(child)


def _size(node: dict[str, Any]) -> int:
    return sum(1 for _ in _walk(node))


def _cut(root: dict[str, Any], budget: int) -> None:
    """Keep ``budget`` nodes below ``root``, breadth first: the lanes and markers, then the activations,
    then the posts. Each level takes its parents' children in turn, so the lanes share what is left, and
    a parent keeps the earliest of its own."""
    level = [root]
    while level:
        parents = [node for node in level if "items" in node]
        turns = (child for group in zip_longest(*(p["items"] for p in parents)) for child in group)
        taken = [child for child in turns if child is not None][: max(budget, 0)]
        budget -= len(taken)
        keep = {id(child) for child in taken}
        for parent in parents:
            parent["items"] = [child for child in parent["items"] if id(child) in keep]
        level = taken
