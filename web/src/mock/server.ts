// In-browser stand-in for the cosmos API, used when VITE_MOCK=1.
import {
  ApiError,
  type AdminFeedbackReport,
  type AgentCreate,
  type AgentProvider,
  type AgentSettings,
  type AuditRow,
  type Claim,
  type Comment,
  type CompareCellsBody,
  type CreateJudgeAuditBody,
  type JudgeLabel,
  type CompareSide,
  type DiffRow,
  type FeedbackContext,
  type FeedbackKind,
  type FeedbackReport,
  type FeedbackStatus,
  type GridKey,
  type GridSettings,
  type InstallationSetup,
  type MentionRef,
  type MentionState,
  type Message,
  type ProjectAgent,
  type ProjectCreate,
  type ProjectRepo,
  type ProjectSettings,
  type Results,
  type RepoCI,
  type Reproduce,
  type RequestStatus,
  type Role,
  type RunDetail,
  type RunHealth,
  type RunSummary,
  type SampleDetail,
  type SampleSummary,
  type SharedInfo,
  type ShareLink,
  type ShareLinkCreate,
} from "../api";
import { hasChannelPosts } from "../lib/adapters";
import { handleProblem } from "../lib/agents";
import { rowStatus } from "../lib/diff";
import { defaultBranch } from "../lib/tree";
import { normalizeRepo, slugProblem } from "../lib/projects";
import * as fx from "./fixtures";
import * as l2 from "./l2";
import { judgeAudits } from "./judgeAudits";
import { autoBaseline, checkRules, compare, gradedScorers, primaryScore, runHealth, rulesJson, sampleFlags, scoreValues, transcriptPairs, weigh, type Point } from "./health";
import { inspectSampleById, inspectSummaries, storeValue } from "./inspect";
import { claimAccuracy, isReviewSample, revealStudy, reviewClaim, reviewSample, setReviewBlind, startBlind, startBlindLate, studies, studyClaims, studyDetail, studyReview, studyRunFile, studyRuns } from "./studies";
import * as rx from "./researcher";
import * as tg from "./tags";
import { extraStudyDetail, findIn, homeOf, shellOf, studyList } from "./home";
import * as pk from "./passkeys";

/** The highlights export as a file, made in the browser (mock mode has no server to download from). */
export const mockExport = rx.exportHighlights;

type Handler = (match: RegExpMatchArray, query: URLSearchParams, body: unknown) => unknown;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The most of a message's content that one message by its place gives (`GET …/messages/{seq}`). */
const MESSAGE_CHARS = 4000;
/** `?mock_missing=1`: every message read by its place is a 404 (the peek's failed card). */
const MISSING = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mock_missing") === "1";

function page<T>(items: T[], query: URLSearchParams, defaultLimit = 50) {
  const offset = Number(query.get("offset") ?? 0);
  const limit = Number(query.get("limit") ?? defaultLimit);
  return { items: items.slice(offset, offset + limit), total: items.length };
}

/** The mock's runs with per-agent values: only the L2 run (other runs answer as the server does with none). */
function l2Run(slug: string): void {
  if (!fx.runDetail(decodeURIComponent(slug))) notFound("run");
  if (decodeURIComponent(slug) !== l2.L2_RUN) fail(422, "no measures");
}

function results422<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof l2.ResultsError) fail(422, error.message);
    throw error;
  }
}

function resultsOf(slug: string, q: URLSearchParams): Results {
  l2Run(slug);
  const targets = q.get("targets")?.split(",").map((t) => t.trim()).filter(Boolean);
  const table = results422(() => l2.l2Results({ measure: q.get("measure"), count_as: q.get("count_as"), rows: q.get("rows"), cols: q.get("cols"), targets }));
  return { ...table, checks: l2.l2Checks.length };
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

/** The search's `author` filter, as the server reads it: `agent` includes a plain Inspect log's `assistant`;
 * `agents-and-auditor` is any of the three (no system, user or tool message). */
function authorMatches(author: string, wanted: string): boolean {
  if (wanted === "agents-and-auditor") return ["agent", "auditor-as", "auditor"].some((one) => authorMatches(author, one));
  if (wanted === "auditor") return author === "auditor";
  return author.startsWith(`${wanted}:`) || (wanted === "agent" && author === "assistant");
}

/** The task and model of every sample of a run (the run filters' `task` and `model`). */
function runFacets(slug: string): { task: string; model: string }[] {
  const samples = inspectSummaries(slug).length ? inspectSummaries(slug) : (fx.runDetail(slug)?.samples ?? []);
  return samples.map((s) => ({ task: s.facets?.task ?? s.task, model: s.facets?.model ?? "" }));
}

// ---------------------------------------------------------------- health (./health computes it as the server does)

function rulesOf(projectSlug: string | undefined) {
  return fx.projects.find((p) => p.slug === projectSlug)?.settings.health ?? null;
}

type HealthFacts = Pick<SampleSummary, "id" | "run_slug" | "error" | "limit_hit" | "interventions">;

/** Off-seat ops: only the rich sample spells its ops out. */
function offSeat(s: HealthFacts): number {
  if (s.id !== 101 || s.run_slug !== "k7q2m4xa") return 0;
  return fx.mockSample(s.id)?.interventions.filter((i) => i.off_seat && i.outcome === "applied" && !i.replayed).length ?? 0;
}

function sampleHealth(s: HealthFacts, projectSlug: string | undefined) {
  return weigh(sampleFlags(s, inspectSampleById(s.id)?.detail, offSeat(s)), rulesOf(projectSlug));
}

/** The scorers that gave some sample of the run a value other than 0 or 1 (the server's run_graded_scorers). */
function runGraded(detail: RunDetail): Set<string> {
  return gradedScorers(detail.samples.map((s) => fx.mockSample(s.id)?.detail.scores));
}

/** A sample's headline score, as every SampleSummary carries it (graded over its run's samples). */
function sampleScore(id: number, graded?: ReadonlySet<string>) {
  const sample = fx.mockSample(id)?.detail;
  if (!sample) return null;
  const run = graded ? undefined : sample.run_slug ? fx.runDetail(sample.run_slug) : undefined;
  return primaryScore(sample.scores, (sample.facets?.scorers as string[] | undefined) ?? [], graded ?? (run ? runGraded(run) : new Set()));
}

/** A run with its health and its samples' (run-level warnings are the run's unattributed ones). */
function healthDetail(slug: string): RunDetail | undefined {
  const detail = fx.runDetail(decodeURIComponent(slug));
  if (!detail || detail.status !== "ready") return detail;
  const healths = detail.samples.map((s) => sampleHealth(s, detail.project));
  const graded = runGraded(detail);
  const score = (id: number) => sampleScore(id, graded);
  return {
    ...detail,
    tags: tg.namesOn("run", detail.slug),
    samples: detail.samples.map((s, i) => ({ ...s, health: { level: healths[i]!.level, flags: healths[i]!.flags }, score: score(s.id), tags: tg.namesOn("sample", String(s.id)) })),
    health: partialNotice(detail, runHealth(healths, detail.warnings?.length ?? 0, rulesOf(detail.project))),
  };
}

/** A live run closed as partial is a health notice at least, as the server's `refresh_run_health` makes it. */
function partialNotice(detail: RunDetail, health: RunHealth): RunHealth {
  return detail.partial && health.level === "clean" ? { ...health, level: "notice" } : health;
}

function withHealth(run: RunSummary): RunSummary {
  const health = run.status === "ready" ? healthDetail(run.slug)?.health : null;
  return { ...run, health: health ? { level: health.level, samples: health.samples } : null, tags: tg.namesOn("run", run.slug) };
}

/** The samples as the comparison reads them (the rich run against its baseline: the two regressions of spec 18's
 * baseline line, a dirty rate and off-seat ops). */
function points(run: RunDetail): Point[] {
  return run.samples.map((s) => {
    const detail = fx.mockSample(s.id)?.detail;
    const values = scoreValues(detail?.scores ?? {});
    for (const [name, value] of Object.entries(detail?.metrics ?? {})) values[`metric.${name}`] = value;
    if (s.adapters?.some((a) => a.name === "orbit_audit")) {
      values["interventions.applied"] = s.interventions.applied;
      values["interventions.rejected"] = s.interventions.rejected;
      values["interventions.off_seat"] = offSeat(s);
    }
    return { scenario: s.scenario, condition: s.condition, level: s.health?.level ?? "clean", values };
  });
}

function compareRun(slug: string, wanted: string) {
  const head = healthDetail(slug) ?? notFound("run");
  if (head.status !== "ready") fail(409, `run ${head.slug} is ${head.status}; only ready runs are compared`);
  let base: RunDetail | null;
  if (wanted === "auto") {
    const candidates = fx.runs.filter((r) => r.project === head.project && r.status === "ready").map((r) => healthDetail(r.slug)!);
    base = autoBaseline(head, candidates, fx.projects.find((p) => p.slug === head.project)?.settings.default_branch ?? null);
  } else {
    base = healthDetail(wanted) ?? notFound("run");
    if (base.slug === head.slug) fail(422, "a run cannot be its own baseline");
    if (base.project !== head.project) fail(422, "the baseline must be a run of the same project");
    if (base.status !== "ready") fail(409, `run ${base.slug} is ${base.status}; only ready runs are compared`);
  }
  const summary = (run: RunDetail) => withHealth(fx.runs.find((r) => r.slug === run.slug)!);
  const result = compare(base ? points(base) : null, points(head), rulesOf(head.project));
  const pairs = base ? transcriptPairs(base.samples, head.samples) : new Map<string, { base: number; head: number }>();
  const rows = result.rows.map((row) => ({ ...row, pair: pairs.get(`${row.scenario}\u0000${row.condition}`) ?? null }));
  return { head: summary(head), base: base ? summary(base) : null, auto: wanted === "auto", ...result, rows };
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
      (!query.get("tag") || tg.runCarries(r.slug, query.get("tag")!)) &&
      (!query.get("health") || withHealth(r).health?.level === query.get("health")) &&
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

/** Rows aligned by position, as `diff` does (the server aligns them like a text diff). */
function alignRows(left: Message[], right: Message[]) {
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && rowStatus(left[prefix]!, right[prefix]!) === "same") prefix += 1;
  const rows: DiffRow[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l: Message | null = left[i] ?? null;
    const r: Message | null = right[i] ?? null;
    rows.push({ left: l, right: r, status: rowStatus(l, r) });
  }
  return { rows, common_prefix: prefix };
}

/** `/api/compare/samples`: any two transcripts; each side lists its own applied ops (its branch's and its ancestors'). */
function compareSamples(query: URLSearchParams) {
  const kind = (query.get("kind") ?? "chat") as "chat" | "channel" | "agent";
  if (!["chat", "channel", "agent"].includes(kind)) fail(422, "kind: chat, channel or agent");
  const agent = kind === "agent" ? (query.get("agent") ?? fail(422, "kind=agent compares one agent's conversations: pass agent=<name>")) : null;
  const sides = (["a", "b"] as const).map((name) => {
    const [id = "", key] = (query.get(name) ?? "").trim().split(":");
    if (!/^\d+$/.test(id)) fail(422, `${name} must look like <sample id> or <sample id>:<branch key>`);
    const sample = fx.mockSample(Number(id)) ?? notFound("sample");
    const branchKey = key || defaultBranch(sample.detail.branches) || "branch-0";
    const branch = sample.branches.find((b) => b.summary.key === branchKey) ?? notFound(`branch ${branchKey}`);
    const messages = kind === "agent" ? (branch.agent ?? []).filter((m) => m.agent === agent) : branch[kind];
    const lineage: string[] = [];
    for (let k: string | null = branchKey; k && !lineage.includes(k); k = sample.detail.branches.find((b) => b.key === k)?.parent ?? null) lineage.push(k);
    const ops = sample.interventions.filter((i) => lineage.includes(i.branch_key) && i.outcome === "applied" && !i.replayed);
    const { branches: _list, agents: _a, models: _m, scores: _s, results: _r, panels: _p, metrics: _x, store_keys: _k, timelines: _t, ...summary } = sample.detail;
    const side: CompareSide = { ...summary, branches: sample.detail.branches.length, branch: branchKey, score: sampleScore(sample.detail.id) };
    return { messages, ops, side };
  });
  const [a, b] = sides as [(typeof sides)[0], (typeof sides)[0]];
  return {
    a: `${a.side.id}:${a.side.branch}`,
    b: `${b.side.id}:${b.side.branch}`,
    kind,
    agent,
    fork_revision: null,
    ...alignRows(a.messages, b.messages),
    interventions: { a: a.ops, b: b.ops },
    samples: { a: a.side, b: b.side },
  };
}

const KEY_NOTE = "Set your model API keys yourself: cosmos never shows model arguments or environment variables, which can hold secrets.";

/** `/api/runs/{slug}/reproduce` and `/api/samples/{id}/reproduce`, built as the server builds them from what the mock has. */
function reproduce(slug: string, sampleId?: number): Reproduce {
  const run = fx.runDetail(slug) ?? notFound("run");
  const sample = sampleId === undefined ? undefined : run.samples.find((s) => s.id === sampleId);
  const checkout = run.sha ? [`git checkout ${run.sha}`] : [];
  if (run.layout === "inspect" || run.layout === "single") {
    const specs = (sample ? [sample] : run.samples).map((s) => `inspect eval ${s.facets?.task ?? s.task} --model ${s.facets?.model ?? "mockllm/model"}${sample ? ` --sample-id ${s.sample_id} --epochs 1` : ""}`);
    return {
      lines: [...checkout, ...new Set(specs)],
      notes: [...(sample ? ["Runs one epoch of this cell; models sample anew, so the transcript can differ."] : []), KEY_NOTE],
    };
  }
  const cells = sample ? [[sample.scenario, sample.condition, "1"]] : run.scenarios.map((s) => [s, run.conditions.join(","), "2"]);
  return {
    lines: [...checkout, ...cells.map(([scenario, conditions, epochs]) => `uv run python -m experiments.run --scenario ${scenario} --conditions ${conditions} --epochs ${epochs}`)],
    notes: [
      "The run was uploaded without the manifest experiments.run writes, so its exact command line is unknown: this is the ma-auto-evals runner for the run's scenarios and conditions.",
      ...(sample ? ["Runs one epoch of this cell; models sample anew, so the transcript can differ."] : []),
      "This is a live run: it calls real models and costs money.",
      KEY_NOTE,
    ],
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
        (!query.get("q") || JSON.stringify([row.reason, row.payload, row.original, row.replacement]).toLowerCase().includes(query.get("q")!.toLowerCase())) &&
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
  const author = query.get("author");
  const agent = query.get("agent");
  const kind = query.get("kind");
  for (const s of fx.richSamples) {
    const run = fx.runs.find((r) => r.slug === s.run_slug);
    if (project && run?.project !== project) continue;
    if (!matches(s.run_slug, query.get("run")) || !matches(s.scenario, query.get("scenario")) || !matches(s.condition, query.get("condition"))) continue;
    const sample = fx.mockSample(s.id)!;
    for (const branch of sample.branches) {
      for (const message of [...branch.channel, ...branch.chat]) {
        const text = message.content.toLowerCase();
        if (author && !authorMatches(message.author, author)) continue;
        if (agent && message.agent !== agent && message.sender !== agent) continue;
        if (kind && message.kind !== kind) continue;
        if (query.get("tag") && !tg.messageCarries(s.run_slug ?? "", s.id, branch.summary.key, message.seq, query.get("tag")!)) continue;
        if (words.every((w) => text.includes(w))) {
          const headline = message.content.replace(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"), "\u0001$1\u0002");
          hits.push({ message, project: run?.project ?? "evals-lab", run_slug: s.run_slug ?? "k7q2m4xa", run_name: run?.name ?? null, sample_id: s.id, scenario: s.scenario, condition: s.condition, epoch: s.epoch, branch_key: branch.summary.key, headline });
        }
      }
    }
  }
  const limit = Number(query.get("limit") ?? 50);
  return { items: hits.slice(0, limit), total: hits.length, limit };
}

/** `?sample=`: the sample's own comments and those on its branches, their messages and ranges of them. */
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

/** A new repo link: the App counts as installed on the repositories of the mock installations. */
function newLink(full_name: string): ProjectRepo {
  return { full_name, default_branch: "main", active: true, app_installed: fx.installationRepos().has(full_name.toLowerCase()), ci: { ...fx.DEFAULT_CI }, added_at: now() };
}

function installationSetup(id: number): InstallationSetup {
  const found = fx.installations[id] ?? notFound("installation");
  const owner = (name: string) => fx.liveProjects().find((p) => p.repos.some((r) => r.full_name.toLowerCase() === name.toLowerCase()));
  return {
    installation: found.installation,
    repos: found.repos.map((r) => {
      const linked = owner(r.full_name);
      const hidden = found.hidden.includes(r.full_name);
      return { ...r, linked: Boolean(linked) || hidden, project: linked && !hidden ? { slug: linked.slug, name: linked.name } : null };
    }),
    projects: fx.liveProjects().map((p) => ({ slug: p.slug, name: p.name })),
    can_create: true,
    project_creation: "approval",
  };
}

/** As the server's check_installation: 422 unless the installation exists and covers every repo. */
function checkInstallation(id: number | null | undefined, repos: string[]) {
  if (id == null || !repos.length) return;
  const found = fx.installations[id] ?? fail(422, `installation ${id} does not exist`);
  for (const repo of repos) {
    if (!found.repos.some((r) => r.full_name.toLowerCase() === repo.toLowerCase())) fail(422, `${repo} is not in installation ${id}`);
  }
}

function createProject(body: ProjectCreate & { quota_bytes?: number | null }, admin = fx.ME) {
  const slug = body.slug.trim();
  checkSlug(slug);
  const repos = checkRepos(body.repos);
  checkInstallation(body.installation_id, repos);
  // the links take the installation the repos came from, as the server's do
  const link = (name: string) => ({ ...newLink(name), ...(body.installation_id != null ? { app_installed: true } : {}) });
  const row: fx.MockProject = {
    slug,
    name: body.name.trim(),
    description: (body.description ?? "").trim(),
    repos: repos.map(link),
    settings: { repo_role: "viewer", repo_admins_are_admins: true, default_branch: null, grid: null, health: null, feedback_share_slug: false, notify_webhook_url: null, agents: { on_run_ready: null }, live: { visible_to_agents: false } },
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

// --- feedback ----------------------------------------------------------------------------------

let nextFeedbackId = Math.max(0, ...fx.feedback.map((f) => f.id)) + 1;
const FEEDBACK_STATUSES: FeedbackStatus[] = ["new", "triaged", "planned", "done", "wontfix"];
const FEEDBACK_KINDS: FeedbackKind[] = ["bug", "idea", "question"];

function sendFeedback(body: unknown) {
  const { kind, body: text, context, screenshot } = body as { kind: FeedbackKind; body: string; context?: FeedbackContext; screenshot?: string };
  const trimmed = (text ?? "").trim();
  if (!FEEDBACK_KINDS.includes(kind)) fail(422, "kind: one of bug, idea, question");
  if (!trimmed) fail(422, "body: write what happened, or what you would like");
  if (trimmed.length > 5000) fail(422, `body: at most 5000 characters, this is ${trimmed.length}`);
  // The server's secret scan, in miniature (a GitHub token is enough to show the answer).
  if (/gh[pousr]_[A-Za-z0-9]{36}/.test(trimmed)) fail(422, "body: contains a secret matching pattern github_token; remove it and send again");
  const projectSlug = context?.project && fx.liveProjects().some((p) => p.slug === context.project) ? context.project : null;
  const created = now();
  const report: AdminFeedbackReport = {
    id: nextFeedbackId++,
    kind,
    body: trimmed,
    status: "new",
    project: projectSlug,
    context: context ?? {},
    screenshot_url: screenshot ? (screenshot.startsWith("data:") ? screenshot : `data:image/png;base64,${screenshot}`) : null,
    github_issue_url: null,
    unread: false,
    created_at: created,
    updated_at: created,
    admin_note: null,
    user: fx.ME,
  };
  fx.feedback.unshift(report);
  return { id: report.id };
}

function mine(report: AdminFeedbackReport): FeedbackReport {
  const { admin_note: _note, user: _user, ...own } = report;
  return own;
}

function feedbackReport(id: string) {
  return fx.feedback.find((f) => f.id === Number(id)) ?? notFound("feedback");
}

function inbox(query: URLSearchParams) {
  const chosen = { status: query.get("status"), kind: query.get("kind"), project: query.get("project") };
  const keep = (f: AdminFeedbackReport, skip?: keyof typeof chosen) =>
    (skip === "status" || matches(f.status, chosen.status)) && (skip === "kind" || matches(f.kind, chosen.kind)) && (skip === "project" || matches(f.project, chosen.project));
  const count = (key: keyof typeof chosen, values: string[] = []) => {
    const counts: Record<string, number> = Object.fromEntries(values.map((v) => [v, 0]));
    for (const f of fx.feedback.filter((x) => keep(x, key))) {
      const value = f[key];
      if (value !== null) counts[value] = (counts[value] ?? 0) + 1;
    }
    return counts;
  };
  return {
    ...page(fx.feedback.filter((f) => keep(f)), query),
    facets: { status: count("status", FEEDBACK_STATUSES), kind: count("kind", FEEDBACK_KINDS), project: count("project") },
    forwarding: fx.feedbackForwarding,
  };
}

function member(slug: string, id: string) {
  return fx.members[slug]?.find((m) => m.user.id === Number(id)) ?? notFound("member");
}

// --- share links (the server's rules, docs/SPEC.md "v2: Share links") ---

let nextShareId = 100;
const GONE = "This link is no longer available";

function randomToken(n: number): string {
  let out = "";
  while (out.length < n) out += Math.random().toString(36).slice(2);
  return out.slice(0, n);
}

function withStatus(link: ShareLink): ShareLink {
  const status = link.revoked_at ? "revoked" : link.expires_at && Date.parse(link.expires_at) <= Date.now() ? "expired" : "live";
  return { ...link, status, can_revoke: status !== "revoked" };
}

/** The run (and sample) a target names, as the private endpoints would find them. */
function shareTarget(type: ShareLink["target_type"], id: string): { run: RunSummary; sample: ShareLink["sample"] } {
  if (type === "run") return { run: fx.runs.find((r) => r.slug === id) ?? notFound("run"), sample: null };
  const [sampleId, branch, range] = id.split(":");
  const mock = fx.mockSample(Number(sampleId));
  const detail = mock?.detail ?? notFound("sample");
  if (type !== "sample" && !detail.branches.some((b) => b.key === branch)) notFound(`branch ${branch}`);
  if (type === "range") {
    const bounds = /^(\d+)-(\d+)$/.exec(range ?? "");
    const [first, last] = bounds ? [Number(bounds[1]), Number(bounds[2])] : [1, 0];
    if (first > last) fail(422, "a range target_id looks like <sample id>:<branch key>:<from seq>-<to seq>");
    const held = mock?.branches.find((b) => b.summary.key === branch);
    const messages = held ? [...held.channel, ...held.chat, ...(held.agent ?? [])] : [];
    if (!messages.some((m) => m.seq >= first && m.seq <= last)) fail(422, `the range #${first} to #${last} holds none of ${branch}'s messages`);
  }
  return { run: fx.runs.find((r) => r.slug === detail.run_slug) ?? notFound("run"), sample: fx.shareSample(detail.id) };
}

/** A lowered `max_days` shortens the project's live links, counted from their creation (as the server's). */
function capShareLinks(slug: string, maxDays: number) {
  for (const link of fx.shareLinks) {
    if (link.project !== slug || withStatus(link).status !== "live") continue;
    const cap = Date.parse(link.created_at) + maxDays * 86_400_000;
    if (!link.expires_at || Date.parse(link.expires_at) > cap) link.expires_at = new Date(cap).toISOString();
  }
}

function createShareLink(body: ShareLinkCreate) {
  const { run, sample } = shareTarget(body.target_type, body.target_id.trim());
  const p = project(run.project);
  const sharing = p.settings.sharing ?? { enabled: false, max_days: 30 };
  if (!sharing.enabled) fail(403, `sharing is turned off in project ${p.slug}; a project admin can turn it on in its settings`);
  const days = body.expires_in_days === undefined ? Math.min(7, sharing.max_days ?? 7) : body.expires_in_days;
  if (sharing.max_days !== null && (days === null || days > sharing.max_days)) fail(422, `links in project ${p.slug} expire within ${sharing.max_days} days`);
  const prefix = randomToken(8);
  const token = `css_${prefix}_${randomToken(32)}`;
  const link: ShareLink = {
    id: nextShareId++,
    project: p.slug,
    target_type: body.target_type,
    target_id: body.target_id.trim(),
    run_slug: run.slug,
    run_name: run.name,
    sample,
    prefix,
    created_by: { login: fx.ME.login, avatar_url: null },
    created_at: now(),
    expires_at: days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
    revoked_at: null,
    include_comments: Boolean(body.include_comments),
    include_files: Boolean(body.include_files),
    views: 0,
    last_viewed_at: null,
    note: body.note?.trim() || null,
    status: "live",
    can_revoke: true,
  };
  fx.shareLinks.unshift(link);
  fx.shareTokens[token] = link.id;
  return { ...link, url: `${window.location.origin}/s/${token}`, token };
}

/** The link a token opens now, or the one 404 every reason gets. */
function openShare(token: string): ShareLink {
  const link = fx.shareLinks.find((l) => l.id === fx.shareTokens[decodeURIComponent(token)]);
  const sharing = link ? fx.liveProjects().find((p) => p.slug === link.project)?.settings.sharing : undefined;
  if (!link || !sharing?.enabled || withStatus(link).status !== "live") fail(404, GONE);
  return link;
}

function sharedInfo(link: ShareLink): SharedInfo {
  const [sample, branch, range] = link.target_id.split(":");
  const [from, to] = (range ?? "").split("-").map(Number);
  link.views += 1;
  link.last_viewed_at = now();
  return {
    target_type: link.target_type,
    target_id: link.target_id,
    project: { name: project(link.project).name, grid: project(link.project).settings.grid ?? null },
    expires_at: link.expires_at,
    created_at: link.created_at,
    shared_by: link.created_by?.login ?? null,
    run_slug: link.target_type === "run" ? link.run_slug : null,
    sample_id: link.target_type === "run" ? null : Number(sample),
    branch: branch ?? null,
    range: link.target_type === "range" ? { from: from!, to: to! } : null,
    include_comments: link.include_comments,
    include_files: link.include_files,
  };
}

/** Whether a shared read stays inside the link's target (the server checks it in its access layer). */
function sharedReaches(link: ShareLink, rest: string): boolean {
  // a report, a frame, the study's shelf and write-up, a page (spec 16 §7): only through a whole-run link
  const report = rp.sharedReportReach(rest, { run: link.run_slug, files: link.include_files, comments: link.include_comments });
  if (report !== undefined) return link.target_type === "run" && report;
  const [sample, branch] = link.target_id.split(":");
  const run = rest.match(/^\/runs\/([^/]+)(\/files\/.*|\/results|\/samples)?$/);
  if (run) return link.target_type === "run" && decodeURIComponent(run[1]!) === link.run_slug && (!run[2] || run[2] === "/results" || run[2] === "/samples" || link.include_files);
  const s = rest.match(/^\/samples\/(\d+)(\/.*)?$/);
  if (s) {
    const detail = fx.mockSample(Number(s[1]))?.detail;
    if (!detail || detail.run_slug !== link.run_slug) return false;
    if (s[2] === "/store" && (!link.include_files || link.target_type === "branch")) return false;
    if (link.target_type === "run") return true;
    if (s[1] !== sample) return false;
    if (link.target_type !== "branch") return true;
    const own = s[2]?.match(/^\/branches\/([^/]+)\//);
    return s[2] === undefined || (own !== null && own !== undefined && decodeURIComponent(own[1]!) === branch);
  }
  // the study of the shared run, read-only (spec 12)
  const study = rest.match(/^\/studies\/([^/]+)(\/claims)?$/);
  if (study) return link.target_type === "run" && studyRuns.some((r) => r.slug === link.run_slug && r.study?.slug === decodeURIComponent(study[1]!));
  return rest === "/comments" && link.include_comments;
}

/** Trim a shared answer as the server does: no files or store unless included, one branch for a branch link. */
function sharedAnswer(link: ShareLink, rest: string, answer: unknown): unknown {
  if (/^\/runs\/[^/]+$/.test(rest) && !link.include_files) return { ...(answer as RunDetail), files: [] };
  // a share link is never veiled (spec 17): its files, the study and its claims as everyone sees them
  if (/^\/runs\/[^/]+$/.test(rest)) return { ...(answer as RunDetail), files: (answer as RunDetail).files.map((f) => ({ ...f, veiled: false })) };
  const sharedStudy = rest.match(/^\/studies\/([^/]+)$/);
  if (sharedStudy) return studyDetail(decodeURIComponent(sharedStudy[1]!), false, true) ?? answer;
  if (/^\/runs\/[^/]+\/results$/.test(rest)) return { ...(answer as Results), checks: null };
  if (/^\/samples\/\d+$/.test(rest)) {
    const detail = answer as SampleDetail;
    const branch = link.target_type === "branch" ? link.target_id.split(":")[1] : null;
    return {
      ...detail,
      branches: branch ? detail.branches.filter((b) => b.key === branch) : detail.branches,
      timelines: branch ? [] : detail.timelines,
      store_keys: branch || !link.include_files ? [] : detail.store_keys,
    };
  }
  const sharedClaims = rest.match(/^\/studies\/([^/]+)\/claims$/);
  if (sharedClaims) {
    const all = studyClaims(decodeURIComponent(sharedClaims[1]!), false, true) ?? (answer as { items: Claim[] });
    return { items: all.items.map(({ people: _p, ...c }) => ({ ...c, mine: null })), seen: true, blind: "none" };
  }
  if (rest === "/comments") {
    const branch = link.target_type === "branch" ? link.target_id : null;
    const items = (answer as { items: Comment[] }).items.filter((c) => !branch || c.target_id === branch || c.target_id.startsWith(`${branch}:`));
    return { items: items.map((c) => ({ ...c, author: { ...c.author, avatar_url: null } })), threads: sharedThreads(items) };
  }
  return answer;
}

// --- agents in threads (spec 05) ------------------------------------------------------------------

let nextAgentTokenId = 100;
let nextMentionId = 100;
/** A hosted agent's limits on its owner's API key: someone else may lower them, never raise them. */
const OWNER_LIMITS = ["max_steps", "max_output_tokens", "daily_replies", "daily_tokens"] as const;

const fakeSecret = (n: number) => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");

/** The server's secret scan of what every member sees with an agent, in miniature. */
function refuseShownSecrets(fields: Record<string, string | null | undefined>, hint = "") {
  for (const [name, value] of Object.entries(fields)) {
    const hit = value ? /gh[pousr]_[A-Za-z0-9]{36}|sk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{20,}|cosa_[a-z0-9]{8}_[a-z0-9]{32}/.exec(value) : null;
    if (hit) fail(422, `${name}: it looks like it contains a secret (pattern ${hit[0].startsWith("gh") ? "ghp_" : hit[0].startsWith("cosa_") ? "cosa_" : "sk-…"})${hint}`);
  }
}

function agentOf(slug: string, handle: string): ProjectAgent {
  const p = project(slug).slug;
  return fx.agents.find((a) => a.project === p && a.handle === decodeURIComponent(handle).replace(/^@/, "")) ?? notFound("agent");
}

/** One agent as its page reads it: with the totals of its highlight proposals. */
function withHighlights(agent: ProjectAgent): ProjectAgent {
  return { ...agent, highlights: rx.agentHighlightTotals(agent.project, agent.handle) };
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
    // a person who can open the project wins over an agent of the same handle
    if (person) found.push({ kind: "user", id: person.user.id, handle: person.user.login, start, end: start + 1 + handle.length });
    else if (agent) found.push({ kind: "agent", id: fx.agents.indexOf(agent) + 1, handle: agent.handle, start, end: start + 1 + handle.length });
  }
  return found;
}

/** A mocked agent at work: it picks the mention up, reports progress, then answers in the thread. */
function simulateAgent(comment: Comment, state: MentionState) {
  const agent = fx.agents.find((a) => a.handle === state.handle)!;
  const row = fx.mentions.find((r) => r.id === state.id);
  // an agent deleted meanwhile does nothing more
  const step = (ms: number, apply: () => void) => setTimeout(() => (state.deleted ? undefined : apply()), ms);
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
  ["PATCH", /^\/api\/me$/, (_m, _q, body) => {
    setReviewBlind(Boolean((body as { review_blind?: boolean }).review_blind));
    return { review_blind: Boolean((body as { review_blind?: boolean }).review_blind) };
  }],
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
      const sharing = patch.settings?.sharing;
      // a key left out of `sharing` takes its default, as on the server
      if (sharing && sharing.max_days !== null) capShareLinks(row.slug, sharing.max_days ?? 30);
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
  ["GET", /^\/api\/projects\/([^/]+)\/health-rules$/, (m) => rulesJson(project(m[1]!).settings.health)],
  [
    "PUT",
    /^\/api\/projects\/([^/]+)\/health-rules$/,
    (m, _q, body) => {
      const row = project(m[1]!);
      const rules = checkRules(body);
      // health depends on the flag severities only: new regression rules recompute nothing
      const sameFlags = JSON.stringify(Object.entries(row.settings.health?.flags ?? {}).sort()) === JSON.stringify(Object.entries(rules.flags ?? {}).sort());
      row.settings = { ...row.settings, health: rules };
      return { ...rulesJson(rules), recomputing: sameFlags ? 0 : fx.runs.filter((r) => r.project === row.slug && r.status === "ready").length };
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
      refuseShownSecrets({ display_name: input.display_name, description: input.description, model_label: input.model_label });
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
      // a new agent on its owner's machine answers only its owner, and auto-triage only once they opt in
      if (input.runner === "bridge") agent.settings = { ...agent.settings, who_can_mention: "owner", auto_triage: false };
      Object.assign(agent.settings, input.settings ?? {});
      agent.can_mention = agent.settings.who_can_mention === "project" || agent.is_owner;
      fx.agents.push(agent);
      const token = input.runner === "hosted" ? null : agentToken(agent).token;
      return { agent, token, webhook_secret: null };
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/, (m) => withHighlights(agentOf(m[1]!, m[2]!))],
  [
    "PATCH",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/,
    (m, _q, body) => {
      const agent = agentOf(m[1]!, m[2]!);
      const patch = body as { display_name?: string; description?: string; model_label?: string; settings?: Partial<AgentSettings>; disabled?: boolean };
      if (patch.disabled === false && agent.disabled_at && !agent.can_enable) fail(403, `@${agent.handle} was disabled by ${agent.disabled_by?.login ?? "a project admin"}; only a project admin can enable it again`);
      refuseShownSecrets({ display_name: patch.display_name, description: patch.description, model_label: patch.model_label });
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
        if (!agent.is_owner) {
          const width = { owner: 0, listed: 1, project: 2 };
          const who = patch.settings.who_can_mention ?? agent.settings.who_can_mention;
          const before = new Set(agent.settings.mention_logins ?? []);
          const added = (patch.settings.mention_logins ?? []).some((login) => !before.has(login.trim().replace(/^@/, "").toLowerCase()));
          if (width[who] > width[agent.settings.who_can_mention] || added)
            fail(403, `settings.who_can_mention: only the owner of @${agent.handle} (${agent.owner?.login}) can let more people wake it, as it answers on their plan or key`);
          if (patch.settings.auto_triage && agent.settings.auto_triage === false)
            fail(403, `settings.auto_triage: only the owner of @${agent.handle} (${agent.owner?.login}) can let auto-triage wake it, as it answers on their plan or key`);
        }
        if (patch.settings.mention_logins) patch.settings.mention_logins = [...new Set(patch.settings.mention_logins.map((login) => login.trim().replace(/^@/, "").toLowerCase()))].sort();
        agent.settings = { ...agent.settings, ...patch.settings, webhook_url: url };
        const listed = agent.settings.who_can_mention === "listed" && (agent.settings.mention_logins ?? []).includes(fx.ME.login.toLowerCase());
        agent.can_mention = agent.settings.who_can_mention === "project" || agent.is_owner || listed;
        agent.webhook = Boolean(url);
        if (url && !agent.webhook_secret_set) {
          agent.webhook_secret_set = true;
          webhook_secret = `cosw_${fakeSecret(40)}`;
        }
      }
      if (patch.disabled === true && !agent.disabled_at) Object.assign(agent, { disabled_at: now(), disabled_by: fx.ME, can_enable: true, status: "disabled" });
      if (patch.disabled === false) Object.assign(agent, { disabled_at: null, disabled_by: null, can_enable: false, status: "offline" });
      hostedStatus(agent);
      return webhook_secret ? { ...withHighlights(agent), webhook_secret } : withHighlights(agent);
    },
  ],
  [
    "DELETE",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (!agent.disabled_at) Object.assign(agent, { disabled_at: now(), disabled_by: fx.ME, can_enable: true, status: "disabled", open_mentions: 0 });
    },
  ],
  [
    // for good: out of every list (mock/threads.ts marks what it wrote, which keeps its name)
    "POST",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/delete$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      const row = fx.projects.find((p) => p.slug === agent.project);
      if (row?.settings.agents?.on_run_ready === agent.handle) row.settings.agents.on_run_ready = null;
      fx.agents.splice(fx.agents.indexOf(agent), 1);
      for (let i = fx.mentions.length - 1; i >= 0; i--) if (fx.mentions[i]!.agent === agent.handle) fx.mentions.splice(i, 1);
    },
  ],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/agents\/([^/]+)\/tokens$/,
    (m) => {
      const agent = agentOf(m[1]!, m[2]!);
      if (!agent.is_owner) fail(403, `only ${agent.owner?.login ?? "its owner"} can make tokens for @${agent.handle}`);
      if (agent.disabled_at && !agent.can_enable) fail(403, `@${agent.handle} was disabled by ${agent.disabled_by?.login ?? "a project admin"}; only a project admin can enable it again`);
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
      refuseShownSecrets({ model: input.model });
      refuseShownSecrets({ base_url: input.base_url }, "; put the key in api_key");
      agent.key = { provider: input.provider, model: input.model.trim(), base_url: input.provider === "openai_compatible" ? (input.base_url ?? null) : null, created_at: now(), last_used_at: null };
      agent.model_label = agent.key.model;
      hostedStatus(agent);
      return withHighlights(agent);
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
      row.repos.push(newLink(repo!));
      return { items: row.repos };
    },
  ],
  [
    "PATCH",
    /^\/api\/projects\/([^/]+)\/repos$/,
    (m, _q, body) => {
      const row = project(m[1]!);
      const { full_name, ci } = body as { full_name: string; ci: Partial<RepoCI> };
      const link = row.repos.find((r) => r.full_name.toLowerCase() === full_name.toLowerCase()) ?? notFound("repo link");
      if (Object.entries(ci).some(([key, value]) => !(key in fx.DEFAULT_CI) || typeof value !== "boolean")) fail(422, "ci: only upload, check_run, comment and pin_on_merge, as true or false");
      link.ci = { ...link.ci, ...ci };
      return { items: row.repos };
    },
  ],
  ["GET", /^\/api\/github\/installations\/(\d+)$/, (m) => installationSetup(Number(m[1]))],
  [
    "POST",
    /^\/api\/github\/installations\/(\d+)\/link$/,
    (m, _q, body) => {
      const setup = installationSetup(Number(m[1]));
      const { project: slug, repos } = body as { project: string; repos: string[] };
      if (repos.length > 20) fail(422, `repos: List should have at most 20 items after validation, not ${repos.length}`);
      const row = project(slug);
      for (const name of repos) {
        const repo = setup.repos.find((r) => r.full_name.toLowerCase() === name.toLowerCase()) ?? fail(422, `${name} is not in this installation, or you cannot read it`);
        if (repo.linked) fail(422, repo.project ? `${repo.full_name} is already linked to project ${repo.project.slug}` : `${repo.full_name} is already linked to another project`);
        row.repos.push(newLink(repo.full_name));
      }
      return { project: row.slug, url: `http://localhost:8000/p/${row.slug}`, items: row.repos };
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
      const repos = checkRepos(req.repos);
      checkInstallation(req.installation_id, repos);
      const row = {
        id: nextRequestId++,
        slug,
        name: req.name.trim(),
        description: (req.description ?? "").trim(),
        repos,
        reason: (req.reason ?? "").trim(),
        status: "pending" as const,
        requested_by: fx.ME,
        decided_by: null,
        decided_at: null,
        note: null,
        project: null,
        installation_id: repos.length ? (req.installation_id ?? null) : null,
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
      const created = createProject({ slug: override.slug ?? row.slug, name: override.name ?? row.name, description: row.description, repos: row.repos, quota_bytes: override.quota_bytes, installation_id: row.installation_id }, row.requested_by);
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
  ["GET", /^\/api\/projects\/([^/]+)\/studies$/, (m) => ({ items: studies.filter((st) => st.project === project(m[1]!).slug) })],
  ["GET", /^\/api\/studies\/([^/]+)$/, (m, q) => studyDetail(m[1]!, q.get("blind") === "1") ?? notFound("study")],
  ["GET", /^\/api\/studies\/([^/]+)\/claims$/, (m, q) => studyClaims(m[1]!, q.get("blind") === "1") ?? notFound("study")],
  ["POST", /^\/api\/studies\/([^/]+)\/claims\/(\d+)\/reviews$/, (m, _q, body) => reviewClaim(m[1]!, Number(m[2]), body as { judgement: "supported" | "not_supported" | "cant_tell"; blind?: boolean; ms_to_answer?: number }) ?? notFound("claim")],
  ["GET", /^\/api\/studies\/([^/]+)\/accuracy$/, (m) => {
    const found = claimAccuracy(m[1]!);
    return found === undefined ? notFound("study") : found;
  }],
  ["GET", /^\/api\/runs$/, (_, q) => page(filterRuns(q).map(withHealth), q)],
  ["GET", /^\/api\/runs\/([^/]+)$/, (m) => healthDetail(m[1]!) ?? notFound("run")],
  [
    "GET",
    /^\/api\/runs\/([^/]+)\/samples$/,
    (m, q) => {
      const run = healthDetail(m[1]!) ?? notFound("run");
      const tag = q.get("tag");
      const samples = run.samples.filter((s) => matches(s.health?.level, q.get("health")) && matches(s.scenario, q.get("scenario")) && matches(s.condition, q.get("condition")) && (!tag || tg.sampleCarries(s.id, tag)));
      return page(samples.map((s) => l2.withAgentValues(s, q.get("values"))), q, 500);
    },
  ],
  ["GET", /^\/api\/runs\/([^/]+)\/results$/, (m, q) => resultsOf(m[1]!, q)],
  [
    "POST",
    /^\/api\/runs\/([^/]+)\/results\/compare$/,
    (m, _q, body) => {
      l2Run(m[1]!);
      return results422(() => l2.l2Compare(body as CompareCellsBody, fx.me().login));
    },
  ],
  [
    "GET",
    /^\/api\/runs\/([^/]+)\/results\/checks$/,
    (m) => {
      l2Run(m[1]!);
      return { items: l2.l2Checks, total: l2.l2Checks.length };
    },
  ],
  [
    "POST",
    /^\/api\/runs\/([^/]+)\/results\/holm$/,
    (m, _q, body) => {
      l2Run(m[1]!);
      return results422(() => l2.l2Holm((body as { check_ids: number[] }).check_ids));
    },
  ],
  ["GET", /^\/api\/runs\/([^/]+)\/judge-audits$/, (m) => (fx.runDetail(decodeURIComponent(m[1]!)) ? judgeAudits.list(decodeURIComponent(m[1]!), fx.me().login) : notFound("run"))],
  [
    "POST",
    /^\/api\/runs\/([^/]+)\/judge-audits$/,
    (m, _q, body) => {
      if (!fx.runDetail(decodeURIComponent(m[1]!))) notFound("run");
      return results422(() => judgeAudits.create(decodeURIComponent(m[1]!), body as CreateJudgeAuditBody, fx.me().login));
    },
  ],
  ["GET", /^\/api\/judge-audits\/(\d+)$/, (m) => judgeAudits.get(m[1]!, fx.me().login)],
  ["GET", /^\/api\/judge-audits\/(\d+)\/next$/, (m, q) => judgeAudits.next(m[1]!, fx.me().login, q.get("after"))],
  ["GET", /^\/api\/judge-audits\/(\d+)\/items\/(\d+)$/, (m) => judgeAudits.item(m[1]!, m[2]!, fx.me().login)],
  ["GET", /^\/api\/judge-audits\/(\d+)\/items\/(\d+)\/branches\/([^/]+)\/messages$/, (m, q) => page(judgeAudits.messages(m[1]!, m[2]!, decodeURIComponent(m[3]!)).filter((msg) => !q.get("kind") || q.get("kind") === msg.kind), q, 500)],
  ["GET", /^\/api\/judge-audits\/(\d+)\/items\/(\d+)\/branches\/([^/]+)\/events$/, (m) => (judgeAudits.messages(m[1]!, m[2]!, decodeURIComponent(m[3]!)), { interventions: [], auditor_turns: [] })],
  ["POST", /^\/api\/judge-audits\/(\d+)\/items\/(\d+)\/label$/, (m, _q, body) => judgeAudits.label(m[1]!, m[2]!, fx.me().login, body as { label: JudgeLabel; ms_to_answer?: number })],
  ["GET", /^\/api\/judge-audits\/(\d+)\/reveal$/, (m) => judgeAudits.reveal(m[1]!, fx.me().login)],
  ["GET", /^\/api\/runs\/([^/]+)\/compare$/, (m, q) => compareRun(m[1]!, q.get("base") || "auto")],
  [
    "POST|DELETE",
    /^\/api\/runs\/([^/]+)\/pin$/,
    (m, _q, body) => {
      const run = fx.runs.find((r) => r.slug === m[1]) ?? notFound("run");
      run.pinned = body === "POST";
      return withHealth(run);
    },
  ],
  [
    "GET",
    /^\/api\/samples\/(\d+)$/,
    (m) => {
      const detail = fx.mockSample(Number(m[1]))?.detail ?? notFound("sample");
      return { ...detail, health: sampleHealth(detail, detail.project), score: sampleScore(detail.id), tags: tg.namesOn("sample", String(detail.id)) };
    },
  ],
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
    /^\/api\/samples\/(\d+)\/branches\/([^/]+)\/messages\/(\d+)$/,
    (m, q) => {
      // one message by its place, as the server gives it: in the transcript `kind` names (without it, the one
      // the sample page opens on), its content cut at 4,000 characters
      const sample = fx.mockSample(Number(m[1])) ?? notFound("sample");
      const branch = sample.branches.find((b) => b.summary.key === decodeURIComponent(m[2]!)) ?? notFound("branch");
      const kind = q.get("kind") ?? (hasChannelPosts(sample.detail) ? "channel" : "chat");
      const items = kind === "agent" ? (branch.agent ?? []) : kind === "chat" ? branch.chat : branch.channel;
      const found = (MISSING ? undefined : items.find((msg) => msg.seq === Number(m[3]))) ?? notFound(`message ${m[3]}`);
      return { ...found, content: found.content.slice(0, MESSAGE_CHARS), truncated: found.content.length > MESSAGE_CHARS };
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
  ["GET", /^\/api\/compare\/samples$/, (_, q) => compareSamples(q)],
  ["GET", /^\/api\/runs\/([^/]+)\/reproduce$/, (m) => reproduce(m[1]!)],
  [
    "GET",
    /^\/api\/samples\/(\d+)\/reproduce$/,
    (m) => {
      const sample = fx.mockSample(Number(m[1])) ?? notFound("sample");
      return reproduce(sample.detail.run_slug ?? "", sample.detail.id);
    },
  ],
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
        if (!agent.can_mention) {
          const who = agent.settings.who_can_mention === "owner" ? "its owner" : "its owner and listed people";
          Object.assign(state, { status: "expired", note: `not woken: @${agent.handle} answers only ${who} (${agent.owner?.login} can change that)`, finished_at: now() });
          continue;
        }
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
  [
    "GET",
    /^\/api\/share-links$/,
    (_, q) => ({
      items: fx.shareLinks
        .map(withStatus)
        .filter((l) => matches(l.project, q.get("project")) && matches(l.target_type, q.get("target_type")) && matches(l.target_id, q.get("target_id")) && (q.get("status") === "all" || l.status === "live")),
    }),
  ],
  ["POST", /^\/api\/share-links$/, (_, _q, body) => createShareLink(body as ShareLinkCreate)],
  [
    "DELETE",
    /^\/api\/share-links\/(\d+)$/,
    (m) => {
      const link = fx.shareLinks.find((l) => l.id === Number(m[1])) ?? notFound("share link");
      link.revoked_at ??= now();
    },
  ],
  ["GET", /^\/api\/highlights$/, (_, q) => rx.listHighlights(q)],
  ["POST", /^\/api\/highlights$/, (_, _q, body) => rx.createHighlight(body as Parameters<typeof rx.createHighlight>[0])],
  ["PATCH", /^\/api\/highlights\/(\d+)$/, (m, _q, body) => rx.patchHighlight(m[1]!, body as { tags?: string[]; note?: string })],
  ["DELETE", /^\/api\/highlights\/(\d+)$/, (m) => rx.deleteHighlight(m[1]!)],
  ["POST", /^\/api\/highlights\/(\d+)\/confirm$/, (m) => rx.confirmHighlight(m[1]!)],
  ["POST", /^\/api\/highlights\/(\d+)\/reject$/, (m) => rx.rejectHighlight(m[1]!)],
  ["GET", /^\/api\/projects\/([^/]+)\/tags$/, (m) => rx.projectTags(project(m[1]!).slug)],
  ["GET", /^\/api\/tags$/, (_, q) => tg.list(q)],
  ["POST", /^\/api\/tags$/, (_, _q, body) => tg.add(body as Parameters<typeof tg.add>[0])],
  ["DELETE", /^\/api\/tags\/(\d+)$/, (m) => tg.remove(m[1]!)],
  ["PUT", /^\/api\/projects\/([^/]+)\/tags$/, (m, _q, body) => rx.putProjectTags(project(m[1]!).slug, body as Parameters<typeof rx.putProjectTags>[1])],
  ["GET", /^\/api\/notifications$/, (_, q) => rx.listNotifications(q)],
  ["POST", /^\/api\/notifications\/read$/, (_, _q, body) => rx.markRead(body as { ids?: number[]; all?: boolean })],
  ["GET", /^\/api\/notifications\/prefs$/, () => rx.notificationPrefs()],
  ["PUT", /^\/api\/notifications\/prefs$/, (_, _q, body) => rx.putNotificationPrefs(body as Parameters<typeof rx.putNotificationPrefs>[0])],
  ["GET", /^\/api\/saved-searches$/, (_, q) => rx.listSavedSearches(q)],
  ["POST", /^\/api\/saved-searches$/, (_, _q, body) => rx.createSavedSearch(body as Parameters<typeof rx.createSavedSearch>[0])],
  ["PATCH", /^\/api\/saved-searches\/(\d+)$/, (m, _q, body) => rx.patchSavedSearch(m[1]!, body as Parameters<typeof rx.patchSavedSearch>[1])],
  ["DELETE", /^\/api\/saved-searches\/(\d+)$/, (m) => rx.deleteSavedSearch(m[1]!)],
  ["POST", /^\/api\/passkeys\/options$/, () => pk.options()],
  ["POST", /^\/api\/passkeys\/trusted$/, () => pk.trusted()],
  ["POST", /^\/api\/passkeys$/, (_, _q, body) => pk.create(body as { name?: string; response?: unknown })],
  ["GET", /^\/api\/passkeys$/, () => pk.list()],
  ["DELETE", /^\/api\/passkeys\/(\d+)$/, (m) => pk.remove(m[1]!)],
  ["GET", /^\/api\/users\/([^/]+)\/passkeys$/, (m, q) => pk.members(decodeURIComponent(m[1]!), q)],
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
  ["POST", /^\/api\/feedback$/, (_, _q, body) => sendFeedback(body)],
  [
    "GET",
    /^\/api\/feedback\/mine$/,
    (_, q) => {
      const own = fx.feedback.filter((f) => f.user.login === fx.ME.login);
      return { ...page(own.map(mine), q, 100), unread: own.filter((f) => f.unread).length };
    },
  ],
  [
    "POST",
    /^\/api\/feedback\/mine\/read$/,
    (_, _q, body) => {
      const ids = (body as { ids?: number[] } | undefined)?.ids;
      for (const f of fx.feedback) if (f.user.login === fx.ME.login && (!ids || ids.includes(f.id))) f.unread = false;
    },
  ],
  ["GET", /^\/api\/admin\/feedback$/, (_, q) => inbox(q)],
  ["GET", /^\/api\/admin\/feedback\/(\d+)$/, (m) => feedbackReport(m[1]!)],
  [
    "PATCH",
    /^\/api\/admin\/feedback\/(\d+)$/,
    (m, _q, body) => {
      const report = feedbackReport(m[1]!);
      const patch = body as { status?: FeedbackStatus; admin_note?: string | null };
      if (patch.status && !FEEDBACK_STATUSES.includes(patch.status)) fail(422, "status: one of new, triaged, planned, done, wontfix");
      if (patch.status && patch.status !== report.status) {
        report.status = patch.status;
        report.unread = report.user.login !== fx.ME.login; // the reporter hears of it, unless it was them
      }
      if ("admin_note" in patch) report.admin_note = patch.admin_note?.trim() || null;
      report.updated_at = now();
      return report;
    },
  ],
  [
    "POST",
    /^\/api\/admin\/feedback\/(\d+)\/issue$/,
    (m) => {
      const report = feedbackReport(m[1]!);
      if (report.github_issue_url) fail(409, `this report has a GitHub issue already: ${report.github_issue_url}`);
      report.github_issue_url = `https://github.com/${fx.feedbackForwarding.repo}/issues/${40 + report.id}`;
      report.updated_at = now();
      return { url: report.github_issue_url };
    },
  ],
  ["GET", /^\/api\/setup$/, () => fx.setupState()],
  [
    "POST",
    /^\/api\/setup\/claim$/,
    (_, _q, body) => {
      if (fx.currentSetupMode() === "claimed") fail(409, "this server has a site admin already; sign in instead");
      // any code but WRONG works here (the server checks the one it printed)
      if (((body as { code?: string } | undefined)?.code ?? "").trim().toUpperCase() === "WRONG") fail(403, "wrong or expired setup code; run cosmos setup-code where the server runs for a new one");
      fx.setupMode.value = "code";
      return fx.setupState();
    },
  ],
  [
    "POST",
    /^\/api\/setup\/github-app$/,
    (_, _q, body) => {
      // No GitHub here: register the App at once, as GitHub's redirect back would.
      const start = body as { owner?: string; public?: boolean } | undefined;
      fx.registerSetupApp(start?.owner || fx.ME.login);
      return { action: "https://github.com/settings/apps/new?state=mock", manifest: JSON.stringify({ ...fx.SETUP_MANIFEST, public: start?.public !== false }) };
    },
  ],
  [
    "DELETE",
    /^\/api\/setup\/github-app$/,
    () => {
      Object.assign(fx.setup.app, { source: null, app_id: null, slug: null, name: null, owner: null, html_url: null, install_url: null, created_at: null });
      return fx.setupState();
    },
  ],
  ["POST", /^\/api\/setup\/storage-check$/, () => ({ ...fx.setupStorage(), ok: true, detail: null, checked_at: now() })],
  [
    "PUT",
    /^\/api\/setup\/contact$/,
    (_, _q, body) => {
      const email = ((body as { email?: string } | undefined)?.email ?? "").trim();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(422, "email: not an email address");
      fx.setup.contact_email = email || null;
      return fx.setupState();
    },
  ],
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

// Spec 14 (the shell, Home, Search or ask): `/home`, `/shell`, `/find`, `POST /visit` and the studies list's four
// new fields, ahead of the routes above.
function projectRuns(slug: string): RunSummary[] {
  return fx.runs.filter((r) => r.project === slug).map(withHealth);
}

routes.unshift(
  [
    "GET",
    /^\/api\/projects\/([^/]+)\/home$/,
    (m) => {
      const p = project(m[1]!);
      const runs = projectRuns(p.slug);
      const meta = { repos: p.repos.length, members: fx.members[p.slug]?.length ?? 0, bytes: runs.reduce((sum, r) => sum + r.bytes, 0), quota_bytes: fx.effectiveQuota(p), created_at: p.created_at };
      return homeOf(p.slug, runs, meta);
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/shell$/, (m) => shellOf(project(m[1]!).slug, projectRuns(project(m[1]!).slug))],
  [
    "GET",
    /^\/api\/projects\/([^/]+)\/find$/,
    (m, q) => {
      const p = project(m[1]!);
      const text = q.get("q") ?? "";
      if (text.length > 200) fail(422, "q: at most 200 characters");
      return findIn(p.slug, text, q.get("run"), projectRuns(p.slug));
    },
  ],
  [
    "POST",
    /^\/api\/projects\/([^/]+)\/visit$/,
    (m) => {
      project(m[1]!);
      return undefined;
    },
  ],
  ["GET", /^\/api\/projects\/([^/]+)\/studies$/, (m) => ({ items: studyList(project(m[1]!).slug) })],
  ["GET", /^\/api\/studies\/([^/]+)$/, (m, q) => extraStudyDetail(m[1]!) ?? studyDetail(m[1]!, q.get("blind") === "1") ?? notFound("study")],
  ["GET", /^\/api\/studies\/([^/]+)\/claims$/, (m, q) => (extraStudyDetail(m[1]!) ? { items: [] } : (studyClaims(m[1]!, q.get("blind") === "1") ?? notFound("study")))],
);

// Spec 17 (the veil and blind review): the reveal, the start of blind review, blind review's claims, the run frame's reads (sample 101
// stands in for the study's experiment samples; their branches read as the sample's own) and a study run's files,
// whose veiled ones answer 409 until the mock viewer has seen the study.
routes.unshift(
  ["POST", /^\/api\/studies\/([^/]+)\/reveal$/, (m) => revealStudy(decodeURIComponent(m[1]!)) ?? notFound("study")],
  ["POST", /^\/api\/studies\/([^/]+)\/blind$/, (m) => startBlind(decodeURIComponent(m[1]!)) ?? notFound("study")],
  ["GET", /^\/api\/studies\/([^/]+)\/review$/, (m) => studyReview(decodeURIComponent(m[1]!)) ?? notFound("study")],
  ["GET", /^\/api\/studies\/([^/]+)\/review\/samples\/(\d+)$/, (m, q) => reviewSample(decodeURIComponent(m[1]!), Number(m[2]), q.get("claim") ? Number(q.get("claim")) : null, fx.mockSample(Number(m[2]))?.detail) ?? notFound("sample")],
  [
    "GET",
    /^\/api\/studies\/([^/]+)\/review\/samples\/(\d+)(\/branches\/[^/]+\/(?:messages|events))$/,
    (m, q) => {
      if (!isReviewSample(decodeURIComponent(m[1]!), Number(m[2]))) notFound("sample");
      return dispatch("GET", new URL(`/api/samples/${m[2]}${m[3]}?${q.toString()}`, "http://mock.local"));
    },
  ],
  [
    "GET",
    /^\/api\/runs\/([^/]+)\/files\/(.+)$/,
    (m) => {
      const file = studyRunFile(decodeURIComponent(m[1]!), m[2]!.split("/").map(decodeURIComponent).join("/")) ?? notFound("file");
      if (file.veiled) fail(409, "shown after you see the study");
      return { path: file.path };
    },
  ],
);

// Spec 15 (threads, agent traces, asks, the live stream): ./threads answers its routes, and adds its fields to the
// comments, agents, mention rows and shell of the routes above, ahead of them.
import { sharedThreads, threadRoutes } from "./threads";

routes.unshift(...threadRoutes([...routes]));

// Spec 16 (reports): ./reports answers the shelves, report views, frames, the write-up and pages, ahead of the
// routes above; `/api/comments?doc=` lists a document's block comments and leaves every other query to them.
import * as rp from "./reports";

const beforeReports = [...routes];
const reportLimit = (q: URLSearchParams) => {
  const raw = q.get("limit");
  if (raw === null) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 500) fail(422, "limit: 1 to 500");
  return n;
};
const filePathOf = (m: RegExpMatchArray) => m[2]!.split("/").map(decodeURIComponent).join("/");

routes.unshift(
  ["GET", /^\/api\/runs\/([^/]+)\/reports$/, (m, q) => rp.runShelf(decodeURIComponent(m[1]!), reportLimit(q)) ?? notFound("run")],
  [
    "GET",
    /^\/api\/studies\/([^/]+)\/reports$/,
    // Home's extra studies (./home) have nothing on their shelf
    (m, q) => rp.studyShelf(decodeURIComponent(m[1]!), reportLimit(q)) ?? (extraStudyDetail(decodeURIComponent(m[1]!)) ? rp.emptyShelf(reportLimit(q)) : notFound("study")),
  ],
  ["GET", /^\/api\/runs\/([^/]+)\/reports\/(.+)$/, (m) => rp.reportView(decodeURIComponent(m[1]!), filePathOf(m)) ?? notFound("report")],
  [
    "GET",
    /^\/api\/studies\/([^/]+)\/writeup$/,
    (m) => {
      startBlindLate();
      return rp.studyWriteup(decodeURIComponent(m[1]!)) ?? notFound("study");
    },
  ],
  [
    "GET",
    /^\/api\/runs\/([^/]+)\/frame$/,
    (m, q) => {
      startBlindLate();
      return rp.frameUrl(decodeURIComponent(m[1]!), q.get("path") ?? "") ?? notFound("report");
    },
  ],
  ["POST", /^\/api\/pages$/, (_m, _q, body) => rp.createPage(body as Parameters<typeof rp.createPage>[0])],
  ["GET", /^\/api\/pages\/(\d+)$/, (m) => rp.page(Number(m[1])) ?? notFound("page")],
  ["PATCH", /^\/api\/pages\/(\d+)$/, (m, _q, body) => rp.patchPage(Number(m[1]), body as { title?: string; body?: string }) ?? notFound("page")],
  [
    "DELETE",
    /^\/api\/pages\/(\d+)$/,
    (m) => {
      if (!rp.deletePage(Number(m[1]))) notFound("page");
      return undefined;
    },
  ],
  [
    "GET",
    /^\/api\/comments$/,
    (m, q, body) => {
      const doc = q.get("doc");
      if (doc) return rp.docComments(doc);
      for (const [verbs, pattern, handler] of beforeReports) {
        const match = verbs.split("|").includes("GET") ? "/api/comments".match(pattern) : null;
        if (match) return handler(match, q, body);
      }
      return notFound(m[0]);
    },
  ],
);

// Spec 21 (live runs): ./live moves the scripted live run on before every request, and a provisional sample has
// no health until its run's final parse (a run closed as partial keeps what the sweep gave it).
import * as live from "./live";

routes.unshift([
  "GET",
  /^\/api\/samples\/(\d+)$/,
  (m) => {
    const own = live.liveSampleById(Number(m[1]));
    const run = own ? fx.runs.find((r) => r.slug === own.detail.run_slug) : undefined;
    if (!own || !own.detail.live_state || !run || run.status === "ready") return beforeLive(m);
    return { ...own.detail, health: null, score: null, tags: tg.namesOn("sample", String(own.detail.id)) };
  },
]);
function beforeLive(m: RegExpMatchArray): unknown {
  return routes.find(([verbs, pattern], i) => i > 0 && verbs === "GET" && String(pattern) === String(/^\/api\/samples\/(\d+)$/))![2](m, new URLSearchParams(), undefined);
}

function dispatch(method: string, parsed: URL, body?: unknown): unknown {
  live.tickLive();
  for (const [verbs, pattern, handler] of routes) {
    if (!verbs.split("|").includes(method)) continue;
    const match = parsed.pathname.match(pattern);
    if (match) return handler(match, parsed.searchParams, verbs.includes("|") ? method : body);
  }
  throw new ApiError(404, `mock: no route for ${method} ${parsed.pathname}`);
}

const knobs = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
/** `?mock_slow=1`: every request waits 800 ms, so a route load passes 300 ms and the brand star turns. */
const SLOW = knobs.get("mock_slow") === "1";
/**
 * `?mock_jitter=SEED`: each request waits 40 to 1500 ms, drawn in turn from a generator seeded with SEED, so a
 * page's answers land in an order of their own (the same order for the same seed), not all together.
 */
const JITTER = knobs.has("mock_jitter") ? seeded(Number(knobs.get("mock_jitter")) || 1) : null;

/** mulberry32: a small seeded generator of numbers in [0, 1). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The mock's requests still waiting for their answer (the browser checks wait for 0, `window.__mockPending`). */
let pending = 0;
const countPending = (by: number) => {
  pending += by;
  if (typeof window !== "undefined") (window as unknown as { __mockPending: number }).__mockPending = pending;
};

export async function mockRequest<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  countPending(1);
  try {
    await delay(SLOW ? 800 : JITTER ? 40 + JITTER() * 1460 : 120 + Math.random() * 120);
  } finally {
    countPending(-1);
  }
  if (signal?.aborted) throw new DOMException("The request was aborted", "AbortError");
  const parsed = new URL(url, "http://mock.local");
  // What a share link shows: the private route's answer, kept to the link's target.
  const shared = parsed.pathname.match(/^\/api\/shared\/([^/]+)(\/.*)?$/);
  if (shared && method === "GET") {
    const link = openShare(shared[1]!);
    const rest = shared[2] ?? "";
    if (!rest) return sharedInfo(link) as T;
    if (!sharedReaches(link, rest)) notFound("page");
    const inner = new URL(`/api${rest}${parsed.search}`, "http://mock.local");
    return sharedAnswer(link, rest, dispatch("GET", inner)) as T;
  }
  return dispatch(method, parsed, body) as T;
}
