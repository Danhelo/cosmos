"""The "Reproduce" popover: the commands that run a run, or one sample, again (`cosmos.reproduce`).

The eval specs come from the stored logs' headers (`cosmos.logfiles.log_head`: one small member of a `.eval`,
the start of a `.json`), read when the popover opens and kept in memory by blob, since a stored blob never
changes. Only the part `cosmos.reproduce.command` reads is kept: never model arguments.
"""

from __future__ import annotations

import logging
import tempfile
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession
from cosmos.api.shapes import get_run, get_sample
from cosmos.logfiles import log_head
from cosmos.models import Blob, Run, RunFile, Sample
from cosmos.reproduce import RunInfo, SampleInfo, command, eval_essentials
from cosmos.storage import BlobStore, fetch_blob

log = logging.getLogger(__name__)
router = APIRouter(tags=["reproduce"])

MAX_LOGS = 200
"""A run-wide command reads at most this many logs' headers."""
CACHE_SIZE = 2048
_specs: OrderedDict[tuple[str, str], dict[str, Any] | None] = OrderedDict()
_specs_lock = threading.Lock()


def stored_eval_spec(db: Session, store: BlobStore, run_id: int, path: str | None) -> dict[str, Any] | None:
    """The essentials of the eval spec of the run's log at `path` (None when it is not stored or not a
    readable Inspect log)."""
    if not path:
        return None
    storage_key = db.scalar(
        select(Blob.storage_key)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run_id, RunFile.path == path)
    )
    if storage_key is None:
        return None
    suffix = Path(path).suffix.lower()
    key = (storage_key, suffix)
    with _specs_lock:
        if key in _specs:
            _specs.move_to_end(key)
            return _specs[key]
    try:
        with tempfile.TemporaryDirectory(dir=store.staging_dir(), prefix="head-") as tmp:
            local = Path(tmp) / f"log{suffix}"
            fetch_blob(store, storage_key, local)
            head = log_head(local)
    except OSError as exc:
        log.warning("could not read the header of %s: %s", path, exc)
        return None
    spec = eval_essentials(head.get("eval")) if head else None
    with _specs_lock:
        _specs[key] = spec
        while len(_specs) > CACHE_SIZE:
            _specs.popitem(last=False)
    return spec


def run_info(db: Session, store: BlobStore, run: Run, *, with_evals: bool) -> RunInfo:
    samples = db.execute(
        select(Sample.scenario, Sample.condition, Sample.epoch, Sample.eval_file).where(
            Sample.run_id == run.id
        )
    ).all()
    paths = sorted({s.eval_file for s in samples if s.eval_file})[:MAX_LOGS] if with_evals else []
    summary = run.summary or {}
    return RunInfo(
        manifest=run.manifest,
        layout=summary.get("layout", "mae"),
        scenarios=sorted({s.scenario for s in samples}),
        conditions=sorted({s.condition for s in samples}),
        epochs=max((s.epoch for s in samples), default=1),
        evals=[stored_eval_spec(db, store, run.id, path) for path in paths],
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
    info = SampleInfo(
        scenario=sample.scenario,
        condition=sample.condition,
        epoch=sample.epoch,
        sample_id=sample.sample_id,
        eval=stored_eval_spec(db, store, run.id, sample.eval_file),
    )
    return command(run_info(db, store, run, with_evals=False), info)
