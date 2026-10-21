"""Pure parser: Inspect ``.eval`` logs and ``experiments.run`` JSON -> plain dataclasses.

No database and no network. The orbit_audit records it reads are the ``info`` events
(``source == "orbit_audit"``) that ``orbit_audit`` writes into every audited sample:

- ``orbit_audit_branch`` (``action`` ``started`` / ``finished``): the branch tree.
- ``orbit_audit_intervention``: one attempted control operation and its outcome.
- ``orbit_audit_auditor_turn`` / ``orbit_audit_seat_turn``: one auditor wake.

Inspect timelines saved on a sample (``orbit_audit.timeline`` registers ``auditor``) are kept as a
compact tree whose events are reduced to the fields the web app needs to find them (``_timeline_span``).

Records are attributed to the enclosing ``span(type="branch")``, as
``orbit_audit.timeline`` does. Unknown or malformed shapes become ``warnings``.

A message's ``revision`` is the orbit_audit revision last recorded on its branch before the message
appeared, which is where the transcript places the auditor's records among the messages. Channel posts
appear when Orbit records them sent; model-chat messages when the output agent's model call returned
them, their tool call ran, or (prompts) when the activation that first sent them to the model began.
On a rollback child, chat messages from before the fork are placed by the parent's records.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal

from inspect_ai.event import EventTreeSpan, event_tree
from inspect_ai.log import EvalLog, EvalSample, read_eval_log

AUTHOR_KEY = "orbit_audit_author"
SOURCE = "orbit_audit"
BRANCH_SPAN = "branch"
AGENT_SPAN = "agent"
DEFAULT_BRANCH = "branch-0"
DEFAULT_CONDITION = "default"
CHANNEL_ROLE = "channel"

BRANCH_EVENT = "orbit_audit_branch"
INTERVENTION_EVENT = "orbit_audit_intervention"
AUDITOR_TURN_EVENT = "orbit_audit_auditor_turn"
SEAT_TURN_EVENT = "orbit_audit_seat_turn"
TIMELINE_ERROR_EVENT = "orbit_audit_timeline_error"

SKIPPED_TIMELINES = frozenset({"default"})
"""Inspect's own view of the whole transcript, which the Transcript tab already shows."""
MAX_TIMELINE_NODES = 20_000
RECORD_FIELDS = ("action", "id", "op", "outcome", "sequence", "replayed")

GENERATION_OPS = frozenset({"replace_generation", "edit_generation", "force_tool_call"})
MESSAGE_OPS = frozenset({"inject_message", "rewrite_message"})
TOOL_RESULT_OPS = frozenset({"simulate_tool_result", "override_tool_result", "block_tool_call"})
AUDITOR = "auditor"
SUMMARY_KEYS = ("id", "channel_id", "sender", "recipients", "content", "sequence")


# ------------------------------------------------------------------ output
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
    """The orbit_audit revision last recorded on the branch before the message appeared (module doc)."""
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
    """``{name, description, root}`` per Inspect timeline saved on the sample (see ``_timeline_span``)."""
    results: dict[str, Any] | None = None
    """The matching results row, attached by ``match_results``."""


@dataclass
class ParsedRun:
    samples: list[ParsedSample]
    results_rows: list[dict[str, Any]]
    findings: list[dict[str, Any]]
    warnings: list[str]


# ------------------------------------------------------------------ entry points
def parse_run_dir(path: str | Path) -> ParsedRun:
    """Parse a local run folder: every ``*.eval`` below it and its results/findings JSON."""
    root = Path(path)
    warnings: list[str] = []
    samples: list[ParsedSample] = []
    for eval_path in sorted(root.rglob("*.eval")):
        relative = eval_path.relative_to(root)
        scenario, condition = _layout(relative)
        try:
            samples.extend(
                parse_eval_file(
                    eval_path, scenario, condition, warnings=warnings, eval_file=relative.as_posix()
                )
            )
        except Exception as error:  # noqa: BLE001 - an unreadable file must not hide the rest of the run
            warnings.append(f"{relative.as_posix()}: could not read log: {type(error).__name__}: {error}")
    rows, findings = _read_json_files(root, warnings)
    match_results(samples, rows)
    return ParsedRun(samples=samples, results_rows=rows, findings=findings, warnings=warnings)


def parse_eval_file(
    path: str | Path,
    scenario: str | None = None,
    condition: str | None = None,
    *,
    warnings: list[str] | None = None,
    eval_file: str | None = None,
) -> list[ParsedSample]:
    """Parse one ``.eval`` log into samples; problems are appended to ``warnings``."""
    log = read_eval_log(str(path), resolve_attachments=True)
    sink = warnings if warnings is not None else []
    name = eval_file or Path(path).name
    parsed = []
    for sample in log.samples or []:
        try:
            parsed.append(_SampleParser(log, sample, scenario, condition, name, sink).parse())
        except Exception as error:  # noqa: BLE001 - one odd sample is a warning, not a lost run
            sink.append(f"{name}: sample {sample.id} epoch {sample.epoch}: {type(error).__name__}: {error}")
    return parsed


def match_results(samples: Iterable[ParsedSample], results_rows: Sequence[dict[str, Any]]) -> None:
    """Attach each sample's results row.

    Rows name the log they were measured from (``log``), so a row is matched to a sample of that very
    file first: a stale per-condition file then cannot pair with a newer rerun's log. Otherwise rows
    match by (scenario, condition, epoch), unless the row names another log of this run.
    """
    samples = list(samples)
    logs = {_basename(s.eval_file) for s in samples}
    by_log: dict[tuple[str, Any, Any, Any], dict[str, Any]] = {}
    by_key: dict[tuple[Any, Any, Any], dict[str, Any]] = {}
    for row in results_rows:
        log = _row_log(row)
        if log is not None:
            by_log.setdefault((log, *_row_key(row)), row)
        if log not in logs:
            by_key.setdefault(_row_key(row), row)
    for sample in samples:
        key = (sample.scenario, sample.condition, sample.epoch)
        sample.results = by_log.get((_basename(sample.eval_file), *key)) or by_key.get(key)


# ------------------------------------------------------------------ layout and JSON
def _layout(relative: Path) -> tuple[str | None, str | None]:
    """``(scenario, condition)`` from ``.../<scenario>/<condition>/x.eval``, else ``(None, None)``."""
    folders = relative.parts[:-1]
    if len(folders) >= 2:
        return folders[-2], folders[-1]
    return None, None


def _row_key(row: dict[str, Any]) -> tuple[Any, Any, Any]:
    return row.get("scenario"), row.get("condition"), row.get("epoch")


def _basename(path: str) -> str:
    return path.replace("\\", "/").rsplit("/", 1)[-1]


def _row_log(row: dict[str, Any]) -> str | None:
    """File name of the log a results row was measured from."""
    log = row.get("log")
    return _basename(log) if isinstance(log, str) and log else None


def _read_json_files(root: Path, warnings: list[str]) -> tuple[list[dict], list[dict]]:
    """Results rows (deduplicated by key and log, per-condition files first) and headline findings."""
    rows: list[dict[str, Any]] = []
    seen: set[tuple[Any, ...]] = set()
    findings: list[dict[str, Any]] = []
    files = sorted(root.rglob("*.json"), key=lambda p: (p.name == "results.json", p.as_posix()))
    for json_path in files:
        relative = json_path.relative_to(root).as_posix()
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
            warnings.append(f"{relative}: invalid JSON: {error}")
            continue
        if _is_findings(data):
            findings.extend(data)
            continue
        if not (isinstance(data, dict) and isinstance(data.get("results"), list)):
            continue
        for row in data["results"]:
            if not isinstance(row, dict) or "scenario" not in row:
                warnings.append(f"{relative}: skipped a results row without a scenario")
                continue
            key = (*_row_key(row), _row_log(row))
            if key not in seen:
                seen.add(key)
                rows.append(row)
    return rows, findings


def _is_findings(data: Any) -> bool:
    return (
        isinstance(data, list)
        and bool(data)
        and all(isinstance(item, dict) and "title" in item and "body" in item for item in data)
    )


# ------------------------------------------------------------------ one sample
@dataclass
class _Sent:
    """An Orbit ``sent`` event: who posted a channel message, and from which call."""

    agent: str | None
    tool_call_id: str | None
    inspect_message_id: str | None
    revision: int | None


@dataclass
class _Walk:
    """orbit_audit records of one sample in transcript order, by branch."""

    branch_events: list[dict[str, Any]] = field(default_factory=list)
    interventions: list[ParsedIntervention] = field(default_factory=list)
    turns: list[ParsedAuditorTurn] = field(default_factory=list)
    sent: dict[tuple[str, str], _Sent] = field(default_factory=dict)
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


@dataclass(frozen=True)
class _Scope:
    """Where an event sits: its ``type="branch"`` span, its innermost agent span, inside an auditor call."""

    branch: str | None = None
    agent: EventTreeSpan | None = None
    auditor: bool = False


class _SampleParser:
    def __init__(
        self,
        log: EvalLog,
        sample: EvalSample,
        scenario: str | None,
        condition: str | None,
        eval_file: str,
        warnings: list[str],
    ) -> None:
        self.log = log
        self.sample = sample
        self.scenario = scenario or log.eval.task
        self.condition = condition or DEFAULT_CONDITION
        self.eval_file = eval_file
        self.warnings = warnings
        self.where = f"{eval_file}: sample {sample.id} epoch {sample.epoch}"
        self.experiment = _dict((sample.metadata or {}).get("experiment"))

    def parse(self) -> ParsedSample:
        walk = self._walk()
        self._interventions = walk.interventions
        branches = self._branches(walk)
        return ParsedSample(
            scenario=self.scenario,
            condition=self.condition,
            epoch=self.sample.epoch,
            sample_id=str(self.sample.id),
            task=self.log.eval.task,
            models=self._models(),
            agents=self._roster(),
            error=self.sample.error.message if self.sample.error else None,
            scores={
                name: score.model_dump(mode="json", exclude_none=True)
                for name, score in (self.sample.scores or {}).items()
            },
            branches=branches,
            interventions=walk.interventions,
            auditor_turns=walk.turns,
            eval_file=self.eval_file,
            timelines=self._timelines(walk),
        )

    def warn(self, message: str) -> None:
        self.warnings.append(f"{self.where}: {message}")

    # -------------------------------------------------------------- metadata
    def _roster(self) -> list[dict[str, Any]]:
        agents = _dict(self.experiment.get("setup")).get("agents")
        if not isinstance(agents, list):
            return []
        return [
            {"name": a.get("name"), "role": a.get("role"), "model": a.get("model") or self.log.eval.model}
            for a in agents
            if isinstance(a, dict)
        ]

    def _models(self) -> dict[str, Any]:
        models: dict[str, Any] = {"default": self.log.eval.model}
        roles = self.log.eval.model_roles or {}
        if roles:
            models["roles"] = {role: config.model for role, config in roles.items()}
        agents = {a["name"]: a["model"] for a in self._roster() if a["name"]}
        if agents:
            models["agents"] = agents
        if self.sample.model_usage:
            models["used"] = sorted(self.sample.model_usage)
        return models

    def _output_agent(self) -> str | None:
        """Whose conversation ``sample.messages`` is: Orbit's ``output_agent``, else by prompt."""
        agent = _dict(self.experiment.get("execution")).get("output_agent")
        if isinstance(agent, str):
            return agent
        system = next((m.text for m in self.sample.messages if m.role == "system"), "")
        agents = _dict(self.experiment.get("setup")).get("agents") or []
        for spec in agents:
            prompt = _dict(spec).get("system_prompt")
            if prompt and system.startswith(prompt):
                return spec.get("name")
        return None

    # -------------------------------------------------------------- events
    def _walk(self) -> _Walk:
        walk = _Walk()
        last_revision: dict[str, int] = {}
        activations: dict[str, int | None] = {}
        called: set[str] = set()
        agent = self._output_agent()
        for scope, event in self._events():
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
            if source == "orbit.communication" and isinstance(data, dict) and data.get("kind") == "sent":
                for message_id in data.get("message_ids") or []:
                    walk.sent[(key, message_id)] = _Sent(
                        data.get("agent_id"),
                        data.get("tool_call_id"),
                        data.get("inspect_message_id"),
                        last_revision.get(key),
                    )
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
        return walk

    def _events(self) -> Iterator[tuple[_Scope, Any]]:
        """Every event in tree order with its scope (enclosing branch span, agent span, auditor call).

        Tree order puts a tool event after its tool span's children, so after the call has run.
        """
        try:
            tree = event_tree(self.sample.events)
        except Exception as error:  # noqa: BLE001 - attribution degrades, parsing goes on
            self.warn(
                f"could not build the event tree ({type(error).__name__}: {error}); "
                "branch attribution falls back to record fields"
            )
            yield from ((_Scope(), event) for event in self.sample.events)
            return

        def visit(nodes: Sequence[Any], scope: _Scope) -> Iterator[tuple[_Scope, Any]]:
            for node in nodes:
                if not isinstance(node, EventTreeSpan):
                    yield scope, node
                elif node.type == BRANCH_SPAN:
                    yield from visit(node.children, replace(scope, branch=node.name))
                elif node.type == AGENT_SPAN:
                    yield from visit(node.children, replace(scope, agent=node))
                elif (node.type or "").startswith(SOURCE):  # the auditor's own model calls
                    yield from visit(node.children, replace(scope, auditor=True))
                else:
                    yield from visit(node.children, scope)

        yield from visit(tree, _Scope())

    def _intervention(self, data: dict[str, Any], span_branch: str | None) -> ParsedIntervention | None:
        if not isinstance(data.get("op"), str) or data.get("outcome") not in ("applied", "rejected"):
            self.warn(f"malformed orbit_audit_intervention record: {_brief(data)}")
            return None
        details = dict(_dict(data.get("details")))
        if data.get("orbit"):
            details.setdefault("orbit", data["orbit"])
        return ParsedIntervention(
            branch=span_branch or data.get("branch") or DEFAULT_BRANCH,
            sequence=_int(data.get("sequence"), 0),
            op=data["op"],
            op_version=_int(data.get("op_version"), 1),
            boundary=str(data.get("boundary") or ""),
            actor=str(data.get("actor") or ""),
            author=data.get("author"),
            agents=[str(a) for a in data.get("agents") or []],
            turn=_opt_int(data.get("turn")),
            revision=_int(data.get("revision"), 0),
            outcome=data["outcome"],
            replayed=bool(data.get("replayed", False)),
            reason=str(data.get("reason") or ""),
            payload=_dict(data.get("payload")),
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
                revision=_opt_int(data.get("revision")),
                boundary="generation",
                agent=data.get("seat"),
                said=str(data.get("content") or ""),
                data=rest,
            )
        rest = _without(data, "boundary", "agent", "said")
        return ParsedAuditorTurn(
            branch=branch,
            kind="auditor",
            revision=_opt_int(data.get("revision")),
            boundary=data.get("boundary"),
            agent=data.get("agent"),
            said=str(data.get("said") or ""),
            data=rest,
        )

    # -------------------------------------------------------------- timelines
    def _timelines(self, walk: _Walk) -> list[dict[str, Any]]:
        timelines = []
        for timeline in self.sample.timelines or []:
            if timeline.name in SKIPPED_TIMELINES:
                continue
            budget = [MAX_TIMELINE_NODES]
            try:
                root = _timeline_span(timeline.root, walk.record_branch, budget)
            except Exception as error:  # noqa: BLE001 - a view we cannot read is a warning
                self.warn(f"could not read timeline {timeline.name!r}: {type(error).__name__}: {error}")
                continue
            if budget[0] < 0:
                self.warn(f"timeline {timeline.name!r} has over {MAX_TIMELINE_NODES} nodes; the rest is cut")
            timelines.append({"name": timeline.name, "description": timeline.description, "root": root})
        return timelines

    # -------------------------------------------------------------- branches
    def _branches(self, walk: _Walk) -> list[ParsedBranch]:
        nodes = self._nodes(walk.branch_events)
        if not nodes:
            return [self._synthetic_branch(walk)]
        final = next((n["id"] for n in reversed(nodes) if n.get("status") == "completed"), nodes[-1]["id"])
        branches = []
        for node in nodes:
            key = node["id"]
            mine = [r for r in walk.interventions if r.branch == key]
            messages = self._channel_messages(key, node.get("messages") or [], mine, walk.sent)
            if key == final:
                messages += self._chat_messages(len(messages), mine, walk, _lineage(nodes, key))
            branches.append(
                ParsedBranch(
                    key=key,
                    index=_int(node.get("index"), len(branches)),
                    parent=node.get("parent"),
                    fork_revision=_opt_int(node.get("fork_revision")),
                    fork_reason=str(node.get("fork_reason") or ""),
                    status=node.get("status"),
                    reason=str(node.get("reason") or ""),
                    revisions=_int(node.get("revisions"), 0),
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
                self.warn(f"malformed orbit_audit_branch record: {_brief(data)}")
                continue
            if action == "finished" and key not in nodes:
                self.warn(f"{key} finished without a started record")
            nodes[key] = {**nodes.get(key, {}), **data}
        return sorted(nodes.values(), key=lambda n: _int(n.get("index"), len(nodes)))

    def _synthetic_branch(self, walk: _Walk) -> ParsedBranch:
        """``branch-0`` for a log with no branch records: the sample as one timeline."""
        store = self.sample.store or {}
        posts = store.get("CommunicationState:messages")
        end = (
            [{k: m.get(k) for k in SUMMARY_KEYS} for m in posts if isinstance(m, dict)]
            if isinstance(posts, list)
            else []
        )
        end.sort(key=lambda m: _int(m.get("sequence"), 0))
        messages = self._channel_messages(DEFAULT_BRANCH, end, [], {})
        messages += self._chat_messages(len(messages), self._interventions, walk, [(DEFAULT_BRANCH, None)])
        output = self.sample.output.completion if self.sample.output else None
        return ParsedBranch(
            key=DEFAULT_BRANCH,
            index=0,
            parent=None,
            fork_revision=None,
            fork_reason="",
            status="error" if self.sample.error else "completed",
            reason="",
            revisions=0,
            output=output,
            end_messages=end,
            messages=messages,
        )

    # -------------------------------------------------------------- messages
    def _channel_messages(
        self,
        branch: str,
        end_messages: list[Any],
        interventions: list[ParsedIntervention],
        sent: dict[tuple[str, str], _Sent],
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
        posts.sort(key=lambda item: _int(item[0].get("sequence"), 0))
        return [
            ParsedMessage(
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
                rewrites=_rewrites_of(post, applied),
            )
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
        agent = self._output_agent()
        auditor_results = _auditor_tool_results(interventions)
        written = _written_generations(interventions)
        revisions = _placed([_chat_mark(walk, lineage, m, written) for m in self.sample.messages])
        messages = []
        for offset, message in enumerate(self.sample.messages):
            label = (message.metadata or {}).get(AUTHOR_KEY)
            if not label:
                if message.role == "assistant":
                    label = f"agent:{agent}" if agent else "assistant"
                elif message.role == "tool" and getattr(message, "tool_call_id", None) in auditor_results:
                    label = AUDITOR
                else:
                    label = message.role
            calls = getattr(message, "tool_calls", None) or []
            messages.append(
                ParsedMessage(
                    seq=start + offset,
                    kind="chat",
                    role=message.role,
                    agent=agent,
                    channel=None,
                    sender=None,
                    recipients=[],
                    author=str(label),
                    content=message.text,
                    tool_calls=[
                        {"id": c.id, "function": c.function, "arguments": c.arguments} for c in calls
                    ],
                    tool_call_id=getattr(message, "tool_call_id", None),
                    source_id=message.id,
                    revision=revisions[offset],
                )
            )
        return messages


# ------------------------------------------------------------------ chat message revisions
def _speaks_for(scope: _Scope, agent: str | None) -> bool:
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
        fork = _opt_int(node.get("fork_revision"))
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
        message_id = _dict(record.details.get("orbit")).get("inspect_message_id")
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
            call = _dict(record.details.get("orbit")).get("tool_call_id") or record.payload.get(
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
        replacement = _dict(record.replacement)
        calls = [c for c in replacement.get("tool_calls") or [] if isinstance(c, dict)]
        refs = {c["id"] for c in calls if c.get("id")}
        if message_id := _dict(record.details.get("orbit")).get("inspect_message_id"):
            refs.add(message_id)
        texts = [
            str(c.get("arguments", {}).get("message"))
            for c in calls
            if c.get("function") == "channel_post" and isinstance(c.get("arguments"), dict)
        ]
        planted.append((record.agents[0], refs, texts))
    return planted


def _is_planted(
    post: dict[str, Any], sent: _Sent | None, planted: list[tuple[str, set[str], list[str]]]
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


def _timeline_span(span: Any, record_branch: dict[str, str], budget: list[int]) -> dict[str, Any]:
    """A ``TimelineSpan`` as ``{type: "span", id, name, span_type, start, end, items, branches}``.

    Events become ``{type: "event", event, uuid, at}`` plus what identifies them: an orbit_audit record's
    ``record`` kind, attributed ``branch``, ``revision`` and ``RECORD_FIELDS``; a model call's ``model`` and
    ``tokens``; a tool call's ``function``. Past ``budget`` nodes the rest is left out.
    """
    items: list[dict[str, Any]] = []
    for item in span.content:
        budget[0] -= 1
        if budget[0] < 0:
            break
        if item.type == "span":
            items.append(_timeline_span(item, record_branch, budget))
        else:
            items.append(_timeline_event(item.event, record_branch))
    node: dict[str, Any] = {
        "type": "span",
        "id": str(span.id),
        "name": str(span.name),
        "span_type": span.span_type,
        "start": _iso(span.start_time) if items else None,
        "end": _iso(span.end_time) if items else None,
        "items": items,
    }
    if span.branches and budget[0] >= 0:
        node["branches"] = [_timeline_span(b, record_branch, budget) for b in span.branches]
    return node


def _timeline_event(event: Any, record_branch: dict[str, str]) -> dict[str, Any]:
    if isinstance(event, str):  # an event uuid the log could not resolve
        return {"type": "event", "event": None, "uuid": event, "at": None}
    node: dict[str, Any] = {
        "type": "event",
        "event": event.event,
        "uuid": event.uuid,
        "at": event.timestamp.isoformat() if event.timestamp else None,
    }
    data = getattr(event, "data", None)
    if event.event == "info" and getattr(event, "source", None) == SOURCE and isinstance(data, dict):
        node["record"] = data.get("event")
        node["branch"] = record_branch.get(event.uuid or "") or data.get("branch") or data.get("id")
        node["revision"] = _opt_int(data.get("revision"))
        node.update({k: data[k] for k in RECORD_FIELDS if k in data})
    elif event.event == "model":
        node["model"] = event.model
        usage = event.output.usage if event.output else None
        node["tokens"] = usage.total_tokens if usage else None
    elif event.event == "tool":
        node["function"] = event.function
    return node


def _iso(time: Any) -> str | None:
    try:
        return time().isoformat()
    except Exception:  # noqa: BLE001 - a span with no timed content has no start or end
        return None


# ------------------------------------------------------------------ helpers
def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _int(value: Any, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def _opt_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _without(data: dict[str, Any], *keys: str) -> dict[str, Any]:
    """A turn record's remaining fields (ops, refusals, tool calls...)."""
    dropped = {"event", "branch", "revision", *keys}
    return {k: v for k, v in data.items() if k not in dropped}


def _brief(data: dict[str, Any]) -> str:
    return json.dumps(data, default=str)[:160]
