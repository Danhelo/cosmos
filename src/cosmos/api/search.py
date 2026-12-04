"""Full-text search over message content (Postgres `websearch_to_tsquery`), narrowed by run, scenario,
condition, author (an agent's own words, the auditor writing as an agent, or the auditor), agent and message
kind (docs/specs/08-researcher-ux.md "Saved searches").

Transcripts only (chat and channel messages): the agents' own conversations repeat what they were sent, so
they would list every post once per reader.

Each hit carries a `headline`: an excerpt from `ts_headline` in which the matched (stemmed) words are
wrapped in U+0001 ... U+0002, so the client can mark them without rendering HTML.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from sqlalchemy import ColumnElement, Select, Text, cast, func, literal, literal_column, or_, select

from cosmos import tags as tag_service
from cosmos.api.deps import CallerDep, DbSession
from cosmos.api.shapes import message_json
from cosmos.models import TSV_CONFIG, TSV_MAX_CHARS, Message, Run, Sample

router = APIRouter(tags=["search"])

MARK_START, MARK_STOP = "\x01", "\x02"
HEADLINE_OPTIONS = (
    f"StartSel={MARK_START}, StopSel={MARK_STOP}, MaxWords=40, MinWords=12, MaxFragments=2, "
    'FragmentDelimiter=" … "'
)


AuthorFilter = Literal["agent", "auditor-as", "auditor", "agents-and-auditor"]
KindFilter = Literal["chat", "channel"]


@dataclass(frozen=True)
class MessageFilters:
    """What a message search can be narrowed by besides its words (saved searches store the same)."""

    run: str | None = None
    scenario: str | None = None
    condition: str | None = None
    author: AuthorFilter | None = None
    """`agent`: the agents' own words (`agent:<id>`, or `assistant` in a log without agents); `auditor-as`: the
    auditor writing as an agent; `auditor`: the auditor; `agents-and-auditor`: any of the three (no system,
    user or tool message)."""
    agent: str | None = None
    """The agent who wrote the message (its chat) or posted it (its channel)."""
    kind: KindFilter | None = None
    tag: str | None = None
    """Messages that carry this tag, or whose branch, sample or run does (`cosmos.tags.message_clause`)."""


def author_clause(author: AuthorFilter) -> ColumnElement[bool]:
    if author == "agents-and-auditor":
        return or_(author_clause("agent"), author_clause("auditor-as"), author_clause("auditor"))
    if author == "auditor":
        return Message.author == "auditor"
    clause = Message.author.startswith(f"{author}:", autoescape=True)
    if author == "agent":  # a model's reply outside any agent span (a plain Inspect log) is its own words too
        return or_(clause, Message.author == "assistant")
    return clause


def message_matches(project_ids: list[int], q: str, filters: MessageFilters) -> Select:
    """The ids of the live transcript messages in `project_ids` that match `q` and `filters` (joined to their
    sample and run)."""
    clauses: list[ColumnElement[bool]] = [
        Run.deleted_at.is_(None),
        Run.project_id.in_(project_ids),
        Message.kind != "agent",
        Message.tsv.op("@@")(func.websearch_to_tsquery(TSV_CONFIG, q)),
    ]
    if filters.run:
        clauses.append(Run.slug == filters.run)
    if filters.scenario:
        clauses.append(Sample.scenario == filters.scenario)
    if filters.condition:
        clauses.append(Sample.condition == filters.condition)
    if filters.author:
        clauses.append(author_clause(filters.author))
    if filters.agent:
        clauses.append(or_(Message.agent == filters.agent, Message.sender == filters.agent))
    if filters.kind:
        clauses.append(Message.kind == filters.kind)
    if filters.tag:
        clauses.append(tag_service.message_clause(filters.tag))
    return (
        select(Message.id)
        .join(Sample, Sample.id == Message.sample_fk)
        .join(Run, Run.id == Sample.run_id)
        .where(*clauses)
    )


@router.get("/api/search")
def search(
    caller: CallerDep,
    db: DbSession,
    q: str = "",
    project: str | None = None,
    run: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    author: AuthorFilter | None = None,
    agent: str | None = None,
    kind: KindFilter | None = None,
    tag: Annotated[str | None, Query(max_length=41)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict:
    ids = caller.scope(project)
    if not q.strip():
        return {"items": [], "total": 0, "limit": limit}
    tsquery = func.websearch_to_tsquery(TSV_CONFIG, q)
    tagged = tag_service.filter_name(tag) if tag else None
    filters = MessageFilters(run, scenario, condition, author, agent or None, kind, tagged)
    matches = message_matches(ids, q, filters).where(caller.shown_runs())
    total = db.scalar(select(func.count()).select_from(matches.subquery()))
    top = (
        matches.add_columns(func.ts_rank(Message.tsv, tsquery).label("rank"), Run.created_at)
        .order_by(func.ts_rank(Message.tsv, tsquery).desc(), Run.created_at.desc(), Message.id)
        .limit(limit)
        .subquery()
    )
    path = literal_column("'$[*].content'::jsonpath")
    rewritten = cast(func.jsonb_path_query_array(Message.rewrites, path), Text)
    document = func.left(
        func.coalesce(Message.content, "").concat(literal(" ")).concat(func.coalesce(rewritten, "")),
        TSV_MAX_CHARS,
    )
    headline = func.ts_headline(TSV_CONFIG, document, tsquery, HEADLINE_OPTIONS)
    rows = db.execute(
        select(
            Message,
            Run.project_id,
            Run.slug,
            Run.name,
            Sample.id,
            Sample.scenario,
            Sample.condition,
            Sample.epoch,
            headline,
        )
        .join(top, top.c.id == Message.id)
        .join(Sample, Sample.id == Message.sample_fk)
        .join(Run, Run.id == Sample.run_id)
        .order_by(top.c.rank.desc(), top.c.created_at.desc(), Message.id)
    )
    return {
        "items": [
            {
                "message": message_json(message),
                "project": caller.slug(project_id),
                "run_slug": slug,
                "run_name": run_name,
                "sample_id": sample_id,
                "scenario": scenario,
                "condition": condition,
                "epoch": epoch,
                "branch_key": message.branch_key,
                "headline": snippet,
            }
            for message, project_id, slug, run_name, sample_id, scenario, condition, epoch, snippet in rows
        ],
        "total": total,
        "limit": limit,
    }
