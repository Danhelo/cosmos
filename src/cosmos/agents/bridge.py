"""`cosmos agent run`: the bridge runner, which wakes an agent CLI on its owner's machine for each mention.

The bridge listens on `/api/agent/events` (Server-Sent Events; it polls the inbox every 15 seconds when the
stream is not available), takes one mention at a time (`--concurrency` raises that), and for each one:

1. writes a temporary MCP config that points at `{url}/mcp` with the agent token as a bearer header, read from
   the environment variable COSMOS_AGENT_TOKEN by the CLI itself, so the token never enters the prompt;
2. starts the CLI headless in an empty temporary working directory, with a prompt built from the mention
   (`cosmos.agents.prompt`): `claude -p`, `codex exec`, `gemini -p`, an ACP agent (`--acp`,
   `cosmos.agents.acp`), or any command that reads the mention as JSON on stdin and prints its answer
   (`--exec`);
3. shows the agent's work as steps (spec 15 §4.9): its model calls with their tokens, the tools it calls that
   are not cosmos's (cosmos records its own tools' calls, which the MCP config attributes to the mention with
   the header X-Cosmos-Mention), its notes; batched at most once a second, each label scanned first. Against
   a server whose `whoami` lists no `steps` feature it relays progress lines instead (the tool calls it sees,
   at most one line every 5 seconds);
4. posts the final text as the reply, or fails the mention with the first line of the error;
5. stops the agent when a person stops the mention (a `stop` event, or a 409 whose `status` is `stopped`)
   and posts nothing more for it;
6. enforces `--timeout` (default 10 minutes) and `--max-per-hour` (default 20).

The agents keep their own logins (Claude Code with its owner's Claude plan, Codex with their ChatGPT login,
Gemini CLI with theirs): the bridge never sees or stores them. It prints nothing secret.

Client side only: httpx and the standard library, no server modules.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shlex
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
MAX_REPLY = 12_000
OLD_MAX_REPLY = 8000
"""The longest reply a server without `features` (before spec 15) takes."""
MAX_NOTE = 500
STEPS_EVERY = 1.0
"""Seconds between two requests of a mention's steps."""
MAX_LABEL = 200
MAX_BATCH = 20
"""Steps one request carries."""
MAX_STEPS = 200
"""Steps one mention may have: the bridge sends no new one past this."""
MAX_TOKENS = 10_000_000
STEP_KINDS = ("think", "tool", "note")
STEP_STATUSES = ("running", "done", "failed")
STEP_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
OWN_KEYS = "cosmos-"
"""The prefix of the keys of the steps cosmos writes itself; a runner's key may not start with it."""
BRIDGE_KEYS = "bridge-"
"""The prefix of the keys of the bridge's own note steps; an `--exec` script's key may not start with it."""
MENTION_HEADER = "X-Cosmos-Mention"
COSMOS_PREFIXES = ("mcp__cosmos__", "cosmos__")
"""How agents name the tools of the MCP server the bridge calls `cosmos`."""
PRESETS = ("claude", "codex", "gemini")
CONFIG_NAME = "cosmos-mcp.json"


class BridgeError(Exception):
    """The bridge cannot run (a bad token, the wrong agent, a server without MCP): printed, then exit 1."""


class RunFailed(Exception):
    """The agent could not answer one mention; the message's first line becomes the mention's note."""


class RunTimeout(RunFailed):
    pass


class RunStopped(RunFailed):
    """The run was stopped: by its owner (the bridge stops) or by a person who stopped the mention."""


REFUSED_NOTE = "the agent's note was refused: it looked like it contained a secret"


def scrubbed(note: str, label: str) -> str:
    """A note to send instead of `note`, which looked like it held a secret (pattern `label`): what comes
    before its first ": " (such as "<command> exited with status 1") when that part is clean, never the rest."""
    head = note.split(": ", 1)[0].strip() if ": " in note else ""
    if not head or scan_note(head) is not None:
        head = "the agent failed"
    return f"{head}: its message looked like it contained a secret (pattern {label})"


ESCAPES = re.compile(
    r"\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?"  # OSC (a window title), to BEL or ST
    r"|\x1b\[[0-?]*[ -/]*[@-~]?"  # CSI (colours, cursor moves, clearing)
    r"|\x1b[ -/]*[0-~]?"  # any other escape sequence
    r"|\x9b[0-?]*[ -/]*[@-~]?"  # CSI in its one-byte form
    r"|[\x00-\x08\x0b-\x1f\x7f-\x9f]"  # C0 (but tab and newline), DEL and C1
)
"""What a terminal acts on rather than shows."""


def printable(text: str) -> str:
    """`text` as one line without control characters and escape sequences, for the owner's terminal: an
    agent's output could otherwise retitle it, clear it or move the cursor over what the bridge printed, and
    a line break in what it quotes (a branch's key is the uploaded log's) could add lines that read as the
    bridge's own."""
    return ESCAPES.sub("", text.replace("\t", " ")).replace("\n", " ")


def first_line(text: str, limit: int = 300) -> str:
    """The first line of `text` that says something, cut to `limit` characters. A line that looks like it
    holds a secret is not cut: the cut could leave all but the end of the secret, which the scan a note gets
    before it is sent or printed (`_finish`) would then miss."""
    for line in text.splitlines():
        if line := line.strip():
            return line if scan_note(line) is not None else line[:limit]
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
    mention: int | None = None
    """The mention's id for the MCP config's X-Cosmos-Mention header; None against a server without steps."""
    step: Callable[[dict[str, Any]], None] | None = None
    """Sends a step (`{key, kind, label, status, input_tokens?, output_tokens?}`, batched); None against a
    server without steps, which gets progress lines only."""


def step_key(prefix: str, value: object) -> str:
    """A step key from a value the agent gave (a tool call's id): only the characters keys may hold."""
    return f"{prefix}-{re.sub(r'[^A-Za-z0-9._:-]', '_', str(value))}"[:64]


def is_cosmos(name: str, tools: frozenset[str]) -> bool:
    """Whether an agent's tool name is one of cosmos's MCP tools: with the server's prefix, or bare."""
    name = name.strip()
    return name.startswith(COSMOS_PREFIXES) or name in tools


def tokens(value: object) -> int:
    """A token count an agent reported, as the server takes it (0 when it is not a count)."""
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return max(0, min(value, MAX_TOKENS))


def model_call(key: str, usage: dict[str, int]) -> dict[str, Any]:
    """The `think` step of one model call."""
    return {"key": key, "kind": "think", "label": "Model call", "status": "done", **usage}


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
    usage: dict[str, int] | None = None
    """The tokens the whole answer used, when the agent reported them (sent with the reply)."""

    def run(self, task: Task) -> str:
        raise NotImplementedError


class ProcessRunner(Runner):
    """Starts a command, reads its output line by line (`on_line` turns lines into progress) and takes the
    answer from its output (`answer`). Each run gets its own runner instance."""

    def __init__(self, command: list[str]) -> None:
        self.command = command
        self.task: Task | None = None

    def launch(self, task: Task) -> Launch:
        raise NotImplementedError

    @property
    def stepping(self) -> bool:
        """Whether the server takes steps (else it gets progress lines only)."""
        return self.task is not None and self.task.step is not None

    def step(self, step: dict[str, Any]) -> bool:
        """Send a step when the server takes them; False when it does not (send a progress line instead)."""
        if self.task is None or self.task.step is None:
            return False
        self.task.step(step)
        return True

    def tool_line(self, name: str) -> str | None:
        """The progress line for a tool call: none for cosmos's own tools when cosmos records them."""
        if self.task is not None and self.stepping and is_cosmos(name, self.task.tools):
            return None
        return _tool_line(name)

    def on_line(self, line: str) -> str | None:
        """A progress line for a line of the command's stdout, or None."""
        return None

    def on_err(self, line: str) -> str | None:
        """A progress line for a line of its stderr, or None."""
        return None

    def says_why(self, line: str) -> bool:
        """Whether a line of its stderr may say why it failed (not a step it sent)."""
        return True

    def answer(self, stdout: str, task: Task) -> str:
        return stdout

    def run(self, task: Task) -> str:
        self.task = task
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
                    raise RunStopped("the bridge was stopped")
                raise RunTimeout(f"no answer within {_duration(task.timeout)} (--timeout)")
            time.sleep(0.1)
        for reader in readers:
            reader.join(timeout=5)
        out = "".join(stdout)
        if proc.returncode != 0:
            why = first_line("".join(filter(self.says_why, stderr))) or first_line(out) or "no output"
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
SHELLS = frozenset({"bash", "sh", "zsh"})
ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")
"""A variable a shell command sets before its program (`KEY=value program`)."""


def command_name(argv: list[str]) -> str:
    """What to call a command: its file name, or its script's when it is an interpreter (`python answer.py`)."""
    if not argv:
        return ""
    name = Path(argv[0]).name
    stem = name.lower().removesuffix(".exe")
    if (stem in INTERPRETERS or stem.startswith("python")) and len(argv) > 1 and not argv[1].startswith("-"):
        return Path(argv[1]).name
    return name


def program(command: object) -> str:
    """What a command step shows: the command's program (never its arguments), "command" when it has none."""
    if isinstance(command, str):
        command = command.strip().strip("`")  # ACP agents may write a command line as Markdown code
    argv = _argv(command)
    if len(argv) > 2 and Path(argv[0]).name in SHELLS and argv[1] in ("-c", "-lc"):
        argv = _argv(argv[2])  # Codex wraps commands in `bash -lc '<command>'`
    while argv and ASSIGNMENT.match(argv[0]):  # its value is input, like the arguments
        argv = argv[1:]
    return command_name(argv) or "command"


def _json(line: str) -> dict[str, Any] | None:
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        value = json.loads(line)
    except (ValueError, RecursionError):  # not JSON, or nested deeper than Python reads
        return None
    return value if isinstance(value, dict) else None


def _argv(command: object) -> list[str]:
    if isinstance(command, str):
        try:
            return shlex.split(command)
        except ValueError:
            # a quote or an escape left open (a command line cut short): only the words before the first
            # of them are known to be words, and one after it may be part of a value
            return re.split(r"[\"'\\]", command, maxsplit=1)[0].split()
    return [str(part) for part in command] if isinstance(command, list) else []


def _tool_line(name: str) -> str:
    return f"Calling {name.removeprefix('mcp__cosmos__')}"


# --- presets -----------------------------------------------------------------------------------


def mcp_headers(mention: int | None) -> dict[str, str]:
    """The cosmos MCP server's headers: the token by its environment variable (never the token itself), and
    the mention its calls are recorded on, when the server records them."""
    headers = {"Authorization": f"Bearer ${{{TOKEN_ENV}}}"}
    if mention is not None:
        headers[MENTION_HEADER] = str(mention)
    return headers


def mcp_servers(url: str, mention: int | None = None) -> dict[str, Any]:
    """The cosmos MCP server in the `mcpServers` shape Claude Code reads."""
    return {"mcpServers": {"cosmos": {"type": "http", "url": url, "headers": mcp_headers(mention)}}}


CODEX_NO_TOOLS = (
    "shell_tool",
    "unified_exec",
    "view_image",
    "apps",
    "plugins",
    "remote_plugin",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "in_app_browser",
    "image_generation",
)
"""Codex's feature flags for its built-in tools that read the disk, reach the web or the owner's connected
accounts: the shell (one-shot and interactive), the local image viewer, apps (connectors) and plugins, the
browser and computer use, and image generation. Checked against Codex 0.174 (`codex features list`, and the
tools `codex debug prompt-input` shows the model); Codex runs with `--strict-config`, so a flag a later
version renames or drops stops the run rather than being ignored."""
GEMINI_CORE_TOOLS = ("mcp_cosmos_*",)
"""Gemini CLI's allow-list of tools (`tools.core`): cosmos's MCP tools and no built-in tool, whatever its
name, so a built-in tool a later version adds is not enabled. Gemini CLI 0.72 enforces it as a policy that
denies every other tool, MCP tools included, hence the cosmos server's tools are listed."""
GEMINI_NO_TOOLS = (
    "run_shell_command",
    "read_file",
    "read_many_files",
    "list_directory",
    "glob",
    "grep_search",
    "search_file_content",  # grep_search's name before
    "write_file",
    "replace",
    "web_fetch",
    "google_web_search",
    "save_memory",
    "activate_skill",
    "invoke_agent",
)
"""Gemini CLI's built-in tools that touch the owner's files, run commands, reach the web or start a subagent:
left out as well (`tools.exclude`), for a version that reads the allow-list differently."""
GEMINI_SETTINGS_DIR = ".gemini"
"""Where Gemini CLI reads a workspace's settings, in the agent's working directory."""


class Claude(ProcessRunner):
    """Claude Code: `claude -p <prompt> --mcp-config <file> --allowedTools "mcp__cosmos__*"`, with only the
    cosmos server (`--strict-mcp-config`) and its events as JSON lines (`--output-format stream-json`).

    Whoever can mention the agent writes part of its prompt, so it gets cosmos's tools and nothing else: no
    built-in tools (`--tools ""`: no Read, Grep, Bash, WebFetch...), none of the owner's settings files and
    the allow rules in them (`--setting-sources ""`), and anything not allowed is denied rather than asked
    (`--permission-mode dontAsk`)."""

    via = "Claude Code"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.result: dict[str, Any] | None = None
        self.texts: list[str] = []
        self.calls: dict[str, int] = {}
        """Assistant message ids, numbered in order: one model call each."""

    def launch(self, task: Task) -> Launch:
        config = task.configdir / CONFIG_NAME
        config.write_text(json.dumps(mcp_servers(task.mcp_url or "", task.mention), indent=2) + "\n")
        argv = [
            *self.command,
            "-p",
            task.prompt,
            "--mcp-config",
            str(config),
            "--strict-mcp-config",
            "--tools",
            "",
            "--setting-sources",
            "",
            "--allowedTools",
            "mcp__cosmos__*",
            "--permission-mode",
            "dontAsk",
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
            if isinstance(event.get("usage"), dict):
                self.usage = self.tokens(event["usage"])
        elif kind == "assistant":
            message = event.get("message") if isinstance(event.get("message"), dict) else {}
            blocks = message.get("content") or []
            tools = [b.get("name", "") for b in blocks if isinstance(b, dict) and b.get("type") == "tool_use"]
            text = "".join(
                b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text"
            )
            if text.strip():
                self.texts.append(text)
            if isinstance(message.get("id"), str):
                n = self.calls.setdefault(message["id"], len(self.calls) + 1)
                usage = self.tokens(message.get("usage") or {})
                self.step(model_call(f"call-{n}", usage))
            if tools:
                return self.tool_line(tools[-1])
        return None

    @staticmethod
    def tokens(usage: dict[str, Any]) -> dict[str, int]:
        """Claude's usage as cosmos counts it: input including cache reads and writes; output."""
        read = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
        return {
            "input_tokens": min(sum(tokens(usage.get(name)) for name in read), MAX_TOKENS),
            "output_tokens": tokens(usage.get("output_tokens")),
        }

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
    (`auth.json` in their CODEX_HOME, or ~/.codex) is linked in, never copied. Its config turns off the shell
    tool, the image viewer, apps, plugins, browser and computer use, image generation (`CODEX_NO_TOOLS`) and
    web search, and its sandbox is read-only (Codex's `apply_patch` cannot write). `--strict-config` makes an
    unknown key stop the run instead of being ignored. Still, a deny-list: a built-in tool a later Codex version
    adds is not covered until it is listed here. Shell commands, should one run anyway, do not see COSMOS_*
    variables."""

    via = "Codex CLI"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.messages: list[str] = []
        self.turns = 0
        self.tools: set[str] = set()
        """The keys of the tool steps sent for its items."""

    def config(self, url: str, mention: int | None = None) -> str:
        header = f'http_headers = {{ "{MENTION_HEADER}" = "{mention}" }}\n' if mention is not None else ""
        return (
            "# written by `cosmos agent run` for one mention; deleted afterwards\n"
            'web_search = "disabled"\n'
            "\n"
            "[mcp_servers.cosmos]\n"
            f"url = {json.dumps(url)}\n"
            f'bearer_token_env_var = "{TOKEN_ENV}"\n'
            f"{header}"
            "\n"
            "[shell_environment_policy]\n"
            'exclude = ["COSMOS_*"]\n'
            "\n"
            "[features]\n" + "".join(f"{name} = false\n" for name in CODEX_NO_TOOLS)
        )

    def launch(self, task: Task) -> Launch:
        home = task.configdir / "codex-home"
        home.mkdir()
        (home / "config.toml").write_text(self.config(task.mcp_url or "", task.mention))
        own = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "auth.json"
        if own.is_file():
            (home / "auth.json").symlink_to(own)
        self.last = task.configdir / "codex-last-message.txt"
        argv = [
            *self.command,
            "exec",
            "--json",
            "--strict-config",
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
        kind = event.get("type")
        item = event.get("item") if isinstance(event.get("item"), dict) else {}
        if kind == "turn.completed":
            self.turns += 1
            usage = event.get("usage") if isinstance(event.get("usage"), dict) else {}
            counted = {name: tokens(usage.get(name)) for name in ("input_tokens", "output_tokens")}
            self.step(model_call(f"turn-{self.turns}", counted))
        if kind in ("item.started", "item.completed") and (name := self.tool_name(item)) is not None:
            key = step_key("tool", item.get("id") or name)
            if kind == "item.started" or key in self.tools:
                failed = item.get("status") == "failed" or tokens(item.get("exit_code")) > 0
                status = "running" if kind == "item.started" else "failed" if failed else "done"
                self.tools.add(key)
                if self.step({"key": key, "kind": "tool", "label": name, "status": status}):
                    return None
        if kind == "item.started" and item.get("type") == "mcp_tool_call" and not self.stepping:
            return _tool_line(str(item.get("tool", "")))
        if kind == "item.completed" and item.get("type") == "agent_message":
            self.messages.append(str(item.get("text", "")))
        msg = event.get("msg") if isinstance(event.get("msg"), dict) else {}  # older Codex event shape
        if msg.get("type") == "mcp_tool_call_begin":
            invocation = msg.get("invocation") if isinstance(msg.get("invocation"), dict) else {}
            if self.stepping and invocation.get("server") == "cosmos":
                return None
            return _tool_line(str(invocation.get("tool", "")))
        return None

    @staticmethod
    def tool_name(item: dict[str, Any]) -> str | None:
        """The name a tool step of this item shows: a tool that is not cosmos's, or a command's program
        (never its arguments); None for anything else (cosmos records its own tools' calls)."""
        kind = item.get("type")
        if kind == "mcp_tool_call" and item.get("server") != "cosmos":
            return str(item.get("tool") or "tool")
        if kind == "web_search":
            return "web_search"
        if kind == "command_execution":
            return program(item.get("command"))
        return None

    def answer(self, stdout: str, task: Task) -> str:
        try:
            text = self.last.read_text(encoding="utf-8")
        except OSError:
            text = ""
        return text if text.strip() else (self.messages[-1] if self.messages else "")


class Gemini(ProcessRunner):
    """Gemini CLI: `gemini -p <prompt>` with settings that add the cosmos server, trusted, allow no other MCP
    server, allow no built-in tool (`tools.core`: `GEMINI_CORE_TOOLS`; `GEMINI_NO_TOOLS` left out as well)
    and turn off tool discovery. The owner's login still applies.

    The settings are written twice. As the workspace's settings (`.gemini/settings.json` in the working
    directory, trusted for this run with GEMINI_CLI_TRUST_WORKSPACE, which wins over the owner's own
    settings): Gemini CLI 0.72 reads a system settings file only when it and every directory above it are
    owned by root and writable by nobody else, so it skips a temporary one. And as the system settings file
    (GEMINI_CLI_SYSTEM_SETTINGS_PATH), which older versions read."""

    via = "Gemini CLI"

    def __init__(self, command: list[str]) -> None:
        super().__init__(command)
        self.chunks: list[str] = []
        self.error: str | None = None
        self.tools: dict[str, tuple[str, str]] = {}
        """Tool ids -> the key and label of the tool steps sent for them."""

    def settings(self, url: str, mention: int | None = None) -> dict[str, Any]:
        return {
            "mcpServers": {
                "cosmos": {
                    "httpUrl": url,
                    "headers": mcp_headers(mention),
                    "trust": True,
                }
            },
            "mcp": {"allowed": ["cosmos"]},
            "tools": {
                "core": list(GEMINI_CORE_TOOLS),
                "exclude": list(GEMINI_NO_TOOLS),
                "discoveryCommand": "",
            },
            # where Gemini CLI before settings v2 reads them
            "coreTools": list(GEMINI_CORE_TOOLS),
            "excludeTools": list(GEMINI_NO_TOOLS),
            "toolDiscoveryCommand": "",
        }

    def launch(self, task: Task) -> Launch:
        text = json.dumps(self.settings(task.mcp_url or "", task.mention), indent=2) + "\n"
        path = task.configdir / "gemini-settings.json"
        path.write_text(text)
        workspace = task.workdir / GEMINI_SETTINGS_DIR
        workspace.mkdir(exist_ok=True)
        (workspace / "settings.json").write_text(text)
        argv = [
            *self.command,
            "-p",
            task.prompt,
            "--output-format",
            "stream-json",
            "--allowed-mcp-server-names",
            "cosmos",
        ]
        return Launch(
            argv, env={"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(path), "GEMINI_CLI_TRUST_WORKSPACE": "true"}
        )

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
            name = str(event.get("tool_name", ""))
            if self.task is not None and self.stepping and not is_cosmos(name, self.task.tools):
                key, label = step_key("tool", event.get("tool_id") or len(self.tools) + 1), name or "tool"
                self.tools[str(event.get("tool_id"))] = (key, label)
                self.step({"key": key, "kind": "tool", "label": label, "status": "running"})
                return None
            return self.tool_line(name)
        elif kind == "tool_result" and (sent := self.tools.pop(str(event.get("tool_id")), None)) is not None:
            status = "done" if event.get("status") == "success" else "failed"
            self.step({"key": sent[0], "kind": "tool", "label": sent[1], "status": status})
        elif kind == "result" and isinstance(event.get("stats"), dict):
            stats = event["stats"]
            self.usage = {name: tokens(stats.get(name)) for name in ("input_tokens", "output_tokens")}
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
    relayed as progress (a `note` step); a line that is exactly a JSON object `{"step": {key, kind, label,
    status, input_tokens?, output_tokens?}}` is sent as that step. Printing nothing closes the mention without
    a reply."""

    needs_mcp = False

    def __init__(self, command: list[str], url: str = "") -> None:
        super().__init__(command)
        self.url = url
        self.via = command_name(command)[:60] or "exec"

    def launch(self, task: Task) -> Launch:
        env = {"COSMOS_URL": self.url, "COSMOS_MCP_URL": task.mcp_url or ""}
        return Launch(list(self.command), env=env, stdin=prompt.mention_json(task.item))

    def on_err(self, line: str) -> str | None:
        if (step := self.step_line(line)) is not None:
            return None if self.step(step) else step["label"]
        return line.strip() or None

    def says_why(self, line: str) -> bool:
        return self.step_line(line) is None

    @staticmethod
    def step_line(line: str) -> dict[str, Any] | None:
        """The step a stderr line is exactly (`{"step": {...}}`), or None."""
        event = _json(line)
        return exec_step(event["step"]) if event is not None and list(event) == ["step"] else None


def exec_step(value: object) -> dict[str, Any] | None:
    """A step an `--exec` command wrote, checked as the server would take it; None when it is not one."""
    if not isinstance(value, dict):
        return None
    key, kind, label, status = (value.get(name) for name in ("key", "kind", "label", "status"))
    if not (isinstance(key, str) and STEP_KEY.match(key) and not key.startswith((OWN_KEYS, BRIDGE_KEYS))):
        return None
    if kind not in STEP_KINDS or status not in STEP_STATUSES:
        return None
    if not isinstance(label, str) or not label.strip():
        return None
    step: dict[str, Any] = {"key": key, "kind": kind, "label": label, "status": status}
    for name in ("input_tokens", "output_tokens"):
        if name in value:
            step[name] = tokens(value[name])
    return step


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
        line = " ".join(text.split())
        if scan_text(line) is not None:  # scanned whole: a cut can leave all but the end of a secret
            return
        with self.lock:
            self.waiting = line[:200] or None
        self.tick()

    def tick(self) -> None:
        with self.lock:
            if self.waiting is None or time.monotonic() - self.last < self.every:
                return
            text, self.waiting, self.last = self.waiting, None, time.monotonic()
        with contextlib.suppress(Exception):  # a lost progress line never stops the run
            self.send(text)


class Steps:
    """A mention's steps on their way to the server: the latest of each key, sent at most once every `every`
    seconds, MAX_BATCH a request. Each label is scanned here first (whole, before it is cut), and one that
    looks like it holds a secret is replaced by the step's kind; a step whose key looks like one is not sent.
    Past MAX_STEPS keys no new step is sent."""

    def __init__(self, send: Callable[[list[dict[str, Any]]], None], every: float = STEPS_EVERY) -> None:
        self.send = send
        self.every = every
        self.last = -1e9
        self.waiting: dict[str, dict[str, Any]] = {}
        self.keys: set[str] = set()
        self.notes = 0
        self.last_note: str | None = None
        self.lock = threading.Lock()
        self.sending = threading.Lock()
        """Held while a batch goes out, so two batches never race and an update never lands before its step."""

    def offer(self, step: dict[str, Any]) -> None:
        whole = " ".join(str(step.get("label") or "").split())
        label = whole[:MAX_LABEL]
        if not label or scan_text(whole) is not None:  # whole: a cut can leave all but the end of a secret
            label = step["kind"]
        if scan_text(step["key"]) is not None:  # made from a tool's name or call id: nothing replaces it
            return
        step = {**step, "label": label}
        with self.lock:
            if step["key"] not in self.keys:
                if len(self.keys) >= MAX_STEPS:
                    return
                self.keys.add(step["key"])
            self.waiting[step["key"]] = {**self.waiting.get(step["key"], {}), **step}
        self.tick()

    def note(self, text: str) -> None:
        """A progress line, as a `note` step (not when it repeats the previous one)."""
        label = " ".join(text.split())
        with self.lock:
            if not label or label == self.last_note:
                return
            self.last_note, self.notes = label, self.notes + 1
            key = f"{BRIDGE_KEYS}note-{self.notes}"
        self.offer({"key": key, "kind": "note", "label": label, "status": "done"})

    def tick(self, force: bool = False) -> None:
        with self.sending:
            with self.lock:
                if not self.waiting or (not force and time.monotonic() - self.last < self.every):
                    return
                batch, self.last = list(self.waiting.values()), time.monotonic()
                self.waiting.clear()
            for start in range(0, len(batch), MAX_BATCH):
                with contextlib.suppress(Exception):  # a lost step never stops the run
                    self.send(batch[start : start + MAX_BATCH])

    def flush(self) -> None:
        self.tick(force=True)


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
    """`answered`, `acked` or `failed`; `skipped` (finished elsewhere first), `stopped` (by a person: `detail`
    is their login, when known) or `left open` (the bridge stopped, or could not reach the server to close
    it)."""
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
        steps_every: float = STEPS_EVERY,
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
        self.steps_every = steps_every
        self.say = lambda text: say(printable(text))  # it quotes the agent's output and uploaded names
        self.stop = stop or threading.Event()
        self.me: dict[str, Any] = {}
        self.features: frozenset[str] = frozenset()
        """What the server offers runners (`whoami`): `steps` turns on steps, the mention header and usage."""
        self.stops: dict[int, threading.Event] = {}
        """Mentions a person stopped (set), by id."""
        self.stopped_by: dict[int, str | None] = {}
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
        self.features = frozenset(f for f in me.get("features") or () if isinstance(f, str))
        return me

    @property
    def steps(self) -> bool:
        return "steps" in self.features

    def system_prompt(self) -> str:
        agent = self.me.get("agent") or {}
        return prompt.system_prompt(
            {"handle": agent.get("handle"), "project": agent.get("project"), "owner": agent.get("owner")},
            template_name=self.template,
            tools=self.me.get("tools"),
        )

    def _post(self, mention_id: int, action: str, body: dict[str, Any]) -> httpx.Response:
        return self._call("POST", f"/api/agent/mentions/{mention_id}/{action}", json=body)

    def _send(self, mention_id: int, action: str, body: dict[str, Any]) -> None:
        """Post a step or a progress line, unless the mention was stopped; a 409 that says it was stopped
        stops it here (a runner that polls learns of a stop this way)."""
        if self._stop_flag(mention_id).is_set():
            return
        response = self._post(mention_id, action, body)
        if _says_stopped(response):
            self.stop_mention(mention_id, None)

    # -- stops

    def _stop_flag(self, mention_id: int) -> threading.Event:
        with self.lock:
            return self.stops.setdefault(mention_id, threading.Event())

    def stop_mention(self, mention_id: int, by: str | None) -> None:
        """A person stopped the mention (`by` their login, when the server said): its run stops, and nothing
        more is posted for it."""
        with self.lock:
            if by or mention_id not in self.stopped_by:
                self.stopped_by[mention_id] = by
            flag = self.stops.setdefault(mention_id, threading.Event())
        flag.set()

    def _stopped(self, mention_id: int, began: float) -> Outcome:
        with self.lock:
            by = self.stopped_by.get(mention_id)
        return self._record(Outcome(mention_id, "stopped", by or "", time.monotonic() - began))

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
        stopped = self._stop_flag(mention_id)
        if stopped.is_set():
            return self._stopped(mention_id, began)
        if self._rate_limited():
            return self._finish(
                mention_id,
                "fail",
                f"the bridge's limit of {self.max_per_hour} answers an hour was reached",
                began,
            )
        runner = self.make_runner()
        steps: Steps | None = None
        if self.steps:
            steps = Steps(lambda batch: self._send(mention_id, "steps", {"steps": batch}), self.steps_every)
            pacer: Steps | Throttle = steps
            progress = steps.note
        else:
            pacer = Throttle(
                lambda text: self._send(mention_id, "progress", {"text": text}), self.progress_every
            )
            progress = pacer.offer
        progress(f"Waking {runner.via}")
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
                progress=progress,
                stopping=lambda: self.stop.is_set() or stopped.is_set(),
                tools=frozenset(self.me.get("tools") or ()),
                mention=mention_id if steps is not None else None,
                step=steps.offer if steps is not None else None,
            )
            ticking = threading.Event()

            def tick() -> None:
                while not ticking.wait(0.5):
                    pacer.tick()

            ticker = threading.Thread(target=tick, daemon=True)
            ticker.start()
            try:
                try:
                    text = runner.run(task)
                finally:
                    ticking.set()
                    ticker.join(timeout=2)
                    if steps is not None:  # the last second's steps, before the reply or the failure
                        steps.flush()
            except RunFailed as exc:
                if stopped.is_set():  # stopped by a person: nothing more is posted for it
                    return self._stopped(mention_id, began)
                if self.stop.is_set():  # stopped by its owner: the inbox hands the open mention out again
                    return self._record(Outcome(mention_id, "left open", "the bridge stopped", 0.0))
                return self._finish(mention_id, "fail", first_line(str(exc)) or "the agent failed", began)
            except Exception as exc:  # noqa: BLE001  (one bad run never stops the bridge)
                return self._finish(mention_id, "fail", f"the bridge failed: {type(exc).__name__}", began)
        if stopped.is_set():
            return self._stopped(mention_id, began)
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
        longest = MAX_REPLY if self.steps else OLD_MAX_REPLY
        if len(text) > longest:
            text = text[: longest - 1].rstrip() + "…"
        label = self.model_label or (f"{runner.via} · {runner.model}" if runner.model else None)
        body: dict[str, Any] = {"body": text, "via": runner.via[:60]}
        if label:
            body["model_label"] = label[:100]
        if self.steps and runner.usage is not None:
            body["usage"] = runner.usage
        try:
            response = self._post(mention_id, "reply", body)
        except httpx.HTTPError as exc:
            return self._refused(mention_id, f"couldn't post the answer: {type(exc).__name__}", began)
        if _says_stopped(response):
            self.stop_mention(mention_id, None)
            return self._stopped(mention_id, began)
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
        if _says_stopped(response):
            self.stop_mention(mention_id, None)
            return self._stopped(mention_id, began)
        if response.status_code == 409:
            status = "skipped"
        elif not response.is_success:  # the mention stays open: the next run gets it again
            detail = f"{note} (the server answered HTTP {response.status_code}: {_detail(response)})"
            return self._record(Outcome(mention_id, "left open", detail, time.monotonic() - began))
        return self._record(Outcome(mention_id, status, note, time.monotonic() - began))

    def _record(self, outcome: Outcome) -> Outcome:
        with self.lock:
            self.outcomes.append(outcome)
        if outcome.status == "stopped":
            by = f" by {outcome.detail}" if outcome.detail else ""
            self.say(f"mention {outcome.mention}: stopped{by} in {outcome.seconds:.0f} s")
            return outcome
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
                elif kind == "stop":
                    with contextlib.suppress(ValueError):
                        stop = json.loads(data)
                        if isinstance(stop, dict) and isinstance(stop.get("mention_id"), int):
                            by = stop.get("by")
                            self.stop_mention(stop["mention_id"], by if isinstance(by, str) else None)


def _says_stopped(response: httpx.Response) -> bool:
    """A 409 that says a person stopped the mention."""
    if response.status_code != 409:
        return False
    try:
        body = response.json()
    except ValueError:
        return False
    return isinstance(body, dict) and body.get("status") == "stopped"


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
