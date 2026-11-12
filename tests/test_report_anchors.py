"""Block anchors and re-attachment (spec 16 §4.7, `cosmos.reports.anchors`)."""

from __future__ import annotations

import re
import time

from cosmos.reports.anchors import Matcher, anchor_kind, anchors, excerpt, reattach, similarity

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


def test_many_orphans_in_a_long_document_are_placed_in_one_reading():
    """Every read of a document places its threads: what is compared of each block is read once for all of
    them, and a block that shares no three words with a thread is passed over."""
    blocks = [
        block(f"p{i}", f"word{i} lorem ipsum dolor sit amet consectetur adipiscing elit sed do " * 3)
        for i in range(5000)
    ]
    blocks.append(block("near", TEXT + " at all", heading="Moved"))
    gone = {"key": "gone", "kind": "paragraph", "heading": "Results", "excerpt": "no such words in it at all"}
    moved = {**gone, "excerpt": excerpt(TEXT)}
    matcher = Matcher(blocks)
    started = time.perf_counter()
    assert [matcher.place(gone) for _ in range(100)] == [None] * 100
    assert [matcher.place(moved) for _ in range(100)] == ["near"] * 100
    assert time.perf_counter() - started < 3
    assert (
        matcher.place({"key": ["p1"], "kind": "paragraph"}) is None
    )  # a key of another shape names no block
    assert reattach(moved, blocks) == "near" and reattach({"key": "p7"}, blocks) == "p7"
