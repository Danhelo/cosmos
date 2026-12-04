"""Run health in the database: the facts each sample's health is read from, stored health, the baseline a
run is compared with, cached comparisons, and the summary a GitHub check run shows (`check_summary`).

Health is computed when a run is loaded (`cosmos.ingest.load`), again by a `health` job when the project's
rules change, and by `cosmos health` for runs loaded before it existed. It is also brought up to date lazily
(`ensure_health`) when a run is opened or compared whose stored health was computed under other flag
severities than its project's, or never. Everything here stays inside the run's own project.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from typing import Any, Literal

from sqlalchemy import case, delete, exists, func, literal, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from cosmos import jobs
from cosmos.config import Settings
from cosmos.health.compare import SamplePoint, compare
from cosmos.health.flags import SampleFacts, run_health, sample_health, stored_flags, worst
from cosmos.health.rules import HealthRules, stored_rules
from cosmos.models import (
    AuditorTurn,
    Commit,
    Intervention,
    Job,
    Project,
    ProjectRepo,
    Run,
    RunComparison,
    Sample,
)

MAIN_BRANCHES = ("main", "master")
"""A project's default branch when neither its settings nor its repo links name one."""
SAMPLE_WARNING = re.compile(r"^(?P<file>.+?): sample (?P<id>.+?) epoch (?P<epoch>-?\d+): ")
"""How the parser starts a warning about one sample (`SampleContext.where`)."""
MAX_SUMMARY_ROWS = 40
"""Table rows a check run summary lists before saying how many more there are."""
PARSING = ("queued", "parsing")
"""Run statuses whose load is still to come or under way."""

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
    time are kept, so changing the rules needs no re-parse. The caller holds the run's row lock (a load,
    a `health` job and `ensure_health` take it), so two refreshes, or a refresh and a comparison being
    cached, take turns.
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
    weighed = run_health([s.health for s in samples], unattributed, rules)
    if run.partial:
        # a live run closed without its files (spec 21 §5.3): a health notice, whatever the rules weigh
        weighed["level"] = worst((weighed["level"], "notice"))
    run.health = {**weighed, "flags_hash": rules.flags_digest()}
    _forget_comparisons(db, run)
    db.flush()
    return run.health


def forget_health(db: Session, run: Run) -> None:
    """Drop the health of a run whose samples are gone (a reindex that found a secret), and its cached
    comparisons. Joins the caller's transaction."""
    run.health = {}
    _forget_comparisons(db, run)


def _forget_comparisons(db: Session, run: Run) -> None:
    db.execute(
        delete(RunComparison).where(or_(RunComparison.run_id == run.id, RunComparison.base_run_id == run.id))
    )


def health_is_current(db: Session, run: Run) -> bool:
    """Whether the run's stored health was computed under its project's current flag severities."""
    if not run.health:
        return False
    return run.health.get("flags_hash") == project_rules(db, run.project_id).flags_digest()


def queue_project_health(db: Session, project_id: int) -> int:
    """After the project's rules changed, queue a `health` job for each run whose health they change: ready
    runs computed under other flag severities, and runs still to be loaded (a load may have read the
    rules before they changed). One statement; a run that has a queued job keeps it. Joins the caller's
    transaction; returns the number of runs to recompute."""
    digest = project_rules(db, project_id).flags_digest()
    stale = select(Run.id).where(
        Run.project_id == project_id,
        Run.deleted_at.is_(None),
        or_(
            Run.status.in_(PARSING),
            (Run.status == "ready") & Run.health["flags_hash"].astext.is_distinct_from(digest),
        ),
    )
    count = db.scalar(select(func.count()).select_from(stale.subquery())) or 0
    queued = select(Job.run_id).where(
        Job.kind == jobs.HEALTH, Job.status == "queued", Job.run_id.is_not(None)
    )
    db.execute(
        insert(Job).from_select(  # status and attempts: their defaults, queued and 0
            ["kind", "run_id"],
            stale.with_only_columns(literal(jobs.HEALTH), Run.id).where(Run.id.not_in(queued)),
        )
    )
    return count


def ensure_health(db: Session, run: Run) -> bool:
    """Bring a ready run's health up to its project's current rules when it was computed under other flag
    severities, or never (loaded before health existed, restored after a rules change, a recompute that
    failed). Returns True if it did (and committed).

    Checked without a lock first, so reading a current run costs nothing; a stale run is locked as a load
    or a `health` job locks it, and checked again, so a reindex in progress is waited for, not overwritten.
    """
    if run.status != "ready" or health_is_current(db, run):
        return False
    locked = db.scalar(
        select(Run).where(Run.id == run.id).with_for_update().execution_options(populate_existing=True)
    )
    if locked is None or locked.status != "ready" or health_is_current(db, locked):
        db.commit()  # release the lock
        return False
    refresh_run_health(db, locked)
    db.commit()
    return True


# --- baseline and comparison ----------------------------------------------------------------


def chosen_name(run: Run) -> str | None:
    """The name the run's uploader chose (the manifest's `name`: `cosmos upload --name`, the action's `name`),
    or None. A run uploaded without one still has a `name`, the server's `<branch> @ <short sha>`, which
    differs on every commit and so never names a series of runs."""
    named = (run.manifest or {}).get("name")
    return str(named).strip() or None if named is not None else None


def auto_baseline(db: Session, run: Run) -> Run | None:
    """The latest ready run of the same project on its default branch, with the same name (when the run's
    uploader chose one, `chosen_name`) and at least one (scenario, condition) in common, created before this
    run."""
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
    # The run's own branch: its commit's row has the branch of the first run uploaded at that sha.
    branch = func.coalesce(func.nullif(Run.manifest["branch"].astext, ""), Commit.branch)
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
    if (name := chosen_name(run)) is not None:
        query = query.where(Run.name == name)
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
    if base is None:
        return compare(None, sample_points(db, head), project_rules(db, head.project_id))
    ensure_health(db, base)
    # Both runs are share-locked until the result is cached: refreshing a run's health (a load, a health
    # job) drops its cached comparisons, so it must not commit between reading the samples and storing
    # what was computed from them.
    db.execute(
        select(Run.id).where(Run.id.in_((head.id, base.id))).order_by(Run.id).with_for_update(read=True)
    )
    rules = project_rules(db, head.project_id)
    digest = rules.digest()
    cached = db.get(RunComparison, (head.id, base.id), populate_existing=True)
    if cached is not None and cached.rules_hash == digest:
        result = cached.result
        db.commit()  # release the locks
        return result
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


def _code(text: Any) -> str:
    """Text as a Markdown code span in a table cell: fenced by more backticks than it holds in a row, and
    its pipes escaped, so it can end neither the span nor the cell. Names from the logs go out this way, so
    they cannot mention people, link or embed anything (in the PR comment as well)."""
    value = re.sub(r"\s+", " ", str(text)).strip().replace("|", "\\|")
    fence = "`" * (max(map(len, re.findall(r"`+", value)), default=0) + 1)
    pad = " " if "`" in value or not value else ""
    return f"{fence}{pad}{value}{pad}{fence}"


def _num(value: float | None, signed: bool = False) -> str:
    if value is None:
        return "–"
    return f"{value:+.3g}" if signed else f"{value:.3g}"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def base_label(base: Run) -> str:
    """The baseline's branch, its own before its commit's (as `auto_baseline` reads it), else its slug."""
    branch = (base.manifest or {}).get("branch") or (base.commit.branch if base.commit else None)
    return str(branch or base.slug)


def _level_counts(counts: dict[str, int]) -> str:
    parts = [f"{counts.get(level, 0)} {level}" for level in ("dirty", "notice") if counts.get(level)]
    return " · ".join(parts) or "clean"


def _axes(run: Run) -> tuple[str, str]:
    """The column names of a run's cells: scenario × condition, or task × model for Inspect layouts."""
    layout = (run.summary or {}).get("layout", "mae")
    return ("Scenario", "Condition") if layout == "mae" else ("Task", "Model")


def _fenced(text: str) -> str:
    fence = "`" * max(3, max((len(run) for run in re.findall(r"`+", text)), default=0) + 1)
    return f"{fence}text\n{text}\n{fence}"


def _cells_table(db: Session, run: Run) -> list[str]:
    rows = db.execute(
        select(Sample.scenario, Sample.condition, Sample.health["level"].astext)
        .where(Sample.run_id == run.id)
        .order_by(Sample.scenario, Sample.condition)
    )
    cells: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    for scenario, condition, level in rows:
        cells[(scenario, condition)][level or "clean"] += 1
    rows, cols = _axes(run)
    lines = [
        f"| {rows} | {cols} | Samples | Clean | Notice | Dirty |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
    ]
    for (scenario, condition), counts in list(cells.items())[:MAX_SUMMARY_ROWS]:
        lines.append(
            f"| {_code(scenario)} | {_code(condition)} | {sum(counts.values())} | {counts['clean']} | "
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


def _regression_lines(run: Run, regressions: list[dict[str, Any]]) -> list[str]:
    if not regressions:
        return ["No regressions."]
    rows, cols = _axes(run)
    lines = [
        f"| Level | {rows} | {cols} | Metric | Base | Head | Δ | n |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    ]
    for r in regressions[:MAX_SUMMARY_ROWS]:
        n = r.get("n") or {}
        lines.append(
            f"| {r['level']} | {_code(r['scenario'])} | {_code(r['condition'])} | {_code(r['metric'])} | "
            f"{_num(r['base'])} | {_num(r['head'])} | {_num(r['delta'], signed=True)} | "
            f"{n.get('base', '?')} → {n.get('head', '?')} |"
        )
    if len(regressions) > MAX_SUMMARY_ROWS:
        lines.append(f"\n…and {len(regressions) - MAX_SUMMARY_ROWS} more.")
    return lines


def check_summary(db: Session, run: Run, *, settings: Settings | None = None) -> dict[str, str]:
    """What the GitHub App's `cosmos` check run says about a run: `{title, title_markdown, summary_markdown,
    conclusion}` (`cosmos.github_app.checks.summarize` sends it).

    Title like "18 samples · clean" or "2 regressions vs main" (plain text, as GitHub shows a check run's
    title; `title_markdown` is the same with the base branch as a code span, for the PR comment); conclusion
    `failure` when the run failed to parse or a `fail` regression rule fires against the baseline, `neutral`
    for notices (a regression notice, or samples that are not clean), else `success`. With `settings`, the
    summary links the run and the comparison, and `details_url` is where the check's "Details" leads: the
    comparison when a rule fired, the run's Health panel (`#health`) when it is not clean, else the run.
    Reads only the run's own project.
    """
    link = settings.run_url(run.slug) if settings is not None else None
    if run.status == "failed":
        error = ((run.error or "").strip().splitlines() or ["no details recorded"])[0][:500]
        lines = [f"cosmos could not parse this run:\n\n{_fenced(error)}"]
        if link:
            lines.append(f"\n[Open the run]({link})")
        return {
            "title": "parse failed",
            "title_markdown": "parse failed",
            "summary_markdown": "\n".join(lines),
            "conclusion": "failure",
            **({"details_url": link} if link else {}),
        }
    if run.status != "ready":
        return {
            "title": f"run {run.status}",
            "title_markdown": f"run {run.status}",
            "summary_markdown": f"The run is still {run.status}.",
            "conclusion": "neutral",
            **({"details_url": link} if link else {}),
        }
    ensure_health(db, run)
    health = run.health or {}
    counts = health.get("samples") or {}
    total = sum(counts.values())
    base = auto_baseline(db, run)
    result = compare_runs(db, run, base) if base is not None else None
    regressions = (result or {}).get("regressions") or []
    if regressions:
        label = base_label(base)  # type: ignore[arg-type]
        title = f"{_plural(len(regressions), 'regression')} vs {label}"
        title_markdown = f"{_plural(len(regressions), 'regression')} vs {_code(label)}"
    else:
        title = title_markdown = f"{_plural(total, 'sample')} · {_level_counts(counts)}"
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
        where = f" ({_code(base_label(base))}{f' @ `{sha}`' if sha else ''})"
        lines.append(f"Compared with run `{base.slug}`{where}: **{result['conclusion']}**.")
        lines += ["", *_regression_lines(run, regressions)]
        if link:
            lines.append(f"\n[Open the comparison]({link}/compare?base={base.slug})")
    out = {
        "title": title,
        "title_markdown": title_markdown,
        "summary_markdown": "\n".join(lines),
        "conclusion": conclusion,
    }
    if link:
        # the check's "Details": the comparison when a rule fired, the Health panel when not clean, else the run
        if regressions and base is not None:
            out["details_url"] = f"{link}/compare?base={base.slug}"
        elif health.get("level", "clean") != "clean":
            out["details_url"] = f"{link}#health"
        else:
            out["details_url"] = link
    return out
