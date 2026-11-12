"""References in a block (docs/specs/16-reports.md §4.4): pure, the standard library only.

Recognised in a block's text outside code, link destinations and images:

- `[call N]` and `call N`: a call in L2's transcript (`call:N`);
- `claim N` and `[claim N]`: the study's claim with that idx (`claim:N`);
- `post S · V · epoch E`, cosmos's own form of a post citation (`post:V:E:S`);
- a Markdown link (or `<…>` autolink) to `/runs/{slug}` (`run:{slug}`), `/samples/{id}` (`sample:{id}`; with
  `?branch=…#msg-{seq}` a message, `message:{id}:{branch}:{seq}`) or this study's
  `/studies/{slug}?tab=claims#claim-N` (`claim:N`), relative to the root or absolute on this server's origin.

The first three are a study's: they are looked for only in a study's documents. A link is recorded by its
href as spec 15's `safeHref` gives it (the in-app path), so the browser's `renderLink` finds it. Spans are in
code points of the block's source. A paragraph that is only one reference is an unfurl candidate; the service
makes it an `unfurl` block when the reference resolves. Every scan is linear.
"""

from __future__ import annotations

import bisect
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

_CALL = re.compile(r"\[[Cc]all ([0-9]{1,9})\]|\b[Cc]all ([0-9]{1,9})\b")
_CLAIM = re.compile(r"\[[Cc]laim ([0-9]{1,9})\]|\b[Cc]laim ([0-9]{1,9})\b")
_POST = re.compile(r"\bpost ([0-9]{1,9}) · ([^\s·]{1,100}) · epoch ([0-9]{1,9})\b")
LINK = re.compile(
    r'(!?)\[([^\[\]\n]{0,1000})\]\([ \t]*<?([^\s<>()]{1,2048})>?(?:[ \t]+"[^"\n]{0,500}")?[ \t]*\)'
)
"""A link or an image: `[text](dest "title")`; `!` in group 1 for an image, the destination in group 3."""
_AUTOLINK = re.compile(r"<(https?://[^\s<>]{1,2048})>")
_DESTINATION = re.compile(r"\]\([^()\n]{0,2048}\)")
"""Any `](...)`, even one that is not a link cosmos follows (a space in the path): never text to scan."""
_ALT = re.compile(r"!\[[^\[\]\n]{0,1000}\]\(")
_RUN = re.compile(r"/runs/([A-Za-z0-9_-]{1,64})/?")
_SAMPLE = re.compile(r"/samples/([0-9]{1,18})/?")
_STUDY = re.compile(r"/studies/([A-Za-z0-9_-]{1,64})/?")
_MESSAGE = re.compile(r"msg-([0-9]{1,9})")
_CLAIM_FRAGMENT = re.compile(r"claim-([0-9]{1,9})")
STUDY_KINDS = ("call", "claim", "post")
MAX_NAME = 200
"""Characters of a name a resolved reference, a check or a twin keeps (an agent, a variant, a measure, a run):
names come from uploaded logs and JSON, and a document sends them once for each reference."""


@dataclass
class Scan:
    spans: list[tuple[int, int, str]] = field(default_factory=list)
    """`(start, end, ref key)` of each reference in the text, by start."""
    links: dict[str, str] = field(default_factory=dict)
    """In-app link hrefs → ref keys."""
    unfurl: str | None = None
    """The ref key when the block is a paragraph that is only this one reference."""


def name(value: Any) -> str | None:
    """A name as a reference, a check or a twin keeps it: its first `MAX_NAME` characters; None for anything
    but a string."""
    return value[:MAX_NAME] if isinstance(value, str) else None


def _code_spans(text: str) -> list[tuple[int, int]]:
    """`[start, end)` of each code span: a backtick run, then the next run of the same length."""
    runs: list[tuple[int, int]] = []
    i = 0
    while i < len(text):
        if text[i] == "`":
            j = i
            while j < len(text) and text[j] == "`":
                j += 1
            runs.append((i, j - i))
            i = j
        else:
            i += 1
    by_length: dict[int, list[int]] = {}
    for index, (_, length) in enumerate(runs):
        by_length.setdefault(length, []).append(index)
    spans, k = [], 0
    while k < len(runs):
        start, length = runs[k]
        same = by_length[length]
        at = bisect.bisect_right(same, k)
        if at < len(same):
            close = same[at]
            spans.append((start, runs[close][0] + length))
            k = close + 1
        else:
            k += 1
    return spans


def _blank(chars: list[str], start: int, end: int) -> None:
    for i in range(start, end):
        if chars[i] != "\n":
            chars[i] = " "


def masked(source: str) -> tuple[str, list[re.Match[str]]]:
    """The block's text with code spans, link destinations, images and autolinks blanked out (same length,
    so positions hold), and the links found (images and autolinks too)."""
    chars = list(source)
    for start, end in _code_spans(source):
        _blank(chars, start, end)
    text = "".join(chars)
    links = list(LINK.finditer(text)) + list(_AUTOLINK.finditer(text))
    for link in links:
        if link.re is _AUTOLINK or link.group(1):
            _blank(chars, link.start(), link.end())  # an image's alt and an autolink are no text to scan
        else:
            _blank(chars, link.end(2), link.end())  # from the `]` on: the destination and its title
    for loose in (*_DESTINATION.finditer(text), *_ALT.finditer(text)):
        _blank(chars, loose.start(), loose.end())
    return "".join(chars), links


def in_app(href: str, origin: str | None) -> str | None:
    """The in-app path of a link, as spec 15's `safeHref` gives it: a path from the root (not `//`), or an
    absolute URL on this server's own origin made a path; None for anything else."""
    if href.startswith("/") and not href.startswith("//") and "\\" not in href:
        return href
    if origin and (href == origin or href.startswith(origin + "/")):
        path = href[len(origin) :] or "/"
        return path if "\\" not in path else None
    return None


def link_ref(path: str, study: str | None) -> str | None:
    """The ref key of an in-app path, or None when it names nothing this module unfurls."""
    parts = urlsplit(path)
    if (found := _RUN.fullmatch(parts.path)) is not None:
        return f"run:{found.group(1)}"
    if (found := _SAMPLE.fullmatch(parts.path)) is not None:
        message = _MESSAGE.fullmatch(parts.fragment)
        branch = parse_qs(parts.query).get("branch", [None])[0]
        # a NUL (`%00`) is in no branch key, and neither a text column nor JSON holds one
        if (
            message is not None
            and branch
            and len(branch) <= 200
            and ":" not in branch
            and "\x00" not in branch
        ):
            return f"message:{found.group(1)}:{branch}:{message.group(1)}"
        return f"sample:{found.group(1)}"
    if study is not None and (found := _STUDY.fullmatch(parts.path)) is not None and found.group(1) == study:
        claim = _CLAIM_FRAGMENT.fullmatch(parts.fragment)
        if claim is not None and parse_qs(parts.query).get("tab") == ["claims"]:
            return f"claim:{int(claim.group(1))}"
    return None


def scan(source: str, kind: str, *, study: str | None = None, origin: str | None = None) -> Scan:
    """The references of one block. `study` is the slug of the study the document belongs to (None outside a
    study: no calls, claims or posts). A code block has none."""
    out = Scan()
    if kind == "code":
        return out
    text, links = masked(source)
    for link in links:
        if link.re is LINK and link.group(1):
            continue  # an image
        href = link.group(3) if link.re is LINK else link.group(1)
        path = in_app(href, origin)
        key = link_ref(path, study) if path is not None else None
        if path is not None and key is not None:
            out.links[path] = key
    if study is not None:
        for found in _CALL.finditer(text):
            out.spans.append((found.start(), found.end(), f"call:{int(found.group(1) or found.group(2))}"))
        for found in _CLAIM.finditer(text):
            out.spans.append((found.start(), found.end(), f"claim:{int(found.group(1) or found.group(2))}"))
        for found in _POST.finditer(text):
            variant, epoch, post = found.group(2), int(found.group(3)), int(found.group(1))
            out.spans.append((found.start(), found.end(), f"post:{variant}:{epoch}:{post}"))
        out.spans.sort()
    if kind == "paragraph":
        whole = source.strip()
        offset = source.index(whole) if whole else 0
        alone = [s for s in out.spans if s[0] == offset and s[1] == offset + len(whole)]
        only = [m for m in links if m.start() == offset and m.end() == offset + len(whole)]
        if alone and len(out.spans) == 1:
            out.unfurl = alone[0][2]
        elif only and (
            not out.spans
            or only[0].re is LINK
            and all(only[0].start(2) <= s[0] and s[1] <= only[0].end(2) for s in out.spans)
        ):
            # a link alone in its paragraph, even when its text names a reference too (`[claim 3](…#claim-3)`)
            href = only[0].group(3) if only[0].re is LINK else only[0].group(1)
            path = in_app(href, origin)
            out.unfurl = out.links.get(path) if path is not None else None
    return out
