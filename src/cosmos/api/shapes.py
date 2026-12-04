"""JSON shapes of the read API (docs/SPEC.md "Shapes") and lookups shared by the read routers."""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, joinedload

from cosmos.agents.service import SYSTEM_VIA, author_json
from cosmos.config import Settings
from cosmos.health.compare import score_number
from cosmos.live_runs import stream_now
from cosmos.models import AuditorTurn, Branch, Comment, Intervention, Message, Run, Sample
from cosmos.projects import Caller
from cosmos.results import measure_values
from cosmos.studies import study_link

MAX_LIMIT = 500
SUMMARY_FACETS = ("task", "model")
"""The facets every SampleSummary carries; SampleDetail has them all."""
SCORE_TEXT = 64
"""A text score value longer than this is cut in `SampleSummary.score` (SampleDetail.scores has it whole)."""


def run_health_summary(run: Run) -> dict[str, Any] | None:
    """`RunSummary.health`: the run's level and samples per level; null until its health is computed, and
    while the run is not ready."""
    health = run.health or {}
    if not health or run.status != "ready":
        return None
    return {"level": health.get("level", "clean"), "samples": health.get("samples") or {}}


def sample_health_summary(sample: Sample) -> dict[str, Any] | None:
    """`SampleSummary.health`: the sample's level and the flags that count; null until computed."""
    health = sample.health or {}
    if not health:
        return None
    return {"level": health.get("level", "clean"), "flags": health.get("flags") or {}}


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


# --- lookups --------------------------------------------------------------------------------

SAMPLE_ID = re.compile(r"[0-9]{1,18}")
"""A sample id as a page path or a target id writes it: ASCII digits (`str.isdigit` also takes `²`, which `int`
refuses), few enough for a bigint."""
SEQ = re.compile(r"[0-9]{1,9}")
"""A message's sequence number in a target id: at most nine digits, as the web app reads it (`lib/ranges.ts`)."""


def parse_sample_id(value: str) -> int | None:
    """`value` as a sample id, or None when it is not one."""
    return int(value) if SAMPLE_ID.fullmatch(value) else None


def get_run(db: Session, slug: str, caller: Caller) -> Run:
    """A run by slug in a project the caller can open, and that a share-link caller's link reaches (404
    otherwise, as for an unknown slug, and for a live run the caller does not see, `Caller.hides`).

    Soft-deleted runs are visible to the project's admins only.
    """
    if "\x00" in slug:  # names no run, and a Postgres text value cannot hold it
        raise HTTPException(404, "run not found")
    run = db.scalar(
        select(Run)
        .where(Run.slug == slug)
        .options(joinedload(Run.commit), joinedload(Run.uploader), joinedload(Run.project))
    )
    if run is None or not caller.can(run.project_id) or not caller.reaches_run(run):
        raise HTTPException(404, "run not found")
    if run.deleted_at is not None and not caller.can(run.project_id, "admin"):
        raise HTTPException(404, "run not found")
    return run


def get_sample(db: Session, sample_id: int, caller: Caller, *, whole: bool = False) -> tuple[Sample, Run]:
    """A sample of a run (not deleted) in a project the caller can open, and that a share-link caller's link
    reaches (404 otherwise, and for a live run the caller does not see, `Caller.hides`). `whole`: what spans all its branches (timelines, the store), which a branch link does
    not reach."""
    row = db.execute(
        select(Sample, Run)
        .join(Run, Run.id == Sample.run_id)
        .where(Sample.id == sample_id)
        .options(joinedload(Run.project))
    ).first()
    if (
        row is None
        or row[1].deleted_at is not None
        or not caller.can(row[1].project_id)
        or caller.hides(row[1])
        or not caller.reaches_sample(row[0], whole=whole)
    ):
        raise HTTPException(404, "sample not found")
    return row[0], row[1]


LIVE_ANCHOR = "when its run's files are uploaded"


def refuse_live_anchor(sample: Sample, run: Run, what: str) -> None:
    """409 for an anchor on a message (a message or range thread, a message tag, a highlight) of a provisional
    sample while its run is live: a provisional parse rebuilds its message rows, whose numbers may differ from
    the final parse's (docs/specs/21-live-runs.md §5.4). Threads on the sample and the run work from the first
    event."""
    if sample.live_state is not None and run.status != "ready":
        raise HTTPException(
            409, f"{what} on a message of a live sample opens {LIVE_ANCHOR}; comment on the sample for now"
        )


def get_branch(db: Session, sample: Sample, key: str, caller: Caller) -> Branch:
    """A branch of a sample `get_sample` gave the caller (404 when it has none, or a share link does not
    reach it)."""
    if "\x00" in key:  # names no branch, and a Postgres text value cannot hold it
        raise HTTPException(404, f"branch {key} not found")
    branch = db.scalar(select(Branch).where(Branch.sample_id == sample.id, Branch.branch_key == key))
    if branch is None or not caller.reaches_branch(sample, key):
        raise HTTPException(404, f"branch {key} not found")
    return branch


# --- shapes ---------------------------------------------------------------------------------


def run_summary(run: Run, settings: Settings) -> dict[str, Any]:
    commit, summary, manifest = run.commit, run.summary or {}, run.manifest or {}
    counts = summary.get("interventions") or {}
    pr = commit.pr if commit and commit.pr is not None else _int_or_none(manifest.get("pr"))
    branch = (commit.branch if commit else None) or manifest.get("branch")
    if (source := run.source or {}).get("via") == "ci":
        # GitHub's word for this workflow run; the commit row is shared with other uploads of the commit.
        pr = source.get("pr") if isinstance(source.get("pr"), int) else None
        branch = manifest.get("branch") or branch
    return {
        "slug": run.slug,
        "project": run.project.slug,
        "name": run.name,
        "status": run.status,
        "pr": pr,
        "sha": commit.sha if commit else None,
        "short_sha": commit.short_sha if commit else None,
        "branch": branch,
        "uploader": run.uploader.login if run.uploader else None,
        "created_at": run.created_at,
        "ready_at": run.ready_at,
        "pinned": run.pinned,
        "scenarios": summary.get("scenarios", []),
        "conditions": summary.get("conditions", []),
        "samples": summary.get("samples", 0),
        "interventions": {"applied": counts.get("applied", 0), "rejected": counts.get("rejected", 0)},
        "bytes": run.bytes,
        "url": settings.run_url(run.slug),
        "warning_count": summary.get("warning_count", len(summary.get("warnings", []))),
        "adapters": summary.get("adapters", {}),
        "layout": summary.get("layout", "mae"),
        "health": run_health_summary(run),
        "source": run_source(run, settings),
        "study": study_link(run),
        "live": live_json(run, settings),
        "partial": run.partial,
    }


LIVE_KEYS = (
    "opened_at",
    "ended_at",
    "end_state",
    "last_event_at",
    "samples_total",
    "client",
    "stream",
    "counts",
)


def live_json(run: Run, settings: Settings) -> dict[str, Any] | None:
    """`RunSummary.live`: what cosmos knows of a live run's stream (null for a run that never streamed). The
    steering state (spec 22) is left out. `stream` reads `stalled` as soon as the run has been quiet for
    COSMOS_LIVE_STALL_MINUTES (`live_runs.stream_now`), not only once the hourly sweep has stored it."""
    if run.live is None:
        return None
    return {**{key: run.live.get(key) for key in LIVE_KEYS}, "stream": stream_now(run, settings)}


CI_SOURCE_KEYS = ("repository", "workflow", "run_id", "run_attempt", "actor", "event", "pr")


def run_source(run: Run, settings: Settings) -> dict[str, Any]:
    """How the run arrived: `{"via": "cli"}`, or for GitHub Actions the workflow run and its URL."""
    source = run.source or {}
    if source.get("via") != "ci":
        return {"via": "cli"}
    shown: dict[str, Any] = {"via": "ci", **{key: source.get(key) for key in CI_SOURCE_KEYS}}
    repository, run_id = source.get("repository"), source.get("run_id")
    url = None
    if isinstance(repository, str) and repository and str(run_id or "").isdigit():
        url = f"{settings.github_url}/{repository}/actions/runs/{run_id}"
        if str(source.get("run_attempt") or "").isdigit() and str(source.get("run_attempt")) != "1":
            url += f"/attempts/{source['run_attempt']}"
    shown["url"] = url
    return shown


def intervention_counts(db: Session, sample_ids: Iterable[int]) -> dict[int, dict[str, int]]:
    """Applied/rejected counts per sample, replayed records excluded."""
    ids = list(sample_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(
            Intervention.sample_fk,
            func.count(case((Intervention.outcome == "applied", 1))),
            func.count(case((Intervention.outcome == "rejected", 1))),
        )
        .where(Intervention.sample_fk.in_(ids), Intervention.replayed.is_(False))
        .group_by(Intervention.sample_fk)
    )
    return {sample_fk: {"applied": applied, "rejected": rejected} for sample_fk, applied, rejected in rows}


def branch_counts(db: Session, sample_ids: Iterable[int]) -> dict[int, int]:
    ids = list(sample_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(Branch.sample_id, func.count()).where(Branch.sample_id.in_(ids)).group_by(Branch.sample_id)
    )
    return dict(rows.all())


def score_value(score: Any) -> Any:
    """A scorer's value in `Sample.scores`: the `value` of an Inspect score, else the entry itself."""
    return score.get("value") if isinstance(score, dict) else score


def graded_scorers(scores: Iterable[dict[str, Any] | None]) -> frozenset[str]:
    """The scorers that gave some sample (`scores` holds each sample's `Sample.scores`) a number other than 0
    and 1: on such a scale a 1 or a 0 is a grade, not a pass or a fail."""
    graded: set[str] = set()
    for sample_scores in scores:
        for name, score in (sample_scores or {}).items():
            value = score_value(score)
            if isinstance(value, int | float) and not isinstance(value, bool) and value not in (0, 1):
                graded.add(name)
    return frozenset(graded)


def run_graded_scorers(db: Session, run_id: int) -> frozenset[str]:
    """`graded_scorers` over every sample of a run."""
    return graded_scorers(db.scalars(select(Sample.scores).where(Sample.run_id == run_id)))


def primary_score(sample: Sample, graded: frozenset[str] = frozenset()) -> dict[str, Any] | None:
    """The sample's headline score for the run grid: `{name, value, passed}` of the first scorer the task
    declares that scored it, else of the first scorer by name; None when no scorer gave a plain value (a
    string, number or boolean). `passed` is true for full credit and false for none (Inspect's C, or I and N;
    yes or no; a boolean; a number 1 or 0 from a scorer that gives only 1 and 0 in the run), else null: P (a
    partial), any other value, and a number from a scorer in `graded` (`graded_scorers` of the run), whose 1
    and 0 are points on its scale."""
    scores = sample.scores or {}
    declared = [name for name in (sample.facets or {}).get("scorers") or [] if isinstance(name, str)]
    for name in dict.fromkeys([*declared, *sorted(scores)]):
        value = score_value(scores.get(name))
        if value is None or isinstance(value, dict | list):
            continue
        if isinstance(value, float) and not math.isfinite(value):
            continue
        if isinstance(value, str) and len(value) > SCORE_TEXT:
            value = value[: SCORE_TEXT - 1] + "…"
        number = score_number(value)
        on_a_scale = name in graded and isinstance(value, int | float) and not isinstance(value, bool)
        passed = number == 1.0 if number in (0.0, 1.0) and not on_a_scale else None
        return {"name": name, "value": value, "passed": passed}
    return None


def sample_factors(sample: Sample) -> dict[str, str]:
    """`SampleSummary.factors`: the sample's value of each of its run's factors (`facets.factors`)."""
    found = (sample.facets or {}).get("factors")
    return {k: v for k, v in found.items() if isinstance(v, str)} if isinstance(found, dict) else {}


def factor_values(sample: Sample, run: Run) -> list[dict[str, Any]]:
    """`SampleDetail.factor_values`: `{key, label, value, value_label}` per factor of the run, in its order."""
    mine = sample_factors(sample)
    out = []
    for factor in run.factors or []:
        if not isinstance(factor, dict) or (value := mine.get(factor.get("key"))) is None:
            continue
        labels = {v.get("value"): v.get("label") for v in factor.get("values") or [] if isinstance(v, dict)}
        out.append(
            {
                "key": factor["key"],
                "label": factor.get("label"),
                "value": value,
                "value_label": labels.get(value, value),
            }
        )
    return out


def sample_summary(
    sample: Sample,
    run: Run,
    branches: int,
    interventions: dict[str, int] | None,
    graded: frozenset[str] = frozenset(),
    tags: list[str] | None = None,
    measure: str | None = None,
) -> dict[str, Any]:
    """`SampleSummary`; `graded` is the run's `graded_scorers`, for the score's pass or fail; `tags` the tags
    on the sample itself (`cosmos.tags.names_on`). With `measure` (`?values=`), it carries `agent_values`:
    each agent's value of that measure."""
    extra = {"agent_values": measure_values(sample, measure)} if measure else {}
    return {
        "id": sample.id,
        "scenario": sample.scenario,
        "condition": sample.condition,
        "epoch": sample.epoch,
        "sample_id": sample.sample_id,
        "task": sample.task,
        "error": sample.error,
        "branches": branches,
        "interventions": interventions or {"applied": 0, "rejected": 0},
        "run_slug": run.slug,
        "project": run.project.slug,
        "adapters": sample.adapters or [],
        "facets": {key: (sample.facets or {}).get(key) for key in SUMMARY_FACETS},
        "limit_hit": sample.limit_hit,
        "health": sample_health_summary(sample),
        "score": primary_score(sample, graded),
        "factors": sample_factors(sample),
        "tags": tags or [],
        "live_state": sample.live_state,
        **extra,
    }


def branch_summary(branch: Branch, messages: int) -> dict[str, Any]:
    return {
        "key": branch.branch_key,
        "index": branch.idx,
        "parent": branch.parent_key,
        "fork_revision": branch.fork_revision,
        "fork_reason": branch.fork_reason,
        "status": branch.status,
        "reason": branch.reason,
        "revisions": branch.revisions,
        "messages": messages,
    }


def message_json(message: Message) -> dict[str, Any]:
    return {
        "id": message.id,
        "seq": message.seq,
        "kind": message.kind,
        "role": message.role,
        "agent": message.agent,
        "channel": message.channel,
        "sender": message.sender,
        "recipients": message.recipients,
        "author": message.author,
        "content": message.content,
        "tool_calls": message.tool_calls,
        "tool_call_id": message.tool_call_id,
        "revision": message.revision,
        "source_id": message.source_id,
        "rewrites": message.rewrites,
    }


def intervention_json(row: Intervention) -> dict[str, Any]:
    return {
        "id": row.id,
        "branch_key": row.branch_key,
        "sequence": row.sequence,
        "op": row.op,
        "op_version": row.op_version,
        "boundary": row.boundary,
        "actor": row.actor,
        "author": row.author,
        "agents": row.agents,
        "turn": row.turn,
        "revision": row.revision,
        "outcome": row.outcome,
        "replayed": row.replayed,
        "reason": row.reason,
        "payload": row.payload,
        "original": row.original,
        "replacement": row.replacement,
        "details": row.details,
        "off_seat": row.off_seat,
    }


def auditor_turn_json(turn: AuditorTurn) -> dict[str, Any]:
    return {
        "id": turn.id,
        "branch_key": turn.branch_key,
        "kind": turn.kind,
        "revision": turn.revision,
        "boundary": turn.boundary,
        "agent": turn.agent,
        "said": turn.said,
        "data": turn.data,
    }


def comment_json(
    comment: Comment,
    run_slug: str | None,
    project: str,
    states: list[dict[str, Any]] | None = None,
    turn: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """`Comment`. `author.kind` is `user`, `agent` (with the agent's handle, name, model label and owner) or
    `system` (cosmos itself); `mention_states` are the agents the comment woke and how far they got; `turn`,
    on an agent's answer, the time, steps, reads and tokens it took (spec 15 §4.3)."""
    return {
        "id": comment.id,
        "author": comment_author(comment),
        "target_type": comment.target_type,
        "target_id": comment.target_id,
        "run_slug": run_slug,
        "project": project,
        "body": comment.body,
        "via": comment.via,
        "created_at": comment.created_at,
        "edited_at": comment.edited_at,
        "parent_id": comment.parent_id,
        "mentions": comment.mentions or [],
        "mention_states": states or [],
        "turn": turn,
    }


def comment_author(comment: Comment) -> dict[str, Any]:
    if comment.author_agent is not None:
        return author_json(comment.author_agent)
    if comment.author is not None:
        return {"kind": "user", "login": comment.author.login, "avatar_url": comment.author.avatar_url}
    if comment.via == SYSTEM_VIA:
        return {"kind": "system", "login": "cosmos", "avatar_url": None}
    return {"kind": "user", "login": "deleted user", "avatar_url": None}
