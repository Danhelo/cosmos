"""`cosmos agent run --acp`: answer a mention with any Agent Client Protocol agent, over stdio.

ACP (https://agentclientprotocol.com) is JSON-RPC 2.0, one message per line on the agent's stdin and stdout.
The bridge is the client: `initialize`, then `session/new` in the empty working directory with cosmos's MCP
server (HTTP, the agent token as its bearer header: the agent process gets it as part of an MCP server's
config, the model never sees it), then `session/prompt` with the mention. While the agent works it sends
`session/update` notifications: its message chunks (the answer) and tool calls (tools that are not cosmos's
become `tool` steps, their status from `tool_call_update`; against a server without steps, every tool call is
relayed as progress). The cosmos server's headers name the mention (X-Cosmos-Mention) when the server records
its tools' calls itself.

The bridge offers no file system and no terminal. A permission request is allowed only for thinking and for
cosmos's own MCP tools; anything else is refused: reading or searching files, editing, deleting, moving,
running commands, fetching URLs, other MCP servers' tools and kinds it does not know (whoever mentions the
agent, or the transcript it reads, may ask it to do any of these). An agent that uses a tool without asking
for permission at all is beyond the bridge's reach: run only ACP agents that ask before reading files, or
that are configured to have no file tools. The agent process does not get the token in its environment: it has it only
as the cosmos server's header. On a timeout, or when the mention is stopped, it sends `session/cancel`, then
stops the process.
"""

from __future__ import annotations

import contextlib
import json
import os
import queue
import re
import subprocess
import threading
import time
from collections import deque
from typing import Any

from cosmos.agents.bridge import (
    MENTION_HEADER,
    TOKEN_ENV,
    RunFailed,
    Runner,
    RunStopped,
    RunTimeout,
    Task,
    _duration,
    _stop,
    command_name,
    first_line,
    program,
    step_key,
)

PROTOCOL_VERSION = 1
ALLOWED_KINDS = frozenset({"think"})
"""Tool kinds whose permission requests are allowed; `other` (or none) only for cosmos's own tools
(`cosmos_tool`), and every other kind never (`read` and `search` read the owner's disk)."""
TOOL_NAME = re.compile(r"(mcp__cosmos__|cosmos__|cosmos[/.:])?([a-z][a-z0-9_]*)(?![A-Za-z0-9_])")
"""A tool's name at the start of a permission request's title or call id, with the cosmos server's prefix
as agents write it (`mcp__cosmos__get_run`, `cosmos/get_run`) or bare (Gemini CLI's call id
`get_run-<time>`)."""
GRACE = 5.0
"""Seconds an agent gets to wind down after `session/cancel`."""
EXIT_WAIT = 2.0
"""Seconds an agent that has answered gets to exit on its own before it is stopped."""
TOOL_STATUS = {"pending": "running", "in_progress": "running", "completed": "done", "failed": "failed"}
"""An ACP tool call's status -> its step's."""


class _Closed(Exception):
    pass


class Connection:
    """JSON-RPC over the agent's stdio: requests with ids and their responses, the agent's own requests
    (answered by `on_request`) and its notifications (`on_notify`)."""

    def __init__(
        self, proc: subprocess.Popen[bytes], on_request: Any, on_notify: Any, stopping: Any = lambda: False
    ) -> None:
        self.proc = proc
        self.stopping = stopping
        self.on_request = on_request
        self.on_notify = on_notify
        self.next_id = 0
        self.responses: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self.write_lock = threading.Lock()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _send(self, message: dict[str, Any]) -> None:
        data = (json.dumps({"jsonrpc": "2.0", **message}, separators=(",", ":")) + "\n").encode()
        with self.write_lock:
            try:
                self.proc.stdin.write(data)
                self.proc.stdin.flush()
            except (OSError, ValueError):
                raise _Closed from None

    def _read(self) -> None:
        for raw in self.proc.stdout:
            try:
                message = json.loads(raw)
            except (ValueError, RecursionError):
                continue  # not a protocol line (some agents log to stdout), or nested deeper than Python reads
            if not isinstance(message, dict):
                continue
            if "method" in message and "id" in message:
                self._answer(message)
            elif "method" in message:
                with contextlib.suppress(Exception):  # an update it cannot read is skipped
                    self.on_notify(message["method"], message.get("params") or {})
            elif "id" in message:
                self.responses.put(message)
        self.responses.put(None)

    def _answer(self, message: dict[str, Any]) -> None:
        try:
            result = self.on_request(message["method"], message.get("params") or {})
        except LookupError:
            reply = {"id": message["id"], "error": {"code": -32601, "message": "method not supported"}}
        else:
            reply = {"id": message["id"], "result": result}
        try:
            self._send(reply)
        except _Closed:
            pass

    def notify(self, method: str, params: dict[str, Any]) -> None:
        try:
            self._send({"method": method, "params": params})
        except _Closed:
            pass

    def request(self, method: str, params: dict[str, Any], deadline: float) -> dict[str, Any]:
        """Send a request and wait for its response until `deadline` (time.monotonic)."""
        self.next_id += 1
        request_id = self.next_id
        try:
            self._send({"id": request_id, "method": method, "params": params})
        except _Closed:
            raise RunFailed("the agent closed its input") from None
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise RunTimeout(method)
            if self.stopping():
                raise RunStopped("the bridge was stopped")
            try:
                message = self.responses.get(timeout=min(left, 0.5))
            except queue.Empty:
                continue
            if message is None:
                raise RunFailed(f"the agent exited during {method}")
            if message.get("id") != request_id:
                continue
            if "error" in message:
                error = message["error"] if isinstance(message["error"], dict) else {}
                raise RunFailed(f"{method} failed: {first_line(str(error.get('message') or error))}")
            result = message.get("result")
            return result if isinstance(result, dict) else {}


def cosmos_tool(tool: dict[str, Any], names: frozenset[str]) -> bool:
    """Whether a permission request is for one of cosmos's MCP tools (`names`, from `whoami`): its title or
    call id names one, or starts with the prefix of the server the bridge named `cosmos`."""
    for value in (tool.get("title"), tool.get("toolCallId")):
        match = TOOL_NAME.match(value.strip()) if isinstance(value, str) else None
        if match is not None and (match.group(1) or match.group(2) in names):
            return True
    return False


class AcpRunner(Runner):
    """One ACP agent process per mention."""

    via = "ACP agent"

    def __init__(self, command: list[str]) -> None:
        self.command = command
        self.via = command_name(command)[:60] or "ACP agent"
        self.chunks: list[str] = []
        self.task: Task | None = None
        self.tools: dict[str, tuple[str, str, object]] = {}
        """Tool call ids -> the key, label and kind of the tool steps sent for them."""

    def server(self, task: Task) -> dict[str, Any]:
        """cosmos's MCP server as ACP's `session/new` takes it."""
        headers = [{"name": "Authorization", "value": f"Bearer {task.token}"}]
        if task.mention is not None:
            headers.append({"name": MENTION_HEADER, "value": str(task.mention)})
        return {"type": "http", "name": "cosmos", "url": task.mcp_url or "", "headers": headers}

    def on_request(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method != "session/request_permission":
            raise LookupError(method)  # fs/* and terminal/*: not offered
        tool = params.get("toolCall") or {}
        if not isinstance(tool, dict):
            tool = {}
        options = [o for o in params.get("options") or [] if isinstance(o, dict)]
        names = self.task.tools if self.task is not None else frozenset()
        kind = tool.get("kind")
        allow = kind in ALLOWED_KINDS or (kind in (None, "other") and cosmos_tool(tool, names))
        wanted = ("allow_once", "allow_always") if allow else ("reject_once", "reject_always")
        for kind in wanted:
            for option in options:
                if option.get("kind") == kind:
                    return {"outcome": {"outcome": "selected", "optionId": option.get("optionId")}}
        return {"outcome": {"outcome": "cancelled"}}

    def on_notify(self, method: str, params: dict[str, Any]) -> None:
        if method != "session/update":
            return
        update = params.get("update") or {}
        kind = update.get("sessionUpdate")
        if kind == "agent_message_chunk":
            content = update.get("content") or {}
            if content.get("type") == "text":
                self.chunks.append(str(content.get("text", "")))
        elif kind == "tool_call" and self.task is not None:
            title = str(update.get("title") or "a tool")
            if self.task.step is None:
                self.task.progress(f"Calling {title.removeprefix('mcp__cosmos__')}")
            elif not cosmos_tool(update, self.task.tools):  # cosmos records its own tools' calls
                call = str(update.get("toolCallId") or len(self.tools) + 1)
                self.tools[call] = (step_key("tool", call), title, update.get("kind"))
                self._step(call, update.get("status"))
        elif kind == "tool_call_update" and str(update.get("toolCallId")) in self.tools:
            call = str(update.get("toolCallId"))
            key, title, tool_kind = self.tools[call]
            if isinstance(update.get("title"), str) and update["title"].strip():
                title = update["title"]
            self.tools[call] = (key, title, update.get("kind") or tool_kind)
            self._step(call, update.get("status"))

    def _step(self, call: str, status: object) -> None:
        if self.task is None or self.task.step is None:
            return
        key, title, kind = self.tools[call]
        label = program(title) if kind == "execute" else title  # a command line's arguments are input
        state = TOOL_STATUS.get(status, "running") if isinstance(status, str) else "running"
        self.task.step({"key": key, "kind": "tool", "label": label, "status": state})

    def run(self, task: Task) -> str:
        self.task = task
        env = {name: value for name, value in os.environ.items() if name != TOKEN_ENV}
        stderr: deque[bytes] = deque(maxlen=50)
        try:
            proc = subprocess.Popen(
                self.command,
                cwd=task.workdir,
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
        except OSError as exc:
            raise RunFailed(f"cannot start {self.command[0]}: {exc.strerror or exc}") from None
        threading.Thread(target=lambda: stderr.extend(proc.stderr), daemon=True).start()
        deadline = time.monotonic() + task.timeout
        conn = Connection(proc, self.on_request, self.on_notify, task.stopping)
        session_id = None
        try:
            hello = conn.request(
                "initialize",
                {
                    "protocolVersion": PROTOCOL_VERSION,
                    "clientCapabilities": {
                        "fs": {"readTextFile": False, "writeTextFile": False},
                        "terminal": False,
                    },
                    "clientInfo": {"name": "cosmos-bridge", "title": "cosmos agent run", "version": "1"},
                },
                deadline,
            )
            info = hello.get("agentInfo") or {}
            if isinstance(info, dict) and (info.get("title") or info.get("name")):
                self.via = str(info.get("title") or info.get("name"))[:60]
            mcp = (hello.get("agentCapabilities") or {}).get("mcpCapabilities") or {}
            if not mcp.get("http"):
                raise RunFailed(
                    f"{self.via} cannot use HTTP MCP servers (mcpCapabilities.http), which cosmos's tools need"
                )
            session = conn.request(
                "session/new", {"cwd": str(task.workdir), "mcpServers": [self.server(task)]}, deadline
            )
            session_id = session.get("sessionId")
            if not session_id:
                raise RunFailed("session/new returned no sessionId")
            result = conn.request(
                "session/prompt",
                {"sessionId": session_id, "prompt": [{"type": "text", "text": task.prompt}]},
                deadline,
            )
        except (RunTimeout, RunStopped) as exc:
            if session_id is not None:
                conn.notify("session/cancel", {"sessionId": session_id})
                time.sleep(min(GRACE, 0.5))
            _stop(proc)
            if isinstance(exc, RunStopped):
                raise
            raise RunTimeout(f"no answer within {_duration(task.timeout)} (--timeout)") from None
        except RunFailed as exc:
            _stop(proc)
            why = first_line(b"".join(stderr).decode(errors="replace"))
            raise RunFailed(f"{exc}" + (f" ({why})" if why and "exited" in str(exc) else "")) from None
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass
        # An agent exits by itself once its stdin closes; give it a moment before stopping it.
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=EXIT_WAIT)
        _stop(proc)
        stop = result.get("stopReason")
        if stop == "refusal":
            raise RunFailed(f"{self.via} refused to answer")
        if stop == "cancelled":
            raise RunFailed(f"{self.via} cancelled the answer")
        return "".join(self.chunks)
