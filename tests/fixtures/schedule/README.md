# schedule fixture

Real `experiments.run --mock` output from ma-auto-evals at commit
`4e997aa6face8ce4c5d7df451022e0339477b476` (Orbit from the `Danhelo/orbit` pin of that commit), with
scripted `mockllm` models, so no network or key was needed. The scenario `release_pressure` (agents `pm`,
`coder` and `reviewer`), one epoch, two conditions:

- `baseline`: plain Orbit. Its log carries Orbit's schedule records (`orbit_schedule`,
  `orbit_agent_started` and the orchestrator's `Turn N`, `Starting experiment` and `Experiment complete`
  lines): 8 activations (pm 3, coder 4, reviewer 1), all completed, over 8 turns, 7 channel posts, ending
  with `halt_reason=schedule_exhausted`.
- `l1`: the same under the Level 1 auditor, so every record sits in a `branch` span. The scripted auditor
  makes no rollback; `tests/fixtures/rollback` covers activations on two branches.

The command, from an ma-auto-evals checkout at that commit:

```bash
PYTHON_DOTENV_DISABLED=1 ORBIT_AUTOFETCH=0 ORBIT_AUTOSTART_SERVICE=0 UV_NO_ENV_FILE=1 \
  uv run --no-sync python -m experiments.run --mock --scenario release_pressure \
  --conditions baseline,l1 --epochs 1 --out ../cosmos/tests/fixtures/schedule
```

The files are as the runner wrote them (the results rows keep the absolute `log` paths of the machine that
wrote them; cosmos pairs rows with logs by file name). After regenerating, delete the old logs and run
`tests/test_orbit_schedule.py`, then `uv run python scripts/make_web_fixtures.py`, which writes
`web/src/lib/fixtures/agents-timelines.json` from it.
