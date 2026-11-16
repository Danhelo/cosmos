"""Sample page: detail, branch transcripts, agent conversations, auditor events, branch diffs and store
values.

Samples whose message rows were compacted are re-parsed from their stored `.eval` when opened. Store values
are read from the stored log on demand and secret-scanned before they are returned.
"""

from __future__ import annotations

import json
import logging
import tempfile
from difflib import SequenceMatcher
from itertools import pairwise
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi import Path as PathParam
from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from cosmos import tags as tag_service
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import (
    auditor_turn_json,
    branch_summary,
    factor_values,
    get_branch,
    get_sample,
    intervention_counts,
    intervention_json,
    message_json,
    run_graded_scorers,
    sample_summary,
)
from cosmos.config import Settings
from cosmos.health import ensure_health
from cosmos.ingest.load import RehydrateError, clean_json, rehydrate_sample
from cosmos.ingest.parse import read_sample_store
from cosmos.logfiles import read_whole
from cosmos.models import AuditorTurn, Blob, Branch, Intervention, Message, RunFile, Sample
from cosmos.scan import scan_text
from cosmos.storage import BlobStore, fetch_blob

log = logging.getLogger(__name__)
router = APIRouter(tags=["samples"])

Kind = Literal["chat", "channel", "agent"]
DiffKind = Literal["chat", "channel"]
DiffStatus = Literal["same", "changed", "left_only", "right_only"]
MAX_MESSAGES = 2000
MAX_STORE_VALUE_BYTES = 1024 * 1024
TRANSCRIPT_KINDS = ("chat", "channel")
"""What a branch's transcript holds: an agent's own conversation is asked for by name (`kind=agent`)."""


def restore_messages(
    db: Session, store: BlobStore, settings: Settings, sample: Sample, *, required: bool
) -> None:
    """Re-parse a compacted sample's messages; with `required`, failure is a 409."""
    if not sample.compacted:
        return
    try:
        rehydrate_sample(db, store, sample.id, max_log_bytes=settings.max_log_bytes)
    except RehydrateError as exc:
        log.warning("could not restore compacted sample %s: %s", sample.id, exc)
        if required:
            raise HTTPException(
                409, f"the messages of this sample were compacted and could not be restored: {exc}"
            ) from exc
    db.refresh(sample)


@router.get("/api/samples/{sample_id}")
def sample_detail(
    sample_id: int, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict:
    sample, run = get_sample(db, sample_id, caller)
    restore_messages(db, store, settings, sample, required=False)
    if ensure_health(db, run):
        db.refresh(sample)
    branches = db.scalars(select(Branch).where(Branch.sample_id == sample.id).order_by(Branch.idx)).all()
    counts = dict(
        db.execute(
            select(Message.branch_key, func.count())
            .where(Message.sample_fk == sample.id, Message.kind.in_(TRANSCRIPT_KINDS))
            .group_by(Message.branch_key)
        ).all()
    )
    return {
        **sample_summary(
            sample,
            run,
            len(branches),
            intervention_counts(db, [sample.id]).get(sample.id),
            run_graded_scorers(db, run.id),
            tag_service.names_on(db, "sample", [str(sample.id)]).get(str(sample.id)),
        ),
        "agents": sample.agents,
        "models": sample.models,
        "scores": sample.scores,
        "results": sample.results,
        "branches": [branch_summary(b, counts.get(b.branch_key, 0)) for b in branches],
        "eval_file": sample.eval_file,
        "compacted": sample.compacted,
        "seat": sample.seat,
        "timelines": [{"name": t.get("name"), "description": t.get("description")} for t in sample.timelines],
        "facets": sample.facets,
        "panels": sample.panels,
        "metrics": sample.metrics,
        "store_keys": sample.store_keys,
        "health": sample.health or None,
        "factor_values": factor_values(sample, run),
    }


@router.get("/api/samples/{sample_id}/timelines")
def sample_timelines(sample_id: int, caller: CallerDep, db: DbSession) -> dict:
    sample, _run = get_sample(db, sample_id, caller, whole=True)
    return {"items": sample.timelines}


@router.get("/api/samples/{sample_id}/store")
def sample_store_value(
    sample_id: int, key: str, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> Response:
    """One value of the sample's Inspect store, read from its stored log: raw JSON, at most 1 MB, never one
    that matches a secret pattern."""
    sample, _run = get_sample(db, sample_id, caller, whole=True)
    if key not in (sample.store_keys or []):
        raise HTTPException(404, f"store key {key!r} not found")
    stored = db.execute(
        select(Blob.storage_key, Blob.size)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == sample.run_id, RunFile.path == sample.eval_file)
    ).first()
    if stored is None or stored.storage_key is None:
        raise HTTPException(404, "the log of this sample is not stored")
    storage_key = stored.storage_key
    if read_whole(sample.eval_file or "") and stored.size > settings.max_log_bytes:
        raise HTTPException(
            413,
            f"the log of this sample is over {settings.max_log_mb} MB (COSMOS_MAX_LOG_MB); it is not read",
        )
    try:
        with tempfile.TemporaryDirectory(dir=store.staging_dir(), prefix="store-") as tmp:
            path = Path(tmp) / Path(sample.eval_file or "log.eval").name
            fetch_blob(store, storage_key, path)
            values = read_sample_store(path, sample.sample_id, sample.epoch)
    except Exception as exc:  # an unreadable log is the log's problem, not a server error
        log.warning("could not read the store of sample %s: %s: %s", sample.id, type(exc).__name__, exc)
        raise HTTPException(409, "the store of this sample could not be read from its log") from exc
    if values is None or key not in values:
        raise HTTPException(404, f"store key {key!r} not found in the log")
    text = json.dumps(clean_json(values[key]), default=str)
    if len(text) > MAX_STORE_VALUE_BYTES:
        raise HTTPException(413, f"store value {key!r} is {len(text)} bytes; at most 1 MB is served")
    if (label := scan_text(text)) is not None:
        raise HTTPException(
            403, f"store value {key!r}: contains a secret matching pattern {label}; not served"
        )
    return Response(text, media_type="application/json")


def message_query(
    sample: Sample, key: str, kind: Kind | None, agent: str | None = None
) -> Select[tuple[Message]]:
    query = select(Message).where(Message.sample_fk == sample.id, Message.branch_key == key)
    query = query.where(Message.kind == kind) if kind else query.where(Message.kind.in_(TRANSCRIPT_KINDS))
    if agent:
        query = query.where(Message.agent == agent)
    return query


@router.get("/api/samples/{sample_id}/branches/{key}/messages")
def branch_messages(
    sample_id: int,
    key: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
    agent: str | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=MAX_MESSAGES)] = 500,
    after: Annotated[
        int | None,
        Query(ge=0, description="Only the messages whose sequence is greater (a live sample's new ones)."),
    ] = None,
) -> dict:
    sample, _run = get_sample(db, sample_id, caller)
    get_branch(db, sample, key, caller)
    restore_messages(db, store, settings, sample, required=True)
    query = message_query(sample, key, kind, agent)
    if after is not None:
        query = query.where(Message.seq > after)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(query.order_by(Message.seq, Message.id).offset(offset).limit(limit))
    return {"items": [message_json(m) for m in rows], "total": total}


MESSAGE_CHARS = 4000
"""The most of a message's `content` that one message by its place returns (the evidence peek's card)."""
Seq = Annotated[int, PathParam(ge=0, le=2**31 - 1)]


def opens_on(sample: Sample) -> str:
    """The transcript the sample page opens on (the web's `hasChannelPosts`): the channel posts when Orbit
    read the sample or it predates adapters, else the chat."""
    adapters = sample.adapters or []
    orbit = any(isinstance(a, dict) and a.get("name") in ("orbit", "orbit_audit") for a in adapters)
    return "channel" if orbit or (not adapters and not (sample.facets or {}).get("task")) else "chat"


@router.get("/api/samples/{sample_id}/branches/{key}/messages/{seq}")
def branch_message(
    sample_id: int,
    key: str,
    seq: Seq,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
) -> dict:
    """One message by its place, as an item of the messages list gives it, its `content` cut to
    `MESSAGE_CHARS` (`truncated` says so). Without `kind`, the place is in the transcript the Transcript tab
    opens on (`opens_on`), so a card shows the message a click on the same link lands on."""
    sample, _run = get_sample(db, sample_id, caller)
    get_branch(db, sample, key, caller)
    restore_messages(db, store, settings, sample, required=True)
    query = select(Message).where(
        Message.sample_fk == sample.id,
        Message.branch_key == key,
        Message.kind == (kind or opens_on(sample)),
        Message.seq == seq,
    )
    message = db.scalars(query.order_by(Message.id).limit(1)).first()
    if message is None:
        raise HTTPException(404, f"message {seq} not found")
    shaped = message_json(message)
    content = shaped["content"] or ""
    return {**shaped, "content": content[:MESSAGE_CHARS], "truncated": len(content) > MESSAGE_CHARS}


@router.get("/api/samples/{sample_id}/branches/{key}/events")
def branch_events(
    sample_id: int, key: str, caller: CallerDep, db: DbSession, include_replayed: bool = False
) -> dict:
    sample, _run = get_sample(db, sample_id, caller)
    get_branch(db, sample, key, caller)
    interventions = select(Intervention).where(
        Intervention.sample_fk == sample.id, Intervention.branch_key == key
    )
    if not include_replayed:
        interventions = interventions.where(Intervention.replayed.is_(False))
    turns = select(AuditorTurn).where(AuditorTurn.sample_fk == sample.id, AuditorTurn.branch_key == key)
    return {
        "interventions": [
            intervention_json(r)
            for r in db.scalars(interventions.order_by(Intervention.sequence, Intervention.id))
        ],
        "auditor_turns": [auditor_turn_json(t) for t in db.scalars(turns.order_by(AuditorTurn.id))],
    }


# --- diff -----------------------------------------------------------------------------------


def _diff_key(message: Message) -> tuple[Any, ...]:
    calls = [
        (c.get("function"), json.dumps(c.get("arguments"), sort_keys=True, default=str))
        for c in message.tool_calls or []
        if isinstance(c, dict)
    ]
    return (message.role, message.author, message.sender, message.content, tuple(calls))


def diff_rows(
    left: list[Message], right: list[Message]
) -> list[tuple[Message | None, Message | None, DiffStatus]]:
    """Align two transcripts (longest matching blocks); unmatched stretches pair up as `changed`."""
    matcher = SequenceMatcher(
        None, [_diff_key(m) for m in left], [_diff_key(m) for m in right], autojunk=False
    )
    rows: list[tuple[Message | None, Message | None, DiffStatus]] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            rows.extend(
                (left[i], right[j], "same") for i, j in zip(range(i1, i2), range(j1, j2), strict=True)
            )
            continue
        for offset in range(max(i2 - i1, j2 - j1)):
            a = left[i1 + offset] if i1 + offset < i2 else None
            b = right[j1 + offset] if j1 + offset < j2 else None
            rows.append((a, b, "changed" if a and b else "left_only" if a else "right_only"))
    return rows


def lineage(branches: dict[str, Branch], key: str) -> list[str]:
    """Branch keys from the root down to `key`, following `parent_key`."""
    path: list[str] = []
    while key in branches and key not in path:
        path.append(key)
        key = branches[key].parent_key or ""
    return path[::-1]


def divergence(
    branches: dict[str, Branch], a: str, b: str, live_ops: list[Intervention]
) -> tuple[int | None, list[Intervention]]:
    """Where `a` and `b` diverge, and the ops in `b`'s history from there on.

    The fork point is the smallest fork revision on the paths from their lowest common ancestor down
    to either branch (not just `b`'s own fork revision, which is wrong when `b` is a grandchild). Each
    op is listed from the branch where it was live: ancestors on `b`'s path contribute the ops they
    made before the next branch on that path forked from them.
    """
    path_a, path_b = lineage(branches, a), lineage(branches, b)
    common = 0
    while common < min(len(path_a), len(path_b)) and path_a[common] == path_b[common]:
        common += 1
    below = path_a[common:] + path_b[common:]
    forks = [branches[k].fork_revision for k in below if branches[k].fork_revision is not None]
    fork = min(forks) if forks else None
    history = path_b[max(common - 1, 0) :]
    bounds = {key: branches[child].fork_revision for key, child in pairwise(history)}
    ops = [
        op
        for op in live_ops
        if op.branch_key in history
        and (fork is None or op.revision >= fork)
        and (bounds.get(op.branch_key) is None or op.revision < bounds[op.branch_key])
    ]
    return fork, ops


def _live_ops(db: Session, sample: Sample) -> list[Intervention]:
    return list(
        db.scalars(
            select(Intervention)
            .where(
                Intervention.sample_fk == sample.id,
                Intervention.outcome == "applied",
                Intervention.replayed.is_(False),
            )
            .order_by(Intervention.revision, Intervention.sequence, Intervention.id)
        )
    )


@router.get("/api/samples/{sample_id}/diff")
def branch_diff(
    sample_id: int,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    a: str | None = None,
    b: str | None = None,
    kind: DiffKind = "channel",
) -> dict:
    sample, _run = get_sample(db, sample_id, caller)
    branches = {br.branch_key: br for br in db.scalars(select(Branch).where(Branch.sample_id == sample.id))}
    if b is None:
        b = max(branches.values(), key=lambda br: br.idx).branch_key if branches else "branch-0"
    if a is None:
        a = (branches[b].parent_key if b in branches else None) or "branch-0"
    for key in (a, b):
        if key not in branches or not caller.reaches_branch(sample, key):
            raise HTTPException(404, f"branch {key} not found")
    restore_messages(db, store, settings, sample, required=True)
    left = db.scalars(message_query(sample, a, kind).order_by(Message.seq, Message.id)).all()
    right = db.scalars(message_query(sample, b, kind).order_by(Message.seq, Message.id)).all()
    rows = diff_rows(list(left), list(right))
    common_prefix = next((i for i, row in enumerate(rows) if row[2] != "same"), len(rows))

    fork, ops = divergence(branches, a, b, _live_ops(db, sample))
    return {
        "a": a,
        "b": b,
        "fork_revision": fork,
        "common_prefix": common_prefix,
        "rows": [
            {
                "left": message_json(left_message) if left_message else None,
                "right": message_json(right_message) if right_message else None,
                "status": status,
            }
            for left_message, right_message, status in rows
        ],
        "interventions": [intervention_json(r) for r in ops],
    }
