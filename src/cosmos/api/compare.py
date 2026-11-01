"""Compare any two transcripts: two branches of different samples, epochs, conditions or runs, side by side.

The rows are aligned the way the branch diff aligns two branches of one sample (`samples.diff_rows`). Two
samples share no fork, so `fork_revision` is null and each side lists the auditor ops that shaped its own
transcript. Each side is a sample the caller can open (a 404 otherwise, as for every sample endpoint), so the
two may come from different projects only when the caller can open both.
"""

from __future__ import annotations

from itertools import pairwise
from typing import Literal

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.samples import _live_ops, diff_rows, lineage, message_query, restore_messages
from cosmos.api.shapes import (
    branch_counts,
    get_sample,
    intervention_counts,
    intervention_json,
    message_json,
    parse_sample_id,
    run_graded_scorers,
    sample_summary,
)
from cosmos.models import Branch, Intervention, Message, Run, Sample
from cosmos.projects import Caller

router = APIRouter(tags=["samples"])

CompareKind = Literal["chat", "channel", "agent"]
REF_SHAPE = "<sample id> or <sample id>:<branch key>"


def default_branch(branches: list[Branch]) -> Branch | None:
    """The branch a sample opens on: the adopted (last completed) branch, else the newest one."""
    newest_first = sorted(branches, key=lambda b: b.idx, reverse=True)
    return next(
        (b for b in newest_first if b.status == "completed"), newest_first[0] if newest_first else None
    )


def history_ops(branches: dict[str, Branch], key: str, live_ops: list[Intervention]) -> list[Intervention]:
    """The applied ops that shaped `key`'s transcript: its own, and each ancestor's from before the next
    branch on the path forked from it (a child replays those; its replayed copies are not counted twice)."""
    path = lineage(branches, key)
    bounds = {parent: branches[child].fork_revision for parent, child in pairwise(path)}
    return [
        op
        for op in live_ops
        if op.branch_key in path
        and (bounds.get(op.branch_key) is None or op.revision < bounds[op.branch_key])
    ]


def _side(db: Session, caller: Caller, name: str, ref: str) -> tuple[Sample, Run, dict[str, Branch], Branch]:
    """The sample and branch `ref` names (`<sample id>[:<branch key>]`)."""
    sample_part, _, branch_part = ref.strip().partition(":")
    sample_id = parse_sample_id(sample_part)
    if sample_id is None:
        raise HTTPException(422, f"{name} must look like {REF_SHAPE}, not {ref[:80]!r}")
    sample, run = get_sample(db, sample_id, caller)
    rows = list(db.scalars(select(Branch).where(Branch.sample_id == sample.id)))
    branches = {b.branch_key: b for b in rows}
    branch = branches.get(branch_part) if branch_part else default_branch(rows)
    if branch is None or not caller.reaches_branch(sample, branch.branch_key):
        raise HTTPException(404, f"branch {branch_part or 'branch-0'} not found in sample {sample.id}")
    return sample, run, branches, branch


@router.get("/api/compare/samples")
def compare_samples(
    a: str,
    b: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: CompareKind = "chat",
    agent: str | None = None,
) -> dict:
    """Two transcripts side by side in the shape of the branch diff (`/api/samples/{id}/diff`)."""
    if kind == "agent" and not agent:
        raise HTTPException(422, "kind=agent compares one agent's conversations: pass agent=<name>")
    sides = [_side(db, caller, name, ref) for name, ref in (("a", a), ("b", b))]
    transcripts: list[list[Message]] = []
    for sample, _run, _branches, branch in sides:
        restore_messages(db, store, settings, sample, required=True)
        query = message_query(sample, branch.branch_key, kind, agent if kind == "agent" else None)
        transcripts.append(list(db.scalars(query.order_by(Message.seq, Message.id))))
    rows = diff_rows(transcripts[0], transcripts[1])
    common_prefix = next((i for i, row in enumerate(rows) if row[2] != "same"), len(rows))

    ids = [sample.id for sample, *_ in sides]
    branch_totals, op_counts = branch_counts(db, ids), intervention_counts(db, ids)
    keys = [f"{sample.id}:{branch.branch_key}" for sample, _run, _branches, branch in sides]
    return {
        "a": keys[0],
        "b": keys[1],
        "kind": kind,
        "agent": agent if kind == "agent" else None,
        "fork_revision": None,
        "common_prefix": common_prefix,
        "rows": [
            {
                "left": message_json(left) if left else None,
                "right": message_json(right) if right else None,
                "status": status,
            }
            for left, right, status in rows
        ],
        "interventions": {
            side: [
                intervention_json(op)
                for op in history_ops(branches, branch.branch_key, _live_ops(db, sample))
            ]
            for side, (sample, _run, branches, branch) in zip(("a", "b"), sides, strict=True)
        },
        "samples": {
            side: {
                **sample_summary(
                    sample,
                    run,
                    branch_totals.get(sample.id, 0),
                    op_counts.get(sample.id),
                    run_graded_scorers(db, run.id),
                ),
                "branch": branch.branch_key,
            }
            for side, (sample, run, _branches, branch) in zip(("a", "b"), sides, strict=True)
        },
    }
