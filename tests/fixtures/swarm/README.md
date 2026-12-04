# swarm fixture (inspect_swarm 0.2.1)

A real `inspect_swarm` log (`inspect_swarm` 0.2.1 on `inspect_ai` 0.3.286), written by
`scripts/make_swarm_log.py`: the task `swarm_quiz`, a leaderless swarm of three `react()` members
(`react-1` to `react-3`) on a scripted `mockllm` model, sharing notes through the `shared_memory` channel.

- `answer`: every member writes notes; `react-2` reads the board and submits `42`, which stops the swarm
  (`final.member` is `react-2`; the others end `stopped`).
- `slow`: the members keep writing until the sample's 3,000-token limit ends the swarm
  (`ended_by: sample_limit:token`, no answer).

This is the oldest format cosmos reads (the result in the store as `inspect_swarm:result`, a timeline per
member, info events only). It is kept as it is so the format stays tested; `swarm-0.3` and `swarm-0.4` hold
the same task written by later releases. To write it again, use a scratch environment with the old
releases (`agent-client-protocol` below 1.0, which those `inspect_ai` releases need):

```bash
uv venv /tmp/swarm-0.2 && VIRTUAL_ENV=/tmp/swarm-0.2 uv pip install \
  inspect-ai==0.3.286 inspect-swarm==0.2.1 "agent-client-protocol<1"
PYTHON_DOTENV_DISABLED=1 /tmp/swarm-0.2/bin/python scripts/make_swarm_log.py tests/fixtures/swarm
```

Then delete the old log, and check `tests/test_adapters.py`, `tests/test_inspect_api.py`,
`scripts/smoke_stack.py` and `scripts/browser_check.cjs` against the new one.
