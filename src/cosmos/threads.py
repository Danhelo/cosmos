"""Threads (spec 15 §4.1): all comments on one target are its thread, open until someone resolves it.

A thread's state lives in `thread_states` from the first time it is resolved; `thread_marks` records each
resolve and reopen (who, when, and the comment that reopened it). Any new comment in a resolved thread reopens
it ("Reopened by a reply"). Lists of threads come from here, in the server's order (§4.1 "Order"), with the
veil applied (§4.12): a thread bound to a study a member has not seen (its own thread, its documents' block
threads, and the threads of claims they have not answered) is left out of every list and is 404 by target.

The live streams of kinds `thread` and `project` are registered here; `emit_thread` writes them in the
caller's transaction.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from urllib.parse import urlencode, urlsplit, urlunsplit

from fastapi import HTTPException
from sqlalchemy import Text, cast, func, select, tuple_
from sqlalchemy.orm import Session

from cosmos import live
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import (
    Agent,
    Comment,
    LiveStream,
    Mention,
    Message,
    Project,
    Run,
    Study,
    ThreadMark,
    ThreadState,
    User,
)
from cosmos.projects import Caller
from cosmos.studies import answered_idx, has_seen

SAMPLE_PARTS = ("branch", "message", "range")
"""Target types whose ids start with `<sample id>:`."""
SAMPLE_TARGETS = ("sample", *SAMPLE_PARTS)
STUDY_BOUND = ("study", "claim", "block")
"""Target types whose comments carry a `study_id` (a block only on a study's document)."""
OPEN_MENTIONS = ("pending", "delivered", "working")
MAX_PAGE_THREADS = 500
"""A page scope lists at most this many threads (the newest by `last_at`), with `truncated` past that."""
FIRST_CHARS = 280
PARTICIPANTS = 5


# --- the veil -------------------------------------------------------------------------------


def viewer_id(caller: Caller) -> int | None:
    """The member the veil applies to: None for a share link (never veiled)."""
    return caller.user.id if caller.user is not None and caller.share is None else None


def claim_idx(target_id: str) -> int | None:
    _, _, idx = target_id.rpartition(":")
    return int(idx) if idx.isascii() and idx.isdigit() else None


def veiled(db: Session, user_id: int | None, target_type: str, target_id: str, study: Study | None) -> bool:
    """Whether a study-bound thread is veiled for the user (spec 15 §4.12, spec 17's rule): the study's own
    thread and its documents' block threads until they have seen it, a claim's thread until they have seen it
    or answered that claim (spec 17's `veiled_idx`, and a thread whose claim is gone)."""
    if study is None or user_id is None or has_seen(db, user_id, study):
        return False
    # an idx that is no claim's any more (a newer audit dropped it) is in nobody's answers: veiled until seen
    return target_type != "claim" or claim_idx(target_id) not in answered_idx(db, user_id, study)


class Veil:
    """`veiled` for many threads of one viewer, computing each study's state once."""

    def __init__(self, db: Session, user_id: int | None) -> None:
        self.db, self.user_id = db, user_id
        self._seen: dict[int, bool] = {}
        self._answered: dict[int, set[int]] = {}

    def _state(self, study_id: int) -> None:
        if study_id in self._seen:
            return
        study = self.db.get(Study, study_id)
        assert self.user_id is not None
        if study is None:
            self._seen[study_id], self._answered[study_id] = True, set()
            return
        self._seen[study_id] = has_seen(self.db, self.user_id, study)
        self._answered[study_id] = (
            set() if self._seen[study_id] else answered_idx(self.db, self.user_id, study)
        )

    def hides(self, target_type: str, target_id: str, study_id: int | None) -> bool:
        if study_id is None or self.user_id is None:
            return False
        self._state(study_id)
        if self._seen[study_id]:
            return False
        return target_type != "claim" or claim_idx(target_id) not in self._answered[study_id]


# --- links ----------------------------------------------------------------------------------


def with_thread(url: str, target_type: str, target_id: str) -> str:
    """A thread page's URL with `panel=threads&thread=<target_type>:<target_id>` before its fragment, so a
    link from a notification opens the thread."""
    parts = urlsplit(url)
    extra = urlencode({"panel": "threads", "thread": f"{target_type}:{target_id}"})
    query = f"{parts.query}&{extra}" if parts.query else extra
    return urlunsplit(parts._replace(query=query))


# --- state ----------------------------------------------------------------------------------


def state_of(db: Session, project_id: int, target_type: str, target_id: str) -> ThreadState | None:
    return db.scalar(
        select(ThreadState).where(
            ThreadState.project_id == project_id,
            ThreadState.target_type == target_type,
            ThreadState.target_id == target_id,
        )
    )


def states(db: Session, keys: Iterable[tuple[int, str, str]]) -> dict[tuple[int, str, str], ThreadState]:
    """The state rows of the threads `(project_id, target_type, target_id)` that have one."""
    keys = list(keys)
    if not keys:
        return {}
    rows = db.scalars(
        select(ThreadState).where(
            tuple_(ThreadState.project_id, cast(ThreadState.target_type, Text), ThreadState.target_id).in_(
                keys
            )
        )
    )
    return {(r.project_id, r.target_type, r.target_id): r for r in rows}


def _login(db: Session, user_id: int | None) -> dict[str, str] | None:
    user = db.get(User, user_id) if user_id is not None else None
    return {"login": user.login} if user is not None else None


def state_json(db: Session, project_id: int, target_type: str, target_id: str) -> dict[str, Any]:
    """`ThreadState`: the thread's status and its marks, oldest first."""
    state = state_of(db, project_id, target_type, target_id)
    marks = db.scalars(
        select(ThreadMark)
        .where(
            ThreadMark.project_id == project_id,
            ThreadMark.target_type == target_type,
            ThreadMark.target_id == target_id,
        )
        .order_by(ThreadMark.created_at, ThreadMark.id)
    )
    return {
        "target_type": target_type,
        "target_id": target_id,
        "status": state.status if state is not None else "open",
        "resolved_at": state.resolved_at if state is not None and state.status == "resolved" else None,
        "resolved_by": _login(db, state.resolved_by_id)
        if state is not None and state.status == "resolved"
        else None,
        "marks": [
            {"action": m.action, "by": _login(db, m.user_id), "comment_id": m.comment_id, "at": m.created_at}
            for m in marks
        ],
    }


def set_status(
    db: Session,
    project_id: int,
    target_type: str,
    target_id: str,
    status: str,
    *,
    user_id: int | None,
    comment_id: int | None = None,
) -> bool:
    """Resolve or reopen a thread, with its mark; nothing when it is in that state already. Returns whether it
    changed. Flushes; the caller commits."""
    state = state_of(db, project_id, target_type, target_id)
    if (state.status if state is not None else "open") == status:
        return False
    now = utcnow()
    if state is None:
        state = ThreadState(project_id=project_id, target_type=target_type, target_id=target_id)
        db.add(state)
    state.status = status
    state.updated_at = now
    if status == "resolved":
        state.resolved_at, state.resolved_by_id = now, user_id
    db.add(
        ThreadMark(
            project_id=project_id,
            target_type=target_type,
            target_id=target_id,
            action="resolved" if status == "resolved" else "reopened",
            user_id=user_id,
            comment_id=comment_id,
            created_at=now,
        )
    )
    db.flush()
    return True


def reopen_by_reply(db: Session, comment: Comment) -> bool:
    """A new comment in a resolved thread reopens it, marked with the comment (spec 15 §2.5)."""
    return set_status(
        db,
        comment.project_id,
        comment.target_type,
        comment.target_id,
        "open",
        user_id=comment.author_id,
        comment_id=comment.id,
    )


def status_of(db: Session, comments: Sequence[Comment]) -> dict[tuple[str, str], str]:
    """The status of each comment's thread, by `(target_type, target_id)`."""
    found = states(db, {(c.project_id, c.target_type, c.target_id) for c in comments})
    return {(tt, tid): row.status for (_, tt, tid), row in found.items()}


# --- the live streams -----------------------------------------------------------------------


def _thread_readable(db: Session, caller: Caller, stream: LiveStream) -> bool:
    from cosmos.api.comments import resolve_target

    target_type, _, target_id = stream.key.partition(":")
    if target_type not in (*SAMPLE_TARGETS, "run", "study", "claim", "block") or not target_id:
        return False
    try:
        target = resolve_target(db, target_type, target_id, caller)
    except HTTPException:
        return False
    owner = target.run or target.study
    return owner is not None and owner.project_id == stream.project_id


def _project_readable(db: Session, caller: Caller, stream: LiveStream) -> bool:
    return caller.share is None and caller.can(stream.project_id)


live.register_kind("thread", readable=_thread_readable)
live.register_kind("project", readable=_project_readable)


def thread_scope(
    project_id: int, target_type: str, target_id: str, run_id: int | None, study_id: int | None
) -> live.Scope:
    sample = target_id.split(":", 1)[0] if target_type in SAMPLE_TARGETS else ""
    return live.Scope(
        project_id,
        run_id=run_id,
        sample_id=int(sample) if sample.isascii() and sample.isdigit() else None,
        study_id=study_id,
    )


def emit_thread(
    db: Session,
    project_id: int,
    target_type: str,
    target_id: str,
    events: list[dict[str, Any]],
    *,
    run_id: int | None,
    study_id: int | None,
) -> None:
    """Write `events` to the thread's stream and say on the project's stream that the thread moved (without
    its ids for a study-bound thread, whose stream reaches only those who have seen the study)."""
    scope = thread_scope(project_id, target_type, target_id, run_id, study_id)
    live.emit(db, "thread", f"{target_type}:{target_id}", events, scope=scope)
    moved = (
        {"type": "thread"}
        if study_id is not None
        else {"type": "thread", "target_type": target_type, "target_id": target_id}
    )
    live.emit(db, "project", str(project_id), [moved], scope=live.Scope(project_id))


def emit_comment(db: Session, comment: Comment, action: str, *, reopened: bool = False) -> None:
    """A comment posted, edited, deleted or moved, and the reopen a new one caused. An ask's comments have
    their own stream (spec 15 §4.11)."""
    if comment.target_type == "ask":
        return
    events: list[dict[str, Any]] = [{"type": "comment", "id": comment.id, "action": action}]
    if reopened:
        events.append({"type": "state", "status": "open"})
    emit_thread(
        db,
        comment.project_id,
        comment.target_type,
        comment.target_id,
        events,
        run_id=comment.run_id,
        study_id=comment.study_id,
    )


# --- lists ----------------------------------------------------------------------------------


@dataclass
class Row:
    """One thread of a list, before it is shaped."""

    project_id: int
    target_type: str
    target_id: str
    comments: int
    last_at: datetime
    first_id: int
    run_id: int | None
    study_id: int | None
    state: ThreadState | None = None
    live: list[dict[str, Any]] = field(default_factory=list)
    mentions_me: bool = False
    place: tuple[Any, ...] = ()
    block: str | None = None

    @property
    def status(self) -> str:
        return self.state.status if self.state is not None else "open"


def _rows(db: Session, where: Sequence[Any], *, live_runs_only: bool) -> list[Row]:
    query = (
        select(
            Comment.project_id,
            Comment.target_type,
            Comment.target_id,
            func.count(),
            func.max(Comment.created_at),
            func.min(Comment.id),
            func.max(Comment.run_id),
            func.max(Comment.study_id),
        )
        .where(Comment.deleted_at.is_(None), Comment.target_type != "ask", *where)
        .group_by(Comment.project_id, Comment.target_type, Comment.target_id)
    )
    if live_runs_only:
        query = query.outerjoin(Run, Run.id == Comment.run_id).where(Run.deleted_at.is_(None))
    return [Row(*row) for row in db.execute(query)]


def _place(row: Row, places: dict[str, tuple[str | None, int]]) -> tuple[Any, ...]:
    """Where a thread sits on its page: run; sample; per branch its own thread, then its messages and ranges
    by first seq; study; claims by idx; blocks by document, then by place, orphans last."""
    tt, tid = row.target_type, row.target_id
    parts = tid.split(":")
    if tt == "run":
        return (0,)
    if tt == "sample":
        return (1, int(parts[0]))
    if tt in SAMPLE_PARTS:
        seq = -1
        if tt != "branch" and len(parts) > 2:
            low = parts[2].partition("-")[0]
            seq = int(low) if low.isdigit() else -1
        return (2, int(parts[0]) if parts[0].isdigit() else 0, parts[1] if len(parts) > 1 else "", seq)
    if tt == "study":
        return (3,)
    if tt == "claim":
        return (4, claim_idx(tid) or 0)
    if tt == "block":
        doc = tid.rpartition("#")[0]
        anchor, order = places.get(tid, (None, 0))
        return (5, doc, anchor is None, order)
    return (6,)


def _blocks(
    db: Session, rows: list[Row]
) -> tuple[dict[str, tuple[str | None, int]], dict[str, tuple[str, str]]]:
    """Each block thread's anchor now and place in its document (spec 16's `place_blocks`), and its URL and
    label (`block_label`), asked document by document: a session keeps only so many blocks, so a list whose
    threads interleave several large documents would read one again for each label asked out of turn. No block
    threads exist until spec 16's resolver is in."""
    blocks = [r.target_id for r in rows if r.target_type == "block"]
    if not blocks:
        return {}, {}
    from cosmos.reports import block_label, place_blocks  # spec 16 (16-E)

    by_doc: dict[str, list[str]] = {}
    for target_id in dict.fromkeys(blocks):
        by_doc.setdefault(target_id.rpartition("#")[0], []).append(target_id)
    places: dict[str, tuple[str | None, int]] = {}
    labels: dict[str, tuple[str, str]] = {}
    for doc, ids in by_doc.items():
        places.update(place_blocks(db, doc, ids))
        for target_id in ids:
            labels[target_id] = block_label(db, target_id)
    return places, labels


def _anchors(db: Session, rows: list[Row]) -> dict[tuple[int, str, int], tuple[str | None, int | None]]:
    """The author and revision of the first message of each message and range thread, where it is stored."""
    wanted = set()
    for row in rows:
        parts = row.target_id.split(":")
        if row.target_type in ("message", "range") and len(parts) == 3 and parts[0].isdigit():
            low = parts[2].partition("-")[0]
            if low.isdigit():
                wanted.add((int(parts[0]), parts[1], int(low)))
    if not wanted:
        return {}
    found = db.execute(
        select(Message.sample_fk, Message.branch_key, Message.seq, Message.author, Message.revision)
        .where(tuple_(Message.sample_fk, Message.branch_key, Message.seq).in_(list(wanted)))
        .order_by(Message.id)
    )
    anchors: dict[tuple[int, str, int], tuple[str | None, int | None]] = {}
    for sample, branch, seq, author, revision in found:
        anchors.setdefault((sample, branch, seq), (author or None, revision))
    return anchors


def _anchor(
    row: Row,
    study_slug: str | None,
    anchors: dict[tuple[int, str, int], tuple[str | None, int | None]],
    first: Comment | None,
) -> dict[str, Any] | None:
    tt, parts = row.target_type, row.target_id.split(":")
    if tt in SAMPLE_TARGETS:
        branch = parts[1] if len(parts) > 1 else None
        seq = seq_to = None
        if tt in ("message", "range") and len(parts) > 2:
            low, _, high = parts[2].partition("-")
            seq = int(low) if low.isdigit() else None
            seq_to = int(high) if high.isdigit() else seq
        sample = int(parts[0]) if parts[0].isdigit() else None
        author, revision = anchors.get((sample or 0, branch or "", seq or 0), (None, None))
        return {
            "sample": sample,
            "branch": branch,
            "seq": seq,
            "seq_to": seq_to,
            "author": author,
            "revision": revision,
        }
    if tt in ("study", "claim"):
        return {"study": study_slug, "claim": claim_idx(row.target_id) if tt == "claim" else None}
    if tt == "block":
        return first.anchor if first is not None else None
    return None


def _order_page(rows: list[Row]) -> list[Row]:
    return sorted(
        rows,
        key=lambda r: (
            not r.live,
            not r.mentions_me,
            r.place,
            -r.last_at.timestamp(),
            (r.target_type, r.target_id),
        ),
    )


def _order_project(rows: list[Row]) -> list[Row]:
    return sorted(rows, key=lambda r: (-r.last_at.timestamp(), (r.target_type, r.target_id)))


def list_threads(
    db: Session,
    settings: Settings,
    caller: Caller,
    where: Sequence[Any],
    *,
    status: str = "open",
    project_scope: bool = False,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    """`{items: [ThreadSummary], total, counts, truncated}` of the threads whose comments match `where` (the
    scope), veiled threads left out, in the server's order (spec 15 §4.1)."""
    from cosmos.api.comments import AUTHORS, thread_label, thread_url
    from cosmos.api.shapes import comment_author

    me = viewer_id(caller)
    veil = Veil(db, me)
    rows = [
        r
        for r in _rows(db, where, live_runs_only=project_scope)
        if not veil.hides(r.target_type, r.target_id, r.study_id)
    ]
    found = states(db, {(r.project_id, r.target_type, r.target_id) for r in rows})
    for row in rows:
        row.state = found.get((row.project_id, row.target_type, row.target_id))
    counts = {
        "open": sum(r.status == "open" for r in rows),
        "resolved": sum(r.status == "resolved" for r in rows),
    }
    if status != "all":
        rows = [r for r in rows if r.status == status]
    total, truncated = len(rows), False
    if project_scope:
        rows = _order_project(rows)[offset : offset + limit]
    elif len(rows) > MAX_PAGE_THREADS:
        rows, truncated = _order_project(rows)[:MAX_PAGE_THREADS], True

    keys = [(r.target_type, r.target_id) for r in rows]
    comments: list[Comment] = []
    if keys:
        comments = list(
            db.scalars(
                select(Comment)
                .where(
                    Comment.deleted_at.is_(None),
                    Comment.project_id.in_({r.project_id for r in rows}),
                    tuple_(cast(Comment.target_type, Text), Comment.target_id).in_(keys),
                )
                .options(*AUTHORS)
                .order_by(Comment.created_at, Comment.id)
            )
        )
    by_thread: dict[tuple[int, str, str], list[Comment]] = {}
    for comment in comments:
        by_thread.setdefault((comment.project_id, comment.target_type, comment.target_id), []).append(comment)
    open_mentions: dict[int, list[tuple[Mention, Agent]]] = {}
    if comments:
        for mention, agent in db.execute(
            select(Mention, Agent)
            .join(Agent, Agent.id == Mention.agent_id)
            .where(Mention.comment_id.in_([c.id for c in comments]), Mention.status.in_(OPEN_MENTIONS))
            .order_by(Mention.id)
        ):
            open_mentions.setdefault(mention.comment_id, []).append((mention, agent))

    places, block_labels = _blocks(db, rows)
    anchors = _anchors(db, rows)
    projects = dict(
        db.execute(select(Project.id, Project.slug).where(Project.id.in_({r.project_id for r in rows}))).all()
    )
    run_slugs = dict(
        db.execute(select(Run.id, Run.slug).where(Run.id.in_({r.run_id for r in rows if r.run_id}))).all()
    )
    studies = {
        s.id: s
        for s in db.scalars(select(Study).where(Study.id.in_({r.study_id for r in rows if r.study_id})))
    }
    shaped: list[tuple[Row, dict[str, Any]]] = []
    for row in rows:
        thread = by_thread.get((row.project_id, row.target_type, row.target_id), [])
        first = next((c for c in thread if c.id == row.first_id), thread[0] if thread else None)
        row.live = [
            {"mention_id": m.id, "handle": a.handle, "display_name": a.display_name, "status": m.status}
            for c in thread
            for m, a in open_mentions.get(c.id, [])
        ]
        if me is not None:
            mine = max((c.created_at for c in thread if c.author_id == me), default=None)
            mentioned = max(
                (
                    c.created_at
                    for c in thread
                    if any(
                        isinstance(m, dict) and m.get("kind") == "user" and m.get("id") == me
                        for m in c.mentions or []
                    )
                ),
                default=None,
            )
            row.mentions_me = mentioned is not None and (mine is None or mentioned > mine)
        row.place = _place(row, places)
        if row.target_type == "block":
            row.block = places.get(row.target_id, (None, 0))[0]
        study = studies.get(row.study_id) if row.study_id else None
        participants: list[dict[str, Any]] = []
        seen: set[tuple[str, Any]] = set()
        for comment in reversed(thread):
            author = comment_author(comment)
            who = (author["kind"], author.get("handle") or author.get("login"))
            if who in seen:
                continue
            seen.add(who)
            participants.append(author)
            if len(participants) == PARTICIPANTS:
                break
        if row.target_type == "block":
            url, label = block_labels[row.target_id]
        else:
            url = thread_url(settings, row.target_type, row.target_id)
            label = thread_label(row.target_type, row.target_id, study=study)
        resolved = row.status == "resolved" and row.state is not None
        shaped.append(
            (
                row,
                {
                    "target_type": row.target_type,
                    "target_id": row.target_id,
                    "url": url,
                    "label": label,
                    "project": projects.get(row.project_id),
                    "run_slug": run_slugs.get(row.run_id) if row.run_id else None,
                    "sample_id": int(row.target_id.split(":")[0])
                    if row.target_type in SAMPLE_TARGETS and row.target_id.split(":")[0].isdigit()
                    else None,
                    "study_slug": study.slug if study is not None else None,
                    "anchor": _anchor(row, study.slug if study is not None else None, anchors, first),
                    "status": row.status,
                    "resolved_at": row.state.resolved_at if resolved and row.state else None,
                    "resolved_by": _login(db, row.state.resolved_by_id) if resolved and row.state else None,
                    "comments": len(thread),
                    "first": {
                        "id": first.id,
                        "author": comment_author(first),
                        "body": first.body[:FIRST_CHARS],
                        "created_at": first.created_at,
                    }
                    if first is not None
                    else None,
                    "last_at": row.last_at,
                    "participants": participants,
                    "live": row.live,
                    "mentions_me": row.mentions_me,
                    "block": row.block,
                },
            )
        )
    if not project_scope:
        order = {id(r): i for i, r in enumerate(_order_page([r for r, _ in shaped]))}
        shaped.sort(key=lambda pair: order[id(pair[0])])
    return {"items": [s for _, s in shaped], "total": total, "counts": counts, "truncated": truncated}
