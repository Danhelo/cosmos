"""The "Reproduce" popover: the commands that run a run, or one sample, again (`cosmos.reproduce`).

The eval specs come from the stored logs' headers (`cosmos.logfiles.read_log_head`: one small member of a
`.eval`, the start of a `.json`), read through `BlobStore.open`, which on S3 fetches only those bytes. They are
read when the popover opens, and only when the run's manifest has no `argv` (which decides the command
alone). What was read is kept in memory by blob, since a stored blob never changes; a log the store failed to
give is tried again after RETRY_SECONDS. Only the part `cosmos.reproduce.command` reads is kept: never model
arguments. While a run is live, a log not uploaded yet gives the header its sender sent (`live_evals`): the
same eval spec, so the commands are the finished run's.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession
from cosmos.api.shapes import get_run, get_sample
from cosmos.logfiles import read_log_head
from cosmos.models import Blob, LiveEval, Run, RunFile, Sample
from cosmos.reproduce import RunInfo, SampleInfo, command, eval_essentials, reads_logs
from cosmos.storage import BlobStore

log = logging.getLogger(__name__)
router = APIRouter(tags=["reproduce"])

MAX_LOGS = 200
"""A run-wide command reads at most this many logs' headers."""
READ_SECONDS = 10.0
"""A run-wide command stops reading headers after this long; the logs left are counted in a note, and the
next request goes on from what was kept."""
RETRY_SECONDS = 300.0
"""How long a log the store failed to give is left alone before it is tried again."""
CACHE_SIZE = 2048
_specs: OrderedDict[tuple[str, str], tuple[dict[str, Any] | None, float | None]] = OrderedDict()
"""(storage key, suffix) -> (essentials, None) once read, or (None, time to try again) after a failure."""
_specs_lock = threading.Lock()
_now = time.monotonic


class NotRead(Exception):
    """A log's header was not read this time: the store failed (recently), or the request ran out of time."""


def _keep(key: tuple[str, str], spec: dict[str, Any] | None, retry_at: float | None) -> None:
    with _specs_lock:
        _specs[key] = (spec, retry_at)
        _specs.move_to_end(key)
        while len(_specs) > CACHE_SIZE:
            _specs.popitem(last=False)


def stored_eval_spec(
    db: Session, store: BlobStore, run_id: int, path: str | None, *, deadline: float | None = None
) -> dict[str, Any] | None:
    """The essentials of the eval spec of the run's log at `path` (None when it is not stored or not a
    readable Inspect log). A log not uploaded yet gives the header its live run's sender sent (`live_evals`),
    so a live run's commands are the ones its finished run will give. Raises NotRead when the store fails, or when `deadline` (`_now`, monotonic) has
    passed before a header that is not kept yet could be read."""
    if not path:
        return None
    storage_key = db.scalar(
        select(Blob.storage_key)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run_id, RunFile.path == path)
    )
    if storage_key is None:  # not uploaded yet: a live run has the header its sender sent (the same spec)
        header = db.scalar(
            select(LiveEval.header).where(LiveEval.run_id == run_id, LiveEval.eval_path == path)
        )
        return eval_essentials(header)
    suffix = Path(path).suffix.lower()
    key = (storage_key, suffix)
    with _specs_lock:
        kept = _specs.get(key)
        if kept is not None:
            _specs.move_to_end(key)
    if kept is not None and kept[1] is None:
        return kept[0]
    now = _now()
    if kept is not None and now < kept[1]:
        raise NotRead(f"{path}: the store failed recently")
    if deadline is not None and now >= deadline:
        raise NotRead(f"{path}: out of time")
    try:
        with store.open(storage_key) as fh:
            head = read_log_head(fh, suffix)
    except Exception as exc:  # the store's own errors too: botocore's ClientError is no OSError
        log.warning("could not read the header of %s: %s", path, exc)
        _keep(key, None, now + RETRY_SECONDS)
        raise NotRead(f"{path}: {exc}") from exc
    spec = eval_essentials(head.get("eval")) if head else None
    _keep(key, spec, None)
    return spec


def run_info(db: Session, store: BlobStore, run: Run, *, with_evals: bool) -> RunInfo:
    """What `command` needs of `run`; with `with_evals`, the eval specs of up to MAX_LOGS of its logs, read
    for at most READ_SECONDS (none when the manifest's argv decides the command)."""
    samples = db.execute(
        select(Sample.scenario, Sample.condition, Sample.epoch, Sample.eval_file).where(
            Sample.run_id == run.id
        )
    ).all()
    paths: list[str] = []
    if with_evals and reads_logs(run.manifest):
        paths = sorted({s.eval_file for s in samples if s.eval_file})[:MAX_LOGS]
    deadline = _now() + READ_SECONDS
    evals: list[dict[str, Any] | None] = []
    unread = 0
    for path in paths:
        try:
            evals.append(stored_eval_spec(db, store, run.id, path, deadline=deadline))
        except NotRead:
            unread += 1
    summary = run.summary or {}
    return RunInfo(
        manifest=run.manifest,
        layout=summary.get("layout", "mae"),
        scenarios=sorted({s.scenario for s in samples}),
        conditions=sorted({s.condition for s in samples}),
        epochs=max((s.epoch for s in samples), default=1),
        evals=evals,
        unread=unread,
    )


@router.get("/api/runs/{slug}/reproduce")
def run_reproduce(slug: str, caller: CallerDep, db: DbSession, store: BlobStoreDep) -> dict:
    """`{lines, notes}`: how to run the whole run again."""
    run = get_run(db, slug, caller)
    return command(run_info(db, store, run, with_evals=True))


@router.get("/api/samples/{sample_id}/reproduce")
def sample_reproduce(sample_id: int, caller: CallerDep, db: DbSession, store: BlobStoreDep) -> dict:
    """`{lines, notes}`: how to run this sample again (one epoch of its cell)."""
    sample, run = get_sample(db, sample_id, caller)
    spec = None
    if reads_logs(run.manifest):
        try:
            spec = stored_eval_spec(db, store, run.id, sample.eval_file)
        except NotRead:
            pass  # the command says the log could not be read
    info = SampleInfo(
        scenario=sample.scenario,
        condition=sample.condition,
        epoch=sample.epoch,
        sample_id=sample.sample_id,
        eval=spec,
    )
    return command(run_info(db, store, run, with_evals=False), info)
