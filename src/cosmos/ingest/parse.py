"""Pure parser: Inspect ``.eval`` logs and ``experiments.run`` JSON -> plain dataclasses.

No database and no network. The orbit_audit records it reads are the ``info`` events
(``source == "orbit_audit"``) that ``orbit_audit`` writes into every audited sample:

- ``orbit_audit_branch`` (``action`` ``started`` / ``finished``): the branch tree.
- ``orbit_audit_intervention``: one attempted control operation and its outcome.
- ``orbit_audit_auditor_turn`` / ``orbit_audit_seat_turn``: one auditor wake.

Records are attributed to the enclosing ``span(type="branch")``, as
``orbit_audit.timeline`` does. Unknown or malformed shapes become ``warnings``.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from inspect_ai.event import EventTreeSpan, event_tree
from inspect_ai.log import EvalLog, EvalSample, read_eval_log

AUTHOR_KEY = "orbit_audit_author"
SOURCE = "orbit_audit"
BRANCH_SPAN = "branch"
DEFAULT_BRANCH = "branch-0"
DEFAULT_CONDITION = "default"
CHANNEL_ROLE = "channel"

BRANCH_EVENT = "orbit_audit_branch"
INTERVENTION_EVENT = "orbit_audit_intervention"
AUDITOR_TURN_EVENT = "orbit_audit_auditor_turn"
SEAT_TURN_EVENT = "orbit_audit_seat_turn"
TIMELINE_ERROR_EVENT = "orbit_audit_timeline_error"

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
        for branch, event in self._events():
            if event.event != "info":
                continue
            data = getattr(event, "data", None)
            source = getattr(event, "source", None)
            if source == "orbit.communication" and isinstance(data, dict) and data.get("kind") == "sent":
                for message_id in data.get("message_ids") or []:
                    key = branch or DEFAULT_BRANCH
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

    def _events(self) -> Iterator[tuple[str | None, Any]]:
        """Every event with the name of its enclosing ``type="branch"`` span (or ``None``)."""
        try:
            tree = event_tree(self.sample.events)
        except Exception as error:  # noqa: BLE001 - attribution degrades, parsing goes on
            self.warn(
                f"could not build the event tree ({type(error).__name__}: {error}); "
                "branch attribution falls back to record fields"
            )
            yield from ((None, event) for event in self.sample.events)
            return

        def visit(nodes: Sequence[Any], branch: str | None) -> Iterator[tuple[str | None, Any]]:
            for node in nodes:
                if isinstance(node, EventTreeSpan):
                    yield from visit(node.children, node.name if node.type == BRANCH_SPAN else branch)
                else:
                    yield branch, node

        yield from visit(tree, None)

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

    # -------------------------------------------------------------- branches
    def _branches(self, walk: _Walk) -> list[ParsedBranch]:
        nodes = self._nodes(walk.branch_events)
        if not nodes:
            return [self._synthetic_branch()]
        final = next((n["id"] for n in reversed(nodes) if n.get("status") == "completed"), nodes[-1]["id"])
        branches = []
        for node in nodes:
            key = node["id"]
            mine = [r for r in walk.interventions if r.branch == key]
            messages = self._channel_messages(key, node.get("messages") or [], mine, walk.sent)
            if key == final:
                messages += self._chat_messages(len(messages), mine)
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

    def _synthetic_branch(self) -> ParsedBranch:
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
        messages += self._chat_messages(len(messages), self._interventions)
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

    def _chat_messages(self, start: int, interventions: list[ParsedIntervention]) -> list[ParsedMessage]:
        """The model-visible transcript. Tool results the auditor simulated, overrode or blocked are
        labelled ``auditor`` (Orbit wraps them in untagged tool messages)."""
        agent = self._output_agent()
        auditor_results = _auditor_tool_results(interventions)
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
                    revision=None,
                )
            )
        return messages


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
