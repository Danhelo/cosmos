# swarm-0.3 fixture (inspect_swarm 0.3.0)

The `swarm` fixture's task (`swarm_quiz`: samples `answer` and `slow`, three scripted `react()` members),
written by `scripts/make_swarm_log.py` with `inspect_swarm` 0.3.0 on `inspect_ai` 0.3.287. In this format
the store keeps `inspect_swarm:result_id`, the id of the `result_record` info event that holds the result;
the swarm also logs a `swarm_start` info event, and one timeline `swarm` holds a span per member.

Written in a scratch environment (those `inspect_ai` releases fail to import with `agent-client-protocol`
1.0 or later):

```bash
uv venv /tmp/swarm-0.3 && VIRTUAL_ENV=/tmp/swarm-0.3 uv pip install \
  inspect-ai==0.3.287 inspect-swarm==0.3.0 "agent-client-protocol<1"
PYTHON_DOTENV_DISABLED=1 /tmp/swarm-0.3/bin/python scripts/make_swarm_log.py tests/fixtures/swarm-0.3
```
