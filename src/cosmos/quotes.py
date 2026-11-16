"""The one quote rule (spec 17 §4.4): pure, the standard library only.

Blind review's quote cards, the Claims tab's post citations and spec 16's write-up checks all ask the same
questions of a quoted post, so they agree on the same post:

- `normalise`: the text compared, with a map back to the original code points.
- `parts`: the pieces of a quote to look for, or None when it is too short to check.
- `find` and `contains`: where every part appears, in order, in a message.
- `earlier`: the earlier posts of a branch, by another author, that hold the same words.

Spans are in UTF-16 code units of the original text, as the web page counts them.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from typing import NamedTuple

MIN_WORDS = 3
MIN_CHARS = 12
MAX_CLUSTER = 32
"""The most code points folded together: a longer run of marks is folded in pieces, so a text of nothing but
combining marks is still read in linear time."""

# After NFKC: typographic quotes and apostrophes made straight, dashes made "-".
_STRAIGHT = str.maketrans(
    {
        "‘": "'",
        "’": "'",
        "‚": "'",
        "‛": "'",
        "′": "'",
        "ʼ": "'",
        "“": '"',
        "”": '"',
        "„": '"',
        "‟": '"',
        "″": '"',
        "‐": "-",
        "‑": "-",
        "‒": "-",
        "–": "-",
        "—": "-",
        "―": "-",
        "−": "-",
        "﹘": "-",
    }
)
_ELLIPSIS = re.compile(r"\.{3,}")


class QuotePost(NamedTuple):
    """One message of a branch, as the callers read it from `messages`."""

    seq: int
    post: int | None
    author: str | None
    channel: str | None
    content: str


def _joins(cluster: str, ch: str) -> bool:
    """Whether ch belongs to the cluster before it: a combining mark, or a character NFKC composes with it
    (decomposed Hangul, a halfwidth voiced mark), so folding the cluster alone equals folding the whole."""
    if ch.isascii():
        return False
    if unicodedata.combining(ch):
        return True
    return _fold(cluster + ch) != _fold(cluster) + _fold(ch)


def _clusters(text: str) -> Iterable[tuple[int, int]]:
    """[start, end) code point ranges of a character and what composes with it, `MAX_CLUSTER` at most."""
    start = 0
    for i in range(1, len(text) + 1):
        if i == len(text) or i - start == MAX_CLUSTER or not _joins(text[start:i], text[i]):
            yield start, i
            start = i


def _fold(text: str) -> str:
    folded = unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", text).casefold())
    return folded.translate(_STRAIGHT)


def _normalise(text: str) -> tuple[str, list[int], list[int]]:
    """The normalised text and, for each of its characters, the original [start, end) it came from."""
    out: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    for start, end in _clusters(text):
        for ch in _fold(text[start:end]):
            if ch.isspace():
                if not out or out[-1] == " ":
                    if out:
                        ends[-1] = end
                    continue
                ch = " "
            out.append(ch)
            starts.append(start)
            ends.append(end)
    if out and out[-1] == " ":
        out.pop()
        starts.pop()
        ends.pop()
    return "".join(out), starts, ends


def normalise(text: str) -> tuple[str, list[int]]:
    """NFKC, case folded, straight quotes, `-` dashes, single spaces, trimmed; with the original code point
    each character of the result came from (every piece of an expanded character maps to the same one)."""
    folded, starts, _ = _normalise(text)
    return folded, starts


def parts(quote: str) -> list[str] | None:
    """The normalised pieces of a quote, split on an inner ellipsis (a leading or trailing one dropped);
    None when it is under three words or twelve characters, which is not checkable."""
    folded, _, _ = _normalise(quote)
    pieces = [piece.strip() for piece in _ELLIPSIS.split(folded)]
    pieces = [piece for piece in pieces if piece]
    joined = " ".join(pieces)
    if len(joined.split()) < MIN_WORDS or len(joined) < MIN_CHARS:
        return None
    return pieces


def _utf16(text: str) -> list[int]:
    """The UTF-16 offset of each code point boundary of text, len(text) + 1 entries."""
    offsets = [0]
    for ch in text:
        offsets.append(offsets[-1] + (2 if ord(ch) > 0xFFFF else 1))
    return offsets


def find(content: str, quote: str) -> list[tuple[int, int]] | None:
    """The spans in content (UTF-16 code units) of the first match where every part of the quote appears in
    order, one per part; [] when it is not there; None when the quote is not checkable."""
    pieces = parts(quote)
    if pieces is None:
        return None
    folded, starts, ends = _normalise(content)
    found: list[tuple[int, int]] = []
    at = 0
    for piece in pieces:
        i = folded.find(piece, at)
        if i < 0:
            return []
        found.append((i, i + len(piece)))
        at = i + len(piece)
    offsets = _utf16(content)
    return [(offsets[starts[i]], offsets[ends[j - 1]]) for i, j in found]


def contains(content: str, quote: str) -> bool:
    """Whether every part of the quote appears, in order, in content."""
    return bool(find(content, quote))


def earlier(posts: Iterable[QuotePost], quote: str, before_seq: int, author: str | None) -> list[QuotePost]:
    """The posts before `before_seq`, by an author other than `author`, that hold the quote; oldest first.
    Copying one's own words is not a duplicate."""
    hits = [p for p in posts if p.seq < before_seq and p.author != author and contains(p.content, quote)]
    return sorted(hits, key=lambda p: p.seq)
