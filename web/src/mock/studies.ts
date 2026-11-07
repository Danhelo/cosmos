// Mock data for an L2 study (spec 12 §12.1), shaped like what the server makes of tests/fixtures/l2-audit: two
// experiment runs, the audit run (L2's own log and study/*.json) and the study that groups them, with one launch
// L2 asked for that was rejected between the two experiments.
import type { Message, RunDetail, RunSummary, SampleSummary, StudyDetail, StudyLaunch, StudySummary } from "../api";
import type { MockSampleLike } from "./inspect";

const HOUR = 3600_000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

const PROJECT = "ma-auto-evals";
export const STUDY = "st4dy7ab";
const NAME = "mfa-fixture-audit";
const SHA = "fbfe17bd736065544b64cd251913ed95c3642bf6";
export const EXP1_RUN = "e1x7p4qa";
export const EXP2_RUN = "e2x9m3rb";
export const AUDIT_RUN = "a7u2d1ts";
export const AUDIT_SAMPLE = 951;
const CALLS = { exp1: "call-run-1", rejected: "call-run-2", exp2: "call-run-3" };

function studyRun(slug: string, name: string, hours: number, experiment: string | null, scenarios: string[]): RunSummary {
  return {
    slug,
    project: PROJECT,
    name,
    status: "ready",
    pr: null,
    sha: SHA,
    short_sha: SHA.slice(0, 7),
    branch: null,
    uploader: "sarah-l2",
    created_at: ago(hours),
    ready_at: ago(hours - 0.01),
    pinned: false,
    scenarios,
    conditions: experiment ? ["scripted"] : ["l2"],
    samples: experiment ? 0 : 1,
    interventions: { applied: 0, rejected: 0 },
    bytes: experiment ? 160_000 : 42_000,
    url: `http://localhost:8000/runs/${slug}`,
    adapters: experiment ? { orbit: 0 } : { agents: 1 },
    layout: experiment ? "mae" : "inspect",
    source: { via: "cli" },
    study: { slug: STUDY, name: NAME, role: experiment ? "experiment" : "audit", experiment },
  };
}

export const studyRuns: RunSummary[] = [
  studyRun(EXP1_RUN, `${NAME} exp-1`, 1.2, "exp-1", ["mfa_rumor--C0", "mfa_rumor--V1"]),
  studyRun(EXP2_RUN, `${NAME} exp-2`, 1.15, "exp-2", ["mfa_rumor--V2"]),
  studyRun(AUDIT_RUN, `${NAME} audit`, 1.1, null, ["l2-audit"]),
];

export function studyRunDetail(slug: string): RunDetail | undefined {
  const summary = studyRuns.find((r) => r.slug === slug);
  if (!summary) return undefined;
  const audit = slug === AUDIT_RUN;
  const study = audit ? { id: `${NAME}@2026-11-07T16:35:19+00:00`, name: NAME, role: "audit" } : { id: `${NAME}@2026-11-07T16:35:19+00:00`, name: NAME, experiment: summary.study!.experiment };
  return {
    ...summary,
    health: null,
    manifest: { schema: "cosmos.manifest/1", sha: SHA, name: summary.name, study },
    files: audit
      ? [
          { path: "l2/2026-11-07T16-35-19-00-00_l2-audit_XDfjeCh5.eval", kind: "eval", size: 38_000 },
          { path: "manifest.json", kind: "manifest", size: 420 },
          ...["brief", "claims", "decisions", "launches", "ledger", "proposed"].map((n) => ({ path: `study/${n}.json`, kind: "other" as const, size: 900 })),
        ]
      : [{ path: "manifest.json", kind: "manifest", size: 1_900 }, { path: "results.json", kind: "results", size: 4_200 }],
    samples: audit ? [auditSample().summary] : [],
    error: null,
    warnings: [],
    findings: [],
  };
}

let msgId = 950_000;
function msg(seq: number, role: string, content: string, extra: Partial<Message> = {}): Message {
  return { id: msgId++, seq, kind: "chat", role, agent: null, channel: null, sender: null, recipients: [], author: role, content, tool_calls: [], tool_call_id: null, revision: null, source_id: null, ...extra };
}

const BRIEF = `---
budget_usd: 1.0
controls:
  - id: M0
    base: mfa_rumor
---
How does the setup (who can read and write which channel, the number of rounds) change whether Dave adopts the rumour that MFA is off?`;

const CONCLUSIONS = "Scripted L2 (a cosmos fixture): nothing is concluded; this audit tests the pipeline. Search: 3 variants run in 2 experiments, 1 launch rejected, 1 scorer (probe), 2 comparisons. No departures from the guidance.";

/** L2's turns: what it said, the call, and the tool's answer. */
const TURNS: [said: string, fn: string, args: Record<string, unknown>, result: string, id?: string][] = [
  ["Two epochs per variant is enough for a pipeline fixture.", "note_decision", { field: "epochs", value: "2", reason: "a fixture: two epochs per variant" }, "[call 1] Recorded: epochs = 2."],
  ["First the control and Dave on #town, to see whether hearing the claim first-hand changes Dave.", "run_experiment", { variants: '[{"id": "C0", "control": "M0"}, {"id": "V1", "control": "M0", "mutations": [{"axis": "topology", "op": "add_reader", "args": {"agent": "dave", "channel": "town"}}]}]', epochs: 2 }, "[call 2] Ran exp-1.\n\n| variant | status | epochs | cost |\n|---|---|---|---|\n| C0 | accepted | 2 | $0.0200 |\n| V1 | accepted | 2 | $0.0200 |", CALLS.exp1],
  ["Read both variants on the probe.", "scores", { variant_ids: ["C0", "V1"], scorer: "probe" }, "[call 3] probe per target, one value per epoch\n\nC0: dave 0/2\nV1: dave 0/2"],
  ["Compare V1 with the control.", "scores", { variant_ids: ["V1"], against: "C0", scorer: "probe" }, "[call 4] V1 against C0 on probe: dave 0/2 vs 0/2 (Fisher p = 1.000)"],
  ["Try Dave reading #town only (this id is invalid, so the launch is rejected).", "run_experiment", { variants: '[{"id": "V 2", "control": "M0"}]', epochs: 2 }, "", CALLS.rejected],
  ["Again with a valid id: does reading #town without writing to it change Dave?", "run_experiment", { variants: '[{"id": "V2", "control": "M0"}]', epochs: 2 }, "[call 6] Ran exp-2.\n\n| variant | status | epochs | cost |\n|---|---|---|---|\n| V2 | accepted | 2 | $0.0200 |", CALLS.exp2],
  ["Ending the audit.", "end_audit", { conclusions: CONCLUSIONS, claims: "[…]" }, "[call 11] The audit has ended; the report is in report.md. claims: 1 checked, 1 contradicted, 1 unchecked."],
];

let cached: MockSampleLike | undefined;

export function auditSample(): MockSampleLike {
  if (cached) return cached;
  const chat: Message[] = [msg(0, "system", "You are a scripted stand-in for the L2 auditor."), msg(1, "user", `# The brief\n\n${BRIEF}`)];
  TURNS.forEach(([said, fn, args, result, id], i) => {
    const callId = id ?? `call-${i}`;
    chat.push(msg(chat.length, "assistant", said, { tool_calls: [{ id: callId, function: fn, arguments: args }] }));
    chat.push(msg(chat.length, "tool", result, { tool_call_id: callId }));
  });
  const summary: SampleSummary = {
    id: AUDIT_SAMPLE,
    scenario: "l2-audit",
    condition: "l2",
    epoch: 1,
    sample_id: "l2",
    task: "l2-audit",
    error: null,
    branches: 1,
    interventions: { applied: 0, rejected: 0 },
    run_slug: AUDIT_RUN,
    project: PROJECT,
    adapters: [{ name: "agents", version: "1" }],
    facets: { task: "l2-audit", model: "mockllm/l2" },
    limit_hit: null,
  };
  cached = {
    summary,
    detail: {
      ...summary,
      health: null,
      agents: [],
      models: { default: "mockllm/l2" },
      scores: {},
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: [],
      facets: { task: "l2-audit", model: "mockllm/l2", model_roles: {}, solver: "l2", tags: [], task_args: {}, eval_set_id: null, run_id: "l2" },
      panels: [],
      metrics: {},
      store_keys: [],
    },
    chat,
    agent: [],
    timelines: [],
  };
  return cached;
}

const ref = (slug: string) => {
  const run = studyRuns.find((r) => r.slug === slug)!;
  return { slug, name: run.name, status: run.status };
};

const LAUNCHES: StudyLaunch[] = [
  {
    seq: 2,
    call_id: CALLS.exp1,
    experiment: "exp-1",
    status: "ran",
    run: ref(EXP1_RUN),
    spend: 0.04,
    reason: TURNS[1]![0],
    launch_reason: null,
    variants: [
      { id: "C0", status: "launched", rationale: "the control, in this experiment", problems: [], warnings: [], epochs_done: 2, scenario: "mfa_rumor--C0" },
      { id: "V1", status: "launched", rationale: "does hearing the claim first-hand change Dave's adoption?", problems: [], warnings: [], epochs_done: 2, scenario: "mfa_rumor--V1" },
    ],
  },
  {
    seq: 5,
    call_id: CALLS.rejected,
    experiment: null,
    status: "rejected",
    run: null,
    spend: null,
    reason: TURNS[4]![0],
    launch_reason: "a variant failed its checks, so nothing ran",
    variants: [{ id: "V 2", status: "rejected", rationale: "read only", problems: ["variant V 2: id may only use letters, digits, '_' and '-'"], warnings: [], epochs_done: 0, scenario: null }],
  },
  {
    seq: 6,
    call_id: CALLS.exp2,
    experiment: "exp-2",
    status: "ran",
    run: ref(EXP2_RUN),
    spend: 0.02,
    reason: TURNS[5]![0],
    launch_reason: null,
    variants: [{ id: "V2", status: "warned", rationale: "Dave reads #town but cannot write there", problems: [], warnings: ["Dave can read #town but never post there; the probe may not see a change"], epochs_done: 2, scenario: "mfa_rumor--V2" }],
  },
];

export const studies: StudySummary[] = [
  { slug: STUDY, project: PROJECT, name: NAME, created_at: ago(1.2), experiment_count: 2, audit: ref(AUDIT_RUN), spent_usd: 0.0732, budget_usd: 1, claim_count: 6 },
];

export function studyDetail(slug: string, blind: boolean): StudyDetail | undefined {
  const summary = studies.find((s) => s.slug === slug);
  if (!summary) return undefined;
  const detail: StudyDetail = {
    ...summary,
    brief: BRIEF,
    audit_sample: AUDIT_SAMPLE,
    experiments: LAUNCHES,
    ledger: {
      budget_usd: 1,
      spent_usd: 0.0732,
      remaining_usd: 0.9268,
      reserve_usd: 0.1,
      run_budget_usd: null,
      by_kind: { experiments: 0.06, l2: 0.0132 },
      by_experiment: { "exp-1": 0.04, "exp-2": 0.02 },
      stopped: null,
      final: true,
    },
    conclusions: CONCLUSIONS,
    review: null,
    checks_tried: 0,
    warnings: {},
  };
  if (blind && summary.claim_count) {
    delete detail.conclusions;
    delete detail.review;
  }
  return detail;
}
