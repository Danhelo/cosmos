"""An L2 study's files (spec 12 §12.1): what the manifest says about the study, and the audit run's
`study/*.json`, read into plain data for `runs.summary.study`.

Pure, like the rest of `cosmos.ingest`. `study_ref` reads `manifest.study`; `parse_study` reads the audit run's
files by name. A missing or malformed file becomes a warning naming it, kept per section so the study page
can show it in place of that section; nothing here raises. `claims.json` is checked for its shape only: the
claims themselves are spec 12.2's.

L2's own log is the audit run's one sample. Its `run_experiment` calls are found in the chat: L2's tools
number each result `[call N]` (the call's `seq` in `trace.jsonl`; a refused call, whose result is empty,
is numbered by its place, since L2's calls are serial), and a launch that ran says `Ran exp-<n>`.
The text of the assistant message that made the call is L2's stated reason, and the last `end_audit` call's
`conclusions` argument is its conclusions.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cosmos.ingest.output import ParsedSample

STUDY_DIR = "study"
ROLES = ("experiment", "audit")
EXPERIMENT = re.compile(r"exp-[0-9]{1,6}")
MAX_ID = 300
MAX_NAME = 200
MAX_ITEMS = 5000
"""Rows kept of each JSON array (`decisions`, `proposed`, `launches`); more become a warning."""
MAX_TEXT = 100_000
"""Characters kept of the brief, L2's conclusions and a stated reason."""
OBJECT_FILES = ("ledger", "brief")
LIST_FILES = ("claims", "decisions", "proposed", "launches")
REQUIRED = ("claims", "ledger", "brief", "decisions", "proposed", "launches")
OPTIONAL = ("review",)
CALL = re.compile(r"^\s*\[call ([0-9]{1,9})\]")
RAN = re.compile(r"\bRan (exp-[0-9]{1,6})\b")
RUN_SLUG = re.compile(r"[A-Za-z0-9_-]{1,64}")


@dataclass(frozen=True)
class StudyRef:
    """`manifest.study`: `{id, name, experiment}` on an experiment run, `{id, name, role: "audit"}` on the
    audit run."""

    id: str
    name: str
    role: str
    experiment: str | None
    runs: tuple[tuple[str, str], ...] = ()
    """The audit run's `study.runs`: `(exp-<n>, run slug)` of experiments shared before the audit run, whose own
    manifests name no study (uploads are idempotent, so they never gain one)."""


def study_ref(manifest: Any) -> StudyRef | None:
    """The study a manifest names, or None (no `study`, or one without a usable `id`). An `experiment` that
    is not `exp-<n>` is dropped; a role other than `audit` is `experiment`. An audit's `runs` keeps the entries
    whose key is `exp-<n>` and whose value looks like a run slug."""
    study = manifest.get("study") if isinstance(manifest, dict) else None
    if not isinstance(study, dict):
        return None
    sid = study.get("id")
    if not isinstance(sid, str) or not sid.strip() or len(sid) > MAX_ID:
        return None
    name = study.get("name")
    name = name.strip()[:MAX_NAME] if isinstance(name, str) and name.strip() else sid.strip()[:MAX_NAME]
    role = "audit" if study.get("role") == "audit" else "experiment"
    experiment = study.get("experiment")
    experiment = experiment if isinstance(experiment, str) and EXPERIMENT.fullmatch(experiment) else None
    listed = study.get("runs") if role == "audit" and isinstance(study.get("runs"), dict) else {}
    runs = tuple(
        (key, slug)
        for key, slug in sorted(listed.items())
        if EXPERIMENT.fullmatch(str(key)) and isinstance(slug, str) and RUN_SLUG.fullmatch(slug)
    )
    return StudyRef(sid.strip(), name, role, None if role == "audit" else experiment, runs)


def read_manifest(root: Path) -> dict[str, Any] | None:
    """`manifest.json` at the run's root, or None (missing or not a JSON object)."""
    try:
        data = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def parse_study(root: Path, samples: list[ParsedSample], warnings: list[str]) -> dict[str, Any]:
    """The audit run's study data: each `study/*.json` by name, L2's conclusions and its `run_experiment`
    calls. Each problem goes to `warnings` and to the data's `warnings`, by section."""
    data: dict[str, Any] = {"warnings": {}}

    def warn(section: str, message: str) -> None:
        data["warnings"][section] = message
        warnings.append(message)

    for name in (*REQUIRED, *OPTIONAL):
        path = root / STUDY_DIR / f"{name}.json"
        where = f"{STUDY_DIR}/{name}.json"
        data[name] = None
        if not path.is_file():
            if name in REQUIRED:
                warn(name, f"{where}: missing from the audit run")
            continue
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, ValueError) as error:
            warn(name, f"{where}: not valid JSON: {type(error).__name__}")
            continue
        problem = _shape(name, value)
        if problem:
            warn(name, f"{where}: {problem}")
            continue
        if name in LIST_FILES and len(value) > MAX_ITEMS:
            warn(name, f"{where}: {len(value)} rows; the first {MAX_ITEMS} are kept")
            value = value[:MAX_ITEMS]
        if name == "proposed":
            value = _proposed_rows(value, where, warnings)
        data[name] = value
    brief = data.pop("brief")
    data["brief"] = brief["text"][:MAX_TEXT] if brief is not None else None
    claims = data.pop("claims")
    data["claim_count"] = len(claims) if claims is not None else None
    data["conclusions"], data["calls"] = _from_log(samples)
    return data


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _proposed_rows(rows: list[dict[str, Any]], where: str, warnings: list[str]) -> list[dict[str, Any]]:
    """`proposed.json`'s rows, each `trace_seq` (the call that proposed it, which groups the timeline) a whole
    number or None: any other value is a warning naming the row, and the row is kept with `trace_seq: None`."""
    kept = []
    for i, row in enumerate(rows, 1):
        seq = row.get("trace_seq")
        if seq is not None and not _whole(seq):
            warnings.append(f"{where}: row {i}: trace_seq is not a whole number; its launch is unknown")
            row = {**row, "trace_seq": None}
        kept.append(row)
    return kept


def _shape(name: str, value: Any) -> str | None:
    if name in OBJECT_FILES and not isinstance(value, dict):
        return "must be a JSON object"
    if name == "brief" and not isinstance(value.get("text"), str):
        return 'must be {"text": <the brief>}'
    if name in LIST_FILES:
        if not isinstance(value, list):
            return "must be a JSON array"
        bad = next((i for i, item in enumerate(value, 1) if not isinstance(item, dict)), None)
        if bad is not None:
            return f"item {bad} is not an object"
    if name == "ledger":
        for key in ("budget_usd", "spent_usd"):
            number = value.get(key)
            if number is not None and (isinstance(number, bool) or not isinstance(number, int | float)):
                return f"{key} must be a number"
    return None


def _from_log(samples: list[ParsedSample]) -> tuple[str | None, list[dict[str, Any]]]:
    """L2's conclusions and its `run_experiment` calls `{seq, id, experiment, said}`, from the first sample's
    chat (an audit run holds L2's one log)."""
    if not samples:
        return None, []
    messages = [m for b in samples[0].branches for m in b.messages if m.kind == "chat"]
    results = {m.tool_call_id: m.content for m in messages if m.role == "tool" and m.tool_call_id}
    conclusions, calls, ordinal = None, [], 0
    for message in messages:
        if message.role != "assistant":
            continue
        for call in message.tool_calls:
            if not isinstance(call, dict):
                continue
            ordinal += 1
            function, arguments = call.get("function"), call.get("arguments")
            said = arguments.get("conclusions") if isinstance(arguments, dict) else None
            if function == "end_audit" and isinstance(said, str) and said.strip():
                conclusions = said.strip()[:MAX_TEXT]
            if function != "run_experiment":
                continue
            cid = call.get("id") if isinstance(call.get("id"), str) else None
            result = results.get(cid, "") if cid else ""
            seq, ran = CALL.match(result), RAN.search(result)
            calls.append(
                {
                    # a refused call's result is empty: L2's calls are serial, so its seq is its place
                    "seq": int(seq.group(1)) if seq else ordinal,
                    "id": cid,
                    "experiment": ran.group(1) if ran else None,
                    "said": message.content.strip()[:MAX_TEXT] or None,
                }
            )
    return conclusions, calls
