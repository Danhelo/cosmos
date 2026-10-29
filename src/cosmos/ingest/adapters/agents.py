"""Agents: any Inspect sample whose model calls run in agent spans (``react()``, handoffs, Orbit agents).

Each ``span(type="agent")`` names the agent its events belong to (the innermost one wins, so a handoff's
events are the sub-agent's). From them this adapter fills in what the adapters before it left empty:

- the roster: every agent that called a model, with the model it used most (``role`` is ``handoff``
  for an agent another one handed off to);
- per-agent conversations, when there are two agents or more: what that agent's model saw and said,
  rebuilt from its last model call's input and output, then the tool results of that output's calls.
  A sample with one agent has its conversation in the chat already.

The auditor's own model calls (orbit_audit spans) are nobody's.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from typing import Any

from inspect_ai.log import EvalLog, EvalSample
from inspect_ai.model import ChatMessageTool

from cosmos.ingest.context import AGENT_SPAN, Label, SampleContext
from cosmos.ingest.output import ParsedMessage, ParsedSample

SOURCE = "agents"


class AgentsAdapter:
    name = "agents"
    version = "1"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return any(e.event == "span_begin" and getattr(e, "type", None) == AGENT_SPAN for e in sample.events)

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        events: dict[str, list[Any]] = {}
        handoffs: set[str] = set()
        for scope, event in ctx.events():
            if event.event == "tool" and getattr(event, "agent", None):
                handoffs.add(event.agent)
            if scope.agent is None or scope.auditor or event.event not in ("model", "tool"):
                continue
            events.setdefault(scope.agent.name, []).append(event)
        callers = {name: mine for name, mine in events.items() if any(e.event == "model" for e in mine)}
        if not callers:
            return
        roster = out.agents
        if not roster:
            roster = [
                {
                    "name": name,
                    "role": "handoff" if name in handoffs else None,
                    "model": _main_model(mine),
                    "source": SOURCE,
                }
                for name, mine in callers.items()
            ]
        names = {a.get("name") for a in roster} | set(callers)
        if len(names) < 2:
            out.agents = roster
            return
        have = {m.agent for m in out.agent_messages}
        added: list[ParsedMessage] = []
        for name, mine in callers.items():
            if name not in have:
                added += agent_messages(name, conversation(mine), ctx.label)
        out.agents = roster
        out.agent_messages += added
        if not any(a.get("is_answer") for a in roster):
            mark_answer(roster, out.agent_messages, ctx.sample)


def _main_model(events: Sequence[Any]) -> str | None:
    models = Counter(e.model for e in events if e.event == "model" and e.model)
    return models.most_common(1)[0][0] if models else None


def conversation(events: Sequence[Any]) -> list[Any]:
    """What an agent's model saw and said: its last model call's input and output, then the results of
    that output's tool calls (``events`` are the agent's own model and tool events, in order)."""
    last = next((i for i in range(len(events) - 1, -1, -1) if events[i].event == "model"), None)
    if last is None:
        return []
    call = events[last]
    messages = list(call.input or [])
    output = call.output.choices[0].message if call.output and call.output.choices else None
    if output is None:
        return messages
    messages.append(output)
    asked = {c.id for c in output.tool_calls or []}
    for event in events[last + 1 :]:
        if event.event == "tool" and event.id in asked:
            messages.append(
                ChatMessageTool(
                    id=getattr(event, "message_id", None),
                    content=_tool_text(event.result),
                    tool_call_id=event.id,
                    function=event.function,
                    error=event.error,
                )
            )
    return messages


def _tool_text(result: Any) -> str:
    if isinstance(result, str):
        return result
    if isinstance(result, list):
        return "\n".join(
            getattr(item, "text", "") or f"({getattr(item, 'type', 'content')})" for item in result
        )
    if hasattr(result, "type"):
        return getattr(result, "text", "") or f"({result.type})"
    return "" if result is None else str(result)


def agent_messages(agent: str, messages: Sequence[Any], label: Label | None = None) -> list[ParsedMessage]:
    """One agent's conversation as ``kind="agent"`` messages (numbered later, after the branch's own)."""
    parsed = []
    for message in messages:
        author = label(message) if label else None
        if not author:
            author = f"agent:{agent}" if message.role == "assistant" else message.role
        calls = getattr(message, "tool_calls", None) or []
        parsed.append(
            ParsedMessage(
                seq=0,
                kind="agent",
                role=message.role,
                agent=agent,
                channel=None,
                sender=None,
                recipients=[],
                author=str(author),
                content=message.text,
                tool_calls=[{"id": c.id, "function": c.function, "arguments": c.arguments} for c in calls],
                tool_call_id=getattr(message, "tool_call_id", None),
                source_id=message.id,
                revision=None,
            )
        )
    return parsed


def mark_answer(roster: list[dict[str, Any]], messages: Sequence[ParsedMessage], sample: EvalSample) -> None:
    """Mark the agent whose conversation ends with the sample's last assistant message (its answer)."""
    final = next((m for m in reversed(sample.messages) if m.role == "assistant"), None)
    if final is None or final.id is None:
        return
    said: dict[str, str | None] = {}
    for message in messages:
        if message.role == "assistant":
            said[message.agent or ""] = message.source_id
    for agent in roster:
        if said.get(agent.get("name") or "") == final.id:
            agent["is_answer"] = True
            return
