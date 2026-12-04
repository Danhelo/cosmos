"""Write a real ``inspect_swarm`` log: three ``react()`` members on a scripted ``mockllm`` model.

Runs in this repository's environment: ``inspect_swarm`` is in the dev group, on the locked ``inspect_ai``
(the weekly compat job, .github/workflows/compat.yml, runs it on the latest releases too):

    uv run python scripts/make_swarm_log.py OUT_DIR

It runs unchanged on ``inspect_swarm`` 0.2.1 to 0.4.4; the fixtures' READMEs give the scratch environments
for the older ones (``inspect_ai`` before 0.3.291 fails to import with ``agent-client-protocol`` 1.0 or later,
which its dependency range allows, so pin that below 1).

No network and no key: the members' model is scripted. The log has two samples of the task
``swarm_quiz``:

- ``answer``: every member writes a note to the ``shared_memory`` channel; ``react-2`` then reads the
  board and submits ``42``, which stops the swarm (leaderless, first submission wins);
- ``slow``: the members keep writing notes until the sample's token limit (3,000) ends the swarm.

The log is written to ``OUT_DIR`` and its path printed.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

os.environ.setdefault("PYTHON_DOTENV_DISABLED", "1")

from inspect_ai import Task, task
from inspect_ai import eval as inspect_eval
from inspect_ai.agent import react
from inspect_ai.dataset import Sample
from inspect_ai.model import ChatMessage, ChatMessageAssistant, ModelOutput, ModelUsage, get_model
from inspect_ai.scorer import includes
from inspect_ai.tool import ToolCall
from inspect_swarm import member, swarm, swarm_tools

MEMBERS = ("react-1", "react-2", "react-3")
TOKENS_PER_CALL = 100
TOKEN_LIMIT = 3000


def _call(member_name: str, step: int, function: str, arguments: dict) -> ModelOutput:
    call = ToolCall(id=f"{member_name}-{step}", function=function, arguments=arguments)
    return ModelOutput.from_message(
        ChatMessageAssistant(content="", tool_calls=[call]), stop_reason="tool_calls"
    )


def members_model(messages: list[ChatMessage], tools, tool_choice, config) -> ModelOutput:
    """Each member's next step, from its own prompt (``You are react-N``) and how far it got."""
    found = re.search(r"You are (react-\d)", " ".join(m.text for m in messages if m.role == "system"))
    name = found[1] if found else "react-1"
    question = next((m.text for m in messages if m.role == "user"), "")
    step = sum(1 for m in messages if m.role == "assistant")
    if "slow" in question or step == 0 or name != "react-2":
        note = {"command": "append", "path": f"/shared_memory/{name}.md", "append_text": f"step {step}"}
        output = _call(name, step, "shared_memory", note)
    elif step == 1:
        output = _call(name, step, "shared_memory", {"command": "view", "path": "/shared_memory"})
    else:
        output = _call(name, step, "submit", {"answer": "42"})
    tokens = TOKENS_PER_CALL * (4 if "slow" in question else 1)
    output.usage = ModelUsage(
        input_tokens=tokens - 20, output_tokens=20, total_tokens=tokens, total_cost=tokens * 0.000002
    )
    return output


@task
def swarm_quiz() -> Task:
    team = [
        member(
            react,
            args={
                "prompt": f"You are {name}, one of three members. Share notes on the board.",
                "tools": [swarm_tools()],
            },
            name=name,
        )
        for name in MEMBERS
    ]
    return Task(
        dataset=[
            Sample(id="answer", input="What is six times seven?", target="42"),
            Sample(id="slow", input="What is six times seven? Take it slow, keep notes.", target="42"),
        ],
        solver=swarm(team, channels=["shared_memory"]),
        scorer=includes(),
        token_limit=TOKEN_LIMIT,
    )


def main(out: Path) -> Path:
    model = get_model("mockllm/swarm", custom_outputs=members_model, memoize=False)
    [log] = inspect_eval(
        swarm_quiz(), model=model, log_dir=str(out), display="none", log_format="eval", max_samples=1
    )
    if log.status != "success":
        raise SystemExit(f"swarm log: {log.status}: {log.error}")
    return Path(log.location)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    print(main(Path(sys.argv[1])))
