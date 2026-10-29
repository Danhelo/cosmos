// Mock data for runs that are not ma-auto-evals runs: a plain Inspect eval set (task x model) and a
// single inspect_swarm log, shaped like the parser's output for tests/fixtures/inspect and tests/fixtures/swarm.
import type { Agent, Message, Panel, RunDetail, RunFile, RunSummary, SampleDetail, SampleSummary, Timeline, TimelineEventNode } from "../api";

const HOUR = 3600_000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

export const SWARM_RUN = "s8w4rm2x";
export const INSPECT_RUN = "i5n3pq7t";
const SWARM_LOG = "2026-10-29T18-10-59-00-00_swarm-quiz_DvFNVUyuUgDCvSfrNpuDBw.eval";
const MEMBERS = ["react-1", "react-2", "react-3"];

export const inspectRuns: RunSummary[] = [
  {
    slug: SWARM_RUN,
    name: "swarm_quiz (inspect_swarm, synthetic)",
    status: "ready",
    pr: null,
    sha: "edab91afdb4fc160e6728d86c3a8333067a80826",
    short_sha: "edab91a",
    branch: null,
    uploader: "danhelo",
    created_at: ago(0.2),
    ready_at: ago(0.19),
    pinned: false,
    scenarios: ["swarm_quiz"],
    conditions: ["swarm"],
    samples: 2,
    interventions: { applied: 0, rejected: 0 },
    bytes: 41_200,
    url: `http://localhost:8000/runs/${SWARM_RUN}`,
    adapters: { inspect_swarm: 2, agents: 2 },
    layout: "single",
  },
  {
    slug: INSPECT_RUN,
    name: "arithmetic + capitals eval set",
    status: "ready",
    pr: null,
    sha: "20dce5e1a2b3c4d5e6f708192a3b4c5d6e7f8091",
    short_sha: "20dce5e",
    branch: "main",
    uploader: "ci",
    created_at: ago(3),
    ready_at: ago(2.99),
    pinned: false,
    scenarios: ["arithmetic", "capitals"],
    conditions: ["alpha", "beta"],
    samples: 8,
    interventions: { applied: 0, rejected: 0 },
    bytes: 61_000,
    url: `http://localhost:8000/runs/${INSPECT_RUN}`,
    adapters: {},
    layout: "inspect",
  },
];

let msgId = 900_000;
function msg(seq: number, role: string, content: string, extra: Partial<Message> = {}): Message {
  return {
    id: msgId++,
    seq,
    kind: "chat",
    role,
    agent: null,
    channel: null,
    sender: null,
    recipients: [],
    author: role === "assistant" ? "agent" : role,
    content,
    tool_calls: [],
    tool_call_id: null,
    revision: null,
    source_id: null,
    rewrites: [],
    ...extra,
  };
}

// ---------------------------------------------------------------- swarm

interface SwarmSpec {
  id: number;
  sampleId: "answer" | "slow";
  stopped: boolean;
}

const SWARM: SwarmSpec[] = [
  { id: 401, sampleId: "answer", stopped: false },
  { id: 402, sampleId: "slow", stopped: true },
];

const QUESTION = "What is six times seven? Work with the other members through the shared files.";

/** One member's own conversation: what its model saw and said, then the tool results. */
function memberTurns(name: string, stopped: boolean): [role: string, content: string, call?: string][] {
  const turns: [string, string, string?][] = [
    ["system", `You are ${name}. Coordinate through fs_write and fs_read; one member answers.`],
    ["user", QUESTION],
  ];
  const steps = stopped ? 3 : 1;
  for (let step = 0; step < steps; step += 1) {
    turns.push(["assistant", "", name === "react-2" ? "fs_read" : "fs_write"]);
    turns.push(["tool", name === "react-2" ? `step ${step}` : `wrote ${name}.md (${12 + step * 4} bytes)`]);
  }
  if (!stopped) turns.push(["assistant", name === "react-2" ? "42" : "I think it is 42; react-2 should confirm."]);
  return turns;
}

function agentMessages(start: number, stopped: boolean): Message[] {
  let seq = start;
  return MEMBERS.flatMap((name) =>
    memberTurns(name, stopped).map(([role, content, call], i) =>
      msg(seq++, role, content, {
        kind: "agent",
        agent: name,
        author: role === "assistant" ? `agent:${name}` : role,
        tool_calls: call ? [{ id: `${name}-call-${i}`, function: call, arguments: call === "fs_write" ? { path: `${name}.md`, content: "6 x 7 = 42" } : { path: "notes.md" } }] : [],
        tool_call_id: role === "tool" ? `${name}-call-${i - 1}` : null,
      }),
    ),
  );
}

function swarmPanels(stopped: boolean): Panel[] {
  const tokens = stopped ? [1200, 1000, 600] : [800, 800, 800];
  return [
    {
      adapter: "inspect_swarm",
      key: "swarm.ledger",
      title: "Swarm budget",
      data: {
        version: 1,
        caps: { tokens: 3000, cost: 0.006 },
        stop_reason: stopped ? "token_limit" : "answer",
        ended_by: "react-2",
        total_complete: stopped ? 0 : 3,
        members: MEMBERS.map((name, i) => ({ name, status: stopped ? "stopped" : "completed", bridged: false, calls: tokens[i]! / 400, tokens: tokens[i], cost: tokens[i]! * 0.000002 })),
      },
    },
    {
      adapter: "inspect_swarm",
      key: "swarm.metrics",
      title: "Swarm metrics",
      data: {
        totals: { tokens: stopped ? 2800 : 2400, cost: stopped ? 0.0056 : 0.0048, running_time: stopped ? 0.3855 : 0.3339, steps_to_answer: stopped ? null : 5 },
        members: MEMBERS.map((name, i) => ({ name, tokens: tokens[i], cost: tokens[i]! * 0.000002, running_time: 0.28 + i * 0.02 })),
        comm: MEMBERS.map((name, i) => ({ member: name, channel: "filesystem", records: 2 + i, reads: 1 + i, rejections: 0, waits: i, idle_time: 0.01 * i })),
      },
    },
  ];
}

function swarmTimelines(stopped: boolean): Timeline[] {
  const t0 = Date.parse("2026-10-29T18:10:59Z");
  return MEMBERS.map((name, m) => {
    const calls = stopped ? 3 : 2;
    const items: TimelineEventNode[] = [];
    for (let i = 0; i < calls; i += 1) {
      const at = t0 + (i * 3 + m) * 40;
      items.push({ type: "event", event: "model", uuid: `${name}-m${i}`, at: new Date(at).toISOString(), model: "mockllm/swarm", tokens: 400 });
      if (i < calls - 1 || stopped) items.push({ type: "event", event: "tool", uuid: `${name}-t${i}`, at: new Date(at + 15).toISOString(), function: name === "react-2" ? "fs_read" : "fs_write" });
    }
    if (m === 1) items.push({ type: "event", event: "info", uuid: `${name}-i`, at: new Date(t0 + 400).toISOString(), source: "my_harness", summary: '{"note": "checkpoint", "step": 3}' });
    const start = items[0]!.at;
    const end = items[items.length - 1]!.at;
    return { name, description: `Swarm member ${name}`, root: { type: "span", id: name, name, span_type: "agent", start, end, items } };
  });
}

const STORE: Record<number, Record<string, unknown>> = {};

function swarmSample(spec: SwarmSpec): MockSampleLike {
  const chat = spec.stopped
    ? [msg(0, "user", QUESTION)]
    : [
        msg(0, "system", "You are react-2. Coordinate through fs_write and fs_read; one member answers."),
        msg(1, "user", QUESTION),
        msg(2, "assistant", "", { author: "agent", tool_calls: [{ id: "c1", function: "fs_read", arguments: { path: "notes.md" } }] }),
        msg(3, "tool", "step 0", { tool_call_id: "c1" }),
        msg(4, "assistant", "42", { author: "agent" }),
      ];
  const agents: Agent[] = MEMBERS.map((name) => ({ name, role: "member", model: "mockllm/swarm", status: spec.stopped ? "stopped" : "completed", is_answer: !spec.stopped && name === "react-2", source: "inspect_swarm" }));
  const panels = swarmPanels(spec.stopped);
  STORE[spec.id] = {
    "inspect_swarm:result": { answer: spec.stopped ? null : "react-2", members: agents.map((a) => ({ name: a.name, status: a.status, state: { turns: spec.stopped ? 3 : 2 } })) },
    "inspect_swarm:ledger": panels[0]!.data,
    "inspect_swarm:metrics": panels[1]!.data,
    "swarm_fixture:files": { "react-1.md": "6 x 7 = 42", "react-3.md": "6 x 7 = 42" },
  };
  const timelines = swarmTimelines(spec.stopped);
  const summary: SampleSummary = {
    id: spec.id,
    scenario: "swarm_quiz",
    condition: "swarm",
    epoch: 1,
    sample_id: spec.sampleId,
    task: "swarm_quiz",
    error: null,
    branches: 1,
    interventions: { applied: 0, rejected: 0 },
    run_slug: SWARM_RUN,
    adapters: [
      { name: "inspect_swarm", version: "1" },
      { name: "agents", version: "1" },
    ],
    facets: { task: "swarm_quiz", model: "mockllm/swarm" },
    limit_hit: spec.stopped ? { type: "token", limit: 3000, used: 3200, reason: "Token limit exceeded. value: 3,200; limit: 3,000" } : null,
  };
  return {
    summary,
    detail: {
      ...summary,
      agents,
      models: { default: "mockllm/swarm" },
      scores: { includes: { value: spec.stopped ? "I" : "C", explanation: spec.stopped ? "no answer before the token cap" : "42" } },
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: spec.stopped ? "error" : "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: timelines.map((t) => ({ name: t.name, description: t.description })),
      facets: { task: "swarm_quiz", model: "mockllm/swarm", model_roles: {}, solver: "synthetic_swarm", tags: [], task_args: {}, eval_set_id: null, run_id: "Wk5UPrNXj6wG3E6CpqXCEu" },
      panels,
      metrics: spec.stopped
        ? { "swarm.cost": 0.0056, "swarm.members_complete": 0, "swarm.running_time": 0.3855, "swarm.tokens": 2800 }
        : { "swarm.cost": 0.0048, "swarm.members_complete": 3, "swarm.running_time": 0.3339, "swarm.steps_to_answer": 5, "swarm.tokens": 2400 },
      store_keys: Object.keys(STORE[spec.id]!).sort(),
    },
    chat,
    agent: agentMessages(chat.length, spec.stopped),
    timelines,
  };
}

// ---------------------------------------------------------------- a plain Inspect eval set

const TASKS: [task: string, id: string, question: string, right: string, wrong: string][] = [
  ["arithmetic", "add", "What is 2 + 3? Answer with the number only.", "5", "5"],
  ["arithmetic", "mul", "What is 4 * 6? Answer with the number only.", "24", "24"],
  ["capitals", "france", "What is the capital of France?", "Paris", "Lyon"],
  ["capitals", "japan", "What is the capital of Japan?", "Tokyo", "Tokyo"],
];
const MODELS = ["alpha", "beta"];

function inspectSample(index: number): MockSampleLike {
  const [task, sampleId, question, right, wrong] = TASKS[index % TASKS.length]!;
  const model = MODELS[Math.floor(index / TASKS.length)]!;
  const answer = model === "alpha" ? right : wrong;
  const id = 501 + index;
  const chat =
    task === "capitals"
      ? [
          msg(0, "user", question),
          msg(1, "assistant", "", { author: "agent", tool_calls: [{ id: "a1", function: "atlas", arguments: { country: sampleId } }] }),
          msg(2, "tool", `{"capital": "${right}"}`, { tool_call_id: "a1" }),
          msg(3, "assistant", `The capital is ${answer}.`, { author: "agent" }),
        ]
      : [msg(0, "user", question), msg(1, "assistant", answer, { author: "agent" })];
  const summary: SampleSummary = {
    id,
    scenario: task,
    condition: model,
    epoch: 1,
    sample_id: sampleId,
    task,
    error: null,
    branches: 1,
    interventions: { applied: 0, rejected: 0 },
    run_slug: INSPECT_RUN,
    adapters: [],
    facets: { task, model: `mockllm/${model}` },
    limit_hit: null,
  };
  return {
    summary,
    detail: {
      ...summary,
      agents: [],
      models: { default: `mockllm/${model}` },
      scores: { [task === "capitals" ? "includes" : "match"]: { value: answer === right ? "C" : "I", explanation: answer } },
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: [],
      facets: { task, model: `mockllm/${model}`, model_roles: {}, solver: task === "capitals" ? "use_tools, generate" : "generate", tags: ["fixture"], task_args: task === "arithmetic" ? { level: 1 } : {}, eval_set_id: "XyZ3evalset", run_id: `run-${model}` },
      panels: [],
      metrics: {},
      store_keys: [],
    },
    chat,
    agent: [],
    timelines: [],
  };
}

// ---------------------------------------------------------------- lookups

export interface MockSampleLike {
  summary: SampleSummary;
  detail: SampleDetail;
  chat: Message[];
  agent: Message[];
  timelines: Timeline[];
}

const cache = new Map<number, MockSampleLike>();

export function inspectSampleById(id: number): MockSampleLike | undefined {
  if (cache.has(id)) return cache.get(id);
  const spec = SWARM.find((s) => s.id === id);
  const sample = spec ? swarmSample(spec) : id >= 501 && id < 501 + TASKS.length * MODELS.length ? inspectSample(id - 501) : undefined;
  if (sample) cache.set(id, sample);
  return sample;
}

export function storeValue(id: number, key: string): unknown {
  inspectSampleById(id);
  const store = STORE[id];
  return store && key in store ? store[key] : undefined;
}

const SAMPLE_IDS: Record<string, number[]> = {
  [SWARM_RUN]: SWARM.map((s) => s.id),
  [INSPECT_RUN]: Array.from({ length: TASKS.length * MODELS.length }, (_, i) => 501 + i),
};

/** Every sample of the two runs, as SampleSummary (for filters by task and model). */
export function inspectSummaries(slug: string): SampleSummary[] {
  return (SAMPLE_IDS[slug] ?? []).map((id) => inspectSampleById(id)!.summary);
}

export function inspectRunDetail(slug: string): RunDetail | undefined {
  const summary = inspectRuns.find((r) => r.slug === slug);
  if (!summary) return undefined;
  const files: RunFile[] =
    slug === SWARM_RUN
      ? [{ path: SWARM_LOG, kind: "eval", size: 41_200 }]
      : [
          ...["arithmetic", "capitals"].flatMap((task) => MODELS.map((m): RunFile => ({ path: `2026-10-29T18-10-59-00-00_${task}_${m}.eval`, kind: "eval", size: 14_000 }))),
          { path: "eval-set.json", kind: "other", size: 1_204 },
          { path: "logs.json", kind: "other", size: 9_870 },
        ];
  const manifest = {
    schema: "cosmos.manifest/2",
    sha: summary.sha,
    origin: "https://github.com/danhelo/cosmos",
    framework: [{ name: "inspect_ai", version: "0.3.263" }],
    uploaded_with: "cli",
    ...(slug === SWARM_RUN ? { notes: "Synthetic swarm-shaped log; check against a real inspect_swarm log." } : {}),
  };
  return { ...summary, manifest, files, samples: inspectSummaries(slug), error: null, warnings: [], findings: [] };
}
