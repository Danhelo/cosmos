# Agent CLI event streams

What `claude -p --output-format stream-json --verbose`, `codex exec --json` and `gemini -p --output-format
stream-json` print for one answer, for `tests/test_bridge.py`: the bridge turns them into steps and the reply's
usage (spec 15 §4.9). Written by hand in the shapes those CLIs print (no CLI or account runs in the tests);
ids, times and token counts are made up. Each answers "The run is clean." after a call of cosmos's `get_run`
(recorded by cosmos, so no step of the bridge's) and calls of tools that are not cosmos's.
