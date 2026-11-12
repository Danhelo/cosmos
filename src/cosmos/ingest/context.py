"""One sample as the adapters see it: the log, the sample, its events in tree order with their scope,
and the generic pieces of a transcript (the model chat and the ``branch-0`` that holds it).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from inspect_ai.event import EventTreeSpan, event_tree
from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.output import ParsedBranch, ParsedMessage

DEFAULT_BRANCH = "branch-0"
BRANCH_SPAN = "branch"
AGENT_SPAN = "agent"
AUDITOR_SPANS = "orbit_audit"
"""Prefix of the span types orbit_audit runs the auditor's own model calls in."""
MAX_TIMELINE_NODES = 20_000
"""Nodes kept per timeline, saved or built by an adapter; the rest is cut with a warning."""

Label = Callable[[Any], str | None]
"""An author label for a chat message, or None for the default (`chat_messages`)."""


@dataclass(frozen=True)
class Scope:
    """Where an event sits: its ``type="branch"`` span, its innermost agent span, inside an auditor call."""

    branch: str | None = None
    agent: EventTreeSpan | None = None
    auditor: bool = False


@dataclass
class SampleContext:
    """A sample being parsed: what every adapter reads, and what they share with each other."""

    log: EvalLog
    sample: EvalSample
    scenario: str
    condition: str
    eval_file: str
    warnings: list[str]
    provisional: bool = False
    """A live sample rebuilt from the events received so far (``cosmos.ingest.live``): its store is what the
    store events changed so far, and it has no scores or output until it ends. An adapter shows what the
    events show and leaves out what needs the end of the sample."""
    output_agent: str | None = None
    """Whose conversation ``sample.messages`` is, when an adapter knows (Orbit's output agent)."""
    label: Label | None = None
    """Who wrote a message, when the message itself says so (orbit_audit's author tag)."""
    record_branch: dict[str, str] = field(default_factory=dict)
    """Event uuid of a framework record -> the branch it was attributed to (orbit_audit)."""
    annotators: list[Callable[[Any], dict[str, Any] | None]] = field(default_factory=list)
    """Extra fields for an info event's timeline node, from the adapter that knows its source."""
    sources: set[str] = field(default_factory=set)
    """Info event sources whose events an adapter read as its framework's records. Info events from any
    other source are generic: no saved timeline holding them, they go to the ``info`` timeline."""
    timelines: list[dict[str, Any]] = field(default_factory=list)
    """Timelines an adapter built from its framework's records (``{name, description, root}``), shown after
    the saved ones (Orbit's ``agents``)."""
    consumed: set[str] = field(default_factory=set)
    """Uuids of info events an adapter's timeline shows (Orbit's schedule records): they stay out of
    ``info``, whatever their source."""
    _events: list[tuple[Scope, Any]] | None = None

    @property
    def where(self) -> str:
        return f"{self.eval_file}: sample {self.sample.id} epoch {self.sample.epoch}"

    def warn(self, message: str) -> None:
        self.warnings.append(f"{self.where}: {message}")

    def events(self) -> list[tuple[Scope, Any]]:
        """Every event in tree order with its scope (enclosing branch span, agent span, auditor call).

        Tree order puts a tool event after its tool span's children, so after the call has run.
        """
        if self._events is None:
            self._events = list(self._walk())
        return self._events

    def _walk(self) -> list[tuple[Scope, Any]]:
        try:
            tree = event_tree(self.sample.events)
        except Exception as error:  # noqa: BLE001 - attribution degrades, parsing goes on
            self.warn(
                f"could not build the event tree ({type(error).__name__}: {error}); "
                "branch attribution falls back to record fields"
            )
            return [(Scope(), event) for event in self.sample.events]

        found: list[tuple[Scope, Any]] = []

        def visit(nodes: Sequence[Any], scope: Scope) -> None:
            for node in nodes:
                if not isinstance(node, EventTreeSpan):
                    found.append((scope, node))
                elif node.type == BRANCH_SPAN:
                    visit(node.children, replace(scope, branch=node.name))
                elif node.type == AGENT_SPAN:
                    visit(node.children, replace(scope, agent=node))
                elif (node.type or "").startswith(AUDITOR_SPANS):  # the auditor's own model calls
                    visit(node.children, replace(scope, auditor=True))
                else:
                    visit(node.children, scope)

        visit(tree, Scope())
        return found


# ------------------------------------------------------------------ the generic transcript
def chat_messages(
    sample: EvalSample,
    start: int,
    agent: str | None,
    *,
    label: Label | None = None,
    revisions: Sequence[int | None] | None = None,
) -> list[ParsedMessage]:
    """``sample.messages`` as the model chat, numbered from ``start``.

    The author is ``label(message)`` when that gives one; else ``agent:<agent>`` for an assistant
    message (``assistant`` when the agent is unknown) and the role name for the others.
    """
    messages = []
    for offset, message in enumerate(sample.messages):
        author = label(message) if label else None
        if not author:
            if message.role == "assistant":
                author = f"agent:{agent}" if agent else "assistant"
            else:
                author = message.role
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
                author=str(author),
                content=message.text,
                tool_calls=[{"id": c.id, "function": c.function, "arguments": c.arguments} for c in calls],
                tool_call_id=getattr(message, "tool_call_id", None),
                source_id=message.id,
                revision=revisions[offset] if revisions is not None else None,
            )
        )
    return messages


def single_branch(
    sample: EvalSample, messages: list[ParsedMessage], end_messages: list[dict[str, Any]] | None = None
) -> ParsedBranch:
    """``branch-0`` for a log with no branch records: the sample as one timeline."""
    return ParsedBranch(
        key=DEFAULT_BRANCH,
        index=0,
        parent=None,
        fork_revision=None,
        fork_reason="",
        status="error" if sample.error else "completed",
        reason="",
        revisions=0,
        output=sample.output.completion if sample.output else None,
        end_messages=end_messages or [],
        messages=messages,
    )
