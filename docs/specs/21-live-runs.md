# 21 Live runs

Status: proposed 2026-11-12 · Depends on: [20](20-live-steering-security.md) (rules), [03](03-inspect-ingest.md)
(parser and adapters), spec 15 of the redesign (the live stream: `live_events`, `/api/live`, `useLive`),
spec 18 of the redesign (run and sample pages) · Migration: `0034_live_runs`

Partly built in cosmos 2.0.0, off by default (`COSMOS_LIVE_RUNS`). Built so far: the live-run server (21-A),
the provisional parse (21-B), the Inspect plugin, `cosmos live open`, `cosmos live end` and `cosmos upload
--live-run` (21-C), and minimal live state on the run and sample pages (part of 21-D: the run page, the runs
list and a provisional sample); in ma-auto-evals, `orbit_audit.l1.run` opens one live run for its subprocesses
(21-E). Not built: the rest of 21-D, what §1 and §7 describe beyond that (Home, follow and hold in the
transcript, the mock's scripted live run, the browser checks).

## Goal

A run appears in cosmos when it starts, with a link printed in the terminal. Its samples fill in as they
start and finish, and a running sample's transcript, branches and interventions appear a few seconds after
they happen. When the run ends, the normal upload replaces everything live with the parsed files. A run that
never streams works exactly as today.

One rule shapes the whole spec: **live data is provisional, the finished upload is the record.**

## 1. What you see

Built on the redesign's pages; nothing here adds a page or a navigation entry.

- **Terminal**: `cosmos: live at https://…/runs/<slug>` once, when the run starts.
- **Home**: live runs head the "latest runs" list, each with its star strip and a count ("7 of 36").
- **Runs list**: status mark "running" in aurora teal. The star strip shows samples not started as dim
  outlines, running in teal, finished in their health colour.
- **Run page**: the constellation fills in the same three states. The counted header reads "12 of 18
  samples" while the total is known and "12 samples" while it is not. Numbers change in place, never count
  up. Results, health and the baseline line show "after the run" until it is `ready`.
- **Sample page**: messages are appended whole, in order. At the bottom of the transcript the page follows;
  scrolled up, nothing moves and a "12 new" marker sits at the bottom edge. The branch line gains a node
  when the auditor forks; interventions appear in place; the Timeline tab's lanes extend. Scores come with
  the run's files; the Diff and Exposure tabs read "after the sample ends". Details (side panel) shows elapsed time, tokens so far
  and whose turn it is.
- **Threads**: while a sample is live, threads attach to the sample or the run. Message and range anchors
  open when the run is `ready` (provisional message rows are rebuilt on every parse, so an anchor to one
  could be lost; see §5.4).
- **Stalled and partial**: a run whose stream went quiet shows "stalled" and keeps what arrived, marked
  "partial: this run did not finish uploading".
- **Motion**: a new star fades in once (the brief's arrival rule). The run's teal mark is the page's one
  live indicator. Everything stops under reduced motion and the state still changes.

## 2. The sender: an Inspect hook

Lives in the `inspect` extra of `cosmos-evals` (`src/cosmos/inspect_plugin/`, registered under the
`inspect_ai` entry point group). It imports `inspect_ai` and the CLI's modules only (`httpx`, `cosmos.scan`),
never a server dependency. `tests/test_distribution.py` covers it.

- **Switch**: active only with `COSMOS_STREAM=1`, `COSMOS_URL` and a token (`COSMOS_TOKEN`, or the stored
  login). Otherwise `enabled()` is false and Inspect never calls it (rule R16).
- **Calls used** (present in inspect-ai 0.3.263 and 0.3.286): `on_run_start`, `on_task_start`,
  `on_sample_start`, `on_sample_attempt_start`, `on_sample_event`, `on_sample_end`, `on_task_end`,
  `on_run_end`.
- **One live run for one invocation.** The first process opens the live run and exports `COSMOS_LIVE_RUN`
  (the slug) and `COSMOS_RUN_KEY`. A process that finds them set joins that run. ma-auto-evals'
  `experiments/run.py` passes its environment to its per-condition subprocesses already, so the parent only
  has to open the run before it spawns: a helper `cosmos live open --manifest manifest.json` prints the two
  variables, and `experiments/run.py` calls it through `subprocess` when `COSMOS_STREAM=1` (ma-auto-evals
  still imports nothing from cosmos).
- **Never in the way.** `on_sample_event` only puts the event on a bounded queue (10,000 events or 64 MB).
  A background task sends a batch every 2 seconds or 500 events. When the queue is full, cosmos is down,
  or a request takes longer than 10 seconds, that sample's stream is dropped with one warning line; the
  eval continues and the sample is complete after the final upload. No retry storm: 3 tries with backoff,
  then the run's stream is off until the next sample. A server that is away (connection refused or cut, 502,
  503 or 504: a restart or a deploy) is an outage, not a failure: the sender keeps trying with backoff for up
  to 5 minutes while the queue holds what the eval adds, so a restart loses nothing; past that, the samples of
  the request are dropped as above. A quota refusal (507) is an answer, not an outage: it is not retried and
  ends the run's stream with one warning line.
- **Messages once.** A model event repeats the whole conversation in its input. Each message and tool
  definition travels once per sample; later ones are references (§2.1).
- **Scan first.** Each event's JSON text is scanned (`cosmos.scan.scan_text`) before it is queued; a hit
  ends that sample's stream (R9).
- **End.** `on_run_end` posts the end state. A run whose stream the server cut while leaving it running (the
  run's cap, 413; the quota, 507) is still ended, as `error`, the closest of the three states: it did not
  stream to its end. `cosmos upload` (or the upload action) then sends the files
  with `manifest.live_run = <slug>`, and the same run moves on to `queued`.

### 2.1 The wire form

`src/cosmos/livewire.py` (standard library only) is the contract; the plugin calls `pack`, the provisional
parse `unpack`, and `tests/test_livewire.py` holds both to it.

- **A sample's name** is `[eval_path, sample_id, epoch]`. `eval_path` is the log file's path under the run
  folder, with `/`, exactly as the upload will name it (`<scenario>/<condition>/<file>.eval` for
  ma-auto-evals). The run folder is `COSMOS_LIVE_ROOT` when the opener set it (ma-auto-evals'
  `experiments.run` does); otherwise the log's own directory, so `eval_path` is the file name. A log outside
  the root is named by its file name.
- **A log's header.** With the first sample of each log the plugin sends `eval`: Inspect's `EvalSpec` as JSON
  (`POST …/samples`). The server keeps it per log (`live_evals`) and the provisional parse reads it as the
  log's header. Over 64 KB it is left out and the parse makes do with the task name.
- **An event** is the Inspect event as JSON (`exclude_none`), one per line as `{sample, seq, event}`; `seq`
  counts from 1 per sample, in the order the hook saw the events.
- **Once per sample.** In a model event, each item of `input` (a chat message) and of `tools` (a tool
  definition) is sent whole the first time and as `{"$ref": "<digest>"}` after that. The digest is 32 hex
  characters of the SHA-256 of the item's JSON with sorted keys and no spaces, so the receiver computes it
  from what it read and needs no table from the sender. A model event's `output.choices[].message` also
  counts as sent (the next call's input holds it again). A message rewritten under the same id has another
  digest and travels again. Both sides read a sample's events in `seq` order.
- **Not sent.** A model event's `call` (the provider's raw request and answer). The finished log has it.
- **A reference to nothing** (an earlier event is missing) makes the provisional parse skip that event with
  a warning; it never raises.

## 3. Contract

### 3.1 Database (`0034_live_runs`)

- `run_status` gains `running` (before `uploading`).
- `runs.live` jsonb null: `{opened_at, ended_at, end_state, last_event_at, samples_total, client:
  {inspect, plugin}, stream: on|off|stalled, steer: {…}}` (`steer` is filled by spec 22).
- `runs.partial` boolean default false: set when a stalled live run is closed without an upload.
- `run_keys(id, run_id → runs ON DELETE CASCADE, prefix, key_hash, created_at, expires_at)`.
- `live_samples(id, run_id → runs ON DELETE CASCADE, eval_path text, task text, sample_id text, epoch int,
  state enum live_sample_state (running, done, error, dropped), started_at, ended_at, last_seq bigint,
  bytes bigint, parsed_seq bigint, sample_fk → samples null ON DELETE SET NULL)`, unique `(run_id,
  eval_path, sample_id, epoch)`.
- `run_events(live_sample_id → live_samples ON DELETE CASCADE, seq bigint, data bytea)` primary key
  `(live_sample_id, seq)`: one row per event, `data` the gzip of its NDJSON line as received. Deleted when
  the run's final parse commits.
- `live_evals(run_id → runs ON DELETE CASCADE, eval_path text, header jsonb)` primary key `(run_id,
  eval_path)`: each log's header as the sender announced it (§2.1). Deleted with the live samples.
- `samples.live_state` enum null (`running`, `done`, `error`): NULL once parsed from files.
- Downgrade: runs that are `running` become `failed` with an error saying why; the tables and columns go.

### 3.2 API

| Method + path | Who | Body or query | Response |
| --- | --- | --- | --- |
| POST `/api/live-runs` | an upload caller (token, session, CI OIDC) with the uploader role | `{manifest, client: {inspect, plugin}, samples_total?}` | 201 `{run_slug, url, run_key}`; 403 without the role; 409 `{detail}` when live runs are off; 422 a manifest that fails the secret scan |
| POST `/api/live-runs/{slug}/samples` | the run key | `[{eval_path, task, sample_id, epoch, state, error?, eval?}]` (`eval`: the log's header, with its first sample; ≤ 64 KB) | 204 |
| POST `/api/live-runs/{slug}/events` | the run key | gzip NDJSON, one object per line: `{sample: [eval_path, sample_id, epoch], seq, event}`; `Content-Length` ≤ 4 MB | 200 `{accepted, duplicate, ignored}` (`ignored`: events of a dropped sample); 413 over a cap (the body says which); 422 `{detail}` on a secret pattern (the pattern's label only); 409 the run is not `running` |
| POST `/api/live-runs/{slug}/end` | the run key | `{state: finished or cancelled or error}` | 200 `{status, end_state}` (`end_state`: the one the run keeps, the first sent) |
| POST `/api/uploads` | as today | `manifest.live_run` may name a `running` run of the same project opened by the same user | the upload continues that run (status `uploading`), not a new one |
| GET `/api/samples/{id}/branches/{key}/messages` | as today | new `after=<seq>` | the messages with a sequence greater than `after` |
| GET `/api/runs`, `/api/runs/{slug}`, `/api/samples/{id}` | as today | | new fields: run `live` (without `steer` secrets; none exist), `partial`; sample `live_state` |

- Rate limit: the live-run endpoints are counted per run key (their own bucket, `COSMOS_LIVE_RATE_PER_MINUTE`,
  default 120), not toward the user's limit.
- `seq` is the sender's, per sample, starting at 1. A batch whose `seq` exists is counted as `duplicate`
  and ignored, so a retried request is safe.
- Share-link and agent or OAuth callers get 404 for a `running` run and its samples (R15), unless the
  project setting `live.visible_to_agents` is on.

### 3.3 Live stream events (through spec 15's `cosmos.live.emit`)

| Event | Data | Scopes |
| --- | --- | --- |
| `run_live` | `{run, status, counts: {total, running, done, error}}` | project, run |
| `sample_live` | `{sample, live_state, message_seq, branches, interventions}` (ids and counts only) | run, sample |

The pump sends no transcript text. The page reacts by fetching `messages?after=`.

The two kinds are registered with `live.register_kind` (spec 15 §4.7) and written with `cosmos.live.emit(db,
kind, key, events, *, scope)`. Until spec 15's `cosmos.live` is on the branch this is built on, the server
calls one seam, `cosmos.live_runs.announce`, which does nothing; pages then poll, as the run page does
today.

### 3.4 Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_LIVE_RUNS` | `false` | Site switch for this spec's endpoints (off until a site admin turns it on) |
| `COSMOS_LIVE_MAX_SAMPLE_MB` | `64` | Stored event bytes per sample before its stream is dropped |
| `COSMOS_LIVE_MAX_RUN_MB` | `1024` | The same per run |
| `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` | `256` | Event bytes as received (unzipped) per sample before its stream is dropped: what one provisional parse reads, and the most one parse job reads in all |
| `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB` | `4096` | The same per run |
| `COSMOS_LIVE_STALL_MINUTES` | `30` | Quiet time after which a `running` run shows as stalled |
| `COSMOS_LIVE_KEEP_DAYS` | `7` | A stalled run with no upload is closed as partial; after this many more days its events are deleted and only the parsed rows stay |
| `COSMOS_LIVE_PARSE_SECONDS` | `3` | Least time between two provisional parses of one sample |
| `COSMOS_LIVE_RATE_PER_MINUTE` | `120` | Requests per run key |

Client: `COSMOS_STREAM`, `COSMOS_LIVE_RUN`, `COSMOS_RUN_KEY` (set by the plugin or the opener for the
processes that join), `COSMOS_LIVE_ROOT` (the run folder that will be uploaded; set by an opener that knows
it).
Spec 15 owns `COSMOS_LIVE` (the SSE switch); this spec does not reuse that name.

## 4. CLI

- `cosmos live open --manifest PATH [--samples-total N]`: opens a live run and prints exactly two lines on
  stdout, `export COSMOS_LIVE_RUN=<slug>` and `export COSMOS_RUN_KEY=<key>` (unquoted; both values match
  `[A-Za-z0-9_-]+`); everything else goes to stderr. For runners that spawn subprocesses: they parse the
  two lines or `eval` them. This is the only place the run key is ever printed.
- `cosmos live end [--state finished|cancelled|error]` (default `finished`): for a wrapper that opened the
  run itself; reads `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY`. A process that joined a run through those
  variables never ends it; only the opener does.
- `cosmos upload` continues a live run when the folder's `manifest.json` has `live_run` (a runner that
  opened the run writes it there, as ma-auto-evals' `experiments.run` does), else when `COSMOS_LIVE_RUN`
  is set or `--live-run SLUG` is given, in which case it sets `manifest.live_run` in what it sends.
- `cosmos doctor` reports whether the plugin is installed and what would switch it on.

## 5. Behaviour

### 5.1 Provisional parse

A job `live_parse(live_sample_id)` is queued when a batch lands and no such job is queued or ran in the
last `COSMOS_LIVE_PARSE_SECONDS`. The worker:

1. reads the sample's batches in order, resolves `$ref`s, and validates each event with Inspect's event
   types; an event that does not validate is skipped with a warning (the parser rule: never raise);
2. builds an `EvalSample` from them: `events` as received; `messages` from the newest completed model
   event of the run's default conversation (its input plus its output); `store` by applying the store
   events' changes in order; `scores`, `output` and `error` empty until the sample ends;
3. calls `parse_sample` with the eval header that `on_task_start` sent, and the adapters as they are;
4. replaces that one sample's rows (`load_sample`, a new function beside `load_run` that shares its row
   builders), sets `samples.live_state`, and emits `sample_live`.

Adapters must cope with a sample that has no final store or scores. Where one cannot tell yet (Orbit's
channel posts come from the final store; orbit_audit's finished-branch event has not arrived), it returns
what the events show and nothing else. `ParsedSample` gains `provisional: bool`; panels that need the end
of the sample are omitted while it is true.

As built (21-B), where this section left a choice open:

- **One job per run.** `live_parse` is keyed by the run (`jobs.run_id`), not the live sample, so it needs no
  migration: it parses each sample of the run that changed (events after `parsed_seq`, the mark below which
  its last parse saw every event, which a late batch below it and the sample's end lower) and skips the
  rest. A parse that raised counts as parsed. The debounce is the run's: a queued job takes new batches in
  (locked until their request commits), and a new one is due `COSMOS_LIVE_PARSE_SECONDS` after the last one
  started, so no sample is parsed more often and the tail always gets a parse. A sample announced `done` or
  `error` and the run's `end` queue one too.
- **Messages**: the task state (`sample_init` plus the `state` events) or the newest completed model call of the
  default conversation (no agent, auditor or scorer span, no model role), whichever is newer. For a
  multi-agent sample the task state is the only source of `sample.messages` (the agents' own conversations
  come from their model calls, through the `agents` adapter).
- **Events sent twice** (a pending model call, then its completion, under one uuid): the later replaces the
  earlier in place.
- **Store**: a `store` event holds one span's changes, so an outer span repeats an inner one's; each change is
  applied as far as it goes (an `add` already there is skipped), never raised on.
- **Scores, output, error, limit** are read from the events once the sample is announced `done` or `error`.
- **Naming**: as the final parse names the log (`parse.sample_names`), taking the `<scenario>/<condition>/`
  folders when the run's manifest lists `scenarios` (an ma-auto-evals run, whose results come with the
  upload) or the scenario folder is the task's name; a log named by its task and model takes the names
  `keep_evals_apart` gives it over the headers known so far, as the final parse does. A header that comes or
  changes later has its log's samples parsed again, and other logs' samples whose names it changes, on the
  rows they had (renamed). Two live samples never share a row. Two logs of one eval (a retry, which keeps
  the `task_id`) are one sample, as at the final parse: the later file's is shown, on the same row, and the
  earlier one's is not loaded (a warning names both). Two that a missing header does not tell apart yet are
  shown apart by the second one's log path in its condition, with a warning, until the header comes. A
  header or names that change have the samples placed by these two rules parsed again, so the earlier log's
  sample shows again when the later log's leaves its names.
- **Dropped samples** keep `live_state` `running`: their stream ended, the sample did not.
- **Warnings** go to the run's provisional `summary.warnings` (per live sample), which the final parse replaces.
- **Health** is not computed for provisional samples; results read their rows; the study link waits for the
  final parse.
- **Anchors (§5.4)** are refused while `live_state` is set and the run is not `ready`, which covers message and
  range threads, message tags and highlights, imported annotation records included. A run closed as partial
  opens them (its rows are not rebuilt).

### 5.2 The end of a run

`end` sets `live.end_state`. The upload that follows adopts the run. The parse job runs `load_run` as
today, which replaces every sample row, then deletes the run's `run_events` and `live_samples` and clears
`samples.live_state`. Comments, tags and highlights on a sample survive because `load_run` keeps the
sample row of the same `(scenario, condition, epoch, sample_id)`.

### 5.3 Stalls and crashes

A `running` run shows as stalled once `COSMOS_LIVE_STALL_MINUTES` pass without a batch, a sample or an
`end`: the API reads `live.stream` as `stalled` from then on, and the worker's hourly sweep stores it. A stalled run that gets an upload continues normally. After `COSMOS_LIVE_KEEP_DAYS` without
one it becomes `ready` with `partial = true` and a health notice, its provisional rows kept, its events
deleted. A pinned run keeps its events until unpinned. A run an upload adopted is that upload: if the upload is abandoned, it
is removed after `COSMOS_STALE_UPLOAD_HOURS` like any abandoned upload, and is not closed as partial.

### 5.4 Threads while live

Sample and run threads work from the first event. Message-level and range anchors are refused (409, "when
its run's files are uploaded") while `samples.live_state` is set and the run is not `ready`, and the web app
does not offer them. Reason: a
provisional parse rebuilds message rows, and their sequence numbers may differ from the final parse's
(for example when a rollback reorders branches).

## 6. Security

Implements rules R9 (scan on both sides, per batch), R10 (run key: `cosk_<prefix8>_<secret32>`, hash
stored, pattern added to `scan.py`, never logged, dies at `end` plus 24 hours), R13 (caps), R15 (members
only) and R16 (off unless switched on) of spec 20. Also:

- The run key authorises exactly one run. `eval_path` goes through `check_path` as upload paths do.
- Event JSON is data. It is parsed with Inspect's types and rendered as transcript text is today: as text.
- Stored batches count toward the project's quota while they exist.
- A batch for a run that is not `running` is refused, so a key cannot rewrite a finished run.
- The `manifest.live_run` adoption checks project and user, so one person cannot attach files to another's
  live run.

## 7. Web

- `web/src/lib/live.ts` (spec 15) gains the two event kinds; `lib/liveRun.ts` (new, pure) merges them into
  loaded run and sample data and decides follow or hold for the transcript (tested in `liveRun.test.ts`).
- Run page, sample page, runs list and Home read `live`, `partial` and `live_state`. The status mark and
  sample star get the `running` and `not-started` variants (kit: `RunStatusBadge`, the star component of
  spec 18). Tokens: aurora teal only; no new colours.
- The mock gets one scripted live run that advances on a timer in `server.ts`.
- Class names that the browser checks rely on are listed in the build PR; the contrast check covers the
  new states in both themes at 1280 and 390.

## 8. Tests

- `tests/test_live_runs.py`: open, samples, events (order, duplicates, caps, secret hit, wrong key, ended
  run), end, adoption by upload, the provisional parse on the `rollback` and `schedule` fixtures cut at
  several points (every prefix parses without raising and never shows a later message), stall and partial,
  the rules of §6.
- `tests/test_inspect_plugin.py`: a scripted `mockllm` eval with the hook pointed at the test server:
  events arrive, the eval's result is identical with the server down, the queue cap drops the stream and
  not the eval, a planted fake key never leaves.
- `scripts/smoke_stack.py`: the new endpoints against the SPEC shapes. `scripts/browser_check.cjs`: the
  mock live run on the run and sample pages, reduced motion, follow and hold.
- A fixture `tests/fixtures/live`: the event batches of one `release_pressure` l1 sample, recorded with
  the plugin in an ma-auto-evals checkout (its README gives the command).

## 9. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 21-A | Migration, live-run endpoints, run key, caps, scan | spec 15-B (the `emit` helper) | M |
| 21-B | Provisional parse: sample builder, `load_sample`, adapters' provisional mode, sweep | 21-A | L |
| 21-C | The Inspect plugin, `cosmos live`, upload adoption, doctor | 21-A | M |
| 21-D | Web: states, follow and hold, mock, checks | 21-A, redesign spec 18 | M |
| 21-E | ma-auto-evals: `experiments/run.py` opens the live run for its subprocesses; docs | 21-C | S |

## 10. Deploy notes

Migration `0034` (it revises `0033_mention_behalf`). New variables in
`config.py`, `deploy/.env.example`, the compose `environment:` list, `docs/self-hosting.md` and
`docs/deploy-helos.md`. The proxy must pass request bodies up to 4 MB on `/api/live-runs/`. No reindex.

## 11. Out of scope

Requests to a running program (22), launching (23), watches (24), streaming from CI (works once the GitHub
App's OIDC upload is set up; nothing more is needed here), a `cosmos://` log directory.

## 12. Open questions

1. Message anchors while live (§5.4): hold them back, as specified, or anchor by Inspect's message id and
   prove with a test that the final parse keeps them? Proposed: hold back first, lift in a follow-up.
2. Should the plugin also stream when only `cosmos upload` credentials are stored and `COSMOS_STREAM` is
   unset? Proposed: no (R16).
