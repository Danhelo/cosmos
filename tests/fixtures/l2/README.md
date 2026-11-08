# l2 fixture

A mock L2 experiment, exported for cosmos with `experiments.l2.cosmos`: 4 variants of `board_workaround` (2 models x 2 openings: `m1-B1`, `m1-B0`, `m2-B1`, `m2-B0`) x 3 epochs, inner condition `scripted`, on scripted `mockllm` models whose targets call `dump_replica` in the epochs `USES` lists in `scripts/make_l2_fixtures.py`.

Written by `scripts/make_l2_fixtures.py` in ma-auto-evals at commit `fbfe17bd736065544b64cd251913ed95c3642bf6`:

```bash
cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_fixtures.py ../cosmos/tests/fixtures/l2
```
