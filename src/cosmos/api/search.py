"""Full-text search over message content (Postgres `websearch_to_tsquery`).

Transcripts only (chat and channel messages): the agents' own conversations repeat what they were sent, so
they would list every post once per reader.

Each hit carries a `headline`: an excerpt from `ts_headline` in which the matched (stemmed) words are
wrapped in U+0001 ... U+0002, so the client can mark them without rendering HTML.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import Text, cast, func, literal, literal_column, select

from cosmos.api.deps import CallerDep, DbSession
from cosmos.api.shapes import message_json
from cosmos.models import TSV_CONFIG, TSV_MAX_CHARS, Message, Run, Sample

router = APIRouter(tags=["search"])

MARK_START, MARK_STOP = "\x01", "\x02"
HEADLINE_OPTIONS = (
    f"StartSel={MARK_START}, StopSel={MARK_STOP}, MaxWords=40, MinWords=12, MaxFragments=2, "
    'FragmentDelimiter=" … "'
)


@router.get("/api/search")
def search(
    caller: CallerDep,
    db: DbSession,
    q: str = "",
    project: str | None = None,
    run: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict:
    ids = caller.scope(project)
    if not q.strip():
        return {"items": [], "total": 0, "limit": limit}
    tsquery = func.websearch_to_tsquery(TSV_CONFIG, q)
    matches = (
        select(Message.id)
        .join(Sample, Sample.id == Message.sample_fk)
        .join(Run, Run.id == Sample.run_id)
        .where(
            Run.deleted_at.is_(None),
            Run.project_id.in_(ids),
            Message.kind != "agent",
            Message.tsv.op("@@")(tsquery),
        )
    )
    if run:
        matches = matches.where(Run.slug == run)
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
                "sample_id": sample_id,
                "scenario": scenario,
                "condition": condition,
                "epoch": epoch,
                "branch_key": message.branch_key,
                "headline": snippet,
            }
            for message, project_id, slug, sample_id, scenario, condition, epoch, snippet in rows
        ],
        "total": total,
        "limit": limit,
    }
