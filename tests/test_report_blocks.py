"""A document split into blocks (spec 16 §4.4, `cosmos.reports.blocks`): each kind, the harness part, the cap,
line ranges, and spans in code points."""

from __future__ import annotations

import time
from pathlib import Path

from cosmos.reports import blocks, refs

WRITEUP = Path(__file__).parent / "fixtures" / "l2-audit" / "audit" / "writeup.md"

DOC = """# Title

A paragraph
over two lines.

- one
- two

  still two
- three

1. first
2. second

```python
x = "call 4"
```

~~~
tilde
~~~

> quoted
> more

| a | b |
|---|---|
| 1 | 2 |

***

![alt text](figures/a.png "a title")

<div>raw html</div>

Text
---
"""


def kinds(text: str, **kwargs) -> list[tuple[str, int, int]]:
    found, _ = blocks.split(text, **kwargs)
    return [(b.kind, b.first, b.last) for b in found]


def test_each_block_kind_with_its_lines():
    assert kinds(DOC) == [
        ("heading", 1, 1),
        ("paragraph", 3, 4),
        ("list", 6, 10),
        ("list", 12, 13),
        ("code", 15, 17),
        ("code", 19, 21),
        ("quote", 23, 24),
        ("table", 26, 28),
        ("rule", 30, 30),
        ("image", 32, 32),
        ("paragraph", 34, 34),
        ("paragraph", 36, 36),
        ("rule", 37, 37),
    ]
    found, total = blocks.split(DOC)
    assert total == 13
    image = found[9]
    assert (image.alt, image.path) == ("alt text", "figures/a.png")
    assert found[0].level == 1 and found[1].heading == "Title"
    assert found[2].source == "- one\n- two\n\n  still two\n- three"


def test_an_unclosed_fence_runs_to_the_end():
    assert kinds("```\ncode\n\nmore") == [("code", 1, 4)]


def test_headings_need_a_space_and_lose_closing_hashes():
    assert kinds("#hashtag\n\n####### seven") == [("paragraph", 1, 1), ("paragraph", 3, 3)]
    found, _ = blocks.split("## Results ##\n\ntext")
    assert found[0].level == 2 and blocks.heading_text(found[0].source) == "Results"
    assert found[1].heading == "Results"


def test_the_harness_part_ends_at_body_line():
    found, _ = blocks.split(WRITEUP.read_text(), body_line=17)
    harness = [b for b in found if b.part == "harness"]
    assert [b.kind for b in harness] == ["heading", "quote", "table", "paragraph", "rule"]
    assert found[len(harness)].first == 17 and found[len(harness)].part == "body"
    assert all(b.part == "body" for b in blocks.split(WRITEUP.read_text())[0])


def test_blocks_are_capped_and_counted():
    text = "\n\n".join(f"paragraph {i}" for i in range(6000))
    found, total = blocks.split(text)
    assert len(found) == blocks.MAX_BLOCKS and total == 6000
    assert found[-1].source == f"paragraph {blocks.MAX_BLOCKS - 1}"


def test_crlf_and_trailing_lines():
    assert kinds("a\r\nb\r\n\r\n# h\r\n") == [("paragraph", 1, 2), ("heading", 4, 4)]


def test_spans_are_in_code_points_of_the_block():
    """An emoji before a reference: the span counts it as one."""
    source = "🌌 see call 12 and post 3 · V1 · epoch 2"
    found = refs.scan(source, "paragraph", study="st")
    starts = {key: (start, end) for start, end, key in found.spans}
    assert source[slice(*starts["call:12"])] == "call 12"
    assert starts["call:12"][0] == 6
    assert source[slice(*starts["post:V1:2:3"])] == "post 3 · V1 · epoch 2"


def test_hostile_input_splits_in_linear_time():
    for text in (
        "`" * 100_000,
        "#" * 100_000,
        "> " * 50_000,
        "- " * 50_000,
        "|" * 100_000,
        "# " + " " * 100_000,
    ):
        blocks.split(text)


def test_a_heading_with_a_long_run_of_spaces_is_read_fast():
    """Dropping a heading's closing hashes is one scan from the end, whatever is before them."""
    for line, text in (
        ("# a" + " " * 50_000 + "x", "a" + " " * 50_000 + "x"),
        ("# a" + " \t" * 25_000 + "x ##", "a" + " \t" * 25_000 + "x"),
        ("# " + "# " * 25_000 + "#", "# " * 24_999 + "#"),
    ):
        started = time.perf_counter()
        [block], _ = blocks.split(line)
        assert blocks.heading_text(block.source) == text
        assert time.perf_counter() - started < 1
