"""Highlights (docs/specs/08-researcher-ux.md "Highlights board"): a quote from a transcript saved with tags
and a note, collected on a board per project and exported for a write-up.

The functions here are what the HTTP API (`cosmos.api.highlights`) and the MCP tools `add_highlight` and
`list_highlights` (docs/specs/04-mcp-server.md) call; each takes the `Caller`, so a highlight is only ever
read or written in a project the caller can open (404 otherwise, as for its sample).

A person's highlight counts at once (its author confirmed it). One that came through an MCP client (`via`)
or from an agent (`agent_id`, docs/specs/05-agents.md) is a proposal: it shows who proposed it and stays out
of the board and the exports (`confirmed="true"`, the default filter) until someone in the project
confirms it, which tells its author, or says it is not right (docs/specs/12-l2-review.md §12.4), which keeps it
on record but out of the unconfirmed list for good.
"""

from __future__ import annotations

import csv
import io
import json
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException
from pydantic_core import to_jsonable_python
from sqlalchemy import ColumnElement, Select, delete, func, or_, select, true
from sqlalchemy.orm import Session, joinedload

from cosmos import notifications
from cosmos.api.shapes import get_branch, get_sample, refuse_live_anchor
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.ingest.load import RehydrateError, rehydrate_sample
from cosmos.links import message_path
from cosmos.models import Agent, Highlight, Message, Project, ProjectTag, Run, Sample, User
from cosmos.projects import Caller
from cosmos.scan import scan_text
from cosmos.storage import BlobStore

MAX_QUOTE = 2000
MAX_NOTE = 4000
MAX_TAGS = 12
MAX_EXPORT = 5000
MAX_SEQ = 2**31 - 1
"""The largest message seq a highlight can name (the column is an integer)."""
TAG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._:-]{0,39}$")
TAG_COLORS = ("gray", "blue", "green", "amber", "red", "violet", "teal", "pink")
"""Colour names, not values: the web app maps each to a light and a dark theme colour."""
UNTAGGED = "Untagged"
Confirmed = Literal["true", "false", "any"]
ExportFormat = Literal["md", "csv", "jsonl"]
MEDIA_TYPES = {
    "md": "text/markdown; charset=utf-8",
    "csv": "text/csv; charset=utf-8",
    "jsonl": "application/x-ndjson; charset=utf-8",
}
MD_INLINE = re.compile(r"[\\`*\[\]<>&|~]|(?<![^\W_])_|_(?![^\W_])")
"""Characters Markdown reads as markup anywhere in a line (an underscore inside a word is plain)."""
MD_LINE_START = re.compile(r"^([ \t]*)(?:([#+=-])|([0-9]+)([.)]))", re.MULTILINE)
"""What makes a line a heading, a list item or a rule."""


@dataclass(frozen=True)
class HighlightFilters:
    """The board's filters (`GET /api/highlights` and its export take the same)."""

    project: str | None = None
    run: str | None = None
    sample: int | None = None
    branch: str | None = None
    tag: str | None = None
    author: str | None = None
    """A user's login."""
    scenario: str | None = None
    condition: str | None = None
    q: str | None = None
    """Words in the quote or the note."""
    confirmed: Confirmed = "true"
    """`true`: what counts on the board; `false`: proposals waiting for a person (not the ones a member said
    are not right); `any`: all of them, rejected proposals included."""


@dataclass
class HighlightRow:
    """A highlight with the names of where it is."""

    highlight: Highlight
    project: str
    run_slug: str
    run_name: str
    scenario: str
    condition: str
    epoch: int


# --- checks ---------------------------------------------------------------------------------


def normalise_tags(tags: Iterable[str]) -> list[str]:
    """Lower-cased tags without duplicates, in the order given; 422 for one that is not a tag."""
    seen: dict[str, None] = {}
    for raw in tags:
        tag = str(raw).strip().lower().lstrip("#")
        if not TAG_PATTERN.match(tag):
            raise HTTPException(
                422, f"{raw!r} is not a tag: up to 40 lower-case letters, digits, '-', '_', '.' or ':'"
            )
        seen.setdefault(tag, None)
    if len(seen) > MAX_TAGS:
        raise HTTPException(422, f"a highlight has at most {MAX_TAGS} tags")
    return list(seen)


def _no_secret(field: str, text: str) -> None:
    if (label := scan_text(text)) is not None:
        raise HTTPException(422, f"the {field} contains a secret matching pattern {label}; not saved")


def _note(note: str) -> str:
    note = note.strip()
    if len(note) > MAX_NOTE:
        raise HTTPException(422, f"a note has at most {MAX_NOTE} characters")
    _no_secret("note", note)
    return note


def _locate(content: str, quote: str, start: int | None, end: int | None) -> tuple[int | None, int | None]:
    """Where the quote is in the message: the given offsets when they hold it, else its first occurrence."""
    if not quote:
        return None, None
    if (
        start is not None
        and end is not None
        and 0 <= start < end <= len(content)
        and content[start:end] == quote
    ):
        return start, end
    found = content.find(quote)
    return (found, found + len(quote)) if found >= 0 else (None, None)


# --- writing --------------------------------------------------------------------------------


def create_highlight(
    db: Session,
    caller: Caller,
    *,
    sample_id: int,
    branch_key: str,
    seq_from: int,
    seq_to: int | None = None,
    quote: str | None = None,
    quote_start: int | None = None,
    quote_end: int | None = None,
    tags: Iterable[str] = (),
    note: str = "",
    via: str | None = None,
    agent_id: int | None = None,
    store: BlobStore | None = None,
    max_log_bytes: int | None = None,
) -> Highlight:
    """Save a highlight on messages `seq_from`..`seq_to` of a branch the caller can see (committed).

    Without `quote` the highlight quotes the start of message `seq_from`. A highlight that came through an
    MCP client (`via`) or from an agent (`agent_id`, which then is its author instead of the caller) waits
    for a person to confirm it. Both ends must be messages on the branch: the messages of a compacted
    sample are restored from its log in `store` first (without a store, that is a 409).
    """
    sample, run = get_sample(db, sample_id, caller)
    branch = get_branch(db, sample, branch_key, caller)
    refuse_live_anchor(sample, run, "a highlight")
    seq_to = seq_from if seq_to is None else seq_to
    if not 0 <= seq_from <= seq_to <= MAX_SEQ:
        raise HTTPException(422, "seq_to must be at or after seq_from (both 0 or more)")
    if sample.compacted:
        _restore(db, store, sample, max_log_bytes)
    found = {
        m.seq: m
        for m in db.scalars(
            select(Message).where(
                Message.sample_fk == sample.id,
                Message.branch_key == branch.branch_key,
                Message.seq.in_({seq_from, seq_to}),
            )
        )
    }
    first = found.get(seq_from)
    if first is None or seq_to not in found:
        missing = seq_from if first is None else seq_to
        raise HTTPException(422, f"message #{missing} is not on {branch.branch_key}")
    text = (quote or "").strip() or first.content.strip()[:MAX_QUOTE]
    if len(text) > MAX_QUOTE:
        raise HTTPException(422, f"a quote has at most {MAX_QUOTE} characters")
    _no_secret("quote", text)
    start, end = _locate(first.content, text, quote_start, quote_end)
    proposal = via is not None or agent_id is not None
    row = Highlight(
        project_id=run.project_id,
        run_id=run.id,
        sample_id=sample.id,
        branch_key=branch.branch_key,
        seq_from=seq_from,
        seq_to=seq_to,
        message_kind=first.kind,
        agent=first.agent if first.kind == "agent" else None,
        message_author=first.author or None,
        quote=text,
        quote_start=start,
        quote_end=end,
        tags=normalise_tags(tags),
        note=_note(note),
        author_id=None if agent_id is not None else caller.user.id,
        author_agent_id=agent_id,
        via=via,
        confirmed_by=None if proposal else caller.user.id,
    )
    db.add(row)
    db.commit()
    return row


def _restore(db: Session, store: BlobStore | None, sample: Sample, max_log_bytes: int | None) -> None:
    """Bring back the messages of a compacted sample, so a highlight is checked against them (commits)."""
    if store is None:
        raise HTTPException(
            409, "the messages of this sample were compacted: open the sample to restore them"
        )
    try:
        rehydrate_sample(db, store, sample.id, max_log_bytes=max_log_bytes)
    except RehydrateError as exc:
        raise HTTPException(
            409, f"the messages of this sample were compacted and could not be restored: {exc}"
        ) from exc
    db.refresh(sample)


def get_highlight(db: Session, caller: Caller, highlight_id: int) -> Highlight:
    """A live highlight of a live run in a project the caller can open (404 otherwise)."""
    row = db.execute(
        select(Highlight, Run)
        .join(Run, Run.id == Highlight.run_id)
        .where(Highlight.id == highlight_id, Highlight.deleted_at.is_(None))
        .options(
            joinedload(Highlight.author), joinedload(Highlight.confirmer), joinedload(Highlight.rejecter)
        )
    ).first()
    if (
        row is None
        or row[1].deleted_at is not None
        or not caller.can(row[0].project_id)
        or caller.hides(row[1])
    ):
        raise HTTPException(404, "highlight not found")
    return row[0]


def _editable(db: Session, caller: Caller, highlight_id: int) -> Highlight:
    """Its author, the owner of the agent that proposed it (as for the agent's comments) or a project admin."""
    row = get_highlight(db, caller, highlight_id)
    agent = db.get(Agent, row.author_agent_id) if row.author_agent_id is not None else None
    own = row.author_id == caller.user.id or (agent is not None and agent.owner_id == caller.user.id)
    if not own and not caller.can(row.project_id, "admin"):
        raise HTTPException(
            403, "only its author (or its agent's owner) or a project admin can change a highlight"
        )
    return row


def update_highlight(
    db: Session,
    caller: Caller,
    highlight_id: int,
    *,
    tags: Iterable[str] | None = None,
    note: str | None = None,
) -> Highlight:
    """Change a highlight's tags or note (its author, its agent's owner or a project admin; committed)."""
    row = _editable(db, caller, highlight_id)
    if tags is not None:
        row.tags = normalise_tags(tags)
    if note is not None:
        row.note = _note(note)
    row.updated_at = utcnow()
    db.commit()
    return row


def delete_highlight(db: Session, caller: Caller, highlight_id: int) -> None:
    """Soft-delete a highlight (its author, its agent's owner or a project admin; committed)."""
    row = _editable(db, caller, highlight_id)
    row.deleted_at = utcnow()
    db.commit()


def confirm_highlight(db: Session, settings: Settings, caller: Caller, highlight_id: int) -> Highlight:
    """A person in the project vouches for a proposed highlight, so it counts on the board; its author hears
    of it (`highlight_confirmed`) when that is someone else. Confirming twice changes nothing; a proposal a
    member said is not right cannot be confirmed (409)."""
    row = get_highlight(db, caller, highlight_id)
    if row.confirmed_by is not None:
        return row
    if row.rejected_at is not None:
        raise HTTPException(409, "this proposal was marked not right, so it can no longer be confirmed")
    now = utcnow()
    row.confirmed_by = caller.user.id
    row.confirmed_at = now
    row.updated_at = now
    db.flush()
    author = row.author
    if (
        author is not None
        and author.id != caller.user.id
        and notifications.can_open(db, settings, author, row.project_id)
    ):
        sample = db.get(Sample, row.sample_id)
        where = f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}" if sample else ""
        run = db.get(Run, sample.run_id) if sample else None
        notifications.notify(
            db,
            author.id,
            row.project_id,
            "highlight_confirmed",
            {
                "highlight_id": row.id,
                "confirmed_by": caller.user.login,
                "sample_id": row.sample_id,
                "where": f"{where} · {row.branch_key} #{row.seq_from}",
                "tags": list(row.tags),
                "run_slug": run.slug if run else None,
                "run_name": (run.name or None) if run else None,
                "pr": notifications.run_pr(run) if run else None,
            },
            message_path(row.sample_id, row.branch_key, row.message_kind, row.seq_from, row.agent),
        )
    db.commit()
    db.refresh(row)
    return row


def reject_highlight(db: Session, caller: Caller, highlight_id: int) -> Highlight:
    """Any member who can confirm a proposal says it is not right (docs/specs/12-l2-review.md §12.4): it leaves
    the unconfirmed list and stays on record (`rejected_by`, `rejected_at`). Rejecting twice changes nothing; a
    confirmed highlight cannot be rejected (409). Committed."""
    row = get_highlight(db, caller, highlight_id)
    if row.rejected_at is not None:
        return row
    if row.confirmed_by is not None:
        raise HTTPException(
            409, "this highlight is confirmed: only a proposal waiting for a person can be rejected"
        )
    now = utcnow()
    row.rejected_by = caller.user.id
    row.rejected_at = now
    row.updated_at = now
    db.commit()
    db.refresh(row)
    return row


# --- reading --------------------------------------------------------------------------------


def _filtered(caller: Caller, filters: HighlightFilters, query: Select) -> Select:
    """`query` (over highlights joined to their run and sample) narrowed to the caller's projects and the
    filters."""
    clauses = [
        Highlight.deleted_at.is_(None),
        Run.deleted_at.is_(None),
        Highlight.project_id.in_(caller.scope(filters.project)),
        caller.shown_runs(),
    ]
    if filters.confirmed == "true":
        clauses.append(Highlight.confirmed_by.is_not(None))
    elif filters.confirmed == "false":
        clauses += [Highlight.confirmed_by.is_(None), Highlight.rejected_at.is_(None)]
    if filters.run:
        clauses.append(Run.slug == filters.run)
    if filters.sample is not None:
        clauses.append(Highlight.sample_id == filters.sample)
    if filters.branch:
        clauses.append(Highlight.branch_key == filters.branch)
    if filters.tag:
        clauses.append(Highlight.tags.contains([filters.tag.strip().lower().lstrip("#")]))
    if filters.author:
        authored = select(User.id).where(func.lower(User.login) == filters.author.strip().lstrip("@").lower())
        clauses.append(Highlight.author_id.in_(authored))
    if filters.scenario:
        clauses.append(Sample.scenario == filters.scenario)
    if filters.condition:
        clauses.append(Sample.condition == filters.condition)
    if filters.q and filters.q.strip():
        words = filters.q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        clauses.append(or_(Highlight.quote.ilike(f"%{words}%"), Highlight.note.ilike(f"%{words}%")))
    return (
        query.join(Run, Run.id == Highlight.run_id)
        .join(Sample, Sample.id == Highlight.sample_id)
        .where(*clauses)
    )


def list_highlights(
    db: Session, caller: Caller, filters: HighlightFilters | None = None, limit: int = 100, offset: int = 0
) -> tuple[list[HighlightRow], int]:
    """The highlights matching `filters` in projects the caller can open, newest first, and how many match."""
    filters = filters or HighlightFilters()
    total = db.scalar(_filtered(caller, filters, select(func.count(Highlight.id))))
    rows = db.execute(
        _filtered(
            caller,
            filters,
            select(
                Highlight, Run.project_id, Run.slug, Run.name, Sample.scenario, Sample.condition, Sample.epoch
            ),
        )
        .options(
            joinedload(Highlight.author), joinedload(Highlight.confirmer), joinedload(Highlight.rejecter)
        )
        .order_by(Highlight.created_at.desc(), Highlight.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [
        HighlightRow(h, caller.slug(project_id), slug, name, scenario, condition, epoch)
        for h, project_id, slug, name, scenario, condition, epoch in rows
    ], total or 0


def _tag_counts(db: Session, query: Select) -> dict[str, int]:
    """{tag: highlights} over the highlights `query` selects (as `select(Highlight.tags)`)."""
    tags = query.add_columns(func.unnest(Highlight.tags).label("tag")).subquery()
    rows = db.execute(
        select(tags.c.tag, func.count()).group_by(tags.c.tag).order_by(func.count().desc(), tags.c.tag)
    )
    return dict(rows.all())


def facets(db: Session, caller: Caller, filters: HighlightFilters) -> dict[str, Any]:
    """What the board's filters can pick, counted over the projects in scope and the `confirmed` filter only,
    so every choice stays listed whatever else is picked."""
    scope = HighlightFilters(project=filters.project, confirmed=filters.confirmed)
    runs = db.execute(
        _filtered(caller, scope, select(Run.slug, Run.name, func.count(Highlight.id)))
        .group_by(Run.slug, Run.name, Run.created_at)
        .order_by(Run.created_at.desc())
    ).all()
    scenarios = db.execute(
        _filtered(caller, scope, select(Sample.scenario, func.count(Highlight.id)))
        .group_by(Sample.scenario)
        .order_by(Sample.scenario)
    ).all()
    by_author = dict(
        db.execute(
            _filtered(caller, scope, select(Highlight.author_id, func.count(Highlight.id)))
            .where(Highlight.author_id.is_not(None))
            .group_by(Highlight.author_id)
        ).all()
    )
    logins = dict(db.execute(select(User.id, User.login).where(User.id.in_(list(by_author)))).all())
    authors = sorted(
        ((logins[uid], n) for uid, n in by_author.items() if uid in logins), key=lambda a: (-a[1], a[0])
    )
    unconfirmed = db.scalar(
        _filtered(caller, replace(scope, confirmed="false"), select(func.count(Highlight.id)))
    )
    return {
        "tags": _tag_counts(db, _filtered(caller, scope, select(Highlight.id))),
        "runs": [{"slug": slug, "name": name or None, "count": n} for slug, name, n in runs],
        "scenarios": dict(scenarios),
        "authors": dict(authors),
        "unconfirmed": unconfirmed or 0,
    }


def agent_handles(db: Session, agent_ids: set[int]) -> dict[int, tuple[str, str]]:
    """The handles and owners' logins of the agents that proposed highlights (docs/specs/05-agents.md), by
    agent id."""
    if not agent_ids:
        return {}
    rows = db.execute(
        select(Agent.id, Agent.handle, User.login)
        .join(User, User.id == Agent.owner_id)
        .where(Agent.id.in_(agent_ids))
    )
    return {agent_id: (handle, owner) for agent_id, handle, owner in rows}


def _person(user: User | None) -> dict[str, Any] | None:
    return {"login": user.login, "avatar_url": user.avatar_url} if user is not None else None


def highlight_json(
    row: HighlightRow, settings: Settings, handles: dict[int, tuple[str, str]] | None = None
) -> dict[str, Any]:
    h = row.highlight
    if h.author_agent_id is not None:
        handle, owner = (handles or {}).get(h.author_agent_id) or (f"agent-{h.author_agent_id}", None)
        author: dict[str, Any] = {"kind": "agent", "login": handle, "avatar_url": None, "owner": owner}
    elif h.author is not None:
        author = {"kind": "user", **(_person(h.author) or {})}
    else:
        author = {"kind": "user", "login": "deleted user", "avatar_url": None}
    return {
        "id": h.id,
        "project": row.project,
        "run_slug": row.run_slug,
        "run_name": row.run_name or None,
        "sample_id": h.sample_id,
        "scenario": row.scenario,
        "condition": row.condition,
        "epoch": row.epoch,
        "branch_key": h.branch_key,
        "seq_from": h.seq_from,
        "seq_to": h.seq_to,
        "kind": h.message_kind,
        "agent": h.agent,
        "message_author": h.message_author or None,
        "quote": h.quote,
        "quote_start": h.quote_start,
        "quote_end": h.quote_end,
        "tags": list(h.tags or []),
        "note": h.note,
        "author": author,
        "via": h.via,
        "confirmed": h.confirmed_by is not None,
        "confirmed_by": h.confirmer.login if h.confirmer is not None else None,
        "rejected": h.rejected_at is not None,
        "rejected_by": h.rejecter.login if h.rejecter is not None else None,
        "rejected_at": h.rejected_at,
        "created_at": h.created_at,
        "updated_at": h.updated_at,
        "url": settings.public_url
        + message_path(h.sample_id, h.branch_key, h.message_kind, h.seq_from, h.agent),
    }


def row_for(db: Session, caller: Caller, highlight: Highlight) -> HighlightRow:
    """The `HighlightRow` of one highlight the caller can see."""
    run = db.get(Run, highlight.run_id)
    sample = db.get(Sample, highlight.sample_id)
    assert run is not None and sample is not None
    return HighlightRow(
        highlight,
        caller.slug(run.project_id),
        run.slug,
        run.name,
        sample.scenario,
        sample.condition,
        sample.epoch,
    )


# --- tags -----------------------------------------------------------------------------------


def project_tags(
    db: Session, project: Project, shown: ColumnElement[bool] | None = None
) -> list[dict[str, Any]]:
    """The project's tag vocabulary with how many live, confirmed highlights use each tag (`count`) and how
    many times runs, samples, branches and messages carry it (`tagged`, docs/specs/13-tags.md), A to Z; then
    the tags in use that are not in it (colour `gray`, `defined` false). With `shown` (`Caller.shown_runs`),
    only the runs it shows count."""
    from cosmos.tags import counts as tag_counts  # cosmos.tags reads TAG_PATTERN from here

    used = _tag_counts(
        db,
        select(Highlight.id)
        .join(Run, Run.id == Highlight.run_id)
        .where(
            Highlight.project_id == project.id,
            Highlight.deleted_at.is_(None),
            Highlight.confirmed_by.is_not(None),
            Run.deleted_at.is_(None),
            true() if shown is None else shown,
        ),
    )
    tagged = tag_counts(db, project.id, shown)
    rows = db.scalars(select(ProjectTag).where(ProjectTag.project_id == project.id).order_by(ProjectTag.tag))
    items = [
        {
            "tag": t.tag,
            "color": t.color,
            "description": t.description,
            "count": used.pop(t.tag, 0),
            "tagged": tagged.pop(t.tag, 0),
            "defined": True,
        }
        for t in rows
    ]
    items += [
        {
            "tag": name,
            "color": "gray",
            "description": "",
            "count": used.get(name, 0),
            "tagged": tagged.get(name, 0),
            "defined": False,
        }
        for name in sorted(set(used) | set(tagged))
    ]
    return items


def set_project_tags(db: Session, project: Project, items: Sequence[dict[str, Any]]) -> None:
    """Replace the project's tag vocabulary (committed). Highlights keep their tags."""
    tags = normalise_tags(item["tag"] for item in items)
    if len(tags) != len(items):
        raise HTTPException(422, "each tag is listed once")
    for item in items:
        if item.get("color", "gray") not in TAG_COLORS:
            raise HTTPException(422, f"a tag colour is one of {', '.join(TAG_COLORS)}")
    db.execute(delete(ProjectTag).where(ProjectTag.project_id == project.id))
    for tag, item in zip(tags, items, strict=True):
        description = str(item.get("description") or "").strip()
        _no_secret("tag description", description)
        db.add(
            ProjectTag(
                project_id=project.id, tag=tag, color=item.get("color", "gray"), description=description
            )
        )
    db.commit()


# --- export ---------------------------------------------------------------------------------


def md_text(text: str) -> str:
    """Text from a transcript or a person for a Markdown file, escaped so that it reads literally: no HTML,
    links, images, emphasis, headings or lists of its own."""
    text = MD_INLINE.sub(lambda m: "\\" + m[0], text)
    return MD_LINE_START.sub(lambda m: f"{m[1]}\\{m[2]}" if m[2] else f"{m[1]}{m[3]}\\{m[4]}", text)


def _place(item: dict[str, Any]) -> str:
    seqs = f"#{item['seq_from']}" + (f"-{item['seq_to']}" if item["seq_to"] != item["seq_from"] else "")
    return f"{item['scenario']} / {item['condition']} / epoch {item['epoch']} · {item['branch_key']} {seqs}"


def _byline(item: dict[str, Any]) -> str:
    author = item["author"]
    by = f"@{author['login']}"
    if author["kind"] == "agent" or item["via"]:
        by += f" (via {item['via']})" if item["via"] else " (agent)"
    if item.get("rejected"):
        by += ", marked not right"
    elif not item["confirmed"]:
        by += ", not confirmed yet"
    return by


def export_markdown(
    items: list[dict[str, Any]], vocabulary: list[dict[str, Any]], title: str, only_tag: str | None
) -> str:
    """One section per tag (the vocabulary's order, then other tags, then the untagged ones), each highlight a
    quote block with its link, who wrote the quoted message, its author and note: ready to paste into a
    write-up. Every text in it but the
    links is escaped (`md_text`): a quote or a note shows as written, never as markup."""
    sections: dict[str, list[dict[str, Any]]] = {}
    for item in items:
        for tag in item["tags"] or [UNTAGGED]:
            if only_tag is None or tag == only_tag:
                sections.setdefault(tag, []).append(item)
    known = [t["tag"] for t in vocabulary if t.get("defined")]
    descriptions = {t["tag"]: t["description"] for t in vocabulary}
    order = [t for t in known if t in sections] + sorted(
        t for t in sections if t not in known and t != UNTAGGED
    )
    if UNTAGGED in sections:
        order.append(UNTAGGED)
    count = len(items)
    lines = [
        f"# Highlights: {md_text(title)}",
        "",
        f"{count} highlight{'' if count == 1 else 's'}, exported from cosmos.",
        "",
    ]
    for tag in order:
        lines += [f"## {md_text(tag)}", ""]
        if descriptions.get(tag):
            lines += [f"_{md_text(descriptions[tag].strip())}_", ""]
        for item in sorted(
            sections[tag],
            key=lambda i: (
                i["run_slug"],
                i["scenario"],
                i["condition"],
                i["epoch"],
                i["branch_key"],
                i["seq_from"],
            ),
        ):
            quote = item["quote"].splitlines() or [""]
            lines += [f"> {md_text(line)}".rstrip() for line in quote]
            said = f"message by {item['message_author']} · " if item.get("message_author") else ""
            lines += ["", f"[{md_text(_place(item))}]({item['url']}) · {md_text(said + _byline(item))}"]
            if item["note"]:
                lines += ["", md_text(item["note"])]
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


CSV_COLUMNS = (
    "id", "project", "run", "run_name", "scenario", "condition", "epoch", "sample_id", "branch", "seq_from", "seq_to",
    "tags", "quote", "note", "author", "via", "confirmed", "created_at", "url", "message_author",
)  # fmt: skip


def _cell(value: Any) -> str:
    """A spreadsheet must not run a cell as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def export_csv(items: list[dict[str, Any]]) -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(CSV_COLUMNS)
    for i in items:
        row = (
            i["id"], i["project"], i["run_slug"], i["run_name"], i["scenario"], i["condition"], i["epoch"],
            i["sample_id"], i["branch_key"], i["seq_from"], i["seq_to"], ";".join(i["tags"]), i["quote"], i["note"],
            i["author"]["login"], i["via"], i["confirmed"], _iso(i["created_at"]), i["url"], i["message_author"],
        )  # fmt: skip
        writer.writerow(_cell(value) for value in row)
    return out.getvalue()


def _iso(value: Any) -> Any:
    """A time as the API writes it (`2026-10-29T12:00:00Z`)."""
    return to_jsonable_python(value) if isinstance(value, datetime) else value


def export_jsonl(items: list[dict[str, Any]]) -> str:
    """One highlight per line, each as `GET /api/highlights` lists it."""
    return "".join(json.dumps(to_jsonable_python(item), ensure_ascii=False) + "\n" for item in items)


def export(
    db: Session, settings: Settings, caller: Caller, filters: HighlightFilters, fmt: ExportFormat
) -> tuple[str, str, str]:
    """(text, media type, file name) of the highlights matching `filters`, at most MAX_EXPORT of them."""
    rows, _ = list_highlights(db, caller, filters, limit=MAX_EXPORT)
    handles = agent_handles(db, {r.highlight.author_agent_id for r in rows if r.highlight.author_agent_id})
    items = [highlight_json(r, settings, handles) for r in rows]
    project = caller.project(filters.project) if filters.project else None
    name = f"highlights-{project.slug if project else 'cosmos'}"
    if fmt == "csv":
        return export_csv(items), MEDIA_TYPES["csv"], f"{name}.csv"
    if fmt == "jsonl":
        return export_jsonl(items), MEDIA_TYPES["jsonl"], f"{name}.jsonl"
    vocabulary = project_tags(db, project) if project else []
    only = filters.tag.strip().lower().lstrip("#") if filters.tag else None
    return (
        export_markdown(items, vocabulary, project.name if project else "cosmos", only),
        MEDIA_TYPES["md"],
        f"{name}.md",
    )
