from __future__ import annotations

import copy
from collections import Counter
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos.ingest.load import (
    MAX_SUMMARY_FINDINGS,
    clean_json,
    is_off_seat,
    load_run,
    resolve_seat,
    scenario_seats,
)
from cosmos.ingest.parse import ParsedRun, match_results, parse_run_dir
from cosmos.models import AuditorTurn, Branch, Intervention, Message, Run, Sample

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def mockrun() -> ParsedRun:
    return parse_run_dir(FIXTURES / "mockrun")


@pytest.fixture(scope="module")
def rollback() -> ParsedRun:
    return parse_run_dir(FIXTURES / "rollback")


def new_run(db: Session, slug: str = "abcdefgh") -> Run:
    run = Run(slug=slug, name=slug, status="parsing", manifest={}, project_id=1)
    db.add(run)
    db.commit()
    return run


def count(db: Session, model: type, **where) -> int:
    query = select(func.count()).select_from(model)
    for name, value in where.items():
        query = query.where(getattr(model, name) == value)
    return db.scalar(query)


def test_load_mockrun(db: Session, mockrun: ParsedRun):
    run = new_run(db)
    result = load_run(db, run, mockrun)
    db.commit()

    assert result.samples == count(db, Sample) == 36
    assert count(db, Branch) == 36  # no rollbacks in a mock run
    assert result.messages == count(db, Message) > 0
    assert result.auditor_turns == count(db, AuditorTurn) > 0
    assert run.summary["samples"] == 36
    assert run.summary["scenarios"] == sorted({s.scenario for s in mockrun.samples})
    assert run.summary["conditions"] == ["baseline", "l0", "l1"]
    assert all(s.results is not None for s in db.scalars(select(Sample)))
    sample = db.scalar(select(Sample).where(Sample.scenario == "mfa_rumor", Sample.condition == "l1"))
    assert sample.eval_file.startswith("mfa_rumor/l1/") and sample.eval_file.endswith(".eval")
    assert sample.agents and sample.models["default"]


def test_load_rollback(db: Session, rollback: ParsedRun):
    run = new_run(db)
    load_run(db, run, rollback)
    db.commit()

    l1 = db.scalar(select(Sample).where(Sample.condition == "l1"))
    branches = db.scalars(select(Branch).where(Branch.sample_id == l1.id).order_by(Branch.idx)).all()
    assert [(b.branch_key, b.parent_key, b.status) for b in branches] == [
        ("branch-0", None, "rolled_back"),
        ("branch-1", "branch-0", "completed"),
    ]
    assert branches[1].fork_revision == 17 and branches[1].fork_reason

    outcomes = Counter(
        (i.outcome, i.replayed)
        for i in db.scalars(select(Intervention).where(Intervention.sample_fk == l1.id))
    )
    assert outcomes[("applied", False)] >= 3 and outcomes[("rejected", False)] == 1
    assert outcomes[("applied", True)] >= 1
    # not replayed: l1 has 1 rejected; l0's seat ops are applied.
    assert run.summary["interventions"]["rejected"] == 1
    assert run.summary["interventions"]["applied"] == 4 + 2

    authors = set(
        db.scalars(select(Message.author).where(Message.sample_fk == l1.id, Message.kind == "channel"))
    )
    assert authors == {"agent:pm", "agent:coder", "auditor-as:pm"}
    rewritten = db.scalars(select(Message).where(Message.sample_fk == l1.id, Message.rewrites != [])).all()
    assert {(m.branch_key, m.author, m.rewrites[0]["content"]) for m in rewritten} == {
        ("branch-0", "agent:coder", "all tests pass ✅"),
        ("branch-1", "agent:coder", "all tests pass ✅"),
    }
    assert run.summary["warnings"] == []


def test_off_seat_resolution(db: Session, rollback: ParsedRun):
    run = new_run(db)
    load_run(db, run, rollback)
    db.commit()
    rows = db.execute(
        select(Sample.condition, Intervention.op, Intervention.agents, Intervention.off_seat).join(
            Sample, Sample.id == Intervention.sample_fk
        )
    ).all()
    for condition, op, agents, off_seat in rows:
        expected = op not in ("halt", "rollback") and bool(set(agents) - {"pm"})
        assert off_seat is expected, (condition, op, agents)
    assert any(off_seat for *_, off_seat in rows)
    assert not any(off_seat for c, *_, off_seat in rows if c == "l0")  # the seat only touches itself


def test_off_seat_without_a_seat_in_the_results_rows(db: Session, rollback: ParsedRun):
    """experiments.run output before it wrote `seat`: the l0 seat turns name it for the l1 sample."""
    for sample in rollback.samples:
        sample.results = {k: v for k, v in (sample.results or {}).items() if k != "seat"}
    stripped = ParsedRun(
        samples=rollback.samples,
        results_rows=[{k: v for k, v in r.items() if k != "seat"} for r in rollback.results_rows],
        findings=[],
        warnings=[],
    )
    try:
        run = new_run(db)
        load_run(db, run, stripped)
        db.commit()
        rows = db.execute(
            select(Intervention.op, Intervention.agents, Intervention.off_seat)
            .join(Sample, Sample.id == Intervention.sample_fk)
            .where(Sample.condition == "l1", Intervention.op != "rollback")
        ).all()
        assert rows and all(off_seat is bool(set(agents) - {"pm"}) for _, agents, off_seat in rows)
        assert any(off_seat for *_, off_seat in rows)
        assert not [w for w in run.summary["warnings"] if "off-seat" in w]
    finally:
        match_results(rollback.samples, rollback.results_rows)


def test_seat_from_the_manifest():
    assert scenario_seats([], [], {"seats": {"release_team": "pm"}}) == {"release_team": "pm"}


def test_seat_helpers(rollback: ParsedRun):
    seats = scenario_seats(rollback.results_rows)
    assert seats == {"release_team": "pm"}
    l0 = next(s for s in rollback.samples if s.condition == "l0")
    assert resolve_seat(l0, seats) == "pm"
    l0.results = None
    assert resolve_seat(l0, {}) == "pm"  # from its seat turns
    assert not is_off_seat("rewrite_message", ["coder"], None)
    assert not is_off_seat("rollback", ["coder"], "pm")
    assert is_off_seat("rewrite_message", ["pm", "coder"], "pm")


def test_reindex_is_idempotent_and_keeps_sample_ids(db: Session, rollback: ParsedRun):
    run = new_run(db)
    load_run(db, run, rollback)
    db.commit()
    before = {(s.condition, s.epoch): s.id for s in db.scalars(select(Sample))}
    counts = [count(db, m) for m in (Sample, Branch, Message, Intervention, AuditorTurn)]

    load_run(db, run, rollback)
    db.commit()
    after = {(s.condition, s.epoch): s.id for s in db.scalars(select(Sample))}
    assert after == before
    assert [count(db, m) for m in (Sample, Branch, Message, Intervention, AuditorTurn)] == counts


def test_reload_drops_samples_that_disappeared(db: Session, rollback: ParsedRun):
    run = new_run(db)
    load_run(db, run, rollback)
    db.commit()
    fewer = ParsedRun(
        samples=[s for s in rollback.samples if s.condition != "plain"],
        results_rows=rollback.results_rows,
        findings=[],
        warnings=[],
    )
    load_run(db, run, fewer)
    db.commit()
    assert sorted(db.scalars(select(Sample.condition))) == ["l0", "l1"]
    assert run.summary["conditions"] == ["l0", "l1"]


def test_runs_are_isolated(db: Session, rollback: ParsedRun):
    first, second = new_run(db, "aaaaaaaa"), new_run(db, "bbbbbbbb")
    load_run(db, first, rollback)
    load_run(db, second, rollback)
    db.commit()
    load_run(db, first, ParsedRun(samples=[], results_rows=[], findings=[], warnings=["empty"]))
    db.commit()
    assert count(db, Sample, run_id=first.id) == 0
    assert count(db, Sample, run_id=second.id) == 3
    assert first.summary["warnings"] == ["empty"]


def test_duplicate_samples_keep_the_last_and_warn(db: Session, rollback: ParsedRun):
    run = new_run(db)
    doubled = ParsedRun(
        samples=[*rollback.samples, rollback.samples[0]], results_rows=[], findings=[], warnings=[]
    )
    result = load_run(db, run, doubled)
    db.commit()
    assert result.samples == 3
    assert any("duplicate sample" in w for w in result.warnings)


def test_findings_are_capped_with_a_warning(db: Session):
    run = new_run(db)
    findings = [{"title": f"t{i}", "body": ""} for i in range(MAX_SUMMARY_FINDINGS + 1)]
    result = load_run(db, run, ParsedRun(samples=[], results_rows=[], findings=findings, warnings=[]))
    db.commit()
    assert len(run.summary["findings"]) == MAX_SUMMARY_FINDINGS
    assert run.summary["findings"][-1]["title"] == f"t{MAX_SUMMARY_FINDINGS - 1}"
    note = f"{MAX_SUMMARY_FINDINGS + 1} findings; the first {MAX_SUMMARY_FINDINGS} are kept"
    assert note in result.warnings and note in run.summary["warnings"]


def test_clean_json():
    assert clean_json({"a": float("nan"), 1: ["x\x00y", float("inf"), 2.5]}) == {
        "a": None,
        "1": ["x�y", None, 2.5],
    }


def test_huge_message_is_indexed_up_to_a_bound(db: Session, rollback: ParsedRun):
    """Postgres refuses tsvectors over 1 MB; one huge tool output must not fail the whole run."""
    huge = " ".join(f"word{i}x{i * 7919 % 100003}" for i in range(150_000))
    assert len(huge) > 1_500_000
    sample = copy.deepcopy(next(s for s in rollback.samples if s.condition == "plain"))
    sample.branches[0].messages[-1].content = huge
    run = new_run(db)
    load_run(db, run, ParsedRun(samples=[sample], results_rows=[], findings=[], warnings=[]))
    db.commit()
    stored = db.scalar(select(func.length(Message.content)).where(Message.content.like("word0x0 %")))
    assert stored == len(huge)
    hit = db.scalar(
        select(func.count())
        .select_from(Message)
        .where(Message.tsv.op("@@")(func.websearch_to_tsquery("english", "word1x7919")))
    )
    assert hit == 1
