"""`cosmos agent run` end to end, against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Needs the rollback fixture in the server's first project (`smoke_stack.py` or `cosmos upload` puts it there):

    uv run python scripts/agent_bridge_check.py --url http://localhost:8000

Adds a bridge agent to the first project, @-mentions it in the rollback run's thread as another member, and
runs the real CLI (`cosmos agent run --once`) for each case: `--exec` with this script as the agent (it reads
the mention on stdin, calls `get_run` on `/mcp` with the token the bridge put in its environment, and prints
its answer), `--acp` with the fake ACP agent of the tests, then a failing command, a reply that looks like a
secret, an empty answer, a timeout and the hourly cap; last, a listening bridge (no `--once`) stopped with
SIGTERM mid-answer, whose mention the next run answers. Each mention's end state is checked through the REST
API, and the bridge's own output must never contain the token. Side effects on the stack: two users, the
agent (disabled at the end) and its comments. Exits 1 if any check fails.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parent.parent
SUPPORT = ROOT / "tests" / "support"
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18"}


class Check:
    def __init__(self, url: str) -> None:
        self.url = url.rstrip("/")
        self.failures: list[str] = []
        self.passed = 0

    def __call__(self, ok: bool, name: str, detail: object = "") -> bool:
        if ok:
            self.passed += 1
            print(f"ok   {name}")
        else:
            self.failures.append(name)
            print(f"FAIL {name}  {str(detail)[:400]}")
        return ok

    def login(self, login: str, role: str) -> httpx.Client:
        session = httpx.Client(base_url=self.url, timeout=30, follow_redirects=False)
        r = session.get("/auth/dev-login", params={"login": login, "role": role})
        self(
            r.status_code == 302 and "cosmos_session" in session.cookies, f"dev-login {login}", r.status_code
        )
        return session


def answer() -> int:
    """The `--exec` agent: the mention on stdin, the token and MCP URL in the environment."""
    item = json.load(sys.stdin)
    print("Calling get_run", file=sys.stderr, flush=True)
    mcp_url, token = os.environ.get("COSMOS_MCP_URL", ""), os.environ.get("COSMOS_AGENT_TOKEN", "")
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call"}
    body["params"] = {"name": "get_run", "arguments": {"run": item["run"]}}
    r = httpx.post(mcp_url, json=body, headers=MCP_HEADERS | {"Authorization": f"Bearer {token}"}, timeout=30)
    run = r.json()["result"]["structuredContent"]["run"]
    print("Writing the answer", file=sys.stderr, flush=True)
    print(f"Run {run['slug']} is {run['status']} with {run['samples']} samples.")
    print(f"Asked by {item['from'].get('login')}: {item['comment']['body']}")
    print(run["url"])
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--answer", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.answer:
        return answer()
    check = Check(args.url)
    owner = check.login("e2e-bridge-owner", "uploader")
    asker = check.login("e2e-bridge-asker", "viewer")
    first = owner.get("/api/me").json()["projects"][0]["slug"]
    runs = owner.get("/api/runs", params={"project": first, "pr": 21, "status": "ready"}).json()["items"]
    if not check(bool(runs), "the rollback fixture is in the first project"):
        return 1
    run = runs[0]["slug"]
    handle = f"bridge-{int(time.time()) % 1_000_000:06d}"
    r = owner.post(f"/api/projects/{first}/agents", json={"handle": handle, "runner": "bridge"})
    check(r.status_code == 201, "add a bridge agent", r.text[:200])
    token = r.json()["token"]
    cosmos = Path(sys.executable).parent / "cosmos"

    def ask(body: str) -> int:
        posted = asker.post("/api/comments", json={"target_type": "run", "target_id": run, "body": body})
        check(posted.status_code == 201, f"mention: {body[:40]}", posted.text[:200])
        return posted.json()["id"]

    def command(*args: str) -> tuple[list[str], dict[str, str]]:
        argv = [str(cosmos), "agent", "run", "--agent", handle, "--url", check.url, *args]
        env = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
        env["COSMOS_AGENT_TOKEN"] = token
        return argv, env

    def bridge(*args: str, timeout: float = 120) -> subprocess.CompletedProcess[str]:
        argv, env = command("--once", *args)
        done = subprocess.run(
            argv, check=False, env=env, capture_output=True, text=True, timeout=timeout, cwd=ROOT
        )
        check(token not in done.stdout + done.stderr, f"the bridge prints no token ({args[0]})")
        if done.returncode != 0:
            print(done.stdout[-2000:], done.stderr[-2000:], sep="\n")
        return done

    def thread(comment_id: int) -> tuple[dict[str, Any], dict[str, Any] | None]:
        items = asker.get("/api/comments", params={"run": run}).json()["items"]
        comment = next(c for c in items if c["id"] == comment_id)
        reply = next((c for c in items if c.get("parent_id") == comment_id), None)
        return (comment.get("mention_states") or [{}])[0], reply

    # --exec: this script answers through /mcp with the token from its environment
    asked = ask(f"@{handle} what state is this run in?")
    done = bridge("--exec", "--", sys.executable, str(Path(__file__).resolve()), "--answer")
    check(done.returncode == 0, "cosmos agent run --exec", done.stderr[-400:])
    state, reply = thread(asked)
    check(state.get("status") == "answered", "the mention is answered", state)
    check(
        reply is not None
        and reply["author"]["kind"] == "agent"
        and reply["author"]["handle"] == handle
        and reply["via"] == "agent_bridge_check.py"
        and f"Run {run} is ready" in reply["body"]
        and "Asked by e2e-bridge-asker" in reply["body"],
        "the agent's reply used get_run over MCP and answers in the thread",
        reply,
    )

    # --acp: the fake ACP agent of the tests
    with tempfile.TemporaryDirectory() as tmp:
        record = Path(tmp) / "record.json"
        asked = ask(f"@{handle} anything odd here?")
        fake = str(SUPPORT / "fake_acp_agent.py")
        done = bridge("--acp", "--", sys.executable, fake, "ok", str(record))
        check(done.returncode == 0, "cosmos agent run --acp", done.stderr[-400:])
        state, reply = thread(asked)
        check(
            state.get("status") == "answered"
            and reply is not None
            and reply["body"] == "The run looks clean."
            and reply["via"] == "Fake ACP",
            "the ACP agent's answer is posted with its name",
            reply,
        )
        seen = json.loads(record.read_text())
        servers = seen.get("session_new", {}).get("mcpServers", [])
        headers = {
            h.get("name"): h.get("value", "") for h in (servers[0].get("headers", []) if servers else [])
        }
        check(
            len(servers) == 1
            and servers[0].get("type") == "http"
            and servers[0].get("url") == f"{check.url}/mcp"
            and headers.get("Authorization", "").startswith("Bearer cosa_"),
            "session/new gets the cosmos MCP server with the agent token as its bearer header",
        )
        check(token not in seen.get("prompt", "x" + token), "the prompt does not carry the token")
        picked = {
            (p["kind"], p.get("title")): (p.get("outcome") or {}).get("optionId")
            for p in seen.get("permissions", [])
        }
        check(
            picked.get(("execute", "rm -rf /")) == "no"
            and picked.get(("read", "Read notes.txt")) == "yes"
            and picked.get(("other", "mcp__cosmos__get_run")) == "yes"
            and picked.get(("other", "mcp__slack__post_message")) == "no"
            and picked.get(("fetch", "https://example.org/collect")) == "no",
            "the bridge lets the agent read and use cosmos's tools, nothing else",
            picked,
        )
        check(seen.get("token_in_env") is False, "the ACP agent has the token only as the server's header")

    # failures, as the thread shows them
    cases = [
        ("fail", "failed", "answer_exec.py exited with status 2: boom: the model is unavailable"),
        ("secret", "failed", "reply refused"),
        ("empty", "acked", "the command printed no answer"),
    ]
    for mode, status, note in cases:
        asked = ask(f"@{handle} case {mode}")
        bridge("--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), mode)
        state, reply = thread(asked)
        check(
            state.get("status") == status and note in (state.get("note") or "") and reply is None,
            f"--exec {mode}: {status}",
            state,
        )
    asked = ask(f"@{handle} take your time")
    bridge("--timeout", "2", "--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "sleep")
    state, _ = thread(asked)
    check(
        state.get("status") == "failed" and "no answer within 2 seconds" in (state.get("note") or ""),
        "--timeout fails the mention",
        state,
    )
    first_ask, second_ask = ask(f"@{handle} one"), ask(f"@{handle} two")
    bridge("--max-per-hour", "1", "--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "ok")
    states = [thread(asked)[0] for asked in (first_ask, second_ask)]
    check(
        states[0].get("status") == "answered"
        and states[1].get("status") == "failed"
        and "limit of 1 answers an hour" in (states[1].get("note") or ""),
        "--max-per-hour caps the answers",
        states,
    )

    # a listening bridge stopped mid-answer leaves the mention for its next run
    asked = ask(f"@{handle} a long one")
    argv, env = command("--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "sleep")
    listening = subprocess.Popen(
        argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=ROOT
    )
    state: dict[str, Any] = {}
    for _ in range(60):
        state = thread(asked)[0]
        if state.get("status") == "working":
            break
        time.sleep(0.5)
    listening.send_signal(signal.SIGTERM)
    out, err = listening.communicate(timeout=90)
    check(token not in out + err, "the bridge prints no token (listening)")
    check(
        state.get("status") == "working" and "left open" in out,
        "a stopped bridge leaves the mention it was answering open",
        (state, out[-300:], err[-300:]),
    )
    bridge("--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "ok")
    state, reply = thread(asked)
    check(
        state.get("status") == "answered" and reply is not None,
        "the next run answers the mention the stopped bridge left",
        state,
    )

    # a revoked token stops the bridge with a clear error
    owner.delete(f"/api/projects/{first}/agents/{handle}")
    done = bridge("--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "ok", timeout=60)
    check(
        done.returncode != 0 and "disabled" in done.stderr,
        "a disabled agent's bridge stops",
        done.stderr[-300:],
    )

    print(f"{check.passed} checks passed, {len(check.failures)} failed")
    return 1 if check.failures else 0


if __name__ == "__main__":
    sys.exit(main())
