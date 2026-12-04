"""What the hooks do once streaming is switched on (docs/specs/21-live-runs.md §2): one live run per
invocation, each sample's events packed and scanned and queued, and the run ended.

- **Open or join.** A process that finds `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` joins that run and never ends
  it. Otherwise the first task's start opens one (`POST /api/live-runs`, with a manifest built as
  `cosmos upload` builds one for a folder without `manifest.json`), puts both variables into `os.environ` for
  the processes it starts, and ends the run at `on_run_end` (or `on_eval_set_end`), or at exit when neither
  came.
- **A sample's name** is `[eval_path, sample_id, epoch]` (§2.1). Inspect's hook data does not say where the
  log is, so it comes from Inspect's active sample (`inspect_ai.log._samples.sample_active()`, a private module:
  every use is guarded), which is set in `on_sample_start`, `on_sample_event` and `on_sample_end`. Without it
  the log is named `<task>_<eval_id>.eval`, with one warning.
- **An event** is dumped to JSON as the log holds it (`exclude_none`), packed with `cosmos.livewire.pack`
  (each message and tool definition once per sample), scanned (`cosmos.scan.scan_text`; a hit ends that
  sample's stream and names the pattern, never the match: spec 20, R9) and queued with the sample's next
  `seq`. Inspect hands some events to the hook twice (a model event, once when it completes and once more);
  an event whose uuid and JSON were sent already is not sent again.

Nothing here may block the eval or raise into it: each hook body is wrapped, network calls run in the sender's
thread or in a worker thread, and every wait is bounded.
"""

from __future__ import annotations

import asyncio
import atexit
import contextlib
import functools
import hashlib
import json
import os
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

import anyio
import httpx

from cosmos import __version__, livewire
from cosmos.inspect_plugin import LIVE_RUN, RUN_KEY, STREAM
from cosmos.inspect_plugin import sender as sending
from cosmos.inspect_plugin.sender import (
    SampleName,
    Sender,
    _detail,
    _state,
    warn,
    where,
)
from cosmos.scan import LIVE_SLUG, live_slug_problem, scan_text

LIVE_ROOT = "COSMOS_LIVE_ROOT"
MAX_HEADER_BYTES = 64 * 1024
"""A log's header (its eval spec) travels only when it is at most this big (the server's limit)."""
MAX_ERROR_CHARS = 20_000
CUT_STATE = "error"
"""The end state of a run whose stream the server cut (its cap, the project's quota): `end` takes
`finished`, `cancelled` or `error` only, and the run did not stream to its end."""
EARLY_EVENTS = 100
"""At most this many events of a sample's transcript from before its start are sent."""
NAME = re.compile(r"[A-Za-z0-9_-]+")
"""What a run key looks like (`cosmos live open` prints it unquoted). A slug has its own, stricter shape
(`cosmos.scan.LIVE_SLUG`), so a key in the slug's place is refused before it goes into a URL."""


@dataclass(frozen=True)
class Config:
    """Where to stream to: the server, and either a token to open a run or the run to join."""

    url: str
    token: str | None = field(default=None, repr=False)
    slug: str | None = None
    key: str | None = field(default=None, repr=False)

    @property
    def joins(self) -> bool:
        return bool(self.slug and self.key)


@functools.lru_cache(maxsize=8)
def _config(environ: tuple[str | None, ...]) -> Config | None:
    stream, url, token, slug, key, _config_file = environ
    try:
        from cosmos import cli

        stored = cli.load_config() if not (url and (token or (slug and key))) else {}
    except Exception:  # noqa: BLE001 - an unreadable config reads as none: `enabled()` must not raise
        stored = {}
    url = (url or stored.get("url") or "").strip().rstrip("/")
    if not url:
        return None
    if slug and key:
        slug, key = slug.strip(), key.strip()
        if problem := live_slug_problem(slug, LIVE_RUN):  # never quoted or sent: it may be the run key
            warn(f"{problem}; not streaming")
            return None
        if not NAME.fullmatch(key):  # never quoted
            warn(f"{RUN_KEY} is not a live run's key; not streaming")
            return None
        return Config(url, slug=slug, key=key)
    token = token or stored.get("token")
    if stream == "1" and token:
        return Config(url, token=token.strip())
    return None


def config() -> Config | None:
    """The stream's settings from the environment and `cosmos login`'s config, as the CLI finds them; None when
    it is off."""
    environ = os.environ
    return _config(
        (
            (environ.get(STREAM) or "").strip(),
            environ.get("COSMOS_URL") or None,
            environ.get("COSMOS_TOKEN") or None,
            environ.get(LIVE_RUN) or None,
            environ.get(RUN_KEY) or None,
            environ.get("COSMOS_CONFIG"),
        )
    )


def inspect_version() -> str | None:
    try:
        from importlib.metadata import version

        return version("inspect-ai")
    except Exception:  # noqa: BLE001 - not installed, or metadata Python cannot read
        return None


def eval_path(location: str, root: str | None) -> str:
    """The log's path under the run folder `root`, with `/`; its file name when there is no root or the log is
    outside it (§2.1)."""
    path = location.removeprefix("file://")
    name = PurePosixPath(path.replace("\\", "/")).name or path
    if not root:
        return name
    for resolve in (os.path.abspath, os.path.realpath):  # Inspect resolves a relative log_dir's symlinks
        with contextlib.suppress(ValueError):
            return Path(resolve(path)).relative_to(Path(resolve(root))).as_posix()
    return name


def _active() -> Any:
    """Inspect's active sample: the sample this hook call runs for (a private module: guarded)."""
    try:
        from inspect_ai.log._samples import sample_active

        return sample_active()
    except Exception:  # noqa: BLE001 - a private API that may change: without it, the fallback name
        return None


def _earlier_events() -> list[Any]:
    """The events the active sample's transcript holds already (at its start: its `init` span)."""
    try:
        events = _active().transcript.events
        return [events[i] for i in range(min(len(events), EARLY_EVENTS))]
    except Exception:  # noqa: BLE001 - a private API that may change: the stream then starts later
        return []


def _active_location() -> str | None:
    """The log file of the sample this hook call runs for."""
    location = getattr(_active(), "log_location", None)
    return location if isinstance(location, str) and location else None


@dataclass
class _Eval:
    """One task's log: its header and whether a sample of it was announced yet."""

    task: str
    header: dict[str, Any] | None
    announced: set[str] = field(default_factory=set)


@dataclass
class _Sample:
    name: SampleName
    seq: int = 0
    sent: set[str] = field(default_factory=set)
    """The digests of the messages and tool definitions this sample's stream holds (livewire)."""
    seen: dict[str, str] = field(default_factory=dict)
    """Event uuid -> digest of its JSON as sent: an event Inspect hands over twice travels once."""
    dropped: bool = False


def _guarded(fn: Any) -> Any:
    """A hook body that never raises into the eval: a failure is one warning line, and the stream goes on."""

    @functools.wraps(fn)
    async def wrapper(self: Live, data: Any) -> None:
        try:
            await fn(self, data)
        except Exception as exc:  # noqa: BLE001 - the eval never sees the stream's failures
            self.warn_once(
                f"hook-{fn.__name__}", f"the live stream's {fn.__name__} failed ({exc.__class__.__name__})"
            )

    return wrapper


class Live:
    """The process's live stream: at most one run at a time."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._atexit = False
        self._pid = os.getpid()
        self.reset()
        if hasattr(os, "register_at_fork"):
            os.register_at_fork(after_in_child=self._forked)

    def _forked(self) -> None:
        """In a forked child: the parent's stream is not this process's (its thread did not come along). The
        child neither sends for it nor ends it; the variables stay, so an eval it runs joins the run."""
        self._lock = threading.Lock()
        self._pid = os.getpid()
        self.reset()

    def reset(self) -> None:
        self.sender: Sender | None = None
        self.opener = False
        self.failed = False
        """Opening failed: no stream for this invocation."""
        self.ended = False
        self.in_eval_set = False
        self.task_count = 0
        self.evals: dict[str, _Eval] = {}
        self.samples: dict[str, _Sample] = {}
        self._exported: tuple[str, str] | None = None
        self._warned: set[str] = set()

    def __repr__(self) -> str:
        slug = self.sender.slug if self.sender else None
        return f"Live(run={slug!r}, opener={self.opener}, failed={self.failed})"

    def enabled(self) -> bool:
        try:
            return config() is not None
        except Exception:  # noqa: BLE001 - Inspect calls this all the time: off rather than raise
            return False

    def warn_once(self, kind: str, message: str) -> None:
        if kind not in self._warned:
            self._warned.add(kind)
            warn(message)

    # --- open, join, end --------------------------------------------------------------------------

    def ensure_open(self, samples_total: int | None = None) -> Sender | None:
        """The run's sender: joined or opened on first use. Blocks (call it in a worker thread)."""
        with self._lock:
            if self.sender is not None or self.failed:
                return self.sender
            settings = config()
            if settings is None:
                self.failed = True
                return None
            if settings.joins:
                assert settings.slug is not None and settings.key is not None
                self.sender = self._start(settings.url, settings.slug, settings.key)
                return self.sender
            try:
                opened = self._open(settings, samples_total)
            except Exception as exc:  # noqa: BLE001 - e.g. an unreadable manifest.json: no stream, the eval goes on
                warn(f"cannot open a live run ({exc.__class__.__name__}: {exc}); not streaming")
                opened = None
            if opened is None:
                self.failed = True
                return None
            slug, key, url = opened
            os.environ[LIVE_RUN], os.environ[RUN_KEY] = slug, key
            self._exported = (slug, key)
            self.opener = True
            self.sender = self._start(settings.url, slug, key)
            warn(f"live at {url}")
            return self.sender

    def _start(self, url: str, slug: str, key: str) -> Sender:
        sender = Sender(url, slug, key, on_drop=self._dropped)
        sender.start()
        if not self._atexit:
            atexit.register(self.at_exit)
            self._atexit = True
        return sender

    def _open(self, settings: Config, samples_total: int | None) -> tuple[str, str, str] | None:
        manifest = live_manifest()
        if label := scan_text(json.dumps(manifest, default=str)):
            warn(f"the run's manifest contains something matching secret pattern {label}; not streaming")
            return None
        body: dict[str, Any] = {
            "manifest": manifest,
            "client": {"inspect": inspect_version(), "plugin": __version__},
        }
        if samples_total is not None:
            body["samples_total"] = samples_total
        try:
            response = httpx.post(
                f"{settings.url}/api/live-runs",
                json=body,
                headers={
                    "Authorization": f"Bearer {settings.token}",
                    "User-Agent": f"cosmos-inspect/{__version__}",
                },
                timeout=httpx.Timeout(sending.TIMEOUT_SECONDS),
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            warn(
                f"cannot open a live run at {settings.url} ({exc.__class__.__name__}); not streaming, "
                "the eval goes on"
            )
            return None
        if not response.is_success:
            warn(
                f"the server refused to open a live run (HTTP {response.status_code}: {_detail(response)}); "
                "not streaming, the eval goes on"
            )
            return None
        try:
            data = response.json()
            slug, key, url = data["run_slug"], data["run_key"], data.get("url") or settings.url
        except (ValueError, KeyError, TypeError):
            warn("the server's answer to opening a live run has no run and key; not streaming")
            return None
        if not (
            isinstance(slug, str)
            and isinstance(key, str)
            and LIVE_SLUG.fullmatch(slug)
            and NAME.fullmatch(key)
        ):
            warn("the server's answer to opening a live run has no run and key; not streaming")
            return None
        return slug, key, str(url)

    def end(self, state: str) -> None:
        """The opener's end of the run: flush, `POST …/end`, and the variables go from the environment, so that a
        later run in this process opens its own. A process that joined only flushes. All of it waits at most
        `sender.END_SECONDS`."""
        sender = self.sender
        if sender is None or self._pid != os.getpid():  # a forked child's copy of its parent's stream
            return
        deadline = time.monotonic() + sending.END_SECONDS
        reserve = sending.END_RESERVE_SECONDS if self.opener and not self.ended else 0.0
        sender.flush(until=deadline - reserve)
        if self.opener and not self.ended:
            self.ended = True
            if sender.cut:  # the run's cap or the quota cut the stream: the run is told it ended, as `error`
                sender.end(CUT_STATE, until=deadline)
            elif not sender.off:  # off: the server refused the key, or the run is no longer running
                sender.end(state, until=deadline)
        sender.close(wait=min(1.0, deadline - time.monotonic()))
        if self._exported is not None:
            slug, key = self._exported
            if os.environ.get(LIVE_RUN) == slug:
                os.environ.pop(LIVE_RUN, None)
            if os.environ.get(RUN_KEY) == key:
                os.environ.pop(RUN_KEY, None)
        warned = self._warned
        self.reset()
        self._warned = warned

    def at_exit(self) -> None:
        """At exit: what is queued gets a last chance, and a run this process opened and did not end ends as
        `error` (its eval never reached `on_run_end`)."""
        with contextlib.suppress(Exception):
            if self.sender is not None:
                self.end("error")

    # --- hooks ------------------------------------------------------------------------------------

    @_guarded
    async def on_eval_set_start(self, data: Any) -> None:
        self.in_eval_set = True

    @_guarded
    async def on_eval_set_end(self, data: Any) -> None:
        self.in_eval_set = False
        await anyio.to_thread.run_sync(self.end, "finished")

    @_guarded
    async def on_run_start(self, data: Any) -> None:
        names = getattr(data, "task_names", None)
        self.task_count = len(names) if isinstance(names, list) else 0

    @_guarded
    async def on_task_start(self, data: Any) -> None:
        spec = getattr(data, "spec", None)
        eval_id = str(getattr(data, "eval_id", "") or getattr(spec, "eval_id", ""))
        task = str(getattr(spec, "task", "") or "task")
        header: dict[str, Any] | None = None
        try:
            header = _as_logged(spec)
            if len(json.dumps(header, default=str).encode()) > MAX_HEADER_BYTES:
                header = None
        except Exception:  # noqa: BLE001 - no header: the provisional parse makes do with the task name
            header = None
        if header is not None and scan_text(json.dumps(header, default=str)):
            header = None  # the server would refuse it; the parse makes do with the task name
        self.evals[eval_id] = _Eval(task=task, header=header)
        total = _samples_total(spec) if self.task_count == 1 else None
        await anyio.to_thread.run_sync(self.ensure_open, total)

    def _sample(self, data: Any) -> _Sample | None:
        """The stream of the sample `data` is about, announced (`running`) the first time it is seen."""
        uuid = str(getattr(data, "sample_id", ""))
        if (known := self.samples.get(uuid)) is not None or self.sender is None:
            return known
        summary = getattr(data, "summary", None)
        if summary is not None:
            sample_id, epoch = summary.id, summary.epoch
        else:  # an event before its sample's start: Inspect's active sample says which
            active = _active()
            sample_id, epoch = (
                getattr(getattr(active, "sample", None), "id", None),
                getattr(active, "epoch", None),
            )
            if sample_id is None or not isinstance(epoch, int):
                return None
        eval_id = str(getattr(data, "eval_id", ""))
        info = self.evals.get(eval_id) or _Eval(task="task", header=None)
        location = _active_location()
        if location is None:
            path = f"{info.task}_{eval_id}.eval"
            self.warn_once(
                "location",
                f"cannot tell where Inspect writes its log; naming it {path} in the live stream "
                "(the upload will name it right)",
            )
        else:
            path = eval_path(location, os.environ.get(LIVE_ROOT))
        sample = _Sample(name=(path, sample_id, int(epoch)))
        self.samples[uuid] = sample
        body = _state(sample.name, "running", task=info.task)
        if path not in info.announced:
            info.announced.add(path)
            if info.header is not None:
                body["eval"] = info.header
        self.sender.put_state(sample.name, body)
        return sample

    def _dropped(self, name: SampleName) -> None:
        for sample in list(self.samples.values()):
            if sample.name == name:
                sample.dropped = True

    @_guarded
    async def on_sample_start(self, data: Any) -> None:
        if self.sender is None and not self.failed:
            await anyio.to_thread.run_sync(self.ensure_open, None)
        if self.sender is None or self.sender.off or (sample := self._sample(data)) is None:
            return
        # Inspect hands a sample's events to the hooks from when its solvers start: the ones before (its
        # `init` span and `sample_init`, which holds the sample's input) come from its transcript
        for event in _earlier_events():
            self._queue(self.sender, sample, event)

    @_guarded
    async def on_sample_attempt_start(self, data: Any) -> None:
        """A sample tried again (`retry_on_error`) keeps its uuid, and its log holds the last try only. The
        server keeps every event it got, so the stream cannot become that log: it ends here, and the upload
        carries the sample."""
        attempt = getattr(data, "attempt", 1)
        sample = self.samples.get(str(getattr(data, "sample_id", "")))
        if (
            self.sender is None
            or sample is None
            or sample.dropped
            or not isinstance(attempt, int)
            or attempt < 2
        ):
            return
        self.sender.drop(
            [sample.name],
            "retry",
            f"{where(sample.name)} is tried again (retry_on_error); its live stream ends here, the eval goes on "
            "and the upload will carry the try that counts",
        )

    @_guarded
    async def on_sample_event(self, data: Any) -> None:
        sender = self.sender
        if sender is None or sender.off:
            return
        if (sample := self._sample(data)) is not None:
            self._queue(sender, sample, data.event)

    def _queue(self, sender: Sender, sample: _Sample, event: Any) -> None:
        """Dump, pack, scan and queue one event of `sample` with its next seq."""
        if sample.dropped or getattr(event, "pending", False):
            return
        text = event.model_dump_json(exclude_none=True)
        uuid = getattr(event, "uuid", None)
        fingerprint = hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()
        if uuid:
            if sample.seen.get(uuid) == fingerprint:
                return
            sample.seen[uuid] = fingerprint
        packed = livewire.pack(json.loads(text), sample.sent)
        line = json.dumps(
            {"sample": list(sample.name), "seq": sample.seq + 1, "event": packed},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8", "surrogatepass")
        if label := scan_text(line):
            sender.drop(
                [sample.name],
                f"secret-{sample.name}",
                f"an event of {where(sample.name)} contains something matching secret pattern {label}; "
                "its live stream ends here (the eval goes on, and the upload's scan will see it too)",
            )
            return
        if sender.put_event(sample.name, line):
            sample.seq += 1

    @_guarded
    async def on_sample_end(self, data: Any) -> None:
        sender = self.sender
        if sender is None:
            return
        sample = self.samples.pop(str(getattr(data, "sample_id", "")), None)
        if sample is not None and not sample.dropped and not sender.off:
            error = getattr(getattr(data, "sample", None), "error", None)
            body = _state(sample.name, "error" if error is not None else "done")
            message = getattr(error, "message", None)
            if isinstance(message, str) and message and not scan_text(message):
                body["error"] = message[:MAX_ERROR_CHARS]
            sender.put_state(sample.name, body)
        # no wait: the state rides on the next batch (a slow server must not slow every sample's end)

    @_guarded
    async def on_task_end(self, data: Any) -> None:
        if self.sender is not None:
            self.sender.wake()

    @_guarded
    async def on_run_end(self, data: Any) -> None:
        if self.sender is None:
            if not self.in_eval_set:
                self.failed = False  # the next run in this process tries again
            return
        if self.in_eval_set and self.opener:
            self.sender.wake()  # the run ends at on_eval_set_end
            return
        state = end_state(getattr(data, "exception", None), getattr(data, "logs", None))
        await anyio.to_thread.run_sync(self.end, state)


def end_state(exception: BaseException | None, logs: Any = None) -> str:
    """`finished`, `cancelled` (an interrupt or a cancellation) or `error`, from the run's exception, else from
    its logs' status: Inspect returns a task that failed or was cancelled in its log rather than raising."""
    if exception is None:
        statuses = set()
        with contextlib.suppress(Exception):  # logs of an unknown shape: the run counts as finished
            statuses = {getattr(log, "status", None) for log in logs or ()}
        if "error" in statuses:
            return "error"
        return "cancelled" if "cancelled" in statuses else "finished"
    if isinstance(exception, KeyboardInterrupt):
        return "cancelled"
    if isinstance(exception, asyncio.CancelledError):
        return "cancelled"
    return "error"


def _as_logged(spec: Any) -> dict[str, Any]:
    """An eval spec as the log's header will hold it: Inspect writes null for a value JSON cannot hold (a
    scripted model's `custom_outputs` function in `model_args`), where pydantic alone would raise."""
    from pydantic_core import to_json  # Inspect's own dependency: here only when the plugin is on

    return json.loads(to_json(spec, exclude_none=True, fallback=lambda _value: None))


def _samples_total(spec: Any) -> int | None:
    """The samples a task will run (its sample ids times its epochs), when its spec says."""
    try:
        ids = spec.dataset.sample_ids
        epochs = spec.config.epochs or 1
        return len(ids) * int(epochs) if isinstance(ids, list) else None
    except Exception:  # noqa: BLE001 - an unknown total is allowed
        return None


def live_manifest() -> dict[str, Any]:
    """The run's manifest, built as `cosmos upload` builds one: `manifest.json` in `COSMOS_LIVE_ROOT` when the
    opener set it and one is there, else from git in the working directory; the project as the CLI resolves it."""
    from cosmos import cli

    root = os.environ.get(LIVE_ROOT)
    folder = Path(root) if root else Path(os.devnull)  # not a folder: no manifest.json is read
    manifest = cli.build_manifest(folder, pr=None, sha=None, branch=None, name=None, source="inspect")
    with contextlib.suppress(Exception):
        if (project := cli.resolve_project(None, manifest)) is not None:
            manifest["project"] = project
    return manifest


LIVE = Live()
"""The one live stream of this process."""
