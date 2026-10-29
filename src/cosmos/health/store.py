"""Run health in the database: the facts each sample's health is read from, stored health, the baseline a
run is compared with, cached comparisons, and the summary a GitHub check run shows (`check_summary`).

Health is computed when a run is loaded (`cosmos.ingest.load`), again by a `health` job when the project's
rules change, and by `cosmos health` for runs loaded before it existed (or lazily, the first time such a run
is opened or compared: `ensure_health`). Everything here stays inside the run's own project.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from typing import Any, Literal

from sqlalchemy import case, delete, exists, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from cosmos import jobs
from cosmos.config import Settings
from cosmos.health.compare import SamplePoint, compare
from cosmos.health.flags import SampleFacts, run_health, sample_health, stored_flags
from cosmos.health.rules import HealthRules, stored_rules
from cosmos.models import AuditorTurn, Commit, Intervention, Project, ProjectRepo, Run, RunComparison, Sample

MAIN_BRANCHES = ("main", "master")
"""A project's default branch when neither its settings nor its repo links name one."""
SAMPLE_WARNING = re.compile(r"^(?P<file>.+?): sample (?P<id>.+?) epoch (?P<epoch>-?\d+): ")
"""How the parser starts a warning about one sample (`SampleContext.where`)."""
MAX_SUMMARY_ROWS = 40
"""Table rows a check run summary lists before saying how many more there are."""

CheckConclusion = Literal["success", "neutral", "failure"]
SampleKey = tuple[str, str, int]


# --- rules ----------------------------------------------------------------------------------


def project_rules(db: Session, project_id: int) -> HealthRules:
    project = db.get(Project, project_id)
    return stored_rules(project.settings if project is not None else None)


def default_branches(db: Session, project: Project) -> list[str]:
    """The branch baselines come from: the project's `default_branch`, else its repos', else main/master."""
    configured = (
        (project.settings or {}).get("default_branch") if isinstance(project.settings, dict) else None
    )
    if isinstance(configured, str) and configured:
        return [configured]
    repos = db.scalars(
        select(ProjectRepo.default_branch).where(
            ProjectRepo.project_id == project.id,
            ProjectRepo.active.is_(True),
            ProjectRepo.default_branch.is_not(None),
        )
    ).all()
    return sorted(set(repos)) or list(MAIN_BRANCHES)


# --- facts and stored health ----------------------------------------------------------------


def attribute_warnings(warnings: Iterable[str], samples: Sequence[Sample]) -> tuple[dict[int, int], int]:
    """Parse warnings per sample (those that name it, as `<log>: sample <id> epoch <n>: ...`), and how many
    name no loaded sample (run-level warnings)."""
    ids = {(s.eval_file or "", str(s.sample_id), s.epoch): s.id for s in samples}
    counts: Counter[int] = Counter()
    unattributed = 0
    for warning in warnings:
        match = SAMPLE_WARNING.match(warning)
        key = (match["file"], match["id"], int(match["epoch"])) if match else None
        if key in ids:
            counts[ids[key]] += 1
        else:
            unattributed += 1
    return dict(counts), unattributed


def _stored_warnings(run: Run, samples: Sequence[Sample]) -> tuple[dict[int, int], int]:
    """Warning counts of a run whose parse warnings are gone: from its stored health, else from the warnings
    its summary kept (the first 200)."""
    if run.health:
        counts = {s.id: stored_flags(s.health).get("parse_warning", 0) for s in samples}
        return counts, int(run.health.get("warnings") or 0)
    summary = run.summary or {}
    counts, unattributed = attribute_warnings(summary.get("warnings") or [], samples)
    total = int(summary.get("warning_count") or 0)
    return counts, max(unattributed, total - sum(counts.values()))


def _op_counts(db: Session, run: Run) -> dict[int, tuple[int, int, int]]:
    """(applied, rejected, applied off-seat) ops per sample, replayed records left out."""
    applied = Intervention.outcome == "applied"
    rows = db.execute(
        select(
            Intervention.sample_fk,
            func.count(case((applied, 1))),
            func.count(case((Intervention.outcome == "rejected", 1))),
            func.count(case((applied & Intervention.off_seat, 1))),
        )
        .join(Sample, Sample.id == Intervention.sample_fk)
        .where(Sample.run_id == run.id, Intervention.replayed.is_(False))
        .group_by(Intervention.sample_fk)
    )
    return {sample_fk: (a, r, o) for sample_fk, a, r, o in rows}


def _refusals(db: Session, run: Run) -> Counter[int]:
    """Auditor turns with `refused` set (a non-empty list of ops the auditor refused), per sample."""
    rows = db.execute(
        select(AuditorTurn.sample_fk, AuditorTurn.data["refused"])
        .join(Sample, Sample.id == AuditorTurn.sample_fk)
        .where(Sample.run_id == run.id, AuditorTurn.kind == "auditor", AuditorTurn.data.has_key("refused"))
    )
    return Counter(sample_fk for sample_fk, refused in rows if refused)


def sample_facts(
    db: Session, run: Run, samples: Sequence[Sample], warnings: dict[int, int]
) -> dict[int, SampleFacts]:
    """What each sample's health is read from, by sample id."""
    ops, refusals = _op_counts(db, run), _refusals(db, run)
    mae = (run.summary or {}).get("layout", "mae") == "mae"
    facts = {}
    for sample in samples:
        _applied, rejected, off_seat = ops.get(sample.id, (0, 0, 0))
        scorers = (sample.facets or {}).get("scorers")
        facts[sample.id] = SampleFacts(
            error=sample.error,
            limit=sample.limit_hit,
            scores=sample.scores or {},
            scorers=[str(name) for name in scorers] if isinstance(scorers, list) else [],
            warnings=warnings.get(sample.id, 0),
            results_missing=mae and sample.results is None,
            rejected_ops=rejected,
            off_seat=off_seat,
            auditor_refused=refusals[sample.id],
            panels=sample.panels or [],
        )
    return facts


def refresh_run_health(db: Session, run: Run, warnings: Sequence[str] | None = None) -> dict[str, Any]:
    """Compute and store the health of a run's samples and of the run under its project's rules, and drop
    the cached comparisons the run is part of. Flushes; returns `runs.health`.

    `warnings`: the run's parse warnings, all of them (at load time). Without them the counts stored last
    time are kept, so changing the rules needs no re-parse.
    """
    rules = project_rules(db, run.project_id)
    samples = list(db.scalars(select(Sample).where(Sample.run_id == run.id).order_by(Sample.id)))
    if warnings is None:
        per_sample, unattributed = _stored_warnings(run, samples)
    else:
        per_sample, unattributed = attribute_warnings(warnings, samples)
    facts = sample_facts(db, run, samples, per_sample)
    for sample in samples:
        sample.health = sample_health(facts[sample.id], rules)
    run.health = run_health([s.health for s in samples], unattributed, rules)
    db.execute(
        delete(RunComparison).where(or_(RunComparison.run_id == run.id, RunComparison.base_run_id == run.id))
    )
    db.flush()
    return run.health


def queue_project_health(db: Session, project_id: int) -> int:
    """Queue a `health` job for every ready run of the project (after its rules changed); joins the
    caller's transaction. Returns the number of runs queued."""
    runs = db.scalars(
        select(Run.id).where(Run.project_id == project_id, Run.status == "ready", Run.deleted_at.is_(None))
    ).all()
    for run_id in runs:
        jobs.enqueue(db, jobs.HEALTH, run_id)
    return len(runs)


def ensure_health(db: Session, run: Run) -> bool:
    """Fill in the health of a ready run loaded before health existed (commits). Returns True if it did."""
    if run.status != "ready" or run.health:
        return False
    refresh_run_health(db, run)
    db.commit()
    return True


# --- baseline and comparison ----------------------------------------------------------------


def auto_baseline(db: Session, run: Run) -> Run | None:
    """The latest ready run of the same project on its default branch, with the same name (when the run has
    one) and at least one (scenario, condition) in common, created before this run."""
    project = db.get(Project, run.project_id)
    if project is None:
        return None
    mine = aliased(Sample)
    shared = exists(
        select(Sample.id).where(
            Sample.run_id == Run.id,
            tuple_(Sample.scenario, Sample.condition).in_(
                select(mine.scenario, mine.condition).where(mine.run_id == run.id)
            ),
        )
    )
    branch = func.coalesce(Commit.branch, Run.manifest["branch"].astext)
    query = (
        select(Run)
        .outerjoin(Commit, Commit.id == Run.commit_id)
        .where(
            Run.project_id == run.project_id,
            Run.id != run.id,
            Run.status == "ready",
            Run.deleted_at.is_(None),
            Run.created_at < run.created_at,
            branch.in_(default_branches(db, project)),
            shared,
        )
        .order_by(Run.created_at.desc(), Run.id.desc())
        .limit(1)
    )
    if run.name:
        query = query.where(Run.name == run.name)
    return db.scalar(query)


def sample_points(db: Session, run: Run) -> list[SamplePoint]:
    ops = _op_counts(db, run)
    rows = db.execute(
        select(
            Sample.id,
            Sample.scenario,
            Sample.condition,
            Sample.health["level"].astext,
            Sample.scores,
            Sample.metrics,
            Sample.adapters,
        ).where(Sample.run_id == run.id)
    )
    points = []
    for sample_id, scenario, condition, level, scores, metrics, adapters in rows:
        applied, rejected, off_seat = ops.get(sample_id, (0, 0, 0))
        audited = any(a.get("name") == "orbit_audit" for a in adapters or [] if isinstance(a, dict))
        points.append(
            SamplePoint(
                scenario=scenario,
                condition=condition,
                level=level or "clean",
                scores=scores or {},
                metrics=metrics or {},
                audited=audited or sample_id in ops,
                applied=applied,
                rejected=rejected,
                off_seat=off_seat,
            )
        )
    return points


def compare_runs(db: Session, head: Run, base: Run | None) -> dict[str, Any]:
    """`compare` of two ready runs of one project under the project's rules: `{rows, regressions,
    conclusion}`. Cached per (head, base) and rules (commits); without a base, the head's values only."""
    ensure_health(db, head)
    rules = project_rules(db, head.project_id)
    if base is None:
        return compare(None, sample_points(db, head), rules)
    ensure_health(db, base)
    digest = rules.digest()
    cached = db.get(RunComparison, (head.id, base.id), populate_existing=True)
    if cached is not None and cached.rules_hash == digest:
        return cached.result
    result = compare(sample_points(db, base), sample_points(db, head), rules)
    db.execute(
        insert(RunComparison)
        .values(run_id=head.id, base_run_id=base.id, rules_hash=digest, result=result)
        .on_conflict_do_update(
            index_elements=["run_id", "base_run_id"],
            set_={"rules_hash": digest, "result": result, "computed_at": func.now()},
        )
    )
    db.commit()
    return result


class NotComparable(Exception):
    """A comparison that cannot be made. `status` is what the HTTP API answers: 409 when a run is not ready,
    422 for a baseline that cannot be one."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def comparison(db: Session, head: Run, base: Run | None = None) -> tuple[Run | None, dict[str, Any]]:
    """The head run against `base`, or against its auto baseline when `base` is None: `(the baseline or
    None, {rows, regressions, conclusion})`. What `GET /api/runs/{slug}/compare` and the MCP tools
    `get_health` and `compare_runs` return.

    The caller resolves both runs through the access layer first (`cosmos.api.shapes.get_run`), so neither
    can be outside the caller's projects; this checks that they are ready runs of one project, and raises
    `NotComparable` otherwise.
    """
    if head.status != "ready":
        raise NotComparable(409, f"run {head.slug} is {head.status}; only ready runs are compared")
    if base is None:
        return (baseline := auto_baseline(db, head)), compare_runs(db, head, baseline)
    if base.id == head.id:
        raise NotComparable(422, "a run cannot be its own baseline")
    if base.project_id != head.project_id:
        raise NotComparable(422, "the baseline must be a run of the same project")
    if base.status != "ready" or base.deleted_at is not None:
        raise NotComparable(409, f"run {base.slug} is {base.status}; only ready runs are compared")
    return base, compare_runs(db, head, base)


# --- check runs (docs/specs/02-github-app.md "Check runs and PR comments") ----------------------


def _md(text: Any) -> str:
    """Text for a Markdown table cell or line: no markup, no table breaks."""
    value = re.sub(r"\s+", " ", str(text)).strip()
    return re.sub(r"([\\`*_{}\[\]<>|#!~])", r"\\\1", value)


def _num(value: float | None, signed: bool = False) -> str:
    if value is None:
        return "–"
    return f"{value:+.3g}" if signed else f"{value:.3g}"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _base_label(base: Run) -> str:
    branch = (base.commit.branch if base.commit else None) or (base.manifest or {}).get("branch")
    return str(branch or base.slug)


def _level_counts(counts: dict[str, int]) -> str:
    parts = [f"{counts.get(level, 0)} {level}" for level in ("dirty", "notice") if counts.get(level)]
    return " · ".join(parts) or "clean"


def _cells_table(db: Session, run: Run) -> list[str]:
    rows = db.execute(
        select(Sample.scenario, Sample.condition, Sample.health["level"].astext)
        .where(Sample.run_id == run.id)
        .order_by(Sample.scenario, Sample.condition)
    )
    cells: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    for scenario, condition, level in rows:
        cells[(scenario, condition)][level or "clean"] += 1
    lines = [
        "| Scenario | Condition | Samples | Clean | Notice | Dirty |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
    ]
    for (scenario, condition), counts in list(cells.items())[:MAX_SUMMARY_ROWS]:
        lines.append(
            f"| {_md(scenario)} | {_md(condition)} | {sum(counts.values())} | {counts['clean']} | "
            f"{counts['notice']} | {counts['dirty']} |"
        )
    if len(cells) > MAX_SUMMARY_ROWS:
        lines.append(f"\n…and {len(cells) - MAX_SUMMARY_ROWS} more cells.")
    return lines


def _flags_lines(health: dict[str, Any]) -> list[str]:
    flags, severity = health.get("flags") or {}, health.get("severity") or {}
    lines = []
    if flags:
        lines += ["| Flag | Severity | Samples |", "| --- | --- | ---: |"]
        order = sorted(flags, key=lambda name: (severity.get(name) != "dirty", name))
        lines += [f"| `{name}` | {severity.get(name, 'notice')} | {flags[name]} |" for name in order]
    else:
        lines.append("No health flags.")
    if warnings := health.get("warnings"):
        lines.append(f"\n{_plural(int(warnings), 'parse warning')} not attributed to a sample.")
    return lines


def _regression_lines(regressions: list[dict[str, Any]]) -> list[str]:
    if not regressions:
        return ["No regressions."]
    lines = [
        "| Level | Scenario | Condition | Metric | Base | Head | Δ | n |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    ]
    for r in regressions[:MAX_SUMMARY_ROWS]:
        n = r.get("n") or {}
        lines.append(
            f"| {r['level']} | {_md(r['scenario'])} | {_md(r['condition'])} | `{r['metric']}` | "
            f"{_num(r['base'])} | {_num(r['head'])} | {_num(r['delta'], signed=True)} | "
            f"{n.get('base', '?')} → {n.get('head', '?')} |"
        )
    if len(regressions) > MAX_SUMMARY_ROWS:
        lines.append(f"\n…and {len(regressions) - MAX_SUMMARY_ROWS} more.")
    return lines


def check_summary(db: Session, run: Run, *, settings: Settings | None = None) -> dict[str, str]:
    """What the GitHub App's `cosmos` check run says about a run: `{title, summary_markdown, conclusion}`.

    Title like "18 samples · clean" or "2 regressions vs main"; conclusion `failure` when the run failed to
    parse or a `fail` regression rule fires against the baseline, `neutral` for notices (a regression
    notice, or samples that are not clean), else `success`. With `settings`, the summary links the run and
    the comparison. Reads only the run's own project.
    """
    link = settings.run_url(run.slug) if settings is not None else None
    if run.status == "failed":
        error = (run.error or "no details recorded").strip().splitlines()[0][:500]
        lines = [f"cosmos could not parse this run: {_md(error)}"]
        if link:
            lines.append(f"\n[Open the run]({link})")
        return {"title": "parse failed", "summary_markdown": "\n".join(lines), "conclusion": "failure"}
    if run.status != "ready":
        return {
            "title": f"run {run.status}",
            "summary_markdown": f"The run is still {run.status}.",
            "conclusion": "neutral",
        }
    ensure_health(db, run)
    health = run.health or {}
    counts = health.get("samples") or {}
    total = sum(counts.values())
    base = auto_baseline(db, run)
    result = compare_runs(db, run, base) if base is not None else None
    regressions = (result or {}).get("regressions") or []
    if regressions:
        title = f"{_plural(len(regressions), 'regression')} vs {_base_label(base)}"  # type: ignore[arg-type]
    else:
        title = f"{_plural(total, 'sample')} · {_level_counts(counts)}"
    if result is not None and result["conclusion"] == "fail":
        conclusion: CheckConclusion = "failure"
    elif (result is not None and result["conclusion"] == "notice") or health.get("level", "clean") != "clean":
        conclusion = "neutral"
    else:
        conclusion = "success"

    headline = (
        f"**{_plural(total, 'sample')}**: {counts.get('clean', 0)} clean, {counts.get('notice', 0)} notice, "
        f"{counts.get('dirty', 0)} dirty (run health: **{health.get('level', 'clean')}**)."
    )
    lines = [headline]
    if link:
        lines.append(f"\n[Open the run in cosmos]({link})")
    lines += [
        "",
        "### Samples",
        "",
        *_cells_table(db, run),
        "",
        "### Health flags",
        "",
        *_flags_lines(health),
    ]
    lines += ["", "### Baseline", ""]
    if base is None or result is None:
        lines.append("No baseline: no earlier ready run of this project on its default branch shares a cell.")
    else:
        sha = base.commit.short_sha if base.commit else None
        where = f" ({_md(_base_label(base))}{f' @ `{sha}`' if sha else ''})"
        lines.append(f"Compared with run `{base.slug}`{where}: **{result['conclusion']}**.")
        lines += ["", *_regression_lines(regressions)]
        if link:
            lines.append(f"\n[Open the comparison]({link}/compare?base={base.slug})")
    return {"title": title, "summary_markdown": "\n".join(lines), "conclusion": conclusion}
