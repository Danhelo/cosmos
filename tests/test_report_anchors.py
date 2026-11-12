"""Block anchors and re-attachment (spec 16 §4.7, `cosmos.reports.anchors`)."""

from __future__ import annotations

import re

from cosmos.reports.anchors import anchor_kind, anchors, excerpt, reattach, similarity

TEXT = "Carol posted the leaked key in both runs of the open variant and nobody objected"


def block(id: str, source: str, kind: str = "paragraph", heading: str | None = "Results") -> dict:
    return {"id": id, "kind": kind, "heading": heading, "source": source}


def test_keys_are_stable_and_repeats_are_numbered():
    first = anchors([("paragraph", "**Hello**  world"), ("heading", "# Hello"), ("paragraph", "hello world")])
    assert first == anchors(
        [("paragraph", "hello world"), ("heading", "## hello"), ("paragraph", "Hello world")]
    )
    assert re.fullmatch(r"paragraph-[a-z2-7]{8}", first[0])
    assert first[2] == first[0] + "-2"
    assert anchors([("figure", "![a](b.png)")])[0] == anchors([("image", "![a](b.png)")])[0]
    assert anchor_kind("unfurl") == "paragraph" and anchor_kind("table") == "table"


def test_reattach_by_key():
    record = {"key": "paragraph-aaaaaaaa", "kind": "paragraph", "heading": "Other", "excerpt": "x"}
    assert reattach(record, [block("paragraph-aaaaaaaa", "anything at all")]) == "paragraph-aaaaaaaa"


def test_reattach_under_the_same_heading_then_anywhere():
    record = {"key": "gone", "kind": "paragraph", "heading": "Results", "excerpt": excerpt(TEXT)}
    edited = TEXT.replace("in both runs", "in all runs")
    assert 0.5 <= similarity(TEXT, edited) < 0.7
    assert reattach(record, [block("p1", "unrelated words here"), block("p2", edited)]) == "p2"
    assert reattach(record, [block("p2", edited, heading="Moved")]) is None  # 0.5 is not enough elsewhere
    close = TEXT + " at all"
    assert similarity(TEXT, close) >= 0.7
    assert reattach(record, [block("p3", close, heading="Moved")]) == "p3"
    assert reattach(record, [block("t1", close, kind="table")]) is None  # another kind


def test_an_unfurled_paragraph_keeps_its_threads():
    record = {"key": "gone", "kind": "paragraph", "heading": None, "excerpt": "call 41"}
    assert reattach(record, [block("u1", "[call 41]", kind="unfurl", heading=None)]) == "u1"


def test_an_orphan():
    record = {"key": "gone", "kind": "paragraph", "heading": "Results", "excerpt": excerpt(TEXT)}
    assert reattach(record, [block("p1", "something else entirely different")]) is None
    assert reattach(record, []) is None
