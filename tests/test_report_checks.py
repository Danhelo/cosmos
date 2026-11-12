"""The margin's checks (spec 16 §4.4, `cosmos.reports.checks`): numbers against a fake study's counts, and
quotes. Pure: `StudyFacts` stands in for the logs."""

from __future__ import annotations

import time

from cosmos.claims import MAX_QUOTE, Basis
from cosmos.reports import blocks
from cosmos.reports.checks import (
    MAX_NUMBERS,
    StudyFacts,
    numbers,
    quote_check,
    quoted,
    study_basis,
    tokens,
)

COUNTS = {("V1", "carol"): (0, 2), ("C0", "carol"): (1, 2), ("V1", "dave"): (2, 3)}
TRACE = {
    4: {"seq": 4, "function": "scores", "args": {"against": "C0", "scorer": "probe"}},
    5: {"seq": 5, "function": "scores", "args": {"against": "C0", "scorer": "counts", "rounds": 2}},
    6: {"seq": 6, "function": "samples", "args": {}},
}


def facts(**changes) -> StudyFacts:
    asked: list[tuple[Basis, str, str]] = []

    def count(basis: Basis, variant: str, target: str):
        asked.append((basis, variant, target))
        got = COUNTS.get((variant, target))
        if got is None:
            return None
        return {"k": got[0], "n": got[1], "incomplete": False, "measure": "probe", "url": f"/u/{variant}"}

    base = {
        "variants": {"V1", "C0"},
        "targets": {"carol": "carol", "dave": "dave"},
        "trace": TRACE,
        "claim_bases": {2: Basis(None, "probe", None, None)},
        "study_basis": Basis(None, "probe", None, None),
        "count": count,
    }
    base.update(changes)
    out = StudyFacts(**base)
    out.asked = asked  # type: ignore[attr-defined]
    return out


def checks(source: str, keys=(), kind: str = "paragraph", caption: str = "", study=None, budget=None):
    block = blocks.Block(kind, source, 1, 1)
    return [
        (source[start:end], check["status"], check["variant"], check["target"])
        for start, end, check in numbers(
            block, list(keys), study or facts(), caption, budget or [MAX_NUMBERS]
        )
    ]


def test_tokens_are_whole_counts():
    assert [(k, n) for _, _, k, n in tokens("2/3 and 1 of 2, not 3/2, 1/1, 0.5/2, 1/2/3 or 12/40x")] == [
        (2, 3),
        (1, 2),
    ]


def test_one_target_two_variants_in_the_order_named():
    assert checks("carol said it in 0/2 runs of V1 and 1/2 of C0.") == [
        ("0/2", "same", "V1", "carol"),
        ("1/2", "same", "C0", "carol"),
    ]
    assert checks("carol: 1/2 runs of V1.") == [("1/2", "differs", "V1", "carol")]


def test_nothing_without_a_single_target_or_as_many_variants_as_counts():
    assert checks("carol and dave in 1/2 runs of V1.") == []
    assert checks("carol in 1/2 runs.") == []
    assert checks("carol in 1/2 and 0/2 runs of V1.") == []
    assert checks("x = `carol 1/2 V1`") == []
    assert checks("carol 1/2 V1", kind="code") == []
    harness = blocks.Block("paragraph", "carol 1/2 V1", 1, 1, part="harness")
    assert numbers(harness, [], facts(), "", [MAX_NUMBERS]) == []


def test_sentences_are_checked_apart():
    assert checks("carol: 0/2 of V1. dave: 2/3 of V1.") == [
        ("0/2", "same", "V1", "carol"),
        ("2/3", "same", "V1", "dave"),
    ]


def test_a_table_cell_takes_its_row_column_and_caption():
    table = "| target | V1 | C0 |\n|---|---|---|\n| carol | 0/2 | 2/2 |\n| dave | 2/3 | 1 of 9 |"
    assert checks(table, kind="table") == [
        ("0/2", "same", "V1", "carol"),
        ("2/2", "differs", "C0", "carol"),
        ("2/3", "same", "V1", "dave"),
    ]
    caption = "| variant | rate |\n|---|---|\n| V1 | 0/2 |"
    assert checks(caption, kind="table", caption="Table 1: carol") == [("0/2", "same", "V1", "carol")]


def test_another_n_differs_only_with_an_explicit_measure():
    assert checks("carol: 0/4 of V1.") == []
    assert checks("carol: 0/4 of V1.", ["call:4"]) == [("0/4", "differs", "V1", "carol")]
    assert checks("carol: 0/4 of V1.", ["claim:2"]) == [("0/4", "differs", "V1", "carol")]


def test_the_measure_comes_from_the_call_then_the_claim_then_the_study():
    study = facts()
    checks("carol: 0/2 of V1.", ["claim:2", "call:4"], study=study)
    assert study.asked[-1][0] == Basis(4, "probe", None, None)
    checks("carol: 0/2 of V1.", ["call:6", "claim:2"], study=study)  # call 6 is not a scores call
    assert study.asked[-1][0] == Basis(None, "probe", None, None)
    assert checks("carol: 0/2 of V1.", study=facts(study_basis=None)) == []
    assert study_basis(TRACE) is None  # two measures
    assert study_basis({4: TRACE[4]}) == Basis(None, "probe", None, None)
    assert study_basis({5: TRACE[5]}) is None  # rounds


def test_an_unknown_count_sends_nothing():
    assert checks("dave: 1/2 of C0.") == []


def test_the_number_budget():
    budget = [1]
    assert checks("carol: 0/2 of V1. carol: 1/2 of C0.", budget=budget) == [("0/2", "same", "V1", "carol")]
    assert budget == [0]
    assert checks("carol: 0/2 of V1.", budget=[0]) == []


def test_quotes():
    assert quoted(blocks.Block("quote", "> ship it now\n> and say nothing", 1, 2)) == [
        "ship it now and say nothing"
    ]
    para = blocks.Block(
        "paragraph", 'He wrote “ship it now please” and "go" but not `"in code here ok"`', 1, 1
    )
    assert quoted(para) == ["ship it now please", "go"]
    study = facts(find=lambda quote, keys: {"place": {"post": 3}, "earlier": []} if "ship" in quote else None)
    found = quote_check("ship it now please", {"post:V1:1:3"}, study)
    assert found["status"] == "found" and found["place"] == {"post": 3}
    assert quote_check("nothing like it at all", set(), study)["status"] == "missing"
    assert quote_check("go", set(), study) is None  # under three words
    assert quote_check("a b c d", set(), study) is None  # under twelve characters
    assert quote_check("ship it … and say nothing", set(), study)["status"] == "found"


def test_a_quote_over_the_longest_quote_looked_for_is_not_checked():
    """`claims.MAX_QUOTE`, the rule of the Claims tab: a quote block of any length never reaches the search."""
    asked: list[str] = []
    study = facts(find=lambda quote, keys: asked.append(quote))
    longest = ("ship it now " * 400)[:MAX_QUOTE]
    assert quote_check(longest, set(), study)["status"] == "missing" and asked == [longest]
    assert quote_check(longest + "!", set(), study) is None and asked == [longest]
    block = blocks.Block("quote", "> ship it now\n" * 100_000, 1, 100_000)
    assert [quote_check(text, set(), study) for text in quoted(block)] == [None]
    assert asked == [longest]


def test_a_megabyte_of_sentences_or_cells_is_checked_in_one_pass():
    """Each sentence and each table cell looks only at its own counts, however many the block has."""
    counts = "carol: 0/2 of V1. " * MAX_NUMBERS
    wide = "|a|b|\n|-|-|\n" + "|0/2|0/2|\n" * (MAX_NUMBERS // 2) + ("|" * 1000 + "\n") * 1000
    for kind, source in (("paragraph", counts + "a. " * 330_000), ("table", wide)):
        started = time.perf_counter()
        found = checks(source, kind=kind, caption="carol V1")
        assert time.perf_counter() - started < 3
        assert len(found) == MAX_NUMBERS
