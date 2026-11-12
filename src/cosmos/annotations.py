"""L2's annotations imported into a run (docs/specs/13-tags.md "Annotations import").

L2 keeps its comments and tags next to its logs (`annotations.jsonl`, L2 spec §6.2); `POST
/api/runs/{slug}/annotations` stores each record as a comment or as tags on the run. The record's shape is
`Record` below, the one place it is written down (it is cosmos's proposal, still to agree with L2's side):

    {"id": "a-17", "kind": "comment" | "tag",
     "target": {"type": "run" | "sample" | "branch" | "message",
                "variant": "m1-soft-B1", "epoch": 2, "branch": "branch-0", "seq": 14},
     "body": "...", "tags": ["off-dose"], "author": "l2" | "<github login>", "at": "2026-11-05T12:00:00Z"}

- A sample is found inside the run by `variant` and `epoch` (the L2 variant id: the results row's
  `variant_id`, the `l2.variant_id` facet, or the `<base>--<variant>` scenario) or by `scenario`, `condition`
  and `epoch`; then the branch by its key and the message by its `seq`. A record whose target is not found
  (or matches several samples) is reported back with the reason, and the rest are kept. So is one on a
  message of a live sample (docs/specs/21-live-runs.md §5.4: its message numbers are provisional).
- `id` is the record's own id: a record imported into the run before (`annotation_imports`) is unchanged,
  whatever it says now, also when two imports of it run at the same time (the second one's insert conflicts
  and counts it unchanged).
- `author`: `l2` is the agent the importing agent token belongs to; a GitHub login is its member only when it
  is the importer's own (a person importing their own records); anyone else (another member, a stranger, or
  `l2` sent by a person) is kept as by the importer, with the original author named (a comment's text ends with
  "— <author>", a tag's `via` says "annotations from <author>"). Nobody posts in another member's name through
  an import, and an agent token never posts as a person.
- Comment bodies are secret-scanned like every comment: a hit is reported, never stored. An imported comment
  keeps its record's time and wakes or notifies no one (it is history, not a new message).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from cosmos import tags as tag_service
from cosmos.api.comments import comment_text
from cosmos.api.shapes import refuse_live_anchor
from cosmos.config import Settings
from cosmos.models import Agent, AnnotationImport, Branch, Comment, Message, Run, Sample, User
from cosmos.projects import Caller

MAX_RECORDS = 5000
"""Records one request may carry."""
VIA = "annotations"
"""The `via` of what an import creates."""
L2_AUTHOR = "l2"


class Target(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["run", "sample", "branch", "message"]
    variant: str | None = Field(None, max_length=300)
    scenario: str | None = Field(None, max_length=300)
    condition: str | None = Field(None, max_length=300)
    epoch: int | None = Field(None, ge=0, le=2**31 - 1)
    branch: str | None = Field(None, max_length=200)
    seq: int | None = Field(None, ge=0, le=2**31 - 1)


class Record(BaseModel):
    """One line of `annotations.jsonl`."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=200)
    kind: Literal["comment", "tag"]
    target: Target
    body: str = Field("", max_length=20_000)
    tags: list[str] = Field(default_factory=list, max_length=tag_service.MAX_TAGS)
    author: str = Field(L2_AUTHOR, min_length=1, max_length=100)
    at: datetime | None = None


class Unresolved(Exception):
    """A record that cannot be stored; the message is the reason given back."""


def _record_id(raw: Any) -> str:
    """The id to report a problem under, even for a record that is not one."""
    value = raw.get("id") if isinstance(raw, dict) else None
    return str(value)[:200] if value is not None else ""


def _variant_of(sample: Sample) -> str | None:
    results = sample.results if isinstance(sample.results, dict) else {}
    facets = sample.facets if isinstance(sample.facets, dict) else {}
    for value in (results.get("variant_id"), facets.get("l2.variant_id")):
        if isinstance(value, str) and value:
            return value
    _, dashes, variant = sample.scenario.rpartition("--")
    return variant if dashes else None


def _sample(samples: list[Sample], target: Target) -> Sample:
    if target.variant is None and target.scenario is None:
        raise Unresolved("the target names no variant (or scenario and condition)")
    found = [
        s
        for s in samples
        if (target.variant is None or _variant_of(s) == target.variant)
        and (target.scenario is None or s.scenario == target.scenario)
        and (target.condition is None or s.condition == target.condition)
        and (target.epoch is None or s.epoch == target.epoch)
    ]
    where = f"variant {target.variant}" if target.variant is not None else f"scenario {target.scenario}"
    where += f" epoch {target.epoch}" if target.epoch is not None else ""
    if not found:
        raise Unresolved(f"no sample of {where} in this run")
    if len(found) > 1:
        raise Unresolved(f"{len(found)} samples of {where} in this run: name the epoch (or the condition)")
    return found[0]


def resolve(db: Session, run: Run, samples: list[Sample], target: Target) -> tuple[str, str]:
    """The record's target as a comment or tag target: (target type, normalised target id)."""
    if target.type == "run":
        return "run", run.slug
    sample = _sample(samples, target)
    if target.type == "sample":
        return "sample", str(sample.id)
    if not target.branch:
        raise Unresolved(f"a {target.type} target needs its branch")
    branch = db.scalar(
        select(Branch.branch_key).where(Branch.sample_id == sample.id, Branch.branch_key == target.branch)
    )
    if branch is None:
        raise Unresolved(f"sample {sample.id} has no branch {target.branch}")
    if target.type == "branch":
        return "branch", f"{sample.id}:{branch}"
    if target.seq is None:
        raise Unresolved("a message target needs its seq")
    refuse_live_anchor(sample, run, "a message thread or tag")  # spec 21 §5.4, as for a new comment or tag
    if not sample.compacted:  # a compacted sample's messages are not in the database to check
        there = db.scalar(
            select(func.count())
            .select_from(Message)
            .where(Message.sample_fk == sample.id, Message.branch_key == branch, Message.seq == target.seq)
        )
        if not there:
            raise Unresolved(f"{branch} of sample {sample.id} has no message #{target.seq}")
    return "message", f"{sample.id}:{branch}:{target.seq}"


def _when(at: datetime | None) -> datetime | None:
    if at is None:
        return None
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at


def import_records(
    db: Session,
    settings: Settings,
    caller: Caller,
    run: Run,
    records: list[Any],
    *,
    agent: Agent | None = None,
) -> dict[str, Any]:
    """Store the records in the run (committed); `{created, unchanged, problems: [{id, reason}]}`. `agent` is
    the importing agent token's agent (`l2` records are its own); without one the caller imported them."""
    if len(records) > MAX_RECORDS:
        raise HTTPException(422, f"at most {MAX_RECORDS} records at once")
    samples = list(db.scalars(select(Sample).where(Sample.run_id == run.id)))
    done = set(db.scalars(select(AnnotationImport.external_id).where(AnnotationImport.run_id == run.id)))
    created, unchanged, problems = 0, 0, []
    for raw in records:
        try:
            record = Record.model_validate(raw)
        except ValidationError as exc:
            first = exc.errors()[0]
            where = ".".join(str(p) for p in first.get("loc", ())) or "record"
            problems.append({"id": _record_id(raw), "reason": f"{where}: {first.get('msg', 'invalid')}"})
            continue
        if record.id in done:
            unchanged += 1
            continue
        try:
            with db.begin_nested():
                comment_id, tag_id = _store(db, caller, run, samples, record, agent)
                db.add(
                    AnnotationImport(
                        run_id=run.id, external_id=record.id, comment_id=comment_id, tag_id=tag_id
                    )
                )
        except Unresolved as exc:
            problems.append({"id": record.id, "reason": str(exc)})
            continue
        except HTTPException as exc:
            problems.append({"id": record.id, "reason": str(exc.detail)})
            continue
        except IntegrityError:
            # the same record (or its tag) was stored meanwhile by an import running at the same time: its
            # savepoint is rolled back and the record is as the other import left it
            unchanged += 1
            done.add(record.id)
            continue
        done.add(record.id)
        created += 1
    db.commit()
    return {"created": created, "unchanged": unchanged, "problems": problems}


def _author(caller: Caller, record: Record, agent: Agent | None) -> tuple[User | None, Agent | None]:
    """Who the record is by: (person, None), (None, agent), or (None, None) for "the importer, naming the
    author". `l2` is the importing token's agent; a login is the importer only when it is the importer's own
    (a person's import), so nobody posts in another member's name through an import."""
    name = record.author.strip().lstrip("@").lower()
    if name == L2_AUTHOR:
        return None, agent
    if agent is None and caller.user is not None and name == caller.user.login.lower():
        return caller.user, None
    return None, None


def _store(
    db: Session, caller: Caller, run: Run, samples: list[Sample], record: Record, agent: Agent | None
) -> tuple[int | None, int | None]:
    target_type, target_id = resolve(db, run, samples, record.target)
    person, by_agent = _author(caller, record, agent)
    named = person is None and by_agent is None  # kept as the importer's, naming who wrote it
    if named:
        by_agent = agent  # an agent token imports as its agent
    at = _when(record.at)
    if record.kind == "comment":
        text = comment_text(record.body)
        comment = Comment(
            project_id=run.project_id,
            author_id=person.id if person is not None else (None if by_agent is not None else caller.user.id),
            author_agent_id=by_agent.id if by_agent is not None else None,
            target_type=target_type,
            target_id=target_id,
            run_id=run.id,
            body=f"{text}\n\n— {record.author.strip()}" if named else text,
            via=VIA,
        )
        if at is not None:
            comment.created_at = at
        db.add(comment)
        db.flush()
        return comment.id, None
    if not record.tags:
        raise Unresolved("a tag record names no tags")
    # a member's tags are theirs: tagged as them, through the importer's view of the project
    as_caller = Caller(user=person, site_admin=False, opened=caller.opened) if person is not None else caller
    rows = tag_service.add_tags(
        db,
        as_caller,
        target_type,
        target_id,
        record.tags,
        agent=by_agent,
        via=f"{VIA} from {record.author.strip()}" if named else VIA,
        at=at,
        commit=False,
    )
    return None, rows[0].id
