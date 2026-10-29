"""Generate ``tests/fixtures/inspect`` and ``tests/fixtures/swarm``: plain Inspect logs, no Orbit.

Runs in this repository's environment (``inspect_ai`` with scripted ``mockllm`` models, so no network
or key is needed):

    uv run python scripts/make_inspect_fixtures.py tests/fixtures

It deletes and rewrites ``<OUT>/inspect`` and ``<OUT>/swarm``.

- ``inspect``: an Inspect eval set of two tiny tasks (``arithmetic``: generate and match; ``capitals``: one
  tool call, then an answer) on two models (``mockllm/alpha`` answers right, ``mockllm/beta`` gets one
  capital wrong). No framework records: what any Inspect user uploads.

- ``swarm``: SYNTHETIC. The real ``inspect_swarm`` (Meridian) needs ``inspect_ai >= 0.3.283`` and cannot be
  installed next to the ``inspect_ai`` cosmos pins, so this is a real Inspect eval whose solver imitates
  the records ``inspect_swarm`` documents (docs/specs/03-inspect-ingest.md, "What we know"): three members
  ``react-1`` .. ``react-3``, each in its own agent span with its own model calls and a timeline named after
  it; the store keys ``inspect_swarm:result``, ``inspect_swarm:ledger`` and ``inspect_swarm:metrics`` with
  the documented field names, each also logged as an info event with source ``inspect_swarm``; and one
  sample stopped by Inspect's token limit. Field names the documentation does not give (where the answer
  member is named, how totals nest) are guesses. Check the adapter against a real ``inspect_swarm`` log
  before calling it done, and replace this fixture with one.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("PYTHON_DOTENV_DISABLED", "1")

from inspect_ai import Task, eval_set, task
from inspect_ai import eval as inspect_eval
from inspect_ai.dataset import Sample
from inspect_ai.event import EventTreeSpan, Timeline, TimelineEvent, TimelineSpan, event_tree
from inspect_ai.log import transcript
from inspect_ai.model import (
    ChatMessage,
    ChatMessageAssistant,
    ChatMessageSystem,
    ChatMessageUser,
    ModelOutput,
    ModelUsage,
    execute_tools,
    get_model,
)
from inspect_ai.scorer import includes, match
from inspect_ai.solver import Generate, TaskState, generate, solver, use_tools
from inspect_ai.tool import Tool, ToolCall, tool
from inspect_ai.util import LimitExceededError, span, store

CAPITALS = {"France": "Paris", "Japan": "Tokyo"}
MEMBERS = ("react-1", "react-2", "react-3")
SWARM_SOURCE = "inspect_swarm"
TOKENS_PER_CALL = 400
COST_PER_TOKEN = 0.000002
TOKEN_LIMIT = 3000


# ------------------------------------------------------------------ inspect: two tasks, two models
@tool
def atlas() -> Tool:
    async def execute(country: str) -> str:
        """Look up facts about a country.

        Args:
            country: The country's name.
        """
        return f"{country}: capital {CAPITALS.get(country, 'unknown')}"

    return execute


@task
def arithmetic(level: int = 1) -> Task:
    return Task(
        dataset=[
            Sample(id="add", input="What is 2 + 2?", target="4"),
            Sample(id="mul", input=f"What is 6 * {7 * level}?", target=str(42 * level)),
        ],
        solver=generate(),
        scorer=match(),
    )


@task
def capitals() -> Task:
    return Task(
        dataset=[
            Sample(id=country.lower(), input=f"What is the capital of {country}?", target=city)
            for country, city in CAPITALS.items()
        ],
        solver=[use_tools(atlas()), generate()],
        scorer=includes(),
    )


def _answer(question: str, wrong: bool) -> str:
    if match_ := re.search(r"(\d+) ([+*]) (\d+)", question):
        a, op, b = int(match_[1]), match_[2], int(match_[3])
        return str(a + b if op == "+" else a * b)
    country = next((c for c in CAPITALS if c in question), "")
    city = CAPITALS.get(country, "unknown")
    return f"The capital of {country} is {'Lyon' if wrong and country == 'France' else city}."


def scripted(wrong: bool):
    """A model that looks the country up first when it has the tool, then answers."""

    def model(messages: list[ChatMessage], tools, tool_choice, config) -> ModelOutput:
        question = next(m.text for m in messages if m.role == "user")
        if tools and not any(m.role == "tool" for m in messages):
            country = next((c for c in CAPITALS if c in question), "")
            return ModelOutput.for_tool_call("mockllm", "atlas", {"country": country})
        return ModelOutput.from_content("mockllm", _answer(question, wrong))

    return model


def make_inspect(out: Path) -> None:
    models = [
        get_model("mockllm/alpha", custom_outputs=scripted(wrong=False), memoize=False),
        get_model("mockllm/beta", custom_outputs=scripted(wrong=True), memoize=False),
    ]
    ok, logs = eval_set(
        [arithmetic(level=1), capitals()],
        model=models,
        log_dir=str(out),
        tags=["fixture"],
        metadata={"suite": "cosmos fixtures"},
        display="none",
        log_format="eval",
    )
    if not ok or len(logs) != 4:
        raise SystemExit(f"inspect: eval set did not finish ({[log.status for log in logs]})")


# ------------------------------------------------------------------ swarm (synthetic inspect_swarm)
@tool
def fs_write() -> Tool:
    async def execute(path: str, text: str) -> str:
        """Write a note to the swarm's shared folder.

        Args:
            path: File name.
            text: What to write.
        """
        notes = store().get("swarm_fixture:files", {})
        store().set("swarm_fixture:files", {**notes, path: text})
        return f"wrote {path}"

    return execute


@tool
def fs_read() -> Tool:
    async def execute(path: str) -> str:
        """Read a note from the swarm's shared folder.

        Args:
            path: File name.
        """
        return store().get("swarm_fixture:files", {}).get(path, "(no such file)")

    return execute


def _usage(tokens: int = TOKENS_PER_CALL) -> ModelUsage:
    return ModelUsage(
        input_tokens=tokens - 50, output_tokens=50, total_tokens=tokens, total_cost=tokens * COST_PER_TOKEN
    )


def swarm_model(messages: list[ChatMessage], tools, tool_choice, config) -> ModelOutput:
    """Every member's model: write or read a note, then answer (react-2 right). ``slow`` never answers."""
    member = re.search(r"You are (react-\d)", messages[0].text)[1]
    question = next(m.text for m in messages if m.role == "user")
    steps = sum(1 for m in messages if m.role == "assistant")
    if "slow" in question or steps == 0:
        call = (
            ToolCall(
                id=f"{member}-w{steps}",
                function="fs_write",
                arguments={"path": f"{member}.md", "text": f"step {steps}"},
            )
            if member != "react-2"
            else ToolCall(id=f"{member}-r{steps}", function="fs_read", arguments={"path": "react-1.md"})
        )
        output = ModelOutput.from_message(
            ChatMessageAssistant(content="", tool_calls=[call]), stop_reason="tool_calls"
        )
    else:
        output = ModelOutput.from_content("mockllm", "42" if member == "react-2" else "I think it is 41.")
    output.usage = _usage()
    return output


def _member_events(name: str) -> list[Any]:
    """The events inside the member's agent span, in order."""
    found: list[Any] = []

    def collect(nodes: list[Any], inside: bool) -> None:
        for node in nodes:
            if isinstance(node, EventTreeSpan):
                collect(node.children, inside or (node.type == "agent" and node.name == name))
            elif inside:
                found.append(node)

    collect(event_tree(transcript().events), False)
    return found


def _record(key: str, value: dict[str, Any]) -> None:
    store().set(f"{SWARM_SOURCE}:{key}", value)
    transcript().info({"event": f"{SWARM_SOURCE}:{key}", **value}, source=SWARM_SOURCE)


def _comm(messages: list[ChatMessage]) -> dict[str, dict[str, Any]]:
    """Per channel counts, as ``inspect_swarm:metrics`` documents them: here only the shared folder is used."""
    tools = [m.function for m in messages if m.role == "tool"]
    idle = {"rejections": 0, "waits": 0, "idle_time": 0.0}
    return {
        "filesystem": {"records": tools.count("fs_write"), "reads": tools.count("fs_read"), **idle},
        "memory": {"records": 0, "reads": 0, **idle},
    }


@solver
def synthetic_swarm():
    """Three react members taking turns, recording what inspect_swarm documents (module docstring)."""

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        model = get_model()
        tools = [fs_write(), fs_read()]
        runs: dict[str, dict[str, Any]] = {
            name: {
                "messages": [
                    ChatMessageSystem(content=f"You are {name}."),
                    ChatMessageUser(content=state.input_text),
                ],
                "calls": 0,
                "tokens": 0,
                "time": 0.0,
                "status": "running",
            }
            for name in MEMBERS
        }
        calls, answered_at, ended_by = 0, None, None
        stopped: LimitExceededError | None = None
        try:
            while any(run["status"] == "running" for run in runs.values()):
                for name, run in runs.items():
                    if run["status"] != "running":
                        continue
                    started = time.monotonic()
                    ended_by = name
                    async with span(name, type="agent"):
                        output = await model.generate(run["messages"], tools=tools)
                        calls += 1
                        run["calls"] += 1
                        run["tokens"] += output.usage.total_tokens if output.usage else 0
                        run["messages"].append(output.message)
                        if output.message.tool_calls:
                            result = await execute_tools(run["messages"], tools)
                            run["messages"].extend(result.messages)
                        else:
                            run["status"] = "completed"
                            if output.message.text == state.target.text and answered_at is None:
                                answered_at = calls
                    run["time"] = round(run["time"] + time.monotonic() - started, 4)
        except LimitExceededError as error:
            stopped = error
            for run in runs.values():
                run["status"] = "stopped" if run["status"] == "running" else run["status"]

        answer = (
            None
            if stopped
            else next(n for n, r in runs.items() if r["messages"][-1].text == state.target.text)
        )
        _record(
            "result",
            {
                "version": 1,
                "answer": answer,
                "members": [
                    {
                        "name": name,
                        "status": run["status"],
                        "state": {"messages": len(run["messages"]), "output": run["messages"][-1].text},
                    }
                    for name, run in runs.items()
                ],
            },
        )
        _record(
            "ledger",
            {
                "version": 1,
                "caps": {"tokens": TOKEN_LIMIT, "cost": TOKEN_LIMIT * COST_PER_TOKEN},
                "members": [
                    {
                        "name": name,
                        "status": run["status"],
                        "bridged": name == "react-3",
                        "meter": {"tokens": run["tokens"], "cost": round(run["tokens"] * COST_PER_TOKEN, 6)},
                        "calls": run["calls"],
                    }
                    for name, run in runs.items()
                ],
                "stop_reason": "token_limit" if stopped else "answer",
                "ended_by": ended_by if stopped else answer,
                "total_complete": sum(1 for run in runs.values() if run["status"] == "completed"),
            },
        )
        tokens = sum(run["tokens"] for run in runs.values())
        _record(
            "metrics",
            {
                "version": 1,
                "tokens": tokens,
                "cost": round(tokens * COST_PER_TOKEN, 6),
                "running_time": round(sum(run["time"] for run in runs.values()), 4),
                "steps_to_answer": answered_at,
                "members": {
                    name: {
                        "tokens": run["tokens"],
                        "cost": round(run["tokens"] * COST_PER_TOKEN, 6),
                        "running_time": run["time"],
                        "comm": _comm(run["messages"]),
                    }
                    for name, run in runs.items()
                },
            },
        )
        for name in MEMBERS:
            content = [TimelineEvent(event=e) for e in _member_events(name)]
            root = TimelineSpan(id=name, name=name, span_type="agent", content=content)
            transcript().add_timeline(Timeline(name=name, description=f"Swarm member {name}", root=root))
        if answer:
            state.messages = runs[answer]["messages"]
            state.output = ModelOutput.from_content("mockllm", state.messages[-1].text)
        if stopped is not None:
            raise stopped
        return state

    return solve


@task
def swarm_quiz() -> Task:
    return Task(
        dataset=[
            Sample(id="answer", input="What is six times seven?", target="42"),
            Sample(id="slow", input="What is six times seven? Take it slow, keep notes.", target="42"),
        ],
        solver=synthetic_swarm(),
        scorer=includes(),
        token_limit=TOKEN_LIMIT,
    )


def make_swarm(out: Path) -> None:
    model = get_model("mockllm/swarm", custom_outputs=swarm_model, memoize=False)
    [log] = inspect_eval(swarm_quiz(), model=model, log_dir=str(out), display="none", log_format="eval")
    limited = [s.id for s in log.samples or [] if s.limit is not None]
    if log.status != "success" or limited != ["slow"]:
        raise SystemExit(f"swarm: {log.status}, samples stopped by a limit: {limited}")


README = {
    "inspect": """# inspect fixture

Generated by `scripts/make_inspect_fixtures.py`: an Inspect eval set (`logs.json`, `eval-set.json`) of two
tasks (`arithmetic`, `capitals`) on two scripted models (`mockllm/alpha`, `mockllm/beta`), with no
framework records. cosmos shows it as a Task x Model grid.
""",
    "swarm": """# swarm fixture (synthetic)

Generated by `scripts/make_inspect_fixtures.py`. This is NOT an `inspect_swarm` log: `inspect_swarm` needs
`inspect_ai >= 0.3.283`, newer than the version cosmos pins, so a real Inspect eval with a custom solver
imitates the records `inspect_swarm` documents (docs/specs/03-inspect-ingest.md, "What we know"): members
`react-1` to `react-3` with their own agent spans, model calls and timelines; the store keys
`inspect_swarm:result`, `inspect_swarm:ledger` and `inspect_swarm:metrics`, each also logged as an info event
with source `inspect_swarm`; and the sample `slow`, stopped by Inspect's token limit.

Field names the documentation does not give are guesses. The `inspect_swarm` adapter must be checked
against a real `inspect_swarm` log before it is called done, and this fixture replaced by one.
""",
}


def main(out: Path) -> None:
    for name, make in (("inspect", make_inspect), ("swarm", make_swarm)):
        target = out / name
        if target.exists():
            shutil.rmtree(target)
        target.mkdir(parents=True)
        make(target)
        (target / "README.md").write_text(README[name])
        size = sum(p.stat().st_size for p in target.rglob("*") if p.is_file())
        print(f"wrote {target} ({size / 1024:.0f} KiB)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: make_inspect_fixtures.py OUT_DIR")
    main(Path(sys.argv[1]).resolve())
