# 06 Run health and comparison

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [01](01-projects.md); uses [03](03-inspect-ingest.md)'s `metrics` and
`limit_hit` when present · Migration: `0009_health`

## Goal

Every run and sample says at a glance whether its results can be trusted, and exactly what is wrong when not.
A run can be compared with a baseline (by default the latest comparable run on the default branch), so a PR
shows "2 regressions vs main" instead of a bare link. This serves the team's priority: stress-testing the
multi-agent system with clean results.

## Health

Computed at load time from parsed data (pure function `cosmos.health.sample_health(sample, rules)`), stored,
recomputed on reindex or when the project's rules change (a `health` job for the project's runs).

### Flags per sample

| Flag | Severity (default) | Source |
| --- | --- | --- |
| `error` | dirty | `sample.error` |
| `limit` | dirty | Inspect sample limit hit (token, time, message, cost) |
| `incomplete_score` | dirty | a score whose value is `"incomplete"` or missing for a scorer the task declares |
| `parse_warning` | dirty | warnings attributed to this sample |
| `results_missing` | notice | ma-auto-evals layout but no matching results row |
| `rejected_ops` | notice | rejected interventions (count) |
| `off_seat` | notice | off-seat interventions (count) |
| `auditor_refused` | notice | auditor turns with `refused` set |
| `adapter:<name>:<flag>` | per adapter | e.g. `inspect_swarm` ledger `total_complete = false` (notice), `stop_reason` of a cap (dirty) |

Project rules (`settings.health`) can change any flag's severity to `dirty`, `notice` or `ignore`.

### Levels

- Sample: `dirty` if any dirty flag, else `notice` if any notice, else `clean`.
- Run: `dirty` if any sample is dirty or the run has run-level warnings, `notice` likewise, else `clean`; plus
  counts per flag.

## Comparison

- **Baseline**: given explicitly (`?base=<slug>`), or `auto`: the latest `ready` run in the same project whose
  commit is on the project's default branch, with the same `name` (when the run's uploader chose one: the
  manifest's `name`, not the `<branch> @ <sha>` the server gives an unnamed run) and at least one shared
  (scenario, condition), created before this run. None found: no comparison.
- **Rows**: one per (scenario, condition) present in either run: samples, dirty rate, each numeric score's mean
  (numeric values, and numeric fields inside dict values, keyed `scorer.field`), each `metrics` key's mean,
  interventions applied, rejected and off-seat per sample. Each cell has `base`, `head`, `delta`, `n`.
- **Rules** (`settings.health.regressions`): a list of `{metric, scenario?: glob, condition?: glob, direction:
  "up"|"down", threshold: number, relative?: bool, level: "notice"|"fail"}`. Defaults: dirty rate up by more
  than 0 → fail; off-seat per sample up → notice; any score mean moving by more than 20% relative → notice.
- **Small samples**: with fewer than 3 samples on either side a rule can only raise a notice, never fail, and
  the UI shows `n`.

## Contract

### Database (`0009_health`)

- `samples.health jsonb default '{}'`: `{level, flags: {name: count}}`; index on `(run_id, (health->>'level'))`.
- `runs.health jsonb default '{}'`: `{level, flags: {name: count}, samples: {clean, notice, dirty}}`.
- `run_comparisons(run_id, base_run_id, rules_hash, result jsonb, computed_at)`, primary key `(run_id,
  base_run_id)`: cache, invalidated when either run is reindexed or the rules change.

### API

- `RunSummary.health = {level, samples: {clean, notice, dirty}}`; `SampleSummary.health = {level, flags}`.
- `GET /api/runs?health=clean|notice|dirty` and `GET /api/runs/{slug}/samples?health=` filters.
- `GET /api/runs/{slug}/compare?base=<slug>|auto` → `{base: RunSummary|null, rows: [...], regressions:
  [{rule, scenario, condition, metric, base, head, delta, level}], conclusion: "pass"|"notice"|"fail"}`.
- `GET/PUT /api/projects/{slug}/health-rules` (project admin): flag severities and regression rules, validated.
- MCP: `get_health(run)` includes the auto comparison; new tool `compare_runs(head, base?)`.

### Frontend

- Runs list and run page: a health badge (clean green, notice amber, dirty red, with text, not colour alone)
  and counts; a "health" filter.
- Run page grid: each cell shows its worst sample level; a "Health" panel lists flags with links to the samples.
- Sample page: flags at the top of the side column, each with a link (the error, the score, the rejected op).
- `/runs/:slug/compare?base=`: baseline picker (auto, or any run), the table with deltas, regressions on top,
  conclusion badge.
- Project settings: a "Health rules" tab.

### Use elsewhere

[02](02-github-app.md)'s check run takes its title and conclusion from `compare` (`fail` → failure, `notice` →
neutral, `pass` → success). [05](05-agents.md)'s triage template reads `get_health` first.

## Acceptance

- Unit tests for `sample_health` on every fixture (mockrun all clean; rollback has rejected ops → notice; a
  synthetic errored sample, a limit hit, an incomplete score → dirty) and for rule overrides.
- Comparison tests: auto baseline choice (same name, default branch, earlier, overlapping cells), explicit
  base, metric extraction from dict scores, small-sample rule, each rule direction, cache invalidation.
- Health recomputed after a rules change.
- UI checks in `browser_check.cjs` for the badges, the filter and the compare page at both widths.

## Deploy notes

`cosmos reindex` fills health for existing runs (or a `cosmos health --all` command that recomputes without
re-parsing; add it, it is cheap).

## Open questions

- Should `rejected_ops` ever count as dirty by default? Default: no, the auditor proposing refused ops is normal.
