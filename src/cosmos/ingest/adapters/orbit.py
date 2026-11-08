"""Orbit (the multi-agent runtime ma-auto-evals runs on): the roster, the output agent and channel posts.

Orbit writes into every sample:

- metadata ``experiment``: ``setup.agents`` (``name``, ``role``, ``model``, ``system_prompt``) and
  ``execution.output_agent``, whose conversation ``sample.messages`` is;
- the store key ``CommunicationState:messages``: the canonical channel posts (``SUMMARY_KEYS``);
- info events with source ``orbit.communication``, of ``kind`` ``sent``: who posted which message from
  which tool call (orbit_audit uses them to place and attribute the posts);
- its schedule's records (``orbit_schedule``, ``orbit_agent_started`` and the orchestrator's turn lines),
  which `cosmos.ingest.adapters.orbit_schedule` turns into the ``agents`` timeline.

Without orbit_audit the sample is one ``branch-0``: the posts, then the output agent's chat.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.adapters.orbit_schedule import schedule_timeline
from cosmos.ingest.context import SampleContext, chat_messages, single_branch
from cosmos.ingest.output import ParsedMessage, ParsedSample, as_dict, as_int, opt_int

COMMUNICATION_SOURCE = "orbit.communication"
MESSAGES_KEY = "CommunicationState:messages"
CHANNEL_ROLE = "channel"
SUMMARY_KEYS = ("id", "channel_id", "sender", "recipients", "content", "sequence")


@dataclass
class Sent:
    """An Orbit ``sent`` event: who posted a channel message, and from which call."""

    agent: str | None
    tool_call_id: str | None
    inspect_message_id: str | None
    revision: int | None


def experiment(sample: EvalSample) -> dict[str, Any]:
    return as_dict((sample.metadata or {}).get("experiment"))


def roster(log: EvalLog, sample: EvalSample) -> list[dict[str, Any]]:
    agents = as_dict(experiment(sample).get("setup")).get("agents")
    if not isinstance(agents, list):
        return []
    return [
        {"name": a.get("name"), "role": a.get("role"), "model": a.get("model") or log.eval.model}
        for a in agents
        if isinstance(a, dict)
    ]


def channels(sample: EvalSample) -> list[dict[str, Any]]:
    """The experiment's channels: ``id``, ``readers``, ``writers``, ``private``."""
    found = as_dict(experiment(sample).get("communication")).get("channels")
    return (
        [
            {key: channel.get(key) for key in ("id", "readers", "writers", "private")}
            for channel in found
            if isinstance(channel, dict)
        ]
        if isinstance(found, list)
        else []
    )


def output_agent(sample: EvalSample) -> str | None:
    """Whose conversation ``sample.messages`` is: Orbit's ``output_agent``, else by prompt."""
    setup = experiment(sample)
    agent = as_dict(setup.get("execution")).get("output_agent")
    if isinstance(agent, str):
        return agent
    system = next((m.text for m in sample.messages if m.role == "system"), "")
    agents = as_dict(setup.get("setup")).get("agents") or []
    for spec in agents:
        prompt = as_dict(spec).get("system_prompt")
        if prompt and system.startswith(prompt):
            return spec.get("name")
    return None


def store_posts(sample: EvalSample) -> list[dict[str, Any]]:
    """The canonical channel posts kept in the store, by sequence."""
    posts = (sample.store or {}).get(MESSAGES_KEY)
    end = (
        [{k: m.get(k) for k in SUMMARY_KEYS} for m in posts if isinstance(m, dict)]
        if isinstance(posts, list)
        else []
    )
    end.sort(key=lambda m: as_int(m.get("sequence"), 0))
    return end


def known_posts(ctx: SampleContext) -> dict[str, dict[str, Any]]:
    """Every channel post the sample records, by id: the store's, then those orbit_audit's branch records
    end with (a rolled back branch's posts are only there)."""
    posts = {str(post["id"]): post for post in store_posts(ctx.sample) if post.get("id")}
    for event in ctx.sample.events:
        data = getattr(event, "data", None)
        if (
            event.event != "info"
            or getattr(event, "source", None) != "orbit_audit"
            or not isinstance(data, dict)
        ):
            continue
        if data.get("event") == "orbit_audit_branch" and isinstance(data.get("messages"), list):
            for post in data["messages"]:
                if isinstance(post, dict) and post.get("id"):
                    posts.setdefault(str(post["id"]), post)
    return posts


def sent_events(data: Any, revision: int | None) -> list[tuple[str, Sent]]:
    """``(message id, Sent)`` for each message an ``orbit.communication`` info event says was sent."""
    if not (isinstance(data, dict) and data.get("kind") == "sent"):
        return []
    record = Sent(data.get("agent_id"), data.get("tool_call_id"), data.get("inspect_message_id"), revision)
    return [(message_id, record) for message_id in data.get("message_ids") or []]


def post_message(
    seq: int, post: dict[str, Any], author: str, revision: int | None, rewrites: list[dict[str, Any]]
) -> ParsedMessage:
    """One channel post as a transcript message."""
    return ParsedMessage(
        seq=seq,
        kind="channel",
        role=CHANNEL_ROLE,
        agent=post.get("sender"),
        channel=post.get("channel_id"),
        sender=post.get("sender"),
        recipients=[str(r) for r in post.get("recipients") or []],
        author=author,
        content=str(post.get("content") or ""),
        tool_calls=[],
        tool_call_id=None,
        source_id=post.get("id"),
        revision=revision,
        rewrites=rewrites,
        sequence=opt_int(post.get("sequence")),
    )


class OrbitAdapter:
    name = "orbit"
    version = "2"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return "experiment" in (sample.metadata or {}) or MESSAGES_KEY in (sample.store or {})

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        sample = ctx.sample
        agents = roster(ctx.log, sample)
        ctx.output_agent = output_agent(sample)
        ctx.sources.add(COMMUNICATION_SOURCE)  # the posts' own records, shown as the posts
        end = store_posts(sample)
        posts = [
            post_message(seq, post, f"agent:{post.get('sender')}", None, []) for seq, post in enumerate(end)
        ]
        chat = chat_messages(sample, len(posts), ctx.output_agent)
        out.branches = [single_branch(sample, posts + chat, end)]
        out.agents = [{**a, "is_answer": a["name"] == ctx.output_agent, "source": self.name} for a in agents]
        if by_name := {a["name"]: a["model"] for a in agents if a["name"]}:
            out.models["agents"] = by_name
        if agents:
            data = {"output_agent": ctx.output_agent, "agents": agents, "channels": channels(sample)}
            out.panels.append(
                {"adapter": self.name, "key": "orbit.roster", "title": "Orbit roster", "data": data}
            )
        names = [a["name"] for a in agents if isinstance(a["name"], str)]
        if (timeline := schedule_timeline(ctx, names, known_posts(ctx))) is not None:
            ctx.timelines.append(timeline)
