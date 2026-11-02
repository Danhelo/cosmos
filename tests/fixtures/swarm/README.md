# swarm fixture

A real `inspect_swarm` log (`inspect_swarm` 0.2.1 on `inspect_ai` 0.3.286), written by
`scripts/make_swarm_log.py`: the task `swarm_quiz`, a leaderless swarm of three `react()` members
(`react-1` to `react-3`) on a scripted `mockllm` model, sharing notes through the `shared_memory` channel.

- `answer`: every member writes notes; `react-2` reads the board and submits `42`, which stops the swarm
  (`final.member` is `react-2`; the others end `stopped`).
- `slow`: the members keep writing until the sample's 3,000-token limit ends the swarm
  (`ended_by: sample_limit:token`, no answer).

cosmos pins the same `inspect_ai` and has `inspect_swarm` in its dev group, so regenerate it in this
repository's environment:

```bash
uv run python scripts/make_swarm_log.py tests/fixtures/swarm
```

Then delete the old log, and check `tests/test_adapters.py`, `tests/test_inspect_api.py`,
`scripts/smoke_stack.py` and `scripts/browser_check.cjs` against the new one.
