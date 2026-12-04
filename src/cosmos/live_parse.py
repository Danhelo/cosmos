"""The provisional parse of a live run's samples (docs/specs/21-live-runs.md §5.1), the worker's `live_parse`
job.

`cosmos.live_runs.queue_parse` queues one job per run, at most one every COSMOS_LIVE_PARSE_SECONDS, whenever a
batch of events is stored, a sample is announced ended, or the run ends. The job parses each live sample of
the run that changed since its last parse: one whose `last_seq` is past its `parsed_seq`, the mark below which
the last parse saw every event. A batch stored below the mark (a retried request that arrives late) and the
end of the sample (its last parse reads its scores and output) lower the mark (`live_runs.parse_again`).
Nothing changed, nothing is read: a parse reads the whole sample again, so it is skipped when it would not
show anything new. A parse that raises counts as parsed too (its warning says so): the same events would
raise again.

The work of one job is bounded. A sample holds at most COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB of events (the
endpoint drops its stream past that), and one job reads at most that much in all (`due`, least recently
parsed first; the first sample is always read): the rest wait for the next job, which is queued at once. A
large sample is parsed again less often: it waits COSMOS_LIVE_PARSE_SECONDS more after its last parse for
every PARSE_STEP_BYTES it holds, so a sample that keeps growing costs the worker about the same bytes a second
whatever its size, not a whole re-read every few seconds.

First the names of the run's logs across the run (`rename_logs`: `keep_evals_apart` over the headers known so
far, as the final parse names them); the samples of a log whose names changed are parsed again.

Each sample: its stored lines in `seq` order are parsed by `cosmos.ingest.live` (pure), then, under the run's
row lock, `cosmos.ingest.load.load_sample` replaces that sample's rows, `samples.live_state`,
`live_samples.sample_fk` and `parsed_seq` are set (not past events stored, or an end announced, while it
parsed), the run's provisional summary (its parse warnings) is
brought up to date and `sample_live` is announced with ids and counts only. A run whose final parse has
started (`parsing`, `ready`, `failed`) or that was deleted is left alone: its files are the record.

What a provisional sample leaves out (needs the end of the sample): the timelines Inspect saves on a
finished sample (orbit_audit's `auditor`), the end-of-branch posts of a branch that is still running, and
its results row, factors and health, which the final parse computes for the whole run.
"""

from __future__ import annotations

import gzip
import logging
from collections.abc import Callable
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, delete, exists, func, literal, select
from sqlalchemy.orm import Session

from cosmos import jobs
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.ingest.live import (
    LiveEvalNames,
    live_header,
    parse_live_sample,
    renamed_logs,
    sample_keys_needed,
)
from cosmos.ingest.load import MAX_SUMMARY_WARNINGS, clean_json
from cosmos.ingest.load import load_sample as load_live_sample
from cosmos.ingest.output import ParsedSample
from cosmos.ingest.parse import log_named_by_path, run_layout, sample_names
from cosmos.live_runs import announce, parse_logs_again, queue_parse
from cosmos.models import Intervention, Job, LiveEval, LiveSample, Run, RunEvent, Sample

log = logging.getLogger(__name__)

PARSED_WHILE = ("running", "uploading", "queued")
"""Run statuses under which the provisional rows are still the run's: live, or adopted by an upload whose
final parse has not started."""
LIVE_STATE = {"running": "running", "done": "done", "error": "error", "dropped": "running"}
"""`samples.live_state` for each `live_samples.state`. A dropped sample's stream ended but the sample did not:
it stays running until the upload's files replace it."""
MAX_SAMPLE_WARNINGS = 50
"""Warnings kept per live sample in the run's summary."""
PARSE_STEP_BYTES = 16 * 1024 * 1024
"""A live sample is parsed again COSMOS_LIVE_PARSE_SECONDS later than the job's own spacing for every this
many unzipped bytes it holds (a smaller one waits for nothing more)."""


def process_live_parse(db: Session, settings: Settings, job: Job) -> bool:
    """Run a `live_parse` job (see the module's docstring); returns True on success. A failure is recorded on
    the job, never on the run: the next batch queues another parse. The job ends only under the worker's
    claim (`cosmos.jobs`): one whose lease ran out is left to the worker that holds it now (what this one
    loaded stays, each sample's load being whole and the next parse reading from its mark)."""
    claim = jobs.Claim.of(job)
    try:
        parsed = parse_changed(db, settings, job.run_id) if job.run_id is not None else 0
    except Exception as exc:  # noqa: BLE001 - recorded on the job; the next batch queues another parse
        db.rollback()
        # the error's type only: a database error's message holds the statement's parameters, the sender's data
        log.error(
            "job %d: the provisional parse of run %s failed: %s", claim.id, job.run_id, type(exc).__name__
        )
        jobs.fail(db, claim, type(exc).__name__)
        return False
    if not jobs.finish(db, claim):
        log.warning("job %d: lost its lease while parsing live run %s", claim.id, job.run_id)
        return False
    # one finished job is enough to time the next one by (`queue_parse`); a live run makes many
    db.execute(
        delete(Job).where(
            Job.kind == jobs.LIVE_PARSE, Job.run_id == job.run_id, Job.status == "done", Job.id < claim.id
        )
    )
    db.commit()
    if parsed:
        log.info("job %d: parsed %d live sample(s) of run %s", claim.id, parsed, job.run_id)
    return True


def changed(db: Session, run_id: int) -> list[int]:
    """The live samples of the run that a parse would show something new of (see the module's docstring)."""
    return list(
        db.scalars(
            select(LiveSample.id)
            .where(LiveSample.run_id == run_id, LiveSample.last_seq > LiveSample.parsed_seq)
            .order_by(LiveSample.id)
        )
    )


def due(db: Session, settings: Settings, run_id: int, now: datetime) -> list[tuple[int, int]]:
    """`(id, unzipped bytes)` of the changed live samples of the run whose wait since their last parse is over
    (COSMOS_LIVE_PARSE_SECONDS for every PARSE_STEP_BYTES they hold), least recently parsed first."""
    waited = func.extract("epoch", literal(now, DateTime(timezone=True)) - LiveSample.parsed_at)
    wait = settings.live_parse_seconds * (LiveSample.unzipped_bytes // PARSE_STEP_BYTES)
    return [
        (live_id, int(size))
        for live_id, size in db.execute(
            select(LiveSample.id, LiveSample.unzipped_bytes)
            .where(
                LiveSample.run_id == run_id,
                LiveSample.last_seq > LiveSample.parsed_seq,
                LiveSample.parsed_at.is_(None) | (waited >= wait),
            )
            .order_by(LiveSample.parsed_at.asc().nulls_first(), LiveSample.id)
        )
    ]


def parse_changed(db: Session, settings: Settings, run_id: int) -> int:
    """Parse and load the changed live samples of the run that are due, at most
    COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB of events in all (the first one whatever its size), committing each;
    returns how many were loaded. When any changed sample is left (more arrived meanwhile, it waits, or it did
    not fit), another parse is queued (the tail is never left unparsed)."""
    run = db.get(Run, run_id)
    if run is None or run.deleted_at is not None or run.status not in PARSED_WHILE:
        db.commit()
        return 0
    results = _has_results(run.manifest)
    names = rename_logs(db, run, results=results)
    released: list[int] = []
    loaded = read = 0
    for live_id, size in due(db, settings, run_id, utcnow()):
        if read and read + size > settings.live_max_sample_unzipped_bytes:
            break  # the job's share is read; the rest go to the next job
        read += size
        loaded += parse_one(db, run_id, live_id, results=results, names=names, released=released)
    _delete_released(db, run_id, released)
    if changed(db, run_id):
        queue_parse(db, settings, run_id)
    db.commit()
    return loaded


def rename_logs(db: Session, run: Run, *, results: bool) -> dict[str, tuple[str, str]]:
    """The names each log of the run takes across the run's logs where they are not its own
    (`cosmos.ingest.live.renamed_logs`: `keep_evals_apart` over the headers known so far, as the final parse
    names them), committed in the run's provisional summary (`live_names`). The live samples of a log whose
    names changed since the last parse are parsed again (`parse_logs_again`), so their rows are renamed.

    Two queries for the run (the headers' naming fields, and the sample keys of the few logs that need them),
    whatever the number of its logs; only the samples of logs whose names changed are parsed again."""
    if results:  # the `<scenario>/<condition>/` folders name every log
        return {}
    header = LiveEval.header
    rows = db.execute(
        select(
            LiveEval.eval_path,
            header["task"],
            header["model"],
            header["task_args"],
            header["task_id"],
            header["metadata"]["cosmos"],
        ).where(LiveEval.run_id == run.id)
    ).all()
    logs = [
        LiveEvalNames(
            path,
            {
                "task": task,
                "model": model,
                "task_args": args,
                "task_id": task_id,
                "metadata": {"cosmos": named},
            },
        )
        for path, task, model, args, task_id, named in rows
    ]
    if needed := sample_keys_needed(logs, results=results):
        by_path = {log.eval_path: log for log in logs}
        for path, epoch, sample_id in db.execute(
            select(LiveSample.eval_path, LiveSample.epoch, LiveSample.sample_id).where(
                LiveSample.run_id == run.id, LiveSample.eval_path.in_(needed)
            )
        ):
            by_path[path].keys.add((epoch, sample_id))
    names = renamed_logs(logs, results=results)
    known = {
        path: tuple(found)
        for path, found in ((run.summary or {}).get("live_names") or {}).items()
        if isinstance(found, list) and len(found) == 2
    }
    if names == known:
        db.commit()
        return names
    run = db.scalar(
        select(Run).where(Run.id == run.id).with_for_update().execution_options(populate_existing=True)
    )
    if run is None or run.status not in PARSED_WHILE:
        db.rollback()
        return names
    parse_logs_again(
        db, run.id, sorted(path for path in names.keys() | known.keys() if names.get(path) != known.get(path))
    )
    run.summary = {**(run.summary or {}), "live_names": {path: list(found) for path, found in names.items()}}
    db.commit()
    return names


def _delete_released(db: Session, run_id: int, released: list[int]) -> None:
    """Delete the provisional rows live samples left for other names in this parse and no other live sample
    took (`load_sample`), committed."""
    if not released:
        return
    run = db.scalar(select(Run).where(Run.id == run_id).with_for_update())
    if run is None or run.status not in PARSED_WHILE:
        db.rollback()  # the final parse took over: it deletes what its files do not name
        return
    db.execute(
        delete(Sample).where(
            Sample.id.in_(released),
            Sample.run_id == run_id,
            Sample.live_state.is_not(None),
            ~exists().where(LiveSample.sample_fk == Sample.id),
        ),
        execution_options={"synchronize_session": False},
    )
    db.commit()


def _has_results(manifest: dict[str, Any] | None) -> bool:
    """Whether the run's upload will have ma-auto-evals results (`<run>/results*.json`), so that its
    `<scenario>/<condition>/` folders name its samples (`cosmos.ingest.parse.sample_names`): its manifest
    lists its scenarios, as `experiments.run` writes it (schema `cosmos.manifest/1`)."""
    scenarios = (manifest or {}).get("scenarios")
    return isinstance(scenarios, list) and bool(scenarios)


def parse_one(
    db: Session,
    run_id: int,
    live_id: int,
    *,
    results: bool,
    names: dict[str, tuple[str, str]] | None = None,
    released: list[int] | None = None,
) -> bool:
    """The provisional parse of one live sample, committed; returns whether its rows were loaded. `names`:
    the logs' names across the run (`rename_logs`); `released` gets the row the sample left for other names,
    which the caller deletes unless another live sample took it."""
    names = names or {}
    live = db.get(LiveSample, live_id, populate_existing=True)
    if live is None:
        return False
    upto, state = live.last_seq, live.state
    eval_path, sample_id, epoch, task = live.eval_path, live.sample_id, live.epoch, live.task
    rows = db.execute(
        select(RunEvent.seq, RunEvent.data)
        .where(RunEvent.live_sample_id == live_id, RunEvent.seq <= upto)
        .order_by(RunEvent.seq)
    ).all()
    header = db.scalar(
        select(LiveEval.header).where(LiveEval.run_id == run_id, LiveEval.eval_path == eval_path)
    )
    db.commit()  # end the read transaction; parsing can take a while
    if not rows:  # its events were deleted (a run closed as partial): its rows stay as they are
        return False

    where = f"{eval_path}: sample {sample_id} epoch {epoch}"
    warnings: list[str] = []
    parsed: ParsedSample | None = None
    try:
        parsed = parse_live_sample(
            ((seq, gzip.decompress(data)) for seq, data in rows),
            eval_path=eval_path,
            sample_id=sample_id,
            epoch=epoch,
            task=task,
            header=header,
            ended=state in ("done", "error"),
            results=results,
            warnings=warnings,
            names=names.get(eval_path),
        )
    except Exception as error:  # noqa: BLE001 - what a sender sent never fails the job
        warnings.append(f"{where}: could not parse its events: {type(error).__name__}: {error}")

    run = db.scalar(
        select(Run).where(Run.id == run_id).with_for_update().execution_options(populate_existing=True)
    )
    live = db.scalar(
        select(LiveSample)
        .where(LiveSample.id == live_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if run is None or live is None or run.deleted_at is not None or run.status not in PARSED_WHILE:
        db.rollback()  # the final parse took over meanwhile
        return False
    sample: Sample | None = None
    if parsed is not None:
        try:
            with db.begin_nested():  # one sample's rows the database refuses leave the run's other samples
                sample, result = load_live_sample(
                    db,
                    run,
                    parsed,
                    live_state=LIVE_STATE[state],
                    previous=live.sample_fk,
                    live_sample=live.id,
                    moves=_moves(db, run_id, names, results),
                    settled=_settled(db, run_id, header),
                )
        except Exception as error:  # noqa: BLE001 - what a sender sent never fails the job
            sample = None
            # the type only: a database error's message holds the statement's parameters, the sender's data
            warnings.append(f"{where}: could not load its rows: {type(error).__name__}")
        else:
            warnings.extend(result.warnings)
            held = sample.id if sample is not None else None  # None: a later log's sample is shown instead
            if live.sample_fk is not None and live.sample_fk != held and released is not None:
                released.append(live.sample_fk)
            live.sample_fk = held
    seen = db.scalar(select(func.count()).where(RunEvent.live_sample_id == live_id, RunEvent.seq <= upto))
    header_now = db.scalar(
        select(LiveEval.header).where(LiveEval.run_id == run_id, LiveEval.eval_path == eval_path)
    )
    if seen == len(rows) and live.state == state and header_now == header:
        live.parsed_seq = max(live.parsed_seq, upto)
    live.parsed_at = utcnow()
    # else a batch below `upto`, the sample's end or its log's header landed while it parsed: the mark stays
    # where it is (`live_runs.parse_again` lowered it, or `parse_logs_again` found the sample not yet parsed
    # and left it), so the next parse reads them
    _summarize(db, run, live_id, warnings)
    if sample is not None and parsed is not None:
        announce(
            db,
            "sample_live",
            run=run,
            sample=sample,
            data={
                "sample": sample.id,
                "live_state": sample.live_state,
                "message_seq": max((m.seq for b in parsed.branches for m in b.messages), default=-1),
                "branches": len(parsed.branches),
                "interventions": len(parsed.interventions),
            },
        )
    db.commit()
    return sample is not None


def _moves(
    db: Session, run_id: int, names: dict[str, tuple[str, str]], results: bool
) -> Callable[[LiveSample, Sample], tuple[str, str] | None]:
    """The names a live sample that holds `row` takes at its next parse, when they are not the row's: its
    log's header (and the names across the run's logs) name it otherwise. None when they are the row's, or
    when its log has no usable header (it cannot say, and keeps its row)."""

    def moves(holder: LiveSample, row: Sample) -> tuple[str, str] | None:
        header = db.scalar(
            select(LiveEval.header).where(LiveEval.run_id == run_id, LiveEval.eval_path == holder.eval_path)
        )
        if header is None:
            return None
        problems: list[str] = []
        log = live_header(header, holder.task, [], problems.append)
        if problems:
            return None
        scenario, condition, by_path = sample_names(holder.eval_path, log, results=results)
        if not by_path and holder.eval_path in names:
            scenario, condition = names[holder.eval_path]
        if scenario is None or condition is None or (scenario, condition) == (row.scenario, row.condition):
            return None
        return scenario, condition

    return moves


def _settled(db: Session, run_id: int, header: Any) -> Callable[[LiveSample], bool]:
    """Whether a live sample that holds the row of the parsed sample's names is the same sample to the final
    parse: both logs' headers are known, so the names across the run's logs are what they will be."""

    def settled(holder: LiveSample) -> bool:
        if header is None:
            return False
        known = select(LiveEval.eval_path).where(
            LiveEval.run_id == run_id, LiveEval.eval_path == holder.eval_path
        )
        return db.scalar(known) is not None

    return settled


def _summarize(db: Session, run: Run, live_id: int, warnings: list[str]) -> None:
    """The run's provisional summary (`runs.summary`), which its final parse replaces: its samples'
    scenarios, conditions and intervention counts so far, the layout its logs so far give it (the finished
    run's, once every log has a sample), and each live sample's parse warnings."""
    db.flush()
    summary = dict(run.summary or {})
    by_sample = dict(summary.get("live_warnings") or {})
    if warnings:
        by_sample[str(live_id)] = warnings[:MAX_SAMPLE_WARNINGS]
    else:
        by_sample.pop(str(live_id), None)
    every = [w for found in by_sample.values() for w in found]
    names = db.execute(
        select(Sample.scenario, Sample.condition, Sample.adapters).where(Sample.run_id == run.id)
    ).all()
    outcomes = dict(
        db.execute(
            select(Intervention.outcome, func.count())
            .join(Sample, Sample.id == Intervention.sample_fk)
            .where(Sample.run_id == run.id, Intervention.replayed.is_(False))
            .group_by(Intervention.outcome)
        ).all()
    )
    results = _has_results(run.manifest)
    logs = db.execute(
        select(LiveSample.eval_path, func.max(LiveSample.task))
        .where(LiveSample.run_id == run.id)
        .group_by(LiveSample.eval_path)
    ).all()
    by_path = sum(log_named_by_path(path, task, results=results) for path, task in logs)
    alone = len(logs) == 1 and "/" not in logs[0][0]
    adapters: dict[str, int] = {}
    for _, _, used in names:
        for adapter in used or []:
            if isinstance(adapter, dict) and isinstance(adapter.get("name"), str):
                adapters[adapter["name"]] = adapters.get(adapter["name"], 0) + 1
    summary.update(
        scenarios=sorted({scenario for scenario, _, _ in names}),
        conditions=sorted({condition for _, condition, _ in names}),
        samples=len(names),
        layout=run_layout(len(logs), by_path, results=results, alone=alone),
        interventions={"applied": outcomes.get("applied", 0), "rejected": outcomes.get("rejected", 0)},
        adapters=dict(sorted(adapters.items())),
        warnings=clean_json(every[:MAX_SUMMARY_WARNINGS]),
        warning_count=len(every),
        live_warnings=clean_json(by_sample),
        provisional=True,
    )
    run.summary = summary
