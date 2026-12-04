"""Asks (spec 15 §4.5, §4.6, §4.11): a person's private conversation with one agent of a project about one place.

An ask is a row of `asks` and the comments on its private target (`target_type = 'ask'`, `target_id` its id,
`comments.ask_id`). A comment is private exactly when its target is `ask` (`private`): every list of comments,
threads, mentions or notifications for anyone but the asker filters on that, never on `ask_id`, which stays
after a move as provenance. Each question mentions the ask's agent (depth 0) and nothing else: its `@handle`s,
and the agent's answer's, wake and notify nobody, and only the asker hears of an answer.

Every ask path is the asker's alone: 404 for everyone else, project and site admins included. An ask about a
study (its own page, a claim, a block of one of its documents) is refused while the asker has not seen the
study (409, spec 15 §4.12). Blind review of a study can start after an ask about it, so an ask is also held
while its asker reviews its study blind (`veiled`): it is 409 to read, to follow up and to move, and no list,
stream or mention of it is sent. Moving an ask publishes its turns in a thread; deleting it removes its
comments, mentions, steps and their notifications. Asks are kept until their asker deletes them.

The live stream of kind `ask` (key: the ask's id) carries the events a thread's does and reaches its asker only.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import HTTPException
from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.orm import Session

from cosmos import live, notifications, threads
from cosmos.agents import mentions, steps
from cosmos.agents.service import OPEN_STATUSES, find_agent, may_mention, utcnow
from cosmos.config import Settings
from cosmos.models import Agent, Ask, Comment, LiveStream, Mention, Project, Run, Sample, Study, User
from cosmos.projects import Caller
from cosmos.scan import scan_text
from cosmos.studies import has_seen

CONTEXTS = ("project", "run", "sample", "branch", "message", "range", "study", "claim", "block")
"""What an ask is about (`ask_context`): the project (Home and the list pages) or a comment target."""
MAX_URL = 500
MAX_ID = 2**31 - 1
FIRST_CHARS = 140
LIST_LIMIT = 50
VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
"""The body of the 409 for an ask about a study the asker has not seen (spec 15 §4.12)."""
MOVED = "this conversation is in a thread now"
WAIT = "wait for the answer, or stop it"
NUL = "\x00"
"""Names no agent, page or thread, and a Postgres text value cannot hold it: asked for, it is not found."""
PANEL_KEYS = ("panel", "ask", "thread", "comment")
"""Query keys of a page's side panel: an ask's link replaces them with its own."""


class Veiled(HTTPException):
    """409 for an ask about a study the asker has not seen; `reason` is sent beside `detail`."""

    def __init__(self) -> None:
        super().__init__(409, VEILED["detail"])
        self.reason = VEILED["reason"]


def private(comment: Comment) -> bool:
    """Whether the comment is in a private ask: only its asker (and the agent, through its inbox) reads it."""
    return comment.target_type == "ask"


# --- who may --------------------------------------------------------------------------------


def asker_of(caller: Caller, ask: Ask) -> bool:
    """Whether the caller is the ask's asker, signed in as themselves and still a member of its project."""
    user = caller.user
    return user is not None and caller.share is None and user.id == ask.user_id and caller.can(ask.project_id)


def may_ask(caller: Caller) -> None:
    """Asking is for members signed in as themselves: not a CI bot user, not a share link."""
    if caller.user is None or caller.share is not None or notifications.is_ci_user(caller.user):
        raise HTTPException(403, "only members can ask an agent")


def own(db: Session, caller: Caller, ask_id: int, *, lock: bool = False) -> Ask:
    """The caller's own ask; 404 for anyone else's, as for one that does not exist."""
    ask = db.get(Ask, ask_id, with_for_update=lock) if 0 < ask_id <= MAX_ID else None
    if ask is None or not asker_of(caller, ask):
        raise HTTPException(404, "ask not found")
    return ask


# --- the live stream ------------------------------------------------------------------------


def _ask_readable(db: Session, caller: Caller, stream: LiveStream) -> bool:
    key = stream.key
    ask = db.get(Ask, int(key)) if key.isascii() and key.isdigit() and 0 < int(key) <= MAX_ID else None
    if ask is None or ask.project_id != stream.project_id or not asker_of(caller, ask):
        return False
    return not veiled(db, caller, ask)


live.register_kind("ask", readable=_ask_readable)


def scope(ask: Ask) -> live.Scope:
    return live.Scope(ask.project_id, ask_id=ask.id, private_user_id=ask.user_id)


def emit(db: Session, ask: Ask, events: list[dict[str, Any]]) -> None:
    """Write `events` (a thread's: comments, mention statuses) to the ask's stream. Flushes."""
    live.emit(db, "ask", str(ask.id), events, scope=scope(ask))


# --- links and labels -----------------------------------------------------------------------


def ask_path(ask: Ask) -> str:
    """The ask's page in the web app: its `context_url` with `panel=ask&ask=<id>` before the fragment."""
    parts = urlsplit(ask.context_url)
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k not in PANEL_KEYS]
    query += [("panel", "ask"), ("ask", str(ask.id))]
    return urlunsplit(("", "", parts.path or "/", urlencode(query), parts.fragment))


def ask_url(settings: Settings, ask: Ask) -> str:
    """`ask_path` on this server: where a notification about the ask and its agent's inbox item link to."""
    return f"{settings.public_url}{ask_path(ask)}"


def check_url(value: str) -> str:
    """A `context_url`: a path in the app (starting with one `/`, at most 500 characters, no backslash, space or
    control character), with no secret in it; 422 otherwise."""
    url = value.strip()
    if (
        not url.startswith("/")
        or url.startswith("//")
        or len(url) > MAX_URL
        or any(c == "\\" or c.isspace() or ord(c) < 32 or ord(c) == 127 for c in url)
    ):
        raise HTTPException(422, "context_url: a path in the app, starting with /")
    if (label := scan_text(url)) is not None:
        raise HTTPException(422, f"context_url: contains a secret matching pattern {label}")
    return url


def context_label(db: Session, ask: Ask) -> str:
    """How the Ask tab names what an ask is about: "this project", the run's name, "<scenario> / <condition> /
    epoch <n>", the branch, "#<seq>", "#<from>–<to>", the study's name, "claim <idx>", a block's id."""
    kind, value = ask.context_type, ask.context_id
    parts = value.split(":")
    if kind == "project":
        return "this project"
    if kind == "run":
        run = db.scalar(select(Run).where(Run.slug == value))
        return (run.name or run.slug) if run is not None else value
    if kind == "sample":
        sample = db.get(Sample, int(value)) if value.isascii() and value.isdigit() else None
        return (
            f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}" if sample else f"sample {value}"
        )
    if kind == "branch":
        return parts[1] if len(parts) > 1 else value
    if kind in ("message", "range"):
        return "#" + parts[2].replace("-", "–") if len(parts) > 2 else value
    if kind == "study":
        study = db.scalar(select(Study).where(Study.slug == value))
        return (study.name or study.slug) if study is not None else value
    if kind == "claim":
        return f"claim {parts[-1]}"
    return value


def context_json(db: Session, ask: Ask) -> dict[str, Any]:
    return {
        "type": ask.context_type,
        "id": ask.context_id,
        "url": ask.context_url,
        "label": context_label(db, ask),
    }


def context_place(db: Session, ask: Ask) -> dict[str, Any]:
    """The run, sample, branch and message an ask is about, as an inbox item carries them (all null for a
    project, study, claim or block context)."""
    from cosmos.agents.inbox import _anchor

    kind, value = ask.context_type, ask.context_id
    place: dict[str, Any] = {"run": value if kind == "run" else None, **_anchor(kind, value)}
    if place["sample"] is not None and place["sample"] <= MAX_ID:
        place["run"] = db.scalar(
            select(Run.slug).join(Sample, Sample.run_id == Run.id).where(Sample.id == place["sample"])
        )
    return place


def _thread_link(db: Session, settings: Settings, target_type: str, target_id: str) -> str:
    from cosmos.api.comments import thread_url

    if target_type == "block":
        from cosmos.reports import block_label  # spec 16

        return block_label(db, target_id)[0]
    return thread_url(settings, target_type, target_id)


# --- shapes ---------------------------------------------------------------------------------


def _open(db: Session, ask_ids: list[int]) -> set[int]:
    """The asks among `ask_ids` with an open mention."""
    if not ask_ids:
        return set()
    return set(
        db.scalars(
            select(Comment.ask_id)
            .join(Mention, Mention.comment_id == Comment.id)
            .where(Comment.ask_id.in_(ask_ids), Mention.status.in_(OPEN_STATUSES))
            .distinct()
        )
    )


def ask_json(db: Session, settings: Settings, ask: Ask) -> dict[str, Any]:
    """`Ask`: its agent (and who runs it), what it is about, and where it went when it was moved."""
    agent = db.get(Agent, ask.agent_id)
    project = db.get(Project, ask.project_id)
    assert agent is not None and project is not None
    owner = db.get(User, agent.owner_id) if agent.owner_id is not None else None
    moved = None
    if ask.moved_at is not None and ask.moved_target_type is not None and ask.moved_target_id is not None:
        moved = {
            "target_type": ask.moved_target_type,
            "target_id": ask.moved_target_id,
            "url": _thread_link(db, settings, ask.moved_target_type, ask.moved_target_id),
            "at": ask.moved_at,
        }
    return {
        "id": ask.id,
        "project": project.slug,
        "agent": {
            "handle": agent.handle,
            "display_name": agent.display_name,
            "avatar_url": agent.avatar_url,
            "runner": agent.runner,
            "owner": owner.login if owner is not None else None,
            "deleted": agent.deleted_at is not None,
        },
        "context": context_json(db, ask),
        "created_at": ask.created_at,
        "updated_at": ask.updated_at,
        "moved": moved,
    }


def comments_of(db: Session, ask: Ask) -> list[Comment]:
    """The ask's live comments, moved or not, in posting order."""
    from cosmos.api.comments import AUTHORS

    return list(
        db.scalars(
            select(Comment)
            .where(Comment.ask_id == ask.id, Comment.deleted_at.is_(None))
            .options(*AUTHORS)
            .order_by(Comment.created_at, Comment.id)
        )
    )


def conversation_json(db: Session, settings: Settings, caller: Caller, ask: Ask) -> dict[str, Any]:
    """`{ask, comments}`: the comments with their mention states and an answer's `turn`."""
    from cosmos.api.comments import comments_json

    project = db.get(Project, ask.project_id)
    assert project is not None
    found = comments_of(db, ask)
    return {"ask": ask_json(db, settings, ask), "comments": comments_json(db, found, project.slug, caller)}


def list_asks(
    db: Session,
    settings: Settings,
    caller: Caller,
    project: str,
    context_type: str | None = None,
    context_id: str | None = None,
) -> dict[str, Any]:
    """The caller's own asks in the project, newest first (at most 50); with a context, only that context's."""
    found = caller.project(project)
    if caller.user is None or caller.share is not None or NUL in (context_id or ""):
        return {"items": []}
    query = select(Ask).where(Ask.project_id == found.id, Ask.user_id == caller.user.id)
    if context_type is not None:
        query = query.where(Ask.context_type == context_type)
    if context_id is not None:
        query = query.where(Ask.context_id == context_id)
    rows = list(db.scalars(query.order_by(Ask.updated_at.desc(), Ask.id.desc()).limit(LIST_LIMIT)))
    veil = threads.Veil(db, threads.viewer_id(caller))
    rows = [a for a in rows if not veiled(db, caller, a, veil)]
    busy = _open(db, [a.id for a in rows])
    firsts: dict[int, Comment] = {}
    if rows:
        for comment in db.scalars(
            select(Comment)
            .where(Comment.ask_id.in_([a.id for a in rows]), Comment.author_id == caller.user.id)
            .order_by(Comment.id)
        ):
            firsts.setdefault(comment.ask_id, comment)  # type: ignore[arg-type]
    items = []
    for ask in rows:
        first = firsts.get(ask.id)
        items.append(
            {
                **ask_json(db, settings, ask),
                "first": {
                    "body": first.body[:FIRST_CHARS]
                    if first is not None and first.deleted_at is None
                    else "",
                    "created_at": first.created_at if first is not None else ask.created_at,
                },
                "open": ask.id in busy,
            }
        )
    return {"items": items}


# --- asking ---------------------------------------------------------------------------------


def resolve_context(
    db: Session, caller: Caller, project: Project, context_type: str, context_id: str
) -> tuple[str, Study | None]:
    """What an ask is about, normalised as a comment target is, and its study (None outside one). 404 for a
    place the caller cannot open or one outside the project; `block` needs spec 16's resolver."""
    from cosmos.api.comments import TARGET_RESOLVERS, resolve_target

    value = context_id.strip()
    if NUL in value:
        raise HTTPException(404, "context not found")
    if context_type == "project":
        if value != project.slug:
            raise HTTPException(404, "context not found")
        return project.slug, None
    if context_type not in CONTEXTS or context_type not in TARGET_RESOLVERS:
        raise HTTPException(404, "context not found")
    target = resolve_target(db, context_type, value, caller, veil=False)
    if target.project_id != project.id:
        raise HTTPException(404, "context not found")
    return target.id, target.study


def check_veil(db: Session, caller: Caller, study: Study | None) -> None:
    """409 (`Veiled`) for an ask about a study the asker has not seen, whatever claims they answered."""
    if study is not None and not has_seen(db, threads.viewer_id(caller), study):
        raise Veiled()


def study_of(db: Session, caller: Caller, ask: Ask) -> Study | None:
    """The study an existing ask is about (None outside one), from its stored context: a study or a claim by
    the study's slug (a claim a newer audit dropped is still its study's), a block as `resolve_context` finds
    it (None once its document is gone or out of the asker's reach)."""
    if ask.context_type in ("study", "claim"):
        slug = ask.context_id if ask.context_type == "study" else ask.context_id.rpartition(":")[0]
        return db.scalar(select(Study).where(Study.project_id == ask.project_id, Study.slug == slug))
    if ask.context_type != "block":
        return None
    project = db.get(Project, ask.project_id)
    assert project is not None
    try:
        return resolve_context(db, caller, project, ask.context_type, ask.context_id)[1]
    except HTTPException:
        return None


def veiled(db: Session, caller: Caller, ask: Ask, veil: threads.Veil | None = None) -> bool:
    """Whether an ask is held from its asker now (spec 15 §4.12): it is about a study they are reviewing
    blind, whatever claims they answered, or it was moved into a thread that is veiled for them. Blind review
    can start after the ask, so every read asks again. `veil`: the asker's, when many asks are checked."""
    veil = veil or threads.Veil(db, threads.viewer_id(caller))
    study = study_of(db, caller, ask)
    if study is not None and veil.hides("study", study.slug, study.id):
        return True
    if ask.moved_at is None or ask.moved_target_type is None or ask.moved_target_id is None:
        return False
    moved_to = db.scalar(
        select(Comment.study_id)
        .where(
            Comment.ask_id == ask.id,
            Comment.target_type == ask.moved_target_type,
            Comment.target_id == ask.moved_target_id,
            Comment.study_id.is_not(None),
        )
        .limit(1)
    )
    return veil.hides(ask.moved_target_type, ask.moved_target_id, moved_to)


def shown(db: Session, caller: Caller, ask_id: int) -> Ask:
    """The caller's own ask to read; 409 (`Veiled`) while it is held from them."""
    ask = own(db, caller, ask_id)
    if veiled(db, caller, ask):
        raise Veiled()
    return ask


def _agent(db: Session, caller: Caller, project_id: int, handle: str) -> Agent:
    agent = None if NUL in handle else find_agent(db, project_id, handle.strip().lstrip("@"))
    if agent is None:
        raise HTTPException(422, f"agent: no agent @{handle.strip().lstrip('@')[:40]} in this project")
    if agent.disabled_at is not None:
        raise HTTPException(422, f"agent: @{agent.handle} is switched off")
    if not may_mention(agent, caller.user):
        raise HTTPException(
            422, f"agent: @{agent.handle} answers only the people its owner ({agent.owner.login}) chose"
        )
    return agent


def question_text(body: str) -> str:
    """A question's text, checked as a comment's is (`comment_text`); 422 for a NUL character too, before it
    reaches the database."""
    from cosmos.api.comments import comment_text

    if NUL in body:
        raise HTTPException(422, "body: contains a NUL character; remove it and ask again")
    return comment_text(body)


def _question(db: Session, settings: Settings, caller: Caller, ask: Ask, agent: Agent, body: str) -> Comment:
    """The asker's question in the ask, and the mention of its agent that wakes it (depth 0). Flushes."""
    from cosmos.api.comments import add_comment

    posted = add_comment(db, caller, "ask", str(ask.id), body, settings=settings, ask=ask, commit=False)
    comment = db.get(Comment, posted["id"])
    assert comment is not None
    mentions.create_mention(db, comment, agent, 0, behalf=[caller.user])
    return comment


def create(
    db: Session,
    settings: Settings,
    caller: Caller,
    *,
    project: str,
    agent: str,
    context_type: str,
    context_id: str,
    context_url: str,
    body: str,
) -> dict[str, Any]:
    """Start an ask: the row, the asker's first question and the mention of the agent. Commits; returns
    `{ask, comments}`."""
    may_ask(caller)
    found = caller.project(project)
    asked = _agent(db, caller, found.id, agent)
    normalised, study = resolve_context(db, caller, found, context_type, context_id)
    check_veil(db, caller, study)
    url = check_url(context_url)
    text = question_text(body)
    assert caller.user is not None
    ask = Ask(
        project_id=found.id,
        user_id=caller.user.id,
        agent_id=asked.id,
        context_type=context_type,
        context_id=normalised,
        context_url=url,
    )
    db.add(ask)
    db.flush()
    _question(db, settings, caller, ask, asked, text)
    db.commit()
    return conversation_json(db, settings, caller, ask)


def is_open(db: Session, ask: Ask) -> bool:
    return bool(_open(db, [ask.id]))


def follow_up(db: Session, settings: Settings, caller: Caller, ask_id: int, body: str) -> dict[str, Any]:
    """Ask again in the same conversation: a new question and a new mention of its agent. 409 while its agent
    is still at work, once it was moved, and while its study is veiled for the asker. Commits; returns the
    `Comment`."""
    from cosmos.api.comments import comments_json

    ask = own(db, caller, ask_id, lock=True)
    may_ask(caller)
    if ask.moved_at is not None:
        raise HTTPException(409, MOVED)
    if is_open(db, ask):
        raise HTTPException(409, WAIT)
    project = db.get(Project, ask.project_id)
    assert project is not None
    _, study = resolve_context(db, caller, project, ask.context_type, ask.context_id)
    check_veil(db, caller, study)
    agent = db.get(Agent, ask.agent_id)
    assert agent is not None
    if agent.deleted_at is not None:
        raise HTTPException(422, f"agent: @{agent.handle} was deleted")
    if agent.disabled_at is not None:
        raise HTTPException(422, f"agent: @{agent.handle} is switched off")
    comment = _question(db, settings, caller, ask, agent, question_text(body))
    db.commit()
    return comments_json(db, [comment], project.slug, caller)[0]


def move(
    db: Session, settings: Settings, caller: Caller, ask_id: int, target_type: str, target_id: str
) -> dict[str, Any]:
    """Publish the ask in a thread of its project the asker may comment on: every comment of it takes the
    thread's target, run and study, in one transaction; the thread reopens if it was resolved and its
    stream hears of each moved comment. The mentions in the moved bodies stay text; their steps and states
    come along. A block thread takes its anchor as a new block comment does (spec 16 §4.7: 422 on a deleted
    page, an unknown block, or a document at its bound of threads). 409 while its agent is at work, once
    moved, while it is held from its asker (`veiled`), and for a message or range thread on a live sample
    (spec 21 §5.4, as a new comment there). Commits; returns `{thread}`."""
    from cosmos.api.comments import ASK_REFUSED, _block_anchor, resolve_target

    ask = own(db, caller, ask_id, lock=True)
    may_ask(caller)
    if ask.moved_at is not None:
        raise HTTPException(409, MOVED)
    if is_open(db, ask):
        raise HTTPException(409, WAIT)
    if veiled(db, caller, ask):
        raise Veiled()
    if target_type == "ask":
        raise HTTPException(422, ASK_REFUSED)
    if NUL in target_id:
        raise HTTPException(404, "thread not found")
    target = resolve_target(db, target_type, target_id.strip(), caller, anchoring=True)
    if target.project_id != ask.project_id:
        raise HTTPException(404, "thread not found")
    anchor = _block_anchor(db, target_type, target.id)
    run_id = target.run.id if target.run is not None else None
    study_id = target.study.id if target.study is not None else None
    moved = list(
        db.scalars(
            select(Comment).where(Comment.ask_id == ask.id, Comment.target_type == "ask").order_by(Comment.id)
        )
    )
    for comment in moved:
        comment.target_type, comment.target_id = target_type, target.id
        comment.run_id, comment.study_id = run_id, study_id
        comment.anchor = anchor
    now = utcnow()
    ask.moved_at, ask.moved_target_type, ask.moved_target_id = now, target_type, target.id
    ask.updated_at = now
    db.flush()
    shown = [c for c in moved if c.deleted_at is None]
    assert caller.user is not None
    reopened = bool(shown) and threads.set_status(
        db, ask.project_id, target_type, target.id, "open", user_id=caller.user.id, comment_id=shown[0].id
    )
    _rescope(
        db,
        [c.id for c in moved],
        threads.thread_scope(ask.project_id, target_type, target.id, run_id, study_id),
    )
    events: list[dict[str, Any]] = [{"type": "comment", "id": c.id, "action": "moved"} for c in shown]
    emit(db, ask, events)
    state = [{"type": "state", "status": "open"}] if reopened else []
    threads.emit_thread(
        db, ask.project_id, target_type, target.id, events + state, run_id=run_id, study_id=study_id
    )
    db.commit()
    url = _thread_link(db, settings, target_type, target.id)
    return {"thread": {"target_type": target_type, "target_id": target.id, "url": url}}


def _rescope(db: Session, comment_ids: list[int], to: live.Scope) -> None:
    """The streams of the moved comments' mentions belong to the thread now: they reach whoever reads it,
    no longer only the asker."""
    if not comment_ids:
        return
    keys = [str(i) for i in db.scalars(select(Mention.id).where(Mention.comment_id.in_(comment_ids)))]
    if not keys:
        return
    db.execute(
        update(LiveStream)
        .where(LiveStream.kind == "mention", LiveStream.key.in_(keys))
        .values(
            run_id=to.run_id,
            sample_id=to.sample_id,
            study_id=to.study_id,
            ask_id=None,
            private_user_id=None,
        )
        .execution_options(synchronize_session=False)
    )


def remove(db: Session, caller: Caller, ask_id: int) -> None:
    """Delete the ask: stop an open mention, delete the notifications about its comments, then its comments,
    their mentions and steps (a hard delete) and its streams. 409 once moved. Commits."""
    ask = own(db, caller, ask_id, lock=True)
    if ask.moved_at is not None:
        raise HTTPException(409, MOVED)
    user = caller.user
    assert user is not None
    found = list(db.scalars(select(Comment).where(Comment.ask_id == ask.id, Comment.target_type == "ask")))
    ids = [c.id for c in found]
    rows = (
        list(db.scalars(select(Mention).where(Mention.comment_id.in_(ids)).order_by(Mention.id)))
        if ids
        else []
    )
    for mention in rows:
        if mention.status in OPEN_STATUSES:
            steps.close(db, mention, "stopped", f"stopped by {user.login}", by=user)
    now = utcnow()
    for comment in found:
        comment.deleted_at = comment.deleted_at or now
        db.flush()
        notifications.comment_changed(db, comment)
    keys = [str(m.id) for m in rows]
    db.execute(
        delete(LiveStream)
        .where(
            or_(
                and_(LiveStream.kind == "ask", LiveStream.key == str(ask.id)),
                and_(LiveStream.kind == "mention", LiveStream.key.in_(keys)),
            )
        )
        .execution_options(synchronize_session=False)
    )
    if ids:
        db.execute(delete(Comment).where(Comment.id.in_(ids)).execution_options(synchronize_session=False))
    db.delete(ask)
    db.commit()
