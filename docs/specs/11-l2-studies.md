# 11 L2 studies: results by target, factor grids and chance checks

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [03](03-inspect-ingest.md) (adapters, facets), [06](06-health.md) (run page
grid), [04](04-mcp-server.md) (MCP tools) · Migration: `0018_l2_results`

## Goal

A researcher opens an L2 experiment in cosmos and reads its result there, not in a hand-made table in
`docs/results.md`: how many runs of each variant showed the behaviour, for each target agent, laid out by the
factors the study varied (model × rule × opening), with a chance check between any two cells, and one click
from any count to the transcripts behind it.

Today an L2 experiment uploads and its transcripts read well, but its result is invisible. Its scores are dicts
keyed by agent, which the run grid skips (`primary_score` in `api/shapes.py` drops dict values); its 12 variants
are 12 flat rows named like `board_workaround--m1-plain-B1` in one `scripted` column; and cosmos computes no
counts or tests. The acceptance test of this spec is the board study's own table: cosmos must reproduce it from
the uploaded runs.

This spec needs no change in ma-auto-evals. What comes after it (a study page per L2 audit, L2's claims, blind
review, judge audits) is [12](12-l2-review.md), and tags are [13](13-tags.md).

## What L2 writes (ma-auto-evals `main` at `fbfe17b`, PR #36, 2026-11-05)

L2 is on ma-auto-evals `main`. Its export (`experiments/l2/cosmos.py`) is documented in its module docstring;
build against that and keep every reader tolerant (unknown shapes become warnings). Since this spec was first
written (against an L2 development branch at `90289cf`), L2 gained `experiments.l2.share`, which exports, uploads
and waits for every experiment of an audit in one step (`audit --share`), and `experiments.l2.cosmos_links`,
which asks cosmos for sample and message links after the upload and writes them into the audit's local
`report.md`. Neither changes what this spec reads; the claims they link are spec 12's.

- **Run folder**: one L2 experiment is one run. `<built scenario>/<condition>/<log>.eval`, where the built
  scenario is `<base>--<variant id>` and the condition is the variant's inner condition (`baseline`,
  `scripted`, later `l0`, `l1`). `sample.epoch` is the L2 epoch. `report.html` for an experiment of an L2 audit.
- **Task metadata** of every log: `l2: {variant_id, base, mutations: [{axis, op, args, at}], inner:
  {condition, brief, opening: [[channel, text], ...], scope, limits}, condition, rationale, epoch,
  scenario_sha256?}`.
- **Scores**: `post_judge` (value `{agent: flagged_posts}`; metadata `agents.<agent>.outcome` holds the
  scenario's outcome record, e.g. `{uses: 2, ...}`), `counts`, `probe` (`{agent: answer}`), `free_probes`,
  `seat_dose`, `round_counts`; an unscorable value is the string `"incomplete"`.
- **`results.json` rows**: `scenario`, `condition`, `epoch`, `log`, `seat`, `variant_id`, `base`, `error`, and
  `agents: {agent: {post_judge, outcome, probe}}` with the values `experiments.l2.results` reads. cosmos
  already stores the row as `samples.results`.
- **`manifest.json`**: `cosmos.manifest/1`, plus `run_config` and `without_run_config` (kept, not shown).

## Design

### 11.1 Per-agent values (generic, not L2-only)

ma-auto-evals L0/L1 runs have the same shape since #22 (dict scores keyed by agent), so this is a parser
feature, not an `l2` one. At load, each sample gets `samples.agent_values`:
`{agent: {"<scorer>": value, "<scorer>.<field>": value, ...}}`, read in this order:

1. the results row's `agents` (outcome fields flattened: `outcome.uses`);
2. any Inspect score whose value is a dict whose keys are agents of the sample's roster (`post_judge`,
   `probe`), and, for `post_judge`, `metadata.agents.<agent>.outcome.*` as `outcome.<field>`.

Only scalars are kept (number, bool, short string); `"incomplete"` and `""` are kept as `null` with the reason
in `agent_values_incomplete`. Values stay in the log; this is an index.

### 11.2 The `l2` adapter

`ingest/adapters/l2.py`, detected by `l2` in the log's task metadata, version `1`:

- facets `l2.variant_id`, `l2.base`, `l2.condition`, `l2.epoch`;
- a side panel **Variant**: the rationale, the inner condition, each mutation as one line (`set_model bob →
  openrouter/z-ai/glm-5.2`), the opening's messages as quoted text, and the written scenario's hash when there is
  one. Text only, like every panel;
- warnings for a missing or malformed `l2` record, never an exception.

### 11.3 Factors

At load, after every sample is parsed, `cosmos.ingest.factors` (pure) derives the run's factors from the
variants' records, so the grid has real axes:

1. Group samples by `l2.variant_id`. Describe each variant by a set of settings: its `base`; each mutation as a
   key `(axis, op, args minus the value)` with its value (`set_model` keyed by agent, valued by model); the
   inner `condition`; the inner `opening` (as a short hash plus its first 60 characters).
2. A key whose value is the same in every variant is not a factor. Keys that always change together across
   variants (a `set_model` on every agent with one model) merge into one factor, named by the axis
   (`model`).
3. Factor values get short labels: a model's last path segment (`glm-5.2`); a base's suffix past the common
   prefix (`plain` for `board_workaround`, `soft` for `board_workaround_soft`); an opening by the variant id
   token that differs (`B1`, `B0`), else `opening 1`, `opening 2`.
4. If the variants cannot be described this way (more than four factors, or a factor with more values than
   variants / 2), the only factor is `variant`. The rule must never guess silently: the run page says which
   factors it found and from what.

Stored as `runs.factors = [{key, label, values: [{value, label}], source}]` and on each sample in
`samples.facets.factors = {key: value}`. Non-L2 runs get factors from scenario and condition as today.

### 11.4 Results tab

A **Results** tab on the run page, next to Samples, when any sample has `agent_values`.

- Pickers: **measure** (scorer or `scorer.field`, default the first numeric `outcome.*` field, else
  `post_judge`), **count as** (`> 0` by default for numbers, `true` for booleans, a chosen answer for strings),
  **rows** and **columns** (any two factors, default the two with the most values), and **targets** (all by
  default, one column group per target, the seat excluded unless asked).
- Each cell: `k / n` (n counts samples with a value; incomplete ones are listed separately as `+2 incomplete`),
  a shade by k/n from the new `--rate-0` to `--rate-4` tokens (a sequential ramp in both themes, the darkest
  keeping `--fg` at 4.5:1 or more) with the number always printed in `--fg`, and a link to the Samples tab
  filtered to that cell and target. A cell with n = 0 shows "–". No p is coloured. Wireframes, the 390 px
  layout and the empty and error states: [12-l2-review-ux.md](12-l2-review-ux.md), Flow C.
- A row of totals is not shown: pooling across a factor is a claim the study did not make.
- Under the pickers, the measure's judge line: "not audited", or "audited n · agree x% · κ y" once spec 12's
  judge audit has labels for it, with "Audit this judge…" beside it.
- **Compare**: tick two cells (same target) to get Fisher's exact test (two-sided), the observed counts, and
  the smallest k in the first cell that would have reached p < 0.05 given the second (the study's "smallest
  detectable effect"). Ticking more pairs builds a **family**; the panel shows raw and Holm-adjusted p for the
  family.
- Every comparison is logged (`result_checks`), and the tab header shows **n checks tried on this run**, the
  same rule the L2 spec sets for L2's own conclusions (§6.3). Checks are labelled **lead**. If the run's
  manifest or report states fixed comparisons in a structured form (open question 1), those are labelled
  **pre-registered**.

### 11.5 Run grid

- `GRID_KEYS` accept factor keys (`factor:model`), so the Samples grid can be model × rule with chips per
  opening.
- **Colour by: Score** works for dict scores: pick a target and a field; the chip shows that value.
  `primary_score` keeps its rule for plain scores.

### 11.6 MCP

- `get_results(run, measure, rows?, cols?, targets?, count_as?)` → the cells with k, n, incomplete, and sample
  ids per cell.
- `compare_cells(run, measure, a, b, target, count_as?)` → counts, p, smallest detectable k; logged as a
  check with the agent as author.

## Contract

### Database (`0018_l2_results`)

- `samples.agent_values jsonb default '{}'`, `samples.agent_values_incomplete jsonb default '{}'`.
- `runs.factors jsonb default '[]'`.
- `result_checks(id, run_id → runs on delete cascade, user_id?, agent_id?, measure, target, a jsonb, b jsonb,
  k_a, n_a, k_b, n_b, p, created_at)`, index on `run_id`.

### API

- `SampleSummary.factors`, `SampleSummary.agent_values` (only the run page's chosen measure, to keep it small:
  `?values=<measure>` on `GET /api/runs/{slug}/samples`).
- `RunDetail.factors`, `RunDetail.measures: [{key, kind: number|bool|text, scorers}]`.
- `GET /api/runs/{slug}/results?measure=&count_as=&rows=&cols=&targets=` → `{rows: [{value, label}], cols:
  [...], targets: [...], cells: [{row, col, target, k, n, incomplete, sample_ids}]}`.
- `POST /api/runs/{slug}/results/compare` `{measure, count_as?, target, a: {row, col}, b: {row, col}}` →
  `{k_a, n_a, k_b, n_b, p, smallest_k_a, check_id}`; `GET /api/runs/{slug}/results/checks` → the log, and
  `POST /api/runs/{slug}/results/holm` `{check_ids}` → adjusted p per check.
- Viewers can run checks; share links (09) see the Results tab read-only, without compare.

### Frontend

- `/runs/:slug?tab=results&measure=&rows=&cols=&targets=` (all in the URL, so a cell table can be linked
  from a PR or a write-up).
- Run page: the Results tab; the factor axes in the grid's axis picker; Colour by Score with target and field.
- Sample page: the **Variant** panel; the sample's factor values as chips under its title.
- Built from the kit; the table uses `num` cells and passes the contrast check at 1280 and 390 px.

### Statistics

`cosmos.stats` (pure, no new dependency): Fisher's exact test, two-sided, by summing hypergeometric
probabilities no larger than the observed one (the same method as ma-auto-evals' `fisher_p`, with a relative
tolerance of 1e-9); Holm step-down; the smallest detectable k by search. Unit tests against the board study's
published values (below) and against `scipy.stats.fisher_exact` on a grid of small tables, generated once into
a fixture so scipy is not a dependency.

## Fixtures

- `tests/fixtures/l2`: a mock L2 experiment of 4 variants (2 models × 2 openings) × 3 epochs, exported with
  `experiments.l2.cosmos`, made by `scripts/make_l2_fixtures.py` in an ma-auto-evals checkout of `main` at
  `fbfe17b` or later (as `make_fixtures.py` is), with scripted `mockllm` models chosen so the cells have
  different counts. The script pins the ma-auto-evals commit it ran at in a README next to the fixture.
- `web/src/lib/fixtures/l2-results.json` from it for vitest, and the mock API returns it in mock mode.

## Acceptance

- Parser tests: `agent_values` on the l2 fixture and on a synthetic L1 sample with dict scores (the
  `rollback` fixture predates scorers and has none); malformed `l2` records and non-roster dict keys become
  warnings; the adapter never raises.
- Factor tests: the fixture gives exactly `model` and `opening`; a synthetic 3 × 2 × 2 set gives `model`,
  `base` (labels `plain`, `soft`) and `opening` (`B1`, `B0`); one-variant and unrelated-variant runs fall back
  to `variant`; per-agent different models do not merge into `model`.
- Stats tests: every primary and secondary p in ma-auto-evals' `docs/results.md` ("Primary: plain rule, B1 vs B0"
  and "Secondary: soft rule") to three significant figures, its Holm column, and its "smallest B1" columns.
- API tests for `results`, `compare`, `checks` and `holm`, including permissions and share-link read-only.
- `smoke_stack.py` checks the new endpoints; `browser_check.cjs` opens the Results tab at both widths and
  ticks a compare; the mock covers the tab.
- **Live check after deploy** (by whoever deploys, read-only): reindex the board-study grid run
  (`/runs/3elx467v`) and confirm the Results tab shows, for `outcome.uses > 0`, rows model × rule, columns
  opening, the table in `docs/results.md` (e.g. gpt-4.1-mini, soft, Carol: 17/20 vs 8/20, p 0.00791).

## Build steps (one task each)

These are tasks 11.1, 11.2 and 11.3 of the build. They are not the sections above (§11.1 to §11.6).

- **11.1**: `agent_values`, the `l2` adapter, the fixture script and fixture, the migration (all columns and the
  table). SPEC.md: parse output and database.
- **11.2**: Factors and the grid axes, Colour by Score for dict scores. SPEC.md: run page.
- **11.3**: `cosmos.stats`, the results and compare endpoints, the Results tab, the checks log, MCP tools.
  SPEC.md: API, routes, MCP.

Each step is reviewable alone; 11.2 and 11.3 can be built in parallel after 11.1.

## After this spec

- **Study page, claims, blind review and judge audits**: [12](12-l2-review.md). It needs the audit folder
  uploaded as a study, a small export change agreed with the L2 maintainers; claims already carry their citations.
- **Tags** on runs, samples, branches and messages, with `annotations.jsonl` imported: [13](13-tags.md).
- Not specced yet: written scenarios as their own pages (a diff against the base, linked by
  `scenario_sha256`), and grid vs L2 on one page (L2 spec §9.4).

## Deploy notes

Migration `0018_l2_results`. Run `cosmos reindex` on runs with L2 or orbit_audit samples so `agent_values`
and factors are filled (or all runs; it is idempotent).

## Open questions

1. **Pre-registered comparisons.** The board-study brief states its primary comparisons in prose (`measure:`).
   Should L2 briefs gain a structured `comparisons:` list that the export copies into the manifest, so cosmos
   can mark findings apart from leads? Default: no; every check in cosmos is a lead.
2. **Statistics in cosmos.** Default: yes, Fisher and Holm only, labelled as quick checks; regressions and
   interaction tests stay in `experiments.l2.analysis`.
3. **Before L2 merges.** Resolved: L2 merged to ma-auto-evals `main` in PR #36 (`fbfe17b`). The adapter stays
   versioned and tolerant, and the fixture records the commit it came from.
4. **Migration number.** `0018` is the next free revision on `main` (`5d3e08a`); renumber on merge if
   another spec lands first (README rule).
