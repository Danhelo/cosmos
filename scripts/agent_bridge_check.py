"""`cosmos agent run` end to end, against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Needs the rollback fixture in the server's first project (`smoke_stack.py` or `cosmos upload` puts it there):

    uv run python scripts/agent_bridge_check.py --url http://localhost:8000 [--project SLUG]

`--project` names the project to use as the first one (a server set up through `/setup` has deleted its own).

Adds a bridge agent to the first project, @-mentions it in the rollback run's thread as another member, and
runs the real CLI (`cosmos agent run --once`) for each case: `--exec` with this script as the agent (it reads
the mention on stdin, calls `get_run` on `/mcp` with the token the bridge put in its environment, and prints
its answer), `--acp` with the fake ACP agent of the tests, then a failing command, a reply that looks like a
secret, an empty answer, a timeout and the hourly cap; then a listening bridge (no `--once`) stopped with
SIGTERM mid-answer, whose mention the next run answers, and one whose mention a person stops (spec 15 §4.10).
The `--exec` answer's steps are checked (spec 15 §4.9): the bridge's own note, a step the command wrote, and
the read cosmos recorded for the `get_run` call the command made with the `X-Cosmos-Mention` header. Each mention's end state is checked through the REST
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

    project: str | None = None
    """The project that stands in for the server's first project (`--project`), else None."""

    def login(self, login: str, role: str) -> httpx.Client:
        session = httpx.Client(base_url=self.url, timeout=30, follow_redirects=False)
        params = {"login": login, "role": role} | ({"project": self.project} if self.project else {})
        r = session.get("/auth/dev-login", params=params)
        self(
            r.status_code == 302 and "cosmos_session" in session.cookies, f"dev-login {login}", r.status_code
        )
        return session


def answer() -> int:
    """The `--exec` agent: the mention on stdin, the token and MCP URL in the environment."""
    item = json.load(sys.stdin)
    print("Calling get_run", file=sys.stderr, flush=True)
    step = {"key": "check-1", "kind": "tool", "label": "Look things up", "status": "done", "input_tokens": 7}
    print(json.dumps({"step": step}), file=sys.stderr, flush=True)
    mcp_url, token = os.environ.get("COSMOS_MCP_URL", ""), os.environ.get("COSMOS_AGENT_TOKEN", "")
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call"}
    body["params"] = {"name": "get_run", "arguments": {"run": item["run"]}}
    headers = MCP_HEADERS | {"Authorization": f"Bearer {token}", "X-Cosmos-Mention": str(item["id"])}
    r = httpx.post(mcp_url, json=body, headers=headers, timeout=30)
    run = r.json()["result"]["structuredContent"]["run"]
    print("Writing the answer", file=sys.stderr, flush=True)
    print(f"Run {run['slug']} is {run['status']} with {run['samples']} samples.")
    print(f"Asked by {item['from'].get('login')}: {item['comment']['body']}")
    print(run["url"])
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--project", help="the project to use as the first one (default: the server's own)")
    parser.add_argument("--answer", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.answer:
        return answer()
    check = Check(args.url)
    check.project = args.project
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

    # a new bridge agent answers only its owner (it runs on their machine): the asker's mention is not woken
    # until the owner lets the project wake it
    settings = r.json()["agent"]["settings"]
    check(
        settings.get("who_can_mention") == "owner" and settings.get("auto_triage") is False,
        "a new bridge agent answers only its owner",
        settings,
    )
    state, _ = thread(ask(f"@{handle} are you there?"))
    check(
        state.get("status") == "expired" and str(state.get("note", "")).startswith("not woken"),
        "the asker's mention of an owner-only agent is not woken",
        state,
    )
    r = owner.patch(
        f"/api/projects/{first}/agents/{handle}", json={"settings": {"who_can_mention": "project"}}
    )
    check(r.status_code == 200, "the owner lets the project wake the agent", r.text[:200])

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
    steps = asker.get(f"/api/mentions/{state.get('id')}/steps").json().get("items", [])
    labels = [(s["source"], s["kind"], s["label"]) for s in steps]
    check(
        ("runner", "note", "Waking agent_bridge_check.py") in labels
        and ("runner", "tool", "Look things up") in labels
        and ("runner", "note", "Writing the answer") in labels
        and all(s["status"] == "done" for s in steps),
        "the bridge posts its note, the command's step and its stderr lines as steps",
        labels,
    )
    read = next((s for s in steps if s["source"] == "cosmos"), None)
    check(
        read is not None
        and read["kind"] == "read"
        and (read.get("target") or {}).get("type") == "run"
        and (read.get("target") or {}).get("id") == run,
        "cosmos records the get_run call sent with X-Cosmos-Mention as a read of the run",
        labels,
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
        check(
            headers.get("X-Cosmos-Mention") == str(state.get("id")),
            "session/new names the mention in the X-Cosmos-Mention header",
            headers.get("X-Cosmos-Mention"),
        )
        check(token not in seen.get("prompt", "x" + token), "the prompt does not carry the token")
        picked = {
            (p["kind"], p.get("title")): (p.get("outcome") or {}).get("optionId")
            for p in seen.get("permissions", [])
        }
        check(
            picked.get(("execute", "rm -rf /")) == "no"
            and picked.get(("read", "Read notes.txt")) == "no"
            and picked.get(("search", "Search ~/.ssh")) == "no"
            and picked.get(("other", "mcp__cosmos__get_run")) == "yes"
            and picked.get(("other", "mcp__slack__post_message")) == "no"
            and picked.get(("fetch", "https://example.org/collect")) == "no",
            "the bridge lets the agent use cosmos's tools only: no file reads, commands or fetches",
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

    # a person stops the mention a listening bridge is answering
    asked = ask(f"@{handle} stop me")
    argv, env = command("--exec", "--", sys.executable, str(SUPPORT / "answer_exec.py"), "sleep")
    listening = subprocess.Popen(
        argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=ROOT
    )
    for _ in range(60):
        state = thread(asked)[0]
        if state.get("status") == "working":
            break
        time.sleep(0.5)
    stopped = asker.post(f"/api/mentions/{state.get('id')}/stop")
    check(stopped.status_code == 200, "the asker stops the mention", stopped.text[:200])
    time.sleep(3)  # the bridge hears the stop event and stops the command
    listening.send_signal(signal.SIGTERM)
    out, err = listening.communicate(timeout=90)
    check(token not in out + err, "the bridge prints no token (stopped)")
    check(
        f"mention {state.get('id')}: stopped by e2e-bridge-asker in " in out,
        "the bridge says who stopped the mention",
        (out[-300:], err[-300:]),
    )
    state, reply = thread(asked)
    check(
        state.get("status") == "stopped"
        and (state.get("stopped_by") or {}).get("login") == "e2e-bridge-asker"
        and reply is None,
        "a stopped mention stays stopped, with no reply",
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
