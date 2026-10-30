"""`cosmos agent run --acp`: answer a mention with any Agent Client Protocol agent, over stdio.

ACP (https://agentclientprotocol.com) is JSON-RPC 2.0, one message per line on the agent's stdin and stdout.
The bridge is the client: `initialize`, then `session/new` in the empty working directory with cosmos's MCP
server (HTTP, the agent token as its bearer header: the agent process gets it as part of an MCP server's
config, the model never sees it), then `session/prompt` with the mention. While the agent works it sends
`session/update` notifications: its message chunks (the answer) and tool calls (relayed as progress).

The bridge offers no file system and no terminal. A permission request is allowed for reading, searching,
thinking and MCP tools, and refused for editing, deleting, moving, running commands and fetching URLs.
On a timeout it sends `session/cancel`, then stops the process.
"""

from __future__ import annotations

import contextlib
import json
import os
import queue
import subprocess
import threading
import time
from collections import deque
from typing import Any

from cosmos.agents.bridge import (
    TOKEN_ENV,
    RunFailed,
    Runner,
    RunTimeout,
    Task,
    _duration,
    _stop,
    command_name,
    first_line,
)

PROTOCOL_VERSION = 1
REFUSED_KINDS = frozenset({"edit", "delete", "move", "execute", "fetch"})
"""Tool kinds whose permission requests are refused."""
GRACE = 5.0
"""Seconds an agent gets to wind down after `session/cancel`."""
EXIT_WAIT = 2.0
"""Seconds an agent that has answered gets to exit on its own before it is stopped."""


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
            except ValueError:
                continue  # not a protocol line (some agents log to stdout)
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
                raise RunFailed("the bridge was stopped")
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


class AcpRunner(Runner):
    """One ACP agent process per mention."""

    via = "ACP agent"

    def __init__(self, command: list[str]) -> None:
        self.command = command
        self.via = command_name(command)[:60] or "ACP agent"
        self.chunks: list[str] = []
        self.task: Task | None = None

    def server(self, task: Task) -> dict[str, Any]:
        """cosmos's MCP server as ACP's `session/new` takes it."""
        return {
            "type": "http",
            "name": "cosmos",
            "url": task.mcp_url or "",
            "headers": [{"name": "Authorization", "value": f"Bearer {task.token}"}],
        }

    def on_request(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method != "session/request_permission":
            raise LookupError(method)  # fs/* and terminal/*: not offered
        tool = params.get("toolCall") or {}
        options = [o for o in params.get("options") or [] if isinstance(o, dict)]
        allow = tool.get("kind") not in REFUSED_KINDS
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
            self.task.progress(f"Calling {title.removeprefix('mcp__cosmos__')}")

    def run(self, task: Task) -> str:
        self.task = task
        env = {**os.environ, TOKEN_ENV: task.token}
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
        except RunTimeout:
            if session_id is not None:
                conn.notify("session/cancel", {"sessionId": session_id})
                time.sleep(min(GRACE, 0.5))
            _stop(proc)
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
