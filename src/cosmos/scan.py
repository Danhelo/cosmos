"""Secret scanner shared by the CLI (before upload) and the server (on every received blob).

Scanning is by content, not by file name: a zip (an Inspect `.eval` log) is scanned member by member
after decompression, anything else as raw bytes. Results name the pattern, never the matched text.
Pure standard library plus the zstd codec for zip members; it imports nothing from the server.
"""

from __future__ import annotations

import re
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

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


# Every pattern starts with a literal, so each compiles to a fast prefix search (40x faster than one
# alternation); "starts a word" checks (`starts_word`) therefore sit after the literal, not before it.
# Listed most specific first: when two patterns match at the same position the first names the hit.
SECRET_PATTERNS: dict[str, bytes] = {
    "sk-or-v1-": starts_word(b"sk-or-v1-"),
    "sk-ant-": starts_word(b"sk-ant-"),
    "sk-…": starts_word(b"sk-") + rb"[A-Za-z0-9_-]{20,}",
    "AKIA…": rb"AKIA[0-9A-Z]{16}",
    "ghp_": rb"ghp_",
    "github_pat_": rb"github_pat_",
    "gho_/ghs_/ghu_/ghr_": rb"gh[osur]_[A-Za-z0-9]{30,}",
    "hf_": starts_word(b"hf_") + rb"[A-Za-z0-9]{30,}",
    "AIza…": rb"AIza[0-9A-Za-z_-]{35}",
    "css_": starts_word(b"css_") + rb"[a-z0-9]{8}_[a-z0-9]{32}",
    "PRIVATE KEY": rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    # cosmos's own OAuth tokens for MCP clients (cosmos.oauth): access `coa_`, refresh `cor_`.
    "coa_": starts_word(b"coa_") + rb"[a-z0-9]{40}",
    "cor_": starts_word(b"cor_") + rb"[a-z0-9]{40}",
    # cosmos's API tokens `cos_<prefix8>_<secret32>` (auth.create_api_token) and the CI upload tokens
    # `cos_up_<payload>.<mac>`, both base64url (github_app.oidc.UPLOAD_TOKEN_PREFIX).
    "cos_": starts_word(b"cos_") + rb"(?:[a-z0-9]{8}_[a-z0-9]{32}|up_[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})",
    # agent tokens `cosa_<prefix8>_<secret32>` and webhook signing secrets `cosw_` (cosmos.agents.service).
    "cosa_": starts_word(b"cosa_") + rb"[a-z0-9]{8}_[a-z0-9]{32}",
    "cosw_": starts_word(b"cosw_") + rb"[a-z0-9]{40}",
}
_COMPILED = [(label, re.compile(pattern)) for label, pattern in SECRET_PATTERNS.items()]

CHUNK = 4 * 1024 * 1024
OVERLAP = 256
"""Bytes carried over between chunks so a secret split across a chunk boundary is still found."""


class TooLarge(Exception):
    """A zip expands to more than the allowed number of bytes."""


@dataclass(frozen=True)
class Hit:
    label: str
    member: str | None = None
    """The zip member the secret is in, when the file is a zip."""

    def describe(self) -> str:
        where = f" (in {self.member})" if self.member else ""
        return f"pattern {self.label}{where}"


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


def zip_declared_size(path: Path) -> int:
    """Sum of the uncompressed sizes a zip's directory declares."""
    with zipfile.ZipFile(path) as archive:
        return sum(info.file_size for info in archive.infolist())


def scan_file(path: Path, *, max_unzipped: int | None = None) -> Hit | None:
    """Scan a file by content: zip members decompressed (bounded by `max_unzipped`), else raw bytes.

    Raises TooLarge when a zip declares or actually expands to more than `max_unzipped` bytes.
    """
    if zipfile.is_zipfile(path):
        try:
            return _scan_zip(path, max_unzipped)
        except (zipfile.BadZipFile, NotImplementedError, EOFError, OSError):
            pass  # not a readable zip after all (or an unknown codec): fall back to the raw bytes
    with path.open("rb") as fh:
        label = scan_stream(fh)
    return Hit(label) if label else None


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
                return Hit(label, info.filename)
            with archive.open(info) as fh:
                if label := scan_stream(fh, limit=limit, counted=counted):
                    return Hit(label, info.filename)
    return None
