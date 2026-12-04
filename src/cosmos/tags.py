"""Tags on runs, samples, branches and messages (docs/specs/13-tags.md).

A tag is a short label (the highlights' rule, `cosmos.highlights.TAG_PATTERN`) on one target, encoded as
comments encode theirs (`cosmos.api.comments`): a run is its slug, a sample its id, a branch
`<sample id>:<branch key>`, a message `<sample id>:<branch key>:<seq>`. Ranges are for comments only. The
same tag sits on a target once per author; the colours come from the project's vocabulary (`project_tags`,
shared with highlights), and a tag outside it is gray.

Any member tags and removes their own tags. An agent's tags are its own: its owner or a project admin may
remove them, and admins remove any. The HTTP API (`cosmos.api.tags`), the MCP tools `tag`, `untag` and
`list_tags`, and the annotations import (`cosmos.annotations`) all go through here, so a target the caller
cannot open is a 404.

Filters: a run carries a tag when it, or anything inside it, does; a sample likewise; a message when it, its
branch, its sample or its run does (`run_clause`, `sample_clause`, `message_clause`).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy import ColumnElement, Text, and_, cast, exists, func, or_, select, true
from sqlalchemy.orm import Session, joinedload

from cosmos.agents.service import author_json
from cosmos.api.comments import resolve_target, thread_url
from cosmos.api.shapes import get_run, get_sample
from cosmos.config import Settings
from cosmos.highlights import TAG_PATTERN
from cosmos.models import Agent, Message, ProjectTag, Run, Sample, Tag
from cosmos.projects import Caller

TARGET_TYPES = ("run", "sample", "branch", "message")
MAX_TAGS = 12
"""Tags one call may add to a target."""
AUTHORS = (joinedload(Tag.author), joinedload(Tag.author_agent).joinedload(Agent.owner))


def normalise(raw: str) -> str:
    """A tag as stored (lower case, no leading `#`); 422 for one that is not a tag."""
    tag = str(raw).strip().lower().lstrip("#")
    if not TAG_PATTERN.match(tag):
        raise HTTPException(
            422, f"{str(raw)[:60]!r} is not a tag: up to 40 lower-case letters, digits, '-', '_', '.' or ':'"
        )
    return tag


def normalise_all(tags: Iterable[str]) -> list[str]:
    seen: dict[str, None] = {}
    for raw in tags:
        seen.setdefault(normalise(raw), None)
    if len(seen) > MAX_TAGS:
        raise HTTPException(422, f"at most {MAX_TAGS} tags at once")
    return list(seen)


def resolve(
    db: Session, caller: Caller, target_type: str, target_id: str, *, anchoring: bool = False
) -> tuple[str, Run]:
    """The normalised id of a target the caller can see, and its run (404 otherwise; 400 for a bad id).
    `anchoring` (a new tag): a message of a live sample is refused with a 409 (spec 21 §5.4)."""
    if target_type not in TARGET_TYPES:
        raise HTTPException(400, f"a tag goes on a {', '.join(TARGET_TYPES[:-1])} or {TARGET_TYPES[-1]}")
    target = resolve_target(db, target_type, target_id.strip(), caller, anchoring=anchoring)
    assert target.run is not None  # the tag targets are all on a run
    return target.id, target.run


# --- writing --------------------------------------------------------------------------------


def add_tags(
    db: Session,
    caller: Caller,
    target_type: str,
    target_id: str,
    tags: Iterable[str],
    *,
    agent: Agent | None = None,
    via: str | None = None,
    at: datetime | None = None,
    commit: bool = True,
) -> list[Tag]:
    """Put `tags` on the target as the caller, or as `agent` (its tags are its own). A tag the same author
    already put there is kept as it is, so adding twice changes nothing. Commits unless `commit` is false
    (then it flushes)."""
    if caller.user is None:
        raise HTTPException(403, "sign in to tag")
    names = normalise_all(tags)
    normalised, run = resolve(db, caller, target_type, target_id, anchoring=True)
    author_id = None if agent is not None else caller.user.id
    agent_id = agent.id if agent is not None else None
    out: list[Tag] = []
    for name in names:
        row = db.scalar(
            select(Tag).where(
                Tag.target_type == target_type,
                Tag.target_id == normalised,
                Tag.tag == name,
                Tag.author_id.is_(None) if author_id is None else Tag.author_id == author_id,
                Tag.author_agent_id.is_(None) if agent_id is None else Tag.author_agent_id == agent_id,
            )
        )
        if row is None:
            row = Tag(
                project_id=run.project_id,
                run_id=run.id,
                target_type=target_type,
                target_id=normalised,
                tag=name,
                author_id=author_id,
                author_agent_id=agent_id,
                via=via,
            )
            if at is not None:
                row.created_at = at
            db.add(row)
            db.flush()
        out.append(row)
    if commit:
        db.commit()
    for row in out:
        db.refresh(row)
    return out


def _live(db: Session, caller: Caller, tag_id: int) -> Tag:
    """A tag on a live run in a project the caller can open (404 otherwise)."""
    row = db.execute(
        select(Tag, Run.deleted_at).join(Run, Run.id == Tag.run_id).where(Tag.id == tag_id).options(*AUTHORS)
    ).first()
    if row is None or row[1] is not None or not caller.can(row[0].project_id):
        raise HTTPException(404, "tag not found")
    return row[0]


def can_remove(caller: Caller, tag: Tag) -> bool:
    """Its author, the owner of the agent that tagged (as for the agent's comments) or a project admin."""
    if caller.user is None:
        return False
    agent = tag.author_agent
    own = tag.author_id == caller.user.id or (agent is not None and agent.owner_id == caller.user.id)
    return own or caller.can(tag.project_id, "admin")


def remove_tag(db: Session, caller: Caller, tag_id: int, *, agent: Agent | None = None) -> None:
    """Remove a tag (committed): 403 unless `can_remove`, or, for an agent, unless the tag is its own."""
    row = _live(db, caller, tag_id)
    allowed = row.author_agent_id == agent.id if agent is not None else can_remove(caller, row)
    if not allowed:
        raise HTTPException(403, "only its author (or its agent's owner) or a project admin can remove a tag")
    db.delete(row)
    db.commit()


def remove_named(
    db: Session, caller: Caller, target_type: str, target_id: str, tag: str, *, agent: Agent | None = None
) -> tuple[int, str]:
    """Remove the caller's own tag `tag` from a target (an agent's: its own): how many went (0 or 1), and the
    target's normalised id."""
    if caller.user is None:
        raise HTTPException(403, "sign in to tag")
    name = normalise(tag)
    normalised, _ = resolve(db, caller, target_type, target_id)
    mine = Tag.author_agent_id == agent.id if agent is not None else Tag.author_id == caller.user.id
    rows = list(
        db.scalars(
            select(Tag).where(
                Tag.target_type == target_type, Tag.target_id == normalised, Tag.tag == name, mine
            )
        )
    )
    for row in rows:
        db.delete(row)
    db.commit()
    return len(rows), normalised


# --- reading --------------------------------------------------------------------------------


def list_tags(
    db: Session,
    caller: Caller,
    *,
    target_type: str | None = None,
    target_id: str | None = None,
    run: str | None = None,
    sample: int | None = None,
) -> tuple[list[Tag], Run]:
    """One target's tags, a run's (every target in it) or a sample's (the sample, its branches and their
    messages), oldest first."""
    query = select(Tag).options(*AUTHORS).order_by(Tag.created_at, Tag.id)
    if run:
        the_run = get_run(db, run, caller)
        query = query.where(Tag.run_id == the_run.id)
    elif sample is not None:
        the_sample, the_run = get_sample(db, sample, caller)
        query = query.where(
            Tag.run_id == the_run.id,
            or_(
                and_(Tag.target_type == "sample", Tag.target_id == str(the_sample.id)),
                and_(
                    Tag.target_type.in_(("branch", "message")), Tag.target_id.startswith(f"{the_sample.id}:")
                ),
            ),
        )
    elif target_type and target_id:
        normalised, the_run = resolve(db, caller, target_type, target_id)
        query = query.where(Tag.target_type == target_type, Tag.target_id == normalised)
    else:
        raise HTTPException(400, "pass ?run=<slug>, ?sample=<id> or ?target_type=&target_id=")
    return list(db.scalars(query)), the_run


def colours(db: Session, project_ids: Iterable[int]) -> dict[tuple[int, str], str]:
    """{(project id, tag): colour} of the projects' vocabularies."""
    ids = set(project_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(ProjectTag.project_id, ProjectTag.tag, ProjectTag.color).where(ProjectTag.project_id.in_(ids))
    )
    return {(project_id, tag): color for project_id, tag, color in rows}


def tag_json(
    tag: Tag, settings: Settings, palette: dict[tuple[int, str], str] | None = None
) -> dict[str, Any]:
    """`Tag`: `author` is the person who tagged (null for an agent's tag, or a deleted user), `agent` the agent
    (with its owner), `url` the target's page."""
    person = tag.author
    return {
        "id": tag.id,
        "tag": tag.tag,
        "color": (palette or {}).get((tag.project_id, tag.tag), "gray"),
        "target_type": tag.target_type,
        "target_id": tag.target_id,
        "author": {"login": person.login, "avatar_url": person.avatar_url} if person is not None else None,
        "agent": author_json(tag.author_agent) if tag.author_agent is not None else None,
        "via": tag.via,
        "created_at": tag.created_at,
        "url": thread_url(settings, tag.target_type, tag.target_id),
    }


def tags_json(db: Session, settings: Settings, rows: list[Tag]) -> list[dict[str, Any]]:
    palette = colours(db, {t.project_id for t in rows})
    return [tag_json(t, settings, palette) for t in rows]


def names_on(db: Session, target_type: str, target_ids: Iterable[str]) -> dict[str, list[str]]:
    """{target id: its tags (each once, A to Z)} of targets of one type (`RunSummary.tags`,
    `SampleSummary.tags`)."""
    ids = list(set(target_ids))
    if not ids:
        return {}
    rows = db.execute(
        select(Tag.target_id, Tag.tag)
        .where(Tag.target_type == target_type, Tag.target_id.in_(ids))
        .distinct()
        .order_by(Tag.target_id, Tag.tag)
    )
    out: dict[str, list[str]] = defaultdict(list)
    for target_id, name in rows:
        out[target_id].append(name)
    return dict(out)


def counts(db: Session, project_id: int, shown: ColumnElement[bool] | None = None) -> dict[str, int]:
    """{tag: uses} in the project's runs not deleted (each tag on each target by each author counts once);
    with `shown` (`Caller.shown_runs`), in those runs only."""
    rows = db.execute(
        select(Tag.tag, func.count())
        .join(Run, Run.id == Tag.run_id)
        .where(Tag.project_id == project_id, Run.deleted_at.is_(None), true() if shown is None else shown)
        .group_by(Tag.tag)
    )
    return dict(rows.all())


# --- filters ----------------------------------------------------------------------------------


def filter_name(tag: str) -> str:
    """A `tag=` filter as stored; 422 when it is not a tag."""
    return normalise(tag)


def run_clause(tag: str) -> ColumnElement[bool]:
    """Runs that carry `tag`, on the run itself or on anything inside it."""
    return exists(select(Tag.id).where(Tag.run_id == Run.id, Tag.tag == tag))


def _inside_sample(sample_id: ColumnElement[Any]) -> ColumnElement[bool]:
    key = cast(sample_id, Text)
    return or_(
        and_(Tag.target_type == "sample", Tag.target_id == key),
        and_(Tag.target_type.in_(("branch", "message")), Tag.target_id.like(key.concat(":%"))),
    )


def sample_clause(tag: str) -> ColumnElement[bool]:
    """Samples that carry `tag`, on the sample itself or on one of its branches or messages."""
    return exists(
        select(Tag.id).where(Tag.run_id == Sample.run_id, Tag.tag == tag, _inside_sample(Sample.id))
    )


def message_clause(tag: str) -> ColumnElement[bool]:
    """Messages (joined to their sample and run) that carry `tag`, or whose branch, sample or run does."""
    sample = cast(Message.sample_fk, Text)
    branch = sample.concat(":").concat(Message.branch_key)
    return exists(
        select(Tag.id).where(
            Tag.run_id == Run.id,
            Tag.tag == tag,
            or_(
                Tag.target_type == "run",
                and_(Tag.target_type == "sample", Tag.target_id == sample),
                and_(Tag.target_type == "branch", Tag.target_id == branch),
                and_(
                    Tag.target_type == "message",
                    Tag.target_id == branch.concat(":").concat(cast(Message.seq, Text)),
                ),
            ),
        )
    )
