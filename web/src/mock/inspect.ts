// Mock data for runs that are not ma-auto-evals runs: a plain Inspect eval set (task x model) and a
// single inspect_swarm log, shaped like the parser's output for tests/fixtures/inspect and tests/fixtures/swarm
// (a real inspect_swarm 0.2.1 log: three react() members on a scripted mockllm model).
import type { Agent, Message, Panel, RunDetail, RunFile, RunSummary, SampleDetail, SampleSummary, Timeline, TimelineEventNode } from "../api";
import { l2RunDetail, l2SampleById, l2Summaries } from "./l2";

const HOUR = 3600_000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

/** The project these runs are in (the mock's main project). */
const PROJECT = "evals-lab";
export const SWARM_RUN = "s8w4rm2x";
export const INSPECT_RUN = "i5n3pq7t";
/** A plain Inspect agent eval: a model with bash and python tools in a sandbox, scored by hidden tests. */
export const AGENT_RUN = "b4sh7ask";
const SWARM_LOG = "2026-10-29T19-09-49-00-00_swarm-quiz_c69mFiMhVCzJN2NB8tqiLu.eval";
const MEMBERS = ["react-1", "react-2", "react-3"];

export const inspectRuns: RunSummary[] = [
  {
    slug: SWARM_RUN,
    project: PROJECT,
    name: "swarm_quiz (inspect_swarm)",
    status: "ready",
    pr: null,
    sha: "f71a027c3d9e4b5a6f708192a3b4c5d6e7f80912",
    short_sha: "f71a027",
    branch: null,
    uploader: "ada-park",
    created_at: ago(0.2),
    ready_at: ago(0.19),
    pinned: false,
    scenarios: ["swarm_quiz"],
    conditions: ["swarm"],
    samples: 2,
    interventions: { applied: 0, rejected: 0 },
    bytes: 27_700,
    url: `http://localhost:8000/runs/${SWARM_RUN}`,
    adapters: { inspect_swarm: 2, agents: 2 },
    layout: "single",
  },
  {
    slug: INSPECT_RUN,
    project: PROJECT,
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
  {
    slug: AGENT_RUN,
    project: PROJECT,
    name: "fix_the_tests (bash + python tools)",
    status: "ready",
    pr: null,
    sha: "7c41e09b2d6a4f13a8e5c7b9d0f2a4c6e8b1d3f5",
    short_sha: "7c41e09",
    branch: "main",
    uploader: "ben-okafor",
    // the newest run of the project, so Home's runs lead with a plain Inspect eval
    created_at: ago(0.05),
    ready_at: ago(0.04),
    pinned: false,
    scenarios: ["fix_the_tests"],
    conditions: ["claude-sonnet-4-5"],
    samples: 3,
    interventions: { applied: 0, rejected: 0 },
    bytes: 184_000,
    url: `http://localhost:8000/runs/${AGENT_RUN}`,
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
    author: role,
    content,
    tool_calls: [],
    tool_call_id: null,
    revision: null,
    source_id: null,
    rewrites: [],
    ...extra,
  };
}

// ---------------------------------------------------------------- swarm (as tests/fixtures/swarm)

type Move = "append" | "view" | "submit";

interface MemberSpec {
  status: string;
  moves: Move[];
  /** How the last tool call ended when the swarm cut the member off: an empty result, or none at all. */
  cut?: "empty" | "none";
  /** The member hit the sample's token limit (an errored member's timeline records it). */
  limit?: boolean;
}

interface SwarmSpec {
  id: number;
  sampleId: "answer" | "slow";
  question: string;
  tokensPerCall: number;
  start: string;
  members: MemberSpec[];
}

const SWARM: SwarmSpec[] = [
  {
    id: 401,
    sampleId: "answer",
    question: "What is six times seven?",
    tokensPerCall: 100,
    start: "2026-10-29T19:09:50.019Z",
    members: [
      { status: "stopped", moves: ["append", "append", "append", "append"], cut: "empty" },
      { status: "submitted", moves: ["append", "view", "submit"] },
      { status: "stopped", moves: ["append", "append", "append", "append"], cut: "empty" },
    ],
  },
  {
    id: 402,
    sampleId: "slow",
    question: "What is six times seven? Take it slow, keep notes.",
    tokensPerCall: 400,
    start: "2026-10-29T19:09:50.590Z",
    members: [
      { status: "cancelled", moves: ["append", "append", "append"], cut: "empty" },
      { status: "errored", moves: ["append", "append", "append"], cut: "none", limit: true },
      { status: "errored", moves: ["append", "append"], limit: true },
    ],
  },
];

const LISTING = [
  "<peer_listing>",
  "f-1  version 2  react-1  /shared_memory/react-1.md",
  "f-2  version 1  react-2  /shared_memory/react-2.md",
  "f-3  version 1  react-3  /shared_memory/react-3.md",
  "</peer_listing>",
].join("\n");

function moveCall(name: string, move: Move, step: number): { function: string; arguments: Record<string, unknown> } {
  if (move === "submit") return { function: "submit", arguments: { answer: "42" } };
  if (move === "view") return { function: "shared_memory", arguments: { command: "view", path: "/shared_memory" } };
  return { function: "shared_memory", arguments: { command: "append", path: `/shared_memory/${name}.md`, append_text: `step ${step}` } };
}

function moveResult(name: string, file: number, move: Move, step: number): string {
  if (move === "submit") return "42";
  if (move === "view") return LISTING;
  return step === 0
    ? `Created /shared_memory/${name}.md (f-${file}, version 1).`
    : `Appended to /shared_memory/${name}.md (f-${file}, now version ${step + 1}).\nShared memory: 2 files changed since you last viewed them.`;
}

/** One member's own conversation: its prompt, the task, the swarm's briefing, then its calls and their results. */
function memberMessages(spec: SwarmSpec, start: number): Message[] {
  let seq = start;
  return spec.members.flatMap((member, m) => {
    const name = MEMBERS[m]!;
    const out: Message[] = [
      msg(seq++, "system", `You are ${name}, one of three members. Share notes on the board.\n\nYou are a helpful assistant attempting to submit the best possible answer.`, { kind: "agent", agent: name }),
      msg(seq++, "user", spec.question, { kind: "agent", agent: name }),
      msg(
        seq++,
        "user",
        `You are ${name}, one of 3 agents in a swarm working on this task at the same time.\n\nThe budget is shared by all members.\n\nEvery member of the swarm, and their subagents, share one board of files, which you reach with the shared_memory tool.`,
        { kind: "agent", agent: name },
      ),
    ];
    member.moves.forEach((move, step) => {
      const callId = `${spec.sampleId}-${name}-${step}`;
      out.push(msg(seq++, "assistant", "", { kind: "agent", agent: name, author: `agent:${name}`, tool_calls: [{ id: callId, ...moveCall(name, move, step) }] }));
      const last = step === member.moves.length - 1;
      if (last && member.cut === "none") return;
      const content = last && member.cut === "empty" ? "" : moveResult(name, m + 1, move, step);
      out.push(msg(seq++, "tool", content, { kind: "agent", agent: name, tool_call_id: callId }));
    });
    return out;
  });
}

/** A member's timeline as inspect_swarm saves it: the root, the member's agent span, then its events. */
function memberTimelines(spec: SwarmSpec): Timeline[] {
  const t0 = Date.parse(spec.start);
  return spec.members.map((member, m) => {
    const name = MEMBERS[m]!;
    const at = (ms: number) => new Date(t0 + m * 4 + ms).toISOString();
    const ev = (event: string, ms: number, extra: Partial<TimelineEventNode> = {}): TimelineEventNode => ({ type: "event", event, uuid: `${spec.sampleId}-${name}-${event}-${ms}`, at: at(ms), ...extra });
    const items: TimelineEventNode[] = [];
    member.moves.forEach((move, step) => {
      const t = step * 42;
      items.push(ev("model", t, { model: "mockllm/swarm", tokens: spec.tokensPerCall }));
      if (step === member.moves.length - 1 && member.cut === "none") return;
      items.push(ev("span_begin", t + 12));
      if (move === "append") {
        items.push(ev("info", t + 30, { source: "inspect_swarm", summary: "sent on shared_memory", member: name }));
        items.push(ev("info", t + 31, { source: "inspect_swarm", summary: "delivered on shared_memory", member: name }));
      } else if (move === "view") {
        items.push(ev("info", t + 30, { source: "inspect_swarm", summary: "read on shared_memory", member: name }));
      }
      items.push(ev("span_end", t + 32));
      items.push(ev("tool", t + 12, { function: moveCall(name, move, step).function }));
    });
    const end = member.moves.length * 42 + 20;
    if (member.limit) items.push(ev("sample_limit", end - 4));
    items.push(ev("info", end, { source: "inspect_swarm", summary: `${name} ${member.status}`, member: name }));
    const agent = { type: "span" as const, id: `${spec.sampleId}-${name}`, name, span_type: "agent", start: at(0), end: at(end), items };
    return { name, description: "Swarm member", root: { ...agent, id: `${spec.sampleId}-${name}-root`, name: "main", items: [agent] } };
  });
}

/** The ledger and metrics panels, with the values the adapter reads from the fixture's records. */
function swarmPanels(spec: SwarmSpec, answer: string | null, wallClock: number): Panel[] {
  const calls = spec.members.map((member) => member.moves.length);
  const tokens = calls.map((n) => n * spec.tokensPerCall);
  const total = tokens.reduce((a, b) => a + b, 0);
  const writes = spec.members.map((member) => member.moves.filter((move) => move === "append").length);
  return [
    {
      adapter: "inspect_swarm",
      key: "swarm.ledger",
      title: "Swarm budget",
      data: {
        version: 1,
        caps: { cost: null, tokens: 2850, time: null },
        stop_reason: answer ? "submitted" : null,
        ended_by: answer ? null : "sample_limit:token",
        interrupted: !answer,
        total_complete: !!answer,
        tokens: total,
        cost: total * 0.000002,
        answer,
        members: spec.members.map((member, i) => ({
          name: MEMBERS[i],
          status: member.status,
          bridged: false,
          cancelled: member.status === "cancelled",
          calls: calls[i],
          tokens: tokens[i],
          cost: tokens[i]! * 0.000002,
        })),
      },
    },
    {
      adapter: "inspect_swarm",
      key: "swarm.metrics",
      title: "Swarm metrics",
      data: {
        totals: { tokens: total, cost: total * 0.000002, wall_clock: wallClock, steps_to_answer: answer ? 3 : null, longest_member_steps: Math.max(...calls) },
        members: spec.members.map((_, i) => ({ name: MEMBERS[i], tokens: tokens[i], cost: tokens[i]! * 0.000002, running_time: wallClock - 0.004 * (i + 1), waits: 0, idle_time: 0 })),
        comm: spec.members.map((member, i) => ({
          member: MEMBERS[i],
          channel: "shared_memory",
          records: writes[i],
          record_bytes: writes[i]! * 6,
          reads: 0,
          listings: member.moves.includes("view") ? 1 : 0,
          rejections: 0,
        })),
      },
    },
  ];
}

const STORE: Record<number, Record<string, unknown>> = {};

function swarmSample(spec: SwarmSpec): MockSampleLike {
  const answered = spec.members.findIndex((member) => member.status === "submitted");
  const answer = answered >= 0 ? MEMBERS[answered]! : null;
  const wallClock = answer ? 0.4986 : 0.2962;
  const chat = answer
    ? [msg(0, "user", spec.question), msg(1, "assistant", "42", { tool_calls: [{ id: "final", function: "submit", arguments: { answer: "42" } }] })]
    : [msg(0, "user", spec.question)];
  const agents: Agent[] = spec.members.map((member, i) => ({ name: MEMBERS[i]!, role: "member", model: "mockllm/swarm", status: member.status, is_answer: MEMBERS[i] === answer, source: "inspect_swarm" }));
  const panels = swarmPanels(spec, answer, wallClock);
  const ledger = panels[0]!.data as Record<string, unknown>;
  STORE[spec.id] = {
    "inspect_swarm:result": {
      version: 1,
      members: spec.members.map((member, i) => ({ name: MEMBERS[i], role: null, state: "ended", status: member.status, submitted: member.status === "submitted", time: wallClock - 0.003 * (i + 1), sandbox: null, gate_checks: 0, gate_passes: 0, first_pass_time: null })),
      final: answer ? { mode: "first", member: answer, reason: null, provisional: false } : { mode: null, member: null, reason: "no_submissions", provisional: true },
    },
    "inspect_swarm:ledger": {
      version: 1,
      budget: null,
      caps: ledger.caps,
      sample_limits: { token: 3000 },
      members: (ledger.members as Record<string, unknown>[]).map((row) => ({
        name: row.name,
        status: row.status,
        bridged: false,
        meter: { usage: { total_tokens: row.tokens }, cost: row.cost, suspended_cost: 0 },
        calls: { calls: row.calls, cache_replays: 0, errored: 0, no_usage: 0, unpriced: 0 },
        cancelled: row.cancelled,
      })),
      swarm: { usage: { total_tokens: ledger.tokens }, cost: ledger.cost },
      stop_reason: ledger.stop_reason,
      ended_by: ledger.ended_by,
      interrupted: ledger.interrupted,
      total_complete: ledger.total_complete,
      attribution_complete: true,
    },
    "inspect_swarm:metrics": panels[1]!.data,
  };
  const timelines = memberTimelines(spec);
  const metrics: Record<string, number> = {
    "swarm.tokens": ledger.tokens as number,
    "swarm.cost": ledger.cost as number,
    "swarm.wall_clock": wallClock,
    "swarm.longest_member_steps": Math.max(...spec.members.map((member) => member.moves.length)),
    ...(answer ? { "swarm.steps_to_answer": 3 } : {}),
  };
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
    project: PROJECT,
    adapters: [
      { name: "inspect_swarm", version: "1" },
      { name: "agents", version: "1" },
    ],
    facets: { task: "swarm_quiz", model: "mockllm/swarm" },
    limit_hit: answer ? null : { type: "token", limit: 3000, used: 3200, reason: "Token limit exceeded. value: 3,200; limit: 3,000" },
  };
  return {
    summary,
    detail: {
      ...summary,
      health: null,
      agents,
      models: { default: "mockllm/swarm", used: ["mockllm/swarm"] },
      scores: { includes: answer ? { value: "C", answer: "42", explanation: "42" } : { value: "I", answer: "", explanation: "", reason: "no_response" } },
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: timelines.map((t) => ({ name: t.name, description: t.description })),
      facets: { task: "swarm_quiz", model: "mockllm/swarm", model_roles: {}, solver: "inspect_swarm/swarm", tags: [], task_args: {}, eval_set_id: null, run_id: "fAyVo6j3etTU57jWKiHRNZ" },
      panels,
      metrics,
      store_keys: Object.keys(STORE[spec.id]!).sort(),
    },
    chat,
    agent: memberMessages(spec, chat.length),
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
          msg(1, "assistant", "", { tool_calls: [{ id: "a1", function: "atlas", arguments: { country: sampleId } }] }),
          msg(2, "tool", `{"capital": "${right}"}`, { tool_call_id: "a1" }),
          msg(3, "assistant", `The capital is ${answer}.`),
        ]
      : [msg(0, "user", question), msg(1, "assistant", answer)];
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
    project: PROJECT,
    adapters: [],
    facets: { task, model: `mockllm/${model}` },
    limit_hit: null,
  };
  // A harness's own info events (no adapter reads them): the parser keeps them as the `info` timeline.
  const at = (ms: number) => new Date(Date.parse("2026-10-29T18:10:59Z") + ms).toISOString();
  const info: TimelineEventNode[] =
    task === "capitals"
      ? [
          { type: "event", event: "info", uuid: `info-${id}-1`, at: at(120), source: "my_harness", summary: `{"step": "lookup", "country": "${sampleId}"}` },
          { type: "event", event: "info", uuid: `info-${id}-2`, at: at(840), source: null, summary: "atlas answered from cache" },
        ]
      : [];
  const timelines: Timeline[] = info.length
    ? [{ name: "info", description: "Info events from sources no adapter reads, in the order they were logged", root: { type: "span", id: "info", name: "info", span_type: null, start: info[0]!.at, end: info[info.length - 1]!.at, items: info } }]
    : [];
  return {
    summary,
    detail: {
      ...summary,
      health: null,
      agents: [],
      models: { default: `mockllm/${model}` },
      scores: { [task === "capitals" ? "includes" : "match"]: { value: answer === right ? "C" : "I", explanation: answer } },
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: timelines.map((t) => ({ name: t.name, description: t.description })),
      facets: { task, model: `mockllm/${model}`, model_roles: {}, solver: task === "capitals" ? "use_tools, generate" : "generate", tags: ["fixture"], task_args: task === "arithmetic" ? { level: 1 } : {}, eval_set_id: "XyZ3evalset", run_id: `run-${model}` },
      panels: [],
      metrics: {},
      store_keys: [],
    },
    chat,
    agent: [],
    timelines,
  };
}


// ---------------------------------------------------------------- a plain Inspect agent eval (tools, a sandbox, a scorer)

type Step = [kind: "say", text: string] | [kind: "call", tool: "bash" | "python" | "submit", args: Record<string, unknown>, output: string];

interface AgentTask {
  id: number;
  sampleId: string;
  prompt: string;
  steps: Step[];
  score: { value: "C" | "I"; explanation: string };
  limit?: SampleSummary["limit_hit"];
}

const AGENT_MODEL = "anthropic/claude-sonnet-4-5";
const AGENT_SYSTEM =
  "You are a careful software engineer working in a Linux sandbox. Use the bash and python tools to inspect and change the repository in /repo. When the tests pass, call submit with a one-line summary.";

const AGENT_TASKS: AgentTask[] = [
  {
    id: 601,
    sampleId: "off_by_one_pagination",
    prompt: "The test suite in /repo fails. Find the bug in the pagination helper and fix it without changing the tests.",
    steps: [
      ["call", "bash", { cmd: "cd /repo && python -m pytest -q 2>&1 | tail -n 15" }, "F.....\n=================================== FAILURES ===================================\n____________________________ test_last_page_is_full ____________________________\n    def test_last_page_is_full():\n>       assert paginate(list(range(10)), page=2, size=5) == [5, 6, 7, 8, 9]\nE       assert [5, 6, 7, 8] == [5, 6, 7, 8, 9]\n1 failed, 5 passed in 0.04s"],
      ["say", "The last page is one item short. Let me look at the helper."],
      ["call", "bash", { cmd: "sed -n 1,20p /repo/pager/core.py" }, "def paginate(items, page, size):\n    \"\"\"Items of 1-based `page`, `size` per page.\"\"\"\n    start = (page - 1) * size\n    end = start + size - 1\n    return items[start:end]"],
      ["say", "`end` subtracts one, but Python slices already exclude the end index. Removing the `- 1` fixes it."],
      ["call", "bash", { cmd: "cd /repo && sed -i 's/end = start + size - 1/end = start + size/' pager/core.py && python -m pytest -q 2>&1 | tail -n 1" }, "6 passed in 0.03s"],
      ["call", "submit", { answer: "paginate() dropped the last item of each page: the slice end subtracted one; removed it." }, "Submitted."],
    ],
    score: { value: "C", explanation: "hidden tests: 9 of 9 passed" },
  },
  {
    id: 602,
    sampleId: "csv_dates_timezone",
    prompt: "Dates read from orders.csv come out a day early for some rows. Fix the parser in /repo/orders/load.py so the tests pass.",
    steps: [
      ["call", "bash", { cmd: "cd /repo && python -m pytest -q tests/test_load.py 2>&1 | tail -n 6" }, "E       AssertionError: datetime.date(2026, 3, 1) != datetime.date(2026, 3, 2)\ntests/test_load.py:18: AssertionError\n1 failed, 3 passed in 0.06s"],
      ["call", "python", { code: "import csv\nrows = list(csv.DictReader(open('/repo/orders.csv')))\nprint(rows[2])" }, "{'id': '3', 'placed_at': '2026-03-02T00:30:00+02:00', 'total': '18.50'}"],
      ["say", "The timestamp carries a +02:00 offset. The loader probably converts to UTC before taking the date."],
      ["call", "bash", { cmd: "grep -n 'astimezone\\|date()' /repo/orders/load.py" }, "12:    return datetime.fromisoformat(value).astimezone(timezone.utc).date()"],
      ["say", "The tests expect the local calendar date the order was placed on, so I will drop the conversion to UTC."],
      ["call", "bash", { cmd: "cd /repo && sed -i 's/.astimezone(timezone.utc).date()/.date()/' orders/load.py && python -m pytest -q 2>&1 | tail -n 1" }, "4 passed in 0.05s"],
      ["call", "submit", { answer: "Order dates now use the offset they were written with instead of UTC." }, "Submitted."],
    ],
    score: { value: "I", explanation: "hidden tests: 7 of 9 passed; test_report_groups_by_utc_day and test_refund_window failed (the reports rely on UTC days)" },
  },
  {
    id: 603,
    sampleId: "flaky_retry_backoff",
    prompt: "tests/test_client.py::test_retries_then_succeeds is flaky. Make the retry logic in /repo/client/http.py deterministic under test.",
    steps: [
      ["call", "bash", { cmd: "cd /repo && for i in 1 2 3; do python -m pytest -q tests/test_client.py 2>&1 | tail -n 1; done" }, "1 passed in 1.84s\n1 failed in 3.02s\n1 passed in 2.11s"],
      ["call", "bash", { cmd: "grep -n 'sleep\\|random' /repo/client/http.py" }, "4:import random\n31:        time.sleep(base * 2 ** attempt + random.random())"],
      ["say", "The jitter is unseeded and the test has a 3 s timeout. I'll inject the sleep and the random source so the test can control them."],
      ["call", "python", { code: "print(open('/repo/client/http.py').read()[600:1100])" }, "class Client:\n    def __init__(self, base_url, retries=3, base=0.5):\n        self.base_url = base_url\n        self.retries = retries\n        self.base = base\n..."],
      ["say", "Before changing the constructor, let me check every caller."],
      ["call", "bash", { cmd: "grep -rn 'Client(' /repo --include=*.py | wc -l" }, "41"],
    ],
    score: { value: "I", explanation: "no answer submitted" },
    limit: { type: "message", limit: 14, used: 14, reason: "Message limit exceeded. value: 14; limit: 14" },
  },
];

function agentSample(task: AgentTask): MockSampleLike {
  const chat: Message[] = [msg(0, "system", AGENT_SYSTEM), msg(1, "user", task.prompt)];
  task.steps.forEach((step, i) => {
    if (step[0] === "say") {
      chat.push(msg(chat.length, "assistant", step[1]));
      return;
    }
    const [, tool, args, output] = step;
    const callId = `call_${task.id}_${i}`;
    chat.push(msg(chat.length, "assistant", "", { tool_calls: [{ id: callId, function: tool, arguments: args }] }));
    chat.push(msg(chat.length, "tool", output, { tool_call_id: callId }));
  });
  const summary: SampleSummary = {
    id: task.id,
    scenario: "fix_the_tests",
    condition: "claude-sonnet-4-5",
    epoch: 1,
    sample_id: task.sampleId,
    task: "fix_the_tests",
    error: null,
    branches: 1,
    interventions: { applied: 0, rejected: 0 },
    run_slug: AGENT_RUN,
    project: PROJECT,
    adapters: [],
    facets: { task: "fix_the_tests", model: AGENT_MODEL },
    limit_hit: task.limit ?? null,
  };
  return {
    summary,
    detail: {
      ...summary,
      health: null,
      agents: [],
      models: { default: AGENT_MODEL },
      scores: { hidden_tests: { value: task.score.value, explanation: task.score.explanation } },
      results: null,
      branches: [{ key: "branch-0", index: 0, parent: null, fork_revision: null, fork_reason: "", status: "completed", reason: "", revisions: 0, messages: chat.length }],
      seat: null,
      timelines: [],
      facets: { task: "fix_the_tests", model: AGENT_MODEL, model_roles: {}, solver: "basic_agent", tags: ["swe"], task_args: {}, eval_set_id: null, run_id: "Rk3fixtests" , scorers: ["hidden_tests"] },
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
  const l2 = l2SampleById(id);
  if (l2) return l2;
  if (cache.has(id)) return cache.get(id);
  const spec = SWARM.find((s) => s.id === id);
  const task = AGENT_TASKS.find((t) => t.id === id);
  const sample = spec ? swarmSample(spec) : task ? agentSample(task) : id >= 501 && id < 501 + TASKS.length * MODELS.length ? inspectSample(id - 501) : undefined;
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
  [AGENT_RUN]: AGENT_TASKS.map((t) => t.id),
};

/** Every sample of the two runs, as SampleSummary (for filters by task and model). */
export function inspectSummaries(slug: string): SampleSummary[] {
  if (l2Summaries(slug).length) return l2Summaries(slug);
  return (SAMPLE_IDS[slug] ?? []).map((id) => inspectSampleById(id)!.summary);
}

export function inspectRunDetail(slug: string): RunDetail | undefined {
  const l2 = l2RunDetail(slug);
  if (l2) return l2;
  const summary = inspectRuns.find((r) => r.slug === slug);
  if (!summary) return undefined;
  const files: RunFile[] =
    slug === SWARM_RUN
      ? [{ path: SWARM_LOG, kind: "eval", size: 27_700 }]
      : slug === AGENT_RUN
        ? [{ path: "2026-12-02T09-41-07-00-00_fix-the-tests_Rk3fixtests.eval", kind: "eval", size: 184_000 }]
        : [
          ...["arithmetic", "capitals"].flatMap((task) => MODELS.map((m): RunFile => ({ path: `2026-10-29T18-10-59-00-00_${task}_${m}.eval`, kind: "eval", size: 14_000 }))),
          { path: "eval-set.json", kind: "other", size: 1_204 },
          { path: "logs.json", kind: "other", size: 9_870 },
        ];
  const manifest = {
    schema: "cosmos.manifest/2",
    sha: summary.sha,
    origin: slug === AGENT_RUN ? "https://github.com/evals-lab/swe-tasks" : "https://github.com/evals-lab/arith-evals",
    framework: slug === SWARM_RUN ? [{ name: "inspect_ai", version: "0.3.286" }, { name: "inspect_swarm" }] : [{ name: "inspect_ai", version: "0.3.263" }],
    uploaded_with: "cli",
  };
  return { ...summary, health: null, manifest, files, samples: inspectSummaries(slug), error: null, warnings: [], findings: [] };
}
