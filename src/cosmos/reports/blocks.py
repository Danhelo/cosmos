"""A Markdown document split into blocks (docs/specs/16-reports.md §4.4): pure, the standard library only.

The server splits; the browser renders each block's `source` alone with spec 15's renderer and the spans the
server found in it, so a check or a thread never lands on the wrong paragraph. The block grammar is spec 15's
(§5.1 there): ATX headings, paragraphs, `-`/`*`/`+` and `1.` lists, fenced code (```` ``` ```` and `~~~`), `>`
quotes, pipe tables with a delimiter row, thematic breaks. Anything else is paragraph text: raw HTML, setext
headings (a `---` under text is a rule), indented code. A paragraph that is only an image is an `image` block.

Every line is read once and every test on a line is a plain scan or a bounded expression, so any input splits
in linear time; nothing here raises on what a document holds.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_BLOCKS = 5000
MAX_HEADING = 300
"""Characters of the nearest heading a block keeps (`Block.heading`): every block under a heading carries it,
so one long heading over thousands of blocks would make every read of the document huge."""
KINDS = ("heading", "paragraph", "list", "table", "code", "quote", "rule", "image", "figure", "unfurl")

_FENCE = re.compile(r" {0,3}(`{3,}|~{3,})(.*)")
_HEADING = re.compile(r" {0,3}(#{1,6})(?:[ \t]+(.*))?")
_QUOTE = re.compile(r" {0,3}>")
_BULLET = re.compile(r" {0,3}([-*+])(?:[ \t]|$)")
_ORDERED = re.compile(r" {0,3}[0-9]{1,9}([.)])(?:[ \t]|$)")
_DELIMITER_CELL = re.compile(r"[ \t]*:?-+:?[ \t]*")
IMAGE = re.compile(r'!\[([^\]\n]{0,1000})\]\([ \t]*<?([^\s<>()]{1,2048})>?(?:[ \t]+"[^"\n]{0,500}")?[ \t]*\)')
"""An image reference: `![alt](path "title")`; the path in group 2, the alt in group 1."""


@dataclass
class Block:
    """One block of a document, before checks and references: what `ReportDoc.blocks` carries."""

    kind: str
    source: str
    first: int
    """First line in the file, 1-based."""
    last: int
    level: int | None = None
    part: str = "body"
    heading: str | None = None
    """The nearest heading above, as text, its first `MAX_HEADING` characters."""
    alt: str | None = None
    path: str | None = None
    """An `image` block's alt text and the path it names, as written."""


def _blank(line: str) -> bool:
    return not line.strip()


def _rule(line: str) -> bool:
    stripped = line.strip()
    if len(line) - len(line.lstrip(" ")) > 3 or len(stripped) < 3 or stripped[0] not in "-*_":
        return False
    marks = stripped.replace(" ", "").replace("\t", "")
    return len(marks) >= 3 and marks == stripped[0] * len(marks)


def _cells(line: str) -> list[str]:
    row = line.strip()
    row = row.removeprefix("|")
    if row.endswith("|") and not row.endswith("\\|"):
        row = row[:-1]
    cells, cell, escaped = [], [], False
    for ch in row:
        if ch == "|" and not escaped:
            cells.append("".join(cell))
            cell = []
        else:
            cell.append(ch)
        escaped = ch == "\\" and not escaped
    cells.append("".join(cell))
    return cells


def table_cells(line: str) -> list[str]:
    """The cells of one table row, trimmed (an escaped `\\|` stays inside its cell)."""
    return [cell.strip() for cell in _cells(line)]


def _table_start(lines: list[str], i: int) -> bool:
    if i + 1 >= len(lines) or "|" not in lines[i] or "|" not in lines[i + 1]:
        return False
    header, delimiter = _cells(lines[i]), _cells(lines[i + 1])
    return len(header) == len(delimiter) and all(_DELIMITER_CELL.fullmatch(c) for c in delimiter)


def _item(line: str) -> tuple[str, int] | None:
    """`(the list's kind, the content's indent)` when the line starts a list item."""
    if (found := _BULLET.match(line)) is not None:
        return found.group(1), found.end()
    if (found := _ORDERED.match(line)) is not None:
        return found.group(1), found.end()
    return None


def _starts_block(lines: list[str], i: int) -> bool:
    """Whether line i starts a block other than a paragraph, so it ends the paragraph above it."""
    line = lines[i]
    return bool(
        _HEADING.fullmatch(line)
        or _FENCE.match(line)
        or _rule(line)
        or _QUOTE.match(line)
        or _item(line)
        or _table_start(lines, i)
    )


def heading_text(source: str) -> str:
    """A heading's words: the marks and closing hashes dropped."""
    found = _HEADING.fullmatch(source.split("\n", 1)[0].rstrip("\r"))
    text = ((found.group(2) or "") if found else source).rstrip()
    # closing hashes count only after a space; read from the end, so a long run of spaces costs one pass
    opened = text.rstrip("#")
    if opened != text and opened[-1:] in (" ", "\t"):
        text = opened
    return text.strip()


def split(text: str, body_line: int | None = None, max_blocks: int = MAX_BLOCKS) -> tuple[list[Block], int]:
    """The document's first `max_blocks` blocks and how many it has. With `body_line` (writeup.json's), the
    blocks that start before it are `part: "harness"`."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    blocks: list[Block] = []
    total = 0
    heading: str | None = None
    i = 0
    while i < len(lines):
        line = lines[i]
        if _blank(line):
            i += 1
            continue
        start = i
        kind, level = "paragraph", None
        if (fence := _FENCE.match(line)) is not None and not (
            fence.group(1)[0] == "`" and "`" in fence.group(2)
        ):
            kind, mark = "code", fence.group(1)
            i += 1
            while i < len(lines):
                closing = lines[i].strip()
                if (
                    len(lines[i]) - len(lines[i].lstrip(" ")) <= 3
                    and len(closing) >= len(mark)
                    and closing == mark[0] * len(closing)
                ):
                    i += 1
                    break
                i += 1
        elif (found := _HEADING.fullmatch(line)) is not None:
            kind, level = "heading", len(found.group(1))
            i += 1
        elif _rule(line):
            kind = "rule"
            i += 1
        elif _QUOTE.match(line):
            kind = "quote"
            i += 1
            while i < len(lines) and not _blank(lines[i]):
                if not _QUOTE.match(lines[i]) and _starts_block(lines, i):
                    break
                i += 1
        elif _table_start(lines, i):
            kind = "table"
            i += 2
            while i < len(lines) and not _blank(lines[i]) and "|" in lines[i]:
                i += 1
        elif (item := _item(line)) is not None:
            kind, marker = "list", item[0]
            i += 1
            while i < len(lines):
                current = lines[i]
                if _blank(current):
                    after = i + 1
                    while after < len(lines) and _blank(lines[after]):
                        after += 1
                    if after < len(lines) and (
                        _indent(lines[after]) >= 2 or (_item(lines[after]) or ("",))[0] == marker
                    ):
                        i = after
                        continue
                    break
                started = _item(current)
                if started is not None and _indent(current) < 2 and started[0] != marker:
                    break
                if started is None and _indent(current) < 2 and _starts_block(lines, i):
                    break
                i += 1
        else:
            i += 1
            while i < len(lines) and not _blank(lines[i]) and not _starts_block(lines, i):
                i += 1
        source = "\n".join(lines[start:i]).rstrip("\n")
        block = Block(kind, source, start + 1, i, level=level, heading=heading)
        if kind == "heading":
            heading = heading_text(source)[:MAX_HEADING]
        elif kind == "paragraph" and (image := IMAGE.fullmatch(source.strip())) is not None:
            block.kind, block.alt, block.path = "image", image.group(1), image.group(2)
        if body_line is not None and block.first < body_line:
            block.part = "harness"
        total += 1
        if len(blocks) < max_blocks:
            blocks.append(block)
    return blocks, total


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" \t"))
