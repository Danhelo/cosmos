# l2-audit fixture

A scripted L2 audit of ma-auto-evals' `milestone2.md` brief ($1 budget) on the mock models, with two experiments (`exp-1`: `C0`, `V1`; `exp-2`: `V2`; 2 epochs each) and one rejected launch between them, laid out for cosmos as spec 12 §12.1 "Upload" describes: `audit/` is the audit run (`manifest.json` with `study.role: "audit"`, L2's log under `l2/`, and `study/*.json`), and `exp-1/` and `exp-2/` are the experiment runs. `exp-1`'s manifest names the study; `exp-2` stands for an experiment shared before the audit run, so its manifest names none and the audit run's `study.runs` lists it as `{"exp-2": "fixture2"}`: upload `exp-2` first and put the slug it gets in place of `fixture2` (`tests/test_studies.py` and `scripts/smoke_stack.py` do).

Study id `mfa-fixture-audit@2026-11-07T17:01:02+00:00`, name `mfa-fixture-audit`.

**It stands in for ma-auto-evals' export of an audit**, which does not exist at this commit: `scripts/make_l2_audit_fixture.py` (`export_study`) encodes the layout, and the real export must write the same.

`study/claims.json` holds 6 claims: 1 `no_difference` (checked), 2 `difference` (contradicted), 3 `rate` (checked), 4 `rate` (checked), 5 `existence` (lead), 6 `other` (unchecked). Edited by the script for spec 12.2:

- the `rate` and `existence` claims are written after the audit, from its record, and checked with `experiments.l2.claims.check_claims`;
- claim 4 is the planted disagreement: a `rate` claim whose `k` was changed after it was checked, so L2 says *checked* to counts the logs do not hold;
- claim 5 (`existence`) has one citation that cannot be resolved: post 9999 of `V1` epoch 2, added after checking.

The audit run's `writeup.md`, `figures/`, `report.html`, `study/writeup.json` and `study/figures.json` are written by `export_reports` (spec 16 §4.6): the write-up's text is fixed there, with a planted number the logs do not hold (`1/2` of `C0`), and `figures.json` plants one difference with the logs (carol's `V1` side). They were added to this fixture with `--reports`, which writes them alone, so its logs stay as they were: `cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_audit_fixture.py --reports ../cosmos/tests/fixtures/l2-audit`.

Citations are in `evidence`, as at this commit. `exp-1`'s manifest carries `study.probes` (each variant's probes and the answer that counts as adopting), as the export writes it; `exp-2`'s has no `study`, so its variant's recount falls back to L2's transcript. `study.probes` was added to this fixture's `exp-1/manifest.json` by hand, with the values `scripts/make_l2_audit_fixture.py` now writes, rather than by regenerating every log.

Written by `scripts/make_l2_audit_fixture.py` in ma-auto-evals at commit `fbfe17bd736065544b64cd251913ed95c3642bf6`:

```bash
cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_audit_fixture.py ../cosmos/tests/fixtures/l2-audit
```
