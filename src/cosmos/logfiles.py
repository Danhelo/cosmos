"""Recognise Inspect logs and read their eval spec cheaply, without importing Inspect.

Shared by the parser (which `.json` files are logs) and the CLI (a run's commit and frameworks from its
logs). Standard library only, plus the zstd codec `cosmos.scan` installs for zip members.
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path
from typing import Any, BinaryIO

import cosmos.scan  # noqa: F401  (zstd zip members, as in `.eval` logs)

INSPECT_JSON_HEAD = re.compile(rb'^\s*\{\s*"version"\s*:\s*\d+\s*,\s*"status"\s*:')
"""How an Inspect ``.json`` log starts (``EvalLog`` serialised: version, status, eval, ...)."""
EVAL_KEY = re.compile(r'"eval"\s*:\s*')
PLAN_KEY = re.compile(r'\s*,\s*"plan"\s*:\s*')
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
    return (log_head(path) or {}).get("eval")


def log_head(path: Path) -> dict[str, Any] | None:
    """The start of an Inspect log: its ``eval`` spec and its ``plan`` (the solvers it ran; left out of a
    ``.json`` log whose plan does not fit in HEAD_BYTES), or None when the file is not a readable log."""
    if path.suffix.lower() not in (".eval", ".json"):
        return None
    try:
        with path.open("rb") as fh:
            return read_log_head(fh, path.suffix)
    except OSError:
        return None


def read_log_head(fh: BinaryIO, suffix: str) -> dict[str, Any] | None:
    """``log_head`` of an open, seekable log whose name ends in ``suffix``, reading only what it needs: the
    directory and one small member of a ``.eval``, the first HEAD_BYTES of a ``.json``. None when it is not a
    readable log; an error of ``fh`` itself (such as a blob store's) is raised."""
    try:
        if suffix.lower() == ".eval":
            with zipfile.ZipFile(fh) as archive:
                names = set(archive.namelist())
                member = next((m for m in SPEC_MEMBERS if m in names), None)
                if member is None or archive.getinfo(member).file_size > HEAD_BYTES:
                    return None
                found = json.loads(archive.read(member))
                head = {key: found.get(key) for key in ("eval", "plan")} if isinstance(found, dict) else {}
        elif suffix.lower() == ".json":
            start = fh.read(HEAD_BYTES)
            if INSPECT_JSON_HEAD.match(start) is None:
                return None
            head = _json_head(start.decode("utf-8", errors="replace"))
        else:
            return None
    except (ValueError, EOFError, zipfile.BadZipFile, AttributeError, NotImplementedError):
        return None
    return head if isinstance(head.get("eval"), dict) else None


def _json_head(text: str) -> dict[str, Any]:
    """``eval`` and ``plan`` from the start of a ``.json`` log (Inspect writes ``plan`` right after ``eval``)."""
    if (found := EVAL_KEY.search(text)) is None:
        return {}
    decoder = json.JSONDecoder()
    spec, end = decoder.raw_decode(text, found.end())
    head = {"eval": spec}
    if (plan := PLAN_KEY.match(text, end)) is not None:
        try:
            head["plan"], _ = decoder.raw_decode(text, plan.end())
        except ValueError:  # cut off at HEAD_BYTES
            pass
    return head


def solvers(head: dict[str, Any]) -> list[str]:
    """The registry names of the solvers a log ran: its plan's steps and ``eval.solver`` (a solver from
    another package is ``<package>/<name>``, such as ``inspect_swarm/swarm``)."""
    plan = head.get("plan")
    steps = plan.get("steps") if isinstance(plan, dict) else None
    names = (
        [step.get("solver") for step in steps if isinstance(step, dict)] if isinstance(steps, list) else []
    )
    spec = head.get("eval")
    names.append(spec.get("solver") if isinstance(spec, dict) else None)
    return [name for name in names if isinstance(name, str) and name]
