"""Runs browser: PRs, commits, runs, run detail and samples, pins, soft delete, stored files, and the
comparison of a run with its baseline (docs/SPEC.md "v2: Run health")."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import Select, and_, exists, func, or_, select
from sqlalchemy.orm import Session, joinedload
from sqlalchemy.sql.elements import ColumnElement

from cosmos import filetypes, jobs
from cosmos import tags as tag_service
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.shapes import (
    MAX_LIMIT,
    branch_counts,
    get_run,
    graded_scorers,
    intervention_counts,
    run_graded_scorers,
    run_summary,
    sample_summary,
)
from cosmos.api.uploads import stalled_uploads
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.github_app.checks import queue_check
from cosmos.health import NotComparable, comparison, ensure_health
from cosmos.health.flags import worst
from cosmos.health.rules import LEVELS
from cosmos.health.store import SAMPLE_WARNING
from cosmos.models import Blob, Commit, Project, Run, RunFile, Sample, Study
from cosmos.projects import Caller, project_settings
from cosmos.reports.access import VEILED, awaited_veil, note_seen, raw_record, veiled_run_file
from cosmos.results import measures
from cosmos.scan import MetadataTooLarge, scan_file
from cosmos.sharing import revoke_run_links
from cosmos.storage import BlobStore
from cosmos.studies import has_seen

router = APIRouter(tags=["runs"])

Limit = Annotated[int, Query(ge=1, le=MAX_LIMIT)]
Offset = Annotated[int, Query(ge=0)]
RunStatus = Literal["running", "uploading", "queued", "parsing", "ready", "failed"]
HealthLevel = Literal["clean", "notice", "dirty"]
ProjectSlug = Annotated[str | None, Query(description="Only this project (slug); default: every project.")]

# Stored reports (experiments.report) draw their findings and charts with inline scripts. They run in a
# sandbox without allow-same-origin, i.e. in an opaque origin with no access to cosmos' cookies or API,
# and may not load or send anything (default-src 'none', no forms, popups or top navigation).
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
)
MEDIA_TYPES = filetypes.MEDIA_TYPES


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _contains(value: str) -> str:
    return f"%{_escape_like(value)}%"


def _has_sample(condition: ColumnElement[bool]) -> ColumnElement[bool]:
    """Runs with at least one sample matching ``condition``."""
    return exists(select(Sample.id).where(Sample.run_id == Run.id, condition))


def run_summaries(
    db: Session, runs: Sequence[Run], settings: Settings, caller: Caller | None = None
) -> list[dict]:
    """RunSummary of each run, with `stalled`: an upload that has received nothing for an hour, and `tags`:
    the tags on the run itself. With `caller` (the app's endpoints, not the MCP tools), the counts and the
    health level leave out the warnings held back from them (`withheld_warnings`)."""
    stalled = stalled_uploads(db, runs)
    tagged = tag_service.names_on(db, "run", [run.slug for run in runs])
    held = withheld_warnings(db, caller, runs) if caller is not None else {}
    out = []
    for run in runs:
        summary = {
            **run_summary(run, settings),
            "stalled": run.id in stalled,
            "tags": tagged.get(run.slug, []),
        }
        if withheld := held.get(run.id):
            summary["warning_count"] = max(0, summary["warning_count"] - len(withheld))
            if summary["health"] is not None:
                summary["health"] = {**summary["health"], "level": held_health(run.health, withheld)["level"]}
        out.append(summary)
    return out


def withheld_warnings(db: Session, caller: Caller, runs: Sequence[Run]) -> dict[int, list[str]]:
    """{run id: the warnings held back from the caller}: an audit run's claim row warnings, for a member who
    has not seen its study (spec 17 §4.1). Every place that reports a run's warnings, their count or its
    health level to that member leaves them out, so no count tells a veiled fact; share links (and the MCP
    tools, which pass no caller) get them all."""
    user_id = caller.user.id if caller.share is None and caller.user is not None else None
    if user_id is None:
        return {}
    audits = [run for run in runs if run.study_role == "audit" and run.study_id is not None]
    rows = {run.id: _claim_row_warnings(run.summary or {}) for run in audits}
    wanted = {run.study_id for run in audits if rows[run.id]}
    if not wanted:
        return {}
    studies = db.scalars(select(Study).where(Study.id.in_(wanted)))
    unseen = {study.id for study in studies if not has_seen(db, user_id, study)}
    # every claim row warning, not only those among the warnings the summary keeps: the counts take them all
    return {run.id: rows[run.id] for run in audits if run.study_id in unseen and rows[run.id]}


def held_health(health: dict | None, withheld: Sequence[str]) -> dict:
    """`runs.health` with the run-level warnings `withheld` taken out: their count, the level they raise and
    the `parse_warning` severity they alone put there (`health.flags.run_health`: the samples' worst level,
    and the `parse_warning` severity while a run-level warning is left; with none left, the severity stays
    only for a sample's own warning)."""
    health = dict(health or {})
    run_level = sum(1 for w in withheld if not SAMPLE_WARNING.match(w))
    if not health or not run_level:
        return health
    left = max(0, int(health.get("warnings") or 0) - run_level)
    samples = health.get("samples") or {}
    levels = [name for name in LEVELS if samples.get(name)]
    severities = dict(health.get("severity") or {})
    severity = severities.get("parse_warning")
    if left and severity in ("notice", "dirty"):
        levels.append(severity)
    elif not left and not (health.get("flags") or {}).get("parse_warning"):
        severities.pop("parse_warning", None)
    return {**health, "warnings": left, "level": worst(levels), "severity": severities}


def sample_tags(db: Session, samples: Sequence[Sample]) -> dict[int, list[str]]:
    """{sample id: the tags on the sample itself} (`SampleSummary.tags`)."""
    found = tag_service.names_on(db, "sample", [str(s.id) for s in samples])
    return {int(key): names for key, names in found.items()}


# --- PRs and commits ------------------------------------------------------------------------


@router.get("/api/prs")
def list_prs(caller: CallerDep, db: DbSession, project: ProjectSlug = None) -> dict:
    """PRs with runs, per project (PR numbers repeat across projects' repos)."""
    ranked = (
        select(
            Run.project_id,
            Commit.pr,
            Commit.id.label("commit_id"),
            Commit.sha,
            Run.created_at,
            func.row_number()
            .over(partition_by=(Run.project_id, Commit.pr), order_by=Run.created_at.desc())
            .label("rank"),
        )
        .join(Run, Run.commit_id == Commit.id)
        .where(Commit.pr.is_not(None), Run.deleted_at.is_(None), Run.project_id.in_(caller.scope(project)))
        .subquery()
    )
    latest = select(ranked.c.project_id, ranked.c.pr, ranked.c.sha).where(ranked.c.rank == 1).subquery()
    rows = db.execute(
        select(
            ranked.c.project_id,
            ranked.c.pr,
            func.count(func.distinct(ranked.c.commit_id)),
            func.max(ranked.c.created_at),
            latest.c.sha,
        )
        .join(latest, and_(latest.c.pr == ranked.c.pr, latest.c.project_id == ranked.c.project_id))
        .group_by(ranked.c.project_id, ranked.c.pr, latest.c.sha)
        .order_by(func.max(ranked.c.created_at).desc())
    )
    return {
        "items": [
            {
                "project": caller.slug(project_id),
                "pr": pr,
                "commits": commits,
                "last_run_at": last,
                "latest_sha": sha,
            }
            for project_id, pr, commits, last, sha in rows
        ]
    }


@router.get("/api/commits")
def list_commits(
    caller: CallerDep,
    db: DbSession,
    project: ProjectSlug = None,
    pr: int | None = None,
    branch: str | None = None,
    q: str | None = None,
    limit: Limit = 50,
    offset: Offset = 0,
) -> dict:
    query = (
        select(Commit, func.count(Run.id).label("runs"), func.max(Run.created_at).label("last_run_at"))
        .join(Run, Run.commit_id == Commit.id)
        .where(Run.deleted_at.is_(None), Run.project_id.in_(caller.scope(project)))
        .group_by(Commit.id)
    )
    if pr is not None:
        query = query.where(Commit.pr == pr)
    if branch:
        query = query.where(Commit.branch == branch)
    if q and q.strip():
        needle = q.strip()
        query = query.where(
            or_(
                Commit.sha.startswith(needle.lower()),
                Commit.message.ilike(_contains(needle), escape="\\"),
                Commit.branch.ilike(_contains(needle), escape="\\"),
            )
        )
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.execute(
        query.order_by(func.max(Run.created_at).desc(), Commit.id.desc()).limit(limit).offset(offset)
    )
    return {
        "items": [
            {
                "project": caller.slug(commit.project_id),
                "sha": commit.sha,
                "short_sha": commit.short_sha,
                "branch": commit.branch,
                "pr": commit.pr,
                "message": commit.message,
                "runs": runs,
                "last_run_at": last_run_at,
            }
            for commit, runs, last_run_at in rows
        ],
        "total": total,
    }


# --- runs -----------------------------------------------------------------------------------


def run_query(
    caller: Caller,
    *,
    project: str | None = None,
    pr: int | None = None,
    sha: str | None = None,
    branch: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    status: str | None = None,
    has_rejected: bool | None = None,
    pinned: bool | None = None,
    q: str | None = None,
    adapter: str | None = None,
    task: str | None = None,
    model: str | None = None,
    health: str | None = None,
    tag: str | None = None,
    deleted: bool = False,
    held: dict[int, str] | None = None,
) -> Select[tuple[Run]]:
    """The runs `GET /api/runs` lists (newest first), for the caller's projects; the MCP tools add to it.
    `held`: {run id: the health level the caller reads} of the runs whose stored level counts warnings held
    back from them (`held_levels`), which the `health` filter takes instead."""
    ids = caller.scope(project)
    if deleted:
        ids = [project_id for project_id in ids if caller.can(project_id, "admin")]
        if not ids:
            raise HTTPException(403, "requires the admin role")
    query = (
        select(Run)
        .outerjoin(Commit, Commit.id == Run.commit_id)
        .where(Run.project_id.in_(ids), caller.shown_runs())
    )
    query = query.where(Run.deleted_at.is_not(None) if deleted else Run.deleted_at.is_(None))
    if pr is not None:
        query = query.where(or_(Commit.pr == pr, Run.manifest["pr"].astext == str(pr)))
    if sha and sha.strip():
        query = query.where(Commit.sha.startswith(sha.strip().lower()))
    if branch:
        query = query.where(
            or_(
                Commit.branch == branch,
                and_(Commit.branch.is_(None), Run.manifest["branch"].astext == branch),
            )
        )
    if scenario:
        query = query.where(Run.summary.contains({"scenarios": [scenario]}))
    if condition:
        query = query.where(Run.summary.contains({"conditions": [condition]}))
    if status:
        query = query.where(Run.status == status)
    if has_rejected is not None:
        rejected = func.coalesce(Run.summary[("interventions", "rejected")].as_integer(), 0)
        query = query.where(rejected > 0 if has_rejected else rejected == 0)
    if pinned is not None:
        query = query.where(Run.pinned.is_(pinned))
    if adapter:
        query = query.where(Run.summary["adapters"].has_key(adapter))
    if task:
        query = query.where(_has_sample(Sample.facets["task"].astext == task))
    if model:
        name = Sample.facets["model"].astext
        query = query.where(
            _has_sample(or_(name == model, name.like(f"%/{_escape_like(model)}", escape="\\")))
        )
    if health:
        level = Run.health["level"].astext == health
        if held:
            shown = [run_id for run_id, held_level in held.items() if held_level == health]
            level = or_(and_(level, Run.id.not_in(list(held))), Run.id.in_(shown))
        query = query.where(Run.status == "ready", level)
    if tag:
        query = query.where(tag_service.run_clause(tag_service.filter_name(tag)))
    if q and q.strip():
        needle = _contains(q.strip())
        query = query.where(
            or_(
                Run.name.ilike(needle, escape="\\"),
                Run.slug.ilike(needle, escape="\\"),
                Commit.branch.ilike(needle, escape="\\"),
                Commit.sha.ilike(needle, escape="\\"),
                Commit.message.ilike(needle, escape="\\"),
            )
        )
    return query.order_by(Run.created_at.desc(), Run.id.desc())


def page_runs(db: Session, query: Select[tuple[Run]], limit: int, offset: int) -> tuple[list[Run], int]:
    """One page of `query` (with each run's commit, uploader and project loaded) and the total count."""
    total = db.scalar(select(func.count()).select_from(query.order_by(None).subquery())) or 0
    runs = db.scalars(
        query.options(joinedload(Run.commit), joinedload(Run.uploader), joinedload(Run.project))
        .limit(limit)
        .offset(offset)
    ).all()
    return list(runs), total


@router.get("/api/runs")
def list_runs(
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    project: ProjectSlug = None,
    pr: int | None = None,
    sha: str | None = None,
    branch: str | None = None,
    scenario: str | None = None,
    condition: str | None = None,
    status: RunStatus | None = None,
    has_rejected: bool | None = None,
    pinned: bool | None = None,
    q: str | None = None,
    adapter: str | None = None,
    task: str | None = None,
    model: str | None = None,
    health: Annotated[HealthLevel | None, Query(description="Only runs whose health is this level.")] = None,
    tag: Annotated[
        str | None,
        Query(max_length=41, description="Only runs that carry this tag, or hold something that does."),
    ] = None,
    deleted: Annotated[
        bool, Query(description="Project admins: list the soft-deleted runs of their projects instead.")
    ] = False,
    limit: Limit = 50,
    offset: Offset = 0,
) -> dict:
    query = run_query(
        caller,
        project=project,
        pr=pr,
        sha=sha,
        branch=branch,
        scenario=scenario,
        condition=condition,
        status=status,
        has_rejected=has_rejected,
        pinned=pinned,
        q=q,
        adapter=adapter,
        task=task,
        model=model,
        health=health,
        tag=tag or None,
        deleted=deleted,
        held=held_levels(db, caller, project, deleted) if health else None,
    )
    runs, total = page_runs(db, query, limit, offset)
    return {"items": run_summaries(db, runs, settings, caller), "total": total}


def held_levels(db: Session, caller: Caller, project: str | None, deleted: bool) -> dict[int, str]:
    """{run id: the health level the caller reads} of the ready audit runs in reach whose warnings are partly
    held back from them (`withheld_warnings`), so the `health` filter finds a run under the level its row
    shows. Audit runs are few: one for each study revision."""
    if caller.share is not None or caller.user is None:
        return {}
    audits = db.scalars(
        select(Run).where(
            Run.project_id.in_(caller.scope(project)),
            Run.study_role == "audit",
            Run.status == "ready",
            Run.deleted_at.is_not(None) if deleted else Run.deleted_at.is_(None),
        )
    ).all()
    held = withheld_warnings(db, caller, audits)
    return {
        run.id: held_health(run.health, held[run.id]).get("level") or "clean"
        for run in audits
        if run.id in held
    }


@router.get("/api/runs/{slug}")
def run_detail(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug, caller)
    ensure_health(db, run)
    files = db.execute(
        select(RunFile.path, RunFile.kind, Blob.size)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id)
        .order_by(RunFile.path)
    )
    samples = db.scalars(
        select(Sample)
        .where(Sample.run_id == run.id)
        .order_by(Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id)
    ).all()
    ids = [s.id for s in samples]
    branches, interventions = branch_counts(db, ids), intervention_counts(db, ids)
    graded = graded_scorers(s.scores for s in samples)
    tagged = sample_tags(db, samples)
    summary = run.summary or {}
    user_id = caller.user.id if caller.share is None and caller.user is not None else None
    unseen = _unseen_audit(db, user_id, run)
    # asked once for the run, not per file: every file but the raw record is veiled then (`veiled_run_file`)
    held = unseen or awaited_veil(db, caller, run)
    health = (run.health or None) if run.status == "ready" else None
    # the counts hold only what is sent: a warning held back is in neither
    shown = run_summaries(db, [run], settings, caller)[0]
    withheld = withheld_warnings(db, caller, [run]).get(run.id, [])
    held_back = set(withheld)
    warnings = [w for w in summary.get("warnings", []) if w not in held_back]
    if health is not None and withheld:
        health = held_health(health, withheld)
    detail = {
        **shown,
        "manifest": run.manifest,
        "files": [
            {
                "path": path,
                "kind": kind,
                "size": size,
                "veiled": held and not raw_record(path),
            }
            for path, kind, size in files
        ],
        "samples": [
            sample_summary(s, run, branches.get(s.id, 0), interventions.get(s.id), graded, tagged.get(s.id))
            for s in samples
        ],
        "error": run.error,
        "warnings": warnings,
        "reindex_error": summary.get("reindex_error"),
        "findings": [] if unseen else summary.get("findings", []),
        "deleted_at": run.deleted_at,
        "health": health,
        "factors": run.factors or [],
        "measures": measures(samples),
    }
    if not unseen and note_seen(db, caller, run):
        db.commit()
    return detail


def _unseen_audit(db: Session, user_id: int | None, run: Run) -> bool:
    """Whether the run is an audit run of a study (the current one or an earlier one) that the member has not
    seen (spec 17 §4.1): its result files, findings and claim row warnings wait for the reveal."""
    if run.study_role != "audit" or run.study_id is None:
        return False
    study = db.get(Study, run.study_id)
    return study is not None and not has_seen(db, user_id, study)


def _claim_row_warnings(summary: dict) -> list[str]:
    """The audit run's warnings about single claims (`study.row_warnings.claims`): one can quote a claim's
    verdict or say why it cannot be recounted, so they are veiled like the claims."""
    study = summary.get("study")
    rows = study.get("row_warnings") if isinstance(study, dict) else None
    claims = rows.get("claims") if isinstance(rows, dict) else None
    return [str(w) for w in claims] if isinstance(claims, list) else []


@router.get("/api/runs/{slug}/samples")
def run_samples(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    health: Annotated[
        HealthLevel | None, Query(description="Only samples whose health is this level.")
    ] = None,
    scenario: str | None = None,
    condition: str | None = None,
    values: Annotated[
        str | None,
        Query(
            max_length=200, description="A measure (`RunDetail.measures`): each sample's agent_values of it."
        ),
    ] = None,
    tag: Annotated[
        str | None,
        Query(
            max_length=41,
            description="Only samples that carry this tag, or hold a branch or message that does.",
        ),
    ] = None,
    limit: Limit = MAX_LIMIT,
    offset: Offset = 0,
) -> dict:
    """The run's samples (`SampleSummary`), filtered by health level, scenario, condition and tag; with
    `values`, each carries `agent_values`, `{agent: value}` of that measure (null when incomplete)."""
    run = get_run(db, slug, caller)
    ensure_health(db, run)
    query = select(Sample).where(Sample.run_id == run.id)
    if health:
        query = query.where(Sample.health["level"].astext == health)
    if scenario:
        query = query.where(Sample.scenario == scenario)
    if condition:
        query = query.where(Sample.condition == condition)
    if tag:
        query = query.where(tag_service.sample_clause(tag_service.filter_name(tag)))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    samples = db.scalars(
        query.order_by(Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id)
        .limit(limit)
        .offset(offset)
    ).all()
    ids = [s.id for s in samples]
    branches, interventions = branch_counts(db, ids), intervention_counts(db, ids)
    graded = run_graded_scorers(db, run.id)
    tagged = sample_tags(db, samples)
    return {
        "items": [
            sample_summary(
                s,
                run,
                branches.get(s.id, 0),
                interventions.get(s.id),
                graded,
                tagged.get(s.id),
                measure=values or None,
            )
            for s in samples
        ],
        "total": total,
    }


@router.get("/api/runs/{slug}/compare")
def compare_run(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    settings: SettingsDep,
    base: Annotated[
        str, Query(description="`auto` (the latest comparable run on the default branch) or a run slug.")
    ] = "auto",
) -> dict:
    """The run against a baseline of its project: rows per (scenario, condition), regressions, conclusion."""
    head = get_run(db, slug, caller)
    named = None if base == "auto" else get_run(db, base, caller)
    try:
        baseline, result = comparison(db, head, named)
    except NotComparable as exc:
        raise HTTPException(exc.status, str(exc)) from None
    if baseline is not None and not caller.reaches_run(baseline):
        # a share link reaches one run: the baseline is another, so the comparison is not shared
        raise HTTPException(404, "run not found")
    head_summary, *base_summary = run_summaries(
        db, [head, *([baseline] if baseline else [])], settings, caller
    )
    pairs = transcript_pairs(db, head, baseline)
    return {
        "head": head_summary,
        "base": base_summary[0] if base_summary else None,
        "auto": base == "auto",
        **result,
        "rows": [{**row, "pair": pairs.get((row["scenario"], row["condition"]))} for row in result["rows"]],
    }


def transcript_pairs(db: Session, head: Run, base: Run | None) -> dict[tuple[str, str], dict[str, int]]:
    """The two samples of each (scenario, condition) that the compare page's "Compare transcripts" opens:
    the first head sample (by epoch, then sample id) whose sample id and epoch the base's cell also has, else
    the first sample on each side. A cell that one side lacks has no pair, and nothing has one without a base.
    """
    if base is None:
        return {}
    rows = db.execute(
        select(Sample.run_id, Sample.id, Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id)
        .where(Sample.run_id.in_((head.id, base.id)))
        .order_by(Sample.scenario, Sample.condition, Sample.epoch, Sample.sample_id, Sample.id)
    ).all()
    heads: dict[tuple[str, str], list[tuple[tuple[int, str], int]]] = {}
    bases: dict[tuple[str, str], dict[tuple[int, str], int]] = {}
    for run_id, sample, scenario, condition, epoch, sample_id in rows:
        if run_id == head.id:
            heads.setdefault((scenario, condition), []).append(((epoch, sample_id), sample))
        else:
            bases.setdefault((scenario, condition), {}).setdefault((epoch, sample_id), sample)
    pairs = {}
    for cell, samples in heads.items():
        theirs = bases.get(cell)
        if not theirs:
            continue
        both = next(((theirs[key], sample) for key, sample in samples if key in theirs), None)
        base_id, head_id = both or (next(iter(theirs.values())), samples[0][1])
        pairs[cell] = {"base": base_id, "head": head_id}
    return pairs


def _set_pinned(slug: str, pinned: bool, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug, caller)
    caller.require(run.project_id, "uploader")
    run.pinned = pinned
    db.commit()
    return run_summaries(db, [run], settings, caller)[0]


@router.post("/api/runs/{slug}/pin")
def pin_run(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    return _set_pinned(slug, True, caller, db, settings)


@router.delete("/api/runs/{slug}/pin")
def unpin_run(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    return _set_pinned(slug, False, caller, db, settings)


@router.delete("/api/runs/{slug}", status_code=204)
def delete_run(slug: str, caller: CallerDep, db: DbSession) -> Response:
    """Soft delete (project admins): hidden at once, purged by `cosmos compact` after 30 days. Its share
    links are revoked, so a restore does not reopen them."""
    run = get_run(db, slug, caller)
    caller.require(run.project_id, "admin")
    run.deleted_at = utcnow()
    revoke_run_links(db, [run.id], run.deleted_at)
    queue_check(db, run)  # a CI run's check run says it was deleted
    db.commit()
    return Response(status_code=204)


@router.post("/api/runs/{slug}/restore")
def restore_run(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    run = get_run(db, slug, caller)
    caller.require(run.project_id, "admin")
    run.deleted_at = None
    if run.status == "uploading":
        # Restoring an abandoned upload counts as activity: its uploader gets a full STALE_UPLOAD_HOURS
        # to resume it before the sweep removes it again.
        run.created_at = utcnow()
    elif run.status in ("queued", "parsing") and not jobs.in_flight(db, jobs.PARSE, run.id):
        # Deleted before the worker parsed it: its parse job ended without parsing, so it is parsed now.
        jobs.enqueue(db, jobs.PARSE, run.id)
    queue_check(db, run)
    db.commit()
    ensure_health(db, run)  # the rules may have changed while it was deleted (no recompute reached it)
    return run_summaries(db, [run], settings, caller)[0]


# A project that turned its reports' scripts off (`settings.reports.scripts`, docs/specs/16-reports.md 4.2)
# gets its reports as HTML and CSS alone, here as in the frame, so no URL runs what the project turned off.
REPORT_CSP_STATIC = (
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; "
    "base-uri 'none'"
)


def report_csp(project: Project) -> str:
    """The files endpoint's CSP for a report of the project, by its scripts switch (read on every request)."""
    return REPORT_CSP if project_settings(project).reports.scripts else REPORT_CSP_STATIC


@router.get("/api/runs/{slug}/files/{path:path}")
def run_file(slug: str, path: str, caller: CallerDep, db: DbSession, store: BlobStoreDep) -> Response:
    """A run's stored file. A result file of a study's audit run answers 409 to a member who has not seen the
    study (`reports.access.veiled_run_file`; spec 17 §4.1, spec 16 §4.2); its raw record stays open."""
    if "\x00" in slug or "\x00" in path:  # names no run or file, and a Postgres text value cannot hold it
        raise HTTPException(404, "file not found")
    run = get_run(db, slug, caller)
    row = db.execute(
        select(RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == path)
    ).first()
    if row is None:
        raise HTTPException(404, "file not found")
    kind, blob = row
    if veiled_run_file(db, caller, run, path):
        return JSONResponse(VEILED, status_code=409)
    if note_seen(db, caller, run, path):
        db.commit()
    return file_response(db, store, path, kind, blob, report_csp=report_csp(run.project))


def _filename(path: str) -> str:
    """The `filename` of a run file's Content-Disposition: its name in quotes, or, for a name a header cannot
    carry as it is (a character outside printable Latin-1), percent-encoded UTF-8 (RFC 6266)."""
    name = path.rsplit("/", 1)[-1].replace('"', "")
    if all(" " <= ch <= "~" or "\xa0" <= ch <= "\xff" for ch in name):
        return f'filename="{name}"'
    return f"filename*=utf-8''{quote(name)}"


def file_response(
    db: Session, store: BlobStore, path: str, kind: str, blob: Blob, *, report_csp: str = REPORT_CSP
) -> StreamingResponse:
    """A run file as the files endpoint serves it (docs/specs/16-reports.md, 4.2): an image as the type its
    bytes have, never the suffix's, inline and cached privately; Markdown as plain text, never HTML; a report
    under `report_csp`; logs and other files as attachments. A blob stored before every file was scanned is
    scanned once first, and never handed out with a secret (403)."""
    storage_key, size = blob.storage_key, blob.size
    if storage_key is None:
        raise HTTPException(404, "file was never uploaded")
    if blob.scanned_at is None:
        # Stored before every file was scanned: scan once now, and never hand out a file with a secret.
        with store.local_file(storage_key) as local:
            try:
                hit = scan_file(local)
            except MetadataTooLarge as exc:
                raise HTTPException(403, f"{path}: its {exc}; not served") from None
        if hit is not None:
            raise HTTPException(403, f"{path}: contains a secret matching {hit.describe()}; not served")
        blob.scanned_at = utcnow()
        db.commit()
    filename = _filename(path)
    headers = {"Content-Length": str(size)}
    media_type = MEDIA_TYPES.get(kind, "application/octet-stream")
    if kind == "image" and blob.image_type in filetypes.IMAGE_TYPES:
        media_type = filetypes.IMAGE_TYPES[blob.image_type]
        headers["Content-Disposition"] = f"inline; {filename}"
        headers["Cache-Control"] = "private, max-age=86400"
        headers["Cross-Origin-Resource-Policy"] = "same-origin"
    elif kind == "markdown":
        headers["Content-Disposition"] = f"inline; {filename}"
    elif kind == "report":
        headers["Content-Security-Policy"] = report_csp
    elif kind in ("eval", "other", "image"):  # an image here was never validated: a download
        headers["Content-Disposition"] = f"attachment; {filename}"
    return StreamingResponse(store.iter_chunks(storage_key), media_type=media_type, headers=headers)
