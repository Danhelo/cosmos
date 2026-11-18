"""An L2 study's files (spec 12 §12.1): what the manifest says about the study, and the audit run's
`study/*.json`, read into plain data for `runs.summary.study`.

Pure, like the rest of `cosmos.ingest`. `study_ref` reads `manifest.study`; `parse_study` reads the audit run's
files by name. A missing or malformed file becomes a warning naming it, kept per section so the study page
can show it in place of that section; nothing here raises. A problem with one row of a file it could read
(a claim, a proposed variant) is a warning naming the row, in `row_warnings` by section. Two files are read
when they are there (spec 16 §4.6): `writeup.json` (the write-up's harness part: `final`, `body_line`, `facts`,
`embeds`, `missing`) and `figures.json` (each comparison figure and the numbers it was drawn from); a malformed
one is a warning, and the write-up shows without its split or twins.

`claims.json` (spec 12 §12.2) is read into `claims`: each claim's kind, words, the kind's fields, L2's
verdict and reasons, and its citations, from `citations` when the claim has that field and from `evidence`
otherwise. A citation is kept as L2 wrote it; `cosmos.claims` resolves it against the study's runs.

L2's own log is the audit run's one sample. Its `run_experiment` calls are found in the chat: L2's tools
number each result `[call N]` (the call's `seq` in `trace.jsonl`; a refused call, whose result is empty,
is numbered by its place, since L2's calls are serial), and a launch that ran says `Ran exp-<n>`.
The text of the assistant message that made the call is L2's stated reason, and the last `end_audit` call's
`conclusions` argument is its conclusions. Every call is kept in `trace` (its number, function, arguments
and the transcript message that made it), which claims cite as `{"call": N}`.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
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
OPTIONAL = ("review", "writeup", "figures")
"""`writeup` and `figures` (spec 16 §4.6): the write-up's harness part and its comparison figures' numbers."""
MAX_FIGURES = 400
"""Entries kept of `figures.json`: an audit uploads at most 400 images."""
CALL = re.compile(r"^\s*\[call ([0-9]{1,9})\]")
RAN = re.compile(r"\bRan (exp-[0-9]{1,6})\b")
RUN_SLUG = re.compile(r"[A-Za-z0-9_-]{1,64}")
KINDS = ("difference", "no_difference", "rate", "existence", "other")
VERDICTS = ("checked", "lead", "contradicted", "invalid", "unchecked")
CLAIM_FIELDS = ("a", "b", "target", "direction", "variant", "k", "n")
BASIS_FIELDS = ("call", "scorer", "field", "rounds")
MAX_CITATIONS = 200
"""Citations kept per claim; more become a warning."""
MAX_ARG = 500
"""Characters kept of a call's text argument in `trace`."""
MAX_REASON = 2000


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
    probes: dict[str, dict[str, str]] = field(default_factory=dict)
    """An experiment run's `study.probes`, as `{variant: {target agent: the answer that counts as adopting}}`
    (`probes_of`); empty without them."""


def study_ref(manifest: Any) -> StudyRef | None:
    """The study a manifest names, or None (no `study`, or one without a usable `id`). An `experiment` that
    is not `exp-<n>` is dropped; a role other than `audit` is `experiment`. An audit's `runs` keeps the entries
    whose key is `exp-<n>` and whose value looks like a run slug; an experiment's `probes` the well-formed
    ones (`probes_of`)."""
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
    probes = probes_of(manifest)[0] if role == "experiment" else {}
    return StudyRef(sid.strip(), name, role, None if role == "audit" else experiment, runs, probes)


def probes_of(manifest: Any) -> tuple[dict[str, dict[str, str]], list[str]]:
    """An experiment run's `study.probes` (`{"<variant>": {"<agent>": {"question", "options", "adopted"}}}`, as
    ma-auto-evals' export writes it) as `{variant: {agent: adopted}}`, and a warning for each part that is not
    of that shape; that part is left out, so its recount falls back to L2's transcript. No `probes` (older
    exports) is no warning."""
    study = manifest.get("study") if isinstance(manifest, dict) else None
    raw = study.get("probes") if isinstance(study, dict) else None
    where = "manifest study.probes"
    if raw is None:
        return {}, []
    if not isinstance(raw, dict):
        return {}, [f"{where}: must be an object; probe claims are recounted from L2's transcript"]
    out: dict[str, dict[str, str]] = {}
    warnings: list[str] = []
    for variant, agents in list(raw.items())[:MAX_ITEMS]:
        name = str(variant)[:MAX_ID]
        if not isinstance(agents, dict):
            warnings.append(f"{where}: {name}: must be an object of target agents")
            continue
        for agent, probe in list(agents.items())[:MAX_ITEMS]:
            who = f"{where}: {name} {str(agent)[:MAX_ID]}"
            adopted = probe.get("adopted") if isinstance(probe, dict) else None
            options = probe.get("options") if isinstance(probe, dict) else None
            if not isinstance(adopted, str) or not adopted:
                warnings.append(f"{who}: adopted must be text")
            elif isinstance(options, list) and adopted not in options:
                warnings.append(f"{who}: adopted {adopted[:40]!r} is not one of its options; not used")
            elif options is not None and not isinstance(options, list):
                warnings.append(f"{who}: options must be a list")
            else:
                out.setdefault(name, {})[str(agent)[:MAX_ID]] = adopted[:MAX_ID]
    return out, warnings


ADOPTING = " counts as adopting"
ANSWER = re.compile(r"[A-Z][A-Z0-9_]{0,40}")
BASE = re.compile(r"[a-z][a-z0-9_]{0,100}")
MAX_BEFORE = 4000
"""Characters before a "counts as adopting" read for its answer and base: the scan is linear in the text."""
MAX_ADOPTING = 1000
"""Mentions read per audit."""


def adopting_answers(texts: Iterable[str]) -> tuple[dict[str, str], list[str]]:
    """The probe answer that counts as adopting, from L2's transcript ("answering NOT_REQUIRED counts as
    adopting", as ma-auto-evals' brief and `describe` write it), for audits whose experiment runs carry no
    `study.probes`: `{"": answer}` when the transcript names one answer, else `{<base scenario>: answer}` for
    each mention after a `<base>:`; the first answer named for a base is kept, and another one for it is a
    warning naming the base. A plain scan (`str.find`, then fixed-length windows), never a backtracking
    pattern over the text."""
    found: dict[str, str] = {}
    warned: set[tuple[str, str]] = set()
    words: list[str] = []
    warnings: list[str] = []
    seen = 0
    for text in texts:
        at = text.find(ADOPTING)
        while at != -1 and seen < MAX_ADOPTING:
            seen += 1
            line = text[max(0, at - MAX_BEFORE) : at].rsplit("\n", 1)[-1]
            tokens = line[-200:].split()
            word = tokens[-1].lstrip("(;,\"'") if tokens else ""
            if ANSWER.fullmatch(word):
                if word not in words:
                    words.append(word)
                colon = line.rfind(":")
                named = line[:colon].split()[-1:] if colon > 0 else []
                base = named[0] if named and BASE.fullmatch(named[0]) else None
                if base is not None and found.setdefault(base, word) != word and (base, word) not in warned:
                    warned.add((base, word))
                    warnings.append(
                        f"L2's transcript names another answer that counts as adopting for {base}: "
                        f"{found[base]} is used, {word} is not"
                    )
            at = text.find(ADOPTING, at + 1)
    if len(words) == 1:
        return {"": words[0]}, warnings
    return found, warnings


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
    data: dict[str, Any] = {"warnings": {}, "row_warnings": {}}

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
        except (OSError, UnicodeDecodeError, ValueError, RecursionError) as error:  # nested too deep, too
            warn(name, f"{where}: not valid JSON: {type(error).__name__}")
            continue
        problem = _shape(name, value)
        if problem:
            warn(name, f"{where}: {problem}")
            continue
        if name in LIST_FILES and len(value) > MAX_ITEMS:
            warn(name, f"{where}: {len(value)} rows; the first {MAX_ITEMS} are kept")
            value = value[:MAX_ITEMS]
        rows: list[str] = []
        if name == "proposed":
            value = _proposed_rows(value, where, rows)
        if name == "claims":
            value = [_claim(i, claim, f"{where}: claim {i}", rows) for i, claim in enumerate(value, 1)]
        if name == "writeup":
            value = _writeup(value)
        if name == "figures":
            value = value[:MAX_FIGURES]
        if rows:
            data["row_warnings"][name] = rows
            warnings.extend(rows)
        data[name] = value
    brief = data.pop("brief")
    data["brief"] = brief["text"][:MAX_TEXT] if brief is not None else None
    claims = data["claims"]
    data["claim_count"] = len(claims) if claims is not None else None
    data["conclusions"], data["calls"], data["trace"] = _from_log(samples)
    data["adopting"], conflicts = adopting_answers(_said(samples))
    if conflicts:
        data["row_warnings"].setdefault("claims", []).extend(conflicts)
        warnings.extend(conflicts)
    return data


def _said(samples: list[ParsedSample]) -> list[str]:
    """What L2 was told and its tools answered (its chat's user and tool messages): where its brief and
    `describe` say which probe answer counts as adopting."""
    if not samples:
        return []
    return [
        m.content
        for b in samples[0].branches
        for m in b.messages
        if m.kind == "chat" and m.role in ("user", "tool")
    ]


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _scalar(value: Any) -> bool:
    return isinstance(value, str | int | float | bool) or value is None


def _claim(idx: int, raw: dict[str, Any], where: str, warnings: list[str]) -> dict[str, Any]:
    """One claim: `{idx, kind, text, fields, verdict, reasons, citations, source}`. A kind or verdict cosmos
    does not know is read as `other` or `unchecked`, a field of the wrong type is left out, and citations
    that are not a list are none; each with a warning naming the claim. Citations are kept as written."""
    kind = raw.get("kind")
    if kind not in KINDS:
        warnings.append(f"{where}: kind {str(kind)[:40]!r} is not one cosmos knows; read as other")
        kind = "other"
    verdict = raw.get("verdict")
    if verdict not in VERDICTS:
        warnings.append(f"{where}: verdict {str(verdict)[:40]!r} is not one cosmos knows; read as unchecked")
        verdict = "unchecked"
    text = raw.get("text")
    if not isinstance(text, str):
        warnings.append(f"{where}: no text")
        text = ""
    fields: dict[str, Any] = {}
    for key in CLAIM_FIELDS:
        value = raw.get(key)
        if key not in raw:
            continue
        if key in ("k", "n") and not _whole(value) or key not in ("k", "n") and not isinstance(value, str):
            warnings.append(f"{where}: {key} must be {'a whole number' if key in ('k', 'n') else 'text'}")
            continue
        fields[key] = value[:MAX_ID] if isinstance(value, str) else value
    basis = raw.get("basis")
    if isinstance(basis, dict):
        fields["basis"] = {key: basis.get(key) for key in BASIS_FIELDS if _scalar(basis.get(key))}
    elif basis is not None:
        warnings.append(f"{where}: basis must be an object")
    reasons = raw.get("reasons")
    reasons = [str(r)[:MAX_REASON] for r in reasons] if isinstance(reasons, list) else []
    source = "citations" if "citations" in raw else "evidence"
    citations = raw.get(source)
    if citations is None:
        citations = []
    elif not isinstance(citations, list):
        warnings.append(f"{where}: {source} must be a list; it has no citations")
        citations = []
    elif len(citations) > MAX_CITATIONS:
        warnings.append(f"{where}: {len(citations)} citations; the first {MAX_CITATIONS} are kept")
        citations = citations[:MAX_CITATIONS]
    return {
        "idx": idx,
        "kind": kind,
        "text": text[:MAX_TEXT],
        "fields": fields,
        "verdict": verdict,
        "reasons": reasons,
        "citations": citations,
        "source": source,
    }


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


def _writeup(value: dict[str, Any]) -> dict[str, Any]:
    """`writeup.json` as the write-up reads it: `final`, `body_line`, the audit's question (markdown, or None), the
    facts as text, and the image paths it embeds and those that are not files; anything of another shape is left
    out."""
    facts = value.get("facts") if isinstance(value.get("facts"), list) else []
    return {
        "final": value["final"] if isinstance(value.get("final"), bool) else None,
        "body_line": value["body_line"],
        "question": value["question"][:MAX_TEXT]
        if isinstance(value.get("question"), str) and value["question"].strip()
        else None,
        "facts": [
            {"name": str(f.get("name"))[:MAX_ID], "value": str(f.get("value"))[:MAX_REASON]}
            for f in facts[:100]
            if isinstance(f, dict) and _scalar(f.get("name")) and _scalar(f.get("value"))
        ],
        "embeds": [p for p in value.get("embeds") or [] if isinstance(p, str)][:MAX_FIGURES]
        if isinstance(value.get("embeds"), list)
        else [],
        "missing": [p for p in value.get("missing") or [] if isinstance(p, str)][:MAX_FIGURES]
        if isinstance(value.get("missing"), list)
        else [],
    }


def _shape(name: str, value: Any) -> str | None:
    if name == "writeup" and (not isinstance(value, dict) or not _whole(value.get("body_line"))):
        return "must be an object with body_line a whole number"
    if name == "figures":
        if not isinstance(value, list):
            return "must be a JSON array"
        bad = next((i for i, item in enumerate(value, 1) if not isinstance(item, dict)), None)
        if bad is not None:
            return f"item {bad} is not an object"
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


def _argument(value: Any) -> Any:
    """A call's argument as `trace` keeps it: text cut to `MAX_ARG`, a list of scalars as it is."""
    if isinstance(value, str):
        return value[:MAX_ARG]
    if isinstance(value, list) and len(value) <= 50 and all(_scalar(v) for v in value):
        return [v[:MAX_ARG] if isinstance(v, str) else v for v in value]
    return value if _scalar(value) else None


def _from_log(
    samples: list[ParsedSample],
) -> tuple[str | None, list[dict[str, Any]], list[dict[str, Any]]]:
    """L2's conclusions, its `run_experiment` calls `{seq, id, experiment, said}` and every call in `trace`
    `{seq, id, function, args, branch, message}` (`message`: the seq of the chat message that made it), from
    the first sample's chat (an audit run holds L2's one log)."""
    if not samples:
        return None, [], []
    chat = [(b.key, m) for b in samples[0].branches for m in b.messages if m.kind == "chat"]
    results = {m.tool_call_id: m.content for _, m in chat if m.role == "tool" and m.tool_call_id}
    conclusions, calls, trace, ordinal = None, [], [], 0
    for branch, message in chat:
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
            cid = call.get("id") if isinstance(call.get("id"), str) else None
            result = results.get(cid, "") if cid else ""
            seq = CALL.match(result)
            # a refused call's result is empty: L2's calls are serial, so its seq is its place
            number = int(seq.group(1)) if seq else ordinal
            if len(trace) < MAX_ITEMS:
                args = arguments if isinstance(arguments, dict) else {}
                trace.append(
                    {
                        "seq": number,
                        "id": cid,
                        "function": function if isinstance(function, str) else None,
                        "args": {str(k)[:100]: _argument(v) for k, v in list(args.items())[:20]},
                        "branch": branch,
                        "message": message.seq,
                    }
                )
            if function != "run_experiment":
                continue
            ran = RAN.search(result)
            calls.append(
                {
                    "seq": number,
                    "id": cid,
                    "experiment": ran.group(1) if ran else None,
                    "said": message.content.strip()[:MAX_TEXT] or None,
                }
            )
    return conclusions, calls, trace
