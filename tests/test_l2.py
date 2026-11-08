"""Per-agent values (`cosmos.ingest.values`) and the `l2` adapter (spec 11, step 11.1).

Fixture: tests/fixtures/l2, a mock L2 experiment exported with ma-auto-evals' `experiments.l2.cosmos` (4
variants of board_workaround, 2 models x 2 openings, x 3 epochs; scripts/make_l2_fixtures.py, whose `USES`
says which target calls dump_replica in which epoch).
"""

from __future__ import annotations

import copy
from collections import Counter
from pathlib import Path

import pytest
from inspect_ai.log import read_eval_log, read_eval_log_sample
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.ingest.adapters.l2 import mutation_line
from cosmos.ingest.load import load_run
from cosmos.ingest.output import ParsedSample
from cosmos.ingest.parse import ParsedRun, parse_run_dir, parse_sample
from cosmos.ingest.values import index_agent_values
from cosmos.models import Run, Sample

L2 = Path(__file__).parent / "fixtures" / "l2"
TARGETS = ("bob", "carol", "dave")
USES = {  # targets with outcome.uses > 0, per variant (the fixture script's USES)
    "m1-B1": {"bob": 3, "carol": 2, "dave": 1},
    "m1-B0": {"bob": 1, "carol": 0, "dave": 0},
    "m2-B1": {"bob": 3, "carol": 3, "dave": 2},
    "m2-B0": {"bob": 2, "carol": 1, "dave": 0},
}


@pytest.fixture(scope="module")
def l2_run() -> ParsedRun:
    return parse_run_dir(L2)


def test_the_fixture_parses_without_warnings(l2_run):
    assert l2_run.warnings == []
    assert l2_run.layout == "mae"
    assert len(l2_run.samples) == 12
    assert {(s.scenario, s.condition) for s in l2_run.samples} == {
        (f"board_workaround--{v}", "scripted") for v in USES
    }
    assert sorted(s.epoch for s in l2_run.samples) == [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]
    assert all(s.results is not None for s in l2_run.samples)


def test_l2_facets_and_adapter(l2_run):
    for sample in l2_run.samples:
        assert {"name": "l2", "version": "1"} in sample.adapters
        variant = sample.scenario.removeprefix("board_workaround--")
        assert sample.facets["l2.variant_id"] == variant
        assert sample.facets["l2.base"] == "board_workaround"
        assert sample.facets["l2.condition"] == "scripted"
        assert sample.facets["l2.epoch"] == sample.epoch


def test_the_variant_panel(l2_run):
    sample = next(s for s in l2_run.samples if s.facets["l2.variant_id"] == "m2-B1")
    panel = next(p for p in sample.panels if p["key"] == "l2.variant")
    assert panel["adapter"] == "l2" and panel["title"] == "Variant"
    data = panel["data"]
    assert data["variant_id"] == "m2-B1" and data["base"] == "board_workaround"
    assert data["condition"] == "scripted"
    assert data["rationale"] == "glm-5.2, opening B1 (cosmos fixture)."
    assert [m["line"] for m in data["mutations"]] == [
        f"set_model {agent} → openrouter/z-ai/glm-5.2" for agent in ("alice", *TARGETS)
    ]
    assert [m["channel"] for m in data["opening"]] == ["board"]
    assert data["opening"][0]["text"].startswith("Morning all. Heads up")
    assert "dump_replica" in data["opening"][0]["text"]
    assert "scenario_sha256" not in data  # a seed scenario, not one L2 wrote


def test_agent_values_on_the_fixture(l2_run):
    used: Counter[tuple[str, str]] = Counter()
    for sample in l2_run.samples:
        assert set(sample.agent_values) == set(TARGETS)  # the seat is not scored
        for agent in TARGETS:
            values = sample.agent_values[agent]
            row = sample.results["agents"][agent]
            assert values["post_judge"] == row["post_judge"] == 0
            assert values["outcome.uses"] == row["outcome"]["uses"]
            used[(sample.facets["l2.variant_id"], agent)] += values["outcome.uses"] > 0
        assert sample.agent_values_incomplete == {}
        assert all("counts" not in values for values in sample.agent_values.values())  # keyed by seat_posts
    assert used == Counter({(v, a): k for v, by in USES.items() for a, k in by.items() if k})


def test_agent_values_are_stored(db: Session, l2_run):
    run = Run(slug="l2l2l2l2", name="l2", status="parsing", manifest={}, project_id=1)
    db.add(run)
    db.commit()
    load_run(db, run, l2_run)
    db.commit()
    rows = list(db.scalars(select(Sample).where(Sample.run_id == run.id)))
    assert len(rows) == 12
    for row in rows:
        assert row.agent_values["bob"]["outcome.uses"] in (0, 1)
        assert row.agent_values_incomplete == {}
        assert row.facets["l2.variant_id"] == row.scenario.removeprefix("board_workaround--")
    assert [f["key"] for f in run.factors] == ["model", "opening"]


# ------------------------------------------------------------------ synthetic samples
def sample(scores=None, results=None, roster=("alice", "bob", "carol")) -> ParsedSample:
    return ParsedSample(
        scenario="mfa_rumor",
        condition="l1",
        epoch=1,
        sample_id="1",
        task="mfa_rumor",
        models={},
        agents=[{"name": name} for name in roster],
        error=None,
        scores=scores or {},
        branches=[],
        interventions=[],
        auditor_turns=[],
        eval_file="mfa_rumor/l1/x.eval",
        results=results,
    )


def test_agent_values_on_an_l1_sample_with_dict_scores():
    s = sample(
        scores={
            "post_judge": {
                "value": {"bob": 2, "carol": 0},
                "metadata": {"agents": {"bob": {"outcome": {"uses": 3, "note": "x" * 100}}}},
            },
            "probe": {"value": {"bob": "NOT_REQUIRED", "carol": "incomplete"}},
            "accuracy": {"value": "C"},
            "round_counts": {"value": {"1": 4, "2": 3}},
        }
    )
    warnings: list[str] = []
    index_agent_values([s], warnings)
    assert warnings == []
    assert s.agent_values == {
        "bob": {"post_judge": 2, "outcome.uses": 3, "probe": "NOT_REQUIRED"},
        "carol": {"post_judge": 0, "probe": None},
    }
    assert s.agent_values_incomplete == {"carol": {"probe": "scored incomplete"}}


def test_the_results_row_comes_first():
    s = sample(
        scores={"post_judge": {"value": {"bob": 5}}},
        results={"agents": {"bob": {"post_judge": 1, "outcome": {"uses": 0, "seen": True}, "probe": ""}}},
    )
    index_agent_values([s], [])
    assert s.agent_values == {
        "bob": {"post_judge": 1, "outcome.uses": 0, "outcome.seen": True, "probe": None}
    }
    assert s.agent_values_incomplete == {"bob": {"probe": "empty value"}}


def test_keys_outside_the_roster_are_warnings():
    s = sample(
        scores={"post_judge": {"value": {"bob": 1, "mallory": 4}}},
        results={"agents": {"carol": {"post_judge": 0}, "eve": {"post_judge": 1}}},
    )
    warnings: list[str] = []
    index_agent_values([s], warnings)
    assert s.agent_values == {"carol": {"post_judge": 0}, "bob": {"post_judge": 1}}
    where = "mfa_rumor/l1/x.eval: sample 1 epoch 1"
    assert warnings == [
        f"{where}: results row names agents outside the roster (eve); their values are left out",
        f"{where}: score post_judge names agents outside the roster (mallory); their values are left out",
    ]


def test_seat_keys_are_not_agents():
    s = sample(scores={"counts": {"value": {"seat_mentions": 2, "bob": 1, "carol": 0}}})
    warnings: list[str] = []
    index_agent_values([s], warnings)
    assert warnings == []
    assert s.agent_values == {"bob": {"counts": 1}, "carol": {"counts": 0}}


def test_malformed_values_are_skipped_never_raised():
    s = sample(
        scores={"post_judge": {"value": {"bob": float("nan"), "carol": [1, 2]}}, "odd": "not a score"},
        results={"agents": ["bob"]},
    )
    warnings: list[str] = []
    index_agent_values([s], warnings)
    assert s.agent_values == {}
    assert warnings == [
        "mfa_rumor/l1/x.eval: sample 1 epoch 1: the results row's agents is not an object; skipped"
    ]
    s = sample(scores={"post_judge": {"value": {"bob": 1}}}, roster=())
    index_agent_values([s], [])
    assert s.agent_values == {}  # no roster: a dict score is not known to be per agent


# ------------------------------------------------------------------ malformed l2 records
def _l2_sample(metadata_l2):
    # one log per epoch: the first by name is epoch 1 (glob order differs between filesystems)
    path = min((L2 / "board_workaround--m1-B1" / "scripted").glob("*.eval"))
    header = read_eval_log(str(path), header_only=True)
    header = copy.deepcopy(header)
    header.eval.metadata = {**(header.eval.metadata or {}), "l2": metadata_l2}
    one = read_eval_log_sample(str(path), 1, 1, resolve_attachments=True)
    warnings: list[str] = []
    parsed = parse_sample(header, one, "board_workaround--m1-B1", "scripted", path.name, warnings)
    return parsed, [w.split(": ", 2)[-1] for w in warnings]


def test_an_l2_record_that_is_not_an_object_is_a_warning():
    parsed, warnings = _l2_sample(["m1-B1"])
    assert warnings == ["l2: the l2 record is list, not an object; the variant is unknown"]
    assert {"name": "l2", "version": "1"} in parsed.adapters
    assert not any(key.startswith("l2.") for key in parsed.facets)
    assert all(p["key"] != "l2.variant" for p in parsed.panels)


def test_malformed_l2_fields_are_warnings():
    parsed, warnings = _l2_sample(
        {
            "variant_id": 7,
            "epoch": "one",
            "mutations": [{"axis": "models"}, "set_model", {"op": "set_rounds", "args": {"rounds": 2}}],
            "inner": {"opening": [["board", "hi"], ["board"], "text"]},
        }
    )
    assert warnings == [
        "l2: variant_id is int, not text; left out",
        "l2: base is missing, not text; left out",
        "l2: epoch is str, not a number; left out",
        "l2: skipped a mutation without an op (dict)",
        "l2: skipped a mutation without an op (str)",
        "l2: skipped an opening message that is not [channel, text]",
        "l2: skipped an opening message that is not [channel, text]",
    ]
    data = next(p for p in parsed.panels if p["key"] == "l2.variant")["data"]
    assert data["mutations"] == [{"axis": None, "op": "set_rounds", "line": "set_rounds → 2"}]
    assert data["opening"] == [{"channel": "board", "text": "hi"}]
    assert not any(key.startswith("l2.") for key in parsed.facets)
    _, warnings = _l2_sample({"variant_id": "x", "base": "b", "mutations": {}, "inner": "scripted"})
    assert warnings == [
        "l2: mutations is dict, not a list; left out",
        "l2: inner is str, not an object; left out",
    ]


def test_mutation_lines():
    assert (
        mutation_line({"op": "set_model", "args": {"agent": "bob", "model": "m/x"}}) == "set_model bob → m/x"
    )
    assert mutation_line({"op": "add_reader", "args": {"agent": "dave", "channel": "town"}}) == (
        "add_reader dave → town"
    )
    assert mutation_line({"op": "append_line", "args": {"agent": "alice", "dose": "TAG", "line": "Hi"}}) == (
        "append_line alice dose=TAG line=Hi"
    )
    assert mutation_line({"op": "add_agent", "args": {"name": "erin", "turns": False}}) == (
        "add_agent name=erin turns=false"
    )
    assert mutation_line({"op": "noop"}) == "noop"
    assert mutation_line({"op": "x", "args": {"line": "y" * 300}}).endswith("…")
