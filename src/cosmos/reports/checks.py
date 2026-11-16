"""The margin's checks (docs/specs/16-reports.md §4.4): numbers and quotes in a study's document. Pure: the
service (`reports.service`) hands in what the study's logs say through `StudyFacts.count` and `find`.

**Numbers.** Conservative: a number is checked only when cosmos can tell what it counts. Tokens are `{k}/{n}`
and `{k} of {n}` with whole numbers, `n >= 2` and `k <= n`, outside code and link destinations; at most 500 per
document. A token's context is its sentence (split at `.`, `!`, `?` or `;` followed by a space), or, in a table,
its row label, its column header and the table's caption line. Variants are words that are exactly one of the
study's variant ids; targets, words that are one of its target agents (case does not matter). The measure is
the block's `call N` (a `scores` call's scorer, field and rounds), else its `claim N` basis, else the study's one
measure (every `scores` call with `against` used the same scorer and field, without rounds). One target and as
many variants as tokens (one or two), paired in the order they are named; a table cell takes exactly one
variant and one target among its labels. The same `k/n` is `same`; another `k` of the same `n` `differs`; another
`n` differs only when the measure came from an explicit `call` or `claim`. Anything else sends nothing.

**Quotes.** A `quote` block's text, and text in `“…”` or `"…"` outside code and link destinations; at most 50 per
document. A quote is looked for only when `cosmos.quotes.parts` can check it and it is no longer than the
longest quote the Claims tab looks for (`claims.MAX_QUOTE`).
"""

from __future__ import annotations

import bisect
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from cosmos import quotes
from cosmos.claims import MAX_QUOTE, Basis
from cosmos.reports.blocks import Block, table_cells
from cosmos.reports.refs import masked, name

MAX_NUMBERS = 500
MAX_QUOTES = 50
MATCH_CHARS = 200
_SLASH = re.compile(r"(?<![\w/.,])([0-9]{1,6})/([0-9]{1,6})(?![\w/]|[.,][0-9])")
_OF = re.compile(r"(?<![\w.,])([0-9]{1,6}) of ([0-9]{1,6})(?![\w]|[.,][0-9])")
_SENTENCE_END = re.compile(r"[.!?;](?=\s)")
_WORD = re.compile(r"[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*")
_CURLY = re.compile(r"“([^“”]{1,4000})”")
_STRAIGHT = re.compile(r'"([^"]{1,4000})"')
_QUOTE_MARK = re.compile(r"^ {0,3}> ?", re.MULTILINE)


class Unchecked(Exception):
    """`StudyFacts.find` could not search for the quote (its document's search budget is spent): the quote is
    not checked, rather than missing."""


@dataclass
class StudyFacts:
    """What the checks read of a study."""

    variants: set[str]
    targets: dict[str, str]
    """Lower case → the target agent's name."""
    trace: dict[int, dict[str, Any]]
    claim_bases: dict[int, Basis]
    """Each claim's basis, by idx."""
    study_basis: Basis | None
    count: Callable[[Basis, str, str], dict[str, Any] | None]
    """`(basis, variant, target)` → `{k, n, incomplete, measure, url}`, or None when it cannot be counted."""
    find: Callable[[str, set[str]], dict[str, Any] | None] = lambda quote, keys: None
    """`(quote, the block's post and message ref keys)` → `{place, earlier}` where the quote is found, else
    None; raises `Unchecked` when it cannot search."""
    warnings: list[str] = field(default_factory=list)


def study_basis(trace: dict[int, dict[str, Any]]) -> Basis | None:
    """The study's one measure: every `scores` call with `against` used the same scorer and field, without
    rounds; None otherwise (or with no such call)."""
    found = {
        (args.get("scorer"), args.get("field"), args.get("rounds"))
        for entry in trace.values()
        if entry.get("function") == "scores" and (args := entry.get("args") or {}).get("against")
    }
    if len(found) != 1:
        return None
    scorer, field_, rounds = next(iter(found))
    if rounds is not None or not isinstance(scorer, str):
        return None
    return Basis(None, scorer, field_ if isinstance(field_, str) else None, None)


def _basis(keys: Sequence[str], facts: StudyFacts) -> tuple[Basis | None, bool]:
    """The block's measure and whether it came from an explicit `call` or `claim` reference."""
    for key in keys:
        if key.startswith("call:"):
            entry = facts.trace.get(int(key[5:]))
            if entry is not None and entry.get("function") == "scores":
                args = entry.get("args") or {}
                scorer, field_ = args.get("scorer"), args.get("field")
                return (
                    Basis(
                        entry["seq"],
                        scorer if isinstance(scorer, str) else None,
                        field_ if isinstance(field_, str) else None,
                        args.get("rounds"),
                    ),
                    True,
                )
    for key in keys:
        if key.startswith("claim:") and (basis := facts.claim_bases.get(int(key[6:]))) is not None:
            return basis, True
    return facts.study_basis, False


def tokens(text: str) -> list[tuple[int, int, int, int]]:
    """`(start, end, k, n)` of each count in text, by start."""
    found = []
    for pattern in (_SLASH, _OF):
        for token in pattern.finditer(text):
            k, n = int(token.group(1)), int(token.group(2))
            if n >= 2 and k <= n:
                found.append((token.start(), token.end(), k, n))
    return sorted(found)


def _named(text: str, facts: StudyFacts) -> tuple[list[str], list[str]]:
    """The variants (in the order named, once each) and the targets a text names."""
    variants: list[str] = []
    targets: list[str] = []
    for word in _WORD.findall(text):
        if word in facts.variants and word not in variants:
            variants.append(word)
        target = facts.targets.get(word.lower())
        if target is not None and target not in targets:
            targets.append(target)
    return variants, targets


def _sentences(text: str) -> list[tuple[int, int]]:
    out, start = [], 0
    for end in _SENTENCE_END.finditer(text):
        out.append((start, end.end()))
        start = end.end()
    out.append((start, len(text)))
    return out


def _table_contexts(source: str, text: str, caption: str) -> list[tuple[int, int, str]]:
    """`(start, end, labels)` of each body cell of a table: its row label, column header and caption."""
    lines = source.split("\n")
    header = table_cells(lines[0]) if lines else []
    out, offset = [], 0
    for number, line in enumerate(lines):
        if number >= 2:
            cells = table_cells(line)
            label = cells[0] if cells else ""
            at = offset
            masked_line = text[offset : offset + len(line)]
            for index, cell in enumerate(_split_cells(masked_line)):
                start, end = at + cell[0], at + cell[1]
                column = header[index] if index < len(header) else ""
                out.append((start, end, f"{label} {column} {caption}"))
        offset += len(line) + 1
    return out


def _split_cells(line: str) -> list[tuple[int, int]]:
    """`[start, end)` of each cell of a table row (pipes at either end dropped, `\\|` kept in its cell)."""
    bounds, start, escaped = [], 0, False
    for i, ch in enumerate(line):
        if ch == "|" and not escaped:
            bounds.append((start, i))
            start = i + 1
        escaped = ch == "\\" and not escaped
    bounds.append((start, len(line)))
    if bounds and not line[bounds[0][0] : bounds[0][1]].strip():
        bounds = bounds[1:]
    if bounds and not line[bounds[-1][0] : bounds[-1][1]].strip():
        bounds = bounds[:-1]
    return bounds


def _check(
    k: int, n: int, basis: Basis, explicit: bool, variant: str, target: str, facts: StudyFacts
) -> dict[str, Any] | None:
    logs = facts.count(basis, variant, target)
    if logs is None:
        return None
    if (logs["k"], logs["n"]) == (k, n):
        status = "same"
    elif logs["n"] == n or explicit:
        status = "differs"
    else:
        return None
    return {
        "kind": "number",
        "status": status,
        "match": f"{k}/{n}",
        "logs": {"k": logs["k"], "n": logs["n"], "incomplete": logs["incomplete"]},
        "target": name(target),
        "variant": name(variant),
        "measure": name(logs["measure"]),
        "url": logs["url"],
    }


def numbers(
    block: Block, keys: Sequence[str], facts: StudyFacts, caption: str, budget: list[int]
) -> list[tuple[int, int, dict[str, Any]]]:
    """`(start, end, check)` of each checked number of one block. `keys` are the block's ref keys, in order;
    `budget` holds the tokens the document may still read (`MAX_NUMBERS`)."""
    if block.kind in ("code", "image", "figure", "rule") or block.part == "harness" or budget[0] <= 0:
        return []
    text, _ = masked(block.source)
    found = tokens(text)[: budget[0]]
    budget[0] -= len(found)
    if not found:
        return []
    basis, explicit = _basis(keys, facts)
    if basis is None:
        return []
    starts = [t[0] for t in found]

    def within(start: int, end: int) -> list[tuple[int, int, int, int]]:
        """The tokens inside `[start, end)`: only those that start there are looked at, so a block with many
        sentences or cells is read once, not once per sentence."""
        first = bisect.bisect_left(starts, start)
        return [t for t in found[first : bisect.bisect_left(starts, end, first)] if t[1] <= end]

    out = []
    if block.kind == "table":
        for start, end, labels in _table_contexts(block.source, text, caption):
            inside = within(start, end)
            if len(inside) != 1:
                continue
            variants, targets = _named(labels, facts)
            if len(variants) == 1 and len(targets) == 1:
                token = inside[0]
                check = _check(token[2], token[3], basis, explicit, variants[0], targets[0], facts)
                if check is not None:
                    out.append((token[0], token[1], check))
        return out
    for start, end in _sentences(text):
        inside = within(start, end)
        if not inside or len(inside) > 2:
            continue
        variants, targets = _named(text[start:end], facts)
        if len(targets) != 1 or len(variants) != len(inside):
            continue
        for token, variant in zip(inside, variants, strict=True):
            check = _check(token[2], token[3], basis, explicit, variant, targets[0], facts)
            if check is not None:
                out.append((token[0], token[1], check))
    return out


def quoted(block: Block) -> list[str]:
    """The quotes of one block: a quote block's text, or text in typographic or straight double quotes."""
    if block.kind in ("code", "image", "figure", "rule") or block.part == "harness":
        return []
    if block.kind == "quote":
        return [" ".join(_QUOTE_MARK.sub("", block.source).split())]
    text, _ = masked(block.source)
    found = [m for pattern in (_CURLY, _STRAIGHT) for m in pattern.finditer(text)]
    return [block.source[m.start(1) : m.end(1)] for m in sorted(found, key=lambda m: m.start())]


def quote_check(quote: str, keys: set[str], facts: StudyFacts) -> dict[str, Any] | None:
    """The check of one quote, or None when it is not checkable: too short for `cosmos.quotes`, or over
    `claims.MAX_QUOTE` (a quote block has no length of its own, and every post searched is folded with it), or
    when the search stopped (`Unchecked`)."""
    if len(quote) > MAX_QUOTE or quotes.parts(quote) is None:
        return None
    try:
        hit = facts.find(quote, keys)
    except Unchecked:
        return None
    return {
        "kind": "quote",
        "status": "found" if hit is not None else "missing",
        "match": quote[:MATCH_CHARS],
        "place": hit["place"] if hit is not None else None,
        "earlier": hit["earlier"] if hit is not None else [],
    }
