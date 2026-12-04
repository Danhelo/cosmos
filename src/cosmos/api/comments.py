"""Comments on runs, samples, branches, messages and ranges of messages, studies and their claims.

Target ids: a run is its slug, a sample its numeric id, a branch `<sample id>:<branch key>`, a
message `<sample id>:<branch key>:<seq>` and a range `<sample id>:<branch key>:<from>-<to>` (messages
`from` to `to`, both included), a study its slug, a claim `<study slug>:<idx>` and a block of a report
document `<doc key>#<anchor>` (spec 16 §4.7, `cosmos.reports.threads`). These stay valid across a
reindex (sample ids and message sequence numbers are stable), unlike message row ids. A comment belongs to its
run's or study's project: callers who cannot open that project get a 404 for it, and its project's admins may
edit or delete it. All comments on one target are a thread (`cosmos.threads`): a new one reopens it when it
was resolved. A study-bound thread a member has not seen is veiled (spec 15 §4.12): 404 for them. A private ask's
comments (`ask`) are posted through the asks API (`cosmos.asks`) and never listed here.

A comment's `@handle`s mention people and agents (`cosmos.agents.mentions`): a mentioned agent finds the
comment in its inbox and answers in the same thread (`parent_id` links its reply to the comment), and
mentioned people are notified (`cosmos.agents.notify`).
"""

from __future__ import annotations

from typing import Literal, NamedTuple
from urllib.parse import quote, urlencode

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, joinedload

from cosmos import asks, notifications, threads
from cosmos.agents import mentions
from cosmos.api.deps import CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import (
    SEQ,
    comment_json,
    get_branch,
    get_run,
    get_sample,
    parse_sample_id,
    refuse_live_anchor,
)
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Agent, Ask, Claim, Comment, Mention, Project, Run, Study
from cosmos.projects import Caller
from cosmos.scan import scan_text

router = APIRouter(tags=["comments"])

TargetType = Literal["run", "sample", "branch", "message", "range", "study", "claim", "ask", "block"]
SAMPLE_PARTS = ("branch", "message", "range")
"""Target types whose ids start with `<sample id>:`, listed under the sample."""
LIVE_REFUSED = ("message", "range")
"""The target types a live sample takes no new thread or tag on (`refuse_live_anchor`): their resolvers take
`anchoring` too."""
TARGET_SHAPES = {
    "sample": "<sample id>",
    "branch": "<sample id>:<branch key>",
    "message": "<sample id>:<branch key>:<seq>",
    "range": "<sample id>:<branch key>:<from>-<to>",
    "claim": "<study slug>:<idx>",
}
ASK_REFUSED = "post in an ask with POST /api/asks/{id}/messages"


class MentionRef(BaseModel):
    kind: Literal["user", "agent"]
    id: int | None = None
    handle: str = Field(max_length=100)
    start: int = Field(ge=0)
    end: int = Field(ge=0)


class CommentCreate(BaseModel):
    target_type: TargetType
    target_id: str = Field(min_length=1, max_length=1100)
    """At most 1,100 characters: a block's `{doc key}#{anchor}` (spec 16 §4.7) holds a file's path."""
    body: str = Field(min_length=1, max_length=20_000)
    parent_id: int | None = None
    """The comment this one answers, in the same thread."""
    mentions: list[MentionRef] | None = Field(None, max_length=100)
    """What the web app thinks the body mentions. Optional and never trusted: the server resolves the body's
    `@handle`s itself and keeps those."""


class CommentEdit(BaseModel):
    body: str = Field(min_length=1, max_length=20_000)


def _sample_id(value: str) -> int:
    sample_id = parse_sample_id(value)
    if sample_id is None and not (value.isascii() and value.isdigit()):
        raise HTTPException(400, f"invalid sample id {value[:40]!r}")
    if sample_id is None or sample_id > 2**31 - 1:  # a number beyond any id (a Postgres integer)
        raise HTTPException(404, "sample not found")
    return sample_id


def comment_text(body: str) -> str:
    """The comment's text: 400 when it is empty or holds a NUL character (a Postgres text value cannot hold
    it), 422 when it holds a secret (it goes on into mentions, emails, share links and what agents read)."""
    text = body.strip()
    if not text:
        raise HTTPException(400, "comment body is empty")
    if "\x00" in text:
        raise HTTPException(400, "holds a NUL character")
    if (label := scan_text(text)) is not None:
        raise HTTPException(
            422, f"body: contains a secret matching pattern {label}; remove it and post again"
        )
    return text


class Target(NamedTuple):
    """A comment target the caller can see: its normalised id, and the run or study it belongs to."""

    id: str
    run: Run | None
    study: Study | None

    @property
    def project_id(self) -> int:
        owner = self.run or self.study
        assert owner is not None
        return owner.project_id

    @property
    def project_slug(self) -> str:
        return self.run.project.slug if self.run is not None else self.study.project.slug  # type: ignore[union-attr]


def _run_target(db: Session, caller: Caller, target_id: str) -> Target:
    run = get_run(db, target_id, caller)
    return Target(run.slug, run, None)


def _sample_target(target_type: str):
    def resolve(db: Session, caller: Caller, target_id: str, *, anchoring: bool = False) -> Target:
        parts = target_id.split(":")
        expected = {"sample": 1, "branch": 2, "message": 3, "range": 3}[target_type]
        if len(parts) != expected:
            raise HTTPException(400, f"{target_type} target_id must look like {TARGET_SHAPES[target_type]}")
        sample, run = get_sample(db, _sample_id(parts[0]), caller)
        if target_type == "sample":
            return Target(str(sample.id), run, None)
        branch = get_branch(db, sample, parts[1], caller)
        if anchoring and target_type in LIVE_REFUSED:
            refuse_live_anchor(sample, run, f"a {target_type} thread")
        if target_type == "branch":
            return Target(f"{sample.id}:{branch.branch_key}", run, None)
        if target_type == "range":
            low, high = _range(parts[2])
            return Target(f"{sample.id}:{branch.branch_key}:{low}-{high}", run, None)
        if not SEQ.fullmatch(parts[2]):
            raise HTTPException(400, f"invalid message seq {parts[2]!r}")
        return Target(f"{sample.id}:{branch.branch_key}:{int(parts[2])}", run, None)

    return resolve


def _study_target(db: Session, caller: Caller, target_id: str) -> Target:
    from cosmos.api.studies import get_study

    study = get_study(db, target_id, caller)
    return Target(study.slug, None, study)


def _claim_target(db: Session, caller: Caller, target_id: str) -> Target:
    from cosmos.api.studies import get_study

    slug, colon, idx = target_id.rpartition(":")
    if not colon or not slug or not SEQ.fullmatch(idx) or int(idx) < 1:
        raise HTTPException(400, f"claim target_id must look like {TARGET_SHAPES['claim']}")
    study = get_study(db, slug, caller)
    if db.scalar(select(Claim.id).where(Claim.study_id == study.id, Claim.idx == int(idx))) is None:
        raise HTTPException(404, "claim not found")
    return Target(f"{study.slug}:{int(idx)}", None, study)


def _block_target(db: Session, caller: Caller, target_id: str) -> Target:
    """A block of a report document (spec 16 §4.7, `cosmos.reports.threads`)."""
    from cosmos.reports.threads import resolve_block

    return resolve_block(db, caller, target_id)


TARGET_RESOLVERS = {
    "run": _run_target,
    "sample": _sample_target("sample"),
    "branch": _sample_target("branch"),
    "message": _sample_target("message"),
    "range": _sample_target("range"),
    "study": _study_target,
    "claim": _claim_target,
    "block": _block_target,
}
"""How each target type is checked: `resolver(db, caller, target_id) -> Target`, which knows nothing of the
veil."""


def resolve_target(
    db: Session,
    target_type: str,
    target_id: str,
    caller: Caller,
    *,
    veil: bool = True,
    anchoring: bool = False,
) -> Target:
    """Validate a comment target the caller can see; returns its normalised id and the run or study it belongs
    to. With `veil`, a study-bound thread the (signed-in) caller has not seen is 404 (spec 15 §4.12). With
    `anchoring` (a new comment or tag), a message or range of a live sample is refused (`refuse_live_anchor`)."""
    if target_type == "ask":
        raise HTTPException(422, ASK_REFUSED)
    resolver = TARGET_RESOLVERS.get(target_type)
    if resolver is None:
        raise HTTPException(400, f"unknown target type {target_type!r}")
    if anchoring and target_type in LIVE_REFUSED:
        target = resolver(db, caller, target_id, anchoring=True)
    else:
        target = resolver(db, caller, target_id)
    if (
        veil
        and target.study is not None
        and threads.veiled(db, threads.viewer_id(caller), target_type, target.id, target.study)
    ):
        raise HTTPException(404, "thread not found")
    return target


def _range(value: str) -> tuple[int, int]:
    """`from-to` as two message seqs, lowest first (`18-12` is the same range as `12-18`)."""
    low, dash, high = value.partition("-")
    if not dash or not SEQ.fullmatch(low) or not SEQ.fullmatch(high):
        raise HTTPException(
            400, f"invalid message range {value!r}: use <from>-<to> (at most nine digits each), e.g. 12-18"
        )
    return min(int(low), int(high)), max(int(low), int(high))


def thread_url(settings: Settings, target_type: str, target_id: str) -> str:
    """The page of a (normalised) comment thread: the run, the sample, the branch, the message or the range of
    messages (`#msg-<from>-<to>`; the links the MCP tools give, `cosmos.mcp.registry.message_url`), the study
    or its claim; with `panel=threads&thread=<target_type>:<target_id>` before the fragment, so the link opens
    the thread. An ask's own page needs its row (`asks.ask_url`); without it, the app's home with the ask."""
    if target_type == "ask":
        return f"{settings.public_url}/?{urlencode({'panel': 'ask', 'ask': target_id})}"
    return threads.with_thread(_page_url(settings, target_type, target_id), target_type, target_id)


def _page_url(settings: Settings, target_type: str, target_id: str) -> str:
    if target_type == "block":
        from cosmos.reports.threads import block_route

        return f"{settings.public_url}{block_route(target_id)}"
    if target_type == "run":
        return settings.run_url(target_id)
    if target_type in ("study", "claim"):
        slug, _, idx = target_id.rpartition(":") if target_type == "claim" else (target_id, "", "")
        study = f"{settings.public_url}/studies/{quote(slug, safe='')}"
        return study if target_type == "study" else f"{study}?tab=claims#claim-{idx}"
    parts = target_id.split(":")
    sample = f"{settings.public_url}/samples/{parts[0]}"
    if target_type == "sample":
        return sample
    branch = f"{sample}?{urlencode({'branch': parts[1]})}"
    return branch if target_type == "branch" else f"{branch}#msg-{parts[2]}"


def thread_label(target_type: str, target_id: str, *, study: Study | None = None) -> str:
    """How an agent's notification names a thread: "run k7q2m4xa", "branch-1 of sample 12", "message #4 of
    ...", "messages #12–18 of ...", "study <name>", "claim 3 of <study>" (the slug without `study`)."""
    parts = target_id.split(":")
    if target_type == "ask":
        return "a private question"
    if target_type == "run":
        return f"run {target_id}"
    if target_type == "block":
        from cosmos.reports.threads import block_name

        return block_name(target_id)
    if target_type in ("study", "claim"):
        slug, _, idx = target_id.rpartition(":") if target_type == "claim" else (target_id, "", "")
        name = (study.name if study is not None else "") or slug
        return f"study {name}" if target_type == "study" else f"claim {idx} of {name}"
    if target_type == "sample":
        return f"sample {parts[0]}"
    if target_type == "branch":
        return f"{parts[1]} of sample {parts[0]}"
    if target_type == "range":
        low, _, high = parts[2].partition("-")
        return f"messages #{low}–{high} on {parts[1]} of sample {parts[0]}"
    return f"message #{parts[2]} on {parts[1]} of sample {parts[0]}"


AUTHORS = (joinedload(Comment.author), joinedload(Comment.author_agent).joinedload(Agent.owner))


def _veiled(db: Session, caller: Caller, comment: Comment) -> bool:
    """Whether the comment sits in a thread veiled for the caller (spec 15 §4.12): it is then as a comment
    that does not exist, for an admin and for its author too."""
    if comment.study_id is None:
        return False
    study = db.get(Study, comment.study_id)
    return threads.veiled(db, threads.viewer_id(caller), comment.target_type, comment.target_id, study)


def _editable(db: Session, comment_id: int, caller: Caller) -> tuple[Comment, str | None, str]:
    row = db.execute(
        select(Comment, Run, Project.slug)
        .outerjoin(Run, Run.id == Comment.run_id)
        .join(Project, Project.id == Comment.project_id)
        .where(Comment.id == comment_id, Comment.deleted_at.is_(None))
        .options(*AUTHORS)
    ).first()
    if (
        row is None
        or (row[1] is not None and row[1].deleted_at is not None)
        or not caller.can(row[0].project_id)
        or _veiled(db, caller, row[0])
        or asks.private(row[0])  # an ask's comments go with the ask (`DELETE /api/asks/{id}`)
    ):
        raise HTTPException(404, "comment not found")
    comment, run, project = row
    agent = comment.author_agent
    own = comment.author_id == caller.user.id or (agent is not None and agent.owner_id == caller.user.id)
    if not own and not caller.can(comment.project_id, "admin"):
        raise HTTPException(403, "you can only change your own comments (and your agents')")
    return comment, run.slug if run else None, project


def comments_json(
    db: Session, found: list[Comment], project: str, caller: Caller | None = None
) -> list[dict]:
    """`Comment`s, each with its run's and study's slugs and its thread's status (`thread_status`); the
    caller's `can_stop` and `can_again` on its mention states, and an agent's answer's `turn`."""
    states = mentions.mention_states(db, [c.id for c in found], caller)
    turns = mentions.turns(db, [c.id for c in found if c.author_agent_id is not None])
    status = threads.status_of(db, found)
    run_ids, study_ids = {c.run_id for c in found if c.run_id}, {c.study_id for c in found if c.study_id}
    runs = dict(db.execute(select(Run.id, Run.slug).where(Run.id.in_(run_ids))).all())
    studies = dict(db.execute(select(Study.id, Study.slug).where(Study.id.in_(study_ids))).all())
    return [
        {
            **comment_json(
                c, runs.get(c.run_id) if c.run_id else None, project, states.get(c.id), turns.get(c.id)
            ),
            "study_slug": studies.get(c.study_id) if c.study_id else None,
            "thread_status": status.get((c.target_type, c.target_id), "open"),
        }
        for c in found
    ]


@router.get("/api/comments")
def get_comments(
    caller: CallerDep,
    db: DbSession,
    target_type: TargetType | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
    study: str | None = None,
    doc: str | None = None,
) -> dict:
    """One target's comments, a run's (every target in it), a sample's (the sample itself, its branches,
    their messages and ranges of them: what the transcript shows, in one request), a study's (its own
    thread and its claims'), or a report document's block comments (`doc`), veiled threads left out."""
    if doc:
        return doc_comments(db, caller, doc)
    return list_comments(caller, db, target_type, target_id, run, sample, study)


def list_comments(
    caller: Caller,
    db: Session,
    target_type: str | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
    study: str | None = None,
    *,
    veil: bool = True,
) -> dict:
    """`GET /api/comments`. With `veil` (not for the MCP tools, which stay outside it), veiled threads are left
    out of a study's comments and 404 by target."""
    query = (
        select(Comment)
        .where(Comment.deleted_at.is_(None), Comment.target_type != "ask")
        .options(*AUTHORS)
        .order_by(Comment.created_at, Comment.id)
    )
    if run:
        the_run = get_run(db, run, caller)
        query = query.where(Comment.run_id == the_run.id)
        project = the_run.project.slug
    elif sample is not None:
        the_sample, the_run = get_sample(db, sample, caller)
        query = query.where(
            Comment.run_id == the_run.id,
            or_(
                and_(Comment.target_type == "sample", Comment.target_id == str(the_sample.id)),
                and_(
                    Comment.target_type.in_(SAMPLE_PARTS),
                    Comment.target_id.startswith(f"{the_sample.id}:"),
                ),
            ),
        )
        project = the_run.project.slug
    elif study:
        from cosmos.api.studies import get_study

        the_study = get_study(db, study, caller)
        query = query.where(Comment.study_id == the_study.id, Comment.target_type.in_(("study", "claim")))
        project = the_study.project.slug
    elif target_type and target_id:
        target = resolve_target(db, target_type, target_id, caller, veil=veil)
        query = query.where(Comment.target_type == target_type, Comment.target_id == target.id)
        project = target.project_slug
    else:
        raise HTTPException(400, "pass ?run=<slug>, ?sample=<id>, ?study=<slug> or ?target_type=&target_id=")
    found = list(db.scalars(query))
    if veil:
        hide = threads.Veil(db, threads.viewer_id(caller))
        found = [c for c in found if not hide.hides(c.target_type, c.target_id, c.study_id)]
    return {"items": comments_json(db, found, project, caller)}


def _check_parent(
    db: Session, parent_id: int, project_id: int, target_type: str, target_id: str, caller: Caller | None
) -> Comment:
    """The comment a new one answers: live, in the same thread (404 when it is not there, and when it is in
    a thread veiled for `caller`, so a reply cannot tell that it exists; None: the veil is not asked)."""
    parent = db.get(Comment, parent_id)
    if parent is None or parent.deleted_at is not None or parent.project_id != project_id:
        raise HTTPException(404, "the comment you answer was not found")
    if (parent.target_type, parent.target_id) != (target_type, target_id):
        if caller is not None and _veiled(db, caller, parent):
            raise HTTPException(404, "the comment you answer was not found")
        raise HTTPException(422, "a reply belongs to the thread of the comment it answers")
    return parent


def _block_anchor(db: Session, target_type: str, target_id: str) -> dict | None:
    """`comments.anchor` of a new block comment, written here and never taken from the request (spec 16
    §4.7); None for every other target."""
    if target_type != "block":
        return None
    from cosmos.reports.threads import new_anchor

    return new_anchor(db, target_id)


def _thread_link(
    db: Session, settings: Settings, target_type: str, target_id: str, study: Study | None
) -> tuple[str, str]:
    """The thread's URL and how a notification names it; a block's from its document (spec 16's
    `block_label`), with `panel=threads&thread=…` before the fragment."""
    if target_type != "block":
        return thread_url(settings, target_type, target_id), thread_label(target_type, target_id, study=study)
    from cosmos.reports.threads import block_label

    route, label = block_label(db, target_id)
    return threads.with_thread(f"{settings.public_url}{route}", target_type, target_id), label


def doc_comments(db: Session, caller: Caller, doc: str, *, veil: bool = True) -> dict:
    """`GET /api/comments?doc=`: every block comment of a document (spec 16 §4.7), each with `block`, the
    anchor its thread lands on now (null: an orphan). 404 for a document the caller does not reach; threads
    on a study's document are left out for a member who has not seen the study."""
    from cosmos.reports.access import reaches_doc
    from cosmos.reports.threads import document, in_doc, place_blocks

    found = document(db, doc) if reaches_doc(db, caller, doc) else None
    if found is None:
        raise HTTPException(404, "document not found")
    rows = list(
        db.scalars(
            select(Comment)
            .where(
                Comment.deleted_at.is_(None),
                Comment.project_id == found.project_id,
                Comment.target_type == "block",
                in_doc(Comment.target_id, doc),
            )
            .options(*AUTHORS)
            .order_by(Comment.created_at, Comment.id)
        )
    )
    if veil:
        hide = threads.Veil(db, threads.viewer_id(caller))
        rows = [c for c in rows if not hide.hides(c.target_type, c.target_id, c.study_id)]
    places = place_blocks(db, doc, [c.target_id for c in rows])
    project = db.get(Project, found.project_id)
    assert project is not None
    items = comments_json(db, rows, project.slug, caller)
    return {"items": [{**item, "block": places.get(item["target_id"], (None, 0))[0]} for item in items]}


def add_comment(
    db: Session,
    caller: Caller,
    target_type: str,
    target_id: str,
    body: str,
    *,
    settings: Settings,
    via: str | None = None,
    grant_id: int | None = None,
    api_token_id: int | None = None,
    agent: Agent | None = None,
    parent_id: int | None = None,
    answering_depth: int | None = None,
    answering: Mention | None = None,
    commit: bool = True,
    veil: bool | None = None,
    ask: Ask | None = None,
) -> dict:
    """Post a comment as the caller, or as `agent` (whose caller is its owner's, limited to its project);
    commits unless `commit` is false (then it flushes). `via` names the app or runner that posted it, with
    the OAuth grant or API token it used over MCP. `parent_id` is the comment it answers.

    Its `@handle`s wake agents and notify people (`cosmos.agents.mentions`, the one mention parser); then
    those who wrote in its thread are told of a reply (`notifications.comment_posted`), each person once.
    `answering_depth` is the chain depth of the mention an agent answers (`cosmos.agents.inbox.reply`, which
    tells the person it answers itself), so the agents its reply mentions sit one deeper; None works it out.
    `answering` is that mention: the agents its reply mentions are woken on behalf of whom it was made for.
    A new comment reopens a resolved thread. `veil` (default: when no agent posts; an agent answers where it
    was asked) makes a veiled study-bound thread 404. A comment in a private ask (`ask`) comes only from the asks
    API and `inbox.reply` (`_ask_comment`).
    """
    text = comment_text(body)
    if target_type == "ask":
        if ask is None or target_id.strip() != str(ask.id):
            raise HTTPException(422, ASK_REFUSED)
        return _ask_comment(
            db,
            caller,
            ask,
            text,
            via=via,
            grant_id=grant_id,
            api_token_id=api_token_id,
            agent=agent,
            parent_id=parent_id,
            commit=commit,
        )
    veil = agent is None if veil is None else veil
    target = resolve_target(db, target_type, target_id.strip(), caller, veil=veil, anchoring=True)
    normalised, run, project_id = target.id, target.run, target.project_id
    if agent is not None:
        mentions.check_agent_comment(
            db, agent, project_id, target_type, normalised, reply=parent_id is not None
        )
    parent = None
    if parent_id:
        parent = _check_parent(db, parent_id, project_id, target_type, normalised, caller if veil else None)
    found = mentions.resolve(db, settings, project_id, text)
    if agent is None:
        mentions.refuse_disabled(found)
    depth = mentions.chain_depth(db, agent, project_id, target_type, normalised, answering_depth)
    anchor = _block_anchor(db, target_type, normalised)
    comment = Comment(
        project_id=project_id,
        author_id=None if agent is not None else caller.user.id,
        author_agent_id=agent.id if agent is not None else None,
        target_type=target_type,
        target_id=normalised,
        run_id=run.id if run is not None else None,
        study_id=target.study.id if target.study is not None else None,
        anchor=anchor,
        body=text,
        via=via,
        oauth_grant_id=grant_id,
        api_token_id=api_token_id,
        mentions=mentions.stored(found, agent, depth),
        parent_id=parent_id,
    )
    db.add(comment)
    db.flush()
    db.refresh(comment)  # loads the author for the notifications
    reopened = threads.reopen_by_reply(db, comment)
    mentions.create_mentions(db, comment, found, author=agent, depth=depth, answering=answering)
    url, where = _thread_link(db, settings, target_type, normalised, target.study)
    told = mentions.notify_people(db, comment, found, url, where)
    if agent is not None and answering_depth is not None and parent is not None and parent.author_id:
        told.add(parent.author_id)  # the person the agent answers hears it from `inbox.reply`
    notifications.comment_posted(db, settings, comment, run, told=told)
    threads.emit_comment(db, comment, "posted", reopened=reopened)
    if commit:
        db.commit()
    else:
        db.flush()
    return comments_json(db, [comment], target.project_slug, caller)[0]


def _ask_comment(
    db: Session,
    caller: Caller,
    ask: Ask,
    text: str,
    *,
    via: str | None,
    grant_id: int | None,
    api_token_id: int | None,
    agent: Agent | None,
    parent_id: int | None,
    commit: bool,
) -> dict:
    """A comment in a private ask (spec 15 §4.11): the asker's question or its agent's answer. It wakes and
    notifies nobody: its `@handle`s stay text (`mentions: []`; the asks API mentions the ask's agent itself),
    nobody is told of a reply (`inbox.reply` tells the asker of an answer), and it is written to the ask's own
    stream only."""
    target_id = str(ask.id)
    if agent is not None:
        mentions.check_agent_comment(db, agent, ask.project_id, "ask", target_id, reply=parent_id is not None)
    if parent_id:
        _check_parent(db, parent_id, ask.project_id, "ask", target_id, None)
    comment = Comment(
        project_id=ask.project_id,
        author_id=None if agent is not None else caller.user.id,
        author_agent_id=agent.id if agent is not None else None,
        target_type="ask",
        target_id=target_id,
        ask_id=ask.id,
        body=text,
        via=via,
        oauth_grant_id=grant_id,
        api_token_id=api_token_id,
        mentions=[],
        parent_id=parent_id,
    )
    db.add(comment)
    db.flush()
    db.refresh(comment)
    ask.updated_at = utcnow()
    asks.emit(db, ask, [{"type": "comment", "id": comment.id, "action": "posted"}])
    if commit:
        db.commit()
    else:
        db.flush()
    project = db.get(Project, ask.project_id)
    assert project is not None
    return comments_json(db, [comment], project.slug, caller)[0]


@router.post("/api/comments", status_code=201)
def create_comment(body: CommentCreate, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """Post a comment; the people and agents it mentions (`@handle`) and those who wrote in its thread are
    told. A comment in a resolved thread reopens it. An ask's messages go through the asks API (422)."""
    if body.target_type == "ask":
        raise HTTPException(422, ASK_REFUSED)
    return add_comment(
        db, caller, body.target_type, body.target_id, body.body, settings=settings, parent_id=body.parent_id
    )


@router.patch("/api/comments/{comment_id}")
def edit_comment(
    comment_id: int, body: CommentEdit, caller: CallerDep, db: DbSession, settings: SettingsDep
) -> dict:
    """Change a comment's text; the notifications about it carry the new text. An edit wakes and notifies
    nobody new: it keeps the mentions of those the comment mentioned when it was posted, at their places in
    the new text."""
    comment, _, project = _editable(db, comment_id, caller)
    text = comment_text(body.body)
    before = {(m.get("kind"), m.get("id")) for m in comment.mentions or [] if isinstance(m, dict)}
    found = mentions.resolve(db, settings, comment.project_id, text)
    comment.body = text
    comment.mentions = [m.json() for m in found if (m.kind, m.id) in before]
    comment.edited_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    threads.emit_comment(db, comment, "edited")
    db.commit()
    return comments_json(db, [comment], project, caller)[0]


@router.delete("/api/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: int, caller: CallerDep, db: DbSession) -> Response:
    """Delete a comment; the mentions and replies it caused go with it."""
    comment, _, _ = _editable(db, comment_id, caller)
    comment.deleted_at = utcnow()
    db.flush()
    notifications.comment_changed(db, comment)
    threads.emit_comment(db, comment, "deleted")
    db.commit()
    return Response(status_code=204)
