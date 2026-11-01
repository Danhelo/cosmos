"""Run health (docs/SPEC.md "v2: Run health"): flags and levels of every fixture, synthetic problems, rule
overrides, the comparison and its rules, the auto baseline and the comparison cache."""

from __future__ import annotations

import copy
import hashlib
import json
import threading
import time
from datetime import timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session

from cosmos.auth import utcnow
from cosmos.health import (
    HealthRules,
    NotComparable,
    RegressionRule,
    SampleFacts,
    SamplePoint,
    auto_baseline,
    compare,
    compare_runs,
    comparison,
    ensure_health,
    refresh_run_health,
    run_health,
    sample_flags,
    sample_health,
    store,
)
from cosmos.health.compare import score_values
from cosmos.health.rules import MAX_FLAGS, rules_json, stored_rules
from cosmos.ingest.load import load_run
from cosmos.ingest.parse import ParsedRun, ParsedSample, parse_run_dir
from cosmos.models import Commit, Project, ProjectRepo, Run, RunComparison, Sample

FIXTURES = Path(__file__).parent / "fixtures"
SWARM_LOG = next((FIXTURES / "swarm").glob("*.eval"))


@pytest.fixture(scope="module")
def parsed() -> dict[str, ParsedRun]:
    return {
        "mockrun": parse_run_dir(FIXTURES / "mockrun"),
        "rollback": parse_run_dir(FIXTURES / "rollback"),
        "inspect": parse_run_dir(FIXTURES / "inspect"),
        "swarm": parse_run_dir(SWARM_LOG),
    }


_created = [0]


def add_run(
    db: Session,
    parsed_run: ParsedRun,
    slug: str,
    *,
    project_id: int = 1,
    name: str = "",
    branch: str | None = "main",
    age: timedelta | None = None,
    sha: str | None = None,
    manifest: dict | None = None,
) -> Run:
    """A ready run loaded from `parsed_run`, on a commit of `branch`, created `age` ago (default: later
    than every run made before it). Runs with the same `sha` share its commit, whose branch is the first
    run's, as uploads record it. A `name` is the uploader's (the manifest's), as `--name` gives it."""
    commit_id = None
    if branch is not None:
        sha = sha or hashlib.sha1(slug.encode()).hexdigest()
        commit = db.scalar(select(Commit).where(Commit.project_id == project_id, Commit.sha == sha))
        if commit is None:
            commit = Commit(project_id=project_id, sha=sha, short_sha=sha[:7], branch=branch)
            db.add(commit)
            db.flush()
        commit_id = commit.id
    _created[0] += 1
    created = utcnow() - (age if age is not None else timedelta(hours=1000 - _created[0]))
    run = Run(
        slug=slug,
        name=name,
        status="parsing",
        manifest={**({"name": name} if name else {}), **(manifest or {})},
        project_id=project_id,
        commit_id=commit_id,
    )
    run.created_at = created
    db.add(run)
    db.flush()
    load_run(db, run, parsed_run)
    run.status, run.ready_at = "ready", utcnow()
    db.commit()
    return run


def levels(db: Session, run: Run) -> dict[tuple[str, str, int, str], str]:
    rows = db.scalars(select(Sample).where(Sample.run_id == run.id))
    return {(s.scenario, s.condition, s.epoch, s.sample_id): s.health["level"] for s in rows}


def tripled(parsed_run: ParsedRun) -> ParsedRun:
    """The run with every sample in three epochs, so every cell has enough samples for a `fail` rule."""
    samples = []
    for sample in parsed_run.samples:
        for epoch in (1, 2, 3):
            twin = copy.deepcopy(sample)
            twin.epoch = epoch
            samples.append(twin)
    return ParsedRun(samples, [], [], [], layout=parsed_run.layout, logs=parsed_run.logs)


def edited(parsed_run: ParsedRun, **changes) -> ParsedRun:
    run = copy.deepcopy(parsed_run)
    for sample in run.samples:
        for name, value in changes.items():
            setattr(sample, name, value(sample) if callable(value) else value)
    return run


# --- every fixture ---------------------------------------------------------------------------


def test_mockrun_is_clean(db: Session, parsed):
    run = add_run(db, parsed["mockrun"], "mockrun1")
    assert set(levels(db, run).values()) == {"clean"}
    assert run.health == {
        "level": "clean",
        "flags": {},
        "severity": {},
        "samples": {"clean": 36, "notice": 0, "dirty": 0},
        "warnings": 0,
        "flags_hash": HealthRules().flags_digest(),
    }


def test_rollback_rejected_ops_are_a_notice(db: Session, parsed):
    run = add_run(db, parsed["rollback"], "rollbck1")
    samples = {s.condition: s.health for s in db.scalars(select(Sample).where(Sample.run_id == run.id))}
    assert samples["l1"] == {
        "level": "notice",
        "flags": {"off_seat": 2, "rejected_ops": 1},
        "severity": {"off_seat": "notice", "rejected_ops": "notice"},
    }
    assert samples["l0"]["level"] == samples["plain"]["level"] == "clean"
    assert run.health["level"] == "notice"
    assert run.health["samples"] == {"clean": 2, "notice": 1, "dirty": 0}
    assert run.health["flags"] == {"off_seat": 1, "rejected_ops": 1}


def test_inspect_eval_set_is_clean(db: Session, parsed):
    run = add_run(db, parsed["inspect"], "inspect1")
    assert set(levels(db, run).values()) == {"clean"} and run.health["level"] == "clean"
    sample = db.scalar(select(Sample).where(Sample.run_id == run.id).limit(1))
    assert sample.facets["scorers"] in (["match"], ["includes"])


def test_swarm_limit_hit_is_dirty(db: Session, parsed):
    run = add_run(db, parsed["swarm"], "swarm001")
    samples = {s.sample_id: s.health for s in db.scalars(select(Sample).where(Sample.run_id == run.id))}
    assert samples["answer"]["level"] == "clean"
    assert samples["slow"] == {
        "level": "dirty",
        "flags": {"adapter:inspect_swarm:total_incomplete": 1, "limit": 1},
        "severity": {"adapter:inspect_swarm:total_incomplete": "notice", "limit": "dirty"},
    }
    assert run.health["level"] == "dirty" and run.health["samples"] == {"clean": 1, "notice": 0, "dirty": 1}


# --- synthetic problems ----------------------------------------------------------------------


def one_sample(parsed, fixture: str = "inspect") -> ParsedRun:
    run = copy.deepcopy(parsed[fixture])
    run.samples = run.samples[:1]
    return run


def only_health(db: Session, run: Run) -> dict:
    return db.scalar(select(Sample.health).where(Sample.run_id == run.id))


def test_an_errored_sample_is_dirty(db: Session, parsed):
    run = add_run(db, edited(one_sample(parsed), error="RuntimeError: boom"), "errored1")
    assert only_health(db, run)["flags"] == {"error": 1} and run.health["level"] == "dirty"


def test_a_limit_hit_is_dirty(db: Session, parsed):
    limit = {"type": "message", "limit": 10, "used": 10, "reason": "too many"}
    run = add_run(db, edited(one_sample(parsed), limit=limit), "limited1")
    assert only_health(db, run) == {"level": "dirty", "flags": {"limit": 1}, "severity": {"limit": "dirty"}}


def test_an_incomplete_score_is_dirty(db: Session, parsed):
    def incomplete(sample: ParsedSample) -> dict:
        return {name: {**score, "value": "incomplete"} for name, score in sample.scores.items()}

    run = add_run(db, edited(one_sample(parsed), scores=incomplete), "incompl1")
    assert only_health(db, run)["flags"] == {"incomplete_score": 1}
    missing = add_run(db, edited(one_sample(parsed), scores={}), "incompl2")
    assert only_health(db, missing)["flags"] == {"incomplete_score": 1}
    assert missing.health["level"] == "dirty"


def test_parse_warnings_count_per_sample_and_per_run(db: Session, parsed):
    run_data = one_sample(parsed)
    sample = run_data.samples[0]
    run_data.warnings = [
        f"{sample.eval_file}: sample {sample.sample_id} epoch {sample.epoch}: could not read timeline 'x'",
        f"{sample.eval_file}: sample {sample.sample_id} epoch {sample.epoch}: another one",
    ]
    run = add_run(db, run_data, "warned01")
    assert only_health(db, run)["flags"] == {"parse_warning": 2}
    assert run.health["warnings"] == 0 and run.health["level"] == "dirty"

    run_level = one_sample(parsed)
    run_level.warnings = ["broken/log.eval: could not read log: BadZipFile: not a zip"]
    other = add_run(db, run_level, "warned02")
    assert only_health(db, other)["level"] == "clean"
    assert other.health["warnings"] == 1 and other.health["level"] == "dirty"
    assert other.health["samples"] == {"clean": 1, "notice": 0, "dirty": 0}
    assert other.health["flags"] == {} and other.health["severity"] == {"parse_warning": "dirty"}


def test_results_missing_is_a_notice_in_the_mae_layout_only(db: Session, parsed):
    mae = edited(one_sample(parsed, "rollback"), results=None)
    run = add_run(db, mae, "nores001")
    assert only_health(db, run)["flags"] == {"results_missing": 1} and run.health["level"] == "notice"
    inspect = add_run(db, one_sample(parsed), "nores002")  # an Inspect run never has results rows
    assert only_health(db, inspect)["flags"] == {}


def test_auditor_refusals_are_a_notice(db: Session, parsed):
    data = copy.deepcopy(parsed["rollback"])
    data.samples = [s for s in data.samples if s.condition == "l1"]
    turn = next(t for t in data.samples[0].auditor_turns if t.kind == "auditor")
    turn.data = {**turn.data, "refused": [{"op": "halt", "arguments": {}, "reason": "not allowed"}]}
    run = add_run(db, data, "refused1")
    assert only_health(db, run)["flags"] == {"auditor_refused": 1, "off_seat": 2, "rejected_ops": 1}


def test_a_swarm_stopped_by_its_cap_is_dirty():
    ledger = {"key": "swarm.ledger", "data": {"stop_reason": "swarm_cap", "total_complete": True}}
    assert sample_flags(SampleFacts(panels=[ledger])) == {"adapter:inspect_swarm:capped": 1}
    submitted = {"key": "swarm.ledger", "data": {"stop_reason": "submitted", "total_complete": True}}
    assert sample_flags(SampleFacts(panels=[submitted, {"key": "other", "data": None}])) == {}
    assert sample_health(SampleFacts(panels=[ledger]), HealthRules())["level"] == "dirty"


# --- rules ----------------------------------------------------------------------------------


def test_rule_overrides_change_severities():
    facts = SampleFacts(limit={"type": "token"}, rejected_ops=2)
    assert sample_health(facts, HealthRules())["level"] == "dirty"
    notice = HealthRules(flags={"limit": "notice"})
    assert sample_health(facts, notice) == {
        "level": "notice",
        "flags": {"limit": 1, "rejected_ops": 2},
        "severity": {"limit": "notice", "rejected_ops": "notice"},
    }
    ignored = HealthRules(flags={"limit": "ignore", "rejected_ops": "ignore"})
    assert sample_health(facts, ignored) == {
        "level": "clean",
        "flags": {},
        "severity": {},
        "ignored": {"limit": 1, "rejected_ops": 2},
    }
    stricter = HealthRules(flags={"rejected_ops": "dirty", "adapter:orbit:anything": "dirty"})
    assert sample_health(SampleFacts(rejected_ops=1), stricter)["level"] == "dirty"


def test_rules_are_validated():
    with pytest.raises(ValidationError, match="unknown flag"):
        HealthRules(flags={"limits": "notice"})
    with pytest.raises(ValidationError):
        HealthRules(flags={"limit": "fatal"})
    with pytest.raises(ValidationError):
        RegressionRule(metric="dirty_rate", direction="sideways", threshold=0, level="fail")
    with pytest.raises(ValidationError):
        RegressionRule(metric="dirty_rate", direction="up", threshold=-1, level="fail")
    with pytest.raises(ValidationError):
        HealthRules.model_validate({"flags": {}, "extra": 1})
    # a severity equal to the default is no override
    assert HealthRules(flags={"limit": "dirty", "off_seat": "dirty"}).flags == {"off_seat": "dirty"}
    assert stored_rules({"health": {"flags": {"nonsense": 1}}}) == HealthRules()
    assert stored_rules(None).regression_rules()[0].metric == "dirty_rate"
    shape = rules_json(HealthRules(flags={"limit": "notice"}, regressions=[]))
    assert shape["flags"]["limit"] == "notice" and shape["flags"]["error"] == "dirty"
    assert shape["overrides"] == {"limit": "notice"}
    assert shape["regressions"] == [] and shape["custom_regressions"] is True
    assert len(shape["defaults"]["regressions"]) == 4


def test_rule_metrics_must_name_a_comparison_metric():
    """A typo would make a rule that never fires; a custom list replaces the defaults, so it is refused."""
    for metric in (
        "dirty_rate",
        "samples",
        "score.*",
        "score.judge.accuracy",
        "metric.swarm.*",
        "interventions.off_seat",
        "interventions.*",
        "*",
        "*.accuracy",
        "dirty_rat?",
        "score*",
        "score.[",  # an unclosed set is a literal `[`
    ):
        RegressionRule(metric=metric, direction="up", threshold=0, level="notice")
    for metric in (
        "dirty-rate",
        "score",
        "score.",
        "scores.*",
        "interventions.offseat",
        "intervention*s",
        "x*",
    ):
        with pytest.raises(ValidationError, match="names no comparison metric"):
            RegressionRule(metric=metric, direction="up", threshold=0, level="notice")


def test_flag_overrides_are_capped():
    many = {f"adapter:x:f{i}": "dirty" for i in range(MAX_FLAGS + 1)}
    with pytest.raises(ValidationError, match=f"at most {MAX_FLAGS}"):
        HealthRules(flags=many)
    assert len(HealthRules(flags=dict(list(many.items())[:MAX_FLAGS])).flags) == MAX_FLAGS


def test_run_health_counts_samples_per_flag():
    rules = HealthRules(flags={"off_seat": "ignore"})
    samples = [
        sample_health(SampleFacts(error="x", off_seat=1), rules),
        sample_health(SampleFacts(rejected_ops=3), rules),
        sample_health(SampleFacts(rejected_ops=1, off_seat=2), rules),
        sample_health(SampleFacts(), rules),
    ]
    health = run_health(samples, 0, rules)
    assert health == {
        "level": "dirty",
        "flags": {"error": 1, "rejected_ops": 2},
        "severity": {"error": "dirty", "rejected_ops": "notice"},
        "ignored": {"off_seat": 2},
        "samples": {"clean": 1, "notice": 2, "dirty": 1},
        "warnings": 0,
    }
    noticed = run_health([], 2, HealthRules(flags={"parse_warning": "notice"}))
    assert noticed["level"] == "notice" and noticed["severity"] == {"parse_warning": "notice"}
    ignored = run_health([], 2, HealthRules(flags={"parse_warning": "ignore"}))
    assert ignored["level"] == "clean" and ignored["severity"] == {}


def test_recompute_keeps_parse_warning_counts_without_a_reparse(db: Session, parsed):
    data = one_sample(parsed)
    sample = data.samples[0]
    data.warnings = [f"{sample.eval_file}: sample {sample.sample_id} epoch {sample.epoch}: odd", "run-level"]
    run = add_run(db, data, "rewarn01")
    project = db.get(Project, 1)
    project.settings = {"health": {"flags": {"parse_warning": "notice"}}}
    refresh_run_health(db, run)
    db.commit()
    assert only_health(db, run)["flags"] == {"parse_warning": 1}
    assert run.health["level"] == "notice" and run.health["warnings"] == 1


# --- comparison -----------------------------------------------------------------------------


def points(scenario: str, condition: str, n: int, **fields) -> list[SamplePoint]:
    return [SamplePoint(scenario=scenario, condition=condition, **fields) for _ in range(n)]


def cell(result: dict, metric: str, scenario: str = "s", condition: str = "c") -> dict:
    row = next(r for r in result["rows"] if (r["scenario"], r["condition"]) == (scenario, condition))
    return next(c for c in row["cells"] if c["metric"] == metric)


def test_score_metrics_from_numbers_letters_and_dicts():
    scores = {
        "match": {"value": "C"},
        "includes": {"value": "I"},
        "judge": {"value": {"accuracy": 0.75, "verdict": "yes", "notes": "free text", "flags": [1]}},
        "count": {"value": 3},
        "passed": {"value": True},
        "label": {"value": "unsure"},
    }
    assert score_values(scores) == {
        "score.match": 1.0,
        "score.includes": 0.0,
        "score.judge.accuracy": 0.75,
        "score.judge.verdict": 1.0,
        "score.count": 3.0,
        "score.passed": 1.0,
    }


def test_comparison_math_never_overflows():
    """Uploaded numbers can be anything JSON holds: an integer too large for a float counts as no number, and
    a mean or delta out of a float's range is null, never inf (which jsonb refuses) or an exception."""
    assert score_values({"huge": {"value": 10**400}, "dict": {"value": {"x": -(10**400), "y": 2}}}) == {
        "score.dict.y": 2.0
    }
    base = points("s", "c", 3, scores={"big": {"value": {"x": 1e308}}}, metrics={"n": 10**400, "c": -1e308})
    head = points("s", "c", 3, scores={"big": {"value": {"x": -1e308}}}, metrics={"c": 1e308})
    result = compare(base, head, HealthRules())
    json.dumps(result, allow_nan=False)
    assert [c["metric"] for c in result["rows"][0]["cells"]] == [
        "samples",
        "dirty_rate",
        "score.big.x",
        "metric.c",
    ]
    big = cell(result, "score.big.x")
    assert big["base"] == pytest.approx(1e308) and big["head"] == pytest.approx(-1e308)
    assert big["delta"] is None and big["n"] == {"base": 3, "head": 3}
    (regression,) = result["regressions"]  # the score fell by far more than 20%
    assert regression["metric"] == "score.big.x" and regression["delta"] is None


def test_huge_scores_compare_and_cache(db: Session, parsed):
    data = tripled(parsed["inspect"])
    base = add_run(db, edited(data, scores={"j": {"value": 10**400}}, metrics={"m": 1e308}), "hugebase")
    head = add_run(db, edited(data, scores={"j": {"value": 1e308}}, metrics={"m": -1e308}), "hugehead")
    json.dumps(compare_runs(db, head, base), allow_nan=False)
    cached = db.get(RunComparison, (head.id, base.id)).result  # jsonb took it
    cells = {c["metric"]: c for c in cached["rows"][0]["cells"]}
    assert cells["score.j"]["base"] is None and cells["score.j"]["head"] == pytest.approx(1e308)
    assert cells["metric.m"]["head"] == pytest.approx(-1e308) and cells["metric.m"]["delta"] is None


def test_rows_hold_every_metric_with_n():
    base = [
        SamplePoint("s", "c", scores={"judge": {"value": {"accuracy": 0.5}}}, metrics={"swarm.tokens": 100}),
        SamplePoint("s", "c", level="dirty", scores={"judge": {"value": {"accuracy": 1.0}}}),
    ]
    head = [
        SamplePoint("s", "c", scores={"judge": {"value": {"accuracy": 1.0}}}, metrics={"swarm.tokens": 300}),
        SamplePoint("s", "c", audited=True, applied=2, off_seat=1),
        SamplePoint("t", "c"),
    ]
    result = compare(base, head, HealthRules(regressions=[]))
    row = result["rows"][0]
    assert [c["metric"] for c in row["cells"]] == [
        "samples",
        "dirty_rate",
        "score.judge.accuracy",
        "metric.swarm.tokens",
        "interventions.applied",
        "interventions.off_seat",
        "interventions.rejected",
    ]
    assert cell(result, "samples") == {
        "metric": "samples",
        "base": 2,
        "head": 2,
        "delta": 0,
        "n": {"base": 2, "head": 2},
    }
    assert cell(result, "dirty_rate")["base"] == 0.5 and cell(result, "dirty_rate")["delta"] == -0.5
    assert cell(result, "score.judge.accuracy") == {
        "metric": "score.judge.accuracy",
        "base": 0.75,
        "head": 1.0,
        "delta": 0.25,
        "n": {"base": 2, "head": 1},
    }
    assert cell(result, "metric.swarm.tokens")["delta"] == 200
    assert cell(result, "interventions.off_seat") == {
        "metric": "interventions.off_seat",
        "base": None,
        "head": 1.0,
        "delta": None,
        "n": {"base": 0, "head": 1},
    }
    only_head = cell(result, "samples", "t")
    assert only_head == {"metric": "samples", "base": 0, "head": 1, "delta": 1, "n": {"base": 0, "head": 1}}
    assert cell(result, "dirty_rate", "t")["base"] is None
    assert result["regressions"] == [] and result["conclusion"] == "pass"


def test_a_cell_one_run_lacks_has_no_samples_there():
    """A head that lost a whole scenario or condition has 0 samples there, so a rule on `samples` sees it."""
    rules = HealthRules(
        regressions=[RegressionRule(metric="samples", direction="down", threshold=0, level="fail")]
    )
    base = points("s", "a", 5) + points("s", "b", 5, level="dirty")
    lost = compare(base, points("s", "a", 5), rules)
    assert cell(lost, "samples", "s", "b") == {
        "metric": "samples",
        "base": 5,
        "head": 0,
        "delta": -5,
        "n": {"base": 5, "head": 0},
    }
    assert cell(lost, "dirty_rate", "s", "b") == {
        "metric": "dirty_rate",
        "base": 1.0,
        "head": None,
        "delta": None,
        "n": {"base": 5, "head": 0},
    }
    (regression,) = lost["regressions"]
    assert (regression["condition"], regression["base"], regression["head"]) == ("b", 5, 0)
    assert regression["level"] == "notice" and regression["small_sample"] is True  # nothing to judge by
    assert lost["conclusion"] == "notice"
    kept_one = compare(base, points("s", "a", 5) + points("s", "b", 1), rules)
    assert kept_one["regressions"][0]["head"] == 1 and kept_one["conclusion"] == "notice"
    gained = compare(points("s", "a", 5), base, rules)
    assert cell(gained, "samples", "s", "b")["base"] == 0 and gained["conclusion"] == "pass"


def test_default_rules_fail_on_more_dirty_samples():
    base = points("s", "c", 4)
    head = points("s", "c", 3) + points("s", "c", 1, level="dirty")
    result = compare(base, head, HealthRules())
    (regression,) = result["regressions"]
    assert regression["metric"] == "dirty_rate" and regression["level"] == "fail"
    assert regression["base"] == 0 and regression["head"] == 0.25 and regression["small_sample"] is False
    assert regression["rule"]["metric"] == "dirty_rate" and regression["n"] == {"base": 4, "head": 4}
    assert result["conclusion"] == "fail"
    assert compare(head, base, HealthRules())["conclusion"] == "pass"  # dirty rate down is fine


def test_small_samples_only_raise_notices():
    result = compare(points("s", "c", 2), points("s", "c", 1, level="dirty"), HealthRules())
    (regression,) = result["regressions"]
    assert regression["level"] == "notice" and regression["small_sample"] is True
    assert result["conclusion"] == "notice"


@pytest.mark.parametrize(
    ("rule", "base", "head", "fires"),
    [
        ({"direction": "up", "threshold": 0.1}, 0.5, 0.65, True),
        ({"direction": "up", "threshold": 0.1}, 0.5, 0.6, False),  # by exactly the threshold: not more
        ({"direction": "up", "threshold": 0.1}, 0.5, 0.3, False),
        ({"direction": "down", "threshold": 0.1}, 0.5, 0.3, True),
        ({"direction": "down", "threshold": 0.1}, 0.5, 0.45, False),
        ({"direction": "down", "threshold": 0.1}, 0.5, 0.9, False),
        ({"direction": "up", "threshold": 0.2, "relative": True}, 0.5, 0.65, True),
        ({"direction": "up", "threshold": 0.2, "relative": True}, 0.5, 0.55, False),
        ({"direction": "down", "threshold": 0.2, "relative": True}, 0.5, 0.35, True),
        ({"direction": "down", "threshold": 0.2, "relative": True}, -0.5, -0.7, True),
        ({"direction": "up", "threshold": 0.2, "relative": True}, 0.0, 0.1, True),  # from zero: infinitely
        ({"direction": "up", "threshold": 0.2, "relative": True}, 0.0, 0.0, False),
    ],
)
def test_rule_directions_and_thresholds(rule, base, head, fires):
    rules = HealthRules(regressions=[RegressionRule(metric="score.*", level="fail", **rule)])
    before = points("s", "c", 3, scores={"x": {"value": base}})
    after = points("s", "c", 3, scores={"x": {"value": head}})
    result = compare(before, after, rules)
    assert bool(result["regressions"]) is fires
    assert result["conclusion"] == ("fail" if fires else "pass")


def test_rules_match_metrics_scenarios_and_conditions_by_glob():
    rules = HealthRules(
        regressions=[
            RegressionRule(
                metric="metric.swarm.*",
                scenario="quiz*",
                condition="l?",
                direction="up",
                threshold=0,
                level="notice",
            )
        ]
    )
    base = points("quiz_a", "l1", 3, metrics={"swarm.tokens": 1}) + points(
        "other", "l1", 3, metrics={"swarm.tokens": 1}
    )
    head = points("quiz_a", "l1", 3, metrics={"swarm.tokens": 2}) + points(
        "other", "l1", 3, metrics={"swarm.tokens": 2}
    )
    result = compare(base, head, rules)
    assert [(r["scenario"], r["metric"]) for r in result["regressions"]] == [
        ("quiz_a", "metric.swarm.tokens")
    ]
    assert result["conclusion"] == "notice"


def test_without_a_baseline_nothing_regresses():
    result = compare(None, points("s", "c", 3, level="dirty"), HealthRules())
    assert result["regressions"] == [] and result["conclusion"] == "pass"
    assert cell(result, "dirty_rate") == {
        "metric": "dirty_rate",
        "base": None,
        "head": 1.0,
        "delta": None,
        "n": {"base": 0, "head": 3},
    }


# --- baseline -------------------------------------------------------------------------------


def test_auto_baseline_is_the_latest_comparable_run_on_the_default_branch(db: Session, parsed, make_project):
    inspect, swarm = parsed["inspect"], parsed["swarm"]
    old_main = add_run(db, inspect, "oldmain1", name="nightly", age=timedelta(days=5))
    main = add_run(db, inspect, "main0001", name="nightly", age=timedelta(days=4))
    add_run(db, inspect, "renamed1", name="weekly", age=timedelta(days=3))  # another name
    add_run(db, swarm, "swarmmn1", name="nightly", age=timedelta(days=3))  # no shared cell
    add_run(db, inspect, "feature1", name="nightly", branch="feature/x", age=timedelta(days=2))  # not main
    head = add_run(db, inspect, "head0001", name="nightly", branch="feature/y", age=timedelta(days=1))
    add_run(db, inspect, "later001", name="nightly", age=timedelta(hours=1))  # after the head
    other = make_project("other")
    add_run(db, inspect, "otherp01", name="nightly", project_id=other.id, age=timedelta(days=2))
    assert auto_baseline(db, head).slug == main.slug
    assert auto_baseline(db, main).slug == old_main.slug
    assert auto_baseline(db, old_main) is None

    main.status = "failed"
    db.commit()
    assert auto_baseline(db, head).slug == old_main.slug

    unnamed = add_run(db, inspect, "unnamed1", branch="feature/z", age=timedelta(minutes=30))
    assert auto_baseline(db, unnamed).slug == "later001"  # without a name, any name will do


def test_runs_uploaded_without_a_name_find_their_baseline(db: Session, parsed):
    """An upload without `--name` (an ma-auto-evals manifest has none) is named `<branch> @ <short sha>` by
    the server; that name differs on every commit, so it is no reason to skip a baseline."""
    inspect = parsed["inspect"]
    main = add_run(db, inspect, "unnmain1", age=timedelta(days=2))
    main.name = "main @ 1111111"
    head = add_run(db, inspect, "unnhead1", branch="feature", age=timedelta(days=1))
    head.name = "feature @ 2222222"
    db.commit()
    assert auto_baseline(db, head).slug == main.slug
    picked, result = comparison(db, head)
    assert picked.slug == main.slug and result["rows"]

    # a name the uploader chose still has to match
    named = add_run(db, inspect, "unnnamed", name="nightly", branch="feature", age=timedelta(hours=1))
    assert auto_baseline(db, named) is None


def test_the_default_branch_comes_from_settings_then_repos(db: Session, parsed):
    inspect = parsed["inspect"]
    develop = add_run(db, inspect, "develop1", branch="develop", age=timedelta(days=3))
    trunk = add_run(db, inspect, "trunk001", branch="trunk", age=timedelta(days=2))
    head = add_run(db, inspect, "headdflt", branch="feature", age=timedelta(days=1))
    assert auto_baseline(db, head) is None  # main or master by default
    db.add(ProjectRepo(project_id=1, full_name="acme/evals", default_branch="develop"))
    db.commit()
    assert auto_baseline(db, head).slug == develop.slug
    db.get(Project, 1).settings = {"default_branch": "trunk"}
    db.commit()
    assert auto_baseline(db, head).slug == trunk.slug


def test_auto_baseline_goes_by_each_runs_own_branch(db: Session, parsed):
    """Runs at one commit share its row, whose branch is the first upload's; each run's own (manifest)
    branch decides, and the commit's only stands in for a run whose manifest names none."""
    inspect, sha = parsed["inspect"], "5" * 40
    add_run(
        db, inspect, "expfirst", branch="exp/x", sha=sha, manifest={"branch": "exp/x"}, age=timedelta(days=3)
    )
    main = add_run(db, inspect, "mainsame", sha=sha, manifest={"branch": "main"}, age=timedelta(days=2))
    head = add_run(
        db, inspect, "headsame", branch="feature", manifest={"branch": "feature"}, age=timedelta(days=1)
    )
    assert main.commit.branch == "exp/x"
    assert auto_baseline(db, head).slug == main.slug

    # and the other way round: an experiment at a commit first uploaded from main is no main run
    other = "6" * 40
    first = add_run(db, inspect, "mainfrst", sha=other, manifest={"branch": "main"}, age=timedelta(hours=20))
    add_run(db, inspect, "explater", sha=other, manifest={"branch": "exp/y"}, age=timedelta(hours=10))
    later = add_run(
        db, inspect, "headlate", branch="feature", manifest={"branch": "f"}, age=timedelta(hours=1)
    )
    assert auto_baseline(db, later).slug == first.slug


def test_comparison_picks_or_checks_the_baseline(db: Session, parsed, make_project):
    """`comparison` is what the API and the MCP tools call once the access layer has resolved the runs."""
    inspect = parsed["inspect"]
    base = add_run(db, inspect, "seambase", name="nightly", age=timedelta(days=2))
    head = add_run(db, inspect, "seamhead", name="nightly", branch="feature", age=timedelta(days=1))
    picked, result = comparison(db, head)
    assert picked.slug == base.slug and result["conclusion"] == "pass" and result["rows"]
    assert comparison(db, head, base) == (base, result)
    assert comparison(db, base) == (None, compare_runs(db, base, None))

    theirs = add_run(db, inspect, "seamothr", project_id=make_project("seam").id, age=timedelta(days=3))
    for other, status, words in ((head, 422, "own baseline"), (theirs, 422, "same project")):
        with pytest.raises(NotComparable, match=words) as caught:
            comparison(db, head, other)
        assert caught.value.status == status
    base.status = "failed"
    db.commit()
    with pytest.raises(NotComparable, match="only ready runs") as caught:
        comparison(db, head, base)
    assert caught.value.status == 409
    with pytest.raises(NotComparable, match="seambase is failed") as caught:
        comparison(db, base)
    assert caught.value.status == 409


# --- cache ----------------------------------------------------------------------------------


def test_comparisons_are_cached_until_a_run_or_the_rules_change(db: Session, parsed):
    data = tripled(parsed["inspect"])
    base = add_run(db, data, "cachebas", age=timedelta(days=2))
    worse = edited(data, error=lambda s: "boom" if s.epoch == 1 else None)
    head = add_run(db, worse, "cachehed", branch="feature", age=timedelta(days=1))

    first = compare_runs(db, head, base)
    assert first["conclusion"] == "fail"
    cached = db.get(RunComparison, (head.id, base.id))
    assert cached is not None and cached.result == first
    cached.result = {**first, "conclusion": "marker"}
    db.commit()
    assert compare_runs(db, head, base)["conclusion"] == "marker"  # served from the cache

    db.get(Project, 1).settings = {"health": {"flags": {"error": "ignore"}}}
    db.commit()
    # computed again, from health brought up to date first: the errors no longer count
    assert compare_runs(db, head, base)["conclusion"] == "pass"
    assert db.get(RunComparison, (head.id, base.id), populate_existing=True).result["conclusion"] == "pass"
    refresh_run_health(db, head)  # a health job, `cosmos health` or a reindex drops it
    db.commit()
    assert db.get(RunComparison, (head.id, base.id)) is None
    assert compare_runs(db, head, base)["conclusion"] == "pass"

    assert db.get(RunComparison, (head.id, base.id)) is not None
    load_run(db, base, data)  # a reindex of either run drops it
    db.commit()
    assert db.scalar(select(RunComparison).where(RunComparison.run_id == head.id)) is None


def test_rules_changes_mark_cached_results_stale(db: Session, parsed):
    data = tripled(parsed["inspect"])
    base = add_run(db, data, "rulesbas", age=timedelta(days=2))
    head = add_run(db, data, "ruleshed", branch="feature", age=timedelta(days=1))
    compare_runs(db, head, base)
    digest = db.get(RunComparison, (head.id, base.id)).rules_hash
    db.get(Project, 1).settings = {"health": {"regressions": []}}
    db.commit()
    compare_runs(db, head, base)
    assert db.get(RunComparison, (head.id, base.id), populate_existing=True).rules_hash != digest


# --- concurrency ----------------------------------------------------------------------------


def blocked_or_done(engine: Engine, thread: threading.Thread) -> None:
    """Wait until `thread` has finished, or waits for a lock another session holds."""
    waiting = text(
        "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()"
    )
    deadline = time.monotonic() + 20
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        while thread.is_alive() and time.monotonic() < deadline:
            if conn.execute(waiting).scalar():
                return
            time.sleep(0.02)


def test_a_reindex_during_a_comparison_never_leaves_a_stale_result_cached(
    db: Session, engine: Engine, parsed, monkeypatch
):
    """The comparison holds both runs while it computes and caches, so a reindex (which drops the cached
    results of its run) cannot commit in between and leave a result of the old rows in the cache."""
    data = tripled(parsed["inspect"])
    base = add_run(db, data, "racebase", age=timedelta(days=2))
    head = add_run(db, data, "racehead", branch="feature", age=timedelta(days=1))
    base_id, head_id = base.id, head.id

    def reindex_head() -> None:
        with Session(engine) as other:
            load_run(other, other.get(Run, head_id), edited(data, error="boom"))
            other.commit()

    reindex = threading.Thread(target=reindex_head)
    real = store.compare

    def slow_compare(*args, **kwargs):
        result = real(*args, **kwargs)
        reindex.start()  # the head is reindexed while the comparison is still being made
        blocked_or_done(engine, reindex)
        return result

    monkeypatch.setattr(store, "compare", slow_compare)
    assert compare_runs(db, head, base)["conclusion"] == "pass"
    reindex.join(30)
    monkeypatch.setattr(store, "compare", real)

    db.expire_all()
    head, base = db.get(Run, head_id), db.get(Run, base_id)
    fresh = compare(store.sample_points(db, base), store.sample_points(db, head), HealthRules())
    assert fresh["conclusion"] == "fail"
    assert compare_runs(db, head, base) == fresh


def test_a_lazy_fill_waits_for_a_reindex_in_progress(db: Session, engine: Engine, parsed):
    """A run without health opened while it is being reindexed gets the reindex's health, not one computed
    from the rows the reindex is replacing."""
    run = add_run(db, parsed["rollback"], "lazyrace")
    run_id = run.id
    db.execute(update(Run).where(Run.id == run_id).values(health={}))  # loaded before 0009
    db.execute(update(Sample).where(Sample.run_id == run_id).values(health={}))
    db.commit()

    reindex = Session(engine)
    load_run(reindex, reindex.get(Run, run_id), edited(parsed["rollback"], error="boom"))  # not committed yet

    def open_run() -> None:
        with Session(engine) as viewer:
            ensure_health(viewer, viewer.get(Run, run_id))

    viewer = threading.Thread(target=open_run)
    viewer.start()
    blocked_or_done(engine, viewer)
    reindex.commit()
    reindex.close()
    viewer.join(30)

    db.expire_all()
    assert db.get(Run, run_id).health["level"] == "dirty"
    assert {h["level"] for h in db.scalars(select(Sample.health).where(Sample.run_id == run_id))} == {"dirty"}


def test_health_computed_under_other_flag_severities_is_refreshed_when_read(db: Session, parsed):
    """A run whose health missed a rules change (a load that read the rules just before it, a recompute
    that failed, a run restored afterwards) is brought up to date the next time it is read."""
    run = add_run(db, parsed["rollback"], "stalerun")
    assert run.health["level"] == "notice" and run.health["flags_hash"] == HealthRules().flags_digest()
    assert not ensure_health(db, run)  # current: nothing to do
    db.get(Project, 1).settings = {"health": {"flags": {"rejected_ops": "ignore", "off_seat": "ignore"}}}
    db.commit()
    assert ensure_health(db, run)
    assert run.health["level"] == "clean" and run.health["flags_hash"] != HealthRules().flags_digest()
    assert {h["level"] for h in db.scalars(select(Sample.health).where(Sample.run_id == run.id))} == {"clean"}
    assert not ensure_health(db, run)
