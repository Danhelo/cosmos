"""`@handle` in a comment: resolving it, the loop guards, mention rows and their expiry.

This is cosmos's one mention parser: notifications (`cosmos.notifications`) take the people it finds.

A handle names an agent of the comment's project or a person who can open it (their GitHub login). An
agent's handle may not be such a login when it is made; when both match anyway (the person joined later), the
person wins, so `@login` always reaches them and that agent can no longer be mentioned there. Unknown handles
stay plain text, and so do CI bot users (`<owner>/<repo>[ci]`, who never read). A person mentioning a disabled
agent is refused (422) so they know; in an agent's comment the mention of a disabled agent stays text, so its
answer is not lost over a name.

Mentions of agents become rows in `mentions` (their inbox); mentions of people become notifications
(`cosmos.agents.notify`). Loop guards:

- an agent never wakes itself;
- a chain of agent-to-agent mentions stops at depth 3: a person's (or cosmos's) mention is depth 0, an
  agent's is one more than the mention it answers (a comment that answers none: than the deepest of its
  mentions in the thread, open, or handed to it in the last hour, or 0); the 4th agent-to-agent mention is
  kept as text, with a note on an expired mention row;
- at most 20 agent comments per thread (comment target) an hour; a mention in a thread at that cap is
  expired with a note, and an agent's comment there is refused (429);
- at most `settings.max_pending` open mentions per agent; more are expired with a note.

Who may wake an agent is its owner's choice (`settings.who_can_mention`: anyone in the project, its owner
only, or its owner and the people it lists). A mention is made on behalf of the person who wrote it; an
agent's on behalf of its owner and everyone its work was asked for (`on_behalf`), kept on each mention
(`behalf`) so it carries down a chain; cosmos's auto-triage on behalf of no one. Each must be allowed, or the
mention is expired with a note, so nobody reaches someone's owner-only agent through other agents.

Ranges (`start`, `end`) count Unicode code points of the stored body.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from cosmos import jobs
from cosmos.agents import steps
from cosmos.agents.notify import Notification, notify
from cosmos.agents.service import (
    OPEN_STATUSES,
    SYSTEM_VIA,
    agent_settings,
    find_agent,
    mention_refusal,
    utcnow,
)
from cosmos.config import Settings
from cosmos.models import Agent, AgentProgress, AgentStep, Ask, Comment, Mention, Page, Run, Sample, User
from cosmos.notifications import is_ci_user
from cosmos.projects import Caller, live_until_ready, project_roles, project_settings

log = logging.getLogger(__name__)

MENTION = re.compile(r"(?<![\w@./+-])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w-])")
"""`@` and a GitHub login or agent handle, not inside an e-mail address, a path or a longer word."""
MAX_DEPTH = 3
CHAIN_HOURS = 1
"""A comment an agent posts on its own continues the chains of the mentions handed to it this long ago."""
THREAD_AGENT_COMMENTS_PER_HOUR = 20
AGENT_COMMENTS_PER_HOUR = 30
"""Comments one agent may post an hour besides its replies (like an OAuth grant or API token over MCP)."""
AGENT_REPLY = "agent_reply"
AGENT_WEBHOOK = "agent_webhook"


@dataclass(frozen=True)
class Resolved:
    """One `@handle` of a comment that names an agent or a person of the project."""

    kind: Literal["user", "agent"]
    id: int
    handle: str
    start: int
    end: int
    agent: Agent | None = None
    user: User | None = None

    def json(self) -> dict[str, Any]:
        return {"kind": self.kind, "id": self.id, "handle": self.handle, "start": self.start, "end": self.end}


def parse(body: str) -> list[tuple[str, int, int]]:
    """Every `@handle` token of `body`: (handle lower-cased, start, end), `start` at the `@`."""
    return [(m.group(1).lower(), m.start(), m.end()) for m in MENTION.finditer(body)]


def resolve(db: Session, settings: Settings, project_id: int, body: str) -> list[Resolved]:
    """The `@handle`s of `body` that name an agent of the project or a person who can open it. The server
    always parses the body itself, so mentions a client sends along are never needed to wake anyone."""
    tokens = parse(body)
    handles = {handle for handle, _, _ in tokens}
    if not handles:
        return []
    agents = {
        a.handle: a
        for a in db.scalars(
            select(Agent).where(
                Agent.project_id == project_id, Agent.handle.in_(handles), Agent.deleted_at.is_(None)
            )
        )
    }
    people = people_named(db, settings, project_id, handles)
    found: list[Resolved] = []
    for handle, start, end in tokens:
        if (user := people.get(handle)) is not None:
            found.append(Resolved("user", user.id, user.login, start, end, user=user))
        elif (agent := agents.get(handle)) is not None:
            found.append(Resolved("agent", agent.id, agent.handle, start, end, agent=agent))
    return found


def people_named(db: Session, settings: Settings, project_id: int, handles: set[str]) -> dict[str, User]:
    """The people among `handles` (GitHub logins, lower-cased) who can open the project and may be mentioned
    there (not disabled, not CI bot users), by lower-cased login."""
    people: dict[str, User] = {}
    for user in db.scalars(select(User).where(func.lower(User.login).in_(handles))):
        if not user.disabled and not is_ci_user(user) and project_id in project_roles(db, settings, user):
            people[user.login.lower()] = user
    return people


def refuse_disabled(resolved: list[Resolved]) -> None:
    """422 naming the first disabled agent a person's comment mentions."""
    for item in resolved:
        if item.agent is not None and item.agent.disabled_at is not None:
            raise HTTPException(
                422, f"@{item.handle} is disabled and cannot be mentioned; ask its owner or a project admin"
            )


# --- guards ---------------------------------------------------------------------------------


def agent_comments_in_thread(db: Session, project_id: int, target_type: str, target_id: str) -> int:
    """Comments agents posted in a thread (one target) in the last hour."""
    return (
        db.scalar(
            select(func.count())
            .select_from(Comment)
            .where(
                Comment.project_id == project_id,
                Comment.target_type == target_type,
                Comment.target_id == target_id,
                Comment.author_agent_id.is_not(None),
                Comment.created_at > utcnow() - timedelta(hours=1),
            )
        )
        or 0
    )


def check_agent_comment(
    db: Session, agent: Agent, project_id: int, target_type: str, target_id: str, *, reply: bool
) -> None:
    """429 when an agent may not post in this thread now: the thread had 20 agent comments in the last hour,
    or (for a comment that answers no mention) the agent posted 30 such comments in the last hour."""
    if agent_comments_in_thread(db, project_id, target_type, target_id) >= THREAD_AGENT_COMMENTS_PER_HOUR:
        raise HTTPException(
            429,
            f"this thread had {THREAD_AGENT_COMMENTS_PER_HOUR} agent comments in the last hour; "
            "agents can post here again later",
        )
    if reply:
        return
    recent = db.scalar(
        select(func.count())
        .select_from(Comment)
        .where(
            Comment.author_agent_id == agent.id,
            Comment.parent_id.is_(None),
            Comment.created_at > utcnow() - timedelta(hours=1),
        )
    )
    if (recent or 0) >= AGENT_COMMENTS_PER_HOUR:
        raise HTTPException(429, f"an agent may post at most {AGENT_COMMENTS_PER_HOUR} comments an hour")


def chain_depth(
    db: Session,
    agent: Agent | None,
    project_id: int,
    target_type: str,
    target_id: str,
    answering: int | None = None,
) -> int:
    """The depth of the mentions a new comment makes: 0 for a person's; for an agent's, one more than the
    depth of the mention it answers (`answering`). A comment that answers no mention (`post_comment`) is one
    deeper than the deepest of the agent's mentions in the thread, open anywhere, or handed to it anywhere in
    the last hour (0 when there is none): the chain goes on wherever the agent posts, so two agents cannot
    restart it by moving to another thread, before or after they answer."""
    if agent is None:
        return 0
    if answering is not None:
        return answering + 1
    in_thread = db.scalar(
        select(func.max(Mention.depth))
        .join(Comment, Comment.id == Mention.comment_id)
        .where(
            Mention.agent_id == agent.id,
            Comment.project_id == project_id,
            Comment.target_type == target_type,
            Comment.target_id == target_id,
        )
    )
    working = db.scalar(
        select(func.max(Mention.depth)).where(
            Mention.agent_id == agent.id,
            Mention.depth <= MAX_DEPTH,  # deeper ones never woke it
            or_(
                Mention.status.in_(OPEN_STATUSES),
                Mention.delivered_at > utcnow() - timedelta(hours=CHAIN_HOURS),
            ),
        )
    )
    return max(in_thread or 0, working or 0) + 1


def _text_only(item: Resolved, author: Agent | None) -> bool:
    """An agent's mention that an agent's comment keeps as text: its own handle, or a disabled agent's."""
    agent = item.agent
    return (
        author is not None and agent is not None and (agent.id == author.id or agent.disabled_at is not None)
    )


def stored(resolved: list[Resolved], author: Agent | None, depth: int) -> list[dict[str, Any]]:
    """`comments.mentions`: every resolved mention but those an agent's comment keeps as text (`_text_only`),
    and none of agents once the chain is too deep (they stay text)."""
    kept = []
    for item in resolved:
        if _text_only(item, author):
            continue
        if item.kind == "agent" and depth > MAX_DEPTH:
            continue
        kept.append(item.json())
    return kept


def open_mentions(db: Session, agent_id: int) -> int:
    return (
        db.scalar(
            select(func.count())
            .select_from(Mention)
            .where(Mention.agent_id == agent_id, Mention.status.in_(OPEN_STATUSES))
        )
        or 0
    )


MAX_ID = 2**31 - 1
SAMPLE_CONTEXTS = ("sample", "branch", "message", "range")
"""The ask contexts whose `context_id` starts with a sample's id."""


def ask_run(db: Session, ask: Ask) -> Run | None:
    """The run an ask is about: its `run` context, the run of the sample its context is in, or the run whose
    document its block is in (a report file of the run, or a page on it). None for a project, a study, a
    claim, and a block of a study's document."""
    kind, value = ask.context_type, ask.context_id
    if kind == "block":
        doc, _, rest = value.rpartition("#")[0].partition(":")
        if doc == "page":
            page = (
                db.get(Page, int(rest)) if rest.isascii() and rest.isdigit() and int(rest) <= MAX_ID else None
            )
            return db.get(Run, page.run_id) if page is not None and page.run_id is not None else None
        kind, value = ("run", rest.partition(":")[0]) if doc == "run" else (kind, value)
    if kind == "run":
        return db.scalar(select(Run).where(Run.slug == value, Run.project_id == ask.project_id))
    head = value.split(":", 1)[0]
    if kind not in SAMPLE_CONTEXTS or not (head.isascii() and head.isdigit()) or int(head) > MAX_ID:
        return None
    return db.scalar(
        select(Run)
        .join(Sample, Sample.run_id == Run.id)
        .where(Sample.id == int(head), Run.project_id == ask.project_id)
    )


def held_run(db: Session, comment: Comment) -> Run | None:
    """The live run the comment is on, or the one its ask is about (an ask's comments carry no run), while
    agents do not see it (spec 20, rule R15: until it is ready, unless the project's
    `live.visible_to_agents` is on). A mention on it stays `pending`, neither handed out nor pushed, until
    `release_held` runs when the run is ready."""
    run = None
    if comment.run_id is not None:
        run = db.get(Run, comment.run_id)
    elif comment.target_type == "ask" and comment.ask_id is not None:
        ask = db.get(Ask, comment.ask_id)
        run = ask_run(db, ask) if ask is not None else None
    if run is None or not live_until_ready(run) or project_settings(run.project).live.visible_to_agents:
        return None
    return run


def _wake(db: Session, agent: Agent, mention_id: int) -> None:
    """Queue a hosted agent's reply and a webhook push for a pending mention."""
    if agent.runner == "hosted":
        jobs.enqueue(db, AGENT_REPLY, mention_id=mention_id)
    if agent_settings(agent).webhook_url and agent.webhook_secret_enc:
        jobs.enqueue(db, AGENT_WEBHOOK, mention_id=mention_id)


def release_held(db: Session, run: Run) -> int:
    """The run is ready: wake the agents of the pending mentions held on it (`held_run`), those in its
    threads and those of the asks about it. Flushes; returns how many."""
    on_run = db.scalars(
        select(Mention)
        .join(Comment, Comment.id == Mention.comment_id)
        .where(Comment.run_id == run.id, Mention.status == "pending")
    ).all()
    asked = db.execute(
        select(Mention, Ask)
        .join(Comment, Comment.id == Mention.comment_id)
        .join(Ask, Ask.id == Comment.ask_id)
        .where(
            Ask.project_id == run.project_id,
            Ask.context_type.in_(("run", "block", *SAMPLE_CONTEXTS)),
            Comment.target_type == "ask",
            Mention.status == "pending",
        )
    ).all()
    about_run = [mention for mention, ask in asked if (found := ask_run(db, ask)) and found.id == run.id]
    pending = sorted({m.id: m for m in [*on_run, *about_run]}.values(), key=lambda m: m.id)
    for mention in pending:
        _wake(db, mention.agent, mention.id)
    db.flush()
    return len(pending)


def behalf_of(mention: Mention) -> list[int | None]:
    """The user ids a mention was made for (None: cosmos); a mention from before they were kept counts as its
    comment's author's (an agent's comment: its owner's)."""
    if mention.behalf is not None:
        return list(mention.behalf)
    comment = mention.comment
    if comment.author_agent is not None:
        return [comment.author_agent.owner_id]
    return [comment.author_id]


def recent_mentions(db: Session, agent: Agent) -> list[Mention]:
    """The agent's mentions open anywhere or handed to it in the last CHAIN_HOURS: those a comment it posts on
    its own may be carrying on (as `chain_depth` counts them)."""
    return list(
        db.scalars(
            select(Mention).where(
                Mention.agent_id == agent.id,
                or_(
                    Mention.status.in_(OPEN_STATUSES),
                    Mention.delivered_at > utcnow() - timedelta(hours=CHAIN_HOURS),
                ),
            )
        )
    )


def on_behalf(
    db: Session, comment: Comment, author: Agent | None, answering: Mention | None = None
) -> list[User | None]:
    """Whom the (flushed) comment's mentions are made for. A person's: that person; cosmos's own: no one
    (None). An agent's: its owner and whoever the mention it answers (`answering`) was made for; a comment it
    posts on its own (MCP `post_comment`) carries everyone behind its open and recent mentions
    (`recent_mentions`) and the author of the comment it replies to, so a question passed from agent to agent
    stays the asker's."""
    if author is None:
        return [comment.author]
    ids: list[int | None] = [author.owner_id]
    if answering is not None:
        ids += behalf_of(answering)
    else:
        for mention in recent_mentions(db, author):
            ids += behalf_of(mention)
        parent = db.get(Comment, comment.parent_id) if comment.parent_id is not None else None
        if parent is not None:
            ids.append(parent.author_agent.owner_id if parent.author_agent is not None else parent.author_id)
    return users_of(db, ids)


def users_of(db: Session, ids: list[int | None]) -> list[User | None]:
    """The users of `ids`, each once (None for cosmos, and for a user since deleted, who may wake no agent
    that answers only chosen people)."""
    return [db.get(User, i) if i is not None else None for i in dict.fromkeys(ids)]


def expire_unwelcome(db: Session, agent: Agent) -> int:
    """Expire the agent's open mentions that its `who_can_mention` no longer lets wake it (just narrowed),
    each with its note. Flushes; returns how many."""
    rows = list(
        db.scalars(
            select(Mention)
            .where(Mention.agent_id == agent.id, Mention.status.in_(OPEN_STATUSES))
            .with_for_update(of=Mention)
        )
    )
    closed = 0
    for mention in rows:
        if (refusal := mention_refusal(agent, users_of(db, behalf_of(mention)))) is not None:
            steps.close(db, mention, "expired", refusal)
            closed += 1
    return closed


def create_mentions(
    db: Session,
    comment: Comment,
    resolved: list[Resolved],
    *,
    author: Agent | None,
    depth: int,
    answering: Mention | None = None,
) -> list[Mention]:
    """A mention row for each agent the (flushed) comment wakes, made on behalf of `on_behalf` (`answering`:
    the mention an agent's comment answers), applying the loop guards; queues a hosted agent's reply and a
    webhook push for each pending one, unless the comment is on a live run agents do not see yet
    (`held_run`). Flushes."""
    behalf = on_behalf(db, comment, author, answering)
    thread_full = (
        agent_comments_in_thread(db, comment.project_id, comment.target_type, comment.target_id)
        >= THREAD_AGENT_COMMENTS_PER_HOUR
    )
    rows: list[Mention] = []
    seen: set[int] = set()
    for item in resolved:
        agent = item.agent
        if agent is None or agent.id in seen or _text_only(item, author):
            continue
        seen.add(agent.id)
        rows.append(create_mention(db, comment, agent, depth, behalf=behalf, thread_full=thread_full))
    return rows


def create_mention(
    db: Session,
    comment: Comment,
    agent: Agent,
    depth: int,
    *,
    behalf: list[User | None],
    thread_full: bool | None = None,
    again_of: Mention | None = None,
) -> Mention:
    """One mention of `agent` on the comment, made on behalf of `behalf` (`on_behalf`), after its owner's
    choice of who may wake it and the loop guards (either expires it at once, with its note); a pending one
    queues the hosted reply and the webhook push, unless the comment is on a live run agents do not see yet
    (`held_run`). `again_of`: the mention it asks again (spec 15 §4.10). Flushes and writes the streams."""
    if thread_full is None:
        thread_full = (
            agent_comments_in_thread(db, comment.project_id, comment.target_type, comment.target_id)
            >= THREAD_AGENT_COMMENTS_PER_HOUR
        )
    row = Mention(project_id=comment.project_id, comment_id=comment.id, agent_id=agent.id, depth=depth)
    row.status, row.note = "pending", None
    row.again_of_id = again_of.id if again_of is not None else None
    row.behalf = list(dict.fromkeys(user.id if user is not None else None for user in behalf))
    if (refusal := mention_refusal(agent, behalf)) is not None:
        row.status, row.note = "expired", refusal
    elif depth > MAX_DEPTH:
        row.status, row.note = (
            "expired",
            f"not woken: a chain of agent-to-agent mentions stops at depth {MAX_DEPTH}",
        )
    elif thread_full:
        row.status = "expired"
        row.note = (
            f"not woken: this thread had {THREAD_AGENT_COMMENTS_PER_HOUR} agent comments in the last hour"
        )
    elif (count := open_mentions(db, agent.id)) >= agent_settings(agent).max_pending:
        row.status, row.note = (
            "expired",
            f"not woken: @{agent.handle} has {count} open mentions, its limit",
        )
    if row.status != "pending":
        row.finished_at = utcnow()
    db.add(row)
    db.flush()
    if row.status == "pending" and held_run(db, comment) is None:
        _wake(db, agent, row.id)
    steps.emit_status(db, row)
    return row


def notify_people(db: Session, comment: Comment, resolved: list[Resolved], url: str, where: str) -> set[int]:
    """Tell each person the comment mentions (not its author), once. Returns their user ids (whether or not
    their preferences let the notifier record anything), so nobody hears of the comment twice."""
    if comment.author_agent is not None:
        actor = {
            "kind": "agent",
            "handle": comment.author_agent.handle,
            "owner": comment.author_agent.owner.login,
        }
        who = f"@{comment.author_agent.handle}"
    elif comment.author is not None:
        actor, who = {"kind": "user", "login": comment.author.login}, comment.author.login
    else:
        actor, who = {"kind": "system"}, "cosmos"
    told: set[int] = set()
    for item in resolved:
        if item.kind != "user" or item.id in told or item.id == comment.author_id:
            continue
        told.add(item.id)
        notify(
            db,
            Notification(
                kind="mention",
                user_id=item.id,
                project_id=comment.project_id,
                comment_id=comment.id,
                actor=actor,
                text=f"{who} mentioned you on {where}",
                url=url,
                extra={"target_type": comment.target_type, "target_id": comment.target_id},
            ),
        )
    return told


# --- expiry and states ----------------------------------------------------------------------


def expire_overdue(db: Session, settings: Settings, agent_id: int | None = None) -> int:
    """Expire open mentions older than AGENT_MENTION_HOURS (of one agent, or all), each written to its
    streams. Flushes; returns how many."""
    hours = settings.agent_mention_hours
    query = (
        select(Mention)
        .where(Mention.status.in_(OPEN_STATUSES), Mention.created_at < utcnow() - timedelta(hours=hours))
        .order_by(Mention.id)
        .with_for_update(of=Mention, skip_locked=True)
    )
    if agent_id is not None:
        query = query.where(Mention.agent_id == agent_id)
    rows = list(db.scalars(query))
    for mention in rows:
        steps.close(db, mention, "expired", f"no answer within {hours} hours")
    return len(rows)


def mention_state(
    db: Session,
    mention: Mention,
    agent: Agent,
    progress: AgentProgress | None,
    *,
    step: AgentStep | None = None,
    count: int = 0,
    comment: Comment | None = None,
    caller: Caller | None = None,
) -> dict[str, Any]:
    """`MentionState`: how far the agent got (spec 05), with its steps and tokens (spec 15 §4.3); `can_stop`
    and `can_again` are the caller's."""
    stopper = db.get(User, mention.stopped_by_id) if mention.stopped_by_id is not None else None
    comment = comment or mention.comment
    return {
        "id": mention.id,
        "handle": agent.handle,
        "display_name": agent.display_name,
        "deleted": agent.deleted_at is not None,
        "status": mention.status,
        "progress": progress.text if progress is not None and mention.status in OPEN_STATUSES else None,
        "progress_at": progress.updated_at if progress is not None else None,
        "note": mention.note,
        "answer_id": mention.answered_comment_id,
        "created_at": mention.created_at,
        "step": steps.step_json(step) if step is not None else None,
        "steps": count,
        "reads": steps.reads_json(mention),
        "started_at": mention.started_at or mention.delivered_at,
        "finished_at": mention.finished_at,
        "input_tokens": mention.input_tokens,
        "output_tokens": mention.output_tokens,
        "attempts": mention.attempts,
        "stopped_by": {"login": stopper.login} if stopper is not None else None,
        "again_of": mention.again_of_id,
        "private": comment.target_type == "ask",
        "can_stop": steps.can_stop(caller, mention, comment, agent),
        "can_again": steps.can_again(caller, mention, comment, agent),
    }


def mention_states(
    db: Session, comment_ids: list[int], caller: Caller | None = None
) -> dict[int, list[dict[str, Any]]]:
    """For each comment, the agents it woke (or tried to) and how far they got; `can_stop` and `can_again`
    for `caller` (false without one)."""
    if not comment_ids:
        return {}
    rows = db.execute(
        select(Mention, Agent, AgentProgress)
        .join(Agent, Agent.id == Mention.agent_id)
        .outerjoin(AgentProgress, AgentProgress.mention_id == Mention.id)
        .where(Mention.comment_id.in_(comment_ids))
        .options(joinedload(Mention.comment))
        .order_by(Mention.id)
    ).all()
    found = steps.current(db, [mention.id for mention, _, _ in rows])
    states: dict[int, list[dict[str, Any]]] = {}
    for mention, agent, progress in rows:
        step, count = found.get(mention.id, (None, 0))
        states.setdefault(mention.comment_id, []).append(
            mention_state(db, mention, agent, progress, step=step, count=count, caller=caller)
        )
    return states


def turns(db: Session, comment_ids: list[int]) -> dict[int, dict[str, Any]]:
    """`Comment.turn` of each agent's comment that answers a mention: its time, steps, reads and tokens."""
    if not comment_ids:
        return {}
    rows = list(db.scalars(select(Mention).where(Mention.answered_comment_id.in_(comment_ids))))
    found = steps.current(db, [m.id for m in rows])
    return {
        m.answered_comment_id: {
            "mention_id": m.id,
            "started_at": m.started_at or m.delivered_at,
            "finished_at": m.finished_at,
            "steps": found.get(m.id, (None, 0))[1],
            "reads": steps.reads_json(m),
            "input_tokens": m.input_tokens,
            "output_tokens": m.output_tokens,
            "attempts": m.attempts,
        }
        for m in rows
        if m.answered_comment_id is not None
    }


# --- auto-triage ----------------------------------------------------------------------------


def on_run_ready(db: Session, settings: Settings, run: Run) -> Comment | None:
    """With the project setting `agents.on_run_ready = "<handle>"`, post a run comment as cosmos that
    mentions that agent (flushed; the caller commits). None when the setting is off or the agent cannot be
    woken (unknown or disabled)."""
    handle = project_settings(run.project).agents.on_run_ready
    if not handle:
        return None
    agent = find_agent(db, run.project_id, handle)
    if agent is None or agent.disabled_at is not None:
        log.info("run %s: auto-triage agent @%s is missing or disabled", run.slug, handle)
        return None
    if mention_refusal(agent, [None]) is not None:
        log.info("run %s: auto-triage agent @%s answers only the people its owner chose", run.slug, handle)
        return None
    body = f"New run ready. @{agent.handle} please check it."
    found = resolve(db, settings, run.project_id, body)
    if not any(item.agent is not None for item in found):  # a person who joined later has the handle now
        log.info("run %s: auto-triage handle @%s names a person of the project", run.slug, handle)
        return None
    comment = Comment(
        project_id=run.project_id,
        target_type="run",
        target_id=run.slug,
        run_id=run.id,
        body=body,
        via=SYSTEM_VIA,
        mentions=stored(found, None, 0),
    )
    db.add(comment)
    db.flush()
    create_mentions(db, comment, found, author=None, depth=0)
    return comment
