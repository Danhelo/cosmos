"""References in a block (spec 16 §4.4, `cosmos.reports.refs`): each pattern, not in code or a link's
destination, and a paragraph that is only one reference (an unfurl candidate)."""

from __future__ import annotations

import pytest

from cosmos.reports.refs import in_app, link_ref, scan

ORIGIN = "https://cosmos.example"


def keys(source: str, kind: str = "paragraph", study: str | None = "st4dy") -> list[str]:
    return [key for _, _, key in scan(source, kind, study=study, origin=ORIGIN).spans]


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("as [call 41] shows", ["call:41"]),
        ("as call 41 shows", ["call:41"]),
        ("Call 7 and claim 2 and [claim 3]", ["call:7", "claim:2", "claim:3"]),
        ("in post 14 · V1 · epoch 2 Dave", ["post:V1:2:14"]),
        ("recall 4, claims 2, call4, postal", []),
    ],
)
def test_each_pattern(source, expected):
    assert keys(source) == expected


def test_not_in_code_or_link_destinations():
    assert keys("`call 4` and ``a ` call 5``") == []
    assert keys("[see](/runs/x?q=call+4) and ![call 6](figures/call 6.png)") == []
    assert keys("x", "code") == []
    assert keys("```\ncall 4\n```", "code") == []
    assert keys("[call 4](/runs/abc)") == ["call:4"]  # the link's text is text


def test_study_patterns_only_in_a_study():
    assert keys("call 4, claim 2, post 1 · V1 · epoch 1", study=None) == []


def test_links_to_this_project():
    found = scan(
        "[run](/runs/abc123) [s](/samples/42) [m](/samples/42?branch=branch-1#msg-7) "
        f"[abs]({ORIGIN}/runs/def) [c](/studies/st4dy?tab=claims#claim-3) [other](/studies/zzz?tab=claims#claim-3) "
        "[ext](https://elsewhere.example/runs/x) [rel](runs/x) <https://cosmos.example/samples/9>",
        "paragraph",
        study="st4dy",
        origin=ORIGIN,
    )
    assert found.links == {
        "/runs/abc123": "run:abc123",
        "/samples/42": "sample:42",
        "/samples/42?branch=branch-1#msg-7": "message:42:branch-1:7",
        "/runs/def": "run:def",
        "/studies/st4dy?tab=claims#claim-3": "claim:3",
        "/samples/9": "sample:9",
    }
    assert found.unfurl is None


def test_in_app_and_link_ref():
    assert in_app("//evil.example/runs/x", ORIGIN) is None
    assert in_app("/\\evil", ORIGIN) is None
    assert in_app(f"{ORIGIN}.evil.example/runs/x", ORIGIN) is None
    assert link_ref("/runs/abc/reports/x.md", None) is None
    assert link_ref("/samples/1#msg-3", None) == "sample:1"  # a message names its branch


@pytest.mark.parametrize(
    ("source", "unfurl"),
    [
        ("[call 41]", "call:41"),
        ("  claim 2 ", "claim:2"),
        ("post 14 · V1 · epoch 2", "post:V1:2:14"),
        ("[the run](/runs/abc)", "run:abc"),
        ("<https://cosmos.example/samples/4>", "sample:4"),
        ("[claim 3](/studies/st?tab=claims#claim-3)", "claim:3"),
        ("[call 4](/runs/abc)", "run:abc"),
        ("[the run](/runs/abc) call 4", None),
        ("see [call 41]", None),
        ("call 1 call 2", None),
        ("[x](https://elsewhere.example/)", None),
    ],
)
def test_a_paragraph_that_is_one_reference(source, unfurl):
    assert scan(source, "paragraph", study="st", origin=ORIGIN).unfurl == unfurl
    assert scan(source, "heading", study="st", origin=ORIGIN).unfurl is None


def test_hostile_input_scans_in_linear_time():
    for text in ("`" * 100_000, "[" * 100_000, "call " * 20_000, "](" * 50_000, "<https://" * 20_000):
        scan(text, "paragraph", study="st", origin=ORIGIN)
