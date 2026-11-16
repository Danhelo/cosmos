"""An agent's steps on a mention (spec 15 §4.3, §4.8 to §4.10): what it read, wrote and did, step by step, and
stopping it or asking it again.

A step is a row of `agent_steps`, numbered by `idx` from 1 in the order cosmos receives them; its `key` makes a
runner's retried request idempotent. Runners post `think`, `tool` and `note` steps (`post`); cosmos records
the agents' MCP calls itself as `read` and `write` steps (`record`), with a target it derives from the call's
arguments and result: never the arguments or the result themselves. `mentions.reads` keeps the distinct
targets read, by type.

Every change to a mention is written to its live stream (kind `mention`, key its id), and its status to its
thread's stream and the project's (`emit_status`). A finished mention (`close`) gets `finished_at`, its open
steps closed and its token totals.
"""

from __future__ import annotations

import json
import logging
import posixpath
from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any, Literal
from urllib.parse import quote, urlencode

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from cosmos import live, threads
from cosmos.agents.service import OPEN_STATUSES, utcnow
from cosmos.config import Settings
from cosmos.models import Agent, AgentStep, Ask, Comment, LiveStream, Mention, Study, User
from cosmos.projects import Caller
from cosmos.ratelimit import RateLimited, RateLimiter
from cosmos.scan import scan_text

log = logging.getLogger(__name__)

MAX_STEPS = 200
"""Steps one mention may have."""
MAX_LABEL = 200
MAX_BATCH = 20
"""Steps one request may post."""
MAX_TOKENS = 10_000_000
MAX_TARGET_BYTES = 1024
MAX_IDS = 20
"""Ids a target keeps (a diff of two branches, a page of claims); more are cut."""
MAX_QUERY = 80
"""Characters of a search query kept as its target's label."""
WORKING_FOR = timedelta(minutes=5)
"""An agent with a step, a progress line or a delivery this recent on an open mention is working."""
STOPS_FOR = timedelta(minutes=10)
"""A runner's event stream that opens sends the stops of this long ago."""
KEY_PATTERN = r"^[A-Za-z0-9._:-]{1,64}$"
OWN_KEYS = "cosmos-"
"""The prefix of the keys of the steps cosmos writes itself (its reads and writes, progress notes): a runner's
key may not start with it, so it can neither take nor change one of them."""
WRITE_TOOLS = ("post_comment", "add_highlight", "tag", "untag", "add_page", "update_page")
READS = ("runs", "samples", "branches", "messages", "studies", "claims", "highlights", "comments", "searches")
READ_TYPES = {
    "run": "runs",
    "sample": "samples",
    "branch": "branches",
    "messages": "messages",
    "message": "messages",
    "range": "messages",
    "study": "studies",
    "claim": "claims",
    "highlights": "highlights",
    "comments": "comments",
    "search": "searches",
}
"""A target's type -> the count of `reads` it adds to."""
CLOSED_STEP = {
    "answered": "done",
    "acked": "done",
    "failed": "failed",
    "expired": "failed",
    "stopped": "stopped",
}
"""What a mention's open steps become when it finishes this way."""

RATE = RateLimiter(5, 1.0)
"""Step requests per mention: at most 5 a second."""


class StepIn(BaseModel):
    """One step a runner posts."""

    key: str = Field(pattern=KEY_PATTERN)
    kind: Literal["think", "tool", "note"]
    label: str = Field(min_length=1, max_length=2000)
    status: Literal["running", "done", "failed"]
    input_tokens: int | None = Field(None, ge=0, le=MAX_TOKENS)
    output_tokens: int | None = Field(None, ge=0, le=MAX_TOKENS)


# --- shapes ---------------------------------------------------------------------------------


def step_json(step: AgentStep) -> dict[str, Any]:
    """`Step`."""
    return {
        "key": step.key,
        "idx": step.idx,
        "kind": step.kind,
        "source": step.source,
        "label": step.label,
        "target": step.target,
        "status": step.status,
        "started_at": step.started_at,
        "finished_at": step.finished_at,
        "input_tokens": step.input_tokens,
        "output_tokens": step.output_tokens,
    }


def current(db: Session, mention_ids: Iterable[int]) -> dict[int, tuple[AgentStep | None, int]]:
    """For each mention: its newest running step (else its newest step, else None) and how many it has."""
    ids = list(set(mention_ids))
    if not ids:
        return {}
    counts = dict(
        db.execute(
            select(AgentStep.mention_id, func.count())
            .where(AgentStep.mention_id.in_(ids))
            .group_by(AgentStep.mention_id)
        ).all()
    )
    newest = db.scalars(
        select(AgentStep)
        .where(AgentStep.mention_id.in_(ids))
        .ext(distinct_on(AgentStep.mention_id))
        .order_by(AgentStep.mention_id, (AgentStep.status == "running").desc(), AgentStep.idx.desc())
    )
    found: dict[int, tuple[AgentStep | None, int]] = {i: (None, 0) for i in ids}
    for step in newest:
        found[step.mention_id] = (step, counts.get(step.mention_id, 0))
    return found


def reads_json(mention: Mention) -> dict[str, int]:
    """`reads`, zero counts left out."""
    stored = mention.reads if isinstance(mention.reads, dict) else {}
    return {name: int(stored[name]) for name in READS if isinstance(stored.get(name), int) and stored[name]}


def asker_id(comment: Comment) -> int | None:
    """Who asked a private question: the author of the ask's comment that mentions the agent."""
    return comment.author_id if comment.target_type == "ask" else None


# --- who may -------------------------------------------------------------------------------


def _member(caller: Caller) -> bool:
    from cosmos.notifications import is_ci_user

    return caller.user is not None and caller.share is None and not is_ci_user(caller.user)


def can_stop(caller: Caller | None, mention: Mention, comment: Comment, agent: Agent) -> bool:
    """The author of the comment that mentioned the agent, the agent's owner, a project admin (an ask: its
    asker or the agent's owner); only while the mention is open."""
    if caller is None or not _member(caller) or mention.status not in OPEN_STATUSES:
        return False
    me = caller.user.id  # type: ignore[union-attr]
    if comment.target_type == "ask":
        return me in (asker_id(comment), agent.owner_id)
    return me in (comment.author_id, agent.owner_id) or caller.can(comment.project_id, "admin")


def can_again(caller: Caller | None, mention: Mention, comment: Comment, agent: Agent) -> bool:
    """Whoever may comment on the thread (an ask: its asker), once the mention finished, while its agent is
    switched on."""
    if caller is None or not _member(caller) or mention.status in OPEN_STATUSES:
        return False
    if agent.disabled_at is not None or comment.deleted_at is not None:
        return False
    if comment.target_type == "ask":
        return caller.user.id == asker_id(comment)  # type: ignore[union-attr]
    return caller.can(comment.project_id)


# --- the live stream ------------------------------------------------------------------------


def _mention_readable(db: Session, caller: Caller, stream: LiveStream) -> bool:
    mention = db.get(Mention, int(stream.key)) if stream.key.isascii() and stream.key.isdigit() else None
    return mention is not None and visible(db, caller, mention) is not None


live.register_kind("mention", readable=_mention_readable)


def visible(db: Session, caller: Caller, mention: Mention) -> Comment | None:
    """The comment of a mention whose thread the caller may open (an ask: only its asker, while they can
    still open its project and it is not held from them, `cosmos.asks.veiled`), else None."""
    from cosmos import asks
    from cosmos.api.comments import resolve_target

    comment = mention.comment
    if comment is None or comment.deleted_at is not None or caller.user is None or caller.share is not None:
        return None
    if comment.target_type == "ask":
        mine = caller.user.id == asker_id(comment) and caller.can(comment.project_id)
        ask = ask_of(db, comment) if mine else None
        return comment if mine and (ask is None or not asks.veiled(db, caller, ask)) else None
    try:
        target = resolve_target(db, comment.target_type, comment.target_id, caller)
    except HTTPException:
        return None
    return comment if target.project_id == comment.project_id else None


def scope(db: Session, comment: Comment) -> live.Scope:
    """A mention's stream belongs where its thread does; an ask's reaches only its asker."""
    if comment.target_type == "ask":
        return live.Scope(comment.project_id, ask_id=comment.ask_id, private_user_id=asker_id(comment))
    return threads.thread_scope(
        comment.project_id, comment.target_type, comment.target_id, comment.run_id, comment.study_id
    )


def status_event(db: Session, mention: Mention) -> dict[str, Any]:
    stopper = db.get(User, mention.stopped_by_id) if mention.stopped_by_id is not None else None
    return {
        "type": "status",
        "status": mention.status,
        "note": mention.note,
        "stopped_by": {"login": stopper.login} if stopper is not None else None,
        "finished_at": mention.finished_at,
        "input_tokens": mention.input_tokens,
        "output_tokens": mention.output_tokens,
    }


def _emit(db: Session, mention: Mention, events: Sequence[dict[str, Any]]) -> None:
    comment = mention.comment
    encoded = jsonable_encoder(list(events))
    try:
        live.emit(db, "mention", str(mention.id), encoded, scope=scope(db, comment))
    except live.Refused:  # a note that reads like a secret to the scanner: the stream says only the status
        log.warning("mention %s: a live event was refused; sent without its note", mention.id)
        quiet = [{**e, "note": None} if e.get("type") == "status" else e for e in encoded]
        live.emit(db, "mention", str(mention.id), quiet, scope=scope(db, comment))


def emit_status(db: Session, mention: Mention) -> None:
    """The mention's new status, on its own stream, its thread's (an ask's when that kind is registered) and
    the project's, which says its agent moved. Flushes; runs in the caller's transaction."""
    comment = mention.comment
    _emit(db, mention, [status_event(db, mention)])
    event = {"type": "mention", "id": mention.id, "status": mention.status}
    if comment.target_type == "ask":
        if "ask" in live.KINDS and comment.ask_id is not None:  # registered by cosmos.asks (spec 15 §4.11)
            live.emit(db, "ask", str(comment.ask_id), [event], scope=scope(db, comment))
    else:
        threads.emit_thread(
            db,
            comment.project_id,
            comment.target_type,
            comment.target_id,
            [event],
            run_id=comment.run_id,
            study_id=comment.study_id,
        )
    emit_agent(db, comment.project_id, mention.agent.handle)


def emit_agent(db: Session, project_id: int, handle: str) -> None:
    """Say on the project's stream that an agent changed (its activity, or switched off or on)."""
    live.emit(
        db, "project", str(project_id), [{"type": "agent", "handle": handle}], scope=live.Scope(project_id)
    )


# --- finishing ------------------------------------------------------------------------------


def _totals(db: Session, mention: Mention) -> None:
    """A mention's tokens: the sum of its steps' when no reply gave them."""
    if mention.input_tokens is not None or mention.output_tokens is not None:
        return
    found = db.execute(
        select(func.sum(AgentStep.input_tokens), func.sum(AgentStep.output_tokens)).where(
            AgentStep.mention_id == mention.id
        )
    ).one()
    mention.input_tokens, mention.output_tokens = found[0], found[1]


def close_steps(db: Session, mention: Mention, status: str, now: datetime | None = None) -> None:
    """Turn the mention's running steps `status`."""
    now = now or utcnow()
    for step in db.scalars(
        select(AgentStep).where(AgentStep.mention_id == mention.id, AgentStep.status == "running")
    ):
        step.status, step.finished_at = status, now


def close(
    db: Session,
    mention: Mention,
    status: str,
    note: str | None = None,
    *,
    usage: dict[str, int] | None = None,
    by: User | None = None,
) -> None:
    """Finish an open mention (answered, acked, failed, expired or stopped): its note, `finished_at`, its open
    steps, its token totals (`usage`, else its steps' sum), and the streams. Flushes; the caller commits."""
    now = utcnow()
    mention.status, mention.finished_at = status, now
    if note is not None or status != "answered":
        mention.note = note
    if by is not None:
        mention.stopped_by_id = by.id
    if usage is not None:
        mention.input_tokens = usage.get("input_tokens")
        mention.output_tokens = usage.get("output_tokens")
    close_steps(db, mention, CLOSED_STEP.get(status, "done"), now)
    db.flush()
    _totals(db, mention)
    db.flush()
    emit_status(db, mention)


# --- steps a runner posts -------------------------------------------------------------------


def label_of(text: str) -> str:
    return " ".join(text.split())


def check(steps: Sequence[StepIn]) -> list[StepIn]:
    """The steps with their labels' whitespace collapsed; 422 for an empty or long label, or one that looks
    like a secret (naming the step's key and the pattern: the whole request is refused)."""
    if not 1 <= len(steps) <= MAX_BATCH:
        raise HTTPException(422, f"steps: post 1 to {MAX_BATCH} steps at a time")
    out = []
    for step in steps:
        if step.key.startswith(OWN_KEYS):
            raise HTTPException(422, f"step {step.key}: keys starting with {OWN_KEYS} are cosmos's own")
        label = label_of(step.label)
        if not label:
            raise HTTPException(422, f"step {step.key}: the label cannot be empty")
        if len(label) > MAX_LABEL:
            raise HTTPException(422, f"step {step.key}: a label is at most {MAX_LABEL} characters")
        if (pattern := scan_text(label)) is not None:
            raise HTTPException(
                422, f"step {step.key}: the label looks like it contains a secret (pattern {pattern})"
            )
        out.append(step.model_copy(update={"label": label}))
    return out


def limit_rate(mention_id: int) -> None:
    try:
        RATE.hit(mention_id)
    except RateLimited as exc:
        raise HTTPException(
            429, "at most 5 step requests a second for one mention", {"Retry-After": str(exc.retry_after)}
        ) from exc


def _next_idx(db: Session, mention_id: int) -> int:
    return (db.scalar(select(func.max(AgentStep.idx)).where(AgentStep.mention_id == mention_id)) or 0) + 1


def _working(mention: Mention, now: datetime) -> None:
    mention.status = "working"
    mention.delivered_at = mention.delivered_at or now
    mention.started_at = mention.started_at or now


def upsert(db: Session, mention: Mention, steps: Sequence[StepIn], *, source: str = "runner") -> None:
    """Add or update a runner's steps on an open mention (locked by the caller): a known key updates its
    step (status, label, tokens; `finished_at` once it leaves `running`), a new key is appended. 422 past
    200 steps. The mention becomes `working`. Flushes and writes the stream."""
    now = utcnow()
    known = {
        s.key: s
        for s in db.scalars(
            select(AgentStep).where(
                AgentStep.mention_id == mention.id, AgentStep.key.in_([s.key for s in steps])
            )
        )
    }
    new = list(dict.fromkeys(s.key for s in steps if s.key not in known))
    count = db.scalar(select(func.count()).select_from(AgentStep).where(AgentStep.mention_id == mention.id))
    if (count or 0) + len(new) > MAX_STEPS:
        raise HTTPException(422, f"a mention has at most {MAX_STEPS} steps")
    idx = _next_idx(db, mention.id)
    changed: dict[str, AgentStep] = {}
    for step in steps:
        row = known.get(step.key) or changed.get(step.key)
        if row is None:
            row = AgentStep(
                mention_id=mention.id,
                idx=idx,
                key=step.key,
                kind=step.kind,
                source=source,
                label=step.label,
                status=step.status,
                started_at=now,
            )
            idx += 1
            db.add(row)
        before = (row.status, row.label, row.input_tokens, row.output_tokens)
        row.status, row.label = step.status, step.label
        if step.input_tokens is not None:
            row.input_tokens = step.input_tokens
        if step.output_tokens is not None:
            row.output_tokens = step.output_tokens
        if step.status != "running" and row.finished_at is None:
            row.finished_at = now
        if row.id is None or before != (row.status, row.label, row.input_tokens, row.output_tokens):
            changed[step.key] = row
    _working(mention, now)
    db.flush()
    if changed:
        _emit(db, mention, [{"type": "step", "step": step_json(s)} for s in changed.values()])


def note(db: Session, mention: Mention, text: str) -> None:
    """A progress line as a `note` step, unless it repeats the previous note. Flushes."""
    last = db.scalar(
        select(AgentStep)
        .where(AgentStep.mention_id == mention.id, AgentStep.kind == "note")
        .order_by(AgentStep.idx.desc())
        .limit(1)
    )
    if last is not None and last.label == text:
        return
    count = db.scalar(select(func.count()).select_from(AgentStep).where(AgentStep.mention_id == mention.id))
    if (count or 0) >= MAX_STEPS:
        return
    idx = _next_idx(db, mention.id)
    upsert(db, mention, [StepIn(key=f"{OWN_KEYS}note-{idx}", kind="note", label=text, status="done")])


# --- steps cosmos records -------------------------------------------------------------------


def mention_for(db: Session, agent_id: int, header: int | None) -> int | None:
    """The mention an agent's MCP calls count towards: the one `X-Cosmos-Mention` names, when it is the
    agent's and open; without it (or naming another), the agent's only delivered or working mention."""
    if header is not None:
        named = db.get(Mention, header)
        if named is not None and named.agent_id == agent_id and named.status in OPEN_STATUSES:
            return named.id
    found = db.scalars(
        select(Mention.id)
        .where(Mention.agent_id == agent_id, Mention.status.in_(("delivered", "working")))
        .limit(2)
    ).all()
    return found[0] if len(found) == 1 else None


def _sample_url(settings: Settings, sample: Any, **query: Any) -> str:
    params = {key: value for key, value in query.items() if value is not None}
    return f"{settings.public_url}/samples/{sample}" + (f"?{urlencode(params)}" if params else "")


def _study_url(settings: Settings, slug: str) -> str:
    return f"{settings.public_url}/studies/{quote(slug, safe='')}"


def _int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    return int(value) if isinstance(value, str) and value.isascii() and value.isdigit() else None


def _run(settings: Settings, slug: Any) -> dict[str, Any] | None:
    if not isinstance(slug, str) or not slug:
        return None
    return {"type": "run", "id": slug, "label": slug, "url": settings.run_url(slug)}


def _sample(settings: Settings, sample: Any) -> dict[str, Any] | None:
    sample_id = _int(sample)
    if sample_id is None:
        return None
    return {
        "type": "sample",
        "id": str(sample_id),
        "label": f"sample {sample_id}",
        "url": _sample_url(settings, sample_id),
    }


def _scope_id(arguments: dict[str, Any]) -> str:
    for name in ("run", "sample", "project"):
        if arguments.get(name) not in (None, ""):
            return f"{name}:{arguments[name]}"
    if arguments.get("target_type") and arguments.get("target_id"):
        return f"{arguments['target_type']}:{arguments['target_id']}"
    return "all"


def target_of(
    settings: Settings, name: str, arguments: dict[str, Any], result: dict[str, Any] | None
) -> dict[str, Any] | None:
    """What a tool call read or wrote, from its arguments and result (spec 15 §4.8's table); None for a tool
    with no target (or a failed call)."""
    if result is None:
        return None
    if name in ("get_run", "get_health", "get_results", "list_samples", "compare_cells"):
        return _run(settings, arguments.get("run"))
    if name == "list_interventions":
        return _run(settings, arguments.get("run"))
    if name in ("get_sample", "get_branch_tree", "get_timeline"):
        return _sample(settings, arguments.get("sample"))
    if name == "get_messages":
        sample, branch = _int(result.get("sample")), result.get("branch")
        seqs = [i.get("seq") for i in result.get("items") or [] if isinstance(i, dict)]
        seqs = [s for s in seqs if isinstance(s, int)]
        if sample is None or not isinstance(branch, str) or not seqs:
            return None
        low, high = min(seqs), max(seqs)
        return {
            "type": "messages",
            "id": f"{sample}:{branch}:{low}-{high}",
            "label": branch,
            "count": len(set(seqs)),
            "url": _sample_url(settings, sample, branch=branch) + f"#msg-{low}-{high}",
        }
    if name == "get_message":
        sample, seq, branch = (
            _int(arguments.get("sample")),
            _int(arguments.get("seq")),
            arguments.get("branch"),
        )
        if sample is None or seq is None or not isinstance(branch, str):
            return None
        return {
            "type": "message",
            "id": f"{sample}:{branch}:{seq}",
            "label": f"#{seq}",
            "url": _sample_url(settings, sample, branch=branch) + f"#msg-{seq}",
        }
    if name == "get_branch_diff":
        sample = _int(arguments.get("sample"))
        names = [b for b in (result.get("a"), result.get("b")) if isinstance(b, str)]
        names = names or [b for b in (arguments.get("a"), arguments.get("b")) if isinstance(b, str)]
        if sample is None or not names:
            return None
        return {
            "type": "branch",
            "id": f"{sample}:{names[0]}",
            "ids": [f"{sample}:{b}" for b in names],
            "label": " and ".join(names),
            "url": _sample_url(settings, sample, branch=names[0]),
        }
    if name == "compare_samples":
        ids = [str(i) for i in (_int(arguments.get("a")), _int(arguments.get("b"))) if i is not None]
        if not ids:
            return None
        return {"type": "sample", "id": ids[0], "ids": ids, "label": "samples " + " and ".join(ids)}
    if name == "compare_runs":
        slugs = [s for s in (arguments.get("head"), arguments.get("base")) if isinstance(s, str) and s]
        if not slugs:
            return None
        return {
            "type": "run",
            "id": slugs[0],
            "ids": slugs,
            "label": " and ".join(slugs),
            "url": settings.run_url(slugs[0]),
        }
    if name == "search":
        query = label_of(str(arguments.get("q") or ""))  # scanned whole: a cut can leave most of a secret
        label = query[:MAX_QUERY] if query and scan_text(query) is None else "search"
        return {"type": "search", "id": label, "label": label}
    if name == "list_comments":
        return {"type": "comments", "id": _scope_id(arguments), "label": "comments"}
    if name in ("list_highlights", "add_highlight"):
        if name == "add_highlight":
            sample, branch = _int(arguments.get("sample")), arguments.get("branch")
            low, high = _int(arguments.get("seq_from")), _int(arguments.get("seq_to"))
            spot = f"{sample}:{branch}:{low}-{high if high is not None else low}"
            return {"type": "highlights", "id": spot, "label": "highlights"}
        return {"type": "highlights", "id": _scope_id(arguments), "label": "highlights"}
    if name in ("get_study", "list_claims"):
        slug = arguments.get("study")
        if not isinstance(slug, str) or not slug:
            return None
        found = {"type": "study", "id": slug, "label": slug, "url": _study_url(settings, slug)}
        if name == "list_claims":
            idx = [c.get("idx") for c in result.get("items") or [] if isinstance(c, dict)]
            ids = [f"{slug}:{i}" for i in idx if isinstance(i, int)]
            found = {**found, "type": "claim", "id": ids[0] if ids else slug, "ids": ids, "label": "claims"}
        return found
    if name == "get_claim":
        slug, idx = arguments.get("study"), _int(arguments.get("idx"))
        if not isinstance(slug, str) or idx is None:
            return None
        return {
            "type": "claim",
            "id": f"{slug}:{idx}",
            "label": f"claim {idx}",
            "url": f"{_study_url(settings, slug)}?tab=claims#claim-{idx}",
        }
    if name == "post_comment":
        kind, ident = arguments.get("target_type"), arguments.get("target_id")
        if not isinstance(kind, str) or not isinstance(ident, str):
            return None
        comment = result.get("comment") if isinstance(result.get("comment"), dict) else result
        return {"type": kind, "id": ident, "label": "comment", "url": comment.get("url")}
    if name == "list_reports":
        if arguments.get("run") not in (None, ""):
            return _run(settings, arguments.get("run"))
        slug = arguments.get("study")
        if not isinstance(slug, str) or not slug:
            return None
        return {"type": "study", "id": slug, "label": slug, "url": _study_url(settings, slug)}
    if name == "get_report":
        slug, path = arguments.get("run"), result.get("path")
        if not isinstance(slug, str) or not slug or not isinstance(path, str):
            return None
        return {"type": "run", "id": slug, "label": posixpath.basename(path), "url": result.get("url")}
    if name == "get_writeup":
        slug = arguments.get("study")
        if not isinstance(slug, str) or not slug:
            return None
        return {"type": "study", "id": slug, "label": "Write-up", "url": result.get("url")}
    if name in ("add_page", "update_page"):
        ident = _int(result.get("id"))
        if ident is None:
            return None
        return {"type": "page", "id": str(ident), "label": "page", "url": result.get("url")}
    if name in ("tag", "untag"):
        target = arguments.get("target")
        if not isinstance(target, dict) or not isinstance(target.get("type"), str):
            return None
        return {"type": target["type"], "id": str(target.get("id", "")), "label": "tags"}
    return None


def _fit(target: dict[str, Any] | None) -> dict[str, Any] | None:
    """A target within MAX_TARGET_BYTES: its ids cut, then its URL dropped, else none."""
    if target is None:
        return None
    if isinstance(target.get("ids"), list):
        target = {**target, "ids": target["ids"][:MAX_IDS]}
    for attempt in (target, {k: v for k, v in target.items() if k != "url"}):
        if len(json.dumps(attempt, ensure_ascii=False).encode()) <= MAX_TARGET_BYTES:
            return attempt
    return None


def recount(db: Session, mention: Mention) -> None:
    """`mentions.reads` from its read steps: distinct targets by type; messages count distinct seqs (pages that
    overlap count once, a page that skips seqs counts what it held)."""
    counts: dict[str, set[str]] = {}
    pages: dict[tuple[str, str], list[tuple[int, int, int]]] = {}
    for target in db.scalars(
        select(AgentStep.target).where(
            AgentStep.mention_id == mention.id, AgentStep.kind == "read", AgentStep.target.is_not(None)
        )
    ):
        if not isinstance(target, dict):
            continue
        kind = READ_TYPES.get(str(target.get("type")))
        if kind is None:
            continue
        ids = target.get("ids") if isinstance(target.get("ids"), list) else [target.get("id")]
        if kind != "messages":
            counts.setdefault(kind, set()).update(str(i) for i in ids if i not in (None, ""))
            continue
        sample, _, span = str(target.get("id", "")).rpartition(":")
        low, _, high = span.partition("-")
        if not low.isdigit():
            continue
        top = int(high) if high.isdigit() else int(low)
        count = target.get("count") if isinstance(target.get("count"), int) else top - int(low) + 1
        pages.setdefault(("messages", sample), []).append((int(low), top, count))
    reads = {kind: len(ids) for kind, ids in counts.items() if ids}
    messages = 0
    for spans in pages.values():
        covered: set[int] = set()
        for low, high, _ in spans:
            covered.update(range(low, min(high, low + 100_000) + 1))
        messages += min(len(covered), sum(count for _, _, count in spans))
    if messages:
        reads["messages"] = messages
    mention.reads = reads


def record(
    db: Session,
    settings: Settings,
    mention_id: int,
    tool: Any,
    arguments: dict[str, Any],
    result: dict[str, Any] | None,
    started: datetime,
    finished: datetime,
) -> None:
    """Record an agent's tool call as a step of its open mention, in its own short transaction (commits),
    and write it to the mention's stream. `result` None: the call failed (recorded with the title only)."""
    from cosmos.oauth import READ

    try:
        mention = db.get(Mention, mention_id, with_for_update=True, populate_existing=True)
        if mention is None or mention.status not in OPEN_STATUSES:
            db.commit()
            return
        count = db.scalar(
            select(func.count()).select_from(AgentStep).where(AgentStep.mention_id == mention.id)
        )
        if (count or 0) >= MAX_STEPS:
            db.commit()
            return
        kind = "write" if tool.name in WRITE_TOOLS else "read" if tool.scope == READ else "tool"
        idx, was = _next_idx(db, mention.id), mention.status
        step = AgentStep(
            mention_id=mention.id,
            idx=idx,
            key=f"{OWN_KEYS}{idx}",
            kind=kind,
            source="cosmos",
            label=tool.title[:MAX_LABEL],
            target=_fit(target_of(settings, tool.name, arguments, result)) if result is not None else None,
            status="done" if result is not None else "failed",
            started_at=started,
            finished_at=finished,
        )
        db.add(step)
        _working(mention, started)
        db.flush()
        if kind == "read" and step.target is not None:
            recount(db, mention)
        _emit(db, mention, [{"type": "step", "step": step_json(step)}])
        if was != "working":
            emit_status(db, mention)
        db.commit()
    except Exception:  # a step that cannot be recorded never fails the tool call
        log.exception("mention %s: the call to %s could not be recorded as a step", mention_id, tool.name)
        db.rollback()


# --- the thread a mention is in -------------------------------------------------------------


def thread_link(db: Session, settings: Settings, comment: Comment) -> dict[str, Any]:
    """`{target_type, target_id, url, label}` of a (non-ask) comment's thread."""
    from cosmos.api.comments import thread_label, thread_url

    if comment.target_type == "block":
        from cosmos.reports import block_label  # spec 16

        url, label = block_label(db, comment.target_id)
    else:
        study = db.get(Study, comment.study_id) if comment.study_id is not None else None
        url = thread_url(settings, comment.target_type, comment.target_id)
        label = thread_label(comment.target_type, comment.target_id, study=study)
    return {"target_type": comment.target_type, "target_id": comment.target_id, "url": url, "label": label}


def ask_link(db: Session, settings: Settings, comment: Comment) -> dict[str, Any]:
    """`{target_type, target_id, url, label}` of a private question, for its asker only. Its URL is
    `cosmos.asks.ask_url` (spec 15 §4.11); null if the ask row is gone."""
    from cosmos.asks import ask_url

    ask = ask_of(db, comment)
    target_id = str(comment.ask_id) if comment.ask_id is not None else comment.target_id
    url = ask_url(settings, ask) if ask is not None else None
    return {"target_type": "ask", "target_id": target_id, "url": url, "label": "a private question"}


def ask_of(db: Session, comment: Comment) -> Ask | None:
    return db.get(Ask, comment.ask_id) if comment.ask_id is not None else None
