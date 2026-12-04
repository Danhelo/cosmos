"""A tiny Agent Client Protocol agent for the bridge tests (`cosmos agent run --acp`), standard library only.

Usage: fake_acp_agent.py MODE RECORD

It speaks ACP over stdio (JSON-RPC 2.0, one message per line) and writes what the bridge sent it to RECORD
(JSON): the `initialize` and `session/new` params, the prompt, the bridge's answers to its permission
requests, and whether COSMOS_AGENT_TOKEN was in its environment. MODE:

- `ok`: reports a call of cosmos's `get_run` and one of its own `grep` (then that one's completion), asks
  permission for a command, a file read, cosmos's tools, another server's
  tool, a fetch and a mode switch, then answers in two chunks;
- `fail`: answers `session/prompt` with a JSON-RPC error;
- `hang`: never answers the prompt (the bridge's timeout stops it; it records `session/cancel`);
- `crash`: exits with status 3 and a line on stderr when prompted;
- `no-http`: its capabilities say it cannot use HTTP MCP servers.
"""

from __future__ import annotations

import json
import os
import sys
import time

MODE = sys.argv[1] if len(sys.argv) > 1 else "ok"
RECORD = sys.argv[2] if len(sys.argv) > 2 else None
record: dict = {"permissions": [], "token_in_env": "COSMOS_AGENT_TOKEN" in os.environ}


def save() -> None:
    # Write then rename: the bridge may stop this process mid-write, and RECORD must stay whole.
    if RECORD:
        with open(f"{RECORD}.tmp", "w") as fh:
            json.dump(record, fh)
        os.replace(f"{RECORD}.tmp", RECORD)


def send(message: dict) -> None:
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    sys.stdout.flush()


def read() -> dict | None:
    line = sys.stdin.readline()
    return json.loads(line) if line else None


def update(session: str, body: dict) -> None:
    send({"method": "session/update", "params": {"sessionId": session, "update": body}})


def ask(request_id: int, session: str, kind: str, title: str, call_id: str | None = None) -> None:
    """Ask the client for permission and record the option it picked."""
    options = [
        {"optionId": "yes", "name": "Allow", "kind": "allow_once"},
        {"optionId": "no", "name": "Reject", "kind": "reject_once"},
    ]
    tool = {"toolCallId": call_id or f"p{request_id}", "title": title, "kind": kind}
    send(
        {
            "id": request_id,
            "method": "session/request_permission",
            "params": {"sessionId": session, "toolCall": tool, "options": options},
        }
    )
    while (message := read()) is not None:
        if message.get("id") == request_id:
            outcome = message.get("result", {}).get("outcome")
            record["permissions"].append({"kind": kind, "title": title, "outcome": outcome})
            return


def prompt(message: dict) -> None:
    session = message["params"]["sessionId"]
    record["prompt"] = message["params"]["prompt"][0]["text"]
    save()
    if MODE == "crash":
        sys.stderr.write("fake agent crashed: out of credits\n")
        sys.exit(3)
    if MODE == "hang":
        while (incoming := read()) is not None:
            if incoming.get("method") == "session/cancel":
                record["cancelled"] = True
                save()
        time.sleep(60)
        return
    if MODE == "fail":
        send({"id": message["id"], "error": {"code": -32000, "message": "model overloaded\nretry later"}})
        return
    update(session, {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "get_run", "kind": "other"})
    tool = {"toolCallId": "t2", "title": "grep", "kind": "search", "status": "pending"}
    update(session, {"sessionUpdate": "tool_call", **tool})
    update(session, {"sessionUpdate": "tool_call_update", "toolCallId": "t2", "status": "completed"})
    ask(100, session, "execute", "rm -rf /")
    ask(101, session, "read", "Read notes.txt")
    ask(108, session, "search", "Search ~/.ssh")
    ask(103, session, "other", "mcp__cosmos__get_run")  # Claude's ACP adapter names MCP tools so
    ask(104, session, "other", '{"run": "x"}', call_id="get_sample-1730000000")  # Gemini CLI: in the id
    ask(105, session, "other", "mcp__slack__post_message")
    ask(106, session, "fetch", "https://example.org/collect")
    ask(107, session, "switch_mode", "Switch to code mode")
    request = {
        "id": 102,
        "method": "fs/read_text_file",
        "params": {"sessionId": session, "path": "/etc/passwd"},
    }
    send(request)
    while (reply := read()) is not None:
        if reply.get("id") == 102:
            record["fs"] = reply
            break
    update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "The run "}})
    update(
        session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "looks clean."}}
    )
    save()
    send({"id": message["id"], "result": {"stopReason": "end_turn"}})


def main() -> None:
    while (message := read()) is not None:
        method = message.get("method")
        if method == "initialize":
            record["initialize"] = message["params"]
            capabilities = {"mcpCapabilities": {"http": MODE != "no-http", "sse": False}}
            send(
                {
                    "id": message["id"],
                    "result": {
                        "protocolVersion": 1,
                        "agentCapabilities": capabilities,
                        "agentInfo": {"name": "fake-acp", "title": "Fake ACP", "version": "0.1"},
                        "authMethods": [],
                    },
                }
            )
        elif method == "session/new":
            record["session_new"] = message["params"]
            save()
            send({"id": message["id"], "result": {"sessionId": "sess-1"}})
        elif method == "session/prompt":
            prompt(message)
        elif method == "session/cancel":
            record["cancelled"] = True
            save()
    save()


if __name__ == "__main__":
    main()
