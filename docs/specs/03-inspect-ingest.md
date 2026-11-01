# 03 Inspect ingest and adapters

Status: built (contract in [SPEC.md](../SPEC.md), "v2: Inspect ingest and adapters") · Depends on: nothing
(the DB part rebases on [01](01-projects.md)) · Migration: `0006_ingest_adapters`

## Goal

cosmos opens any Inspect log, not only ma-auto-evals run folders. Frameworks that write extra records
(orbit_audit, Orbit, `inspect_swarm`) are recognised by **adapters** that add their views on top: branches and
interventions for orbit_audit, channel posts and the roster for Orbit, members, budgets and communication for
inspect_swarm. When Orbit is folded into `inspect_swarm`, that becomes one more adapter version, not a rewrite.

## What we know about the formats (2026-10-29)

- **Inspect** (`inspect_ai`): `.eval` (zip) and `.json` logs. `EvalLog.eval` has `task`, `task_args`, `model`,
  `model_roles`, `revision` (`{type: "git", origin, commit}`), `tags`, `metadata`, `run_id`, `eval_set_id`;
  samples have `messages`, `events`, `scores` (value, answer, explanation, metadata), `store`, `metadata`,
  `model_usage`, `limit`, `error`, `timelines`. Logs can be read per sample (`read_eval_log_sample`), so a big
  log need not be loaded whole.
- **orbit_audit / Orbit**: as in SPEC.md today (`orbit_audit_*` info events, `orbit.communication` sent events,
  `experiment` metadata, `CommunicationState:messages` store key).
- **inspect_swarm** (Meridian, experimental, MIT, needs `inspect_ai >= 0.3.283`): a swarm replaces the task's
  solver. Each member's events sit in a **timeline named after the member**. The sample store holds
  `inspect_swarm:result` (each member's state and status and which member's output is the answer),
  `inspect_swarm:ledger` (caps, per-member usage and cost; `version`, `members[{name, status, bridged, meter,
  calls}]`, `stop_reason`, `ended_by`, `total_complete`) and `inspect_swarm:metrics` (swarm totals plus
  per-member `tokens`, `cost`, `running_time`, `comm` per channel with `records`, `reads`, `rejections`,
  `waits`, `idle_time`), each also logged as an info event with source `inspect_swarm`. The filesystem channel
  shows up only as members' tool events; the shared-memory channel records every write and read through the
  swarm's bus (event shape not documented yet).
- **Inspect Scout** (Meridian): scans transcripts with scanners; results carry message citations. Its result
  storage format is not checked yet; see "Later".

The adapter for `inspect_swarm` must be written against a real log, not this summary: step 1 below generates
one.

## Design

### Parser structure (`ingest/` stays pure)

```
ingest/parse.py        entry points (unchanged signatures) + generic Inspect sample parsing
ingest/adapters/
  __init__.py          Adapter protocol, registry, run order
  orbit_audit.py       branches, interventions, auditor and seat turns, authorship (moved from parse.py)
  orbit.py             roster from `experiment` metadata, channel posts, output agent
  inspect_swarm.py     members, ledger, metrics, member timelines, shared-memory records
  agents.py            generic: agent spans and handoffs -> roster and per-agent conversations
```

```python
class Adapter(Protocol):
    name: str  # "orbit_audit", "orbit", "inspect_swarm", "agents"
    version: str  # adapter version, stored on the sample

    def detect(self, log: EvalLog, sample: EvalSample) -> bool: ...
    def apply(self, ctx: SampleContext, out: ParsedSample) -> None: ...  # adds to out; never raises
```

- `detect` is cheap (metadata, store keys, first info event source). Several adapters can apply to one sample
  (for example `orbit` and `orbit_audit`, or `inspect_swarm` and `agents`).
- `apply` adds roster entries, branches, interventions, turns, messages, panels and metrics to the
  `ParsedSample`. Any exception inside `apply` becomes a parse warning naming the adapter, and the sample is
  kept with what the other adapters produced.
- Order: `orbit`, `orbit_audit`, `inspect_swarm`, `agents`. The generic `agents` adapter fills in only what the
  earlier ones left empty.
- Unknown `source` values on info events are kept as generic timeline events, not warnings. Unknown events
  with a known source (`orbit_audit`, `inspect_swarm`) stay warnings, as SPEC.md requires.

### New parse output

`ParsedSample` gains:

- `adapters: list[{name, version}]`: which adapters applied.
- `facets: dict`: generic grouping keys: `task`, `model`, `model_roles`, `solver`, `tags`, `task_args`
  (JSON-safe, at most 4 KB), `eval_set_id`, `run_id`.
- `agents`: the roster, now from any adapter: `[{name, role, model, status?, is_answer?, source}]`.
- `agent_messages: list[ParsedMessage]` with `kind = "agent"`: each agent's own conversation (what that agent's
  model saw and said), rebuilt from its last model call's input plus output, then any later tool results. Orbit
  samples already have the output agent's chat; this gives every agent one.
- `panels: list[{adapter, key, title, data}]`: adapter-specific tables shown on the sample page, for example
  swarm budget and per-member cost, communication counts, Orbit's roster. `data` is JSON, at most 256 KB per
  panel (cut with a warning).
- `metrics: dict[str, float]`: numeric per-sample values an adapter wants compared across runs (for example
  `swarm.cost`, `swarm.tokens`, `swarm.steps_to_answer`, `orbit_audit.interventions_applied`). Feeds
  [06](06-health.md).
- `limit: {type, limit, used} | None`: Inspect's sample limit when one was hit.
- `store_keys: list[str]`: the sample store's keys (not values), for the raw view.

### Run folders and grouping

Accepted layouts:

1. ma-auto-evals: `<run>/<scenario>/<condition>/*.eval` plus results JSON (unchanged).
2. Any Inspect log directory, nested or flat, with or without `logs.json`, including eval-set folders.
3. A single `.eval` or `.json` file (`cosmos upload path/to/log.eval`).

`scenario` and `condition` keep their meaning for layout 1. For other layouts, `scenario` = the task name and
`condition` = the model (short form) unless the eval has a `metadata.cosmos = {scenario, condition}` override.
The run page grid uses the project's labels (`settings.grid = {rows: "scenario"|"task"|facet, cols: ...}`),
default "Scenario × Condition" for ma-auto-evals and "Task × Model" otherwise.

### Manifest

- `cosmos.manifest/1` stays valid. `cosmos.manifest/2` adds optional `project`, `framework`
  (`{name, version}` list, for example `inspect_swarm 0.4.0`), `name`, `notes`.
- Without a manifest, the CLI takes `sha` and `origin` from the logs' `eval.revision` when all logs agree, then
  from git in the working directory, as today. `pr` stays a flag.

### Big logs

Parse sample by sample (`read_eval_log(header_only=True)` then `read_eval_log_sample`), so memory is bounded by
the largest sample, not the log. `COSMOS_MAX_LOG_MB` keeps capping a single log.

## Contract

### Database (`0006_ingest_adapters`)

- `samples`: add `adapters jsonb default '[]'`, `facets jsonb default '{}'`, `panels jsonb default '[]'`,
  `metrics jsonb default '{}'`, `limit_hit jsonb null`, `store_keys jsonb default '[]'`.
- `messages.kind` enum gains `agent`; `messages.agent` holds whose conversation it is. Unique and index rules
  unchanged.
- `runs.summary` adds `adapters` (counts per adapter) and `layout` (`mae|inspect|single`).

### API

- `SampleSummary` adds `adapters`, `facets` (subset: task, model) and `limit_hit`; `SampleDetail` adds `panels`,
  `metrics`, `store_keys`, `facets`.
- `GET /api/samples/{id}/branches/{key}/messages?kind=agent&agent=<name>`: one agent's conversation.
- `GET /api/samples/{id}/store?key=` (any member of the project): one store value, raw JSON, at most 1 MB,
  secret-scanned before it is returned like files are.
- `GET /api/runs?adapter=inspect_swarm&task=&model=` filters.

### Frontend

- Sample page: an **Agent** picker on the Transcript tab when the roster has more than one agent: "All (chat)",
  "Channel posts" (Orbit), then one entry per agent showing that agent's own conversation. The member that gave
  the answer (swarm) or the output agent (Orbit) is marked.
- A **Panels** section in the side column: one collapsible block per panel, rendered as tables by panel type
  (`swarm.ledger`, `swarm.metrics`, `orbit.roster`); unknown panel types render as a JSON tree (text only).
- Timeline tab: inspect_swarm samples already carry member timelines; show them, one per member, with the
  existing picker.
- A "Store" block listing keys, each loading its value on click.
- Run page: grid labels per project settings; adapter badges (`orbit_audit`, `swarm`) on the run.

## Steps

1. Fixture: extend `scripts/make_fixtures.py` (it runs in the ma-auto-evals environment, which can add
   `inspect_swarm` as a dev dependency) with `tests/fixtures/swarm`: a small task with `swarm(members=member(react,
   count=3))` on `mockllm` scripted outputs, shared memory on, one sample stopped by a token cap. Also a plain
   `tests/fixtures/inspect`: two tasks, two models, no framework records.
2. Move orbit_audit and Orbit parsing into adapters with no behaviour change: every existing test and fixture
   expectation must pass unchanged.
3. Add the generic `agents` adapter and agent conversations.
4. Add the `inspect_swarm` adapter against the fixture, and record the observed event and store shapes in a
   comment block at the top of `adapters/inspect_swarm.py` and in SPEC.md.
5. Per-sample reading, layouts 2 and 3, manifest v2, UI.
6. A weekly CI job (`.github/workflows/compat.yml`, `schedule:` plus manual) that installs the latest
   `inspect_ai` and `inspect_swarm`, regenerates nothing, and parses the committed fixtures plus a fresh swarm
   log, failing loudly when a format changed.

## Acceptance

- All current parse tests pass unchanged after step 2.
- New tests: generic Inspect fixture (grid by task × model, no warnings), swarm fixture (roster with statuses
  and the answer member, ledger and metrics panels, member timelines, per-member conversations, metrics
  values), a single-file upload, an eval-set folder, a sample with a limit hit, an adapter that raises
  (warning, sample kept), unknown info sources (timeline events, no warning).
- Memory: parsing a synthetic 300 MB log with many samples stays under 1.5 GB RSS.
- `smoke_stack.py` uploads all four fixtures; `browser_check.cjs` opens a swarm sample and switches agents.

## Deploy notes

Existing runs get adapters, facets and agent conversations after `cosmos reindex`.

## Later

- Inspect Scout: import scan results as highlights ([08](08-researcher-ux.md)) with their message citations,
  once the result format is checked.
- Live tailing of a running eval (Inspect writes logs as it goes).

## Open questions

- Should the generic grid default to Task × Model or Task × Tags? Default: Task × Model.
