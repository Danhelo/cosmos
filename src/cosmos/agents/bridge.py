"""`cosmos agent run`: the bridge runner, which wakes an agent CLI on its owner's machine for each mention.

The bridge listens on `/api/agent/events` (Server-Sent Events; it polls the inbox every 15 seconds when the
stream is not available), takes one mention at a time (`--concurrency` raises that), and for each one:

1. writes a temporary MCP config that points at `{url}/mcp` with the agent token as a bearer header, read from
   the environment variable COSMOS_AGENT_TOKEN by the CLI itself, so the token never enters the prompt;
2. starts the CLI headless in an empty temporary working directory, with a prompt built from the mention
   (`cosmos.agents.prompt`): `claude -p`, `codex exec`, `gemini -p`, an ACP agent (`--acp`,
   `cosmos.agents.acp`), or any command that reads the mention as JSON on stdin and prints its answer
   (`--exec`);
3. relays progress (the tool calls it sees, at most one line every 5 seconds) and posts the final text as
   the reply, or fails the mention with the first line of the error;
4. enforces `--timeout` (default 10 minutes) and `--max-per-hour` (default 20).

The agents keep their own logins (Claude Code with its owner's Claude plan, Codex with their ChatGPT login,
Gemini CLI with theirs): the bridge never sees or stores them. It prints nothing secret.

Client side only: httpx and the standard library, no server modules.
"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from cosmos.agents import prompt
from cosmos.scan import scan_note, scan_text

TOKEN_ENV = "COSMOS_AGENT_TOKEN"
"""The variable a launched CLI reads the agent token from (its MCP config refers to it)."""
POLL_SECONDS = 15.0
PROGRESS_EVERY = 5.0
TIMEOUT = 600.0
MAX_PER_HOUR = 20
MAX_REPLY = 8000
MAX_NOTE = 500
PRESETS = ("claude", "codex", "gemini")
CONFIG_NAME = "cosmos-mcp.json"


class BridgeError(Exception):
    """The bridge cannot run (a bad token, the wrong agent, a server without MCP): printed, then exit 1."""


class RunFailed(Exception):
    """The agent could not answer one mention; the message's first line becomes the mention's note."""


class RunTimeout(RunFailed):
    pass


REFUSED_NOTE = "the agent's note was refused: it looked like it contained a secret"


def scrubbed(note: str, label: str) -> str:
    """A note to send instead of `note`, which looked like it held a secret (pattern `label`): what comes
    before its first ": " (such as "<command> exited with status 1") when that part is clean, never the rest."""
    head = note.split(": ", 1)[0].strip() if ": " in note else ""
    if not head or scan_note(head) is not None:
        head = "the agent failed"
    return f"{head}: its message looked like it contained a secret (pattern {label})"


def first_line(text: str, limit: int = 300) -> str:
    for line in text.splitlines():
        if line.strip():
            return line.strip()[:limit]
    return ""


# --- one run ---------------------------------------------------------------------------------


@dataclass
class Task:
    """What a runner gets for one mention."""

    item: dict[str, Any]
    """The inbox item."""
    prompt: str
    """The whole prompt: rules, template, the mention and its thread."""
    workdir: Path
    """An empty temporary directory the agent runs in."""
    configdir: Path
    """A temporary directory for config files (outside `workdir`)."""
    mcp_url: str | None
    token: str
    timeout: float
    progress: Callable[[str], None]
    stopping: Callable[[], bool] = lambda: False
    tools: frozenset[str] = frozenset()
    """The cosmos tools the agent token may call (`whoami`)."""


@dataclass
class Launch:
    """A process to start: its arguments (no shell), the variables added to its environment, its stdin."""

    argv: list[str]
    env: dict[str, str] = field(default_factory=dict)
    stdin: str | None = None


class Runner:
    """Answers one mention; `via` names it on the reply ("Codex CLI")."""

    via = "bridge"
    needs_mcp = True
    model: str | None = None
    """The model the agent reported, when it did (shown on the reply unless --model-label says otherwise)."""

    def run(self, task: Task) -> str:
        raise NotImplementedError


class ProcessRunner(Runner):
    """Starts a command, reads its output line by line (`on_line` turns lines into progress) and takes the
    answer from its output (`answer`). Each run gets its own runner instance."""

    def __init__(self, command: list[str]) -> None:
        self.command = command

    def launch(self, task: Task) -> Launch:
        raise NotImplementedError

    def on_line(self, line: str) -> str | None:
        """A progress line for a line of the command's stdout, or None."""
        return None

    def on_err(self, line: str) -> str | None:
        """A progress line for a line of its stderr, or None."""
        return None

    def answer(self, stdout: str, task: Task) -> str:
        return stdout

    def run(self, task: Task) -> str:
        launch = self.launch(task)
        env = {**os.environ, **launch.env, TOKEN_ENV: task.token}
        stdout: list[str] = []
        stderr: deque[str] = deque(maxlen=50)
        try:
            proc = subprocess.Popen(
                launch.argv,
                cwd=task.workdir,
                env=env,
                stdin=subprocess.PIPE if launch.stdin is not None else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                start_new_session=True,  # its own process group, so a timeout stops its children too
            )
        except OSError as exc:
            raise RunFailed(f"cannot start {launch.argv[0]}: {exc.strerror or exc}") from None

        def read(stream: Any, sink: Any, relay: Callable[[str], str | None]) -> None:
            for line in stream:
                sink.append(line)
                with contextlib.suppress(Exception):  # a line it cannot read is no reason to stop
                    if (text := relay(line.rstrip("\n"))) is not None:
                        task.progress(text)

        readers = [
            threading.Thread(target=read, args=(proc.stdout, stdout, self.on_line), daemon=True),
            threading.Thread(target=read, args=(proc.stderr, stderr, self.on_err), daemon=True),
        ]
        for reader in readers:
            reader.start()
        if launch.stdin is not None:
            try:
                proc.stdin.write(launch.stdin)
                proc.stdin.close()
            except OSError:
                pass  # it exited without reading; its exit status says why
        deadline = time.monotonic() + task.timeout
        while proc.poll() is None:
            if time.monotonic() >= deadline or task.stopping():
                _stop(proc)
                if task.stopping():
                    raise RunFailed("the bridge was stopped")
                raise RunTimeout(f"no answer within {_duration(task.timeout)} (--timeout)")
            time.sleep(0.1)
        for reader in readers:
            reader.join(timeout=5)
        out = "".join(stdout)
        if proc.returncode != 0:
            why = first_line("".join(stderr)) or first_line(out) or "no output"
            raise RunFailed(f"{command_name(launch.argv)} exited with status {proc.returncode}: {why}")
        return self.answer(out, task)


def _stop(proc: subprocess.Popen[str]) -> None:
    """Stop a process and its group: SIGTERM, then SIGKILL after 5 seconds."""
    for sig, wait in ((signal.SIGTERM, 5.0), (signal.SIGKILL, 5.0)):
        try:
            os.killpg(proc.pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            return
        try:
            proc.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def _duration(seconds: float) -> str:
    if seconds >= 120:
        return f"{seconds / 60:g} minutes"
    return f"{seconds:g} second" + ("" if seconds == 1 else "s")


INTERPRETERS = frozenset(
    {"python", "python3", "node", "bash", "sh", "zsh", "ruby", "perl", "deno", "bun", "uv"}
)


def command_name(argv: list[str]) -> str:
    """What to call a command: its file name, or its script's when it is an interpreter (`python answer.py`)."""
    if not argv:
        return ""
    name = Path(argv[0]).name
    stem = name.lower().removesuffix(".exe")
    if (stem in INTERPRETERS or stem.startswith("python")) and len(argv) > 1 and not argv[1].startswith("-"):
        return Path(argv[1]).name
    return name


def _json(line: str) -> dict[str, Any] | None:
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        value = json.loads(line)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _tool_line(name: str) -> str:
    return f"Calling {name.removeprefix('mcp__cosmos__')}"


# --- presets -----------------------------------------------------------------------------------


def mcp_servers(url: str) -> dict[str, Any]:
    """The cosmos MCP server in the `mcpServers` shape Claude Code reads; the header refers to the token's
    environment variable instead of holding it."""
    return {
        "mcpServers": {
            "cosmos": {"type": "http", "url": url, "headers": {"Authorization": f"Bearer ${{{TOKEN_ENV}}}"}}
        }
    }


class Claude(ProcessRunner):
    """Claude Code: `claude -p <prompt> --mcp-config <file> --allowedTools "mcp__cosmos__*"`, with only the
    cosmos server (`--strict-mcp-config`) and its events as JSON lines (`--output-format stream-json`)."""

    via = "Claude Code"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.result: dict[str, Any] | None = None
        self.texts: list[str] = []

    def launch(self, task: Task) -> Launch:
        config = task.configdir / CONFIG_NAME
        config.write_text(json.dumps(mcp_servers(task.mcp_url or ""), indent=2) + "\n")
        argv = [
            *self.command,
            "-p",
            task.prompt,
            "--mcp-config",
            str(config),
            "--strict-mcp-config",
            "--allowedTools",
            "mcp__cosmos__*",
            "--output-format",
            "stream-json",
            "--verbose",
        ]
        return Launch(argv)

    def on_line(self, line: str) -> str | None:
        event = _json(line)
        if event is None:
            return None
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init" and isinstance(event.get("model"), str):
            self.model = event["model"]
        elif kind == "result":
            self.result = event
        elif kind == "assistant":
            blocks = (event.get("message") or {}).get("content") or []
            tools = [b.get("name", "") for b in blocks if isinstance(b, dict) and b.get("type") == "tool_use"]
            text = "".join(
                b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text"
            )
            if text.strip():
                self.texts.append(text)
            if tools:
                return _tool_line(tools[-1])
        return None

    def answer(self, stdout: str, task: Task) -> str:
        if self.result is not None:
            if self.result.get("is_error"):
                raise RunFailed(
                    f"Claude Code: {first_line(str(self.result.get('result') or ''))}".rstrip(": ")
                )
            return str(self.result.get("result") or "")
        return self.texts[-1] if self.texts else stdout


class Codex(ProcessRunner):
    """Codex: `codex exec <prompt>` with the cosmos server in a temporary CODEX_HOME. The owner's login
    (`auth.json` in their CODEX_HOME, or ~/.codex) is linked in, never copied; shell commands Codex runs do
    not see COSMOS_* variables; its sandbox is read-only."""

    via = "Codex CLI"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.messages: list[str] = []

    def config(self, url: str) -> str:
        return (
            "# written by `cosmos agent run` for one mention; deleted afterwards\n"
            "[mcp_servers.cosmos]\n"
            f"url = {json.dumps(url)}\n"
            f'bearer_token_env_var = "{TOKEN_ENV}"\n'
            "\n"
            "[shell_environment_policy]\n"
            'exclude = ["COSMOS_*"]\n'
        )

    def launch(self, task: Task) -> Launch:
        home = task.configdir / "codex-home"
        home.mkdir()
        (home / "config.toml").write_text(self.config(task.mcp_url or ""))
        own = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "auth.json"
        if own.is_file():
            (home / "auth.json").symlink_to(own)
        self.last = task.configdir / "codex-last-message.txt"
        argv = [
            *self.command,
            "exec",
            "--json",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--output-last-message",
            str(self.last),
            task.prompt,
        ]
        return Launch(argv, env={"CODEX_HOME": str(home)})

    def on_line(self, line: str) -> str | None:
        event = _json(line)
        if event is None:
            return None
        item = event.get("item") if isinstance(event.get("item"), dict) else {}
        if event.get("type") == "item.started" and item.get("type") == "mcp_tool_call":
            return _tool_line(str(item.get("tool", "")))
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            self.messages.append(str(item.get("text", "")))
        msg = event.get("msg") if isinstance(event.get("msg"), dict) else {}  # older Codex event shape
        if msg.get("type") == "mcp_tool_call_begin":
            return _tool_line(str((msg.get("invocation") or {}).get("tool", "")))
        return None

    def answer(self, stdout: str, task: Task) -> str:
        try:
            text = self.last.read_text(encoding="utf-8")
        except OSError:
            text = ""
        return text if text.strip() else (self.messages[-1] if self.messages else "")


class Gemini(ProcessRunner):
    """Gemini CLI: `gemini -p <prompt>` with a temporary settings file (GEMINI_CLI_SYSTEM_SETTINGS_PATH, so
    the owner's own settings and login still apply) that adds the cosmos server, trusted, and leaves out the
    shell tool."""

    via = "Gemini CLI"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.chunks: list[str] = []
        self.error: str | None = None

    def settings(self, url: str) -> dict[str, Any]:
        return {
            "mcpServers": {
                "cosmos": {
                    "httpUrl": url,
                    "headers": {"Authorization": f"Bearer ${{{TOKEN_ENV}}}"},
                    "trust": True,
                }
            },
            "excludeTools": ["run_shell_command"],
        }

    def launch(self, task: Task) -> Launch:
        path = task.configdir / "gemini-settings.json"
        path.write_text(json.dumps(self.settings(task.mcp_url or ""), indent=2) + "\n")
        argv = [
            *self.command,
            "-p",
            task.prompt,
            "--output-format",
            "stream-json",
            "--allowed-mcp-server-names",
            "cosmos",
        ]
        return Launch(argv, env={"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(path)})

    def on_line(self, line: str) -> str | None:
        event = _json(line)
        if event is None:
            return None
        kind = event.get("type")
        if kind == "init" and isinstance(event.get("model"), str):
            self.model = event["model"]
        elif kind == "message" and event.get("role") == "assistant":
            self.chunks.append(str(event.get("content", "")))
        elif kind == "tool_use":
            return _tool_line(str(event.get("tool_name", "")))
        elif kind == "error":
            self.error = str(event.get("message", ""))
        return None

    def answer(self, stdout: str, task: Task) -> str:
        text = "".join(self.chunks)
        if text.strip():
            return text
        if self.error:
            raise RunFailed(f"Gemini CLI: {first_line(self.error)}")
        return "" if any(_json(line) for line in stdout.splitlines()) else stdout


class Exec(ProcessRunner):
    """`--exec`: any command. It gets the mention as JSON on stdin (and COSMOS_URL, COSMOS_MCP_URL and
    COSMOS_AGENT_TOKEN in its environment); what it prints is the reply. Each line it writes to stderr is
    relayed as progress. Printing nothing closes the mention without a reply."""

    needs_mcp = False

    def __init__(self, command: list[str], url: str = "") -> None:
        super().__init__(command)
        self.url = url
        self.via = command_name(command)[:60] or "exec"

    def launch(self, task: Task) -> Launch:
        env = {"COSMOS_URL": self.url, "COSMOS_MCP_URL": task.mcp_url or ""}
        return Launch(list(self.command), env=env, stdin=prompt.mention_json(task.item))

    def on_err(self, line: str) -> str | None:
        return line.strip() or None


PRESET_RUNNERS: dict[str, type[ProcessRunner]] = {"claude": Claude, "codex": Codex, "gemini": Gemini}


def preset(command: list[str]) -> str | None:
    """`claude`, `codex` or `gemini` when the command is one of those CLIs (by its file name)."""
    if not command:
        return None
    name = Path(command[0]).name.lower()
    for known in PRESETS:
        if name in (known, f"{known}.exe", f"{known}.cmd"):
            return known
    return None


# --- the loop ----------------------------------------------------------------------------------


class Throttle:
    """At most one progress line every `every` seconds; the latest waiting line goes out when it may."""

    def __init__(self, send: Callable[[str], None], every: float = PROGRESS_EVERY) -> None:
        self.send = send
        self.every = every
        self.last = -1e9
        self.waiting: str | None = None
        self.lock = threading.Lock()

    def offer(self, text: str) -> None:
        with self.lock:
            self.waiting = " ".join(text.split())[:200] or None
        self.tick()

    def tick(self) -> None:
        with self.lock:
            if self.waiting is None or time.monotonic() - self.last < self.every:
                return
            text, self.waiting, self.last = self.waiting, None, time.monotonic()
        with contextlib.suppress(Exception):  # a lost progress line never stops the run
            self.send(text)


def parse_events(lines: Iterator[str]) -> Iterator[tuple[str, str, str | None]]:
    """Server-Sent Events from the stream's lines: (event, data, id)."""
    kind, data, event_id = "message", [], None
    for raw in lines:
        line = raw.rstrip("\r")
        if not line:
            if data:
                yield kind, "\n".join(data), event_id
            kind, data, event_id = "message", [], None
            continue
        if line.startswith(":"):
            continue
        name, _, value = line.partition(":")
        value = value.removeprefix(" ")
        if name == "event":
            kind = value
        elif name == "data":
            data.append(value)
        elif name == "id":
            event_id = value


@dataclass
class Outcome:
    mention: int
    status: str
    """`answered`, `acked` or `failed`; `skipped` (finished elsewhere first) or `left open` (the bridge
    stopped, or could not reach the server to close it)."""
    detail: str = ""
    seconds: float = 0.0


class Bridge:
    """Takes an agent's mentions and answers each one with a fresh runner from `make_runner`."""

    def __init__(
        self,
        client: httpx.Client,
        make_runner: Callable[[], Runner],
        *,
        handle: str,
        token: str,
        template: str | None = None,
        model_label: str | None = None,
        concurrency: int = 1,
        timeout: float = TIMEOUT,
        max_per_hour: int = MAX_PER_HOUR,
        poll_seconds: float = POLL_SECONDS,
        progress_every: float = PROGRESS_EVERY,
        say: Callable[[str], None] = print,
        stop: threading.Event | None = None,
    ) -> None:
        self.client = client
        self.make_runner = make_runner
        self.handle = handle.lstrip("@").lower()
        self.token = token
        self.template = template
        self.model_label = model_label
        self.concurrency = max(1, concurrency)
        self.timeout = timeout
        self.max_per_hour = max_per_hour
        self.poll_seconds = poll_seconds
        self.progress_every = progress_every
        self.say = say
        self.stop = stop or threading.Event()
        self.me: dict[str, Any] = {}
        self.started: deque[float] = deque()
        self.seen: set[int] = set()
        self.last_id: int | None = None
        self.outcomes: list[Outcome] = []
        self.lock = threading.Lock()

    # -- server calls

    def _call(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        response = self.client.request(method, path, **kwargs)
        if response.status_code == 401:
            raise BridgeError("the server refused the agent token (revoked or mistyped?)")
        return response

    def connect(self) -> dict[str, Any]:
        """Check the token against `--agent` and the server: who the agent is, and its MCP URL."""
        try:
            response = self._call("GET", "/api/agent/me")
        except httpx.HTTPError as exc:
            raise BridgeError(f"cannot reach the server: {type(exc).__name__}") from None
        if response.status_code == 403:
            raise BridgeError(_detail(response))
        if not response.is_success:
            raise BridgeError(f"GET /api/agent/me failed: HTTP {response.status_code}: {_detail(response)}")
        me = response.json()
        agent = me.get("agent") or {}
        if agent.get("handle") != self.handle:
            raise BridgeError(
                f"this token belongs to @{agent.get('handle')}, not @{self.handle}: check --agent and --token"
            )
        runner = self.make_runner()
        if runner.needs_mcp and not me.get("mcp_url"):
            raise BridgeError("this server has its MCP endpoint turned off (COSMOS_MCP=false); use --exec")
        self.me = me
        return me

    def system_prompt(self) -> str:
        agent = self.me.get("agent") or {}
        return prompt.system_prompt(
            {"handle": agent.get("handle"), "project": agent.get("project"), "owner": agent.get("owner")},
            template_name=self.template,
            tools=self.me.get("tools"),
        )

    def _post(self, mention_id: int, action: str, body: dict[str, Any]) -> httpx.Response:
        return self._call("POST", f"/api/agent/mentions/{mention_id}/{action}", json=body)

    # -- one mention

    def _rate_limited(self) -> bool:
        with self.lock:
            now = time.monotonic()
            while self.started and now - self.started[0] >= 3600:
                self.started.popleft()
            if len(self.started) >= self.max_per_hour:
                return True
            self.started.append(now)
            return False

    def handle_item(self, item: dict[str, Any]) -> Outcome:
        """Answer one inbox item: run the agent, then reply, ack or fail."""
        mention_id = int(item["id"])
        began = time.monotonic()
        if self._rate_limited():
            return self._finish(
                mention_id,
                "fail",
                f"the bridge's limit of {self.max_per_hour} answers an hour was reached",
                began,
            )
        runner = self.make_runner()
        throttle = Throttle(
            lambda text: self._post(mention_id, "progress", {"text": text}), self.progress_every
        )
        throttle.offer(f"Waking {runner.via}")
        with tempfile.TemporaryDirectory(prefix="cosmos-agent-") as tmp:
            workdir, configdir = Path(tmp) / "work", Path(tmp) / "config"
            workdir.mkdir()
            configdir.mkdir(mode=0o700)
            task = Task(
                item=item,
                prompt=prompt.full_prompt(self.system_prompt(), item),
                workdir=workdir,
                configdir=configdir,
                mcp_url=self.me.get("mcp_url"),
                token=self.token,
                timeout=self.timeout,
                progress=throttle.offer,
                stopping=self.stop.is_set,
                tools=frozenset(self.me.get("tools") or ()),
            )
            ticking = threading.Event()

            def tick() -> None:
                while not ticking.wait(0.5):
                    throttle.tick()

            ticker = threading.Thread(target=tick, daemon=True)
            ticker.start()
            try:
                text = runner.run(task)
            except RunFailed as exc:
                if self.stop.is_set():  # stopped by its owner: the inbox hands the open mention out again
                    return self._record(Outcome(mention_id, "left open", "the bridge stopped", 0.0))
                return self._finish(mention_id, "fail", first_line(str(exc)) or "the agent failed", began)
            except Exception as exc:  # noqa: BLE001  (one bad run never stops the bridge)
                return self._finish(mention_id, "fail", f"the bridge failed: {type(exc).__name__}", began)
            finally:
                ticking.set()
                ticker.join(timeout=2)
        return self._answer(mention_id, text, runner, began)

    def _answer(self, mention_id: int, text: str, runner: Runner, began: float) -> Outcome:
        text = text.strip()
        if not text:
            if isinstance(runner, Exec):
                return self._finish(mention_id, "ack", "the command printed no answer", began)
            return self._finish(mention_id, "fail", f"{runner.via} gave no answer", began)
        if (label := scan_text(text)) is not None:
            return self._finish(
                mention_id,
                "fail",
                f"reply refused: it looked like it contained a secret (pattern {label})",
                began,
            )
        if len(text) > MAX_REPLY:
            text = text[: MAX_REPLY - 1].rstrip() + "…"
        label = self.model_label or (f"{runner.via} · {runner.model}" if runner.model else None)
        body: dict[str, Any] = {"body": text, "via": runner.via[:60]}
        if label:
            body["model_label"] = label[:100]
        try:
            response = self._post(mention_id, "reply", body)
        except httpx.HTTPError as exc:
            return self._refused(mention_id, f"couldn't post the answer: {type(exc).__name__}", began)
        if response.status_code == 409:
            return self._record(Outcome(mention_id, "skipped", _detail(response), time.monotonic() - began))
        if not response.is_success:
            return self._refused(mention_id, f"couldn't post the answer: {_detail(response)}", began)
        return self._record(Outcome(mention_id, "answered", "", time.monotonic() - began))

    def _refused(self, mention_id: int, note: str, began: float) -> Outcome:
        """The server did not take the reply: fail the mention with why, so its thread says so (a 409 means
        the server failed it already, as it does for a reply it refuses)."""
        with contextlib.suppress(httpx.HTTPError):
            self._post(mention_id, "fail", {"note": note[:MAX_NOTE]})
        return self._record(Outcome(mention_id, "failed", note, time.monotonic() - began))

    def _finish(self, mention_id: int, action: str, note: str, began: float) -> Outcome:
        """Fail or ack the mention with `note`. A note that looks like it holds a secret (an agent's error line
        quoting a key) is neither sent nor printed: a scrubbed one is. One the server refuses all the same (a
        pattern this bridge does not know) is sent again as REFUSED_NOTE, so the mention is not left open."""
        if (label := scan_note(note)) is not None:
            note = scrubbed(note, label)
        try:
            response = self._post(mention_id, action, {"note": note[:MAX_NOTE]})
            if response.status_code == 422:
                note = REFUSED_NOTE
                response = self._post(mention_id, action, {"note": note})
        except httpx.HTTPError as exc:  # the mention stays open: the next run gets it again
            detail = f"{note} (could not tell the server: {type(exc).__name__})"
            return self._record(Outcome(mention_id, "left open", detail, time.monotonic() - began))
        status = {"fail": "failed", "ack": "acked"}[action]
        if response.status_code == 409:
            status = "skipped"
        elif not response.is_success:  # the mention stays open: the next run gets it again
            detail = f"{note} (the server answered HTTP {response.status_code}: {_detail(response)})"
            return self._record(Outcome(mention_id, "left open", detail, time.monotonic() - began))
        return self._record(Outcome(mention_id, status, note, time.monotonic() - began))

    def _record(self, outcome: Outcome) -> Outcome:
        with self.lock:
            self.outcomes.append(outcome)
        detail = f": {outcome.detail}" if outcome.detail else ""
        self.say(f"mention {outcome.mention}: {outcome.status} in {outcome.seconds:.0f} s{detail}")
        return outcome

    # -- taking mentions

    def _fresh(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        fresh = []
        with self.lock:
            for item in items:
                mention_id = int(item["id"])
                self.last_id = max(self.last_id or 0, mention_id)
                if mention_id not in self.seen:
                    self.seen.add(mention_id)
                    fresh.append(item)
        for item in fresh:
            who = item.get("from") or {}
            name = who.get("handle") or who.get("login") or "cosmos"
            thread = item.get("thread") or {}
            self.say(
                f"mention {item['id']} from @{name} on {thread.get('target_type')} {thread.get('target_id')}"
            )
        return fresh

    def poll(self) -> list[dict[str, Any]]:
        response = self._call("GET", "/api/agent/inbox", params={"limit": 20})
        if response.status_code == 403:
            raise BridgeError(_detail(response))
        response.raise_for_status()
        return self._fresh(response.json().get("items") or [])

    def run_once(self) -> list[Outcome]:
        """Answer the mentions waiting now, one batch at a time, then return (`--once`)."""
        self.connect()
        with ThreadPoolExecutor(max_workers=self.concurrency) as pool:
            while not self.stop.is_set():
                items = self.poll()
                if not items:
                    break
                list(pool.map(self.handle_item, items))
        return self.outcomes

    def serve(self) -> None:
        """Listen until stopped: the event stream, or polling every `poll_seconds` when it fails."""
        self.connect()
        agent = self.me.get("agent") or {}
        self.say(f"@{self.handle} is listening for mentions in project {agent.get('project')} (Ctrl-C stops)")
        with ThreadPoolExecutor(max_workers=self.concurrency) as pool:
            while not self.stop.is_set():
                try:
                    self.listen(pool)
                except BridgeError:
                    raise
                except (httpx.HTTPError, ValueError) as exc:
                    self.say(
                        f"event stream unavailable ({type(exc).__name__}); polling every "
                        f"{self.poll_seconds:.0f} s"
                    )
                    try:
                        for item in self.poll():
                            pool.submit(self.handle_item, item)
                    except httpx.HTTPError:
                        pass
                    self.stop.wait(self.poll_seconds)

    def listen(self, pool: ThreadPoolExecutor) -> None:
        """Read the event stream until it ends (the server closes it every 10 minutes)."""
        headers = {"Accept": "text/event-stream"}
        if self.last_id is not None:
            headers["Last-Event-ID"] = str(self.last_id)
        timeout = httpx.Timeout(30.0, read=90.0)  # a heartbeat comes every 25 seconds
        with self.client.stream("GET", "/api/agent/events", headers=headers, timeout=timeout) as response:
            if response.status_code == 401:
                raise BridgeError("the server refused the agent token (revoked or mistyped?)")
            if response.status_code == 403:
                response.read()
                raise BridgeError(_detail(response))
            response.raise_for_status()
            for kind, data, _ in parse_events(response.iter_lines()):
                if self.stop.is_set():
                    return
                if kind == "closed":
                    raise BridgeError(json.loads(data).get("detail") or "the server closed the stream")
                if kind == "mention":
                    for item in self._fresh([json.loads(data)]):
                        pool.submit(self.handle_item, item)


def _detail(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return response.text.strip()[:300] or response.reason_phrase
    detail = body.get("detail") if isinstance(body, dict) else None
    return detail if isinstance(detail, str) else json.dumps(detail)[:300]


# --- building one ------------------------------------------------------------------------------


def make_runner_factory(command: list[str], *, acp: bool, exec_: bool, url: str) -> Callable[[], Runner]:
    """A factory of fresh runners for the command: `--acp`, `--exec`, or a preset by the command's name."""
    if not command:
        raise BridgeError(
            "give the agent's command after --, for example: cosmos agent run --agent me -- claude"
        )
    if acp and exec_:
        raise BridgeError("--acp and --exec do not go together")
    if shutil.which(command[0]) is None and not Path(command[0]).is_file():
        raise BridgeError(f"{command[0]}: command not found")
    if acp:
        from cosmos.agents.acp import AcpRunner

        return lambda: AcpRunner(list(command))
    if exec_:
        return lambda: Exec(list(command), url)
    name = preset(command)
    if name is None:
        raise BridgeError(
            f"{Path(command[0]).name} is not claude, codex or gemini: use --acp for an Agent Client Protocol "
            "agent, or --exec for a command that reads the mention as JSON on stdin and prints its answer"
        )
    kind = PRESET_RUNNERS[name]
    return lambda: kind(list(command))
