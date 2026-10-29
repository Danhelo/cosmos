// In-browser stand-in for the cosmos API, used when VITE_MOCK=1.
import {
  ApiError,
  type AuditRow,
  type Comment,
  type DiffRow,
  type GridKey,
  type GridSettings,
  type Message,
  type ProjectCreate,
  type ProjectSettings,
  type RequestStatus,
  type Role,
  type RunDetail,
  type RunSummary,
  type SampleDetail,
  type SharedInfo,
  type ShareLink,
  type ShareLinkCreate,
} from "../api";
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
    settings: { repo_role: "viewer", repo_admins_are_admins: true, default_branch: null, grid: null },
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
  const [sample, branch] = link.target_id.split(":");
  const run = rest.match(/^\/runs\/([^/]+)(\/files\/.*)?$/);
  if (run) return link.target_type === "run" && decodeURIComponent(run[1]!) === link.run_slug && (!run[2] || link.include_files);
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
  return rest === "/comments" && link.include_comments;
}

/** Trim a shared answer as the server does: no files or store unless included, one branch for a branch link. */
function sharedAnswer(link: ShareLink, rest: string, answer: unknown): unknown {
  if (/^\/runs\/[^/]+$/.test(rest) && !link.include_files) return { ...(answer as RunDetail), files: [] };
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
  if (rest === "/comments") {
    const branch = link.target_type === "branch" ? link.target_id : null;
    const items = (answer as { items: Comment[] }).items.filter((c) => !branch || c.target_id === branch || c.target_id.startsWith(`${branch}:`));
    return { items: items.map((c) => ({ ...c, author: { login: c.author.login, avatar_url: null } })) };
  }
  return answer;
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
      const comment: Comment = { id: nextCommentId++, author: { login: fx.ME.login, avatar_url: null }, project: projectSlug, target_type, target_id, run_slug, body: text, created_at: new Date().toISOString(), edited_at: null };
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

function dispatch(method: string, parsed: URL, body?: unknown): unknown {
  for (const [verbs, pattern, handler] of routes) {
    if (!verbs.split("|").includes(method)) continue;
    const match = parsed.pathname.match(pattern);
    if (match) return handler(match, parsed.searchParams, verbs.includes("|") ? method : body);
  }
  throw new ApiError(404, `mock: no route for ${method} ${parsed.pathname}`);
}

export async function mockRequest<T>(method: string, url: string, body?: unknown): Promise<T> {
  await delay(120 + Math.random() * 120);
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
