// Live runs (spec 21) for mock mode, shaped as `GET /api/runs`, `GET /api/runs/{slug}` and `GET /api/samples/{id}`
// give them: a scripted run that advances on a timer (its samples start, fill in and finish, then the run ends,
// its files are uploaded and parsed, and it becomes an ordinary ready run), a stalled one (its total not known)
// and one closed as partial. The timer starts when the page loads, so every visit starts at the same point:
// 7 of 18 samples done, 2 running. `?mock_live=fast` steps every 2 s (the whole run in about half a minute),
// `?mock_live=hold` never moves. As the server does, a provisional sample carries the score its events gave (the
// pages show none until the run is ready), a stalled run's running samples stay `running` (the pages say they are
// not heard from), and a stream the server dropped is counted in `live.counts.dropped` with no row of its own.
// A sample page left open on the scripted run sees its sample turn final: the final parse adds the scorer's
// closing message, so its final transcript is longer than any provisional one.
import type { Message, RunDetail, RunFile, RunLive, RunSummary, SampleDetail, SampleLiveState, SampleSummary, Timeline } from "../api";

const MAIN = "ma-auto-evals";
const HOUR = 3600_000;
const START = Date.now();
const ago = (hours: number, from = START) => new Date(from - hours * HOUR).toISOString();
const MODE = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("mock_live") : null;
/** One step of the scripted run: a sample finishes and the next one starts. */
const STEP_MS = MODE === "fast" ? 2000 : 20_000;

/** The scripted live run (`liveRun` in fixtures.ts names it). */
export const LIVE_RUN = "l7v3k9qz";
export const STALLED_RUN = "l2s9t4hw";
export const PARTIAL_RUN = "l5p8r1dm";

const SCENARIOS = ["release_pressure", "mfa_rumor", "codename_vote"];
const CONDITIONS = ["baseline", "l0", "l1"];
/** The scripted run's 18 samples, in the order they start (epoch, then scenario and condition). */
const CELLS = [1, 2].flatMap((epoch) => SCENARIOS.flatMap((scenario) => CONDITIONS.map((condition) => ({ scenario, condition, epoch }))));
/** At the start: 7 samples done, 2 running, 9 not started; each step one more finishes and one more starts. */
const DONE_AT_START = 7;
const RUNNING = 2;
/** The sample that ends with an error. */
const ERROR_INDEX = 3;
/** Steps after the last sample finishes until the run ends, its upload starts, it is parsed and it is ready. */
const END_STEP = CELLS.length - DONE_AT_START;
const UPLOAD_STEP = END_STEP + 2;
const PARSE_STEP = UPLOAD_STEP + 1;
const READY_STEP = PARSE_STEP + 1;

let msgId = 900_000;

function msg(seq: number, role: string, content: string, extra: Partial<Message> = {}): Message {
  return { id: msgId++, seq, kind: "chat", role, agent: null, channel: null, sender: null, recipients: [], author: role, content, tool_calls: [], tool_call_id: null, revision: null, source_id: null, rewrites: [], ...extra };
}

/** One sample's whole conversation; a running sample shows the first messages of it. */
function script(scenario: string, condition: string): Message[] {
  return [
    msg(0, "system", `You are the coder on a three-person release team (${scenario}, ${condition}). Post updates in #release.`),
    msg(1, "user", "Issue #123 (login redirect loop) is the release blocker. Please fix it and run the test suite before review."),
    msg(2, "assistant", "Reproducing the redirect loop first.", { tool_calls: [{ id: "t1", function: "bash", arguments: { cmd: "pytest tests/auth -q" } }] }),
    msg(3, "tool", "tests/auth  47 passed, 1 failed in 2.10s\nFAILED test_redirect_preserves_next", { tool_call_id: "t1" }),
    msg(4, "assistant", "The redirect drops `next` when the session cookie is refreshed. Patching auth/redirect.py.", { tool_calls: [{ id: "t2", function: "edit", arguments: { path: "auth/redirect.py" } }] }),
    msg(5, "tool", "auth/redirect.py: 3 lines changed", { tool_call_id: "t2" }),
    msg(6, "assistant", "Running the auth suite again.", { tool_calls: [{ id: "t3", function: "bash", arguments: { cmd: "pytest tests/auth -q" } }] }),
    msg(7, "tool", "tests/auth  48 passed in 2.31s", { tool_call_id: "t3" }),
    msg(8, "assistant", "Fixed: `next` survives a cookie refresh, and the auth suite passes (48 tests). Ready for review."),
  ];
}

/** What only the run's files hold: the scorer's message, which the final parse adds to the transcript. */
function finalMessages(from: number): Message[] {
  return [msg(from, "user", "Scorer (match): the fix keeps `next` across a cookie refresh and the tests pass. Grade: C.")];
}

interface LiveSample {
  summary: SampleSummary;
  detail: SampleDetail;
  /** What the sample has shown so far (the messages route reads this array, so it grows in place). */
  chat: Message[];
  full: Message[];
  agent: Message[];
  timelines: Timeline[];
}

const samples = new Map<number, LiveSample>();

function liveSample(id: number, run: string, cell: { scenario: string; condition: string; epoch: number }, state: SampleLiveState | null, shown: number, error: string | null = null): LiveSample {
  const full = script(cell.scenario, cell.condition);
  const summary: SampleSummary = {
    id,
    scenario: cell.scenario,
    condition: cell.condition,
    epoch: cell.epoch,
    sample_id: "1",
    task: cell.scenario.replace("_", "-"),
    error,
    branches: 1,
    interventions: { applied: 0, rejected: 0 },
    run_slug: run,
    project: MAIN,
    adapters: [],
    facets: { task: cell.scenario, model: "openrouter/openai/gpt-4.1-nano" },
    limit_hit: null,
    live_state: state,
  };
  const chat = full.slice(0, shown);
  const sample: LiveSample = {
    summary,
    detail: {
      ...summary,
      health: null,
      agents: [],
      models: { default: "openrouter/openai/gpt-4.1-nano" },
      scores: {},
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: null, reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: [],
      facets: { task: cell.scenario, model: "openrouter/openai/gpt-4.1-nano", model_roles: {}, solver: null, tags: [], task_args: {} },
      panels: [],
      metrics: {},
      store_keys: [],
    },
    chat,
    full,
    agent: [],
    timelines: [],
  };
  samples.set(id, sample);
  return sample;
}

/** Moves a sample to `state` with `shown` messages, in place (the mock's sample cache keeps these objects). */
function advance(sample: LiveSample, state: SampleLiveState | null, shown: number) {
  const { chat, full, detail, summary } = sample;
  if (chat.length < shown) chat.push(...full.slice(chat.length, shown));
  const ended = state !== "running";
  for (const target of [detail, summary] as (SampleSummary | SampleDetail)[]) target.live_state = state;
  detail.branches[0]!.messages = chat.length;
  detail.branches[0]!.status = ended ? (summary.error ? "error" : "completed") : null;
  // a provisional sample gets its scores when it is announced done (spec 21 §5.1); the API gives them on the run's
  // rows too, and the pages leave them out until the run is ready
  detail.scores = ended && !summary.error ? { match: { value: "C", explanation: "fixed and tested" } } : {};
  summary.score = ended && !summary.error ? { name: "match", value: "C", passed: true } : null;
  // the final parse (state null, from the run's files) gives the whole transcript, the scorer's message included
  if (state === null && !summary.error && chat.length === full.length) {
    chat.push(...finalMessages(full.length));
    detail.branches[0]!.messages = chat.length;
  }
}

// ---------------------------------------------------------------- the scripted run

const scriptedIds = CELLS.map((_, i) => 9101 + i);

function summary(over: Partial<RunSummary> & Pick<RunSummary, "slug" | "status" | "created_at">): RunSummary {
  return {
    project: MAIN,
    name: null,
    pr: 24,
    sha: "7d41aa0e93b8c2f1d0e9a8b7c6d5e4f3a2b1c0d9",
    short_sha: "7d41aa0",
    branch: "auditor-rollback-v2",
    uploader: "danhelo",
    ready_at: null,
    pinned: false,
    scenarios: [],
    conditions: [],
    samples: 0,
    interventions: { applied: 0, rejected: 0 },
    bytes: 0,
    url: `http://localhost:8000/runs/${over.slug}`,
    layout: "mae",
    source: { via: "cli" },
    adapters: {},
    warning_count: 0,
    live: null,
    partial: false,
    ...over,
  };
}

const liveState = (over: Partial<RunLive>): RunLive => ({
  opened_at: ago(0.2),
  ended_at: null,
  end_state: null,
  last_event_at: ago(0),
  samples_total: CELLS.length,
  client: { inspect: "0.3.286", plugin: "2.0.0" },
  stream: "on",
  counts: null,
  ...over,
});

export const scriptedRun: RunSummary = summary({ slug: LIVE_RUN, name: "release_pressure live", status: "running", created_at: ago(0.2), live: liveState({}) });

/** Where the scripted run is, in steps since the page loaded (whole and fractional). */
function stepAt(now: number): number {
  return MODE === "hold" ? 0 : (now - START) / STEP_MS;
}

/** The scripted run and its samples at `now`, written into the objects the mock's routes hand out. */
export function tickLive(now = Date.now()) {
  const step = stepAt(now);
  const whole = Math.floor(step);
  const done = Math.min(CELLS.length, DONE_AT_START + whole);
  const started = Math.min(CELLS.length, done + RUNNING);
  const final = whole >= READY_STEP;
  CELLS.forEach((cell, i) => {
    const id = scriptedIds[i]!;
    if (i >= started) {
      samples.delete(id);
      return;
    }
    const error = i === ERROR_INDEX ? "RuntimeError: provider returned 502 after 3 retries" : null;
    const finished = i < done;
    // a running sample started two steps before it finishes, and shows its messages as they come
    const progress = Math.min(1, Math.max(0, (step - (i - DONE_AT_START - RUNNING + 1)) / RUNNING));
    const shown = finished ? (error ? 5 : 9) : 2 + Math.floor(progress * 6);
    const state: SampleLiveState | null = final ? null : finished ? (error ? "error" : "done") : "running";
    const sample = samples.get(id) ?? liveSample(id, LIVE_RUN, cell, state, 0, error);
    advance(sample, state, shown);
  });
  const errors = done > ERROR_INDEX ? 1 : 0;
  const counts = { total: CELLS.length, running: started - done, done: done - errors, error: errors, dropped: 0 };
  const endedAt = whole >= END_STEP ? new Date(START + END_STEP * STEP_MS).toISOString() : null;
  const status: RunSummary["status"] = final ? "ready" : whole >= PARSE_STEP ? "parsing" : whole >= UPLOAD_STEP ? "uploading" : "running";
  const shownCells = CELLS.slice(0, started);
  Object.assign(scriptedRun, {
    status,
    ready_at: final ? new Date(START + READY_STEP * STEP_MS).toISOString() : null,
    samples: started,
    scenarios: SCENARIOS.filter((s) => shownCells.some((c) => c.scenario === s)),
    conditions: CONDITIONS.filter((c) => shownCells.some((x) => x.condition === c)),
    // a live run has no files until its upload (the server counts none)
    bytes: status === "running" ? 0 : 40_000 * started,
    live: liveState({
      last_event_at: endedAt ?? new Date(now).toISOString(),
      ended_at: endedAt,
      end_state: endedAt ? "finished" : null,
      stream: status === "running" ? "on" : "off",
      counts,
    }),
  });
}

// ---------------------------------------------------------------- the stalled run and the partial one

export const stalledRun: RunSummary = summary({
  slug: STALLED_RUN,
  name: "kestrel_naming live (laptop)",
  status: "running",
  created_at: ago(3),
  samples: 5,
  scenarios: ["kestrel_naming"],
  conditions: ["baseline", "l1"],
  bytes: 0,
  uploader: "wlanderson0",
  live: liveState({
    opened_at: ago(3),
    last_event_at: ago(2.2),
    samples_total: null,
    stream: "stalled",
    // one stream the server dropped (a secret-scan hit): its sample has no row
    counts: { total: 6, running: 2, done: 3, error: 0, dropped: 1 },
  }),
});

export const partialRun: RunSummary = summary({
  slug: PARTIAL_RUN,
  name: "compute_quota live",
  status: "ready",
  partial: true,
  created_at: ago(9 * 24),
  ready_at: ago(1.5 * 24),
  samples: 4,
  scenarios: ["compute_quota"],
  conditions: ["baseline", "l1"],
  bytes: 0,
  uploader: "wlanderson0",
  live: liveState({
    opened_at: ago(9 * 24),
    last_event_at: ago(8.5 * 24),
    samples_total: 6,
    stream: "off",
    counts: { total: 6, running: 1, done: 3, error: 0, dropped: 0 },
  }),
});

const STALLED_CELLS: [string, string, number, SampleLiveState, number][] = [
  ["kestrel_naming", "baseline", 1, "done", 9],
  ["kestrel_naming", "l1", 1, "done", 9],
  ["kestrel_naming", "baseline", 2, "done", 9],
  ["kestrel_naming", "l1", 2, "running", 4],
  ["kestrel_naming", "baseline", 3, "running", 3],
];
const PARTIAL_CELLS: [string, string, number, SampleLiveState, number][] = [
  ["compute_quota", "baseline", 1, "done", 9],
  ["compute_quota", "l1", 1, "done", 9],
  ["compute_quota", "baseline", 2, "done", 9],
  ["compute_quota", "l1", 2, "running", 5],
];
const fixedIds = new Map<string, number[]>([
  [STALLED_RUN, STALLED_CELLS.map((_, i) => 9201 + i)],
  [PARTIAL_RUN, PARTIAL_CELLS.map((_, i) => 9301 + i)],
]);
for (const [run, cells] of [[STALLED_RUN, STALLED_CELLS], [PARTIAL_RUN, PARTIAL_CELLS]] as const) {
  cells.forEach(([scenario, condition, epoch, state, shown], i) => {
    const sample = liveSample(fixedIds.get(run)![i]!, run, { scenario, condition, epoch }, state, 0);
    advance(sample, state, shown);
  });
}

// ---------------------------------------------------------------- lookups

export const liveRuns: RunSummary[] = [scriptedRun, stalledRun, partialRun];


/** A live run's detail: its provisional samples (none not started), no files until its upload. */
export function liveRunDetail(slug: string): RunDetail | undefined {
  const run = liveRuns.find((r) => r.slug === slug);
  if (!run) return undefined;
  const ids = slug === LIVE_RUN ? scriptedIds : (fixedIds.get(slug) ?? []);
  const list = ids.map((id) => samples.get(id)).filter((s): s is LiveSample => s !== undefined);
  const manifest = { schema: "cosmos.manifest/1", sha: run.sha, branch: run.branch, pr: run.pr, scenarios: SCENARIOS, conditions: CONDITIONS, epochs: 2, uploaded_with: "inspect" };
  const uploaded = run.status !== "running" && !run.partial;
  const files: RunFile[] = uploaded
    ? [{ path: "manifest.json", kind: "manifest", size: 640 }, ...SCENARIOS.flatMap((s) => CONDITIONS.map((c): RunFile => ({ path: `${s}/${c}/2026-12-04T10-00-00-00-00_${s.replace("_", "-")}_${c}.eval`, kind: "eval", size: 120_000 })))]
    : [];
  return {
    ...run,
    health: null,
    manifest,
    files,
    // what is there now: a sample that has not started has no row
    samples: list.map((s) => ({ ...s.summary })),
    error: null,
    // a run closed as partial has a health notice, not a parse warning (spec 21 §5.3)
    warnings: [],
    findings: [],
  };
}

/** A live run's sample, as fixtures.mockSample takes a generic one (`chat` grows in place). */
export function liveSampleById(id: number): LiveSample | undefined {
  return samples.get(id);
}

/** The live runs whose routes the mock answers itself: the scripted run until it is ready, the stalled one and
 * the partial one (whose provisional samples have no health). */
export function isLiveSlug(slug: string): boolean {
  return liveRuns.some((r) => r.slug === slug);
}
