"""Pure parser: Inspect logs and ``experiments.run`` JSON -> plain dataclasses.

No database and no network. Every sample is read the same way (its scores, its chat as ``branch-0``,
the Inspect timelines saved on it, its facets, limit and store keys); the adapters in
``cosmos.ingest.adapters`` then add what the frameworks that wrote it record: Orbit's roster and channel
posts, orbit_audit's branches, interventions and auditor turns, inspect_swarm's members and budgets, any
agent's own conversation. Unknown or malformed shapes become ``warnings``, never exceptions.

A run is an ma-auto-evals run folder (``<scenario>/<condition>/*.eval`` plus results JSON), any folder of
Inspect logs (``.eval`` or ``.json``, nested or flat, eval sets included) or a single log. Outside the
ma-auto-evals layout a sample's scenario is its task and its condition its model (short form), unless
the eval's metadata says otherwise (``metadata.cosmos = {scenario, condition}``).

``.eval`` logs are read one sample at a time, so Inspect's objects for a sample (events, model calls,
attachments) are held only while it is parsed. What is kept of each sample for loading (its messages' text,
timelines, panels) stays in ``ParsedRun`` until the run is loaded, so memory still grows with the run's text.

Inspect timelines saved on a sample (``orbit_audit.timeline`` registers ``auditor``) are kept as a
compact tree whose events are reduced to the fields the web app needs to find them (``_timeline_span``).
"""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

from inspect_ai.log import (
    EvalLog,
    EvalSample,
    read_eval_log,
    read_eval_log_sample,
    read_eval_log_sample_summaries,
)

from cosmos.ingest.adapters import apply_adapters
from cosmos.ingest.adapters.orbit_audit import _lineage, _placed  # noqa: F401 - re-exported for tests
from cosmos.ingest.context import MAX_TIMELINE_NODES, SampleContext, chat_messages, single_branch
from cosmos.ingest.output import (
    ParsedAuditorTurn,
    ParsedBranch,
    ParsedIntervention,
    ParsedMessage,
    ParsedRun,
    ParsedSample,
    as_dict,
    brief,
)
from cosmos.ingest.study import STUDY_DIR, parse_study, probes_of, read_manifest, study_ref
from cosmos.ingest.values import index_agent_values
from cosmos.logfiles import is_inspect_json

__all__ = [
    "ParsedAuditorTurn",
    "ParsedBranch",
    "ParsedIntervention",
    "ParsedMessage",
    "ParsedRun",
    "ParsedSample",
    "cosmos_names",
    "keep_evals_apart",
    "match_results",
    "parse_eval_file",
    "parse_run_dir",
    "parse_sample",
    "read_sample_store",
    "sample_names",
]

DEFAULT_CONDITION = "default"
SKIPPED_TIMELINES = frozenset({"default"})
"""Inspect's own view of the whole transcript, which the Transcript tab already shows."""
INFO_TIMELINE = "info"
ANNOTATED = frozenset({"info", "swarm", "communication"})
"""Event types whose timeline node an adapter may annotate (framework records: Inspect's info events, and
the ``swarm`` and ``communication`` events inspect_swarm writes)."""
SUMMARY_CHARS = 160
INFO_DESCRIPTION = "Info events from sources no adapter reads, in the order they were logged"
MAX_PANEL_BYTES = 256 * 1024
MAX_TASK_ARGS_BYTES = 4 * 1024
MAX_ARGS_LABEL = 80
STORE_ONLY = frozenset({"events", "messages", "attachments", "timelines"})
"""Sample fields `read_sample_store` skips (timelines refer to events, so they go too)."""


# ------------------------------------------------------------------ entry points
def parse_run_dir(path: str | Path) -> ParsedRun:
    """Parse a run: a local folder (every log below it and its results/findings JSON) or one log file."""
    root = Path(path)
    warnings: list[str] = []
    audit = False
    if root.is_file():
        logs, base, rows, findings = [root], root.parent, [], []
    else:
        logs, base = _log_files(root), root
        manifest = read_manifest(root)
        ref = study_ref(manifest)
        audit = ref is not None and ref.role == "audit"
        if ref is not None and not audit:
            warnings.extend(probes_of(manifest)[1])  # what the recount cannot use (spec 12 §12.2)
        # an audit run's study/*.json are read by name (`parse_study`), never as results or findings
        study_files = set((root / STUDY_DIR).rglob("*.json")) if audit else set()
        rows, findings = _read_json_files(root, warnings, skip=set(logs) | study_files)
    samples: list[ParsedSample] = []
    named_by_path = 0
    gridded: list[GridLog] = []
    for log_path in logs:
        relative = log_path.relative_to(base)
        scenario, condition = _layout(relative)
        try:
            parsed, grid = _parse_log(
                log_path, scenario, condition, relative.as_posix(), warnings, results=bool(rows)
            )
        except Exception as error:  # noqa: BLE001 - an unreadable file must not hide the rest of the run
            warnings.append(f"{relative.as_posix()}: could not read log: {type(error).__name__}: {error}")
            continue
        samples.extend(parsed)
        if grid is None:
            named_by_path += 1
        else:
            gridded.append(grid)
    keep_evals_apart(gridded)
    match_results(samples, rows)
    index_agent_values(samples, warnings)
    alone = len(logs) == 1 and not findings and logs[0].parent == base
    layout = run_layout(len(logs), named_by_path, results=bool(rows), alone=alone)
    return ParsedRun(
        samples=samples,
        results_rows=rows,
        findings=findings,
        warnings=warnings,
        layout=layout,
        logs=len(logs),
        study=parse_study(root, samples, warnings) if audit else None,
    )


def parse_eval_file(
    path: str | Path,
    scenario: str | None = None,
    condition: str | None = None,
    *,
    warnings: list[str] | None = None,
    eval_file: str | None = None,
) -> list[ParsedSample]:
    """Parse one log into samples (scenario: its task and condition ``default``, unless given); problems
    are appended to ``warnings``."""
    sink = warnings if warnings is not None else []
    name = eval_file or Path(path).name
    parsed, _ = _parse_log(Path(path), scenario, condition or DEFAULT_CONDITION, name, sink, results=True)
    index_agent_values(parsed, sink)
    return parsed


@dataclass
class GridLog:
    """A log named by its task and model (outside the ma-auto-evals layout), with what tells its eval apart
    from another's: `keep_evals_apart` renames its samples when another eval of the run has its names."""

    samples: list[ParsedSample]
    task: str
    task_args: dict[str, Any]
    model: str
    task_id: str
    """Inspect's id of the eval: a retry (``inspect eval-retry``, an eval set's) keeps it."""
    named: bool
    """``metadata.cosmos`` named its samples: they are left as named."""


def _parse_log(
    path: Path,
    scenario: str | None,
    condition: str | None,
    name: str,
    warnings: list[str],
    *,
    results: bool,
) -> tuple[list[ParsedSample], GridLog | None]:
    """The samples of one log, and how they were named: None when its folders named them (the ma-auto-evals
    layout), else the `GridLog` that `keep_evals_apart` checks.

    ``scenario``/``condition``: from the ``<scenario>/<condition>/`` folders, if any. They name the samples
    when the run has ma-auto-evals ``results`` (no folders: the task and ``default``), or when the scenario
    folder is the task's name (an ma-auto-evals run without its results); any other log is named by its
    task and model (``_grid_names``).
    """
    header, samples = _read_log(path)
    by_path = _named_by_path(header, scenario, results=results)
    if not by_path:
        scenario, condition = _grid_names(header)
    parsed = []
    for sample_id, epoch, read in samples:
        # One odd sample is a warning, not a lost log: reading it is guarded too.
        try:
            sample = read()
        except Exception as error:  # noqa: BLE001
            warnings.append(
                f"{name}: sample {sample_id} epoch {epoch}: could not read it: {type(error).__name__}: {error}"
            )
            continue
        try:
            parsed.append(parse_sample(header, sample, scenario, condition, name, warnings))
        except Exception as error:  # noqa: BLE001
            warnings.append(f"{name}: sample {sample_id} epoch {epoch}: {type(error).__name__}: {error}")
    if by_path:
        return parsed, None
    spec = header.eval
    grid = GridLog(
        parsed, spec.task, dict(spec.task_args or {}), spec.model, spec.task_id, bool(_cosmos_names(header))
    )
    return parsed, grid


SampleReader = tuple[Any, int, Callable[[], EvalSample]]
"""A sample's id and epoch, and how to read it."""


def _read_log(path: Path) -> tuple[EvalLog, list[SampleReader]]:
    """A log's header and its samples, each read when asked for: one at a time from a ``.eval`` (a ``.json``
    log is read whole, and so is a ``.eval`` whose sample summaries cannot be read, such as an unfinished
    one)."""
    if path.suffix.lower() == ".eval":
        header = read_eval_log(str(path), header_only=True)
        try:
            summaries = read_eval_log_sample_summaries(str(path))
        except Exception:  # noqa: BLE001 - Inspect's full read copes with what it can
            summaries = None
        if summaries:
            return header, [
                (
                    s.id,
                    s.epoch,
                    partial(read_eval_log_sample, str(path), s.id, s.epoch, resolve_attachments=True),
                )
                for s in summaries
            ]
    log = read_eval_log(str(path), resolve_attachments=True)
    return log, [(s.id, s.epoch, partial(_itself, s)) for s in log.samples or []]


def _itself(sample: EvalSample) -> EvalSample:
    return sample


def read_sample_store(path: str | Path, sample_id: str, epoch: int) -> dict[str, Any] | None:
    """The Inspect store of one sample of a log, or None when the log has no such sample.

    From a ``.eval`` only that sample's store is read (its messages and events are skipped); a ``.json``
    log is read whole.
    """
    path = Path(path)
    if path.suffix.lower() == ".eval":
        try:
            summaries = read_eval_log_sample_summaries(str(path))
        except Exception:  # noqa: BLE001 - an unfinished log: fall back to the full read below
            summaries = None
        if summaries:
            for summary in summaries:
                if str(summary.id) == sample_id and summary.epoch == epoch:
                    sample = read_eval_log_sample(
                        str(path), summary.id, epoch, exclude_fields=set(STORE_ONLY)
                    )
                    return dict(sample.store or {})
            return None
    log = read_eval_log(str(path))
    found = next((s for s in log.samples or [] if str(s.id) == sample_id and s.epoch == epoch), None)
    return dict(found.store or {}) if found is not None else None


def run_layout(logs: int, named_by_path: int, *, results: bool, alone: bool) -> str:
    """How a run of ``logs`` logs is laid out: ``mae`` (scenario by condition) with ma-auto-evals results or
    when the folders name every log, ``single`` for one log ``alone`` at the top of the folder, else
    ``inspect`` (task by model)."""
    if results or (logs and named_by_path == logs):
        return "mae"
    return "single" if alone else "inspect"


def log_named_by_path(eval_path: str, task: str | None, *, results: bool) -> bool:
    """Whether the ``<scenario>/<condition>/`` folders of the log at ``eval_path`` name its samples, from its
    task alone (what a live run knows of a log)."""
    scenario, _ = _layout(Path(eval_path))
    return results or (scenario is not None and scenario == task)


def sample_names(eval_path: str, header: EvalLog, *, results: bool) -> tuple[str | None, str | None, bool]:
    """``(scenario, condition, by_path)`` of the samples of the log at ``eval_path`` (its path under the run
    folder, with ``/``), as a parse of the run folder names them: ``<scenario>/<condition>/`` folders when
    ``_parse_log`` takes them (``results``: the run has ma-auto-evals results), else the grid names
    (``_grid_names``), which `keep_evals_apart` may still change when another eval of the run shares them. The
    provisional parse of a live sample (``cosmos.ingest.live``) names its sample this way."""
    scenario, condition = _layout(Path(eval_path))
    if _named_by_path(header, scenario, results=results):
        return scenario, condition, True
    scenario, condition = _grid_names(header)
    return scenario, condition, False


def _named_by_path(header: EvalLog, scenario: str | None, *, results: bool) -> bool:
    """Whether a log's ``<scenario>/<condition>/`` folders name its samples (see `_parse_log`)."""
    return results or (scenario is not None and scenario == header.eval.task)


def _grid_names(log: EvalLog) -> tuple[str, str]:
    """(scenario, condition) outside the ma-auto-evals layout: the task and the model's short name, unless
    the eval's ``metadata.cosmos`` names them."""
    named = _cosmos_names(log)
    return named.get("scenario", log.eval.task), named.get("condition", short_model(log.eval.model))


def _cosmos_names(log: EvalLog) -> dict[str, str]:
    """The ``scenario`` and ``condition`` the eval's ``metadata.cosmos`` gives, if any."""
    return cosmos_names(log.eval.metadata)


def cosmos_names(metadata: Any) -> dict[str, str]:
    """The ``scenario`` and ``condition`` an eval's ``metadata`` gives under ``cosmos``, if any."""
    override = as_dict(as_dict(metadata).get("cosmos"))
    return {
        key: value
        for key in ("scenario", "condition")
        if isinstance(value := override.get(key), str) and value
    }


def keep_evals_apart(logs: Sequence[GridLog]) -> None:
    """Give different evals of a run different grid names, so that no sample of one replaces another's
    (samples are one when their scenario, condition, epoch and id are; the later log's win, which is what a
    retry wants). Logs that ``metadata.cosmos`` names are left alone.

    - a model whose short name another model of the run shares keeps its full name (``openai/gpt-4o``);
    - a task run with different arguments is named with them (``arithmetic (level=2)``);
    - an eval still named like another (different ``task_id``: not a retry of it) whose samples it shares,
      such as a second ``inspect eval`` of the same task and model, gets ``<condition> (2)``, ``(3)``, ...
      Shards of one eval (disjoint samples) stay together.
    """
    gridded = [log for log in logs if not log.named]
    models: dict[str, set[str]] = defaultdict(set)
    task_args: dict[str, set[str]] = defaultdict(set)
    for log in gridded:
        models[short_model(log.model)].add(log.model)
        task_args[log.task].add(_args_label(log.task_args))
    cells: dict[tuple[str, str], list[tuple[str, set[tuple[int, str]]]]] = defaultdict(list)
    for log in gridded:
        short = short_model(log.model)
        condition = log.model if len(models[short]) > 1 else short
        label = _args_label(log.task_args)
        scenario = f"{log.task} ({label})" if len(task_args[log.task]) > 1 and label else log.task
        keys = {(s.epoch, s.sample_id) for s in log.samples}
        name, n = condition, 1
        while any(task_id != log.task_id and keys & taken for task_id, taken in cells[(scenario, name)]):
            n += 1
            name = f"{condition} ({n})"
        cells[(scenario, name)].append((log.task_id, keys))
        for sample in log.samples:
            sample.scenario, sample.condition = scenario, name


def _args_label(task_args: dict[str, Any]) -> str:
    """``level=2, mode=hard``: a task's arguments as a scenario's suffix (at most MAX_ARGS_LABEL chars)."""
    label = ", ".join(
        f"{key}={value if isinstance(value, str) else json.dumps(value, default=str)}"
        for key, value in sorted(task_args.items())
    )
    return label if len(label) <= MAX_ARGS_LABEL else f"{label[: MAX_ARGS_LABEL - 1]}…"


def short_model(model: str | None) -> str:
    """``openai/gpt-4o`` -> ``gpt-4o``: the model's own name, without its provider path."""
    return (model or "").rstrip("/").rsplit("/", 1)[-1] or DEFAULT_CONDITION


def match_results(samples: Iterable[ParsedSample], results_rows: Sequence[dict[str, Any]]) -> None:
    """Attach each sample's results row.

    Rows name the log they were measured from (``log``), so a row is matched to a sample of that very
    file first: a stale per-condition file then cannot pair with a newer rerun's log. Otherwise rows
    match by (scenario, condition, epoch), unless the row names another log of this run.
    """
    samples = list(samples)
    logs = {_basename(s.eval_file) for s in samples}
    by_log: dict[tuple[str, Any, Any, Any], dict[str, Any]] = {}
    by_key: dict[tuple[Any, Any, Any], dict[str, Any]] = {}
    for row in results_rows:
        log = _row_log(row)
        if log is not None:
            by_log.setdefault((log, *_row_key(row)), row)
        if log not in logs:
            by_key.setdefault(_row_key(row), row)
    for sample in samples:
        key = (sample.scenario, sample.condition, sample.epoch)
        sample.results = by_log.get((_basename(sample.eval_file), *key)) or by_key.get(key)


# ------------------------------------------------------------------ layout and JSON
def _layout(relative: Path) -> tuple[str | None, str | None]:
    """``(scenario, condition)`` from ``.../<scenario>/<condition>/x.eval``, else ``(None, None)``."""
    folders = relative.parts[:-1]
    if len(folders) >= 2:
        return folders[-2], folders[-1]
    return None, None


def _row_key(row: dict[str, Any]) -> tuple[Any, Any, Any]:
    return row.get("scenario"), row.get("condition"), row.get("epoch")


def _basename(path: str) -> str:
    return path.replace("\\", "/").rsplit("/", 1)[-1]


def _row_log(row: dict[str, Any]) -> str | None:
    """File name of the log a results row was measured from."""
    log = row.get("log")
    return _basename(log) if isinstance(log, str) and log else None


def _log_files(root: Path) -> list[Path]:
    """Every ``.eval`` log below ``root``, and every ``.json`` file that is an Inspect log."""
    logs = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() == ".eval"]
    logs += [p for p in root.rglob("*.json") if p.is_file() and is_inspect_json(p)]
    return sorted(logs)


def _read_json_files(
    root: Path, warnings: list[str], skip: set[Path] | None = None
) -> tuple[list[dict], list[dict]]:
    """Results rows (deduplicated by key and log, per-condition files first) and headline findings.

    ``skip``: files that are logs, not results.
    """
    rows: list[dict[str, Any]] = []
    seen: set[tuple[Any, ...]] = set()
    findings: list[dict[str, Any]] = []
    files = sorted(root.rglob("*.json"), key=lambda p: (p.name == "results.json", p.as_posix()))
    for json_path in files:
        if skip and json_path in skip:
            continue
        relative = json_path.relative_to(root).as_posix()
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
            warnings.append(f"{relative}: invalid JSON: {error}")
            continue
        if _is_findings(data):
            findings.extend(data)
            continue
        if not (isinstance(data, dict) and isinstance(data.get("results"), list)):
            continue
        for row in data["results"]:
            if not isinstance(row, dict) or "scenario" not in row:
                warnings.append(f"{relative}: skipped a results row without a scenario")
                continue
            key = (*_row_key(row), _row_log(row))
            if key not in seen:
                seen.add(key)
                rows.append(row)
    return rows, findings


def _is_findings(data: Any) -> bool:
    return (
        isinstance(data, list)
        and bool(data)
        and all(isinstance(item, dict) and "title" in item and "body" in item for item in data)
    )


# ------------------------------------------------------------------ one sample
def parse_sample(
    log: EvalLog,
    sample: EvalSample,
    scenario: str | None,
    condition: str | None,
    eval_file: str,
    warnings: list[str],
    *,
    provisional: bool = False,
) -> ParsedSample:
    """One sample: the generic Inspect view, then whatever the adapters recognise.

    ``provisional``: the sample is a live one rebuilt from the events received so far
    (``cosmos.ingest.live``), which may have no final store, scores or output yet; the adapters then show
    what the events show (``SampleContext.provisional``)."""
    ctx = SampleContext(
        log,
        sample,
        scenario or log.eval.task,
        condition or DEFAULT_CONDITION,
        eval_file,
        warnings,
        provisional=provisional,
    )
    out = ParsedSample(
        scenario=ctx.scenario,
        condition=ctx.condition,
        epoch=sample.epoch,
        sample_id=str(sample.id),
        task=log.eval.task,
        models=_models(log, sample),
        agents=[],
        error=sample.error.message if sample.error else None,
        scores={
            name: score.model_dump(mode="json", exclude_none=True)
            for name, score in (sample.scores or {}).items()
        },
        branches=[single_branch(sample, chat_messages(sample, 0, None))],
        interventions=[],
        auditor_turns=[],
        eval_file=eval_file,
        facets=facets(log),
        limit=_limit(sample),
        store_keys=sorted(str(key) for key in sample.store or {}),
        provisional=provisional,
    )
    out.adapters = [{"name": a.name, "version": a.version} for a in apply_adapters(ctx, out)]
    start = max((m.seq for m in out.chat_branch.messages), default=-1) + 1
    for seq, message in enumerate(out.agent_messages, start):
        message.seq = seq
    out.panels = [_bounded_panel(ctx, panel) for panel in out.panels]
    out.timelines = _timelines(ctx)
    return out


def facets(log: EvalLog) -> dict[str, Any]:
    """What a sample can be grouped by, from its log's header (``ParsedSample.facets``)."""
    spec = log.eval
    solver = spec.solver or ", ".join(step.solver for step in (log.plan.steps if log.plan else []))
    task_args = json.loads(json.dumps(spec.task_args or {}, default=str))
    if len(json.dumps(task_args)) > MAX_TASK_ARGS_BYTES:
        task_args = {"truncated": True}
    return {
        "task": spec.task,
        "model": spec.model,
        "model_roles": _role_models(spec.model_roles),
        "solver": solver or None,
        "tags": [str(tag) for tag in spec.tags or []],
        "task_args": task_args,
        "eval_set_id": spec.eval_set_id,
        "run_id": spec.run_id,
        "scorers": [scorer.name for scorer in spec.scorers or []],
    }


def _limit(sample: EvalSample) -> dict[str, Any] | None:
    """The limit that stopped the sample, with how much of it was used when Inspect reports that."""
    if sample.limit is None:
        return None
    usage = (sample.model_usage or {}).values()
    used = {
        "token": sample.token_limit_usage or sum(u.total_tokens for u in usage) or None,
        "message": len(sample.messages),
        "turn": sample.turn_count,
        "time": sample.total_time,
        "working": sample.working_time,
        "cost": sum(u.total_cost or 0 for u in usage) or None,
    }.get(sample.limit.type)
    return {
        "type": sample.limit.type,
        "limit": sample.limit.limit,
        "used": used,
        "reason": sample.limit.reason,
    }


def _bounded_panel(ctx: SampleContext, panel: dict[str, Any]) -> dict[str, Any]:
    """A panel whose data is over MAX_PANEL_BYTES keeps the start of its JSON text only, with a warning."""
    text = json.dumps(panel.get("data"), default=str)
    if len(text) <= MAX_PANEL_BYTES:
        return panel
    ctx.warn(f"panel {panel.get('key')!r} has {len(text)} bytes of data; only the start is kept")
    return {**panel, "data": {"truncated": True, "bytes": len(text), "start": text[:4096]}}


def _role_models(roles: dict[str, Any] | None) -> dict[str, str | list[str]]:
    """Each model role's model, or its list of models when the role is bound to several."""
    return {
        role: [c.model for c in config] if isinstance(config, list) else config.model
        for role, config in (roles or {}).items()
    }


def _models(log: EvalLog, sample: EvalSample) -> dict[str, Any]:
    models: dict[str, Any] = {"default": log.eval.model}
    if roles := _role_models(log.eval.model_roles):
        models["roles"] = roles
    if sample.model_usage:
        models["used"] = sorted(sample.model_usage)
    return models


# ------------------------------------------------------------------ timelines
def _timelines(ctx: SampleContext) -> list[dict[str, Any]]:
    """The timelines saved on the sample (but Inspect's ``default``), then those the adapters built from
    their records (Orbit's ``agents``), then the ``info`` timeline when info events from a source no adapter
    reads are in none of them."""
    timelines = []
    for timeline in ctx.sample.timelines or []:
        if timeline.name in SKIPPED_TIMELINES:
            continue
        budget = [MAX_TIMELINE_NODES]
        try:
            root = _timeline_span(timeline.root, ctx.annotators, budget)
        except Exception as error:  # noqa: BLE001 - a view we cannot read is a warning
            ctx.warn(f"could not read timeline {timeline.name!r}: {type(error).__name__}: {error}")
            continue
        if budget[0] < 0:
            ctx.warn(f"timeline {timeline.name!r} has over {MAX_TIMELINE_NODES} nodes; the rest is cut")
        timelines.append({"name": timeline.name, "description": timeline.description, "root": root})
    for built in ctx.timelines:
        name = _free_name(built["name"], {timeline["name"] for timeline in timelines})
        timelines.append({**built, "name": name})
    if (info := _info_timeline(ctx, timelines)) is not None:
        timelines.append(info)
    return timelines


def _info_timeline(ctx: SampleContext, kept: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Info events from sources no adapter reads (a harness's own ``transcript().info()``) that no kept
    timeline holds, in the order they were logged: a plain Inspect log saves no timeline, and Inspect's
    ``default`` one is left out, so without this they would be shown nowhere."""
    shown = {node.get("uuid") for timeline in kept for node in _nodes(timeline["root"])}
    events = [
        event
        for event in ctx.sample.events
        if event.event == "info"
        and getattr(event, "source", None) not in ctx.sources
        and (event.uuid is None or (event.uuid not in shown and event.uuid not in ctx.consumed))
    ]
    if not events:
        return None
    if len(events) > MAX_TIMELINE_NODES:
        ctx.warn(f"{len(events)} info events for the info timeline; only the first {MAX_TIMELINE_NODES} kept")
        events = events[:MAX_TIMELINE_NODES]
    items = [_timeline_event(event, ctx.annotators) for event in events]
    times = [item["at"] for item in items if item["at"]]
    name = _free_name(INFO_TIMELINE, {timeline["name"] for timeline in kept})
    root = {
        "type": "span",
        "id": name,
        "name": name,
        "span_type": None,
        "start": min(times, default=None),
        "end": max(times, default=None),
        "items": items,
    }
    return {"name": name, "description": INFO_DESCRIPTION, "root": root}


def _free_name(name: str, taken: set[str]) -> str:
    """``name``, or ``name-2``, ``name-3``, ... when a timeline already kept has it."""
    found, n = name, 1
    while found in taken:
        n += 1
        found = f"{name}-{n}"
    return found


def _nodes(node: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield node
    for child in (*node.get("items", ()), *node.get("branches", ())):
        yield from _nodes(child)


Annotator = Callable[[Any], dict[str, Any] | None]


def _timeline_span(span: Any, annotators: Sequence[Annotator], budget: list[int]) -> dict[str, Any]:
    """A ``TimelineSpan`` as ``{type: "span", id, name, span_type, start, end, items, branches}``.

    Events become ``{type: "event", event, uuid, at}`` plus what identifies them: for an info event, what
    the adapter that knows its source adds (an orbit_audit record's ``record`` kind, attributed ``branch``,
    ``revision`` and identifying fields); a model call's ``model`` and ``tokens``; a tool call's
    ``function``. Past ``budget`` nodes the rest is left out.
    """
    items: list[dict[str, Any]] = []
    for item in span.content:
        budget[0] -= 1
        if budget[0] < 0:
            break
        if item.type == "span":
            items.append(_timeline_span(item, annotators, budget))
        else:
            items.append(_timeline_event(item.event, annotators))
    node: dict[str, Any] = {
        "type": "span",
        "id": str(span.id),
        "name": str(span.name),
        "span_type": span.span_type,
        "start": _iso(span.start_time) if items else None,
        "end": _iso(span.end_time) if items else None,
        "items": items,
    }
    if span.branches and budget[0] >= 0:
        node["branches"] = [_timeline_span(b, annotators, budget) for b in span.branches]
    return node


def _timeline_event(event: Any, annotators: Sequence[Annotator]) -> dict[str, Any]:
    if isinstance(event, str):  # an event uuid the log could not resolve
        return {"type": "event", "event": None, "uuid": event, "at": None}
    node: dict[str, Any] = {
        "type": "event",
        "event": event.event,
        "uuid": event.uuid,
        "at": event.timestamp.isoformat() if event.timestamp else None,
    }
    if event.event in ANNOTATED:
        for annotate in annotators:
            if (fields := annotate(event)) is not None:
                node.update(fields)
                break
        else:  # a source no adapter knows: kept as a plain event (an info event with its summary)
            if event.event != "info":
                return node
            data = getattr(event, "data", None)
            node["source"] = getattr(event, "source", None)
            node["summary"] = data[:SUMMARY_CHARS] if isinstance(data, str) else brief(data)
    elif event.event == "model":
        node["model"] = event.model
        usage = event.output.usage if event.output else None
        node["tokens"] = usage.total_tokens if usage else None
    elif event.event == "tool":
        node["function"] = event.function
    return node


def _iso(time: Any) -> str | None:
    try:
        return time().isoformat()
    except Exception:  # noqa: BLE001 - a span with no timed content has no start or end
        return None
