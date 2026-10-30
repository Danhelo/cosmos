// In-browser stand-in for the cosmos API, used when VITE_MOCK=1.
import {
  ApiError,
  type AgentCreate,
  type AgentProvider,
  type AgentSettings,
  type AuditRow,
  type Comment,
  type DiffRow,
  type GridKey,
  type GridSettings,
  type MentionRef,
  type MentionState,
  type Message,
  type ProjectAgent,
  type ProjectCreate,
  type ProjectSettings,
  type RequestStatus,
  type Role,
  type RunSummary,
} from "../api";
import { handleProblem } from "../lib/agents";
import { rowStatus } from "../lib/diff";
import { normalizeRepo, slugProblem } from "../lib/projects";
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

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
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
      matches(r.project, query.get("project")) &&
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
  const base = fx.allInterventions().filter((i) => matches(i.project, query.get("project")) && (query.get("include_replayed") === "true" || !i.replayed));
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
  const project = query.get("project");
  for (const s of fx.richSamples) {
    const run = fx.runs.find((r) => r.slug === s.run_slug);
    if (project && run?.project !== project) continue;
    const sample = fx.mockSample(s.id)!;
    for (const branch of sample.branches) {
      for (const message of [...branch.channel, ...branch.chat]) {
        const text = message.content.toLowerCase();
        if (words.every((w) => text.includes(w))) {
          const headline = message.content.replace(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"), "\u0001$1\u0002");
          hits.push({ message, project: run?.project ?? "ma-auto-evals", run_slug: s.run_slug ?? "k7q2m4xa", sample_id: s.id, scenario: s.scenario, condition: s.condition, epoch: s.epoch, branch_key: branch.summary.key, headline });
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
let nextInviteId = 100;
let nextRequestId = 100;

const now = () => new Date().toISOString();

function project(slug: string) {
  return fx.liveProjects().find((p) => p.slug === decodeURIComponent(slug)) ?? notFound("project");
}

function checkSlug(slug: string) {
  const problem = slugProblem(slug);
  if (problem) fail(422, problem);
  if (fx.projects.some((p) => p.slug === slug)) fail(409, `the project slug ${slug} is taken`);
}

function checkRepos(repos: string[] = [], except?: string): string[] {
  return repos.map((input) => {
    const repo = normalizeRepo(input) ?? fail(422, `${input} is not a GitHub repository (owner/name)`);
    const other = fx.liveProjects().find((p) => p.slug !== except && p.repos.some((r) => r.full_name.toLowerCase() === repo.toLowerCase()));
    if (other) fail(422, `${repo} is already linked to project ${other.slug}`);
    return repo;
  });
}

function createProject(body: ProjectCreate & { quota_bytes?: number | null }, admin = fx.ME) {
  const slug = body.slug.trim();
  checkSlug(slug);
  const repos = checkRepos(body.repos);
  const row: fx.MockProject = {
    slug,
    name: body.name.trim(),
    description: (body.description ?? "").trim(),
    repos: repos.map((full_name) => ({ full_name, default_branch: "main", active: true, app_installed: false, added_at: now() })),
    settings: { repo_role: "viewer", repo_admins_are_admins: true, default_branch: null, grid: null, agents: { on_run_ready: null } },
    quota_bytes: body.quota_bytes ?? null,
    created_at: now(),
  };
  fx.projects.push(row);
  fx.members[slug] = [{ user: admin, role: "admin", source: "invite", checked_at: null, created_at: now() }];
  fx.invites[slug] = [];
  return row;
}

/** As the server's GridSettings: two different keys of the four, and nothing else. */
function checkGrid(grid: GridSettings) {
  const keys: GridKey[] = ["scenario", "condition", "task", "model"];
  if (Object.keys(grid).some((key) => key !== "rows" && key !== "cols")) fail(422, "settings.grid: extra inputs are not permitted");
  if (!keys.includes(grid.rows) || !keys.includes(grid.cols)) fail(422, `settings.grid: rows and cols are each one of ${keys.join(", ")}`);
  if (grid.rows === grid.cols) fail(422, "settings.grid: rows and cols must group by different keys");
}

function pendingRequest(id: string) {
  const row = fx.requests.find((r) => r.id === Number(id)) ?? notFound("request");
  if (row.status !== "pending") fail(409, `the request is ${row.status} already`);
  return row;
}

function member(slug: string, id: string) {
  return fx.members[slug]?.find((m) => m.user.id === Number(id)) ?? notFound("member");
}

// --- agents in threads (spec 05) ------------------------------------------------------------------

let nextAgentTokenId = 100;
let nextMentionId = 100;
/** A hosted agent's limits on its owner's API key: someone else may lower them, never raise them. */
const OWNER_LIMITS = ["max_steps", "max_output_tokens", "daily_replies", "daily_tokens"] as const;

const fakeSecret = (n: number) => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");

function agentOf(slug: string, handle: string): ProjectAgent {
  const p = project(slug).slug;
  return fx.agents.find((a) => a.project === p && a.handle === decodeURIComponent(handle).replace(/^@/, "")) ?? notFound("agent");
}

function agentToken(agent: ProjectAgent) {
  const prefix = fakeSecret(8);
  const row = { id: nextAgentTokenId++, prefix, created_at: now(), last_used_at: null, revoked_at: null };
  agent.tokens = [row, ...(agent.tokens ?? [])];
  return { row, token: `cosa_${prefix}_${fakeSecret(32)}` };
}

function hostedStatus(agent: ProjectAgent) {
  if (agent.runner === "hosted" && !agent.disabled_at) agent.status = agent.key ? "online" : "offline";
}

/** The `@handle`s of a body that name an agent of the project or a member, with code point ranges. */
function findMentions(slug: string | undefined, body: string): MentionRef[] {
  if (!slug) return [];
  const found: MentionRef[] = [];
  // as the server's cosmos.agents.mentions.MENTION
  for (const match of body.matchAll(/(^|[^\w@./+-])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w-])/g)) {
    const handle = match[2]!;
    const at = match.index! + match[1]!.length;
    const start = Array.from(body.slice(0, at)).length;
    const agent = fx.agents.find((a) => a.project === slug && a.handle === handle.toLowerCase());
    const person = fx.members[slug]?.find((m) => m.user.login.toLowerCase() === handle.toLowerCase());
    if (agent) found.push({ kind: "agent", id: fx.agents.indexOf(agent) + 1, handle: agent.handle, start, end: start + 1 + handle.length });
    else if (person) found.push({ kind: "user", id: person.user.id, handle: person.user.login, start, end: start + 1 + handle.length });
  }
  return found;
}

/** A mocked agent at work: it picks the mention up, reports progress, then answers in the thread. */
function simulateAgent(comment: Comment, state: MentionState) {
  const agent = fx.agents.find((a) => a.handle === state.handle)!;
  const row = fx.mentions.find((r) => r.id === state.id);
  const step = (ms: number, apply: () => void) => setTimeout(apply, ms);
  step(1500, () => {
    state.status = "working";
    state.progress = agent.runner === "hosted" ? "Calling get_run" : "Waking Claude Code";
    state.progress_at = now();
    if (row) Object.assign(row, { status: "working", attempts: 1, delivered_at: now(), progress: state.progress });
  });
  step(4500, () => {
    state.progress = "Reading the transcript";
    state.progress_at = now();
    if (row) row.progress = state.progress;
  });
  step(8000, () => {
    const reply: Comment = {
      id: nextCommentId++,
      author: fx.agentAuthor(agent),
      project: comment.project,
      target_type: comment.target_type,
      target_id: comment.target_id,
      run_slug: comment.run_slug,
      parent_id: comment.id,
      via: agent.runner === "bridge" ? "Claude Code" : null,
      body: "In this mock I only pretend to read the thread. A real agent answers here, in under 300 words, with links to the messages it read.",
      created_at: now(),
      edited_at: null,
    };
    fx.comments.push(reply);
    Object.assign(state, { status: "answered", progress: null, progress_at: null, answer_id: reply.id });
    if (row) Object.assign(row, { status: "answered", progress: null, answer_id: reply.id });
    agent.usage_today.replies += 1;
  });
}

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/me$/, () => fx.me()],
  ["POST", /^\/auth\/logout$/, () => undefined],

  ["GET", /^\/api\/projects$/, () => ({ items: fx.liveProjects().map(fx.projectSummary) })],
  ["POST", /^\/api\/projects$/, (_, _q, body) => fx.projectDetail(createProject(body as ProjectCreate))],
  ["GET", /^\/api\/projects\/([^/]+)$/, (m) => fx.projectDetail(project(m[1]!))],
  [
    "PATCH",
    /^\/api\/projects\/([^/]+)$/,
    (m, _q, body) => {
      const row = project(m[1]!);
      const patch = body as { name?: string; description?: string; settings?: Partial<ProjectSettings>; quota_bytes?: number | null };
      if (patch.name !== undefined) row.name = patch.name.trim() || fail(422, "the name cannot be empty");
      if (patch.description !== undefined) row.description = patch.description.trim();
      if (patch.settings?.grid) checkGrid(patch.settings.grid);
      const triage = patch.settings?.agents?.on_run_ready;
      if (triage && !fx.agents.some((a) => a.project === row.slug && a.handle === triage && !a.disabled_at)) fail(422, `settings.agents.on_run_ready: @${triage} is not an enabled agent of this project`);
      if (patch.settings) row.settings = { ...row.settings, ...patch.settings };
      if ("quota_bytes" in patch) row.quota_bytes = patch.quota_bytes ?? null;
      return fx.projectDetail(row);
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)$/,
    (m) => {
      project(m[1]!).deleted = true;
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/agents$/, (m) => ({ items: fx.agents.filter((a) => a.project === project(m[1]!).slug).sort((a, b) => Number(!!a.disabled_at) - Number(!!b.disabled_at)) })],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/agents$/,
    (m, _q, body) => {
      const slug = project(m[1]!).slug;
      const input = body as AgentCreate;
      const handle = input.handle.trim().replace(/^@/, "").toLowerCase();
      const problem = handleProblem(handle) ?? (handle.length < 2 ? "2 to 31 lower-case letters, digits and dashes" : null);
      if (problem) fail(422, `a handle is ${problem}`);
      if (fx.agents.some((a) => a.project === slug && a.handle === handle)) fail(409, `@${handle} is taken in this project`);
      const agent = fx.mockAgent({
        handle,
        project: slug,
        runner: input.runner,
        display_name: input.display_name?.trim() || handle,
        description: input.description ?? "",
        model_label: input.model_label ?? "",
        owner: fx.ME,
        created_at: now(),
        usage: [],
        tokens: [],
      });
      fx.agents.push(agent);
      const token = input.runner === "hosted" ? null : agentToken(agent).token;
      return { agent, token, webhook_secret: null };
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/, (m) => agentOf(m[1]!, m[2]!)],
  [
    "PATCH",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/,
    (m, _q, body) => {
      const agent = agentOf(m[1]!, m[2]!);
      const patch = body as { display_name?: string; description?: string; model_label?: string; settings?: Partial<AgentSettings>; disabled?: boolean };
      if (patch.display_name !== undefined) agent.display_name = patch.display_name.trim() || agent.handle;
      if (patch.description !== undefined) agent.description = patch.description.trim();
      if (patch.model_label !== undefined) agent.model_label = patch.model_label.trim();
      let webhook_secret: string | undefined;
      if (patch.settings) {
        const url = patch.settings.webhook_url?.trim() || null;
        if (url && !/^https?:\/\/[^\s/@]+/.test(url)) fail(422, "settings.webhook_url: the webhook URL must be an http(s) URL with a plain host name");
        if (url?.startsWith("http://")) fail(422, "settings.webhook_url: use https (http is only for COSMOS_AGENT_PRIVATE_URLS servers)");
        if (agent.runner === "hosted" && !agent.is_owner) {
          const owner = `the owner of @${agent.handle} (${agent.owner?.login})`;
          const raised = OWNER_LIMITS.find((name) => (patch.settings![name] ?? agent.settings[name]) > agent.settings[name]);
          if (raised) fail(403, `settings.${raised}: only ${owner} can raise it, as the agent runs on their API key`);
          const before = agent.settings.instructions ?? "";
          const instructions = patch.settings.instructions ?? before;
          if ((patch.settings.template ?? agent.settings.template) !== agent.settings.template || instructions.trim() !== before.trim())
            fail(403, `only ${owner} can change its instructions, as the agent runs on their API key`);
        }
        agent.settings = { ...agent.settings, ...patch.settings, webhook_url: url };
        agent.webhook = Boolean(url);
        if (url && !agent.webhook_secret_set) {
          agent.webhook_secret_set = true;
          webhook_secret = `cosw_${fakeSecret(40)}`;
        }
      }
      if (patch.disabled === true && !agent.disabled_at) Object.assign(agent, { disabled_at: now(), status: "disabled" });
      if (patch.disabled === false) Object.assign(agent, { disabled_at: null, status: "offline" });
      hostedStatus(agent);
      return webhook_secret ? { ...agent, webhook_secret } : agent;
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (!agent.disabled_at) Object.assign(agent, { disabled_at: now(), status: "disabled", open_mentions: 0 });
    },
  ],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/tokens$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (!agent.is_owner) fail(403, `only ${agent.owner?.login ?? "its owner"} can make tokens for @${agent.handle}`);
      const { row, token } = agentToken(agent);
      return { id: row.id, prefix: row.prefix, created_at: row.created_at, token };
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/tokens\/(\d+)$/,
    (m) => {
      const row = agentOf(m[1]!, m[2]!).tokens?.find((t) => t.id === Number(m[3])) ?? notFound("token");
      row.revoked_at ??= now();
    },
  ],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/webhook-secret$/,
    (m) => {
      agentOf(m[1]!, m[2]!).webhook_secret_set = true;
      return { webhook_secret: `cosw_${fakeSecret(40)}` };
    },
  ],
  [
    "PUT",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/key$/,
    (m, _q, body) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (agent.runner !== "hosted") fail(422, `@${agent.handle} is not a hosted agent; its owner runs it with their own login`);
      const input = body as { provider: AgentProvider; model: string; api_key: string; base_url?: string | null };
      if (!input.api_key.trim() || /\s/.test(input.api_key.trim())) fail(422, "api_key: paste the key alone");
      if (input.provider === "openai_compatible" && !input.base_url) fail(422, "base_url: an OpenAI-compatible provider needs its URL (…/v1)");
      agent.key = { provider: input.provider, model: input.model.trim(), base_url: input.provider === "openai_compatible" ? (input.base_url ?? null) : null, created_at: now(), last_used_at: null };
      agent.model_label = agent.key.model;
      hostedStatus(agent);
      return agent;
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/key$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (!agent.key) notFound("key");
      agent.key = null;
      hostedStatus(agent);
    },
  ],
  [
    "GET",
    /^\/api\/projects\/([^/]+)\/mentions$/,
    (m, q) => {
      const slug = project(m[1]!).slug;
      const handle = q.get("agent");
      if (handle) agentOf(slug, handle);
      const own = new Set(fx.agents.filter((a) => a.project === slug).map((a) => a.handle));
      return page(
        fx.mentions.filter((r) => own.has(r.agent) && (!handle || r.agent === handle.replace(/^@/, "")) && matches(r.status, q.get("status"))),
        q,
      );
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/mentionables$/, (m) => ({ items: fx.mentionables(project(m[1]!).slug) })],
  ["GET", /^\/api\/projects\/([^/]+)\/members$/, (m) => ({ items: fx.members[project(m[1]!).slug] ?? [], invites: (fx.invites[project(m[1]!).slug] ?? []).filter((i) => !i.accepted_at) })],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/invites$/,
    (m, _q, body) => {
      const slug = project(m[1]!).slug;
      const { github_login, role } = body as { github_login: string; role: Role };
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(github_login)) fail(422, "not a GitHub login");
      const list = (fx.invites[slug] ??= []);
      const existing = list.find((i) => i.github_login.toLowerCase() === github_login.toLowerCase() && !i.accepted_at);
      if (existing) {
        existing.role = role;
        return existing;
      }
      const invite = { id: nextInviteId++, github_login, role, invited_by: fx.ME.login, created_at: now(), accepted_at: null };
      list.unshift(invite);
      return invite;
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/invites\/(\d+)$/,
    (m) => {
      const list = fx.invites[project(m[1]!).slug] ?? [];
      const i = list.findIndex((x) => x.id === Number(m[2]));
      if (i < 0) notFound("invite");
      list.splice(i, 1);
    },
  ],
  [
    "PATCH",
    /^\/api\/projects\/([^/]+)\/members\/(\d+)$/,
    (m, _q, body) => {
      const row = member(project(m[1]!).slug, m[2]!);
      if (row.user.id === fx.ME.id) fail(400, "you cannot change your own role");
      row.role = (body as { role: Role }).role;
      return row;
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/members\/(\d+)$/,
    (m) => {
      const slug = project(m[1]!).slug;
      const row = member(slug, m[2]!);
      if (row.source === "repo") fail(409, `${row.user.login} can read a linked repository; unlink it or change their GitHub access instead`);
      fx.members[slug] = fx.members[slug]!.filter((x) => x !== row);
    },
  ],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/repos$/,
    (m, _q, body) => {
      const row = project(m[1]!);
      const [repo] = checkRepos([(body as { full_name: string }).full_name], row.slug);
      if (row.repos.some((r) => r.full_name.toLowerCase() === repo!.toLowerCase())) fail(409, `${repo} is linked already`);
      row.repos.push({ full_name: repo!, default_branch: "main", active: true, app_installed: false, added_at: now() });
      return { items: row.repos };
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/repos$/,
    (m, _q, body) => {
      const row = project(m[1]!);
      const name = (body as { full_name: string }).full_name.toLowerCase();
      if (!row.repos.some((r) => r.full_name.toLowerCase() === name)) notFound("repo link");
      row.repos = row.repos.filter((r) => r.full_name.toLowerCase() !== name);
      return { items: row.repos };
    },
  ],

  ["GET", /^\/api\/project-requests$/, (_, q) => page(fx.requests.filter((r) => matches(r.status, q.get("status") as RequestStatus | null)), q, 100)],
  [
    "POST",
    /^\/api\/project-requests$/,
    (_, _q, body) => {
      const req = body as ProjectCreate & { reason: string };
      const slug = req.slug.trim();
      checkSlug(slug);
      if (fx.requests.some((r) => r.slug === slug && r.status === "pending")) fail(409, `a request for the project slug ${slug} is waiting already`);
      const waiting = fx.requests.filter((r) => r.requested_by.id === fx.ME.id && r.status === "pending").length;
      if (waiting >= 3) fail(429, `you have ${waiting} project requests waiting for a site admin; wait for a decision first`);
      const row = {
        id: nextRequestId++,
        slug,
        name: req.name.trim(),
        description: (req.description ?? "").trim(),
        repos: checkRepos(req.repos),
        reason: (req.reason ?? "").trim(),
        status: "pending" as const,
        requested_by: fx.ME,
        decided_by: null,
        decided_at: null,
        note: null,
        project: null,
        installation_id: null,
        created_at: now(),
      };
      fx.requests.unshift(row);
      return row;
    },
  ],
  [
    "POST",
    /^\/api\/project-requests\/(\d+)\/approve$/,
    (m, _q, body) => {
      const row = pendingRequest(m[1]!);
      const override = (body ?? {}) as { slug?: string; name?: string; quota_bytes?: number | null };
      const created = createProject({ slug: override.slug ?? row.slug, name: override.name ?? row.name, description: row.description, repos: row.repos, quota_bytes: override.quota_bytes }, row.requested_by);
      Object.assign(row, { status: "approved", decided_by: fx.ME, decided_at: now(), project: created.slug, slug: created.slug });
      const user = fx.adminUsers.find((u) => u.id === row.requested_by.id);
      user?.projects?.push({ slug: created.slug, role: "admin", source: "invite" });
      return fx.projectDetail(created);
    },
  ],
  [
    "POST",
    /^\/api\/project-requests\/(\d+)\/decline$/,
    (m, _q, body) => {
      const row = pendingRequest(m[1]!);
      const note = (body as { note?: string } | undefined)?.note?.trim();
      Object.assign(row, { status: "declined", decided_by: fx.ME, decided_at: now(), note: note || null });
      return row;
    },
  ],

  ["GET", /^\/api\/prs$/, (_, q) => ({ items: fx.prs.filter((p) => matches(p.project, q.get("project"))) })],
  ["GET", /^\/api\/commits$/, (_, q) => page(fx.commits.filter((c) => matches(c.project, q.get("project")) && matches(c.pr, q.get("pr")) && matches(c.branch, q.get("branch"))), q)],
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
      const projectSlug = fx.runs.find((r) => r.slug === run_slug)?.project;
      const mentions = findMentions(projectSlug, text);
      const woken = mentions.flatMap((ref) => fx.agents.filter((a) => ref.kind === "agent" && a.project === projectSlug && a.handle === ref.handle));
      const off = woken.find((a) => a.disabled_at);
      if (off) fail(422, `@${off.handle} is disabled and cannot be mentioned; ask its owner or a project admin`);
      const comment: Comment = { id: nextCommentId++, author: { kind: "user", login: fx.ME.login, avatar_url: null }, project: projectSlug, target_type, target_id, run_slug, body: text, created_at: now(), edited_at: null, mentions, mention_states: [] };
      for (const agent of new Set(woken)) {
        const state: MentionState = { id: nextMentionId++, handle: agent.handle, display_name: agent.display_name, status: "pending", progress: null, progress_at: null, note: null, answer_id: null, created_at: now() };
        comment.mention_states!.push(state);
        const url = `http://localhost:8000/${target_type === "run" ? `runs/${target_id}` : `samples/${target_id.split(":")[0]}`}`;
        fx.mentions.unshift({ id: state.id, agent: agent.handle, status: state.status, depth: 0, attempts: 0, note: null, progress: null, created_at: state.created_at, delivered_at: null, answer_id: null, comment: { id: comment.id, author: comment.author, body: text.slice(0, 300), deleted: false }, thread: { target_type, target_id, url } });
        simulateAgent(comment, state);
      }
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
      // the mention history keeps the row, never the deleted text
      for (const row of fx.mentions) if (row.comment.id === Number(m[1])) row.comment = { ...row.comment, body: null, deleted: true };
    },
  ],
  ["GET", /^\/api\/tokens$/, () => ({ items: fx.tokens.filter((t) => !t.revoked_at) })],
  [
    "POST",
    /^\/api\/tokens$/,
    (_, _q, body) => {
      const { name, scope, project: bound } = body as { name: string; scope: "full" | "upload"; project?: string };
      if (bound) project(bound);
      if (scope === "upload" && !bound && fx.liveProjects().length > 1) fail(422, "an upload token needs a project");
      const prefix = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
      const row = { id: nextTokenId++, name, scope, project: bound ?? (scope === "upload" ? (fx.liveProjects()[0]?.slug ?? null) : null), prefix, created_at: now(), last_used_at: null, revoked_at: null };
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
  ["GET", /^\/api\/oauth\/grants$/, () => ({ items: fx.grants })],
  [
    "DELETE",
    /^\/api\/oauth\/grants\/(\d+)$/,
    (m) => {
      const i = fx.grants.findIndex((g) => g.id === Number(m[1]));
      if (i < 0) notFound("connected app");
      fx.grants.splice(i, 1);
    },
  ],
  ["GET", /^\/api\/oauth\/consent$/, (_, q) => (q.get("request") === "expired" ? fail(400, "this authorization request expired; start again") : fx.consentDetails())],
  // A real answer sends the browser to the app (its redirect URI with a code); the mock stays in the app.
  ["POST", /^\/api\/oauth\/consent$/, (_, _q, body) => ({ redirect: (body as { approve: boolean }).approve ? "/settings/connected-apps" : "/" })],
  ["GET", /^\/api\/admin\/stats$/, () => fx.adminStats()],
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
