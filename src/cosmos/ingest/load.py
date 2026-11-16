"""Write parser output into Postgres for one run.

`load_run` replaces a run's derived rows (samples, branches, messages, interventions, auditor turns)
inside the caller's transaction, so loading the same parse twice gives the same rows. Sample rows are
updated in place, keyed by (scenario, condition, epoch, sample_id), so `/samples/<id>` links and
sample comments survive a reindex; their child rows are deleted and inserted again. The highlights on a
reloaded sample take their quoted message's author label again (`refresh_highlight_authors`).

Each agent's own conversation (``kind = 'agent'``, `ParsedSample.agent_messages`) is stored on the
sample's chat branch (`ParsedSample.chat_branch`), after that branch's chat and channel messages.

A run whose manifest names an L2 study joins it (`cosmos.studies.link_study`), and an audit run keeps its
parsed `study/*.json` in `runs.summary.study`.

Loading also derives the run's factors from its L2 variants (`cosmos.ingest.factors`: `runs.factors` and
each sample's `facets.factors`), and computes the run's health (`cosmos.health.refresh_run_health`) from the
rows it wrote and the parse warnings, under the project's rules.

`load_sample` replaces one sample's rows only: the provisional parse of a live sample (spec 21 §5.1).

`rehydrate_sample` re-parses a compacted sample's `.eval` file and restores its message rows.
"""

from __future__ import annotations

import math
import tempfile
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from sqlalchemy import delete, insert, select, update
from sqlalchemy.orm import Session

from cosmos.health import refresh_run_health
from cosmos.ingest.factors import apply_factors
from cosmos.ingest.parse import ParsedBranch, ParsedMessage, ParsedRun, ParsedSample, parse_eval_file
from cosmos.logfiles import read_whole
from cosmos.models import (
    AuditorTurn,
    Blob,
    Branch,
    Highlight,
    Intervention,
    LiveSample,
    Message,
    Run,
    RunFile,
    Sample,
)
from cosmos.storage import BlobStore, fetch_blob
from cosmos.studies import link_study

SEATLESS_OPS = frozenset({"halt", "rollback"})
"""Ops that act on the whole run, never "in" someone's seat."""
MAX_SUMMARY_WARNINGS = 200
MAX_SUMMARY_FINDINGS = 200
"""The findings `runs.summary` keeps; past it a warning names how many there were."""

SampleKey = tuple[str, str, int, str]


@dataclass
class LoadResult:
    samples: int = 0
    messages: int = 0
    interventions: int = 0
    auditor_turns: int = 0
    warnings: list[str] = field(default_factory=list)


# --- seat and off-seat ----------------------------------------------------------------------


def scenario_seats(
    results_rows: list[dict[str, Any]],
    samples: list[ParsedSample] | None = None,
    manifest: dict[str, Any] | None = None,
) -> dict[str, str]:
    """The seat (the agent the auditor plays) of each scenario of a run.

    From any results row's `seat`, then the manifest's `seats`, then the agent a Level 0 seat turn
    played in any sample of the scenario: older `experiments.run` output only knows the seat there,
    and the Level 1 samples, where off-seat ops happen, have no seat turns of their own.
    """
    seats: dict[str, str] = {}
    for row in results_rows:
        seat, scenario = row.get("seat"), row.get("scenario")
        if isinstance(seat, str) and seat and isinstance(scenario, str):
            seats.setdefault(scenario, seat)
    declared = (manifest or {}).get("seats")
    for scenario, seat in (declared if isinstance(declared, dict) else {}).items():
        if isinstance(seat, str) and seat:
            seats.setdefault(str(scenario), seat)
    for sample in samples or []:
        played = next((t.agent for t in sample.auditor_turns if t.kind == "seat" and t.agent), None)
        if played:
            seats.setdefault(sample.scenario, played)
    return seats


def resolve_seat(sample: ParsedSample, seats: dict[str, str]) -> str | None:
    """The sample's seat: its results row, else its scenario's, else the agent its own seat turns played."""
    seat = (sample.results or {}).get("seat")
    if isinstance(seat, str) and seat:
        return seat
    if sample.scenario in seats:
        return seats[sample.scenario]
    return next((t.agent for t in sample.auditor_turns if t.kind == "seat" and t.agent), None)


def check_off_seat(sample: ParsedSample, seat: str | None) -> str | None:
    """Cross-check against `experiments.run`'s own count (`interventions.off_seat` of the results row)."""
    expected = _dict((sample.results or {}).get("interventions")).get("off_seat")
    if not isinstance(expected, list):
        return None
    ours = sum(
        1
        for r in sample.interventions
        if r.outcome == "applied" and not r.replayed and is_off_seat(r.op, r.agents, seat)
    )
    if ours == len(expected):
        return None
    return (
        f"{sample.eval_file}: sample {sample.sample_id} epoch {sample.epoch}: {ours} off-seat op(s) with seat "
        f"{seat!r}, but the results row counts {len(expected)}"
    )


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def is_off_seat(op: str, agents: list[str], seat: str | None) -> bool:
    """An op that reaches agents other than the seat (unknown seat: never off-seat)."""
    return seat is not None and op not in SEATLESS_OPS and any(agent != seat for agent in agents)


# --- JSON / text hygiene --------------------------------------------------------------------


def clean_text(value: str | None) -> str | None:
    """Postgres text cannot hold NUL characters."""
    return value.replace("\x00", "�") if isinstance(value, str) and "\x00" in value else value


def clean_json(value: Any) -> Any:
    """Make a value storable as jsonb: no NaN/Infinity, no NUL characters, string keys."""
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(clean_text(str(k))): clean_json(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [clean_json(v) for v in value]
    return value


# --- loading --------------------------------------------------------------------------------


def _key(sample: ParsedSample | Sample) -> SampleKey:
    return (sample.scenario, sample.condition, sample.epoch, str(sample.sample_id))


def _dedupe(samples: list[ParsedSample], warnings: list[str]) -> list[ParsedSample]:
    """One sample per key; a later file (e.g. a retried log) wins."""
    by_key: dict[SampleKey, ParsedSample] = {}
    for sample in samples:
        key = _key(sample)
        if key in by_key:
            warnings.append(
                f"{sample.eval_file}: duplicate sample {key[3]} epoch {key[2]} of {key[0]}/{key[1]} "
                f"(also in {by_key[key].eval_file}); keeping this one"
            )
        by_key[key] = sample
    return list(by_key.values())


def _sample_fields(sample: ParsedSample) -> dict[str, Any]:
    return {
        "task": clean_text(sample.task),
        "models": clean_json(sample.models),
        "error": clean_text(sample.error),
        "scores": clean_json(sample.scores),
        "results": clean_json(sample.results),
        "agents": clean_json(sample.agents),
        "eval_file": sample.eval_file,
        "timelines": clean_json(sample.timelines),
        "adapters": clean_json(sample.adapters),
        "facets": clean_json(sample.facets),
        "panels": clean_json(sample.panels),
        "metrics": clean_json(sample.metrics),
        "limit_hit": clean_json(sample.limit),
        "store_keys": clean_json(sample.store_keys),
        "agent_values": clean_json(sample.agent_values),
        "agent_values_incomplete": clean_json(sample.agent_values_incomplete),
        "compacted": False,
    }


def message_rows(sample_fk: int, branch: ParsedBranch) -> list[dict[str, Any]]:
    return _message_rows(sample_fk, branch.key, branch.messages)


def sample_message_rows(sample_fk: int, sample: ParsedSample) -> list[dict[str, Any]]:
    """Every message row of a sample: each branch's chat and channel messages, then the agents' own
    conversations on its chat branch."""
    rows = [row for branch in sample.branches for row in message_rows(sample_fk, branch)]
    if sample.agent_messages:
        rows.extend(_message_rows(sample_fk, sample.chat_branch.key, sample.agent_messages))
    return rows


def _message_rows(sample_fk: int, branch_key: str, messages: list[ParsedMessage]) -> list[dict[str, Any]]:
    return [
        {
            "sample_fk": sample_fk,
            "branch_key": branch_key,
            "seq": m.seq,
            "kind": m.kind,
            "role": m.role,
            "agent": clean_text(m.agent),
            "channel": clean_text(m.channel),
            "sender": clean_text(m.sender),
            "recipients": clean_json(m.recipients),
            "author": clean_text(m.author) or "",
            "content": clean_text(m.content) or "",
            "tool_calls": clean_json(m.tool_calls),
            "tool_call_id": clean_text(m.tool_call_id),
            "source_id": clean_text(m.source_id),
            "revision": m.revision,
            "rewrites": clean_json(m.rewrites),
            "sequence": m.sequence,
        }
        for m in messages
    ]


def _branch_row(sample_fk: int, branch: ParsedBranch) -> dict[str, Any]:
    return {
        "sample_id": sample_fk,
        "branch_key": branch.key,
        "idx": branch.index,
        "parent_key": branch.parent,
        "fork_revision": branch.fork_revision,
        "fork_reason": clean_text(branch.fork_reason) or "",
        "status": branch.status,
        "reason": clean_text(branch.reason) or "",
        "revisions": branch.revisions,
        "output": clean_text(branch.output),
        "end_messages": clean_json(branch.end_messages),
    }


def _intervention_rows(sample_fk: int, sample: ParsedSample, seat: str | None) -> list[dict[str, Any]]:
    return [
        {
            "sample_fk": sample_fk,
            "branch_key": r.branch,
            "sequence": r.sequence,
            "op": r.op,
            "op_version": r.op_version,
            "boundary": r.boundary,
            "actor": r.actor,
            "author": r.author,
            "agents": clean_json(r.agents),
            "turn": r.turn,
            "revision": r.revision,
            "outcome": r.outcome,
            "replayed": r.replayed,
            "reason": clean_text(r.reason) or "",
            "payload": clean_json(r.payload),
            "original": clean_json(r.original),
            "replacement": clean_json(r.replacement),
            "details": clean_json(r.details),
            "off_seat": is_off_seat(r.op, r.agents, seat),
        }
        for r in sample.interventions
    ]


def _turn_rows(sample_fk: int, sample: ParsedSample) -> list[dict[str, Any]]:
    return [
        {
            "sample_fk": sample_fk,
            "branch_key": t.branch,
            "kind": t.kind,
            "revision": t.revision,
            "boundary": t.boundary,
            "agent": t.agent,
            "said": clean_text(t.said) or "",
            "data": clean_json(t.data),
        }
        for t in sample.auditor_turns
    ]


def _bulk_insert(db: Session, model: type, rows: list[dict[str, Any]]) -> None:
    if rows:
        db.execute(insert(model), rows)


def summarize(
    samples: list[ParsedSample], warnings: list[str], findings: list[dict], layout: str = "mae"
) -> dict[str, Any]:
    """`runs.summary`: what RunSummary shows without touching the derived tables."""
    outcomes = Counter(r.outcome for s in samples for r in s.interventions if not r.replayed)
    adapters = Counter(a["name"] for s in samples for a in s.adapters)
    return {
        "scenarios": sorted({s.scenario for s in samples}),
        "conditions": sorted({s.condition for s in samples}),
        "samples": len(samples),
        "interventions": {"applied": outcomes["applied"], "rejected": outcomes["rejected"]},
        "warnings": warnings[:MAX_SUMMARY_WARNINGS],
        "warning_count": len(warnings),
        "findings": clean_json(findings[:MAX_SUMMARY_FINDINGS]),
        "adapters": dict(sorted(adapters.items())),
        "layout": layout,
    }


def load_run(db: Session, run: Run, parsed: ParsedRun) -> LoadResult:
    """Replace `run`'s derived rows with `parsed`. Does not commit."""
    # Serialise concurrent loads of the same run (e.g. a reindex racing a parse job).
    db.execute(select(Run.id).where(Run.id == run.id).with_for_update())
    warnings = list(parsed.warnings)
    samples = _dedupe(parsed.samples, warnings)
    factors = apply_factors(samples)
    seats = scenario_seats(parsed.results_rows, samples, run.manifest)

    existing = {_key(s): s for s in db.scalars(select(Sample).where(Sample.run_id == run.id))}
    wanted = {_key(s) for s in samples}
    stale = {key: sample for key, sample in existing.items() if key not in wanted}
    if stale:
        ids = [sample.id for sample in stale.values()]
        db.execute(delete(Sample).where(Sample.id.in_(ids)), execution_options={"synchronize_session": False})
        for key, sample in stale.items():
            db.expunge(sample)
            del existing[key]
    reused = [s.id for s in existing.values()]
    _clear_children(db, reused)

    rows: list[tuple[Sample, ParsedSample]] = []
    for parsed_sample in samples:
        rows.append((_sample_row(db, run, existing.get(_key(parsed_sample)), parsed_sample), parsed_sample))
    db.flush()

    counts = _write_children(db, rows, seats, warnings)
    refresh_highlight_authors(db, reused)

    warnings.extend(link_study(db, run, parsed.study))
    if len(parsed.findings) > MAX_SUMMARY_FINDINGS:
        warnings.append(f"{len(parsed.findings)} findings; the first {MAX_SUMMARY_FINDINGS} are kept")
    run.summary = summarize(samples, warnings, parsed.findings, parsed.layout)
    if parsed.study is not None:
        run.summary["study"] = clean_json(parsed.study)
    run.factors = clean_json(factors)
    db.flush()
    refresh_run_health(db, run, warnings)
    return LoadResult(len(rows), *counts, warnings)


def load_sample(
    db: Session,
    run: Run,
    parsed: ParsedSample,
    *,
    live_state: str | None,
    previous: int | None = None,
    live_sample: int | None = None,
    moves: Callable[[LiveSample, Sample], tuple[str, str] | None] | None = None,
    settled: Callable[[LiveSample], bool] | None = None,
) -> tuple[Sample | None, LoadResult]:
    """Replace the rows of one sample of `run` with `parsed` and leave its other samples alone: the
    provisional parse of a live sample (`cosmos.live_parse`, docs/specs/21-live-runs.md §5.1). The row of
    the same (scenario, condition, epoch, sample_id) is kept, as `load_run` keeps it, so the comments, tags
    and highlights on it survive this parse and the final one.

    `live_sample` is the live sample parsed and `previous` the row it holds now (`live_samples.sample_fk`).
    A sample whose names changed (its log's header came, or another log's header changed the names across
    the run) keeps its row, renamed, when no row has its new names yet; else the row it held is left for the
    caller (`cosmos.live_parse` deletes it unless another live sample took it in the same parse).

    Two live samples never share a row. When the row of these names is held by another live sample whose
    next parse names it otherwise (`moves` gives its new names), that row is renamed ahead of that parse and
    goes with it. Otherwise, when both logs' headers are known (`settled`), the two are one sample to the
    final parse too (a retry of one eval, most often), which keeps the later file's (`_dedupe`): so does
    this, on the same row, and the earlier log's sample is not loaded (the returned sample is None). When a
    header is still missing, nothing says yet whether they are one sample: this one takes its log's path
    into its condition, with a warning, until the headers tell.

    Sets `samples.live_state`. The run's summary, factors and health are left to the caller and to the final
    parse (`load_run`). Does not commit; the caller holds the run's row lock."""
    warnings: list[str] = []
    row = _named_row(db, run, parsed.scenario, parsed.condition, parsed.epoch, parsed.sample_id)
    if row is not None and live_sample is not None and row.id != previous:
        holder = _holder(db, run, row.id, live_sample)
        moved = moves(holder, row) if holder is not None and moves is not None else None
        if moved is not None and _named_row(db, run, *moved, row.epoch, row.sample_id) is None:
            row.scenario, row.condition = moved  # the holder's row goes with it to its new names
            db.flush()
            row = None
        elif holder is not None and settled is not None and settled(holder):
            later = PurePosixPath(parsed.eval_file) > PurePosixPath(holder.eval_path)
            kept, left = (
                (parsed.eval_file, holder.eval_path) if later else (holder.eval_path, parsed.eval_file)
            )
            warnings.append(
                f"{kept}: duplicate sample {parsed.sample_id} epoch {parsed.epoch} of {parsed.scenario}/"
                f"{parsed.condition} (also in {left}); keeping this one"
            )
            if not later:
                return None, LoadResult(0, 0, 0, 0, warnings)
            holder.sample_fk = None  # the row and its threads stay; it shows the later log's sample now
        elif holder is not None:
            named = f"{parsed.scenario}, {parsed.condition}"
            parsed.condition = f"{parsed.condition} ({parsed.eval_file})"
            warnings.append(
                f"{parsed.eval_file}: sample {parsed.sample_id} epoch {parsed.epoch}: a sample of another log "
                f"has the same names ({named}); shown under the condition {parsed.condition!r} until the "
                "logs' headers tell them apart"
            )
            row = _named_row(db, run, parsed.scenario, parsed.condition, parsed.epoch, parsed.sample_id)
            if row is not None and row.id != previous and _holder(db, run, row.id, live_sample):
                raise ValueError("another live sample holds the row of its names")
    if row is None and previous is not None and live_sample is not None:
        kept = db.get(Sample, previous)
        if (
            kept is not None
            and kept.run_id == run.id
            and kept.live_state is not None
            and _holder(db, run, kept.id, live_sample) is None
        ):
            kept.scenario, kept.condition = parsed.scenario, parsed.condition  # renamed: its threads stay
            row = kept
    reused = [row.id] if row is not None else []
    _clear_children(db, reused)
    row = _sample_row(db, run, row, parsed)
    row.live_state = live_state
    db.flush()
    counts = _write_children(db, [(row, parsed)], scenario_seats([], [parsed], run.manifest), warnings)
    refresh_highlight_authors(db, reused)
    return row, LoadResult(1, *counts, warnings)


def _named_row(
    db: Session, run: Run, scenario: str, condition: str, epoch: int, sample_id: str
) -> Sample | None:
    return db.scalar(
        select(Sample).where(
            Sample.run_id == run.id,
            Sample.scenario == scenario,
            Sample.condition == condition,
            Sample.epoch == epoch,
            Sample.sample_id == str(sample_id),
        )
    )


def _holder(db: Session, run: Run, row_id: int, live_sample: int) -> LiveSample | None:
    """The other live sample of the run that holds the row `row_id`, if any."""
    return db.scalar(
        select(LiveSample)
        .where(LiveSample.run_id == run.id, LiveSample.sample_fk == row_id, LiveSample.id != live_sample)
        .limit(1)
    )


def _clear_children(db: Session, sample_ids: list[int]) -> None:
    """Delete the branches, messages, interventions and auditor turns of samples about to be written again."""
    if not sample_ids:
        return
    for model, column in (
        (Message, Message.sample_fk),
        (Intervention, Intervention.sample_fk),
        (AuditorTurn, AuditorTurn.sample_fk),
        (Branch, Branch.sample_id),
    ):
        db.execute(delete(model).where(column.in_(sample_ids)))


def _sample_row(db: Session, run: Run, row: Sample | None, parsed: ParsedSample) -> Sample:
    """`row` (the sample's row kept from before, or a new one) with the parsed sample's fields set."""
    if row is None:
        scenario, condition, epoch, sample_id = _key(parsed)
        row = Sample(run_id=run.id, scenario=scenario, condition=condition, epoch=epoch, sample_id=sample_id)
        db.add(row)
    for name, value in _sample_fields(parsed).items():
        setattr(row, name, value)
    return row


def _write_children(
    db: Session, rows: list[tuple[Sample, ParsedSample]], seats: dict[str, str], warnings: list[str]
) -> tuple[int, int, int]:
    """Insert the branches, messages, interventions and auditor turns of flushed sample rows, and set their
    seats; returns the messages, interventions and turns written."""
    branches, messages, interventions, turns = [], [], [], []
    for row, parsed_sample in rows:
        seat = resolve_seat(parsed_sample, seats)
        row.seat = seat
        if mismatch := check_off_seat(parsed_sample, seat):
            warnings.append(mismatch)
        branches.extend(_branch_row(row.id, branch) for branch in parsed_sample.branches)
        messages.extend(sample_message_rows(row.id, parsed_sample))
        interventions.extend(_intervention_rows(row.id, parsed_sample, seat))
        turns.extend(_turn_rows(row.id, parsed_sample))
    _bulk_insert(db, Branch, branches)
    _bulk_insert(db, Message, messages)
    _bulk_insert(db, Intervention, interventions)
    _bulk_insert(db, AuditorTurn, turns)
    return len(messages), len(interventions), len(turns)


def refresh_highlight_authors(db: Session, sample_ids: list[int]) -> None:
    """Copy the author label of each highlight's message `seq_from` (`Highlight.message_author`) from the
    message rows just written for these samples, so the board names who wrote a quote as the transcript does.
    A highlight whose message is no longer there keeps the label it had."""
    if not sample_ids:
        return
    db.execute(
        update(Highlight)
        .where(
            Highlight.sample_id.in_(sample_ids),
            Message.sample_fk == Highlight.sample_id,
            Message.branch_key == Highlight.branch_key,
            Message.kind == Highlight.message_kind,
            Message.seq == Highlight.seq_from,
            Message.author != "",
        )
        .values(message_author=Message.author)
        .execution_options(synchronize_session=False)
    )


# --- compaction and re-hydration ------------------------------------------------------------


def compact_samples(db: Session, run_ids: list[int]) -> int:
    """Drop the message rows of these runs' samples and flag them compacted. Returns samples compacted."""
    if not run_ids:
        return 0
    sample_ids = list(
        db.scalars(select(Sample.id).where(Sample.run_id.in_(run_ids), Sample.compacted.is_(False)))
    )
    if not sample_ids:
        return 0
    db.execute(delete(Message).where(Message.sample_fk.in_(sample_ids)))
    db.execute(
        update(Sample)
        .where(Sample.id.in_(sample_ids))
        .values(compacted=True)
        .execution_options(synchronize_session=False)
    )
    return len(sample_ids)


class RehydrateError(Exception):
    """The stored `.eval` of a compacted sample could not be re-parsed."""


def rehydrate_sample(
    db: Session, store: BlobStore, sample_id: int, *, max_log_bytes: int | None = None
) -> bool:
    """Restore the message rows of a compacted sample (and its compacted siblings in the same `.eval`).

    Commits when it restored the sample; returns False when it was not compacted. Any failure rolls
    back and raises `RehydrateError`, as does a `.json` log over `max_log_bytes` (it would be read whole).
    """
    try:
        return _rehydrate(db, store, sample_id, max_log_bytes)
    except RehydrateError:
        db.rollback()
        raise
    except Exception as exc:  # an unreadable log must not take the sample page down with it
        db.rollback()
        raise RehydrateError(f"{type(exc).__name__}: {exc}") from exc


def _rehydrate(db: Session, store: BlobStore, sample_id: int, max_log_bytes: int | None) -> bool:
    sample = db.scalar(
        select(Sample)
        .where(Sample.id == sample_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if sample is None or not sample.compacted:
        db.rollback()
        return False
    siblings = list(
        db.scalars(
            select(Sample)
            .where(Sample.run_id == sample.run_id, Sample.eval_file == sample.eval_file, Sample.compacted)
            .with_for_update()
        )
    )
    stored = db.execute(
        select(Blob.storage_key, Blob.size)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == sample.run_id, RunFile.path == sample.eval_file)
    ).first()
    if stored is None or stored.storage_key is None:
        raise RehydrateError(f"the log {sample.eval_file} of this sample is not stored")
    storage_key = stored.storage_key
    if max_log_bytes is not None and read_whole(sample.eval_file or "") and stored.size > max_log_bytes:
        raise RehydrateError(f"the log {sample.eval_file} is over COSMOS_MAX_LOG_MB; it is not read")
    with tempfile.TemporaryDirectory(dir=store.staging_dir(), prefix="rehydrate-") as tmp:
        path = Path(tmp) / Path(sample.eval_file or "log.eval").name
        fetch_blob(store, storage_key, path)
        parsed = parse_eval_file(
            path, sample.scenario, sample.condition, warnings=[], eval_file=sample.eval_file
        )
    by_key = {(p.epoch, p.sample_id): p for p in parsed}
    if (sample.epoch, sample.sample_id) not in by_key:
        raise RehydrateError(
            f"sample {sample.sample_id} epoch {sample.epoch} is no longer in {sample.eval_file}"
        )
    for row in siblings:
        match = by_key.get((row.epoch, row.sample_id))
        if match is None:
            continue
        db.execute(delete(Message).where(Message.sample_fk == row.id))
        _bulk_insert(db, Message, sample_message_rows(row.id, match))
        row.compacted = False
    refresh_highlight_authors(db, [row.id for row in siblings])
    db.commit()
    return True
