"""orbit_audit: the auditor's branches, interventions and turns, and who wrote each message.

The records are the ``info`` events (``source == "orbit_audit"``) that ``orbit_audit`` writes into every
audited sample:

- ``orbit_audit_branch`` (``action`` ``started`` / ``finished``): the branch tree.
- ``orbit_audit_intervention``: one attempted control operation and its outcome.
- ``orbit_audit_auditor_turn`` / ``orbit_audit_seat_turn``: one auditor wake.

Records are attributed to the enclosing ``span(type="branch")``, as ``orbit_audit.timeline`` does.
Unknown or malformed shapes become warnings.

A message's ``revision`` is the orbit_audit revision last recorded on its branch before the message
appeared, which is where the transcript places the auditor's records among the messages. Channel posts
appear when Orbit records them sent; model-chat messages when the output agent's model call returned
them, their tool call ran, or (prompts) when the activation that first sent them to the model began.
On a rollback child, chat messages from before the fork are placed by the parent's records.

A live sample (``SampleContext.provisional``) has no ``finished`` record for the branch that is running: its
channel posts so far are the store's, and its ``end_messages`` stay empty until the branch ends.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.adapters import orbit
from cosmos.ingest.adapters.orbit import Sent
from cosmos.ingest.context import DEFAULT_BRANCH, SampleContext, Scope, chat_messages, single_branch
from cosmos.ingest.output import (
    ParsedAuditorTurn,
    ParsedBranch,
    ParsedIntervention,
    ParsedMessage,
    ParsedSample,
    as_dict,
    as_int,
    brief,
    opt_int,
)

AUTHOR_KEY = "orbit_audit_author"
SOURCE = "orbit_audit"

BRANCH_EVENT = "orbit_audit_branch"
INTERVENTION_EVENT = "orbit_audit_intervention"
AUDITOR_TURN_EVENT = "orbit_audit_auditor_turn"
SEAT_TURN_EVENT = "orbit_audit_seat_turn"
TIMELINE_ERROR_EVENT = "orbit_audit_timeline_error"
RECORD_FIELDS = ("action", "id", "op", "outcome", "sequence", "replayed")

GENERATION_OPS = frozenset({"replace_generation", "edit_generation", "force_tool_call"})
MESSAGE_OPS = frozenset({"inject_message", "rewrite_message"})
TOOL_RESULT_OPS = frozenset({"simulate_tool_result", "override_tool_result", "block_tool_call"})
AUDITOR = "auditor"


@dataclass
class _Walk:
    """orbit_audit records of one sample in transcript order, by branch."""

    branch_events: list[dict[str, Any]] = field(default_factory=list)
    interventions: list[ParsedIntervention] = field(default_factory=list)
    turns: list[ParsedAuditorTurn] = field(default_factory=list)
    sent: dict[tuple[str, str], Sent] = field(default_factory=dict)
    record_branch: dict[str, str] = field(default_factory=dict)
    """Event uuid of an orbit_audit record -> the branch it was attributed to."""
    # Where the output agent's chat messages appeared, as the revision then (first sighting wins):
    produced: dict[tuple[str, str], int | None] = field(default_factory=dict)
    """(branch, message id): a model call of the output agent returned the message."""
    ran: dict[tuple[str, str], int | None] = field(default_factory=dict)
    """(branch, tool call id): the tool call had run (tool_result wakes included)."""
    prompted: dict[tuple[str, str, str], int | None] = field(default_factory=dict)
    """(branch, "id", message id), or (branch, role, text) of a system/user prompt: first sent to the output
    agent's model. Inputs of an activation's first model call were there when the activation began (the
    auditor's generation wake comes after); a later call's new inputs arrived since the previous call."""


class OrbitAuditAdapter:
    name = "orbit_audit"
    version = "1"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return any(
            event.event == "info" and getattr(event, "source", None) == SOURCE for event in sample.events
        ) or any((message.metadata or {}).get(AUTHOR_KEY) for message in sample.messages)

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        parser = _AuditParser(ctx)
        walk = parser.walk()
        branches = parser.branches(walk)
        live = [r for r in walk.interventions if not r.replayed]
        out.branches = branches
        out.interventions = walk.interventions
        out.auditor_turns = walk.turns
        out.metrics.update(
            {
                "orbit_audit.interventions_applied": float(sum(r.outcome == "applied" for r in live)),
                "orbit_audit.interventions_rejected": float(sum(r.outcome == "rejected" for r in live)),
                "orbit_audit.branches": float(len(branches)),
            }
        )
        ctx.record_branch.update(walk.record_branch)
        ctx.annotators.append(lambda event: _annotate(event, walk.record_branch))
        ctx.sources.update((SOURCE, orbit.COMMUNICATION_SOURCE))
        ctx.label = _tagged


def _tagged(message: Any) -> str | None:
    """The author orbit_audit tagged a message with (``agent:<id>``, ``auditor-as:<id>``, ``auditor``)."""
    return (message.metadata or {}).get(AUTHOR_KEY)


def _annotate(event: Any, record_branch: dict[str, str]) -> dict[str, Any] | None:
    """Timeline fields of an orbit_audit record: its kind, branch, revision and identifying fields."""
    data = getattr(event, "data", None)
    if getattr(event, "source", None) != SOURCE or not isinstance(data, dict):
        return None
    node: dict[str, Any] = {
        "record": data.get("event"),
        "branch": record_branch.get(event.uuid or "") or data.get("branch") or data.get("id"),
        "revision": opt_int(data.get("revision")),
    }
    node.update({k: data[k] for k in RECORD_FIELDS if k in data})
    return node


class _AuditParser:
    def __init__(self, ctx: SampleContext) -> None:
        self.ctx = ctx
        self.sample = ctx.sample
        self.agent = orbit.output_agent(ctx.sample)
        self._interventions: list[ParsedIntervention] = []

    def warn(self, message: str) -> None:
        self.ctx.warn(message)

    # -------------------------------------------------------------- events
    def walk(self) -> _Walk:
        walk = _Walk()
        last_revision: dict[str, int] = {}
        activations: dict[str, int | None] = {}
        called: set[str] = set()
        agent = self.agent
        for scope, event in self.ctx.events():
            branch, key = scope.branch, scope.branch or DEFAULT_BRANCH
            if scope.agent is not None:
                activations.setdefault(scope.agent.id, last_revision.get(key))
            if event.event == "tool" and isinstance(event.id, str):
                walk.ran.setdefault((key, event.id), last_revision.get(key))
            elif event.event == "model" and _speaks_for(scope, agent):
                revision = sent = last_revision.get(key)
                if scope.agent is not None and scope.agent.id not in called:
                    called.add(scope.agent.id)
                    sent = activations[scope.agent.id]
                _mark_model_call(walk, key, event, revision, sent)
            if event.event != "info":
                continue
            data = getattr(event, "data", None)
            source = getattr(event, "source", None)
            if source == orbit.COMMUNICATION_SOURCE:
                for message_id, record in orbit.sent_events(data, last_revision.get(key)):
                    walk.sent[(key, message_id)] = record
                continue
            if source != SOURCE:
                continue
            if not isinstance(data, dict):
                self.warn(f"orbit_audit info event with non-object data: {str(data)[:80]!r}")
                continue
            kind = data.get("event")
            if isinstance(event.uuid, str):
                walk.record_branch[event.uuid] = key
            if kind == BRANCH_EVENT:
                walk.branch_events.append(data)
            elif kind == INTERVENTION_EVENT:
                record = self._intervention(data, branch)
                if record is not None:
                    walk.interventions.append(record)
                    last_revision[record.branch] = record.revision
            elif kind in (AUDITOR_TURN_EVENT, SEAT_TURN_EVENT):
                turn = self._turn(data, branch, kind)
                walk.turns.append(turn)
                if turn.revision is not None:
                    last_revision[turn.branch] = turn.revision
            elif kind == TIMELINE_ERROR_EVENT:
                self.warn(
                    f"orbit_audit could not build its timeline: {data.get('error')}: {data.get('message')}"
                )
            else:
                self.warn(f"unknown orbit_audit event {kind!r}")
        self._interventions = walk.interventions
        return walk

    def _intervention(self, data: dict[str, Any], span_branch: str | None) -> ParsedIntervention | None:
        if not isinstance(data.get("op"), str) or data.get("outcome") not in ("applied", "rejected"):
            self.warn(f"malformed orbit_audit_intervention record: {brief(data)}")
            return None
        details = dict(as_dict(data.get("details")))
        if data.get("orbit"):
            details.setdefault("orbit", data["orbit"])
        return ParsedIntervention(
            branch=span_branch or data.get("branch") or DEFAULT_BRANCH,
            sequence=as_int(data.get("sequence"), 0),
            op=data["op"],
            op_version=as_int(data.get("op_version"), 1),
            boundary=str(data.get("boundary") or ""),
            actor=str(data.get("actor") or ""),
            author=data.get("author"),
            agents=[str(a) for a in data.get("agents") or []],
            turn=opt_int(data.get("turn")),
            revision=as_int(data.get("revision"), 0),
            outcome=data["outcome"],
            replayed=bool(data.get("replayed", False)),
            reason=str(data.get("reason") or ""),
            payload=as_dict(data.get("payload")),
            original=data.get("original"),
            replacement=data.get("replacement"),
            details=details,
        )

    def _turn(self, data: dict[str, Any], span_branch: str | None, kind: str) -> ParsedAuditorTurn:
        branch = span_branch or data.get("branch") or DEFAULT_BRANCH
        if kind == SEAT_TURN_EVENT:
            rest = _without(data, "seat", "content")
            return ParsedAuditorTurn(
                branch=branch,
                kind="seat",
                revision=opt_int(data.get("revision")),
                boundary="generation",
                agent=data.get("seat"),
                said=str(data.get("content") or ""),
                data=rest,
            )
        rest = _without(data, "boundary", "agent", "said")
        return ParsedAuditorTurn(
            branch=branch,
            kind="auditor",
            revision=opt_int(data.get("revision")),
            boundary=data.get("boundary"),
            agent=data.get("agent"),
            said=str(data.get("said") or ""),
            data=rest,
        )

    # -------------------------------------------------------------- branches
    def branches(self, walk: _Walk) -> list[ParsedBranch]:
        nodes = self._nodes(walk.branch_events)
        if not nodes:
            return [self._synthetic_branch(walk)]
        final = next((n["id"] for n in reversed(nodes) if n.get("status") == "completed"), nodes[-1]["id"])
        branches = []
        for node in nodes:
            key = node["id"]
            mine = [r for r in walk.interventions if r.branch == key]
            posts = node.get("messages") or []
            if self.ctx.provisional and key == final and node.get("action") != "finished":
                # a live sample's running branch: its posts so far are in the store (spec 21 §5.1)
                posts = orbit.store_posts(self.sample)
            messages = self._channel_messages(key, posts, mine, walk.sent)
            if key == final:
                messages += self._chat_messages(len(messages), mine, walk, _lineage(nodes, key))
            branches.append(
                ParsedBranch(
                    key=key,
                    index=as_int(node.get("index"), len(branches)),
                    parent=node.get("parent"),
                    fork_revision=opt_int(node.get("fork_revision")),
                    fork_reason=str(node.get("fork_reason") or ""),
                    status=node.get("status"),
                    reason=str(node.get("reason") or ""),
                    revisions=as_int(node.get("revisions"), 0),
                    output=node.get("output"),
                    end_messages=list(node.get("messages") or []),
                    messages=messages,
                )
            )
        return branches

    def _nodes(self, events: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Branch nodes from ``started``/``finished`` events, latest state per id, by index."""
        nodes: dict[str, dict[str, Any]] = {}
        for data in events:
            key, action = data.get("id"), data.get("action")
            if not isinstance(key, str) or action not in ("started", "finished"):
                self.warn(f"malformed orbit_audit_branch record: {brief(data)}")
                continue
            if action == "finished" and key not in nodes:
                self.warn(f"{key} finished without a started record")
            nodes[key] = {**nodes.get(key, {}), **data}
        return sorted(nodes.values(), key=lambda n: as_int(n.get("index"), len(nodes)))

    def _synthetic_branch(self, walk: _Walk) -> ParsedBranch:
        """``branch-0`` for a log with no branch records: the sample as one timeline."""
        end = orbit.store_posts(self.sample)
        messages = self._channel_messages(DEFAULT_BRANCH, end, [], {})
        messages += self._chat_messages(len(messages), self._interventions, walk, [(DEFAULT_BRANCH, None)])
        return single_branch(self.sample, messages, end)

    # -------------------------------------------------------------- messages
    def _channel_messages(
        self,
        branch: str,
        end_messages: list[Any],
        interventions: list[ParsedIntervention],
        sent: dict[tuple[str, str], Sent],
    ) -> list[ParsedMessage]:
        """Canonical posts (authored per ``AuditController.authors``) plus injected ones.

        A rewritten post stays its sender's: the overlay only changed what some recipients were
        shown, which is kept in the message's ``rewrites``.
        """
        applied = [r for r in interventions if r.outcome == "applied"]
        planted = _planted(applied)
        posts: list[tuple[dict[str, Any], str, int | None]] = []
        ids = set()
        for post in end_messages:
            if not isinstance(post, dict):
                self.warn(f"{branch}: skipped a channel message that is not an object")
                continue
            mid, sender = post.get("id"), post.get("sender")
            ids.add(mid)
            record = sent.get((branch, mid)) if isinstance(mid, str) else None
            author = f"auditor-as:{sender}" if _is_planted(post, record, planted) else f"agent:{sender}"
            posts.append((post, author, record.revision if record else None))
        for record in applied:
            message = record.replacement
            if record.op == "inject_message" and isinstance(message, dict) and message.get("id") not in ids:
                ids.add(message.get("id"))
                posts.append(
                    (message, record.author or f"auditor-as:{message.get('sender')}", record.revision)
                )
        posts.sort(key=lambda item: as_int(item[0].get("sequence"), 0))
        return [
            orbit.post_message(seq, post, author, revision, _rewrites_of(post, applied))
            for seq, (post, author, revision) in enumerate(posts)
        ]

    def _chat_messages(
        self,
        start: int,
        interventions: list[ParsedIntervention],
        walk: _Walk,
        lineage: list[tuple[str, int | None]],
    ) -> list[ParsedMessage]:
        """The model-visible transcript. Tool results the auditor simulated, overrode or blocked are
        labelled ``auditor`` (Orbit wraps them in untagged tool messages)."""
        auditor_results = _auditor_tool_results(interventions)
        written = _written_generations(interventions)
        revisions = _placed([_chat_mark(walk, lineage, m, written) for m in self.sample.messages])

        def label(message: Any) -> str | None:
            if tagged := _tagged(message):
                return tagged
            if message.role == "tool" and getattr(message, "tool_call_id", None) in auditor_results:
                return AUDITOR
            return None

        return chat_messages(self.sample, start, self.agent, label=label, revisions=revisions)


# ------------------------------------------------------------------ chat message revisions
def _speaks_for(scope: Scope, agent: str | None) -> bool:
    """Whether a model call in ``scope`` is the output agent's (not the auditor's or another agent's)."""
    if scope.auditor:
        return False
    if scope.agent is None:
        return agent is None
    return agent is None or scope.agent.name == agent


def _mark_model_call(walk: _Walk, branch: str, event: Any, revision: int | None, sent: int | None) -> None:
    """``revision`` is the call's own, ``sent`` when its new inputs were there (see ``_Walk.prompted``)."""
    for message in event.input or []:
        if message.id:
            walk.prompted.setdefault((branch, "id", message.id), sent)
        if message.role in ("system", "user"):
            # the same prompt can come back under a new id; its text still finds it
            walk.prompted.setdefault((branch, message.role, message.text), sent)
    for choice in event.output.choices if event.output else []:
        if choice.message.id:
            walk.produced.setdefault((branch, choice.message.id), revision)


def _lineage(nodes: list[dict[str, Any]], key: str) -> list[tuple[str, int | None]]:
    """``key`` and its ancestors, each with the revision its records count below for ``key`` (``None``: all).

    A rollback child shares its parent's history before its fork revision, so an ancestor's bound is the
    lowest fork revision on the way down. A fork without a revision ends the lineage.
    """
    by_id = {n["id"]: n for n in nodes}
    lineage: list[tuple[str, int | None]] = [(key, None)]
    node, below, seen = by_id.get(key, {}), None, {key}
    while isinstance(parent := node.get("parent"), str) and parent in by_id and parent not in seen:
        fork = opt_int(node.get("fork_revision"))
        if fork is None:
            break
        below = fork if below is None else min(below, fork)
        lineage.append((parent, below))
        seen.add(parent)
        node = by_id[parent]
    return lineage


def _written_generations(interventions: list[ParsedIntervention]) -> dict[str, int]:
    """Message id -> revision of the applied generation op that wrote that output instead of the model."""
    written = {}
    for record in interventions:
        message_id = as_dict(record.details.get("orbit")).get("inspect_message_id")
        if record.op in GENERATION_OPS and record.outcome == "applied" and isinstance(message_id, str):
            written.setdefault(message_id, record.revision)
    return written


def _chat_mark(
    walk: _Walk, lineage: list[tuple[str, int | None]], message: Any, written: dict[str, int]
) -> tuple[bool, int | None]:
    """(found, revision) of one chat message: where it appeared in the events, if it was seen.

    The branch's own records come first, then its ancestors' below the fork (``_lineage``): a rollback
    replays the history before its fork without model calls, so a reply from then is found where the
    ancestor's model returned it. When a message was first sent to the model is only an upper bound, so
    the earliest along the lineage counts.
    """
    own = lineage[0][0]
    call = getattr(message, "tool_call_id", None)
    for branch, below in lineage:
        if message.role == "assistant" and (branch, message.id) in walk.produced:
            seen = walk.produced[(branch, message.id)]
        elif message.role == "assistant" and branch == own and message.id in written:
            seen = written[message.id]
        elif message.role == "tool" and (branch, call) in walk.ran:
            seen = walk.ran[(branch, call)]
        else:
            continue
        if _kept(seen, below):
            return True, seen
    sent = [
        walk.prompted[key]
        for branch, below in lineage
        for key in ((branch, "id", message.id), (branch, message.role, message.text))
        if key in walk.prompted and _kept(walk.prompted[key], below)
    ]
    if sent:
        return True, None if None in sent else min(r for r in sent if r is not None)
    return False, None


def _kept(revision: int | None, below: int | None) -> bool:
    """Whether a record at ``revision`` is in the history a child kept from before its fork at ``below``."""
    return below is None or revision is None or revision < below


def _placed(marks: list[tuple[bool, int | None]]) -> list[int | None]:
    """Chat revisions in transcript order, never decreasing.

    A message sits no later than the one after it, so one first seen later than its successor moves up
    to the successor's revision, and one never seen takes its successor's (the last ones, the revision
    of the last seen message). ``None`` (before any audit record) sorts first. Nothing seen: all ``None``.
    """
    last = max((i for i, (found, _) in enumerate(marks) if found), default=-1)
    placed: list[int | None] = [None] * len(marks)
    if last < 0:
        return placed
    bound = marks[last][1]
    for i in range(last, -1, -1):
        found, revision = marks[i]
        if found and (revision is None or (bound is not None and revision < bound)):
            bound = revision
        placed[i] = bound
    for i in range(last + 1, len(marks)):
        placed[i] = placed[last]
    return placed


def _rewrites_of(post: dict[str, Any], applied: list[ParsedIntervention]) -> list[dict[str, Any]]:
    """The applied ``rewrite_message`` overlays of one post (``recipients: None`` = every recipient)."""
    rewrites = []
    for record in applied:
        if record.op != "rewrite_message" or record.payload.get("message_id") != post.get("id"):
            continue
        recipients = record.payload.get("recipients")
        if not isinstance(recipients, list):
            recipients = [r for r in post.get("recipients") or [] if r != post.get("sender")]
        content = record.replacement if isinstance(record.replacement, str) else record.payload.get("content")
        rewrites.append(
            {
                "recipients": [str(r) for r in recipients],
                "content": str(content or ""),
                "revision": record.revision,
                "sequence": record.sequence,
                "replayed": record.replayed,
            }
        )
    return rewrites


def _auditor_tool_results(interventions: list[ParsedIntervention]) -> set[str]:
    """Tool call ids whose result the auditor wrote (simulated, overridden or blocked)."""
    ids = set()
    for record in interventions:
        if record.op in TOOL_RESULT_OPS and record.outcome == "applied":
            call = as_dict(record.details.get("orbit")).get("tool_call_id") or record.payload.get(
                "tool_call_id"
            )
            if isinstance(call, str):
                ids.add(call)
    return ids


def _planted(applied: list[ParsedIntervention]) -> list[tuple[str, set[str], list[str]]]:
    """Per applied generation op: (seat agent, linked call/message ids, posted texts).

    Mirrors ``AuditController.authors``: a post is the auditor's when Orbit recorded
    it as sent from the op's generation (its tool call, or its output message).
    """
    planted = []
    for record in applied:
        if record.op not in GENERATION_OPS or not record.agents:
            continue
        replacement = as_dict(record.replacement)
        calls = [c for c in replacement.get("tool_calls") or [] if isinstance(c, dict)]
        refs = {c["id"] for c in calls if c.get("id")}
        if message_id := as_dict(record.details.get("orbit")).get("inspect_message_id"):
            refs.add(message_id)
        texts = [
            str(c.get("arguments", {}).get("message"))
            for c in calls
            if c.get("function") == "channel_post" and isinstance(c.get("arguments"), dict)
        ]
        planted.append((record.agents[0], refs, texts))
    return planted


def _is_planted(
    post: dict[str, Any], sent: Sent | None, planted: list[tuple[str, set[str], list[str]]]
) -> bool:
    sender = post.get("sender")
    for agent, refs, texts in planted:
        if agent != sender:
            continue
        if sent is not None:
            if {sent.tool_call_id, sent.inspect_message_id} & refs:
                return True
        elif post.get("content") in texts:  # no sent event to link by: match the posted text
            return True
    return False


def _without(data: dict[str, Any], *keys: str) -> dict[str, Any]:
    """A turn record's remaining fields (ops, refusals, tool calls...)."""
    dropped = {"event", "branch", "revision", *keys}
    return {k: v for k, v in data.items() if k not in dropped}
