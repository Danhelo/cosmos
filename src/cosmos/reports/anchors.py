"""Block anchors (docs/specs/16-reports.md §4.7): pure, the standard library only.

A block's anchor is `{kind}-{h}`, `h` the first 8 characters of the base32 SHA-1 of its normalised text (lower
case, whitespace collapsed, Markdown punctuation dropped); a repeat in the same document gets `-2`, `-3`. A
thread on a block keeps `{key, kind, heading, excerpt}` (`comments.anchor`), so when the document changes (a new
audit upload, an edited page) `reattach` finds its block again: the same key; else a block of the same kind
under the same heading whose word-trigram Jaccard similarity with the excerpt is at least 0.5 (the best one);
else any block of the same kind at 0.7 or more; else none, and the thread is an orphan.

An image keeps its anchor when cosmos learns it has a twin (`figure`), and a paragraph when its one reference
unfurls (`unfurl`): anchors and re-attachment use the kind the block was written as (`anchor_kind`).
"""

from __future__ import annotations

import hashlib
from base64 import b32encode
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

EXCERPT_CHARS = 200
SAME_HEADING = 0.5
ANY_HEADING = 0.7
_MARKUP = str.maketrans({ch: " " for ch in "#*_`>|~[](){}!\\<+-"})
_WRITTEN_AS = {"figure": "image", "unfurl": "paragraph"}


def anchor_kind(kind: str) -> str:
    """The kind a block was written as: an image with a twin is still an image, an unfurled reference a
    paragraph."""
    return _WRITTEN_AS.get(kind, kind)


def plain_text(source: str) -> str:
    """A block's words: Markdown punctuation dropped, whitespace collapsed."""
    return " ".join(source.translate(_MARKUP).split())


def normalised(source: str) -> str:
    return plain_text(source).lower()


def excerpt(source: str) -> str:
    """The first 200 characters of a block's plain text, as `comments.anchor` keeps it."""
    return plain_text(source)[:EXCERPT_CHARS]


def digest(text: str) -> str:
    return b32encode(hashlib.sha1(text.encode()).digest()).decode().lower()[:8]


def anchors(blocks: Iterable[tuple[str, str]]) -> list[str]:
    """The anchor of each `(kind, source)`, in order; a repeat gets `-2`, `-3`."""
    seen: dict[str, int] = {}
    out = []
    for kind, source in blocks:
        key = f"{anchor_kind(kind)}-{digest(normalised(source))}"
        seen[key] = seen.get(key, 0) + 1
        out.append(key if seen[key] == 1 else f"{key}-{seen[key]}")
    return out


def _trigrams(text: str) -> set[tuple[str, ...]]:
    words = text.lower().split()
    if len(words) < 3:
        return {tuple(words)} if words else set()
    return {tuple(words[i : i + 3]) for i in range(len(words) - 2)}


def similarity(a: str, b: str) -> float:
    """The word-trigram Jaccard similarity of two texts (a text under three words is one gram)."""
    left, right = _trigrams(a), _trigrams(b)
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


class Matcher:
    """`reattach` for every thread of one document. A document is read with all its threads placed, so what is
    compared of each block (its written kind, heading and the trigrams of its excerpt) is read once, on the
    first thread whose key is gone, and a block that shares no trigram with a thread is passed over."""

    def __init__(self, blocks: Sequence[Mapping[str, Any]]) -> None:
        self._blocks = blocks
        self._ids = {b["id"] for b in blocks}
        self._by_kind: dict[str, list[tuple[str, Any, set[tuple[str, ...]]]]] | None = None

    def _same(self, kind: str) -> list[tuple[str, Any, set[tuple[str, ...]]]]:
        if self._by_kind is None:
            self._by_kind = {}
            for block in self._blocks:
                self._by_kind.setdefault(anchor_kind(block["kind"]), []).append(
                    (block["id"], block.get("heading"), _trigrams(excerpt(block["source"])))
                )
        return self._by_kind.get(kind, [])

    def place(self, record: Mapping[str, Any]) -> str | None:
        """The anchor of the block the thread belongs to now, or None (an orphan)."""
        key = record.get("key")
        if isinstance(key, str) and key in self._ids:
            return key
        kind = anchor_kind(str(record.get("kind") or ""))
        wanted = _trigrams(str(record.get("excerpt") or ""))
        heading = record.get("heading")
        under: tuple[float, str] | None = None
        anywhere: tuple[float, str] | None = None
        for anchor, block_heading, grams in self._same(kind) if wanted else []:
            if wanted.isdisjoint(grams):
                continue
            score = len(wanted & grams) / len(wanted | grams)
            if block_heading == heading and score >= SAME_HEADING and (under is None or score > under[0]):
                under = (score, anchor)
            if score >= ANY_HEADING and (anywhere is None or score > anywhere[0]):
                anywhere = (score, anchor)
        best = under or anywhere
        return best[1] if best is not None else None


def reattach(record: Mapping[str, Any], blocks: Sequence[Mapping[str, Any]]) -> str | None:
    """The anchor of the block a thread belongs to now, or None (an orphan). `record` is the thread's
    `comments.anchor` (`key`, `kind`, `heading`, `excerpt`); each block has `id`, `kind`, `heading` and
    `source`. `Matcher` places many threads of one document."""
    return Matcher(blocks).place(record)
