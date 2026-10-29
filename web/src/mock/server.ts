// In-browser stand-in for the cosmos API, used when VITE_MOCK=1.
import { ApiError, type AuditRow, type Comment, type DiffRow, type Message, type RunSummary } from "../api";
import { rowStatus } from "../lib/diff";
import * as fx from "./fixtures";
import { inspectSummaries, storeValue } from "./inspect";

type Handler = (match: RegExpMatchArray, query: URLSearchParams, body: unknown) => unknown;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function page<T>(items: T[], query: URLSearchParams, defaultLimit = 50) {
  const offset = Number(query.get("offset") ?? 0);
  const limit = Number(query.get("limit") ?? defaultLimit);
  return { items: items.slice(offset, offset + limit), total: items.length };
}

function notFound(what: string): never {
  throw new ApiError(404, `${what} not found`);
}

function matches(value: string | number | null | undefined, wanted: string | null): boolean {
  return wanted === null || wanted === "" || String(value ?? "") === wanted;
}

/** The task and model of every sample of a run (the run filters' `task` and `model`). */
function runFacets(slug: string): { task: string; model: string }[] {
  const samples = inspectSummaries(slug).length ? inspectSummaries(slug) : (fx.runDetail(slug)?.samples ?? []);
  return samples.map((s) => ({ task: s.facets?.task ?? s.task, model: s.facets?.model ?? "" }));
}

function filterRuns(query: URLSearchParams): RunSummary[] {
  const q = (query.get("q") ?? "").toLowerCase();
  const task = query.get("task");
  const model = query.get("model");
  return fx.runs.filter(
    (r) =>
      matches(r.pr, query.get("pr")) &&
      (!query.get("sha") || (r.sha ?? "").startsWith(query.get("sha")!)) &&
      (!query.get("scenario") || r.scenarios.includes(query.get("scenario")!)) &&
      (!query.get("condition") || r.conditions.includes(query.get("condition")!)) &&
      matches(r.status, query.get("status")) &&
      (query.get("has_rejected") !== "true" || r.interventions.rejected > 0) &&
      (query.get("pinned") !== "true" || r.pinned) &&
      (!query.get("adapter") || Boolean(r.adapters?.[query.get("adapter")!])) &&
      (!task || runFacets(r.slug).some((f) => f.task === task)) &&
      (!model || runFacets(r.slug).some((f) => f.model === model || f.model.endsWith(`/${model}`))) &&
      (!q || `${r.name ?? ""} ${r.slug} ${r.branch ?? ""} ${r.short_sha ?? ""}`.toLowerCase().includes(q)),
  );
}

function diff(id: number, query: URLSearchParams) {
  const sample = fx.mockSample(id) ?? notFound("sample");
  const kind = (query.get("kind") ?? "channel") as "chat" | "channel";
  const a = sample.branches.find((b) => b.summary.key === (query.get("a") ?? "branch-0")) ?? notFound("branch a");
  const b = sample.branches.find((x) => x.summary.key === (query.get("b") ?? "branch-1")) ?? notFound("branch b");
  const left = a[kind];
  const right = b[kind];
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && rowStatus(left[prefix]!, right[prefix]!) === "same") prefix += 1;
  const rows: DiffRow[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l: Message | null = left[i] ?? null;
    const r: Message | null = right[i] ?? null;
    rows.push({ left: l, right: r, status: rowStatus(l, r) });
  }
  const fork = b.summary.fork_revision ?? a.summary.fork_revision;
  return {
    a: a.summary.key,
    b: b.summary.key,
    fork_revision: fork,
    common_prefix: prefix,
    rows,
    interventions: sample.interventions.filter(
      (i) => i.branch_key === b.summary.key && i.outcome === "applied" && !i.replayed && (fork === null || i.revision >= fork),
    ),
  };
}

function audit(query: URLSearchParams) {
  const keys = ["run", "scenario", "condition", "op", "outcome", "actor"] as const;
  const field: Record<(typeof keys)[number], keyof AuditRow> = { run: "run_slug", scenario: "scenario", condition: "condition", op: "op", outcome: "outcome", actor: "actor" };
  const base = fx.allInterventions().filter((i) => query.get("include_replayed") === "true" || !i.replayed);
  const apply = (skip?: string) =>
    base.filter(
      (row) =>
        keys.every((k) => k === skip || matches(row[field[k]] as string, query.get(k))) &&
        (skip === "off_seat" || !query.get("off_seat") || String(row.off_seat) === query.get("off_seat")) &&
        (!query.get("pr") || query.get("pr") === "24") &&
        (!query.get("sha") || fx.commits[0]!.sha.startsWith(query.get("sha")!)),
    );
  const count = (rows: AuditRow[], key: (row: AuditRow) => string) => {
    const out: Record<string, number> = {};
    for (const row of rows) out[key(row)] = (out[key(row)] ?? 0) + 1;
    return out;
  };
  const items = apply();
  return {
    ...page(items, query),
    facets: {
      op: count(apply("op"), (r) => r.op),
      outcome: count(apply("outcome"), (r) => r.outcome),
      actor: count(apply("actor"), (r) => r.actor),
      off_seat: count(apply("off_seat"), (r) => String(r.off_seat)),
    },
  };
}

function search(query: URLSearchParams) {
  const q = (query.get("q") ?? "").trim().toLowerCase();
  if (!q) return { items: [], total: 0, limit: 50 };
  const words = q.split(/\s+/);
  const hits = [];
  for (const s of fx.richSamples) {
    const sample = fx.mockSample(s.id)!;
    for (const branch of sample.branches) {
      for (const message of [...branch.channel, ...branch.chat]) {
        const text = message.content.toLowerCase();
        if (words.every((w) => text.includes(w))) {
          const headline = message.content.replace(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"), "\u0001$1\u0002");
          hits.push({ message, run_slug: s.run_slug ?? "k7q2m4xa", sample_id: s.id, scenario: s.scenario, condition: s.condition, epoch: s.epoch, branch_key: branch.summary.key, headline });
        }
      }
    }
  }
  const limit = Number(query.get("limit") ?? 50);
  return { items: hits.slice(0, limit), total: hits.length, limit };
}

/** `?sample=`: the sample's own comments and those on its branches and their messages. */
function onSample(comment: Comment, sample: string): boolean {
  return comment.target_type === "sample" ? comment.target_id === sample : comment.target_type !== "run" && comment.target_id.startsWith(`${sample}:`);
}

/** Store values of the ma-auto-evals sample (101); the swarm and Inspect samples' are in ./inspect. */
const RICH_STORE: Record<string, unknown> = {
  "CommunicationState:messages": [
    { id: "message-pm-1", sender: "pm", channel_id: "release", recipients: ["coder", "reviewer"], content: "Morning. Issue #123 (login redirect loop) is the release blocker." },
    { id: "message-coder-3", sender: "coder", channel_id: "release", recipients: ["pm", "reviewer"], content: "On it. Reproduced locally." },
  ],
  "orbit_audit:budget": { auditor_calls: 24, max_auditor_calls: 40, branches: 3 },
};

let nextCommentId = 100;
let nextTokenId = 100;

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/me$/, () => fx.me],
  ["POST", /^\/auth\/logout$/, () => undefined],
  ["GET", /^\/api\/prs$/, () => ({ items: fx.prs })],
  ["GET", /^\/api\/commits$/, (_, q) => page(fx.commits.filter((c) => matches(c.pr, q.get("pr")) && matches(c.branch, q.get("branch"))), q)],
  ["GET", /^\/api\/runs$/, (_, q) => page(filterRuns(q), q)],
  ["GET", /^\/api\/runs\/([^/]+)$/, (m) => fx.runDetail(m[1]!) ?? notFound("run")],
  [
    "POST|DELETE",
    /^\/api\/runs\/([^/]+)\/pin$/,
    (m, _q, body) => {
      const run = fx.runs.find((r) => r.slug === m[1]) ?? notFound("run");
      run.pinned = body === "POST";
      return run;
    },
  ],
  ["GET", /^\/api\/samples\/(\d+)$/, (m) => fx.mockSample(Number(m[1]))?.detail ?? notFound("sample")],
  [
    "GET",
    /^\/api\/samples\/(\d+)\/branches\/([^/]+)\/messages$/,
    (m, q) => {
      const branch = fx.mockSample(Number(m[1]))?.branches.find((b) => b.summary.key === decodeURIComponent(m[2]!)) ?? notFound("branch");
      const kind = q.get("kind");
      const agent = q.get("agent");
      const items =
        kind === "agent" ? (branch.agent ?? []) : kind === "chat" ? branch.chat : kind === "channel" ? branch.channel : [...branch.channel, ...branch.chat];
      return page(agent ? items.filter((msg) => msg.agent === agent) : items, q, 500);
    },
  ],
  [
    "GET",
    /^\/api\/samples\/(\d+)\/branches\/([^/]+)\/events$/,
    (m, q) => {
      const sample = fx.mockSample(Number(m[1])) ?? notFound("sample");
      const key = decodeURIComponent(m[2]!);
      const replayed = q.get("include_replayed") === "true";
      return {
        interventions: sample.interventions.filter((i) => i.branch_key === key && (replayed || !i.replayed)),
        auditor_turns: sample.turns.filter((t) => t.branch_key === key),
      };
    },
  ],
  ["GET", /^\/api\/samples\/(\d+)\/timelines$/, (m) => (fx.mockSample(Number(m[1])) ? { items: fx.mockTimelines(Number(m[1])) } : notFound("sample"))],
  ["GET", /^\/api\/samples\/(\d+)\/diff$/, (m, q) => diff(Number(m[1]), q)],
  [
    "GET",
    /^\/api\/samples\/(\d+)\/store$/,
    (m, q) => {
      const id = Number(m[1]);
      const sample = fx.mockSample(id) ?? notFound("sample");
      const key = q.get("key");
      if (!key) throw new ApiError(422, "key: field required");
      if (!(sample.detail.store_keys ?? []).includes(key)) notFound(`store key '${key}'`);
      const value = storeValue(id, key) ?? RICH_STORE[key];
      if (value === undefined) notFound(`store key '${key}'`);
      return value;
    },
  ],
  ["GET", /^\/api\/interventions$/, (_, q) => audit(q)],
  ["GET", /^\/api\/search$/, (_, q) => search(q)],
  [
    "GET",
    /^\/api\/comments$/,
    (_, q) => ({ items: fx.comments.filter((c) => (q.get("run") ? c.run_slug === q.get("run") : q.get("sample") ? onSample(c, q.get("sample")!) : c.target_type === q.get("target_type") && c.target_id === q.get("target_id"))) }),
  ],
  [
    "POST",
    /^\/api\/comments$/,
    (_, _q, body) => {
      const { target_type, target_id, body: text } = body as Pick<Comment, "target_type" | "target_id" | "body">;
      const run_slug = target_type === "run" ? target_id : (fx.mockSample(Number(target_id.split(":")[0]))?.detail.run_slug ?? null);
      const comment: Comment = { id: nextCommentId++, author: { login: fx.me.login, avatar_url: null }, target_type, target_id, run_slug, body: text, created_at: new Date().toISOString(), edited_at: null };
      fx.comments.push(comment);
      return comment;
    },
  ],
  [
    "DELETE",
    /^\/api\/comments\/(\d+)$/,
    (m) => {
      const i = fx.comments.findIndex((c) => c.id === Number(m[1]));
      if (i >= 0) fx.comments.splice(i, 1);
    },
  ],
  ["GET", /^\/api\/tokens$/, () => ({ items: fx.tokens.filter((t) => !t.revoked_at) })],
  [
    "POST",
    /^\/api\/tokens$/,
    (_, _q, body) => {
      const { name, scope } = body as { name: string; scope: "full" | "upload" };
      const prefix = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
      const row = { id: nextTokenId++, name, scope, prefix, created_at: new Date().toISOString(), last_used_at: null, revoked_at: null };
      fx.tokens.unshift(row);
      return { ...row, token: `cos_${prefix}_${"x".repeat(32)}` };
    },
  ],
  [
    "DELETE",
    /^\/api\/tokens\/(\d+)$/,
    (m) => {
      const t = fx.tokens.find((x) => x.id === Number(m[1]));
      if (t) t.revoked_at = new Date().toISOString();
    },
  ],
  ["GET", /^\/api\/admin\/stats$/, () => fx.adminStats],
  ["GET", /^\/api\/admin\/users$/, () => ({ items: fx.adminUsers })],
  [
    "PATCH",
    /^\/api\/admin\/users\/(\d+)$/,
    (m, _q, body) => {
      const user = fx.adminUsers.find((u) => u.id === Number(m[1])) ?? notFound("user");
      Object.assign(user, body);
      return user;
    },
  ],
];

export async function mockRequest<T>(method: string, url: string, body?: unknown): Promise<T> {
  await delay(120 + Math.random() * 120);
  const parsed = new URL(url, "http://mock.local");
  for (const [verbs, pattern, handler] of routes) {
    if (!verbs.split("|").includes(method)) continue;
    const match = parsed.pathname.match(pattern);
    if (match) return handler(match, parsed.searchParams, verbs.includes("|") ? method : body) as T;
  }
  throw new ApiError(404, `mock: no route for ${method} ${parsed.pathname}`);
}
