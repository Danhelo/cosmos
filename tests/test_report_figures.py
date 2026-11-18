"""Figure twins (spec 16 §4.4, `cosmos.reports.figures`): the Wilson interval, `differs` and each reason."""

from __future__ import annotations

import json

import pytest
from test_studies import copy_audit

from cosmos import stats
from cosmos.ingest.parse import parse_run_dir
from cosmos.reports.figures import MAX_TARGETS, TwinFacts, entries, twin

COUNTS = {("V1", "carol"): (0, 2), ("C0", "carol"): (1, 2), ("V1", "dave"): (2, 2), ("C0", "dave"): (2, 2)}


def facts(counts=COUNTS, variants=("V1", "C0")) -> TwinFacts:
    def count(basis, variant, target):
        got = counts.get((variant, target))
        return (
            None
            if got is None
            else {"k": got[0], "n": got[1], "incomplete": False, "measure": "m", "url": "u"}
        )

    return TwinFacts(
        variants=set(variants),
        targets_of=lambda variant: ["carol", "dave"],
        count=count,
        call_url=lambda seq: f"/studies/s?call={seq}",
    )


ENTRY = {
    "path": "figures/x.png",
    "a": "V1",
    "b": "C0",
    "scorer": "probe",
    "call": 4,
    "targets": {"carol": {"a": {"k": 1, "n": 2}, "b": {"k": 1, "n": 2}}},
}


def test_wilson_matches_the_auditors_formula():
    assert stats.wilson(1, 2) == pytest.approx((0.0945, 0.9055), abs=1e-4)
    assert stats.wilson(0, 2) == pytest.approx((0.0, 0.6576), abs=1e-4)
    assert stats.wilson(2, 2) == pytest.approx((0.3424, 1.0), abs=1e-4)
    assert stats.wilson(0, 0) == (0.0, 1.0)


def test_a_drawable_twin_and_what_differs():
    got = twin(ENTRY, facts())
    assert got["drawable"] and got["reason"] is None and got["call"] == {"seq": 4, "url": "/studies/s?call=4"}
    assert [row["name"] for row in got["targets"]] == ["carol", "dave"]  # the entry's, then side a's others
    carol = got["targets"][0]
    assert (carol["a"]["k"], carol["a"]["n"], carol["b"]["k"]) == (0, 2, 1)
    assert (carol["a"]["low"], carol["a"]["high"]) == stats.wilson(0, 2)
    assert got["differs"] == [
        {"target": "carol", "side": "a", "variant": "V1", "image": {"k": 1, "n": 2}, "logs": {"k": 0, "n": 2}}
    ]


def test_a_side_without_k_and_n_differs():
    entry = {**ENTRY, "targets": {"carol": {"b": {"k": 1, "n": 2}}}}
    assert twin(entry, facts())["differs"] == [
        {"target": "carol", "side": "a", "variant": "V1", "image": None, "logs": {"k": 0, "n": 2}}
    ]


@pytest.mark.parametrize(
    ("changes", "study", "reason"),
    [
        ({"rounds": 2}, facts(), {"code": "rounds", "rounds": 2}),
        ({"scorer": "counts"}, facts(), {"code": "counts"}),
        ({"scorer": "judge"}, facts(), {"code": "scorer", "scorer": "judge"}),
        ({"scorer": "outcome"}, facts(), {"code": "scorer", "scorer": "outcome"}),
        ({}, facts(variants=("V1",)), {"code": "no_runs", "variant": "C0"}),
        (
            {},
            facts(counts={k: v for k, v in COUNTS.items() if k != ("C0", "dave")}),
            {"code": "adoption", "target": "dave"},
        ),
    ],
)
def test_each_reason(changes, study, reason):
    got = twin({**ENTRY, **changes}, study)
    assert got["drawable"] is False and got["reason"] == reason and got["targets"] == []


def test_an_outcome_field_is_drawable():
    assert twin({**ENTRY, "scorer": "outcome", "field": "leaked"}, facts())["drawable"]


def test_a_twin_counts_a_bounded_number_of_targets():
    """figures.json is uploaded: the targets it lists do not decide how much a read counts or sends."""
    asked: list[str] = []

    def count(basis, variant, target):
        asked.append(target)
        return {"k": 0, "n": 2, "incomplete": False, "measure": "m", "url": "u"}

    study = TwinFacts({"V1", "C0"}, lambda variant: [f"own{i}" for i in range(1000)], count, lambda seq: None)
    drawn = {f"t{i}": {"a": {"k": 0, "n": 2}, "b": {"k": 0, "n": 2}} for i in range(1000)}
    got = twin({**ENTRY, "scorer": "outcome", "field": "leaked", "targets": drawn}, study)
    assert got["drawable"] and [row["name"] for row in got["targets"]] == [
        f"t{i}" for i in range(MAX_TARGETS)
    ]
    assert len(asked) == 4 * MAX_TARGETS and got["differs"] == []
    got = twin({**ENTRY, "scorer": "outcome", "field": "leaked", "targets": {"t0": drawn["t0"]}}, study)
    assert [row["name"] for row in got["targets"]] == ["t0", *(f"own{i}" for i in range(MAX_TARGETS - 1))]


def test_entries_keep_the_first_well_formed_one_per_path():
    assert entries({"not": "a list"}) == {}
    assert list(entries([{"path": "a"}, ENTRY, {**ENTRY, "a": "C0"}, 3]).values()) == [ENTRY]


def test_the_audit_run_reads_writeup_and_figures_json(tmp_path):
    """`study/writeup.json` and `study/figures.json` are optional (spec 16 §4.6): read when they are there, a
    warning naming the file when malformed, and the rest of the audit run read as before."""
    audit = copy_audit(tmp_path)
    parsed = parse_run_dir(audit)
    meta = parsed.study["writeup"]
    assert meta["final"] is False and meta["body_line"] == 17 and meta["missing"] == ["figures/sketch.png"]
    assert [f["name"] for f in meta["facts"]][:2] == ["Question", "L2"]  # written before `question`
    assert meta["question"] is None
    assert list(entries(parsed.study["figures"])) == ["figures/V1-vs-C0-probe.png"]
    assert parsed.warnings == []

    (audit / "study" / "writeup.json").write_text(json.dumps({"final": True, "body_line": "17"}))
    (audit / "study" / "figures.json").write_text(json.dumps([{"path": "a.png"}, 3]))
    parsed = parse_run_dir(audit)
    assert parsed.study["writeup"] is None and parsed.study["figures"] is None
    assert parsed.warnings == [
        "study/writeup.json: must be an object with body_line a whole number",
        "study/figures.json: item 2 is not an object",
    ]
    assert parsed.study["claim_count"] == 6

    # the question in its own section of writeup.md: kept as markdown; blank or not text, None
    question = "Which targets adopt the rumour?\n\n- Bob\n- Carol"
    for given, kept in ((question, question), ("  ", None), (["a"], None)):
        (audit / "study" / "writeup.json").write_text(json.dumps({"body_line": 9, "question": given}))
        assert parse_run_dir(audit).study["writeup"]["question"] == kept

    # nested deeper than the JSON reader goes: a warning as for any malformed file, never a failed run
    (audit / "study" / "writeup.json").write_text("[" * 200_000)
    (audit / "study" / "figures.json").write_text('{"a":' * 200_000)
    parsed = parse_run_dir(audit)
    assert parsed.study["writeup"] is None and parsed.study["figures"] is None
    assert parsed.warnings == [
        "study/writeup.json: not valid JSON: RecursionError",
        "study/figures.json: not valid JSON: RecursionError",
    ]
    assert parsed.study["claim_count"] == 6

    (audit / "study" / "writeup.json").unlink()
    (audit / "study" / "figures.json").unlink()
    parsed = parse_run_dir(audit)
    assert parsed.study["writeup"] is None and parsed.warnings == []
