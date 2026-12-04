"""Live runs (docs/specs/21-live-runs.md §3.2): open a run before its files exist, then send its samples and
events with the run key, and say when it ended. The upload of the files adopts the run (`manifest.live_run`,
`cosmos.api.uploads`).

Opening is an upload: any upload caller (session, token of either scope, CI OIDC) with the uploader role.
The other three endpoints take the run key only (`Authorization: Bearer cosk_…`), which opens that one run
and nothing else; they are rate-limited per key (COSMOS_LIVE_RATE_PER_MINUTE), not toward the user's limit.
Every event is scanned for secrets before anything of its batch is stored (spec 20, rule R9); a hit names the
pattern, never the match, and ends that sample's stream. Stored events are capped per sample and per run, as
stored (gzip: COSMOS_LIVE_MAX_SAMPLE_MB, COSMOS_LIVE_MAX_RUN_MB) and as received (unzipped, which is what the
provisional parse reads: COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB, COSMOS_LIVE_MAX_RUN_UNZIPPED_MB), and count toward
the project's quota.
"""

from __future__ import annotations

import gzip
import json
import zlib
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from cosmos.api.uploads import check_disk, check_path, new_slug, run_name, upload_project, upsert_commit
from cosmos.auth import SettingsDep, utcnow
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github_app.oidc import CiCaller, UploadCaller, ci_upload
from cosmos.live_runs import (
    announce,
    batch_stored,
    create_run_key,
    expire_keys,
    iso,
    lookup_run_key,
    opener_may_upload,
    parse_again,
    parse_logs_again,
    queue_parse,
    refresh_counts,
    set_live,
)
from cosmos.models import LiveEval, LiveSample, Run, RunEvent, RunKey
from cosmos.projects import effective_quota, usage_bytes
from cosmos.ratelimit import RateLimited
from cosmos.scan import scan_text

router = APIRouter(prefix="/api/live-runs", tags=["live runs"])

MAX_BODY_BYTES = 4 * 1024 * 1024
"""A batch's request body (gzip), as the proxy must pass it (spec 21 §10)."""
MAX_UNZIPPED_BYTES = 64 * 1024 * 1024
"""What one batch may expand to."""
MAX_BATCH_EVENTS = 10_000
MAX_SAMPLES_PER_CALL = 1_000
MAX_LIVE_SAMPLES = 100_000
"""Samples one live run may announce."""
MAX_HEADER_BYTES = 64 * 1024
"""One log's header (its eval spec as JSON)."""
MAX_LIVE_EVALS = 1_000
"""Logs one live run may send a header for."""
MAX_SEQ = 2**62
OFF = "live runs are turned off on this server (COSMOS_LIVE_RUNS)"


def _check_on(settings: Settings) -> None:
    if not settings.live_runs:
        raise HTTPException(409, OFF)


# --- open -------------------------------------------------------------------------------------


class Client(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inspect: str | None = Field(None, max_length=100)
    plugin: str | None = Field(None, max_length=100)


class LiveRunOpen(BaseModel):
    manifest: dict[str, Any] = Field(default_factory=dict)
    client: Client = Field(default_factory=Client)
    samples_total: int | None = Field(None, ge=0, le=10_000_000)


@router.post("", status_code=201)
def open_live_run(body: LiveRunOpen, caller: UploadCaller, db: DbSession, settings: SettingsDep) -> dict:
    """Open a live run: `running`, with a run key for its sender (shown once)."""
    _check_on(settings)
    project = upload_project(caller, body.manifest)
    manifest, source = body.manifest, {"via": "cli"}
    if isinstance(caller, CiCaller):
        manifest, source = ci_upload(db, settings, caller, manifest)
    check_disk(settings)
    if label := scan_text(json.dumps([manifest, body.client.model_dump()], default=str)):
        raise HTTPException(
            422, f"manifest: contains a secret matching pattern {label}; refusing the live run"
        )
    commit = upsert_commit(db, manifest, project.id, verified=isinstance(caller, CiCaller))
    slug = new_slug()
    while db.scalar(select(Run.id).where(Run.slug == slug)) is not None:
        slug = new_slug()
    now = utcnow()
    run = Run(
        slug=slug,
        project_id=project.id,
        commit_id=commit.id if commit else None,
        uploader_id=caller.user.id,
        name=run_name(manifest, commit, slug),
        status="running",
        manifest=manifest,
        source=source,
        live={
            "opened_at": iso(now),
            "ended_at": None,
            "end_state": None,
            "last_event_at": None,
            "samples_total": body.samples_total,
            "client": body.client.model_dump(),
            "stream": "on",
            "counts": {"total": body.samples_total or 0, "running": 0, "done": 0, "error": 0, "dropped": 0},
        },
    )
    db.add(run)
    db.flush()
    key = create_run_key(db, run)
    announce(db, "run_live", run=run)
    db.commit()
    return {"run_slug": run.slug, "url": settings.run_url(run.slug), "run_key": key}


# --- the run key ------------------------------------------------------------------------------


def run_key(request: Request, db: DbSession, settings: SettingsDep) -> RunKey:
    """The run key of the request (`Authorization: Bearer cosk_…`): 401 without a working one, 429 once it
    has made COSMOS_LIVE_RATE_PER_MINUTE requests in a minute."""
    _check_on(settings)
    header = request.headers.get("authorization", "")
    token = header[7:].strip() if header.lower().startswith("bearer ") else ""
    key = lookup_run_key(db, token) if token else None
    if key is None:
        raise HTTPException(401, "a live run's endpoints need its run key (missing, unknown or expired)")
    limiter = request.app.state.live_limiter
    try:
        limiter.hit(("run_key", key.id))
    except RateLimited as exc:
        raise HTTPException(
            429,
            f"too many requests with this run key: at most {limiter.limit} a minute; "
            f"try again in {exc.retry_after} s",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    return key


RunKeyDep = Annotated[RunKey, Depends(run_key)]


def _keyed_run(db: Session, settings: Settings, key: RunKey, slug: str, *, running: bool = True) -> Run:
    """The run `slug`, locked, when `key` is its key (403 otherwise; 404 once deleted). 403 when whoever
    opened it can no longer upload to its project (disabled, removed, the project deleted). With `running`,
    409 when it is not `running`: a key cannot rewrite a run that ended (spec 21 §6)."""
    run = db.scalar(select(Run).where(Run.id == key.run_id).with_for_update())
    if run is None or run.slug != slug:
        raise HTTPException(403, f"this run key does not open run {slug}")
    if run.deleted_at is not None:
        raise HTTPException(404, "run not found")
    if not opener_may_upload(db, settings, run):
        raise HTTPException(
            403, f"whoever opened run {slug} can no longer upload to its project; its run key is refused"
        )
    if running and run.status != "running":
        raise HTTPException(
            409, f"run {slug} is {run.status}, not running: it takes no more samples or events"
        )
    return run


# --- samples ----------------------------------------------------------------------------------


class SampleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    eval_path: str = Field(min_length=1, max_length=1024)
    task: str | None = Field(None, max_length=500)
    sample_id: str | int
    epoch: int = Field(ge=0, le=1_000_000)
    state: Literal["running", "done", "error", "dropped"]
    error: str | None = Field(None, max_length=20_000)
    """The sample's error in a line; scanned, not stored (the final upload carries it)."""
    eval: dict[str, Any] | None = None
    """The header of the sample's log: Inspect's eval spec as JSON. Sent with the first sample of each log;
    the provisional parse reads it as the log's header. A later one for the same log replaces it."""


def _sample_key(eval_path: str, sample_id: str | int) -> tuple[str, str]:
    path = check_path(eval_path)
    name = str(sample_id)
    if not name or len(name) > 500:
        raise HTTPException(400, "sample_id must be 1 to 500 characters")
    return path, name


def _live_sample(db: Session, run: Run, path: str, sample_id: str, epoch: int) -> LiveSample:
    """The run's live sample, created (`running`) when the sender has not announced it; 413 past
    MAX_LIVE_SAMPLES."""
    found = db.scalar(
        select(LiveSample).where(
            LiveSample.run_id == run.id,
            LiveSample.eval_path == path,
            LiveSample.sample_id == sample_id,
            LiveSample.epoch == epoch,
        )
    )
    if found is not None:
        return found
    if (db.scalar(select(func.count()).where(LiveSample.run_id == run.id)) or 0) >= MAX_LIVE_SAMPLES:
        raise HTTPException(413, f"a live run announces at most {MAX_LIVE_SAMPLES} samples")
    sample = LiveSample(run_id=run.id, eval_path=path, sample_id=sample_id, epoch=epoch, state="running")
    db.add(sample)
    db.flush()
    return sample


def _keep_header(db: Session, run: Run, path: str, header: dict[str, Any]) -> bool:
    """Store a log's header; 413 over MAX_HEADER_BYTES, or past MAX_LIVE_EVALS logs. Returns whether it is
    new or changed (the same header sent again changes nothing)."""
    if len(json.dumps(header, default=str).encode()) > MAX_HEADER_BYTES:
        raise HTTPException(413, f"{path}: its eval header is over {MAX_HEADER_BYTES // 1024} KB")
    known = db.get(LiveEval, (run.id, path))
    if known is not None:
        if known.header == header:
            return False
        known.header = header
        return True
    if (db.scalar(select(func.count()).where(LiveEval.run_id == run.id)) or 0) >= MAX_LIVE_EVALS:
        raise HTTPException(413, f"a live run sends the header of at most {MAX_LIVE_EVALS} logs")
    db.add(LiveEval(run_id=run.id, eval_path=path, header=header))
    db.flush()
    return True


@router.post("/{slug}/samples", status_code=204)
def post_samples(
    slug: str, body: list[SampleIn], key: RunKeyDep, db: DbSession, settings: SettingsDep
) -> Response:
    """Samples started or ended: `[{eval_path, task, sample_id, epoch, state, error?, eval?}]`. A dropped
    sample stays dropped. `eval` is the header of the sample's log, sent with its first sample: a new or
    changed one has the log's samples parsed again (their names and details come from it)."""
    if len(body) > MAX_SAMPLES_PER_CALL:
        raise HTTPException(413, f"at most {MAX_SAMPLES_PER_CALL} samples in one call")
    if label := scan_text(json.dumps([s.model_dump() for s in body], default=str)):
        raise HTTPException(422, f"samples: contain a secret matching pattern {label}; refused")
    run = _keyed_run(db, settings, key, slug)
    now = utcnow()
    headed: set[str] = set()  # logs whose header is new or changed
    for item in body:
        path, sample_id = _sample_key(item.eval_path, item.sample_id)
        sample = _live_sample(db, run, path, sample_id, item.epoch)
        sample.task = item.task or sample.task
        if item.eval is not None and _keep_header(db, run, path, item.eval):
            headed.add(path)
        if sample.state == "dropped":
            continue
        ended = item.state != "running" and sample.state != item.state
        sample.state = item.state
        sample.ended_at = None if item.state == "running" else (sample.ended_at or now)
        if ended and sample.last_seq:
            parse_again(db, sample.id, LiveSample.last_seq)  # its last parse reads its scores and output
            queue_parse(db, settings, run.id)
    if headed:
        # samples parsed before their log's header came are named and described from it now, and the parse
        # renames other logs' samples whose names it changes (`cosmos.live_parse.rename_logs`)
        parse_logs_again(db, run.id, sorted(headed))
        queue_parse(db, settings, run.id)
    set_live(run, last_event_at=iso(now), stream="on")
    refresh_counts(db, run)
    announce(db, "run_live", run=run)
    db.commit()
    return Response(status_code=204)


# --- events -----------------------------------------------------------------------------------


Line = tuple[tuple[str, str, int], int, bytes]
"""(sample key, seq, the line as received)."""


def _unzip(body: bytes) -> bytes:
    """The body unzipped: every gzip member in turn (RFC 1952 allows several), at most MAX_UNZIPPED_BYTES in
    all."""
    if body[:2] != b"\x1f\x8b":
        raise HTTPException(400, "the body must be gzip NDJSON")
    out = bytearray()
    rest = body
    while rest:
        if rest[:2] != b"\x1f\x8b":
            raise HTTPException(400, "the body has data after its gzip stream")
        unzip = zlib.decompressobj(wbits=31)
        try:
            out += unzip.decompress(rest, MAX_UNZIPPED_BYTES + 1 - len(out))
        except zlib.error:
            raise HTTPException(400, "the body is not valid gzip") from None
        if len(out) > MAX_UNZIPPED_BYTES or unzip.unconsumed_tail:
            raise HTTPException(413, f"a batch expands to at most {MAX_UNZIPPED_BYTES // 1024 // 1024} MB")
        if not unzip.eof:
            raise HTTPException(400, "the body is cut short (incomplete gzip)")
        rest = unzip.unused_data
    return bytes(out)


def _parse_lines(data: bytes) -> list[Line]:
    """Each non-empty line's sample, seq and bytes; 400 for a line that is not `{sample, seq, event}`."""
    lines: list[Line] = []
    for number, raw in enumerate(data.split(b"\n"), start=1):
        if not raw.strip():
            continue
        if len(lines) >= MAX_BATCH_EVENTS:
            raise HTTPException(413, f"a batch holds at most {MAX_BATCH_EVENTS} events")
        try:
            item = json.loads(raw)
        except ValueError:
            raise HTTPException(400, f"line {number}: not JSON") from None
        if not isinstance(item, dict) or set(item) != {"sample", "seq", "event"}:
            raise HTTPException(400, f"line {number}: must be an object with sample, seq and event")
        sample, seq, event = item["sample"], item["seq"], item["event"]
        if (
            not isinstance(sample, list)
            or len(sample) != 3
            or not isinstance(sample[0], str)
            or not isinstance(sample[1], str | int)
            or isinstance(sample[1], bool)
            or not isinstance(sample[2], int)
            or isinstance(sample[2], bool)
            or not 0 <= sample[2] <= 1_000_000
        ):
            raise HTTPException(400, f"line {number}: sample must be [eval_path, sample_id, epoch]")
        if not isinstance(seq, int) or isinstance(seq, bool) or not 1 <= seq <= MAX_SEQ:
            raise HTTPException(400, f"line {number}: seq must be a positive integer")
        if not isinstance(event, dict):
            raise HTTPException(400, f"line {number}: event must be an object")
        # R9: a secret in the sample key itself refuses the batch before the key is stored or echoed
        if label := scan_text(json.dumps(sample)):
            raise HTTPException(
                422,
                f"line {number}: the sample key contains a secret matching pattern {label}; "
                "the batch is refused",
            )
        path, sample_id = _sample_key(sample[0], sample[1])
        lines.append(((path, sample_id, sample[2]), seq, raw))
    return lines


def _drop(db: Session, run: Run, sample: LiveSample) -> None:
    """End a sample's stream (a secret, a cap): committed, so it holds although the request fails."""
    sample.state = "dropped"
    sample.ended_at = sample.ended_at or utcnow()
    refresh_counts(db, run)
    announce(db, "run_live", run=run)
    db.commit()


def _where(key: tuple[str, str, int]) -> str:
    return f"{key[0]}: sample {key[1]} epoch {key[2]}"


def store_events(db: Session, settings: Settings, key: RunKey, slug: str, body: bytes) -> dict:
    """Store a batch (see `post_events`); runs in a worker thread."""
    lines = _parse_lines(_unzip(body))
    run = _keyed_run(db, settings, key, slug)
    # R9: the whole batch is scanned before any of it is stored; a hit ends that sample's stream
    for sample_key, _seq, raw in lines:
        if label := scan_text(raw):
            _drop(db, run, _live_sample(db, run, *sample_key))
            raise HTTPException(
                422,
                f"{_where(sample_key)}: an event contains a secret matching pattern {label}; "
                "the batch is refused and this sample's stream is dropped",
            )

    by_sample: dict[tuple[str, str, int], dict[int, bytes]] = {}
    duplicate = 0
    for sample_key, seq, raw in lines:
        events = by_sample.setdefault(sample_key, {})
        if seq in events:
            duplicate += 1
        else:
            events[seq] = raw
    samples = {sample_key: _live_sample(db, run, *sample_key) for sample_key in by_sample}

    new: dict[tuple[str, str, int], dict[int, bytes]] = {}
    ignored = 0
    for sample_key, events in by_sample.items():
        sample = samples[sample_key]
        if sample.state == "dropped":
            ignored += len(events)  # its stream ended: what still comes for it is not stored
            continue
        stored = set(
            db.scalars(
                select(RunEvent.seq).where(RunEvent.live_sample_id == sample.id, RunEvent.seq.in_(events))
            )
        )
        duplicate += len(stored)
        new[sample_key] = {
            seq: gzip.compress(raw, mtime=0) for seq, raw in events.items() if seq not in stored
        }

    for sample_key, rows in new.items():
        sample = samples[sample_key]
        unzipped = sum(len(by_sample[sample_key][seq]) for seq in rows)
        if sample.bytes + sum(len(data) for data in rows.values()) > settings.live_max_sample_bytes:
            cap, name = settings.live_max_sample_mb, "COSMOS_LIVE_MAX_SAMPLE_MB"
        elif sample.unzipped_bytes + unzipped > settings.live_max_sample_unzipped_bytes:
            cap, name = settings.live_max_sample_unzipped_mb, "COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB"
        else:
            continue
        _drop(db, run, sample)
        raise HTTPException(
            413, f"{_where(sample_key)}: its events pass {cap} MB ({name}); this sample's stream is dropped"
        )
    adding = sum(len(data) for rows in new.values() for data in rows.values())
    adding_unzipped = sum(len(by_sample[key][seq]) for key, rows in new.items() for seq in rows)
    held, held_unzipped = db.execute(
        select(
            func.coalesce(func.sum(LiveSample.bytes), 0),
            func.coalesce(func.sum(LiveSample.unzipped_bytes), 0),
        ).where(LiveSample.run_id == run.id)
    ).one()
    if int(held or 0) + adding > settings.live_max_run_bytes:
        raise HTTPException(
            413, f"run {slug}: its events pass {settings.live_max_run_mb} MB (COSMOS_LIVE_MAX_RUN_MB)"
        )
    if int(held_unzipped or 0) + adding_unzipped > settings.live_max_run_unzipped_bytes:
        raise HTTPException(
            413,
            f"run {slug}: its events pass {settings.live_max_run_unzipped_mb} MB unzipped "
            "(COSMOS_LIVE_MAX_RUN_UNZIPPED_MB)",
        )
    limit = effective_quota(settings, run.project)
    if (
        adding
        and limit is not None
        and usage_bytes(db, [run.project_id]).get(run.project_id, 0) + adding > limit
    ):
        raise HTTPException(507, f"project {run.project.slug} is over its storage quota")

    accepted = 0
    for sample_key, rows in new.items():
        if not rows:
            continue
        sample = samples[sample_key]
        inserted = db.scalars(
            insert(RunEvent)
            .values([{"live_sample_id": sample.id, "seq": seq, "data": data} for seq, data in rows.items()])
            .on_conflict_do_nothing(index_elements=["live_sample_id", "seq"])
            .returning(RunEvent.seq)
        ).all()
        accepted += len(inserted)
        duplicate += len(rows) - len(inserted)
        sample.bytes += sum(len(rows[seq]) for seq in inserted)
        sample.unzipped_bytes += sum(len(by_sample[sample_key][seq]) for seq in inserted)
        sample.last_seq = max(sample.last_seq, *inserted) if inserted else sample.last_seq
        if inserted:
            parse_again(db, sample.id, min(inserted))  # a late batch, below what was parsed, is parsed too
        batch_stored(db, settings, sample)
    set_live(run, last_event_at=iso(utcnow()), stream="on")
    refresh_counts(db, run)
    db.commit()
    return {"accepted": accepted, "duplicate": duplicate, "ignored": ignored}


@router.post("/{slug}/events")
async def post_events(
    slug: str, request: Request, key: RunKeyDep, db: DbSession, settings: SettingsDep
) -> dict:
    """A batch of events: gzip NDJSON, one `{sample: [eval_path, sample_id, epoch], seq, event}` per line, at
    most 4 MB. Idempotent by (sample, seq): a seq stored already counts as `duplicate`; an event of a dropped
    sample is not stored and counts as `ignored`."""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise HTTPException(413, f"a batch is at most {MAX_BODY_BYTES // 1024 // 1024} MB (Content-Length)")
    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_BODY_BYTES:
            raise HTTPException(413, f"a batch is at most {MAX_BODY_BYTES // 1024 // 1024} MB")
        chunks.append(chunk)
    return await run_in_threadpool(store_events, db, settings, key, slug, b"".join(chunks))


# --- end --------------------------------------------------------------------------------------


class LiveRunEnd(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["finished", "cancelled", "error"]


@router.post("/{slug}/end")
def end_live_run(slug: str, body: LiveRunEnd, key: RunKeyDep, db: DbSession, settings: SettingsDep) -> dict:
    """The run ended (its files are still to be uploaded): `live.end_state` is set and the key works for 24
    more hours. A run that is no longer `running`, or that ended before, is left as it is. Answers the run's
    status and the end state it keeps (the first one sent; null for a run that was never ended)."""
    run = _keyed_run(db, settings, key, slug, running=False)
    if run.status == "running" and not (run.live or {}).get("end_state"):
        now = utcnow()
        set_live(run, end_state=body.state, ended_at=iso(now))
        expire_keys(db, run.id, now)
        queue_parse(db, settings, run.id, now)  # whatever is still unparsed gets its provisional parse
        announce(db, "run_live", run=run)
        db.commit()
    return {"status": run.status, "end_state": (run.live or {}).get("end_state")}
