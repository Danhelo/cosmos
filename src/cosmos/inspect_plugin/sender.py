"""The live stream's sender (docs/specs/21-live-runs.md §2, "Never in the way"): a bounded queue that the hooks
put on without waiting, and a daemon thread that posts it to the server with the run key.

A thread with a blocking `httpx.Client` rather than an asyncio task: Inspect may run several event loops over a
process's life (one per `eval()` call, and ma-auto-evals runs one condition per process), and a task bound to
one of them would die with it or block it. The thread outlives the loops, and the hooks only append to a deque.

Every 2 seconds, or as soon as 500 events wait, the thread takes what is queued and posts, in this order: the
samples that started, with those that ended in the batch before (one `…/samples` call), and their events (gzip
NDJSON, split so that no body passes the server's 4 MB, 10,000 lines or 64 MB unzipped). The samples that ended
in a batch with events go with the next batch, after their events; in one without, at once; at the run's end,
at once. Requests are paced to at most BURST + RATE_PER_MINUTE in any minute, under the server's 120 a run key
(COSMOS_LIVE_RATE_PER_MINUTE's default). A request has 10 seconds and 3 tries with backoff (a 429 waits
for its Retry-After); then the stream of every sample in it is dropped with one warning line, and the eval goes
on: the final upload carries those samples whole. A server that cannot be reached (the connection refused or
cut, or 502, 503 or 504 from the proxy in front of it: a restart, a deploy) is an outage, not a failure: the
request is tried again with backoff for up to OUTAGE_SECONDS from the first failure, and the batches after it
wait in the queue, so nothing is lost or sent out of order (the server ignores a `seq` it holds, so a request
that got through before its answer was lost is safe to send again). An outage longer than that drops the
streams of the samples in the request; until the server answers again, each request after it has one try.
409, 413 and 422 are not retried: they end the stream of the sample they name (a 409 that says the run is not
running ends the run's stream). Nor is 507, the project over its storage quota: an answer, not an outage, that
ends the run's stream with one warning line.

What waits during an outage is bounded as always: the queue's MAX_QUEUE_EVENTS and MAX_QUEUE_BYTES (a sample
whose event does not fit loses its stream, never a single event of it), plus the one batch being sent.

The hooks never wait for the thread, except at the run's end (and at exit): the last flush and `POST …/end`
together wait at most END_SECONDS, and every request and backoff of the thread gives up at that deadline, so a
stuck or failing server costs the eval that one bounded wait and nothing per sample.

The run key is a secret. It is held in `_key` and the client's headers only: never printed, logged, put in an
exception message or a repr (spec 20, R10).
"""

from __future__ import annotations

import contextlib
import gzip
import json
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

import httpx

from cosmos import __version__

SampleName = tuple[str, str | int, int]
"""`(eval_path, sample_id, epoch)`: a sample's name on the wire (spec 21 §2.1)."""

MAX_QUEUE_EVENTS = 10_000
MAX_QUEUE_BYTES = 64 * 1024 * 1024
BATCH_SECONDS = 2.0
BATCH_EVENTS = 500
MAX_BODY_BYTES = 4 * 1024 * 1024
"""The server's limits on one batch (`cosmos.api.live_runs`): its gzip body, its lines, its unzipped size."""
MAX_BATCH_LINES = 10_000
MAX_UNZIPPED_BYTES = 64 * 1024 * 1024
MAX_SAMPLES_PER_CALL = 1_000
TIMEOUT_SECONDS = 10.0
TRIES = 3
BACKOFF_SECONDS = (1.0, 2.0)
OUTAGE_SECONDS = 300.0
"""How long the sender keeps trying a server it cannot reach (a restart or a deploy) before it gives up."""
OUTAGE_BACKOFF_SECONDS = (1.0, 2.0, 4.0, 8.0, 10.0)
"""The waits between tries during an outage; the last one repeats."""
OUTAGE_STATUSES = (502, 503, 504)
"""Answers from a proxy whose server is away: an outage, like a refused connection."""
OUTAGE_ERRORS = (httpx.ConnectError, httpx.ConnectTimeout, httpx.RemoteProtocolError)
"""Network errors of a server that is away (refused, unreachable, closed mid-request). A read timeout is not
one: the server is there but slow, and its request has TRIES tries."""
MAX_RETRY_AFTER = 60.0
QUOTA_STATUS = 507
"""The server's answer for a project over its storage quota: not retried, it ends the run's stream."""
RATE_PER_MINUTE = 90
BURST = 10
"""The sender's own pace (a token bucket): what the server allows a key by default is 120 in any minute."""
END_SECONDS = 10.0
"""The most the run's end (or exit) waits for the server in all: the last flush, then `POST …/end`."""
END_RESERVE_SECONDS = 2.0
"""Of END_SECONDS, what the last flush leaves for `POST …/end`."""


def warn(message: str) -> None:
    """One line on stderr. Never given the run key or a token."""
    with contextlib.suppress(Exception):  # a closed stderr at exit
        sys.stderr.write(f"cosmos: {message}\n")
        sys.stderr.flush()


def where(name: SampleName) -> str:
    return f"{name[0]} sample {name[1]} epoch {name[2]}"


def split_batches(
    lines: list[bytes],
    *,
    max_body: int = MAX_BODY_BYTES,
    max_lines: int = MAX_BATCH_LINES,
    max_unzipped: int = MAX_UNZIPPED_BYTES,
) -> tuple[list[tuple[range, bytes]], list[int]]:
    """`lines` as gzip NDJSON bodies within the server's limits: `(the indexes of its lines, body)` in order,
    and the indexes of the lines that cannot travel at all (one line whose gzip alone passes `max_body`, or
    that alone passes `max_unzipped`). A part over a limit is halved until it fits."""
    bodies: list[tuple[range, bytes]] = []
    too_big: list[int] = []

    def add(part: range) -> None:
        if not part:
            return
        if len(part) > max_lines or sum(len(lines[i]) + 1 for i in part) > max_unzipped:
            body = None
        else:
            body = gzip.compress(b"".join(lines[i] + b"\n" for i in part), mtime=0)
            if len(body) <= max_body:
                bodies.append((part, body))
                return
        if len(part) == 1:
            too_big.append(part[0])
            return
        half = len(part) // 2
        add(part[:half])
        add(part[half:])

    add(range(len(lines)))
    return bodies, too_big


@dataclass
class State:
    """A sample started, ended or was dropped: one item of `POST …/samples`."""

    name: SampleName
    body: dict[str, Any]

    @property
    def starting(self) -> bool:
        return self.body.get("state") == "running"


@dataclass
class Line:
    """One event on the wire: `{sample, seq, event}` as NDJSON bytes."""

    name: SampleName
    data: bytes


@dataclass
class _Answer:
    response: httpx.Response | None
    problem: str = ""
    """Why there is no response: the last error after every try."""


@dataclass
class Sender:
    """The queue and the thread of one live run in this process. `url` is the server, `slug` the run."""

    url: str
    slug: str
    _key: str = field(repr=False)
    on_drop: Callable[[SampleName], None] | None = field(default=None, repr=False)
    max_events: int = 0
    max_bytes: int = 0
    timeout: float = 0.0
    """The queue's bounds and a request's timeout; 0 takes the module's (MAX_QUEUE_EVENTS, MAX_QUEUE_BYTES,
    TIMEOUT_SECONDS), read when the sender is made."""
    off: bool = False
    """The run's stream ended (refused key, the run not running): nothing more is queued or sent."""
    cut: bool = False
    """The run's stream was ended by an answer that leaves the run running (its cap, the project's quota):
    `off`, but the run's end is still told (`end`), so the run does not stay open with a live key."""

    def __post_init__(self) -> None:
        self.max_events = self.max_events or MAX_QUEUE_EVENTS
        self.max_bytes = self.max_bytes or MAX_QUEUE_BYTES
        self.timeout = self.timeout or TIMEOUT_SECONDS
        self._cond = threading.Condition()
        self._items: deque[State | Line] = deque()
        self._events = 0
        self._bytes = 0
        self._busy = False
        self._closing = False
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self.dropped: set[SampleName] = set()
        self._warned: set[str] = set()
        self._client: httpx.Client | None = None
        self._deadline: float | None = None
        """Set at the run's end: every request and backoff gives up at this `time.monotonic()`."""
        self._held: list[State] = []
        """Samples that ended in the last batch with events: sent with the next batch's starts."""
        self._tokens = float(BURST)
        self._paced = time.monotonic()
        self._down_since: float | None = None
        """When the outage began (`time.monotonic()`); None while the server answers."""

    def __repr__(self) -> str:
        return f"Sender(url={self.url!r}, slug={self.slug!r}, off={self.off})"

    # --- the hooks' side: never waits, never raises -----------------------------------------------

    def start(self) -> None:
        self._client = httpx.Client(
            base_url=self.url,
            headers={"Authorization": f"Bearer {self._key}", "User-Agent": f"cosmos-inspect/{__version__}"},
            timeout=httpx.Timeout(self.timeout),
            follow_redirects=False,
        )
        self._thread = threading.Thread(target=self._loop, name="cosmos-live", daemon=True)
        self._thread.start()

    def warn_once(self, kind: str, message: str) -> None:
        if kind not in self._warned:
            self._warned.add(kind)
            warn(message)

    def put_state(self, name: SampleName, body: dict[str, Any]) -> None:
        with self._cond:
            if self.off or (name in self.dropped and body.get("state") != "dropped"):
                return
            self._items.append(State(name, body))

    def put_event(self, name: SampleName, data: bytes) -> bool:
        """Queue one event; False when it was not (the run's or the sample's stream is off, or the queue is
        full, which drops the sample's stream)."""
        with self._cond:
            if self.off or name in self.dropped:
                return False
            if self._events + 1 > self.max_events or self._bytes + len(data) > self.max_bytes:
                full = True
            else:
                full = False
                self._items.append(Line(name, data))
                self._events += 1
                self._bytes += len(data)
                ready = self._events >= BATCH_EVENTS
        if full:
            self.drop(
                [name],
                "queue",
                f"the live stream's queue is full ({self.max_events} events or "
                f"{self.max_bytes // 1024 // 1024} MB waiting); dropping the stream of {where(name)}; "
                "the eval goes on and the upload will carry it",
            )
            return False
        if ready:
            self._wake.set()
        return True

    def drop(self, names: Iterable[SampleName], kind: str, message: str, *, announce: bool = True) -> None:
        """End the streams of `names`: their queued events go, nothing more of theirs is queued, and the server
        is told (`dropped`) when `announce`. One warning line per `kind`."""
        names = [name for name in names if name not in self.dropped]
        if not names:
            return
        with self._cond:
            self.dropped.update(names)
            kept: deque[State | Line] = deque()
            for item in self._items:
                if isinstance(item, Line) and item.name in self.dropped:
                    self._events -= 1
                    self._bytes -= len(item.data)
                else:
                    kept.append(item)
            self._items = kept
            if announce and not self.off:
                # a `running` still queued is not sent now: the log's header it may carry goes with the drop
                headers = {
                    item.name: item.body["eval"]
                    for item in kept
                    if isinstance(item, State) and item.name in names and "eval" in item.body
                }
                for name in names:
                    extra = {"eval": headers[name]} if name in headers else {}
                    self._items.append(State(name, _state(name, "dropped", **extra)))
        for name in names:
            if self.on_drop is not None:
                self.on_drop(name)
        self.warn_once(kind, message)

    def stop_run(self, message: str, *, cut: bool = False) -> None:
        """The run's stream ends: everything queued goes, nothing more is sent. `cut`: the run stays running
        on the server, and its end is still told."""
        with self._cond:
            if self.off:
                return
            self.off = True
            self.cut = cut
            self._items.clear()
            self._held.clear()
            self._events = self._bytes = 0
            self._cond.notify_all()
        warn(message)

    def wake(self) -> None:
        """Send what is queued now rather than at the next batch (never waits)."""
        self._wake.set()

    def flush(self, until: float) -> bool:
        """Wait until `until` (a `time.monotonic()`) at most for everything queued to be sent (or given up); True
        when it was. From then on the thread's requests and backoffs give up at `until`: only the run's end
        flushes."""
        if self._thread is None:
            return True
        self._deadline = deadline = until
        self._wake.set()
        with self._cond:
            while self._items or self._busy or self._held:
                left = deadline - time.monotonic()
                if left <= 0 or not self._thread.is_alive():
                    return False
                self._cond.wait(min(left, 0.5))
                if self._items:
                    self._wake.set()
        return True

    def close(self, wait: float = 1.0) -> None:
        """Stop the thread once the queue is empty (call `flush` first), waiting for it at most `wait` seconds,
        and close the client."""
        self._closing = True
        self._wake.set()
        if self._thread is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout=max(wait, 0.0))
        if self._client is not None and (self._thread is None or not self._thread.is_alive()):
            self._client.close()

    # --- the thread's side ------------------------------------------------------------------------

    def _loop(self) -> None:
        while True:
            self._wake.wait(BATCH_SECONDS)
            self._wake.clear()
            with self._cond:
                items = list(self._items)
                self._items.clear()
                self._events = self._bytes = 0
                self._busy = bool(items or self._held)
            try:
                if (items or self._held) and not self.off:
                    self._send(items)
            except Exception as exc:  # noqa: BLE001 - the thread must outlive any surprise
                self.warn_once("bug", f"the live stream failed ({exc.__class__.__name__}); it goes on")
            finally:
                with self._cond:
                    self._busy = False
                    self._cond.notify_all()
            if self._closing and not self._items and not self._held:
                return

    def _send(self, items: list[State | Line]) -> None:
        """One batch: one `…/samples` call (the samples that ended in the batch before, then those that
        started), the events, and the samples that ended: held for the next batch when the batch had events
        and the run's end has not come."""
        starting = [item for item in items if isinstance(item, State) and item.starting]
        lines = [item for item in items if isinstance(item, Line)]
        ending = [item for item in items if isinstance(item, State) and not item.starting]
        held, self._held = self._held, []
        if not lines:
            self._send_states(held + starting + ending)
            return
        self._send_states(held + starting)
        self._send_lines(lines)
        if self._deadline is None and not self._closing:
            self._held = ending
        else:
            self._send_states(ending)

    def _send_states(self, states: list[State]) -> None:
        states = [s for s in states if s.name not in self.dropped or s.body.get("state") == "dropped"]
        for start in range(0, len(states), MAX_SAMPLES_PER_CALL):
            if self.off:
                return
            part = states[start : start + MAX_SAMPLES_PER_CALL]
            answer = self._post(f"/api/live-runs/{self.slug}/samples", json=[s.body for s in part])
            names = sorted({s.name for s in part if s.body.get("state") != "dropped"}, key=str)
            if answer.response is None:
                self.drop(names, "unreachable", self._unreachable(answer.problem, len(names)), announce=False)
            elif not answer.response.is_success:
                self._refused(answer.response, names, "samples")

    def _send_lines(self, lines: list[Line]) -> None:
        lines = [line for line in lines if line.name not in self.dropped]
        if not lines or self.off:
            return
        bodies, too_big = split_batches([line.data for line in lines])
        if too_big:
            names = sorted({lines[i].name for i in too_big}, key=str)
            self.drop(
                names, "too-big", f"an event of {where(names[0])} is too big to stream; its stream ends"
            )
        for part, body in bodies:
            if self.off:
                return
            chunk = [lines[i] for i in part]
            names = sorted({line.name for line in chunk if line.name not in self.dropped}, key=str)
            if len(names) < len({line.name for line in chunk}):  # a sample of it was dropped meanwhile
                chunk = [line for line in chunk if line.name in names]
                for _, again in split_batches([line.data for line in chunk])[0]:
                    self._send_body(again, names, chunk)
            elif names:
                self._send_body(body, names, chunk)

    def _send_body(self, body: bytes, names: list[SampleName], chunk: list[Line]) -> None:
        answer = self._post(
            f"/api/live-runs/{self.slug}/events",
            content=body,
            headers={"Content-Type": "application/gzip"},
        )
        response = answer.response
        if response is None:
            self.drop(names, "unreachable", self._unreachable(answer.problem, len(names)), announce=False)
            return
        if response.is_success:
            return
        if response.status_code in (413, 422) and len(names) > 1:
            # one sample's events were refused, and with them the others' in this body: each on its own
            for name in names:
                own = [line for line in chunk if line.name == name]
                for _, part in split_batches([line.data for line in own])[0]:
                    if name in self.dropped or self.off:
                        break
                    self._send_body(part, [name], own)
            return
        self._refused(response, names, "events")

    def _refused(self, response: httpx.Response, names: list[SampleName], what: str) -> None:
        status, detail = response.status_code, _detail(response)
        if status in (401, 403) or (status == 409 and ("not running" in detail or "turned off" in detail)):
            self.stop_run(
                f"the server ended this run's live stream (HTTP {status}: {detail}); the eval goes on"
            )
            return
        if status == 413 and f"run {self.slug}" in detail:
            self.stop_run(
                f"the server ended this run's live stream (HTTP 413: {detail}); the eval goes on", cut=True
            )
            return
        if status == QUOTA_STATUS:  # an answer, not an outage: the status decides, not the detail's wording
            self.stop_run(
                f"the project is over its storage quota on {self.url} (HTTP 507); this run's live stream ends "
                "and the eval goes on, but the upload at the end will be refused too unless space is freed",
                cut=True,
            )
            return
        # 409, 413, 422 and the rest: the server refused what it was given for these samples
        self.drop(
            names,
            f"refused-{status}",
            f"the server refused {what} of {where(names[0])}"
            f"{f' and {len(names) - 1} more sample(s)' if len(names) > 1 else ''} (HTTP {status}: {detail}); "
            "their live stream ends, the eval goes on",
            announce=status not in (413, 422),  # the server dropped them itself
        )

    def _unreachable(self, problem: str, count: int) -> str:
        return (
            f"cannot reach {self.url} for the live stream ({problem}); dropping the stream of {count} "
            "sample(s); the eval goes on and the upload will carry them"
        )

    def _post(self, path: str, **kwargs: Any) -> _Answer:
        """POST until it is answered: a network error, a timeout or a 5xx has up to TRIES tries with a backoff,
        a 429 waits for its Retry-After, and an outage (OUTAGE_ERRORS, OUTAGE_STATUSES) is tried again until
        OUTAGE_SECONDS after it began; any other answer is returned as it is, a 507 (the quota) too. Every wait
        gives up at the run's end's deadline."""
        assert self._client is not None
        problem = ""
        failures = outages = 0
        while True:
            left = self._left()
            if left is not None and left <= 0:
                problem = problem or "no time left at the run's end"
                break
            timeout = self.timeout if left is None else min(self.timeout, left)
            self._pace(left)
            down = False
            wait = BACKOFF_SECONDS[min(failures, len(BACKOFF_SECONDS) - 1)]
            try:
                response = self._client.post(path, timeout=timeout, **kwargs)
            except httpx.HTTPError as exc:
                problem = exc.__class__.__name__  # never its message: httpx quotes a bad header value (R10)
                down = isinstance(exc, OUTAGE_ERRORS)
            else:
                if response.status_code == 429:
                    problem = "HTTP 429"
                    wait = _retry_after(response, wait)
                elif response.status_code in OUTAGE_STATUSES:
                    problem = f"HTTP {response.status_code}"
                    down = True
                elif response.status_code >= 500 and response.status_code != QUOTA_STATUS:
                    problem = f"HTTP {response.status_code}"
                else:
                    self._down_since = None
                    return _Answer(response)
            if down:
                now = time.monotonic()
                if self._down_since is None:
                    self._down_since = now
                if now - self._down_since >= OUTAGE_SECONDS:
                    break  # too long: this request gives up, and the next ones have one try until it answers
                wait = OUTAGE_BACKOFF_SECONDS[min(outages, len(OUTAGE_BACKOFF_SECONDS) - 1)]
                outages += 1
            else:
                failures += 1
                if failures >= TRIES:
                    break
            if self.off:
                break
            left = self._left()
            if left is not None and wait >= left:
                break
            self._nap(wait)
        return _Answer(None, problem)

    def _nap(self, seconds: float) -> None:
        """Sleep `seconds`, waking early when the run's end's deadline (set meanwhile too) passes or the run's
        stream is off."""
        until = time.monotonic() + seconds
        while not self.off:
            now = time.monotonic()
            left = self._left()
            stop = until if left is None else min(until, now + left)
            if now >= stop:
                return
            time.sleep(min(stop - now, 0.25))

    def _pace(self, left: float | None) -> None:
        """Wait for the next request's turn (at most `left` seconds, at the run's end)."""
        rate = RATE_PER_MINUTE / 60.0
        now = time.monotonic()
        self._tokens = min(float(BURST), self._tokens + (now - self._paced) * rate)
        self._paced = now
        if self._tokens < 1:
            wait = (1 - self._tokens) / rate
            time.sleep(wait if left is None else max(min(wait, left), 0.0))
            self._tokens, self._paced = 1.0, time.monotonic()
        self._tokens -= 1

    def _left(self) -> float | None:
        """The seconds left before the run's end's deadline; None before the run's end."""
        return None if self._deadline is None else self._deadline - time.monotonic()

    def end(self, state: str, until: float) -> str | None:
        """Tell the server the run ended (`finished`, `cancelled` or `error`), giving up at `until`: its status,
        or None."""
        if self._client is None:
            return None
        self._deadline = until
        answer = self._post(f"/api/live-runs/{self.slug}/end", json={"state": state})
        if answer.response is None:
            warn(f"could not tell {self.url} that the run ended ({answer.problem}); the upload will")
            return None
        if not answer.response.is_success:
            warn(f"the server refused the end of the run (HTTP {answer.response.status_code})")
            return None
        try:
            return str(answer.response.json().get("status"))
        except (ValueError, AttributeError):
            return None


def _state(name: SampleName, state: str, **extra: Any) -> dict[str, Any]:
    return {"eval_path": name[0], "sample_id": name[1], "epoch": name[2], "state": state, **extra}


def _retry_after(response: httpx.Response, default: float) -> float:
    try:
        return min(max(float(response.headers.get("retry-after", default)), 0.0), MAX_RETRY_AFTER)
    except ValueError:
        return default


def _detail(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return response.text.strip()[:300] or response.reason_phrase
    detail = body.get("detail") if isinstance(body, dict) else body
    return (detail if isinstance(detail, str) else json.dumps(detail))[:300]
