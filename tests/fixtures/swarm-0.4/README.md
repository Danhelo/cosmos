# swarm-0.4 fixture (inspect_swarm 0.4.4)

The `swarm` fixture's task (`swarm_quiz`: samples `answer` and `slow`, three scripted `react()` members),
written by `scripts/make_swarm_log.py` with `inspect_swarm` 0.4.4 on `inspect_ai` 0.3.294, the releases
this repository's lockfile has. In this format the swarm's evidence is Inspect's own `swarm` events (kinds
`swarm_start`, `member_result`, `final`, `result_record`, `ledger`, `metrics`) and `communication` events
(the channels' traffic); the store keeps `inspect_swarm:result_id`, `inspect_swarm:ledger` and
`inspect_swarm:metrics`, and one timeline `swarm` holds a span per member.

Regenerate it in this repository's environment (`inspect_swarm` is in the dev group):

```bash
uv run python scripts/make_swarm_log.py tests/fixtures/swarm-0.4
```

Then delete the old log and run `tests/test_adapters.py`.
