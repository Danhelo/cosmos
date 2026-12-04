"""Secret scanner shared by the CLI (before upload) and the server (on every received blob).

Scanning is by content, not by file name: a zip (an Inspect `.eval` log) is scanned member by member
after decompression, an image as raw bytes and then the decompressed text of its metadata
(`cosmos.images.metadata_text`), anything else as raw bytes. Pixels are not text: a key visible in a
screenshot is not found. Results name the pattern, never the matched text.
Pure standard library plus the zstd codec for zip members; it imports nothing from the server.
"""

from __future__ import annotations

import re
import sys
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from cosmos.images import TextTooLarge, metadata_text, sniff

if sys.version_info < (3, 14):  # stdlib zipfile reads zstd members from 3.14 on
    import zipfile_zstd  # noqa: F401  (patches zipfile; a dependency of the pinned inspect-ai)

ESCAPES = (rb"\\[nrtbf]", rb"\\u[0-9A-Fa-f]{4}", rb"%[0-9A-Fa-f]{2}")
"""What may end in a letter or digit and still be no word of its own: a JSON (or Python) escape such as `\\n`,
`\\t` or `\\u2014`, and a percent-encoded byte such as `%0A`. Every log is JSON, so a key at the start of a
line follows `\\n`, whose last character is the letter `n`."""


def starts_word(prefix: bytes) -> bytes:
    """`prefix` (a literal) where it starts a word: not preceded by a letter or digit, unless that letter or digit
    ends an escape (`ESCAPES`). Python's look-behinds have a fixed width, so each case is its own, and they sit
    after the literal (as the look-behind of the literal plus what precedes it), so the pattern still starts with
    the literal."""
    literal = re.escape(prefix)
    cases = [rb"(?<![A-Za-z0-9]" + literal + rb")"]
    cases += [rb"(?<=" + escape + literal + rb")" for escape in ESCAPES]
    return literal + rb"(?:" + rb"|".join(cases) + rb")"


def starts_token(prefix: bytes) -> bytes:
    """`prefix` (a literal) where it starts a token: like `starts_word`, and not preceded by `_` or `-` either,
    so a short prefix (`fw_`, `r8_`) inside a base64url blob does not count."""
    literal = re.escape(prefix)
    cases = [rb"(?<![A-Za-z0-9_-]" + literal + rb")"]
    cases += [rb"(?<=" + escape + literal + rb")" for escape in ESCAPES]
    return literal + rb"(?:" + rb"|".join(cases) + rb")"


KEY_NAMES = (
    "aws_secret_access_key",
    "aws_session_token",
    "azure_openai_api_key",
    "azure_api_key",
    "wandb_api_key",
    "mistral_api_key",
    "cohere_api_key",
    "together_api_key",
    "fireworks_api_key",
    "groq_api_key",
    "xai_api_key",
    "deepseek_api_key",
    "replicate_api_token",
)
"""Variables whose values are secrets without a prefix of their own: an assignment of a long value to one,
upper or lower case (`WANDB_API_KEY=...`, `"aws_secret_access_key": "..."`), is a secret."""
ASSIGNED = (
    rb"(?:"
    + rb"|".join(re.escape(n.upper().encode()) + rb"|" + re.escape(n.encode()) for n in KEY_NAMES)
    + rb")(?![A-Za-z0-9_])[\s\"'=:\\]{1,8}[A-Za-z0-9/+]{32,}"
)
"""A name of `KEY_NAMES`, up to eight quotes, spaces, backslashes, `=` or `:`, then 32 or more key characters
(a placeholder such as `<your-key>` or `your_key_here` is none)."""
ASSIGNED_NEEDLES = tuple(
    sorted({tail for n in KEY_NAMES for tail in (n[-8:].encode(), n[-8:].upper().encode())})
)
"""Literals one of which is in any text `ASSIGNED` matches (the last eight characters of each name, as it is
matched: all lower case or all upper case). `ASSIGNED` starts with no literal, so the regex engine tries it at
every byte; it runs only on text holding one of these (`bytes.find` is a fast search), which is most of the
scanner's time saved on a log that has none."""

PAYLOAD = 512
"""The longest payload read before the dot of a signed token (`cos_up_`, `cosf_`)."""

ENDS_WORD = rb"(?![A-Za-z0-9_-])"
"""After a token: not followed by a letter, digit, `_` or `-`, as it would be inside a base64url blob."""

# Every pattern starts with a literal, so each compiles to a fast prefix search (40x faster than one
# alternation); "starts a word" checks (`starts_word`) therefore sit after the literal, not before it.
# Listed most specific first: when two patterns match at the same position the first names the hit.
SECRET_PATTERNS: dict[str, bytes] = {
    "sk-or-v1-": starts_word(b"sk-or-v1-"),
    "sk-ant-": starts_word(b"sk-ant-"),
    "sk-…": starts_word(b"sk-") + rb"[A-Za-z0-9_-]{20,}",
    "AKIA…": rb"AKIA[0-9A-Z]{16}",
    # AWS temporary (STS) credentials; the word must end, so a run of capitals such as a region list does not
    # count unless it is exactly a key id.
    "ASIA…": starts_word(b"ASIA") + rb"[0-9A-Z]{16}(?![0-9A-Za-z])",
    "ghp_": rb"ghp_",
    "github_pat_": rb"github_pat_",
    # These two are whole words: base64url blobs (OpenAI's encrypted reasoning, which Inspect logs keep as a
    # reasoning signature) hold `ghs_` or `-hf_` and a long alphanumeric run often enough.
    "gho_/ghs_/ghu_/ghr_": starts_word(b"gh") + rb"[osur]_[A-Za-z0-9]{30,}" + ENDS_WORD,
    "hf_": starts_word(b"hf_") + rb"[A-Za-z0-9]{30,}" + ENDS_WORD,
    "AIza…": rb"AIza[0-9A-Za-z_-]{35}",
    # Model providers Inspect supports, and tokens of the tools around an eval: xAI, Groq, Together,
    # Fireworks, Replicate, Google OAuth access tokens, Slack, GitLab, npm and PyPI.
    "xai-": starts_token(b"xai-") + rb"[A-Za-z0-9]{40,}" + ENDS_WORD,
    "gsk_": starts_token(b"gsk_") + rb"[A-Za-z0-9]{40,}" + ENDS_WORD,
    "tgp_v1_": starts_word(b"tgp_v1_") + rb"[A-Za-z0-9_-]{30,}",
    "fw_": starts_token(b"fw_") + rb"[A-Za-z0-9]{24,}" + ENDS_WORD,
    "r8_": starts_token(b"r8_") + rb"[A-Za-z0-9]{32,}" + ENDS_WORD,
    "ya29.": starts_word(b"ya29.") + rb"[A-Za-z0-9_-]{30,}",
    "xox…": starts_word(b"xox") + rb"[abeprs](?:\.xox[bp])?-[0-9]{1,20}-[0-9A-Za-z-]{8,}",
    "hooks.slack.com": rb"hooks\.slack\.com/(?:services|workflows|triggers)/[A-Za-z0-9]{6,}/[A-Za-z0-9]{6,}/"
    rb"[A-Za-z0-9]{16,}",
    "glpat-": starts_word(b"glpat-") + rb"[A-Za-z0-9_-]{20,}",
    "npm_": starts_token(b"npm_") + rb"[A-Za-z0-9]{36,}" + ENDS_WORD,
    "pypi-": starts_word(b"pypi-AgE") + rb"[A-Za-z0-9_-]{50,}",
    "css_": starts_word(b"css_") + rb"[a-z0-9]{8}_[a-z0-9]{32}",
    "PRIVATE KEY": rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    # cosmos's own OAuth tokens for MCP clients (cosmos.oauth): access `coa_`, refresh `cor_`.
    "coa_": starts_word(b"coa_") + rb"[a-z0-9]{40}",
    "cor_": starts_word(b"cor_") + rb"[a-z0-9]{40}",
    # cosmos's API tokens `cos_<prefix8>_<secret32>` (auth.create_api_token) and the CI upload tokens
    # `cos_up_<payload>.<mac>`, both base64url (github_app.oidc.UPLOAD_TOKEN_PREFIX). A payload is under a
    # hundred characters, and the run before the dot is bounded (`PAYLOAD`): unbounded, each prefix in a file
    # of nothing but prefixes is read to the file's end, which is quadratic and holds the process for minutes.
    "cos_": starts_word(b"cos_")
    + rb"(?:[a-z0-9]{8}_[a-z0-9]{32}|up_[A-Za-z0-9_-]{16,%d}\.[A-Za-z0-9_-]{16,})" % PAYLOAD,
    # agent tokens `cosa_<prefix8>_<secret32>` and webhook signing secrets `cosw_` (cosmos.agents.service).
    "cosa_": starts_word(b"cosa_") + rb"[a-z0-9]{8}_[a-z0-9]{32}",
    "cosw_": starts_word(b"cosw_") + rb"[a-z0-9]{40}",
    # live run keys `cosk_<prefix8>_<secret32>` (cosmos.live_runs, docs/specs/21-live-runs.md).
    "cosk_": starts_word(b"cosk_") + rb"[a-z0-9]{8}_[a-z0-9]{32}",
    # frame tokens `cosf_<payload>.<mac>`, base64url with a 22-character MAC (docs/specs/16-reports.md, 4.2).
    "cosf_": starts_word(b"cosf_") + rb"[A-Za-z0-9_-]{8,%d}\.[A-Za-z0-9_-]{22}" % PAYLOAD,
    # Last: a value assigned to a well-known variable (`KEY_NAMES`); a prefixed key there is named above.
    "API key assignment": ASSIGNED,
}


class _Prefiltered:
    """A compiled pattern that searches only text holding one of `needles` (a match always holds one)."""

    def __init__(self, pattern: bytes, needles: tuple[bytes, ...]) -> None:
        self.pattern = re.compile(pattern)
        self.needles = needles

    def _may_match(self, buf: bytes) -> bool:
        return any(needle in buf for needle in self.needles)

    def search(self, buf: bytes) -> re.Match[bytes] | None:
        return self.pattern.search(buf) if self._may_match(buf) else None

    def finditer(self, buf: bytes) -> Iterator[re.Match[bytes]]:
        return self.pattern.finditer(buf) if self._may_match(buf) else iter(())


_COMPILED: list[tuple[str, re.Pattern[bytes] | _Prefiltered]] = [
    (label, _Prefiltered(pattern, ASSIGNED_NEEDLES) if pattern is ASSIGNED else re.compile(pattern))
    for label, pattern in SECRET_PATTERNS.items()
]

CHUNK = 4 * 1024 * 1024
OVERLAP = 256
"""Bytes carried over between chunks so a secret split across a chunk boundary is still found."""


class TooLarge(Exception):
    """A zip expands to more than the allowed number of bytes."""


class MetadataTooLarge(TooLarge):
    """An image's compressed metadata text expands to more than `cosmos.images` reads (8 MB in all)."""


@dataclass(frozen=True)
class Hit:
    label: str
    member: str | None = None
    """The zip member the secret is in, when the file is a zip (`MEMBER_NAME` when its name is what matches)."""

    def describe(self) -> str:
        where = f" (in {self.member})" if self.member else ""
        return f"pattern {self.label}{where}"


MEMBER_NAME = "a member's name"
"""What a hit names instead of a zip member whose name matches a pattern: the name would show the secret."""


_KEY_WORDS = frozenset({"key", "keys", "apikey", "apikeys"})


def secret_like_name(name: str) -> bool:
    """File names refused outright, whatever their content: `.env*`, `*.pem`, and `key` as a word of its
    own (`api_key.html`, `openai-key.txt`) in a name that is neither `.json` nor `.eval`.

    A bare substring is not enough: an Inspect log name ends in a random id that can spell `key`
    (`..._e7j7eSUEtnsH6TaKeYcXLvC.eval`), and `.eval` and `.json` contents are scanned anyway.
    """
    lower = name.lower()
    if lower.startswith(".env") or lower.endswith(".pem"):
        return True
    if lower.endswith((".json", ".eval")):
        return False
    stem = lower.rsplit(".", 1)[0]
    return any(word in _KEY_WORDS for word in re.split(r"[^a-z0-9]+", stem))


def scan_text(data: bytes | str) -> str | None:
    """Label of the earliest secret in `data` (ties go to the more specific pattern), or None."""
    buf = data.encode() if isinstance(data, str) else data
    hits = [(m.start(), i) for i, (_, pattern) in enumerate(_COMPILED) if (m := pattern.search(buf))]
    return _COMPILED[min(hits)[1]][0] if hits else None


LIVE_SLUG = re.compile(r"[a-z0-9]{8}")
"""What a live run's slug looks like: the server makes it (`new_slug`: 8 base32 characters, lower case). A key or
token never matches (they hold `_`), so a value in the slug's place is checked against this, not a looser shape."""
KEY_PREFIXES = ("cos_", "cosk_", "coa_", "cosa_")


def live_slug_problem(value: str, name: str) -> str | None:
    """Why `value`, read from `name` (a variable, an option, a manifest field), is not a live run's slug, or None.
    Never quotes the value: a slug's place is where a swapped run key ends up (R10)."""
    if value.startswith(KEY_PREFIXES) or scan_text(value) is not None:
        return (
            f"{name} is not a live run's slug (it looks like a key: check that {name} and COSMOS_RUN_KEY "
            "are not swapped)"
        )
    if not LIVE_SLUG.fullmatch(value):
        return f"{name} is not a live run's slug (`cosmos live open` prints it as COSMOS_LIVE_RUN)"
    return None


def labels_in(data: bytes | str) -> set[str]:
    """The labels of every secret in `data` (`scan_text` names the earliest only). A secret two patterns match
    is named once, by the more specific one, as `scan_text` names it: `sk-ant-`, not also `sk-…`."""
    buf = data.encode() if isinstance(data, str) else data
    at: dict[int, int] = {}
    for i, (_, pattern) in enumerate(_COMPILED):
        for match in pattern.finditer(buf):
            at.setdefault(match.start(), i)
    return {_COMPILED[i][0] for i in at.values()}


_REFUSAL = re.compile(r"\(pattern (?:" + "|".join(re.escape(label) for label in SECRET_PATTERNS) + r")\)")
"""A refusal's "(pattern ghp_)", as cosmos and its bridge write it: the label alone (one of the scanner's own,
nothing more) is no secret, though some labels match their own pattern."""


def scan_note(text: str) -> str | None:
    """`scan_text` for a note that may quote a refusal ("... a secret (pattern ghp_)"). The text is scanned with
    each label taken out and again with each label turned into a space: so a secret cut in two by a label is
    found joined up, and one right after a label is found starting a word, as it reads once stored."""
    for masked in (_REFUSAL.sub("", text), _REFUSAL.sub(" ", text)):
        if (label := scan_text(masked)) is not None:
            return label
    return None


def scan_stream(fh: BinaryIO, *, limit: int | None = None, counted: list[int] | None = None) -> str | None:
    """Scan a binary stream in chunks. `counted[0]` accumulates bytes read; past `limit` raises TooLarge."""
    tail = b""
    while chunk := fh.read(CHUNK):
        if counted is not None:
            counted[0] += len(chunk)
            if limit is not None and counted[0] > limit:
                raise TooLarge(f"expands to more than {limit} bytes")
        window = tail + chunk
        if (label := scan_text(window)) is not None:
            return label
        tail = window[-OVERLAP:]
    return None


def stream_labels(fh: BinaryIO) -> set[str]:
    """Every pattern in a binary stream: read in chunks as `scan_stream` reads it, but to the end."""
    found: set[str] = set()
    tail = b""
    while chunk := fh.read(CHUNK):
        window = tail + chunk
        found |= labels_in(window)
        tail = window[-OVERLAP:]
    return found


def scan_all(fh: BinaryIO) -> list[Hit]:
    """Every pattern in a seekable binary file, read as `scan_file` reads a path: a zip member by member after
    decompression (each hit names its member), an image as raw bytes and then its metadata text, anything else
    as raw bytes. One `Hit` per pattern and member, in reading order. Memory stays at about two chunks whatever
    the size, so a blob store's file object (an S3 blob read by ranges) is scanned without a local copy.

    Unlike `scan_file`, a readable zip is read as a zip even when it starts as an image: checking every zip's
    start would read it twice. Such a polyglot was scanned as an image when it was uploaded (`scan_file`), and
    the upload's validation refuses it as an image."""
    hits: list[Hit] = []
    fh.seek(0)
    if zipfile.is_zipfile(fh):
        try:
            _scan_zip_all(fh, hits)
            return list(dict.fromkeys(hits))
        except (zipfile.BadZipFile, NotImplementedError, EOFError, OSError):
            pass  # as scan_file: not a readable zip after all, so the raw bytes too (with what it found)
    image = is_image(fh)  # the zip check above read the end: this reads the start, as the raw scan does next
    hits += [Hit(label) for label in sorted(stream_labels(fh))]
    if image:
        hits += [Hit(label) for label in sorted(_metadata_labels(fh))]
    return list(dict.fromkeys(hits))


def _scan_zip_all(fh: BinaryIO, hits: list[Hit]) -> None:
    with zipfile.ZipFile(fh) as archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            named = labels_in(info.filename)
            member = MEMBER_NAME if named else info.filename
            hits += [Hit(label, member) for label in sorted(named)]
            with archive.open(info) as member_fh:
                hits += [Hit(label, member) for label in sorted(stream_labels(member_fh))]


def zip_declared_size(path: Path) -> int:
    """Sum of the uncompressed sizes a zip's directory declares."""
    with zipfile.ZipFile(path) as archive:
        return sum(info.file_size for info in archive.infolist())


def scan_file(path: Path, *, max_unzipped: int | None = None) -> Hit | None:
    """Scan a file by content: zip members decompressed (bounded by `max_unzipped`), else raw bytes.

    Raises TooLarge when a zip declares or actually expands to more than `max_unzipped` bytes, and
    MetadataTooLarge when an image's metadata text expands to more than `cosmos.images` reads.
    """
    with path.open("rb") as fh:
        image = is_image(fh)
        if image:
            label = scan_stream(fh) or next(iter(sorted(_metadata_labels(fh, first=True))), None)
            if label:
                return Hit(label)
    # An image that also reads as a zip is still read as one (members decompressed, size bounded): a log
    # that starts with an image signature is parsed as a log, so its members must be scanned.
    if zipfile.is_zipfile(path):
        try:
            return _scan_zip(path, max_unzipped)
        except (zipfile.BadZipFile, NotImplementedError, EOFError, OSError):
            pass  # not a readable zip after all (or an unknown codec): fall back to the raw bytes
    if image:
        return None  # its raw bytes are scanned above
    with path.open("rb") as fh:
        label = scan_stream(fh)
    return Hit(label) if label else None


def is_image(fh: BinaryIO) -> bool:
    """Whether a seekable file starts with a PNG, JPEG or WebP signature; leaves it at the start. An image is
    scanned as one even when it also reads as a zip (a polyglot, which `cosmos.images` refuses)."""
    fh.seek(0)
    found = sniff(fh.read(12)) is not None
    fh.seek(0)
    return found


def _metadata_labels(fh: BinaryIO, *, first: bool = False) -> set[str]:
    """The patterns in an image's decompressed metadata text (with `first`, stop at the first piece that hits).
    Raises MetadataTooLarge past `cosmos.images`' limits."""
    found: set[str] = set()
    try:
        for text in metadata_text(fh):
            found |= labels_in(text)
            if first and found:
                break
    except TextTooLarge as exc:
        raise MetadataTooLarge(str(exc)) from None
    return found


def _scan_zip(path: Path, limit: int | None) -> Hit | None:
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        declared = sum(info.file_size for info in members)
        if limit is not None and declared > limit:
            raise TooLarge(f"declares {declared} uncompressed bytes, more than {limit}")
        counted = [0]
        for info in members:
            if info.is_dir():
                continue
            if label := scan_text(info.filename):
                return Hit(label, MEMBER_NAME)
            with archive.open(info) as fh:
                if label := scan_stream(fh, limit=limit, counted=counted):
                    return Hit(label, info.filename)
    return None
