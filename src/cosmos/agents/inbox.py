"""What an agent does with its mentions: read its inbox, say what it is doing, reply, ack or fail.

The inbox API (`cosmos.api.agents`) and the MCP tools (`cosmos.agents.tools`) both call these, with the
agent and the caller it acts as (`service.agent_caller`). A mention moves `pending` -> `delivered` (it was
handed to the agent) -> `working` (a progress line) -> `answered`, `acked` or `failed`; `expired` when nobody
answered in time (`mentions.expire_overdue`). A finished mention cannot change again (409).

The inbox hands out every open mention, `working` ones too: a runner that stopped or crashed after its first
progress line never finished it, and its next run must see it again. Whoever reads the inbox in a loop gets
the same open mention more than once (the event stream's `Last-Event-ID` and the bridge skip repeats).

A runner shows its work as steps (`post_steps`, `cosmos.agents.steps`); a progress line is also a `note`
step. A finished mention, or one a person stopped, is 409 with its `status` (`Closed`), so a runner knows to
stop.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload

from cosmos import asks
from cosmos.agents import mentions, steps
from cosmos.agents.notify import Notification, notify
from cosmos.agents.service import (
    OPEN_STATUSES,
    AgentAuth,
    agent_json,
    person,
    record_usage,
    utcnow,
)
from cosmos.api import comments as comments_api
from cosmos.api.shapes import comment_author
from cosmos.config import Settings
from cosmos.models import Agent, AgentProgress, Comment, Mention, Run
from cosmos.scan import scan_note, scan_text

HISTORY = 10
"""Earlier comments of the thread an inbox item carries."""
HISTORY_CHARS = 2000
MAX_PROGRESS = 200
MAX_REPLY = 12_000
MAX_NOTE = 500
MAX_ID = 2**31 - 1


FEATURES = ("steps", "stop", "asks")
"""What this server offers runners beyond spec 05 (`whoami`): a runner posts steps only when it lists them."""


class Closed(HTTPException):
    """409 on a mention that is finished (or stopped): `status` is its status, sent beside `detail`."""

    def __init__(self, status: str) -> None:
        super().__init__(409, f"the mention is {status} already")
        self.status = status


# --- inbox items ----------------------------------------------------------------------------


def _anchor(target_type: str, target_id: str) -> dict[str, Any]:
    """The sample, branch and message a thread is on (None where it is not that deep, and for a thread that
    is not on a sample: a run, a study, a claim); a range of messages (`<from>-<to>`, spec 08) is `seq` to
    `seq_to`."""
    parts = target_id.split(":") if target_type in ("sample", "branch", "message", "range") else []
    low, _, high = parts[2].partition("-") if len(parts) > 2 else ("", "", "")
    return {
        "sample": int(parts[0]) if parts else None,
        "branch": parts[1] if len(parts) > 1 else None,
        "seq": int(low) if low else None,
        "seq_to": int(high) if high else None,
    }


def _from(comment: Comment) -> dict[str, Any]:
    author = comment_author(comment)
    if author["kind"] == "agent":
        return {"kind": "agent", "handle": author["handle"]}
    return {"kind": author["kind"], "login": author["login"]}


def item_json(db: Session, settings: Settings, mention: Mention) -> dict[str, Any]:
    """An inbox item: the comment that mentions the agent, its thread (with its page), the run, sample,
    branch and message it is on, who wrote it, and the thread's earlier comments. In a private ask (spec 15
    §4.11) the thread's page is the ask's, the place is what it is about, and `ask` says so (null otherwise)."""
    comment = mention.comment
    run = db.get(Run, comment.run_id) if comment.run_id is not None else None
    ask = steps.ask_of(db, comment) if comment.target_type == "ask" else None
    if ask is not None:
        url = asks.ask_url(settings, ask)
        place = asks.context_place(db, ask)
        about = {
            "id": ask.id,
            "context": {**asks.context_json(db, ask), "url": settings.public_url + ask.context_url},
        }
    else:
        url = comments_api.thread_url(settings, comment.target_type, comment.target_id)
        place = {
            "run": run.slug if run is not None else None,
            **_anchor(comment.target_type, comment.target_id),
        }
        about = None
    earlier = list(
        db.scalars(
            select(Comment)
            .where(
                Comment.project_id == comment.project_id,
                Comment.target_type == comment.target_type,
                Comment.target_id == comment.target_id,
                Comment.deleted_at.is_(None),
                Comment.id < comment.id,
            )
            .options(*comments_api.AUTHORS)
            .order_by(Comment.id.desc())
            .limit(HISTORY)
        )
    )
    return {
        "id": mention.id,
        "status": mention.status,
        "depth": mention.depth,
        "created_at": mention.created_at,
        "comment": {
            "id": comment.id,
            "body": comment.body,
            "author": comment_author(comment),
            "created_at": comment.created_at,
            "mentions": comment.mentions or [],
        },
        "thread": {
            "target_type": comment.target_type,
            "target_id": comment.target_id,
            "url": url,
            "project": mention.agent.project.slug,
        },
        **place,
        "ask": about,
        "from": _from(comment),
        "history": [
            {
                "id": c.id,
                "author": comment_author(c),
                "body": c.body[:HISTORY_CHARS],
                "truncated": len(c.body) > HISTORY_CHARS,
                "created_at": c.created_at,
            }
            for c in reversed(earlier)
        ],
    }


def gone(db: Session, mention: Mention) -> str | None:
    """Why a mention can no longer be answered although nobody did: its comment or its run was deleted."""
    comment = mention.comment
    if comment.deleted_at is not None:
        return "the comment was deleted"
    run = db.get(Run, comment.run_id) if comment.run_id is not None else None
    if run is not None and run.deleted_at is not None:
        return "the run was deleted"
    return None


def take(
    db: Session, settings: Settings, agent: Agent, *, after: int | None = None, limit: int = 50
) -> list[dict[str, Any]]:
    """The agent's open mentions, oldest first (after the mention id `after`); pending ones are marked
    delivered (commits). Overdue ones expire first; those whose comment or run is gone are dropped; those on
    a live run agents do not see yet wait (`mentions.held_run`)."""
    mentions.expire_overdue(db, settings, agent.id)
    items: list[dict[str, Any]] = []
    now = utcnow()
    cursor = after
    while len(items) < limit:
        # a page at a time: the mentions that wait or are gone must not use up the limit
        query = (
            select(Mention)
            .where(Mention.agent_id == agent.id, Mention.status.in_(OPEN_STATUSES))
            .options(joinedload(Mention.comment), joinedload(Mention.agent))
            .order_by(Mention.id)
            .limit(limit - len(items))
            .with_for_update(of=Mention, skip_locked=True)
        )
        if cursor is not None:
            query = query.where(Mention.id > cursor)
        page = db.scalars(query).all()
        if not page:
            break
        cursor = page[-1].id
        for mention in page:
            if (why := gone(db, mention)) is not None:
                steps.close(db, mention, "expired", f"not answered: {why}")
                continue
            if mentions.held_run(db, mention.comment) is not None:
                continue  # on a live run agents do not see yet: handed out once it is ready (R15)
            items.append(item_json(db, settings, mention))
            mention.attempts += 1
            if mention.status == "pending":
                mention.status, mention.delivered_at = "delivered", now
                items[-1]["status"] = "delivered"
                db.flush()
                steps.emit_status(db, mention)
    db.commit()
    return items


# --- transitions ----------------------------------------------------------------------------


def open_mention(db: Session, agent: Agent, mention_id: int) -> Mention:
    """The agent's own mention, locked and read again; 404 for anyone else's, 409 once it is finished.

    Read again: the hosted runner's session holds the mention from before its model call (sessions keep their
    rows across commits), and a mention answered, expired or released meanwhile (its agent disabled, another
    worker answering it) must not be answered a second time."""
    mention = None
    if 0 < mention_id <= MAX_ID:  # a larger number is no row's id, and the database refuses to look for it
        mention = db.get(Mention, mention_id, with_for_update=True, populate_existing=True)
    if mention is None or mention.agent_id != agent.id:
        raise HTTPException(404, "mention not found")
    if mention.status not in OPEN_STATUSES:
        raise Closed(mention.status)
    return mention


def progress(db: Session, agent: Agent, mention_id: int, text: str) -> dict[str, Any]:
    """Show `text` (one line, at most 200 characters) under the mention; it is now `working`. Commits."""
    whole = " ".join(text.split())
    line = whole[:MAX_PROGRESS]
    if not line:
        raise HTTPException(422, "text: a progress line cannot be empty")
    if (label := scan_text(whole)) is not None:  # before the cut, which could leave all but the end of one
        raise HTTPException(422, f"progress refused: it looked like it contained a secret (pattern {label})")
    mention = open_mention(db, agent, mention_id)
    now = utcnow()
    was = mention.status
    mention.status = "working"
    mention.delivered_at = mention.delivered_at or now
    db.execute(
        insert(AgentProgress)
        .values(mention_id=mention.id, text=line, updated_at=now)
        .on_conflict_do_update(index_elements=["mention_id"], set_={"text": line, "updated_at": now})
    )
    steps.note(db, mention, line)  # old runners' lines show in the trace too
    if was != "working":
        steps.emit_status(db, mention)
    db.commit()
    return {"id": mention.id, "status": mention.status, "progress": line, "note": mention.note}


def reply(
    db: Session,
    settings: Settings,
    auth: AgentAuth,
    mention_id: int,
    body: str,
    *,
    model_label: str | None = None,
    via: str | None = None,
    usage: dict[str, int] | None = None,
    record: bool = True,
) -> dict[str, Any]:
    """Post the agent's answer in the mention's thread (`parent_id` = the mention's comment), mark the
    mention `answered` and tell its writer. Returns the comment.

    `usage` (`{input_tokens, output_tokens}`) becomes the mention's totals (else the sum of its steps'), and
    with `record` it is added to the agent's use today (the hosted runner records each model call itself).

    A reply that looks like it holds a secret, in its body or in the model label or `via` shown with it, is
    refused (422) and fails the mention, naming the pattern only. A reply that cannot be posted at all (the
    thread is gone, or at its agent-comment cap: 429) fails it too, with the reason.
    """
    agent = auth.agent
    text = body.strip()
    if not text:
        raise HTTPException(422, "body: a reply cannot be empty")
    if len(text) > MAX_REPLY:
        raise HTTPException(422, f"body: a reply is at most {MAX_REPLY} characters")
    label_text = (model_label or "").strip()[:100]
    via = (via or "").strip()[:60] or None
    if any("\x00" in value for value in (text, label_text, via or "")):  # refused, the mention stays open
        raise HTTPException(400, "holds a NUL character")
    mention = open_mention(db, agent, mention_id)
    for value in (text, label_text, via or ""):
        if (label := scan_text(value)) is not None:
            return _fail_and_raise(
                db, mention, 422, f"reply refused: it looked like it contained a secret (pattern {label})"
            )
    comment = db.get(Comment, mention.comment_id, populate_existing=True)  # deleted meanwhile?
    if comment is None or comment.deleted_at is not None:
        return _fail_and_raise(db, mention, 409, "not answered: the comment was deleted")
    if label_text:  # shown on this reply already
        agent.model_label = label_text
    try:
        posted = comments_api.add_comment(
            db,
            auth.caller,
            comment.target_type,
            comment.target_id,
            text,
            settings=settings,
            via=via,
            agent=agent,
            parent_id=comment.id,
            answering_depth=mention.depth,
            answering=mention,
            commit=False,
            ask=steps.ask_of(db, comment) if comment.target_type == "ask" else None,
        )
    except HTTPException as exc:  # the thread is gone (404), or full of agent comments (429), ...
        db.rollback()
        mention = open_mention(db, agent, mention_id)
        return _fail_and_raise(db, mention, exc.status_code, f"couldn't post: {exc.detail}")
    mention.answered_comment_id = posted["id"]
    steps.close(db, mention, "answered", usage=usage)
    counted = usage if usage is not None and record else {}
    record_usage(
        db,
        agent.id,
        replies=1,
        input_tokens=counted.get("input_tokens") or 0,
        output_tokens=counted.get("output_tokens") or 0,
    )
    if comment.author_id is not None:
        ask = steps.ask_of(db, comment) if comment.target_type == "ask" else None
        if ask is not None:  # a private question: only its asker hears of the answer, at the ask's page
            where, url = "your private question", asks.ask_url(settings, ask)
        else:
            where = "you on " + comments_api.thread_label(comment.target_type, comment.target_id)
            url = comments_api.thread_url(settings, comment.target_type, comment.target_id)
        notify(
            db,
            Notification(
                kind="agent_reply",
                user_id=comment.author_id,
                project_id=comment.project_id,
                comment_id=posted["id"],
                actor={"kind": "agent", "handle": agent.handle, "owner": agent.owner.login},
                text=f"@{agent.handle} answered {where}",
                url=url,
                extra={
                    "mention_id": mention.id,
                    "target_type": comment.target_type,
                    "target_id": comment.target_id,
                },
            ),
        )
    db.commit()
    return posted


def _fail_and_raise(db: Session, mention: Mention, status: int, note: str) -> Any:
    steps.close(db, mention, "failed", note[:MAX_NOTE])
    db.commit()
    raise HTTPException(status, note)


def finish(db: Session, agent: Agent, mention_id: int, status: str, note: str | None) -> dict[str, Any]:
    """`acked` (done without a reply, e.g. "not for me") or `failed` ("couldn't answer: <note>"). Commits."""
    whole = " ".join((note or "").split())
    text = whole[:MAX_NOTE] or None
    if status == "failed" and not text:
        raise HTTPException(422, "note: say why the mention could not be answered")
    if text is not None and (label := scan_note(whole)) is not None:  # may quote a refusal's "(pattern X)"
        raise HTTPException(422, f"note refused: it looked like it contained a secret (pattern {label})")
    mention = open_mention(db, agent, mention_id)
    steps.close(db, mention, status, text)
    db.commit()
    return {"id": mention.id, "status": mention.status, "note": mention.note}


def post_steps(db: Session, agent: Agent, mention_id: int, posted: list[steps.StepIn]) -> dict[str, Any]:
    """A runner's steps on its open mention (spec 15 §4.3): appended, or updated by key, so a retried request
    changes nothing. 422 for a label that looks like a secret (nothing is stored) or past 200 steps, 429 over
    5 requests a second. Commits; returns `{mention: MentionState}`."""
    checked = steps.check(posted)
    mention = open_mention(db, agent, mention_id)
    steps.limit_rate(mention.id)  # its own mention's rate: another agent's requests never count towards it
    was = mention.status
    steps.upsert(db, mention, checked)
    if was != "working":
        steps.emit_status(db, mention)
    db.commit()
    return {"mention": state(db, mention)}


def state(db: Session, mention: Mention) -> dict[str, Any]:
    """The mention's `MentionState`, as its agent sees it."""
    found = mentions.mention_states(db, [mention.comment_id])[mention.comment_id]
    return next(s for s in found if s["id"] == mention.id)


def whoami(db: Session, settings: Settings, auth: AgentAuth) -> dict[str, Any]:
    """The agent, its project and its owner, where to reach cosmos, and the MCP tools its token may call
    (a runner keeps a template's `<!-- if tool:X -->` blocks by them)."""
    from cosmos.mcp.registry import AGENT, available  # cosmos.mcp imports this module's tools
    from cosmos.oauth import COMMENT, READ

    agent = auth.agent
    return {
        "agent": agent_json(db, settings, agent),
        "project": {
            "slug": agent.project.slug,
            "name": agent.project.name,
            "url": settings.project_url(agent.project.slug),
        },
        "owner": person(agent.owner),
        "mcp_url": settings.mcp_url if settings.mcp else None,
        "inbox_url": f"{settings.public_url}/api/agent/inbox",
        "tools": [t.name for t in available({READ, COMMENT, AGENT})],
        "features": list(FEATURES),
    }


def release(db: Session, agent: Agent, how: str = "disabled") -> int:
    """Expire the open mentions of an agent that was just disabled, or `how` ("deleted") (flushes); returns
    how many."""
    rows = list(
        db.scalars(
            select(Mention)
            .where(Mention.agent_id == agent.id, Mention.status.in_(OPEN_STATUSES))
            .order_by(Mention.id)
            .with_for_update()
        )
    )
    for mention in rows:
        steps.close(db, mention, "expired", f"@{agent.handle} was {how}")
    return len(rows)
