"""Recognise Inspect logs and read their eval spec cheaply, without importing Inspect.

Shared by the parser (which `.json` files are logs) and the CLI (a run's commit and frameworks from its
logs). Standard library only, plus the zstd codec `cosmos.scan` installs for zip members.
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path
from typing import Any

import cosmos.scan  # noqa: F401  (zstd zip members, as in `.eval` logs)

INSPECT_JSON_HEAD = re.compile(rb'^\s*\{\s*"version"\s*:\s*\d+\s*,\s*"status"\s*:')
"""How an Inspect ``.json`` log starts (``EvalLog`` serialised: version, status, eval, ...)."""
EVAL_KEY = re.compile(r'"eval"\s*:\s*')
HEAD_BYTES = 1024 * 1024
"""How much of a log's header is read for its eval spec; a bigger spec is treated as unreadable."""
SPEC_MEMBERS = ("_journal/start.json", "header.json")
"""`.eval` members holding the eval spec, smallest first."""


def read_whole(path: str | Path) -> bool:
    """Whether cosmos reads a stored file whole: any ``.json`` (an Inspect log, results or findings), unlike
    a ``.eval``, which is read one sample at a time. Its size is what ``COSMOS_MAX_LOG_MB`` caps."""
    return str(path).lower().endswith(".json")


def is_log(path: Path) -> bool:
    """Whether a file is an Inspect log: any ``.eval``, and a ``.json`` that starts like one."""
    suffix = path.suffix.lower()
    return suffix == ".eval" or (suffix == ".json" and is_inspect_json(path))


def is_inspect_json(path: Path) -> bool:
    """Whether a ``.json`` file is an Inspect log (not results or findings)."""
    try:
        with path.open("rb") as fh:
            return INSPECT_JSON_HEAD.match(fh.read(1024)) is not None
    except OSError:
        return False


def eval_spec(path: Path) -> dict[str, Any] | None:
    """The ``eval`` section of an Inspect log (task, model, revision, packages, ...), or None when the
    file is not a readable Inspect log."""
    try:
        if path.suffix.lower() == ".eval":
            with zipfile.ZipFile(path) as archive:
                names = set(archive.namelist())
                member = next((m for m in SPEC_MEMBERS if m in names), None)
                if member is None or archive.getinfo(member).file_size > HEAD_BYTES:
                    return None
                spec = json.loads(archive.read(member)).get("eval")
        elif path.suffix.lower() == ".json":
            with path.open("rb") as fh:
                head = fh.read(HEAD_BYTES)
            if INSPECT_JSON_HEAD.match(head) is None:
                return None
            text = head.decode("utf-8", errors="replace")
            if (found := EVAL_KEY.search(text)) is None:
                return None
            spec, _ = json.JSONDecoder().raw_decode(text, found.end())
        else:
            return None
    except (OSError, ValueError, zipfile.BadZipFile, AttributeError, NotImplementedError):
        return None
    return spec if isinstance(spec, dict) else None
