"""The Inspect plugin, work package 21-C (docs/specs/21-live-runs.md §2, §8): a real `inspect_ai.eval()` of a
scripted `mockllm` task with the hook switched on.

Most tests point the hook at `FakeCosmos`, a stdlib HTTP server that answers the live-run endpoints as the
server does and records what it got, and can be told to fail, stall or answer 500. The end-to-end tests at the
bottom run the real app (uvicorn on loopback, the test database) and check what it stored against the finished
logs. The sender is a thread with a blocking client, so it needs a real socket (conftest's `cosmos_server`): the
ASGI TestClient's transport is bound to another event loop.
"""

from __future__ import annotations

import gzip
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import anyio
import pytest

pytest.importorskip("inspect_ai")

from inspect_ai import Task, eval
from inspect_ai.dataset import Sample
from inspect_ai.log import EvalLog, read_eval_log, transcript
from inspect_ai.model import ModelOutput, ModelUsage, get_model
from inspect_ai.scorer import match
from inspect_ai.solver import Generate, Solver, TaskState, generate, solver, use_tools
from inspect_ai.tool import Tool, tool

from cosmos import livewire, logfiles
from cosmos.config import Settings
from cosmos.inspect_plugin import CosmosLive, live, sender


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs on: a server has them off unless COSMOS_LIVE_RUNS is set (spec 20, R16)."""
    return settings.model_copy(update={"live_runs": True})


ROOT = Path(__file__).resolve().parents[1]
KEY = "cosk_abcdefgh_" + "k" * 32
"""The fake server's run key: a planted secret that must never be printed or logged."""
TOKEN = "cos_abcdefgh_" + "t" * 32
SLUG = "fakerun1"
SECRET = "sk-ant-" + "x" * 40
"""An obviously fake provider key that a tool answers with in `secret_task`."""
ENV = ("COSMOS_STREAM", "COSMOS_URL", "COSMOS_TOKEN", "COSMOS_LIVE_RUN", "COSMOS_RUN_KEY", "COSMOS_LIVE_ROOT")
REAL_TIMINGS = {
    name: getattr(sender, name)
    for name in ("BATCH_SECONDS", "BACKOFF_SECONDS", "TIMEOUT_SECONDS", "END_SECONDS")
    if hasattr(sender, name)
}
"""The sender's own timings, before `plugin_env` shortens them."""


# --- the eval ---------------------------------------------------------------------------------


@tool
def lookup() -> Tool:
    async def execute(city: str) -> str:
        """Look a city up.

        Args:
            city: The city's name.
        """
        return f"{city}: population 2.1 million"

    return execute


@tool
def leaky() -> Tool:
    async def execute(city: str) -> str:
        """Look a city up, badly.

        Args:
            city: The city's name.
        """
        return f"{city}: the key is {SECRET}" if city == "Lyon" else f"{city}: fine"

    return execute


def _usage(output: ModelOutput) -> ModelOutput:
    # Set the usage, so mockllm does not count tokens with tiktoken (which downloads its tables).
    output.usage = ModelUsage(input_tokens=10, output_tokens=5, total_tokens=15)
    return output


def scripted(tool_name: str = "lookup") -> Any:
    """A mockllm model that, for every sample in turn, calls the tool twice and then answers: three model calls
    a sample, so the later calls repeat the earlier messages (references on the wire)."""

    def outputs() -> Iterator[ModelOutput]:
        while True:
            for city in ("Paris", "Lyon"):
                yield _usage(ModelOutput.for_tool_call("mockllm/model", tool_name, {"city": city}))
            yield _usage(ModelOutput.from_content("mockllm/model", "42"))

    return get_model("mockllm/model", custom_outputs=outputs())


def city_task(tool_name: str = "lookup", name: str = "cities") -> Task:
    tools = {"lookup": lookup, "leaky": leaky}
    return Task(
        name=name,
        dataset=[
            Sample(id="paris", input="How many?", target="42"),
            Sample(id="lyon", input="And?", target="42"),
        ],
        solver=[use_tools(tools[tool_name]()), generate(tool_calls="loop")],
        scorer=match(),
        epochs=2,
    )


def run_eval(log_dir: Path, task: Task | None = None, *, tool_name: str = "lookup") -> EvalLog:
    """The eval, one sample at a time (so the scripted model's answers go to the sample that asked)."""
    [log] = eval(
        task or city_task(tool_name),
        model=scripted(tool_name),
        log_dir=str(log_dir),
        display="none",
        max_samples=1,
    )
    return log


def outcome(log: EvalLog) -> list[tuple[Any, int, Any, str | None]]:
    """What the eval decided, per sample: id, epoch, score and error."""
    return sorted(
        (
            s.id,
            s.epoch,
            {k: v.value for k, v in (s.scores or {}).items()},
            s.error.message if s.error else None,
        )
        for s in log.samples or []
    )


def logged_events(path: str | Path) -> dict[tuple[Any, int], list[dict[str, Any]]]:
    """Each sample's events as the finished log holds them, as JSON (`exclude_none`), without a model call's
    raw `call` (which the stream leaves out)."""
    log = read_eval_log(str(path), resolve_attachments=True)
    out: dict[tuple[Any, int], list[dict[str, Any]]] = {}
    for sample in log.samples or []:
        events = []
        for event in sample.events:
            data = json.loads(event.model_dump_json(exclude_none=True))
            if data.get("event") == "model":
                data.pop("call", None)
            events.append(data)
        out[(sample.id, sample.epoch)] = events
    return out


def unpacked(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One sample's wire lines, in seq order, unpacked (livewire)."""
    table: dict[str, Any] = {}
    return [livewire.unpack(line["event"], table) for line in sorted(lines, key=lambda line: line["seq"])]


# --- a fake cosmos ----------------------------------------------------------------------------


@dataclass
class FakeCosmos:
    """The live-run endpoints, answered as the server answers them, with what they received kept."""

    url: str = ""
    events: str = "ok"
    """How POST …/events answers: `ok`, `500`, `slow` (waits `delay` seconds), `409`, `413-run` (the run's
    cap), `507` (the project's quota)."""
    delay: float = 0.0
    opens: str = "ok"
    """How POST /api/live-runs answers: `ok` (201 with the run and its key) or `off` (the server's 409 while
    COSMOS_LIVE_RUNS is off)."""
    keyed: str = "ok"
    """How every request with the run key answers first: `ok` (as above), `500`, `503` (a proxy whose server
    is away), or `hang` (no answer until the test ends)."""
    release: threading.Event = field(default_factory=threading.Event)
    requests: list[tuple[str, str, dict[str, str], bytes]] = field(default_factory=list)
    opened: list[dict[str, Any]] = field(default_factory=list)
    samples: list[dict[str, Any]] = field(default_factory=list)
    lines: list[dict[str, Any]] = field(default_factory=list)
    ended: list[str] = field(default_factory=list)
    bodies: list[int] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def by_sample(self) -> dict[tuple[Any, int], list[dict[str, Any]]]:
        out: dict[tuple[Any, int], list[dict[str, Any]]] = {}
        for line in self.lines:
            out.setdefault((line["sample"][1], line["sample"][2]), []).append(line)
        return out

    def answer(self, handler: BaseHTTPRequestHandler) -> tuple[int, Any]:
        path = handler.path
        body = handler.rfile.read(int(handler.headers.get("content-length") or 0))
        with self.lock:
            self.requests.append((handler.command, path, dict(handler.headers), body))
        if path == "/api/live-runs":
            self.opened.append(json.loads(body))
            if self.opens == "off":
                return 409, {"detail": "live runs are turned off on this server (COSMOS_LIVE_RUNS)"}
            return 201, {"run_slug": SLUG, "url": f"{self.url}/runs/{SLUG}", "run_key": KEY}
        if handler.headers.get("authorization") != f"Bearer {KEY}":
            return 401, {"detail": "a live run's endpoints need its run key"}
        if self.keyed == "500":
            return 500, {"detail": "boom"}
        if self.keyed == "503":
            return 503, {"detail": "the server is restarting"}
        if self.keyed == "hang":
            self.release.wait(300)
        if path == f"/api/live-runs/{SLUG}/samples":
            self.samples.extend(json.loads(body))
            return 204, None
        if path == f"/api/live-runs/{SLUG}/events":
            if self.events == "500":
                return 500, {"detail": "boom"}
            if self.events == "slow":
                time.sleep(self.delay)
            if self.events == "409":
                return 409, {
                    "detail": f"run {SLUG} is ready, not running: it takes no more samples or events"
                }
            if self.events == "413-run":
                return 413, {
                    "detail": f"run {SLUG}: its events pass 2 MB unzipped (COSMOS_LIVE_MAX_RUN_UNZIPPED_MB)"
                }
            if self.events == "507":
                return 507, {"detail": "the project is over its storage quota"}
            self.bodies.append(len(body))
            lines = [json.loads(line) for line in gzip.decompress(body).splitlines() if line.strip()]
            with self.lock:
                self.lines.extend(lines)
            return 200, {"accepted": len(lines), "duplicate": 0, "ignored": 0}
        if path == f"/api/live-runs/{SLUG}/end":
            self.ended.append(json.loads(body)["state"])
            return 200, {"status": "running"}
        return 404, {"detail": "Not Found"}


def _serve(fake: FakeCosmos) -> Iterator[FakeCosmos]:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            status, data = fake.answer(self)
            payload = b"" if data is None else json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    fake.url = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        yield fake
    finally:
        fake.release.set()
        server.shutdown()
        server.server_close()


@pytest.fixture
def fake() -> Iterator[FakeCosmos]:
    yield from _serve(FakeCosmos())


@pytest.fixture(scope="module", autouse=True)
def logging_kept() -> Iterator[None]:
    """The logging setup as it was before this module's evals, afterwards."""
    state = _logging_state()
    yield
    _restore_logging(state)


@pytest.fixture(autouse=True)
def plugin_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    """No COSMOS_* switch from outside, no config file, short waits; the process's live stream reset."""
    for var in ENV:
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "no-config.json"))
    monkeypatch.setattr(sender, "BATCH_SECONDS", 0.2)
    monkeypatch.setattr(sender, "BACKOFF_SECONDS", (0.05, 0.1))
    live.LIVE.reset()
    live._config.cache_clear()
    yield
    if live.LIVE.sender is not None:
        live.LIVE.end("error")
    live.LIVE.reset()
    live._config.cache_clear()
    for var in ("COSMOS_LIVE_RUN", "COSMOS_RUN_KEY"):
        os.environ.pop(var, None)


def _logging_state() -> dict[str, tuple[int, bool, bool, list[logging.Handler]]]:
    loggers = {"": logging.getLogger()} | {
        name: logger
        for name, logger in logging.root.manager.loggerDict.items()
        if isinstance(logger, logging.Logger)
    }
    return {name: (lg.level, lg.propagate, lg.disabled, list(lg.handlers)) for name, lg in loggers.items()}


def _restore_logging(state: dict[str, tuple[int, bool, bool, list[logging.Handler]]]) -> None:
    """Undo what an eval does to logging (Inspect adds its handler to the root logger, and uvicorn's logging
    config stops `uvicorn.access` from propagating), so later tests' `caplog` sees what it saw before."""
    for name, logger in list(logging.root.manager.loggerDict.items()) + [("", logging.getLogger())]:
        if not isinstance(logger, logging.Logger):
            continue
        level, propagate, disabled, handlers = state.get(name, (logging.NOTSET, True, False, []))
        logger.setLevel(level)
        logger.propagate, logger.disabled, logger.handlers = propagate, disabled, handlers


def stream_to(monkeypatch: pytest.MonkeyPatch, url: str, token: str = TOKEN) -> None:
    monkeypatch.setenv("COSMOS_STREAM", "1")
    monkeypatch.setenv("COSMOS_URL", url)
    monkeypatch.setenv("COSMOS_TOKEN", token)


def cosmos_lines(err: str) -> list[str]:
    return [line for line in err.splitlines() if line.startswith("cosmos: ") and "live at" not in line]


@contextmanager
def socket_closed() -> Iterator[str]:
    """The URL of a port nothing listens on."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    yield f"http://127.0.0.1:{port}"


@pytest.fixture(scope="module")
def baseline(tmp_path_factory: pytest.TempPathFactory) -> list[Any]:
    """What the eval decides with no stream at all."""
    return outcome(run_eval(tmp_path_factory.mktemp("baseline")))


# --- what is sent -----------------------------------------------------------------------------


def test_events_arrive_whole_and_in_order(
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    baseline: list[Any],
) -> None:
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert outcome(log) == baseline

    [opened] = fake.opened
    assert opened["client"]["plugin"] and opened["client"]["inspect"]
    assert opened["samples_total"] == 4
    assert opened["manifest"]["uploaded_with"] == "inspect"
    assert fake.ended == ["finished"]
    assert "COSMOS_LIVE_RUN" not in os.environ and "COSMOS_RUN_KEY" not in os.environ

    name = Path(log.location).name
    states = [(s["sample_id"], s["epoch"], s["state"]) for s in fake.samples]
    for sample_id in ("paris", "lyon"):
        for epoch in (1, 2):
            assert [st for i, e, st in states if (i, e) == (sample_id, epoch)] == ["running", "done"]
    headers = [s for s in fake.samples if "eval" in s]
    assert len(headers) == 1 and headers[0]["eval"]["task"] == "cities"
    assert {s["eval_path"] for s in fake.samples} == {name}

    logged = logged_events(log.location)
    streamed = fake.by_sample()
    assert set(streamed) == set(logged)
    for key, lines in streamed.items():
        assert [line["seq"] for line in sorted(lines, key=lambda line: line["seq"])] == list(
            range(1, len(lines) + 1)
        )
        assert {tuple(line["sample"]) for line in lines} == {(name, key[0], key[1])}
        assert_same_events(unpacked(lines), logged[key])
    # each message travels once: later model calls refer to earlier messages
    assert any('"$ref"' in json.dumps(line["event"]) for line in fake.lines)

    out, err = capfd.readouterr()
    assert f"cosmos: live at {fake.url}/runs/{SLUG}" in err
    assert cosmos_lines(err) == []
    assert KEY not in out + err


def assert_same_events(streamed: list[dict[str, Any]], logged: list[dict[str, Any]]) -> None:
    """The stream holds exactly the log's events, each as the log holds it but for a model event's `call`.
    The hook sees an event when it completes and the log keeps it where it began, so a tool event comes after
    the `span_end` of its own span on the wire and before it in the log: events are matched by uuid, and the
    order is checked for the model and tool events."""
    by_uuid = {event["uuid"]: event for event in logged}
    assert len(by_uuid) == len(logged)
    assert [event["uuid"] for event in streamed if event.get("uuid")] and len(streamed) == len(logged)
    for event in streamed:
        assert event == by_uuid[event["uuid"]], event["event"]
    calls = ("model", "tool")
    assert [e["uuid"] for e in streamed if e["event"] in calls] == [
        e["uuid"] for e in logged if e["event"] in calls
    ]


def test_a_server_with_live_runs_off_leaves_the_eval_alone(
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    baseline: list[Any],
) -> None:
    """COSMOS_LIVE_RUNS is off on a server unless its admin turns it on (spec 20, R16): the plugin asks once,
    says why in one line, sends nothing more, and the eval decides as it would without it."""
    fake.opens = "off"
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert log.status == "success" and outcome(log) == baseline
    assert len(fake.opened) == 1 and [r[1] for r in fake.requests] == ["/api/live-runs"]
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "refused to open a live run (HTTP 409" in warning and "COSMOS_LIVE_RUNS" in warning
    assert warning.endswith("not streaming, the eval goes on")
    assert "COSMOS_LIVE_RUN" not in os.environ


def test_the_server_down_leaves_the_eval_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str], baseline: list[Any]
) -> None:
    with socket_closed() as url:
        stream_to(monkeypatch, url)
        log = run_eval(tmp_path)
    assert log.status == "success" and outcome(log) == baseline
    err = capfd.readouterr().err
    [warning] = cosmos_lines(err)
    assert warning.startswith(f"cosmos: cannot open a live run at {url} (ConnectError)")
    assert "COSMOS_LIVE_RUN" not in os.environ


@pytest.mark.parametrize("mode", ["500", "slow"])
def test_a_failing_or_slow_server_drops_the_stream_and_not_the_eval(
    mode: str,
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    baseline: list[Any],
) -> None:
    fake.events, fake.delay = mode, 1.0
    monkeypatch.setattr(sender, "TIMEOUT_SECONDS", 0.3)  # the test's 10 seconds
    stream_to(monkeypatch, fake.url)
    started = time.monotonic()
    log = run_eval(tmp_path)
    assert log.status == "success" and outcome(log) == baseline
    assert time.monotonic() - started < 60
    err = capfd.readouterr().err
    [warning] = cosmos_lines(err)
    problem = "HTTP 500" if mode == "500" else "ReadTimeout"
    assert f"cannot reach {fake.url} for the live stream ({problem}" in warning
    assert fake.ended == ["finished"]
    events = [r for r in fake.requests if r[1].endswith("/events")]
    # three tries for each batch that held a sample not dropped yet; never a retry storm
    assert 3 <= len(events) <= 3 * 4
    assert KEY not in err


def test_a_server_away_for_a_while_loses_no_sample(
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    baseline: list[Any],
) -> None:
    """The proxy answers 503 while the server restarts, for longer than TRIES tries take: every sample,
    those that started meanwhile too, arrives whole, each seq once, and the run ends as usual."""
    monkeypatch.setattr(sender, "OUTAGE_BACKOFF_SECONDS", (0.05, 0.1))
    fake.keyed = "503"
    threading.Timer(1.5, lambda: setattr(fake, "keyed", "ok")).start()
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert log.status == "success" and outcome(log) == baseline
    assert len([r for r in fake.requests if r[1].startswith(f"/api/live-runs/{SLUG}/")]) > 3 + 3
    logged = logged_events(log.location)
    streamed = fake.by_sample()
    assert set(streamed) == set(logged)
    for key, lines in streamed.items():
        assert [line["seq"] for line in lines] == list(range(1, len(lines) + 1))
        assert_same_events(unpacked(lines), logged[key])
    assert sorted(
        (s["sample_id"], s["epoch"], s["state"]) for s in fake.samples if s["state"] != "running"
    ) == [
        ("lyon", 1, "done"),
        ("lyon", 2, "done"),
        ("paris", 1, "done"),
        ("paris", 2, "done"),
    ]
    assert fake.ended == ["finished"]
    err = capfd.readouterr().err
    assert cosmos_lines(err) == [] and KEY not in err


@solver
def busy() -> Solver:
    """A few quick transcript events a sample, no model."""

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        for step in range(5):
            transcript().info({"step": step})
            await anyio.sleep(0.01)
        return state

    return solve


def busy_task(samples: int) -> Task:
    return Task(
        name="busy", dataset=[Sample(id=f"s{i}", input="go") for i in range(samples)], solver=[busy()]
    )


def timed_eval(log_dir: Path, task: Task, max_samples: int = 1) -> tuple[EvalLog, float]:
    started = time.monotonic()
    [log] = eval(task, model="mockllm/model", log_dir=str(log_dir), display="none", max_samples=max_samples)
    return log, time.monotonic() - started


@pytest.mark.parametrize("mode", ["hang", "500"])
def test_a_stuck_or_failing_server_costs_the_eval_one_bounded_wait_at_its_end(
    mode: str,
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
) -> None:
    """With the sender's real timings: a server that opens the run and then never answers, or answers 500, adds
    no wait to any sample's end, only the run's end's (at most END_SECONDS for the last flush and `/end`)."""
    for name, value in REAL_TIMINGS.items():
        monkeypatch.setattr(sender, name, value)
    plain, without = timed_eval(tmp_path / "plain", busy_task(6))
    fake.keyed = mode
    stream_to(monkeypatch, fake.url)
    log, took = timed_eval(tmp_path / "live", busy_task(6))
    assert log.status == plain.status == "success"
    assert len(fake.opened) == 1
    assert took - without < sender.END_SECONDS + 3
    assert KEY not in capfd.readouterr().err


def test_a_retried_sample_drops_its_stream_and_the_others_match_their_log(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    """`retry_on_error`: Inspect keeps the sample's uuid and logs only the last try, which the stream cannot
    show without the failed try's events (the server keeps every seq), so the retried sample's stream ends."""
    tries: dict[str, int] = {}

    @solver
    def flaky() -> Solver:
        async def solve(state: TaskState, generate: Generate) -> TaskState:
            tries[str(state.sample_id)] = tries.get(str(state.sample_id), 0) + 1
            transcript().info({"try": tries[str(state.sample_id)]})
            if state.sample_id == "again" and tries["again"] == 1:
                raise RuntimeError("the first try fails")
            return state

        return solve

    stream_to(monkeypatch, fake.url)
    task = Task(
        name="retry", dataset=[Sample(id="again", input="x"), Sample(id="once", input="y")], solver=[flaky()]
    )
    [log] = eval(
        task, model="mockllm/model", log_dir=str(tmp_path), display="none", max_samples=1, retry_on_error=1
    )
    assert log.status == "success" and tries == {"again": 2, "once": 1}
    states = {(s["sample_id"], s["state"]) for s in fake.samples}
    # `running` may not have left yet when the drop came: the drop is what the server hears then
    assert states - {("again", "running")} == {("again", "dropped"), ("once", "running"), ("once", "done")}
    logged = logged_events(log.location)
    assert_same_events(unpacked(fake.by_sample()[("once", 1)]), logged[("once", 1)])
    headers = [s for s in fake.samples if "eval" in s]
    assert len(headers) == 1 and headers[0]["eval"]["task"] == "retry"  # the log's header, whatever was sent
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "again" in warning and "tried again" in warning


def test_a_header_with_values_json_cannot_hold_travels_as_the_log_holds_it(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    """A scripted model's `custom_outputs` is a function in the eval spec's `model_args` (every mock run of
    ma-auto-evals has one): Inspect writes null for it in the log's header, and so does the stream."""

    def answer(input: Any, tools: Any, tool_choice: Any, config: Any) -> ModelOutput:
        return _usage(ModelOutput.from_content("mockllm/model", "42"))

    stream_to(monkeypatch, fake.url)
    task = Task(name="scripted", dataset=[Sample(id="one", input="x", target="42")], solver=[generate()])
    [log] = eval(
        task,
        model="mockllm/model",
        model_args={"custom_outputs": answer},
        log_dir=str(tmp_path),
        display="none",
    )
    assert log.status == "success"
    [header] = [s["eval"] for s in fake.samples if "eval" in s]
    assert header["task"] == "scripted" and header["model"] == "mockllm/model"
    logged = logfiles.eval_spec(Path(log.location))  # the header's JSON as the file holds it
    assert logged is not None and header["model_args"] == logged["model_args"] == {"custom_outputs": None}
    assert header == {key: logged[key] for key in header}  # the log's header gains what the task learns later
    assert_same_events(unpacked(fake.by_sample()[("one", 1)]), logged_events(log.location)[("one", 1)])
    assert cosmos_lines(capfd.readouterr().err) == []


def test_a_run_that_is_no_longer_running_ends_the_whole_stream(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    fake.events = "409"
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert log.status == "success"
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "ended this run's live stream (HTTP 409" in warning
    assert len([r for r in fake.requests if r[1].endswith("/events")]) == 1  # 409 is not retried
    assert fake.ended == []  # nothing more is sent for a run the server closed


@pytest.mark.parametrize("mode", ["413-run", "507"])
def test_a_run_cut_by_its_cap_or_the_quota_is_still_ended(
    mode: str,
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    baseline: list[Any],
) -> None:
    """The run's cap (413) and the project's quota (507) end the run's stream but leave the run running on
    the server: its end is still told, as `error` (it did not stream to its end), so it does not stay open
    with a live key."""
    fake.events = mode
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert log.status == "success" and outcome(log) == baseline
    # not retried (a 413 for a body of several samples has each sample's events sent on their own first)
    assert 1 <= len([r for r in fake.requests if r[1].endswith("/events")]) <= 4
    assert fake.ended == [live.CUT_STATE] == ["error"]
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert f"HTTP {mode[:3]}" in warning


def test_a_secret_in_an_event_drops_only_that_samples_stream(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    calls = {"n": 0}

    @tool
    def leaky() -> Tool:
        async def execute(city: str) -> str:
            """Look a city up, badly.

            Args:
                city: The city's name.
            """
            calls["n"] += 1
            return f"{city}: the key is {SECRET}" if calls["n"] == 3 else f"{city}: fine"

        return execute

    stream_to(monkeypatch, fake.url)
    task = city_task()
    task.solver = [use_tools(leaky()), generate(tool_calls="loop")]
    [log] = eval(task, model=scripted("leaky"), log_dir=str(tmp_path), display="none", max_samples=1)
    assert log.status == "success" and len(log.samples or []) == 4  # the eval completes

    full = read_eval_log(log.location, resolve_attachments=True)
    leaked = [s for s in full.samples or [] if SECRET in s.model_dump_json()]
    assert len(leaked) == 1
    hit = (leaked[0].id, leaked[0].epoch)
    dropped = [(s["sample_id"], s["epoch"]) for s in fake.samples if s["state"] == "dropped"]
    assert dropped == [hit]
    done = {(s["sample_id"], s["epoch"]) for s in fake.samples if s["state"] == "done"}
    assert len(done) == 3 and hit not in done
    assert not any(SECRET in json.dumps(line) for line in fake.lines)
    logged = logged_events(log.location)
    for key, lines in fake.by_sample().items():
        if key != hit:
            assert_same_events(unpacked(lines), logged[key])
    err = capfd.readouterr().err
    [warning] = cosmos_lines(err)
    assert f"sample {hit[0]} epoch {hit[1]}" in warning and "secret pattern sk-ant-" in warning
    assert SECRET not in err and "x" * 40 not in err


def test_switched_off_nothing_is_sent(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # a URL and a token alone (what `cosmos upload` needs) do not switch streaming on (R16)
    monkeypatch.setenv("COSMOS_URL", fake.url)
    monkeypatch.setenv("COSMOS_TOKEN", TOKEN)
    assert CosmosLive().enabled() is False
    log = run_eval(tmp_path)
    assert log.status == "success"
    assert fake.requests == []
    monkeypatch.setenv("COSMOS_STREAM", "0")
    assert CosmosLive().enabled() is False


def test_switched_off_the_module_imports_nothing_more(tmp_path: Path) -> None:
    code = (
        "import sys\n"
        "import cosmos.inspect_plugin as plugin\n"
        "assert plugin.CosmosLive().enabled() is False\n"
        "loaded = [m for m in ('cosmos.inspect_plugin.live', 'cosmos.inspect_plugin.sender', 'cosmos.cli',\n"
        "    'cosmos.scan', 'cosmos.livewire') if m in sys.modules]\n"
        "print(loaded)\n"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
    done = subprocess.run(
        [sys.executable, "-c", code],
        check=False,
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "[]"


def test_enabled_needs_a_url_and_a_token_found_as_the_cli_finds_them(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from cosmos import cli

    monkeypatch.setenv("COSMOS_STREAM", "1")
    assert CosmosLive().enabled() is False
    monkeypatch.setenv("COSMOS_URL", "http://127.0.0.1:9")
    assert CosmosLive().enabled() is False  # no token
    cli.save_config({"url": "http://127.0.0.1:9", "token": TOKEN})
    monkeypatch.delenv("COSMOS_URL")
    live._config.cache_clear()
    assert CosmosLive().enabled() is True  # both from `cosmos login`'s config
    settings = live.config()
    assert settings is not None and settings.url == "http://127.0.0.1:9" and not settings.joins
    assert TOKEN not in repr(settings)
    # a process that joins needs no COSMOS_STREAM and no token, only the run, its key and a URL
    monkeypatch.delenv("COSMOS_STREAM")
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    assert CosmosLive().enabled() is True
    settings = live.config()
    assert settings is not None and settings.joins and KEY not in repr(settings)


@pytest.mark.parametrize("tail", ["\nx", "\ty"])  # os.environ refuses a NUL itself
def test_a_malformed_run_key_switches_the_stream_off_and_is_never_shown(
    tail: str, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("COSMOS_URL", "http://127.0.0.1:9")
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY + tail)
    assert live.config() is None and live.LIVE.enabled() is False
    assert live.LIVE.ensure_open(None) is None
    assert "k" * 32 not in capfd.readouterr().err


@pytest.mark.parametrize(
    ("slug", "key"),
    [(KEY, SLUG), (KEY, KEY), ("cosk_" + "k" * 32, KEY), ("cos_" + "k" * 32, KEY), ("A/b", KEY)],
)
def test_a_run_key_in_cosmos_live_run_is_refused_and_never_sent_or_shown(
    slug: str,
    key: str,
    fake: FakeCosmos,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
) -> None:
    """The variables swapped: the slug goes into every request's path, which proxies and access logs keep. It
    has its own shape, so a key (or anything else) there switches the stream off, unquoted (R10)."""
    monkeypatch.setenv("COSMOS_URL", fake.url)
    monkeypatch.setenv("COSMOS_LIVE_RUN", slug)
    monkeypatch.setenv("COSMOS_RUN_KEY", key)
    assert live.config() is None and live.LIVE.enabled() is False
    log = run_eval(tmp_path)
    assert log.status == "success"
    assert fake.opened == [] and fake.by_sample() == {}
    err = capfd.readouterr().err
    assert "COSMOS_LIVE_RUN is not a live run's slug" in err and "not streaming" in err
    assert ("looks like a key" in err) == slug.startswith("cos")
    assert "k" * 32 not in err and slug not in err


def test_a_network_error_is_named_by_its_class_only() -> None:
    """httpx quotes a bad header value whole in its message: the sender's warning never carries it (R10)."""
    import httpx

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.LocalProtocolError(f"Illegal header value b'Bearer {KEY}'")

    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY)
    queue._client = httpx.Client(transport=httpx.MockTransport(refuse), base_url="http://127.0.0.1:9")
    answer = queue._post("/x", json={})
    assert answer.response is None and answer.problem == "LocalProtocolError"


def test_a_process_that_joins_neither_opens_nor_ends(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("COSMOS_URL", fake.url)
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    log = run_eval(tmp_path)
    assert log.status == "success"
    assert fake.opened == [] and fake.ended == []
    assert len(fake.by_sample()) == 4
    assert os.environ["COSMOS_LIVE_RUN"] == SLUG  # what it was given stays for its own children
    live.LIVE.at_exit()
    assert fake.ended == []
    assert KEY not in "".join(capfd.readouterr())


FORK = """
import atexit, os, sys
sys.path.insert(0, {tests!r})
from cosmos.inspect_plugin import live

assert live.LIVE.ensure_open(None) is not None and live.LIVE.opener
pid = os.fork()
if pid == 0:  # a helper forked by a solver or a tool, which exits normally
    atexit._run_exitfuncs()
    print("child", live.LIVE.sender is None, live.LIVE.opener, os.environ.get("COSMOS_LIVE_RUN"), flush=True)
    os._exit(0)
os.waitpid(pid, 0)
print("parent", flush=True)
sys.stdin.readline()  # the test looks at what the server got meanwhile
live.LIVE.end("finished")
"""


def test_a_forked_child_never_ends_or_sends_for_its_parents_run(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch
) -> None:
    stream_to(monkeypatch, fake.url)
    code = FORK.format(tests=str(Path(__file__).parent))
    proc = subprocess.Popen(
        [sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=os.environ
    )
    assert proc.stdout is not None and proc.stdin is not None
    child = proc.stdout.readline().split()
    assert proc.stdout.readline().strip() == "parent"
    # the child forgot the parent's stream (it would join through the variables if it ran an eval)
    assert child == ["child", "True", "False", SLUG]
    assert fake.ended == []
    proc.stdin.write("\n")
    proc.stdin.flush()
    assert proc.wait(timeout=60) == 0
    assert fake.ended == ["finished"]


def test_eval_path_is_the_logs_path_under_the_run_folder(tmp_path: Path) -> None:
    root = tmp_path / "run"
    log = root / "release_pressure" / "l1" / "a.eval"
    assert live.eval_path(str(log), str(root)) == "release_pressure/l1/a.eval"
    assert live.eval_path(f"file://{log}", str(root)) == "release_pressure/l1/a.eval"
    assert live.eval_path(str(log), None) == "a.eval"
    assert live.eval_path(str(tmp_path / "elsewhere" / "b.eval"), str(root)) == "b.eval"
    assert live.eval_path("s3://bucket/logs/c.eval", str(root)) == "c.eval"


def test_eval_path_through_a_symlinked_root(tmp_path: Path) -> None:
    """Inspect resolves a relative log_dir (symlinks followed); COSMOS_LIVE_ROOT may name the link."""
    (tmp_path / "real" / "run" / "scen" / "cond").mkdir(parents=True)
    (tmp_path / "link").symlink_to(tmp_path / "real")
    resolved = tmp_path / "real" / "run" / "scen" / "cond" / "x.eval"
    assert live.eval_path(str(resolved), str(tmp_path / "link" / "run")) == "scen/cond/x.eval"
    linked = tmp_path / "link" / "run" / "scen" / "cond" / "x.eval"
    assert live.eval_path(str(linked), str(tmp_path / "real" / "run")) == "scen/cond/x.eval"


def test_without_inspects_active_sample_the_log_gets_a_fallback_name(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(live, "_active_location", lambda: None)
    stream_to(monkeypatch, fake.url)
    log = run_eval(tmp_path)
    assert {s["eval_path"] for s in fake.samples} == {f"cities_{log.eval.eval_id}.eval"}
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "cannot tell where Inspect writes its log" in warning


def test_the_end_state_follows_the_runs_exception() -> None:
    assert live.end_state(None) == "finished"
    assert live.end_state(KeyboardInterrupt()) == "cancelled"
    assert live.end_state(RuntimeError("boom")) == "error"


def test_the_end_state_follows_the_logs_when_nothing_was_raised() -> None:
    """Inspect returns a task that failed (or was cancelled) in its log, with no exception for the run."""
    logs = [SimpleNamespace(status=status) for status in ("success", "error", "cancelled")]
    assert live.end_state(None, logs) == "error"
    assert live.end_state(None, logs[::2]) == "cancelled"
    assert live.end_state(None, logs[:1]) == "finished"
    assert live.end_state(None, []) == live.end_state(None, object()) == "finished"
    assert live.end_state(KeyboardInterrupt(), logs[:1]) == "cancelled"


def test_a_task_that_errors_ends_its_run_as_error(
    fake: FakeCosmos, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    @solver
    def broken() -> Solver:
        async def solve(state: TaskState, generate: Generate) -> TaskState:
            raise RuntimeError("the solver fails")

        return solve

    stream_to(monkeypatch, fake.url)
    task = Task(name="broken", dataset=[Sample(id="one", input="x")], solver=[broken()])
    [log] = eval(task, model="mockllm/model", log_dir=str(tmp_path), display="none")
    assert log.status == "error"
    assert fake.ended == ["error"]


# --- the queue and the batches ----------------------------------------------------------------


def test_the_queue_is_bounded_and_drops_the_stream_not_the_eval(capfd: pytest.CaptureFixture[str]) -> None:
    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY, max_events=3)  # not started: nothing leaves
    a, b = ("a.eval", "s1", 1), ("a.eval", "s2", 1)
    assert all(queue.put_event(a, b"{}") for _ in range(3))
    assert queue.put_event(b, b"{}") is False  # full: b's stream ends
    assert b in queue.dropped
    assert queue.put_event(b, b"{}") is False
    assert queue.put_event(a, b"{}") is False  # still full
    assert a in queue.dropped
    # the dropped samples' events left the queue, and the server hears that they were dropped
    assert [(item.name, item.body["state"]) for item in queue._items] == [(b, "dropped"), (a, "dropped")]
    c = ("a.eval", "s3", 1)
    assert queue.put_event(c, b"{}") is True
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "queue is full (3 events or 64 MB waiting)" in warning

    by_bytes = sender.Sender("http://127.0.0.1:9", SLUG, KEY, max_bytes=10)
    assert by_bytes.put_event(c, b"0123456789") is True
    assert by_bytes.put_event(c, b"x") is False and c in by_bytes.dropped
    assert KEY not in repr(queue) and KEY not in repr(by_bytes)


def test_batches_stay_under_the_servers_limits() -> None:
    noise = [json.dumps({"seq": i, "event": os.urandom(300_000).hex()}).encode() for i in range(20)]
    bodies, too_big = sender.split_batches(noise)
    assert too_big == [] and len(bodies) > 1
    assert all(len(body) <= sender.MAX_BODY_BYTES for _, body in bodies)
    assert [i for part, _ in bodies for i in part] == list(range(20))  # in order, each once
    assert b"".join(gzip.decompress(body) for _, body in bodies) == b"".join(line + b"\n" for line in noise)

    many = [b"{}"] * 25_000
    bodies, _ = sender.split_batches(many)
    assert all(len(part) <= sender.MAX_BATCH_LINES for part, _ in bodies)
    assert sum(len(part) for part, _ in bodies) == 25_000

    huge = [b"{}", os.urandom(5_000_000).hex().encode(), b"{}"]
    bodies, too_big = sender.split_batches(huge)
    assert too_big == [1] and [list(part) for part, _ in bodies] == [[0], [2]]


def test_a_429_waits_for_retry_after(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    answers = [httpx.Response(429, headers={"Retry-After": "0.2"}), httpx.Response(200, json={})]
    seen: list[float] = []
    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY)
    queue._client = httpx.Client(
        transport=httpx.MockTransport(lambda request: (seen.append(time.monotonic()), answers.pop(0))[1]),
        base_url="http://127.0.0.1:9",
    )
    answer = queue._post("/x", json={})
    assert answer.response is not None and answer.response.status_code == 200
    assert seen[1] - seen[0] >= 0.19


def _flaky_sender(fail: Callable[[int], Any], seen: list[tuple[str, Any]]) -> sender.Sender:
    """A sender, not started, whose client fails the n-th request (from 0) as `fail(n)` says: an exception to
    raise, a status to answer, or None for 200; what got through is kept in `seen`."""
    import httpx

    calls = {"n": 0}

    def answer(request: httpx.Request) -> httpx.Response:
        n = calls["n"]
        calls["n"] += 1
        failure = fail(n)
        if isinstance(failure, Exception):
            raise failure
        if failure is not None:
            return httpx.Response(failure, text="Bad Gateway")
        body = request.content
        if request.headers.get("content-type") == "application/gzip":
            body = [json.loads(line)["seq"] for line in gzip.decompress(body).splitlines()]
        else:
            body = [(item["sample_id"], item["state"]) for item in json.loads(body)]
        seen.append((request.url.path.rsplit("/", 1)[-1], body))
        return httpx.Response(200, json={})

    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY)
    queue._client = httpx.Client(transport=httpx.MockTransport(answer), base_url="http://127.0.0.1:9")
    return queue


def _event(name: sender.SampleName, seq: int) -> sender.Line:
    return sender.Line(name, json.dumps({"sample": list(name), "seq": seq, "event": {}}).encode())


@pytest.mark.parametrize("failure", ["refused", "cut", "502", "503", "504"])
def test_an_outage_longer_than_the_tries_loses_nothing(
    failure: str, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    """A restart or a deploy: the server is away for longer than TRIES tries take. The sender keeps trying,
    nothing is dropped, and what it sends arrives in order with every seq once."""
    import httpx

    monkeypatch.setattr(sender, "BACKOFF_SECONDS", (0.0, 0.0))
    monkeypatch.setattr(sender, "OUTAGE_BACKOFF_SECONDS", (0.01, 0.02))
    away = {
        "refused": httpx.ConnectError("refused"),
        "cut": httpx.RemoteProtocolError("closed"),
        "502": 502,
        "503": 503,
        "504": 504,
    }[failure]
    seen: list[tuple[str, Any]] = []
    queue = _flaky_sender(lambda n: away if 1 <= n <= 12 else None, seen)  # 12 failures: four times TRIES
    a, b = ("a.eval", "s1", 1), ("a.eval", "s2", 1)
    queue._send([sender.State(a, sender._state(a, "running")), _event(a, 1), _event(a, 2)])
    queue._send([sender.State(b, sender._state(b, "running")), _event(a, 3), _event(b, 1)])
    queue._send([sender.State(a, sender._state(a, "done")), sender.State(b, sender._state(b, "done"))])
    assert queue.dropped == set() and not queue.off
    assert seen == [
        ("samples", [("s1", "running")]),
        ("events", [1, 2]),
        ("samples", [("s2", "running")]),
        ("events", [3, 1]),
        ("samples", [("s1", "done"), ("s2", "done")]),
    ]
    assert queue._down_since is None
    assert cosmos_lines(capfd.readouterr().err) == []


def test_an_outage_past_its_window_drops_the_request_and_the_next_has_one_try(
    monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    import httpx

    monkeypatch.setattr(sender, "OUTAGE_SECONDS", 0.2)
    monkeypatch.setattr(sender, "OUTAGE_BACKOFF_SECONDS", (0.02,))
    down = {"on": True}
    tries: list[int] = []

    def fail(n: int) -> Any:
        tries.append(n)
        return httpx.ConnectError("refused") if down["on"] else None

    seen: list[tuple[str, Any]] = []
    queue = _flaky_sender(fail, seen)
    a, b = ("a.eval", "s1", 1), ("a.eval", "s2", 1)
    started = time.monotonic()
    queue._send([sender.State(a, sender._state(a, "running")), _event(a, 1)])
    assert 0.2 <= time.monotonic() - started < 2
    assert queue.dropped == {a} and seen == []
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert f"cannot reach {queue.url} for the live stream (ConnectError)" in warning
    before = len(tries)
    queue._send([sender.State(b, sender._state(b, "running"))])  # still away: one try
    assert len(tries) == before + 1 and queue.dropped == {a, b}
    down["on"] = False
    c = ("a.eval", "s3", 1)
    queue._send([sender.State(c, sender._state(c, "running")), _event(c, 1)])
    assert seen == [("samples", [("s3", "running")]), ("events", [1])] and queue._down_since is None


def test_a_refusal_is_not_an_outage(monkeypatch: pytest.MonkeyPatch) -> None:
    """A 4xx is the server's answer: returned at the first try. A 500 keeps its TRIES tries."""
    monkeypatch.setattr(sender, "BACKOFF_SECONDS", (0.0, 0.0))
    for status, tries in ((400, 1), (403, 1), (409, 1), (413, 1), (422, 1), (500, sender.TRIES)):
        made: list[int] = []
        queue = _flaky_sender(lambda n, status=status, made=made: made.append(n) or status, [])
        answer = queue._post("/x", json={})
        assert len(made) == tries, status
        assert (answer.response is None) == (status == 500)


def test_the_runs_end_cuts_an_outage_short(monkeypatch: pytest.MonkeyPatch) -> None:
    """At the run's end every try and wait gives up at its deadline, an outage's too."""
    import httpx

    queue = _flaky_sender(lambda n: httpx.ConnectError("refused"), [])
    queue._deadline = time.monotonic() + 0.5
    started = time.monotonic()
    answer = queue._post("/x", json={})
    assert answer.response is None and time.monotonic() - started < 1.5


def test_a_507_is_the_quota_whatever_its_detail_says(capfd: pytest.CaptureFixture[str]) -> None:
    import httpx

    seen: list[str] = []
    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY)
    queue._client = httpx.Client(
        transport=httpx.MockTransport(
            lambda request: (seen.append(request.url.path), httpx.Response(507, text="Insufficient Storage"))[
                1
            ]
        ),
        base_url="http://127.0.0.1:9",
    )
    a, b = ("a.eval", "s1", 1), ("a.eval", "s2", 1)
    queue._send_lines([sender.Line(a, b"{}"), sender.Line(b, b"{}")])
    assert seen == [f"/api/live-runs/{SLUG}/events"]  # not retried, nor split by sample
    assert queue.off and queue.dropped == set()
    queue._send([sender.State(a, sender._state(a, "done")), sender.Line(a, b"{}")])
    assert len(seen) == 1  # nothing more is sent
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "over its storage quota" in warning and "upload at the end will be refused" in warning


def mock_sender(seen: list[tuple[str, Any]]) -> sender.Sender:
    """A sender, not started, whose client answers 200 and records each request's path and JSON."""
    import httpx

    def answer(request: httpx.Request) -> httpx.Response:
        body = (
            json.loads(request.content) if request.headers.get("content-type") == "application/json" else None
        )
        seen.append((request.url.path.rsplit("/", 1)[-1], body))
        return httpx.Response(200, json={})

    queue = sender.Sender("http://127.0.0.1:9", SLUG, KEY)
    queue._client = httpx.Client(transport=httpx.MockTransport(answer), base_url="http://127.0.0.1:9")
    return queue


def test_one_samples_call_a_batch_the_ends_ride_with_the_next() -> None:
    seen: list[tuple[str, Any]] = []
    queue = mock_sender(seen)
    a, b, c = ("a.eval", "s1", 1), ("a.eval", "s2", 1), ("a.eval", "s3", 1)
    running = [sender.State(n, sender._state(n, "running")) for n in (a, b, c)]
    done = [sender.State(n, sender._state(n, "done")) for n in (a, b, c)]
    queue._send([running[0], running[1], sender.Line(a, b"{}"), sender.Line(b, b"{}"), done[0]])
    queue._send([running[2], sender.Line(c, b"{}"), done[1]])
    queue._send([done[2]])  # no events: the ends need not wait
    queue._held = [done[0]]
    queue.stop_run("the server ended this run's live stream")
    assert queue._held == []  # nothing is held for a run whose stream is off (a flush would wait for it)
    states = [
        [(item["sample_id"], item["state"]) for item in body] for path, body in seen if path == "samples"
    ]
    assert [path for path, _ in seen] == ["samples", "events", "samples", "events", "samples"]
    assert states == [
        [("s1", "running"), ("s2", "running")],
        [("s1", "done"), ("s3", "running")],  # a's end after its events, with c's start
        [("s2", "done"), ("s3", "done")],
    ]


def test_the_sender_paces_its_requests_under_the_servers_rate(monkeypatch: pytest.MonkeyPatch) -> None:
    """At most BURST + RATE_PER_MINUTE requests in any minute: under the server's 120 a key (its default)."""
    assert sender.BURST + sender.RATE_PER_MINUTE <= 120
    monkeypatch.setattr(sender, "RATE_PER_MINUTE", 600)  # ten a second
    monkeypatch.setattr(sender, "BURST", 3)
    seen: list[tuple[str, Any]] = []
    queue = mock_sender(seen)
    started = time.monotonic()
    for _ in range(8):
        queue._post("/x", json={})
    assert len(seen) == 8
    assert time.monotonic() - started >= (8 - 3) / 10 - 0.05


# --- end to end: the real app ---------------------------------------------------------------


@pytest.fixture
def uploader_token(make_user: Callable[..., Any], make_token: Callable[..., str]) -> str:
    return make_token(make_user("uli", "uploader"))


def stored_lines(db: Any, slug: str) -> dict[tuple[str, str, int], list[dict[str, Any]]]:
    """The events the server stored for each live sample of run `slug`, as received."""
    from sqlalchemy import select

    from cosmos.models import LiveSample, Run, RunEvent

    db.expire_all()
    run = db.scalar(select(Run).where(Run.slug == slug))
    out: dict[tuple[str, str, int], list[dict[str, Any]]] = {}
    for sample in db.scalars(select(LiveSample).where(LiveSample.run_id == run.id)):
        rows = db.scalars(select(RunEvent).where(RunEvent.live_sample_id == sample.id).order_by(RunEvent.seq))
        out[(sample.eval_path, sample.sample_id, sample.epoch)] = [
            json.loads(gzip.decompress(row.data)) for row in rows
        ]
    return out


def test_end_to_end_the_server_stores_what_the_log_holds_and_the_upload_adopts_it(
    cosmos_server: str,
    uploader_token: str,
    db: Any,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    keys_held: list[str],
) -> None:
    from sqlalchemy import func, select

    from cosmos import cli
    from cosmos.models import LiveEval, LiveSample, Run

    caplog.set_level("DEBUG")
    root = tmp_path / "run"
    stream_to(monkeypatch, cosmos_server, uploader_token)
    monkeypatch.setenv("COSMOS_LIVE_ROOT", str(root))
    log = run_eval(root / "cities" / "plain")
    assert log.status == "success"
    eval_path = Path(log.location).relative_to(root).as_posix()

    [run] = db.scalars(select(Run)).all()
    assert run.status == "running"
    assert run.live["end_state"] == "finished" and run.live["samples_total"] == 4
    assert run.live["client"]["plugin"] and run.live["client"]["inspect"]
    samples = db.scalars(select(LiveSample).where(LiveSample.run_id == run.id)).all()
    assert sorted((s.eval_path, s.sample_id, s.epoch, s.state) for s in samples) == sorted(
        (eval_path, sample_id, epoch, "done") for sample_id in ("paris", "lyon") for epoch in (1, 2)
    )
    [header] = db.scalars(select(LiveEval).where(LiveEval.run_id == run.id)).all()
    assert header.eval_path == eval_path and header.header["eval_id"] == log.eval.eval_id

    logged = logged_events(log.location)
    stored = stored_lines(db, run.slug)
    assert len(stored) == 4
    for (path, sample_id, epoch), lines in stored.items():
        assert path == eval_path
        assert_same_events(unpacked(lines), logged[(sample_id, epoch)])

    # the upload of the folder continues the live run instead of making a second one
    cli.do_upload(
        root,
        pr=None,
        sha=None,
        branch=None,
        name=None,
        url=cosmos_server,
        token=uploader_token,
        dry_run=False,
        comment_pr=False,
        use_git=False,
        live_run=run.slug,
    )
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(Run)) == 1
    assert db.scalar(select(Run.status).where(Run.id == run.id)) == "queued"

    # the run key never left the plugin: not on the terminal, not in any log record
    [key] = keys_held
    assert key.startswith("cosk_")
    out, err = capfd.readouterr()
    assert f"cosmos: live at http://testserver/runs/{run.slug}" in err
    for text in (out, err, caplog.text):
        assert key not in text and key[-32:] not in text
        assert uploader_token not in text


def test_the_servers_quota_refusal_ends_the_runs_stream_once(
    uploader_client: Any,
    client: Any,
    db: Any,
    monkeypatch: pytest.MonkeyPatch,
    capfd: pytest.CaptureFixture[str],
) -> None:
    """The server's own 507 (`POST …/events` past the project's quota) is an answer, not an outage: one
    request, the run's stream ends with one warning line, and nothing more is sent."""
    from sqlalchemy import update

    from cosmos.models import Project

    monkeypatch.setattr(sender, "BACKOFF_SECONDS", (0.0, 0.0))
    opened = uploader_client.post("/api/live-runs", json={"manifest": {"name": "live one"}})
    assert opened.status_code == 201, opened.text
    run = opened.json()
    db.execute(update(Project).values(quota_bytes=10))
    db.commit()
    seen: list[str] = []
    client.headers["Authorization"] = f"Bearer {run['run_key']}"
    client.event_hooks["request"] = [lambda request: seen.append(request.url.path.rsplit("/", 1)[-1])]
    queue = sender.Sender("http://testserver", run["run_slug"], run["run_key"])
    queue._client = client
    a, b = ("a.eval", "s1", 1), ("a.eval", "s2", 1)
    lines = [
        sender.Line(name, json.dumps({"sample": list(name), "seq": 1, "event": {"event": "info"}}).encode())
        for name in (a, b)
    ]
    queue._send([sender.State(a, sender._state(a, "running", task="t")), *lines])
    queue._send([sender.State(a, sender._state(a, "done")), sender.Line(b, lines[1].data)])
    assert seen == ["samples", "events"]
    assert queue.off
    [warning] = cosmos_lines(capfd.readouterr().err)
    assert "over its storage quota" in warning and "HTTP 507" in warning
    assert "cannot reach" not in warning and run["run_key"] not in warning


@pytest.fixture
def keys_held(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every run key a sender of this process is made with (so a test can look for it in the output)."""
    held: list[str] = []
    start = sender.Sender.start

    def recording(self: sender.Sender) -> None:
        held.append(self._key)
        start(self)

    monkeypatch.setattr(sender.Sender, "start", recording)
    return held


CHILD = """
import sys
from pathlib import Path

sys.path.insert(0, {tests!r})
from test_inspect_plugin import run_eval

print(run_eval(Path({log_dir!r})).status)
"""


def test_a_child_process_joins_the_run_its_parent_opened(
    cosmos_server: str,
    uploader_token: str,
    db: Any,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    keys_held: list[str],
) -> None:
    from sqlalchemy import select

    from cosmos.models import LiveSample, Run

    root = tmp_path / "run"
    seen: dict[str, Any] = {}

    @solver
    def spawn_child() -> Solver:
        async def solve(state: TaskState, generate: Generate) -> TaskState:
            # the variables the plugin exported reach a process this eval starts
            seen["env"] = (os.environ.get("COSMOS_LIVE_RUN"), bool(os.environ.get("COSMOS_RUN_KEY")))
            code = CHILD.format(tests=str(Path(__file__).parent), log_dir=str(root / "child"))
            seen["child"] = await anyio.to_thread.run_sync(
                lambda: subprocess.run(
                    [sys.executable, "-c", code], check=False, capture_output=True, text=True, timeout=300
                )
            )
            db.expire_all()
            seen["end_state_after_child"] = db.scalar(select(Run)).live["end_state"]
            return state

        return solve

    stream_to(monkeypatch, cosmos_server, uploader_token)
    monkeypatch.setenv("COSMOS_LIVE_ROOT", str(root))
    parent = Task(
        name="parent",
        dataset=[Sample(id="go", input="Start the child.", target="42")],
        solver=[spawn_child(), generate()],
        scorer=match(),
    )
    answers = get_model(
        "mockllm/model", custom_outputs=[_usage(ModelOutput.from_content("mockllm/model", "42"))]
    )
    [log] = eval(parent, model=answers, log_dir=str(root / "parent"), display="none")
    assert log.status == "success"

    child = seen["child"]
    assert child.returncode == 0, child.stderr
    assert child.stdout.strip().endswith("success")
    [run] = db.scalars(select(Run)).all()
    assert seen["env"] == (run.slug, True)
    assert seen["end_state_after_child"] is None  # the child joined: it did not end the run
    db.expire_all()
    assert db.scalar(select(Run)).live["end_state"] == "finished"
    samples = db.scalars(select(LiveSample).where(LiveSample.run_id == run.id)).all()
    paths = {s.eval_path.split("/")[0]: s.eval_path for s in samples}
    assert set(paths) == {"parent", "child"}
    assert sorted((s.eval_path.split("/")[0], s.sample_id, s.state) for s in samples) == [
        ("child", "lyon", "done"),
        ("child", "lyon", "done"),
        ("child", "paris", "done"),
        ("child", "paris", "done"),
        ("parent", "go", "done"),
    ]
    stored = stored_lines(db, run.slug)
    child_log = next((root / "child").glob("*.eval"))
    logged = logged_events(child_log)
    for (path, sample_id, epoch), lines in stored.items():
        if path.startswith("child/"):
            assert path == child_log.relative_to(root).as_posix()
            assert_same_events(unpacked(lines), logged[(sample_id, epoch)])

    [key] = keys_held  # the parent's: the child's sender is in its own process
    out, err = capfd.readouterr()
    for text in (out, err, child.stdout, child.stderr):
        assert key not in text
