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
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from cosmos import jobs
from cosmos.config import Settings
from cosmos.ingest.live import parse_live_sample
from cosmos.ingest.load import MAX_SUMMARY_WARNINGS, clean_json
from cosmos.ingest.load import load_sample as load_live_sample
from cosmos.ingest.output import ParsedSample
from cosmos.ingest.parse import log_named_by_path, run_layout
from cosmos.live_runs import announce, queue_parse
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


def process_live_parse(db: Session, settings: Settings, job: Job) -> bool:
    """Run a `live_parse` job (see the module's docstring); returns True on success. A failure is recorded on
    the job, never on the run: the next batch queues another parse."""
    try:
        parsed = parse_changed(db, settings, job.run_id) if job.run_id is not None else 0
    except Exception as exc:  # noqa: BLE001 - recorded on the job; the next batch queues another parse
        db.rollback()
        # the error's type only: a database error's message holds the statement's parameters, the sender's data
        log.error(
            "job %d: the provisional parse of run %s failed: %s", job.id, job.run_id, type(exc).__name__
        )
        jobs.fail(db, job.id, type(exc).__name__)
        return False
    jobs.finish(db, job.id)
    # one finished job is enough to time the next one by (`queue_parse`); a live run makes many
    db.execute(
        delete(Job).where(
            Job.kind == jobs.LIVE_PARSE, Job.run_id == job.run_id, Job.status == "done", Job.id < job.id
        )
    )
    db.commit()
    if parsed:
        log.info("job %d: parsed %d live sample(s) of run %s", job.id, parsed, job.run_id)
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


def parse_changed(db: Session, settings: Settings, run_id: int) -> int:
    """Parse and load each changed live sample of the run, committing each; returns how many were loaded.
    When more arrived meanwhile, another parse is queued (the tail is never left unparsed)."""
    run = db.get(Run, run_id)
    if run is None or run.deleted_at is not None or run.status not in PARSED_WHILE:
        db.commit()
        return 0
    results = _has_results(run.manifest)
    loaded = sum(parse_one(db, run_id, live_id, results=results) for live_id in changed(db, run_id))
    if changed(db, run_id):
        queue_parse(db, settings, run_id)
    db.commit()
    return loaded


def _has_results(manifest: dict[str, Any] | None) -> bool:
    """Whether the run's upload will have ma-auto-evals results (`<run>/results*.json`), so that its
    `<scenario>/<condition>/` folders name its samples (`cosmos.ingest.parse.sample_names`): its manifest
    lists its scenarios, as `experiments.run` writes it (schema `cosmos.manifest/1`)."""
    scenarios = (manifest or {}).get("scenarios")
    return isinstance(scenarios, list) and bool(scenarios)


def parse_one(db: Session, run_id: int, live_id: int, *, results: bool) -> bool:
    """The provisional parse of one live sample, committed; returns whether its rows were loaded."""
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
                    db, run, parsed, live_state=LIVE_STATE[state], previous=live.sample_fk
                )
        except Exception as error:  # noqa: BLE001 - what a sender sent never fails the job
            sample = None
            # the type only: a database error's message holds the statement's parameters, the sender's data
            warnings.append(f"{where}: could not load its rows: {type(error).__name__}")
        else:
            warnings.extend(result.warnings)
            live.sample_fk = sample.id
    seen = db.scalar(select(func.count()).where(RunEvent.live_sample_id == live_id, RunEvent.seq <= upto))
    if seen == len(rows) and live.state == state:
        live.parsed_seq = max(live.parsed_seq, upto)
    # else a batch below `upto` or the sample's end landed while it parsed: the mark stays where they put it
    # (`live_runs.parse_again`), so the next parse reads them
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
