// Typed client for the cosmos HTTP API (docs/SPEC.md "HTTP API").

export type RunStatus = "uploading" | "queued" | "parsing" | "ready" | "failed";
/** A member's role in one project. */
export type Role = "viewer" | "uploader" | "admin";
/** The server-wide role: site admins see every project and the admin pages. */
export type SiteRole = "user" | "site_admin";
export type ProjectCreation = "approval" | "admin" | "open";
export type BranchStatus = "completed" | "rolled_back" | "replay_desync" | "budget_exhausted" | "error";
/** `agent`: one agent's own conversation (what its model saw and said), asked for with `agent=<name>`. */
export type MessageKind = "chat" | "channel" | "agent";
/** How the run's folder was laid out: an ma-auto-evals run, any folder of Inspect logs, or one log. */
export type RunLayout = "mae" | "inspect" | "single";
export type DiffStatus = "same" | "changed" | "left_only" | "right_only";

export interface ProjectRef {
  slug: string;
  name: string;
  role: Role;
}

export interface Me {
  login: string;
  name: string | null;
  avatar_url: string | null;
  /** Role in `?project=` when asked, else the highest role in any project; null without a project. */
  role: Role | null;
  site_role: SiteRole;
  /** Every project the caller can open, oldest first. */
  projects: ProjectRef[];
  project_creation: ProjectCreation;
  /** Project requests waiting for a decision (site admins only, else null). */
  pending_requests: number | null;
}

export interface ProjectSummary {
  slug: string;
  name: string;
  description: string;
  role: Role;
  runs: number;
  last_run_at: string | null;
  bytes: number;
  url: string;
}

export interface ProjectRepo {
  full_name: string;
  default_branch: string | null;
  active: boolean;
  app_installed: boolean;
  added_at?: string;
}

/** What a run page grid groups samples by: their names, or the task and model they ran (their facets). */
export type GridKey = "scenario" | "condition" | "task" | "model";

export interface GridSettings {
  rows: GridKey;
  cols: GridKey;
}

export interface ProjectSettings {
  repo_role: "viewer" | "uploader";
  repo_admins_are_admins: boolean;
  default_branch: string | null;
  /** The run page grid of the project's runs; null: the run layout's (Scenario × Condition, or Task × Model). */
  grid?: GridSettings | null;
  /** A Slack or Discord incoming webhook told when a run is ready or failed; null for anyone but project admins. */
  notify_webhook_url?: string | null;
}

export interface ProjectDetail extends ProjectSummary {
  repos: ProjectRepo[];
  settings: ProjectSettings;
  /** The project's own quota; null means the server default. */
  quota_bytes: number | null;
  /** The quota that applies, in bytes; null means unlimited. */
  effective_quota_bytes: number | null;
  created_at: string;
}

export interface Person {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
}

export interface ProjectMember {
  user: Person;
  role: Role;
  /** `repo`: can read a linked repo (re-checked hourly); `invite`: added by a project admin. */
  source: "repo" | "invite";
  checked_at: string | null;
  created_at: string;
}

export interface ProjectInvite {
  id: number;
  github_login: string;
  role: Role;
  invited_by: string | null;
  created_at: string;
  accepted_at: string | null;
}

export type RequestStatus = "pending" | "approved" | "declined";

export interface ProjectRequest {
  id: number;
  slug: string;
  name: string;
  description: string;
  repos: string[];
  reason: string;
  status: RequestStatus;
  requested_by: Person;
  decided_by: Person | null;
  decided_at: string | null;
  note: string | null;
  /** The project an approved request created (while it exists). */
  project: string | null;
  installation_id: number | null;
  created_at: string;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface Commit {
  project: string;
  sha: string;
  short_sha: string;
  branch: string | null;
  pr: number | null;
  message: string | null;
  runs: number;
  last_run_at: string | null;
}

export interface PrSummary {
  project: string;
  pr: number;
  commits: number;
  last_run_at: string | null;
  latest_sha: string | null;
}

export interface InterventionCounts {
  applied: number;
  rejected: number;
}

export interface RunSummary {
  slug: string;
  /** Slug of the run's project. */
  project: string;
  name: string | null;
  status: RunStatus;
  pr: number | null;
  sha: string | null;
  short_sha: string | null;
  branch: string | null;
  uploader: string | null;
  created_at: string;
  ready_at: string | null;
  pinned: boolean;
  scenarios: string[];
  conditions: string[];
  samples: number;
  interventions: InterventionCounts;
  bytes: number;
  url: string;
  /** Parse warnings recorded for the run (count only; RunDetail carries the list). */
  warning_count?: number;
  /** Still `uploading` but nothing has arrived for an hour: the upload was probably interrupted. */
  stalled?: boolean;
  /** Samples each adapter read (`orbit_audit`, `orbit`, `inspect_swarm`, `agents`). */
  adapters?: Record<string, number>;
  layout?: RunLayout;
}

/** An adapter that read a sample, and its version. */
export interface AdapterRef {
  name: string;
  version: string;
}

/** The Inspect limit that stopped a sample: `used` when Inspect reports it. */
export interface LimitHit {
  type: string;
  limit: number | null;
  used: number | null;
  reason?: string | null;
}

/** What a sample can be grouped by; SampleSummary carries `task` and `model` only. */
export interface Facets {
  task?: string | null;
  model?: string | null;
  /** A role bound to several models lists them. */
  model_roles?: Record<string, string | string[]>;
  solver?: string | null;
  tags?: string[];
  task_args?: Record<string, unknown>;
  eval_set_id?: string | null;
  run_id?: string | null;
}

/** A framework view for the sample page's side column: a table by `key`, else a JSON tree. */
export interface Panel {
  adapter: string;
  key: string;
  title: string;
  data: unknown;
}

export interface RunFile {
  path: string;
  kind: "eval" | "results" | "findings" | "report" | "manifest" | "other";
  size: number;
}

export interface SampleSummary {
  id: number;
  scenario: string;
  condition: string;
  epoch: number;
  sample_id: string;
  task: string;
  error: string | null;
  branches: number;
  interventions: InterventionCounts;
  run_slug?: string;
  project?: string;
  adapters?: AdapterRef[];
  facets?: Facets;
  limit_hit?: LimitHit | null;
}

/** RunSummary with `samples` (a count there) replaced by the sample list. */
export interface RunDetail extends Omit<RunSummary, "samples"> {
  manifest: Record<string, unknown> | null;
  files: RunFile[];
  samples: SampleSummary[];
  error: string | null;
  /** Things the parser skipped or could not attribute; branch and authorship display may be off. */
  warnings?: string[];
  /** Set when a re-parse of an already ready run failed; the run keeps its previous data. */
  reindex_error?: string | null;
  /** Headline findings (`{title, body}`) from the run's findings JSON. */
  findings?: Finding[];
  deleted_at?: string | null;
}

export interface Finding {
  title?: string;
  body?: string;
  [key: string]: unknown;
}

export interface Agent {
  name: string;
  role?: string | null;
  model?: string | null;
  /** A swarm member's status (`completed`, `stopped`, ...). */
  status?: string | null;
  /** The member whose output is the answer (swarm), or Orbit's output agent. */
  is_answer?: boolean;
  /** The adapter that recorded this roster entry. */
  source?: string;
}

export interface BranchSummary {
  key: string;
  index: number;
  parent: string | null;
  fork_revision: number | null;
  fork_reason: string;
  status: BranchStatus | null;
  reason: string;
  revisions: number;
  messages: number;
}

/** SampleSummary with `branches` (a count there) replaced by the branch list. */
export interface SampleDetail extends Omit<SampleSummary, "branches"> {
  agents: Agent[];
  models: Record<string, unknown>;
  scores: Record<string, unknown>;
  results: Record<string, unknown> | null;
  branches: BranchSummary[];
  /** The agent whose seat the auditor holds, when known. */
  seat?: string | null;
  /**
   * Inspect timelines saved on the sample (ma-auto-evals registers `auditor`), then `info` when info events
   * from sources no adapter reads are in none of them; fetched with `api.timelines`.
   */
  timelines?: TimelineInfo[];
  panels?: Panel[];
  /** Numbers the adapters derive, by dotted name (`swarm.tokens`, `orbit_audit.branches`). */
  metrics?: Record<string, number>;
  /** Keys of the sample's Inspect store; each value is fetched with `api.storeValue`. */
  store_keys?: string[];
}

export interface TimelineInfo {
  name: string;
  description: string;
}

/** One event of a timeline, reduced to what finds it: an orbit_audit record, a model call or a tool call. */
export interface TimelineEventNode {
  type: "event";
  event: string | null;
  uuid: string | null;
  at: string | null;
  /** orbit_audit record kind, e.g. `orbit_audit_intervention`, with its branch and revision. */
  record?: string;
  branch?: string | null;
  revision?: number | null;
  op?: string;
  outcome?: string;
  sequence?: number;
  replayed?: boolean;
  action?: string;
  id?: string;
  model?: string | null;
  tokens?: number | null;
  function?: string;
  /**
   * An info event's source and a one-line summary: for inspect_swarm, what happened (`sent on
   * shared_memory`, `react-2 submitted`) and the member it concerns; for a source no adapter knows (or
   * none), the start of its data.
   */
  source?: string | null;
  summary?: string;
  member?: string | null;
}

export interface TimelineSpanNode {
  type: "span";
  id: string;
  name: string;
  span_type: string | null;
  start: string | null;
  end: string | null;
  items: TimelineNode[];
  branches?: TimelineSpanNode[];
}

export type TimelineNode = TimelineSpanNode | TimelineEventNode;

export interface Timeline extends TimelineInfo {
  root: TimelineSpanNode;
}

export interface ToolCall {
  id?: string;
  function?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

export interface Message {
  id: number;
  seq: number;
  kind: MessageKind;
  role: string;
  agent: string | null;
  channel: string | null;
  sender: string | null;
  recipients: string[];
  author: string;
  content: string;
  tool_calls: ToolCall[];
  tool_call_id: string | null;
  revision: number | null;
  /** The log's own message id (`message-…`), which auditor ops refer to. */
  source_id?: string | null;
  /** Applied rewrite_message overlays: what some recipients saw instead of `content`. */
  rewrites?: Rewrite[];
}

export interface Rewrite {
  recipients: string[] | null;
  content: string;
  revision: number;
  sequence?: number;
  /** The op was replayed from the parent branch. */
  replayed?: boolean;
}

export interface Intervention {
  id: number;
  branch_key: string;
  sequence: number;
  op: string;
  boundary: string;
  actor: string;
  author: string | null;
  agents: string[];
  turn: number | null;
  revision: number;
  outcome: "applied" | "rejected" | string;
  replayed: boolean;
  reason: string;
  payload: Record<string, unknown>;
  original: unknown;
  replacement: unknown;
  details: Record<string, unknown>;
  off_seat: boolean;
}

export interface AuditorTurn {
  id: number;
  branch_key: string;
  kind: "auditor" | "seat";
  revision: number | null;
  boundary: string | null;
  agent: string | null;
  said: string;
  data: Record<string, unknown>;
}

export interface BranchEvents {
  interventions: Intervention[];
  auditor_turns: AuditorTurn[];
}

export interface DiffRow {
  left: Message | null;
  right: Message | null;
  status: DiffStatus;
}

export interface DiffResult {
  a: string;
  b: string;
  fork_revision: number | null;
  common_prefix: number;
  rows: DiffRow[];
  interventions: Intervention[];
}

export interface AuditRow extends Intervention {
  project: string;
  run_slug: string;
  sample_id: number;
  scenario: string;
  condition: string;
  epoch: number;
  seat?: string | null;
}

export interface AuditPage extends Page<AuditRow> {
  facets: Record<string, Record<string, number>>;
}

export interface SearchHit {
  message: Message;
  project: string;
  run_slug: string;
  sample_id: number;
  scenario: string;
  condition: string;
  epoch: number;
  branch_key: string;
  /** Excerpt with the matched (stemmed) words between \u0001 and \u0002. */
  headline?: string;
}

export interface SearchResult {
  items: SearchHit[];
  total?: number;
  limit?: number;
}

export interface Comment {
  id: number;
  author: { login: string; avatar_url: string | null };
  target_type: "run" | "sample" | "branch" | "message";
  target_id: string;
  run_slug: string | null;
  project?: string;
  body: string;
  created_at: string;
  edited_at: string | null;
}

export interface ApiToken {
  id: number;
  name: string;
  prefix: string;
  scope: "full" | "upload";
  /** The project the token is bound to; null: every project its owner can open. */
  project: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface AdminStats {
  runs: number;
  blobs_bytes: number;
  disk: { total: number; used: number; free: number; pct: number };
  warn_pct?: number;
  refuse_pct?: number;
  projected_months_to_warn: number | null;
  per_run: { slug: string; project?: string; bytes: number }[];
  per_project?: ProjectUsage[];
}

export interface ProjectUsage {
  slug: string;
  name: string;
  bytes: number;
  runs: number;
  members?: number;
  last_run_at?: string | null;
  /** null: unlimited. */
  quota_bytes: number | null;
}

export interface AdminUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
  role: SiteRole;
  disabled: boolean;
  created_at: string;
  access_checked_at: string | null;
  projects?: { slug: string; role: Role; source: "repo" | "invite" }[];
}

/** A tag's colour name; the stylesheet maps each to a light and a dark theme colour. */
export type TagColor = "gray" | "blue" | "green" | "amber" | "red" | "violet" | "teal" | "pink";

/** One tag of a project: its vocabulary entry (`defined`), or a tag its highlights use that is not in it. */
export interface ProjectTag {
  tag: string;
  color: TagColor;
  description: string;
  /** Confirmed highlights that carry it. */
  count: number;
  defined: boolean;
}

export interface ProjectTags {
  items: ProjectTag[];
  colors: TagColor[];
}

export interface HighlightAuthor {
  /** `agent`: proposed by an agent (docs/specs/05-agents.md), named by its handle. */
  kind: "user" | "agent";
  login: string;
  avatar_url: string | null;
}

/** A quote from a transcript saved with tags and a note (`GET /api/highlights`). */
export interface Highlight {
  id: number;
  project: string;
  run_slug: string;
  run_name: string | null;
  sample_id: number;
  scenario: string;
  condition: string;
  epoch: number;
  branch_key: string;
  seq_from: number;
  seq_to: number;
  /** The transcript view `seq_from` is in, and whose conversation for kind `agent`. */
  kind: MessageKind;
  agent: string | null;
  quote: string;
  /** Where the quote is in message `seq_from`'s content, when it was found there. */
  quote_start: number | null;
  quote_end: number | null;
  tags: string[];
  note: string;
  author: HighlightAuthor;
  /** The MCP client it came through, when not the web app. */
  via: string | null;
  /** Proposals (from an agent or an MCP client) wait for a person to confirm them. */
  confirmed: boolean;
  confirmed_by: string | null;
  created_at: string;
  updated_at: string;
  /** Absolute link to the message. */
  url: string;
}

export interface HighlightFacets {
  tags: Record<string, number>;
  runs: { slug: string; name: string | null; count: number }[];
  scenarios: Record<string, number>;
  authors: Record<string, number>;
  /** Proposals waiting for a person. */
  unconfirmed: number;
}

export interface HighlightPage extends Page<Highlight> {
  facets?: HighlightFacets;
}

export interface HighlightCreate {
  sample_id: number;
  branch_key: string;
  seq_from: number;
  seq_to?: number | null;
  quote?: string | null;
  quote_start?: number | null;
  quote_end?: number | null;
  tags?: string[];
  note?: string;
}

export type NotificationKind = "mention" | "reply" | "run_ready" | "regression" | "feedback_status" | "highlight_confirmed" | "saved_search";

/** Something the caller should know about. `payload` depends on `kind` (docs/SPEC.md "Notifications"). */
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  project: string | null;
  payload: Record<string, unknown>;
  /** A path in the web app. */
  url: string;
  created_at: string;
  read_at: string | null;
}

export interface NotificationPage extends Page<AppNotification> {
  /** The bell's count: unread notifications of the kinds shown on the web. */
  unread: number;
}

export interface NotificationPrefs {
  email: string | null;
  /** False when the server sends no email (COSMOS_SMTP_URL and COSMOS_MAIL_FROM unset). */
  email_available: boolean;
  items: { kind: NotificationKind; web: boolean; email: boolean }[];
}

/** The search page's state, as a saved search stores it. */
export interface SearchQuery {
  mode?: "messages" | "events";
  q?: string;
  run?: string | null;
  scenario?: string | null;
  condition?: string | null;
  author?: "agent" | "auditor-as" | "auditor" | null;
  agent?: string | null;
  kind?: "chat" | "channel" | null;
  op?: string | null;
  outcome?: string | null;
  actor?: string | null;
  off_seat?: boolean | null;
}

export interface SavedSearch {
  id: number;
  project: string;
  name: string;
  query: SearchQuery;
  /** The worker runs it on every new run of the project and notifies its owner of hits. */
  notify: boolean;
  last_run_at: string | null;
  created_at: string;
  /** The search page showing it. */
  url: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function loginUrl(next: string): string {
  return `/auth/login?next=${encodeURIComponent(next)}`;
}

const MOCK = import.meta.env.VITE_MOCK === "1";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (MOCK) {
    const { mockRequest } = await import("./mock/server");
    return mockRequest<T>(method, path, body);
  }
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    const { pathname, search, hash } = window.location;
    window.location.assign(loginUrl(pathname + search + hash));
    throw new ApiError(401, "Signing in…");
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const data = (await res.json()) as { detail?: unknown };
      if (typeof data.detail === "string") detail = data.detail;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const get = <T>(path: string, query?: Query) => request<T>("GET", withQuery(path, query));
const enc = encodeURIComponent;

export interface ProjectCreate {
  slug: string;
  name: string;
  description?: string;
  repos?: string[];
}

export const api = {
  me: () => get<Me>("/api/me"),
  logout: () => request<void>("POST", "/auth/logout"),

  /** The projects the caller can open, oldest first (as in `Me.projects`). */
  projects: () => get<{ items: ProjectSummary[] }>("/api/projects"),
  project: (slug: string) => get<ProjectDetail>(`/api/projects/${enc(slug)}`),
  createProject: (body: ProjectCreate & { quota_bytes?: number | null }) => request<ProjectDetail>("POST", "/api/projects", body),
  patchProject: (
    slug: string,
    body: { name?: string; description?: string; settings?: Partial<ProjectSettings>; quota_bytes?: number | null },
  ) => request<ProjectDetail>("PATCH", `/api/projects/${enc(slug)}`, body),
  deleteProject: (slug: string) => request<void>("DELETE", `/api/projects/${enc(slug)}`),
  members: (slug: string) => get<{ items: ProjectMember[]; invites: ProjectInvite[] }>(`/api/projects/${enc(slug)}/members`),
  invite: (slug: string, github_login: string, role: Role) =>
    request<ProjectInvite>("POST", `/api/projects/${enc(slug)}/invites`, { github_login, role }),
  cancelInvite: (slug: string, id: number) => request<void>("DELETE", `/api/projects/${enc(slug)}/invites/${id}`),
  patchMember: (slug: string, userId: number, role: Role) =>
    request<ProjectMember>("PATCH", `/api/projects/${enc(slug)}/members/${userId}`, { role }),
  removeMember: (slug: string, userId: number) => request<void>("DELETE", `/api/projects/${enc(slug)}/members/${userId}`),
  addRepo: (slug: string, full_name: string) =>
    request<{ items: ProjectRepo[] }>("POST", `/api/projects/${enc(slug)}/repos`, { full_name }),
  removeRepo: (slug: string, full_name: string) =>
    request<{ items: ProjectRepo[] }>("DELETE", `/api/projects/${enc(slug)}/repos`, { full_name }),

  /** Newest first: the caller's own, or every request for site admins (100 at a time unless `limit`). */
  projectRequests: (status?: RequestStatus, limit?: number) => get<Page<ProjectRequest>>("/api/project-requests", { status, limit }),
  requestProject: (body: ProjectCreate & { reason: string }) => request<ProjectRequest>("POST", "/api/project-requests", body),
  approveRequest: (id: number, body: { slug?: string; name?: string; quota_bytes?: number | null } = {}) =>
    request<ProjectDetail>("POST", `/api/project-requests/${id}/approve`, body),
  declineRequest: (id: number, note?: string) => request<ProjectRequest>("POST", `/api/project-requests/${id}/decline`, { note }),

  prs: (project?: string) => get<{ items: PrSummary[] }>("/api/prs", { project }),
  commits: (query: Query) => get<Page<Commit>>("/api/commits", query),
  runs: (query: Query) => get<Page<RunSummary>>("/api/runs", query),
  run: (slug: string) => get<RunDetail>(`/api/runs/${enc(slug)}`),
  pin: (slug: string, pinned: boolean) => request<RunSummary>(pinned ? "POST" : "DELETE", `/api/runs/${enc(slug)}/pin`),
  fileUrl: (slug: string, path: string) => `/api/runs/${enc(slug)}/files/${path.split("/").map(enc).join("/")}`,

  sample: (id: number | string) => get<SampleDetail>(`/api/samples/${id}`),
  messages: (id: number | string, branch: string, query: Query) =>
    get<Page<Message>>(`/api/samples/${id}/branches/${enc(branch)}/messages`, query),
  events: (id: number | string, branch: string, includeReplayed = false) =>
    get<BranchEvents>(`/api/samples/${id}/branches/${enc(branch)}/events`, { include_replayed: includeReplayed }),
  timelines: (id: number | string) => get<{ items: Timeline[] }>(`/api/samples/${id}/timelines`),
  /** One value of the sample's Inspect store, as raw JSON (at most 1 MB; never one with a secret). */
  storeValue: (id: number | string, key: string) => get<unknown>(`/api/samples/${id}/store`, { key }),
  diff: (id: number | string, query: Query) => get<DiffResult>(`/api/samples/${id}/diff`, query),

  interventions: (query: Query) => get<AuditPage>("/api/interventions", query),
  search: (query: Query) => get<SearchResult>("/api/search", query),

  comments: (query: Query) => get<{ items: Comment[] }>("/api/comments", query),
  addComment: (body: { target_type: Comment["target_type"]; target_id: string; body: string }) =>
    request<Comment>("POST", "/api/comments", body),
  editComment: (id: number, body: string) => request<Comment>("PATCH", `/api/comments/${id}`, { body }),
  deleteComment: (id: number) => request<void>("DELETE", `/api/comments/${id}`),

  /** Newest first; `facets: 1` adds what the board's filters can pick. */
  highlights: (query: Query) => get<HighlightPage>("/api/highlights", query),
  /** The export download for the same filters (`format` md, csv or jsonl). */
  highlightExportUrl: (query: Query) => withQuery("/api/highlights/export", query),
  createHighlight: (body: HighlightCreate) => request<Highlight>("POST", "/api/highlights", body),
  patchHighlight: (id: number, body: { tags?: string[]; note?: string }) => request<Highlight>("PATCH", `/api/highlights/${id}`, body),
  deleteHighlight: (id: number) => request<void>("DELETE", `/api/highlights/${id}`),
  confirmHighlight: (id: number) => request<Highlight>("POST", `/api/highlights/${id}/confirm`),
  projectTags: (slug: string) => get<ProjectTags>(`/api/projects/${enc(slug)}/tags`),
  putProjectTags: (slug: string, items: Pick<ProjectTag, "tag" | "color" | "description">[]) =>
    request<ProjectTags>("PUT", `/api/projects/${enc(slug)}/tags`, { items }),

  notifications: (query: Query) => get<NotificationPage>("/api/notifications", query),
  markRead: (body: { ids: number[] } | { all: true }) => request<{ unread: number }>("POST", "/api/notifications/read", body),
  notificationPrefs: () => get<NotificationPrefs>("/api/notifications/prefs"),
  putNotificationPrefs: (body: { email?: string; items?: { kind: NotificationKind; web?: boolean; email?: boolean }[] }) =>
    request<NotificationPrefs>("PUT", "/api/notifications/prefs", body),

  savedSearches: (project?: string) => get<{ items: SavedSearch[] }>("/api/saved-searches", { project }),
  createSavedSearch: (body: { project: string; name: string; query: SearchQuery; notify: boolean }) =>
    request<SavedSearch>("POST", "/api/saved-searches", body),
  patchSavedSearch: (id: number, body: { name?: string; query?: SearchQuery; notify?: boolean }) =>
    request<SavedSearch>("PATCH", `/api/saved-searches/${id}`, body),
  deleteSavedSearch: (id: number) => request<void>("DELETE", `/api/saved-searches/${id}`),

  tokens: () => get<{ items: ApiToken[] }>("/api/tokens"),
  createToken: (name: string, scope: ApiToken["scope"], project?: string | null) =>
    request<ApiToken & { token: string }>("POST", "/api/tokens", { name, scope, project: project || undefined }),
  revokeToken: (id: number) => request<void>("DELETE", `/api/tokens/${id}`),

  adminStats: () => get<AdminStats>("/api/admin/stats"),
  adminUsers: () => get<{ items: AdminUser[] }>("/api/admin/users"),
  patchUser: (id: number, body: { role?: SiteRole; disabled?: boolean }) =>
    request<AdminUser>("PATCH", `/api/admin/users/${id}`, body),
};

export const MESSAGE_PAGE = 2000;

/**
 * Fetch every page of a branch's messages (the API pages them, up to 2000 at a time): the first page
 * tells the total, the rest are fetched in parallel. `onFirstPage` lets the caller draw early.
 */
export async function allMessages(
  id: number | string,
  branch: string,
  kind: MessageKind,
  onFirstPage?: (page: Page<Message>) => void,
  agent?: string | null,
): Promise<Page<Message>> {
  const limit = MESSAGE_PAGE;
  const first = await api.messages(id, branch, { kind, agent, offset: 0, limit });
  if (first.items.length < limit || first.items.length >= first.total) return first;
  onFirstPage?.(first);
  const offsets: number[] = [];
  for (let offset = limit; offset < first.total; offset += limit) offsets.push(offset);
  const rest = await Promise.all(offsets.map((offset) => api.messages(id, branch, { kind, agent, offset, limit })));
  return { items: [...first.items, ...rest.flatMap((page) => page.items)], total: first.total };
}
