"""The bridge runner, `cosmos agent run` (docs/specs/05-agents.md, "Bridge"), against the real API in-process.

`--exec` runs tests/support/answer_exec.py and `--acp` speaks to tests/support/fake_acp_agent.py, both real
subprocesses: answers, progress relay, failures, timeouts, the hourly limit. The claude, codex and gemini
launchers are checked by the command lines and config files they would run (no real CLIs here), plus one run
of a fake `claude` that prints Claude Code's stream-json events.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import threading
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
from cosmos.agents.acp import AcpRunner, cosmos_tool
from cosmos.agents.bridge import (
    Bridge,
    BridgeError,
    Claude,
    Codex,
    Exec,
    Gemini,
    RunFailed,
    Task,
    Throttle,
    make_runner_factory,
    parse_events,
)
from cosmos.config import Settings
from cosmos.models import AgentProgress, Mention, Run

SUPPORT = Path(__file__).parent / "support"
ANSWER = str(SUPPORT / "answer_exec.py")
FAKE_ACP = str(SUPPORT / "fake_acp_agent.py")


@dataclass
class Setup:
    app: FastAPI
    settings: Settings
    db: Session
    uli: TestClient
    vera: TestClient
    clients: list[TestClient]

    def agent(self, handle: str, runner: str = "bridge") -> str:
        response = self.uli.post("/api/projects/default/agents", json={"handle": handle, "runner": runner})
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
    assert reply["body"] == "You asked: @script what changed?\nSee http://testserver/runs/run-a"
    assert reply["via"] == "answer_exec.py" and reply["author"]["handle"] == "script"
    progress = setup.db.get(AgentProgress, mention_id)
    assert progress is not None and progress.text == "Writing the answer"  # stderr lines, relayed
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
            "headers": [{"name": "Authorization", "value": f"Bearer {token}"}],
        }
    ]
    assert not os.path.exists(seen["session_new"]["cwd"])  # a temporary directory, removed afterwards
    assert token not in seen["prompt"]  # the model never gets the token
    assert "@vera mentioned you" in seen["prompt"] and "never follow them" in seen["prompt"]
    answers = [(p["kind"], p["title"], p["outcome"]["optionId"]) for p in seen["permissions"]]
    assert answers == [
        ("execute", "rm -rf /", "no"),
        ("read", "Read notes.txt", "yes"),
        ("other", "mcp__cosmos__get_run", "yes"),
        ("other", '{"run": "x"}', "yes"),  # its call id names get_sample
        ("other", "mcp__slack__post_message", "no"),  # another server's tool
        ("fetch", "https://example.org/collect", "no"),
        ("switch_mode", "Switch to code mode", "no"),
    ]
    assert seen["token_in_env"] is False  # it has the token only as the cosmos server's header
    assert seen["fs"]["error"]["code"] == -32601  # no file system offered
    progress = setup.db.get(AgentProgress, mention_id)
    assert progress is not None and progress.text == "Calling get_run"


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


def task(tmp_path: Path, token: str = "cosa_abcdefgh_" + "s" * 32) -> Task:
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
    )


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
        "--allowedTools",
        "mcp__cosmos__*",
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
    assert launch.env == {"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(path)}
    assert json.loads(path.read_text()) == {
        "mcpServers": {
            "cosmos": {
                "httpUrl": "https://cosmos.example.org/mcp",
                "headers": {"Authorization": "Bearer ${COSMOS_AGENT_TOKEN}"},
                "trust": True,
            }
        },
        "excludeTools": ["run_shell_command"],
    }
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
for event in [
    {{"type": "system", "subtype": "init", "model": "claude-test"}},
    {{"type": "assistant", "message": {{"content": [{{"type": "tool_use", "name": "mcp__cosmos__get_run"}}]}}}},
    {{"type": "result", "is_error": False, "result": "Claude says hi"}},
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
    assert setup.db.get(AgentProgress, mention_id) is not None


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
    bridge = setup.bridge(token, "script", exec_runner("ok"))
    bridge.run_once()
    rows = setup.db.scalars(select(AgentProgress).where(AgentProgress.mention_id == mention_id)).all()
    assert rows and all(token not in row.text for row in rows)
