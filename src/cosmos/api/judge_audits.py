"""Judge audits (spec 12 §12.3, docs/SPEC.md "v2: Judge audits"): one scorer field of a run checked against
people's blind labels.

- `POST /api/runs/{slug}/judge-audits` draws the sample (`cosmos.judge_audits.draw`) from the run's results
  cells; `GET /api/runs/{slug}/judge-audits` lists the run's audits with their agreement.
- `GET /api/judge-audits/{id}` is the audit and its results; `GET .../next` the caller's next item;
  `GET .../items/{position}` (and its branches' messages and events) one item, masked; `POST
  .../items/{position}/label` the caller's label; `GET .../reveal` the caller's labels against the judge's.

Any member who can open the run (a viewer too) creates audits and labels items; a share link reaches none of
it. The item endpoints are the blind frame: they name the item by its position and never carry the judge's
label, the value, the sample's id, title or task, its scenario, condition, variant, factors, model, scores,
results row, health, panels or comments. A person sees the judge's label of an item only in their reveal,
after labelling it, and the results list the items behind the judge's errors only among those.
"""

from __future__ import annotations

import secrets
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from cosmos import judge_audits as audits
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.results import FactorValue, run_samples, run_table
from cosmos.api.samples import MAX_MESSAGES, TRANSCRIPT_KINDS, Kind, message_query, restore_messages
from cosmos.api.shapes import auditor_turn_json, branch_summary, get_run, intervention_json, message_json
from cosmos.models import (
    AuditorTurn,
    Branch,
    Intervention,
    JudgeAudit,
    JudgeAuditItem,
    JudgeAuditLabel,
    Message,
    Run,
    Sample,
    User,
)
from cosmos.projects import Caller
from cosmos.results import Table, measures

router = APIRouter(tags=["judge-audits"])

MAX_QUESTION = 2000
MAX_MS = 24 * 60 * 60 * 1000
MAX_SEED = 2**53


class CellRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target: str = Field(min_length=1, max_length=200)
    row: FactorValue = None
    col: FactorValue = None


class CreateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scorer: str = Field(min_length=1, max_length=200)
    field: str = Field(min_length=1, max_length=200)
    count_as: str | None = Field(None, max_length=200)
    rows: str | None = Field(None, max_length=200)
    cols: str | None = Field(None, max_length=200)
    cells: list[CellRef] | None = Field(None, max_length=500)
    """None: every cell of the table (its default targets)."""
    per_cell: int = Field(audits.DEFAULT_PER_CELL, ge=1, le=audits.MAX_PER_CELL)
    question: str = Field(min_length=1, max_length=MAX_QUESTION)
    seed: int | None = Field(None, ge=0, le=MAX_SEED)


class LabelBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: Literal["yes", "no", "cant_tell"]
    ms_to_answer: int | None = Field(None, ge=0, le=MAX_MS)


def _member(caller: Caller) -> User:
    """The signed-in person: a share link reaches no audits."""
    if caller.share is not None or caller.user is None:
        raise HTTPException(404, "judge audit not found")
    return caller.user


def get_audit(db: Session, audit_id: int, caller: Caller) -> tuple[JudgeAudit, Run]:
    """An audit of a live run in a project the caller can open (404 otherwise, and for a share link)."""
    _member(caller)
    row = db.execute(
        select(JudgeAudit, Run)
        .join(Run, Run.id == JudgeAudit.run_id)
        .where(JudgeAudit.id == audit_id)
        .options(joinedload(Run.project))
    ).first()
    if row is None or row[1].deleted_at is not None or not caller.can(row[1].project_id):
        raise HTTPException(404, "judge audit not found")
    return row[0], row[1]


def _cell_json(table: Table, cell: dict[str, Any], asked: int) -> dict[str, Any]:
    def label(values: list[dict[str, Any]], value: Any) -> str:
        return next((v["label"] for v in values if v["value"] == value), str(value))

    return {
        "target": cell["target"],
        "rows": table.rows_by.key if table.rows_by else None,
        "row": cell["row"],
        "row_label": label(table.rows, cell["row"]),
        "cols": table.cols_by.key if table.cols_by else None,
        "col": cell["col"],
        "col_label": label(table.cols, cell["col"]),
        "count_as": table.count_as,
        "asked": asked,
        "drawn": min(asked, cell["n"]),
    }


def create(db: Session, run: Run, user: User, body: CreateBody) -> JudgeAudit:
    """Draw and store a new audit (422 for a field, scorer or cell the run's results do not have, or when no
    cell has a sample)."""
    samples = run_samples(db, run)
    found = next((m for m in measures(samples) if m["key"] == body.field), None)
    if found is None:
        raise HTTPException(422, f"field {body.field!r}: no sample has a value for it")
    if body.scorer not in (found["scorers"] or [body.field]):
        allowed = ", ".join(found["scorers"] or [body.field])
        raise HTTPException(422, f"scorer {body.scorer!r} is not the source of {body.field!r} ({allowed})")
    targets = list(dict.fromkeys(c.target for c in body.cells)) if body.cells else None
    table = run_table(
        db, run, measure=body.field, count_as=body.count_as, rows=body.rows, cols=body.cols, targets=targets
    )
    if body.cells is None:
        chosen = list(table.cells)
    else:
        chosen = []
        for ref in body.cells:
            cell = table.cell(ref.target, ref.row, ref.col)
            if cell is None:
                raise HTTPException(422, f"no such cell: {ref.target}, {ref.row!r} x {ref.col!r}")
            if cell not in chosen:
                chosen.append(cell)
    if not chosen:
        raise HTTPException(422, "pick at least one cell")
    if not any(c["n"] for c in chosen):
        raise HTTPException(422, "no sample in these cells has a value to audit")
    if sum(min(body.per_cell, c["n"]) for c in chosen) > audits.MAX_ITEMS:
        raise HTTPException(422, f"an audit holds at most {audits.MAX_ITEMS} items: fewer cells or items")
    question = body.question.strip()
    if not question:
        raise HTTPException(422, "write the question people will answer")
    seed = body.seed if body.seed is not None else secrets.randbelow(MAX_SEED)
    audit = JudgeAudit(
        run_id=run.id,
        created_by=user.id,
        scorer=body.scorer,
        field=body.field,
        cells=[_cell_json(table, c, body.per_cell) for c in chosen],
        per_cell=body.per_cell,
        question=question,
        seed=seed,
    )
    db.add(audit)
    db.flush()
    picks = audits.draw([c["sample_ids"] for c in chosen], body.per_cell, seed)
    db.add_all(
        JudgeAuditItem(audit_id=audit.id, sample_id=sample, position=i + 1, cell=cell)
        for i, (cell, sample) in enumerate(picks)
    )
    db.commit()
    return audit


def _items(db: Session, audit: JudgeAudit) -> list[JudgeAuditItem]:
    return list(
        db.scalars(
            select(JudgeAuditItem)
            .where(JudgeAuditItem.audit_id == audit.id)
            .order_by(JudgeAuditItem.position)
        )
    )


def _kind(samples: list[Sample], field: str) -> audits.Kind:
    return next((m["kind"] for m in measures(samples) if m["key"] == field), "text")


def _judge(audit: JudgeAudit, items: list[JudgeAuditItem], samples: dict[int, Sample], kind: Any) -> dict:
    """{position: (value, the judge's yes/no/None)} for every item."""
    out = {}
    for item in items:
        cell = audit.cells[item.cell] if 0 <= item.cell < len(audit.cells) else {}
        sample = samples.get(item.sample_id)
        values = (sample.agent_values or {}).get(cell.get("target")) if sample else None
        value = values.get(audit.field) if isinstance(values, dict) else None
        try:
            says = audits.judge_says(kind, cell.get("count_as") or "", value)
        except ValueError:
            says = None
        out[item.position] = (value, says)
    return out


def _labels(db: Session, items: list[JudgeAuditItem]) -> list[JudgeAuditLabel]:
    if not items:
        return []
    return list(db.scalars(select(JudgeAuditLabel).where(JudgeAuditLabel.item_id.in_([i.id for i in items]))))


def _results(db: Session, run: Run, audit: JudgeAudit, user: User | None) -> dict[str, Any]:
    """`JudgeAuditResults` and the caller's progress: the error positions only among the items the caller
    labelled (all of them once they have labelled every item; none for no person)."""
    items = _items(db, audit)
    by_id = {i.id: i for i in items}
    samples = {s.id: s for s in run_samples(db, run)}
    judged = _judge(audit, items, samples, _kind(list(samples.values()), audit.field))
    labels = _labels(db, items)
    mine = {by_id[label.item_id].position for label in labels if user and label.user_id == user.id}
    visible = set(judged) if user and len(mine) == len(items) else mine
    rows = [
        audits.Label(
            by_id[label.item_id].position,
            label.user_id,
            label.label,
            judged[by_id[label.item_id].position][1],
        )
        for label in labels
    ]
    return {
        "total": len(items),
        "labelled": len(mine),
        "results": audits.summary(rows, visible),
    }


def audit_json(db: Session, run: Run, audit: JudgeAudit, user: User | None) -> dict[str, Any]:
    """`JudgeAudit`: what was asked and drawn, the caller's progress and the results."""
    author = db.scalar(select(User.login).where(User.id == audit.created_by)) if audit.created_by else None
    return {
        "id": audit.id,
        "run": run.slug,
        "project": run.project.slug,
        "scorer": audit.scorer,
        "field": audit.field,
        "count_as": (audit.cells[0] if audit.cells else {}).get("count_as"),
        "cells": audit.cells,
        "per_cell": audit.per_cell,
        "question": audit.question,
        "seed": audit.seed,
        "created_by": author,
        "created_at": audit.created_at,
        **_results(db, run, audit, user),
    }


def _short(audit: JudgeAudit) -> dict[str, Any]:
    return {
        "id": audit.id,
        "scorer": audit.scorer,
        "field": audit.field,
        "count_as": (audit.cells[0] if audit.cells else {}).get("count_as"),
        "question": audit.question,
        "created_at": audit.created_at,
    }


@router.post("/api/runs/{slug}/judge-audits", status_code=201)
def create_audit(slug: str, body: CreateBody, caller: CallerDep, db: DbSession) -> dict:
    """A new audit of one scorer field: a seeded random sample of `per_cell` samples per cell."""
    user = _member(caller)
    run = get_run(db, slug, caller)
    audit = create(db, run, user, body)
    return audit_json(db, run, audit, user)


@router.get("/api/runs/{slug}/judge-audits")
def list_audits(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """The run's audits, newest first, each with its results."""
    user = _member(caller)
    run = get_run(db, slug, caller)
    rows = db.scalars(
        select(JudgeAudit)
        .where(JudgeAudit.run_id == run.id)
        .order_by(JudgeAudit.created_at.desc(), JudgeAudit.id.desc())
    ).all()
    return {"items": [{**_short(a), **_results(db, run, a, user)} for a in rows]}


@router.get("/api/judge-audits/{audit_id}")
def get_judge_audit(audit_id: int, caller: CallerDep, db: DbSession) -> dict:
    """The audit, the caller's progress and its results."""
    audit, run = get_audit(db, audit_id, caller)
    return audit_json(db, run, audit, caller.user)


def _queue(db: Session, audit: JudgeAudit, user: User) -> tuple[list[int], set[int]]:
    """The caller's order of the audit's items, and the positions they have labelled."""
    items = _items(db, audit)
    done = set(
        db.scalars(
            select(JudgeAuditItem.position)
            .join(JudgeAuditLabel, JudgeAuditLabel.item_id == JudgeAuditItem.id)
            .where(JudgeAuditItem.audit_id == audit.id, JudgeAuditLabel.user_id == user.id)
        )
    )
    return audits.order([i.position for i in items], audit.seed, user.id), done


def _frame(audit: JudgeAudit, total: int, labelled: int) -> dict[str, Any]:
    """What the blind frame shows of the audit: its question and the caller's progress, nothing else."""
    return {"id": audit.id, "question": audit.question, "total": total, "labelled": labelled}


@router.get("/api/judge-audits/{audit_id}/next")
def next_item(
    audit_id: int,
    caller: CallerDep,
    db: DbSession,
    after: Annotated[int | None, Query(ge=1, description="A skipped item: the next one after it.")] = None,
) -> dict:
    """The caller's next unlabelled item, masked (null when they have labelled every item)."""
    audit, _run = get_audit(db, audit_id, caller)
    positions, done = _queue(db, audit, caller.user)
    position = audits.next_position(positions, done, after)
    item = None
    if position is not None:
        found = db.scalar(
            select(JudgeAuditItem).where(
                JudgeAuditItem.audit_id == audit.id, JudgeAuditItem.position == position
            )
        )
        item = _item_head(audit, found) if found else None
    return {"audit": _frame(audit, len(positions), len(done)), "item": item}


def _item(
    db: Session, audit_id: int, position: int, caller: Caller
) -> tuple[JudgeAudit, JudgeAuditItem, Sample]:
    audit, _run = get_audit(db, audit_id, caller)
    item = db.scalar(
        select(JudgeAuditItem).where(JudgeAuditItem.audit_id == audit.id, JudgeAuditItem.position == position)
    )
    sample = db.get(Sample, item.sample_id) if item else None
    if item is None or sample is None:
        raise HTTPException(404, "item not found")
    return audit, item, sample


def _item_head(audit: JudgeAudit, item: JudgeAuditItem) -> dict[str, Any]:
    """An item as the queue names it: its number and the agent the question is about."""
    cell = audit.cells[item.cell] if 0 <= item.cell < len(audit.cells) else {}
    return {"position": item.position, "target": cell.get("target")}


def masked_sample(db: Session, sample: Sample, position: int) -> dict[str, Any]:
    """The blind frame's sample: the transcript's structure (branches, the roster without models, the
    adapters that shape the views, the seat) and nothing that names or scores it. Its `id` is the item's
    position."""
    branches = db.scalars(select(Branch).where(Branch.sample_id == sample.id).order_by(Branch.idx)).all()
    counts = dict(
        db.execute(
            select(Message.branch_key, func.count())
            .where(Message.sample_fk == sample.id, Message.kind.in_(TRANSCRIPT_KINDS))
            .group_by(Message.branch_key)
        ).all()
    )
    roster = [
        {k: a.get(k) for k in ("name", "role", "status", "is_answer", "source") if k in a}
        for a in (sample.agents or [])
        if isinstance(a, dict)
    ]
    adapters = [
        {"name": a.get("name")} for a in (sample.adapters or []) if isinstance(a, dict) and a.get("name")
    ]
    return {
        "id": position,
        "scenario": "",
        "condition": "",
        "epoch": 0,
        "sample_id": "",
        "task": "",
        "error": None,
        "interventions": {"applied": 0, "rejected": 0},
        "run_slug": None,
        "project": None,
        "adapters": adapters,
        "facets": {},
        "limit_hit": None,
        "health": None,
        "score": None,
        "agents": roster,
        "models": {},
        "scores": {},
        "results": None,
        "branches": [branch_summary(b, counts.get(b.branch_key, 0)) for b in branches],
        "seat": sample.seat,
        "timelines": [],
        "panels": [],
        "metrics": {},
        "store_keys": [],
        "factors": {},
        "factor_values": [],
        "tags": [],
    }


@router.get("/api/judge-audits/{audit_id}/items/{position}")
def get_item(
    audit_id: int, position: int, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict:
    """One item in the blind frame: the question, the target, the caller's own label if any, and the
    masked sample."""
    audit, item, sample = _item(db, audit_id, position, caller)
    restore_messages(db, store, settings, sample, required=False)
    positions, done = _queue(db, audit, caller.user)
    mine = db.scalar(
        select(JudgeAuditLabel.label).where(
            JudgeAuditLabel.item_id == item.id, JudgeAuditLabel.user_id == caller.user.id
        )
    )
    return {
        "audit": _frame(audit, len(positions), len(done)),
        "item": {**_item_head(audit, item), "label": mine},
        "sample": masked_sample(db, sample, item.position),
    }


@router.get("/api/judge-audits/{audit_id}/items/{position}/branches/{key}/messages")
def item_messages(
    audit_id: int,
    position: int,
    key: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
    agent: str | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=MAX_MESSAGES)] = 500,
) -> dict:
    """A branch's messages of an item, as `/api/samples/{id}/branches/{key}/messages` gives them."""
    _audit, _item_row, sample = _item(db, audit_id, position, caller)
    _branch(db, sample, key)
    restore_messages(db, store, settings, sample, required=True)
    query = message_query(sample, key, kind, agent)
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(query.order_by(Message.seq, Message.id).offset(offset).limit(limit))
    return {"items": [message_json(m) for m in rows], "total": total}


@router.get("/api/judge-audits/{audit_id}/items/{position}/branches/{key}/events")
def item_events(
    audit_id: int, position: int, key: str, caller: CallerDep, db: DbSession, include_replayed: bool = False
) -> dict:
    """A branch's auditor events of an item, as `/api/samples/{id}/branches/{key}/events` gives them."""
    _audit, _item_row, sample = _item(db, audit_id, position, caller)
    _branch(db, sample, key)
    interventions = select(Intervention).where(
        Intervention.sample_fk == sample.id, Intervention.branch_key == key
    )
    if not include_replayed:
        interventions = interventions.where(Intervention.replayed.is_(False))
    turns = select(AuditorTurn).where(AuditorTurn.sample_fk == sample.id, AuditorTurn.branch_key == key)
    return {
        "interventions": [
            {**(row := intervention_json(r)), "actor": _unnamed(row["actor"], sample)}
            for r in db.scalars(interventions.order_by(Intervention.sequence, Intervention.id))
        ],
        "auditor_turns": [auditor_turn_json(t) for t in db.scalars(turns.order_by(AuditorTurn.id))],
    }


def _unnamed(actor: Any, sample: Sample) -> Any:
    """An op's actor without the sample's condition or scenario (orbit_audit names itself
    `orbit_audit:<condition>`)."""
    if not isinstance(actor, str) or ":" not in actor:
        return actor
    head, tail = actor.split(":", 1)
    return head if tail in (sample.condition, sample.scenario) else actor


def _branch(db: Session, sample: Sample, key: str) -> None:
    if db.scalar(select(Branch.id).where(Branch.sample_id == sample.id, Branch.branch_key == key)) is None:
        raise HTTPException(404, "branch not found")


@router.post("/api/judge-audits/{audit_id}/items/{position}/label", status_code=201)
def label_item(audit_id: int, position: int, body: LabelBody, caller: CallerDep, db: DbSession) -> dict:
    """The caller's label of an item: once per person (409 the second time)."""
    audit, item, _sample = _item(db, audit_id, position, caller)
    user = caller.user
    exists = db.scalar(
        select(JudgeAuditLabel.item_id).where(
            JudgeAuditLabel.item_id == item.id, JudgeAuditLabel.user_id == user.id
        )
    )
    if exists is not None:
        raise HTTPException(409, "you have labelled this item already")
    db.add(
        JudgeAuditLabel(item_id=item.id, user_id=user.id, label=body.label, ms_to_answer=body.ms_to_answer)
    )
    db.commit()
    positions, done = _queue(db, audit, user)
    return {
        "audit": _frame(audit, len(positions), len(done)),
        "item": {**_item_head(audit, item), "label": body.label},
        "next": audits.next_position(positions, done, item.position),
    }


@router.get("/api/judge-audits/{audit_id}/reveal")
def reveal(audit_id: int, caller: CallerDep, db: DbSession) -> dict:
    """The caller's labels against the judge's, each with its cell unmasked and a link to the sample."""
    audit, run = get_audit(db, audit_id, caller)
    user = caller.user
    items = _items(db, audit)
    by_id = {i.id: i for i in items}
    mine = [label for label in _labels(db, items) if label.user_id == user.id]
    samples = {s.id: s for s in run_samples(db, run)}
    judged = _judge(audit, items, samples, _kind(list(samples.values()), audit.field))
    out = []
    for label in sorted(mine, key=lambda row: by_id[row.item_id].position):
        item = by_id[label.item_id]
        value, says = judged[item.position]
        cell = audit.cells[item.cell] if 0 <= item.cell < len(audit.cells) else {}
        sample = samples.get(item.sample_id)
        out.append(
            {
                "position": item.position,
                "sample": item.sample_id,
                "scenario": sample.scenario if sample else None,
                "condition": sample.condition if sample else None,
                "epoch": sample.epoch if sample else None,
                "target": cell.get("target"),
                "row_label": cell.get("row_label"),
                "col_label": cell.get("col_label") if cell.get("cols") else None,
                "label": label.label,
                "value": value,
                "judge": None if says is None else ("yes" if says else "no"),
                "agree": None
                if says is None or label.label == "cant_tell"
                else (label.label == "yes") is says,
                "ms_to_answer": label.ms_to_answer,
            }
        )
    rows = [
        audits.Label(
            by_id[label.item_id].position,
            label.user_id,
            label.label,
            judged[by_id[label.item_id].position][1],
        )
        for label in mine
    ]
    return {
        "audit": _frame(audit, len(items), len(mine)),
        "items": out,
        "mine": audits.summary(rows),
    }
