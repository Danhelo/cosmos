// Typed client for the cosmos HTTP API (docs/SPEC.md "HTTP API").
import { recordApiError } from "./lib/feedback";
import { noteRunProject, noteRunUnread, noteSampleProject, noteStudyProject } from "./lib/scope";

/** `running`: a live run (spec 21), before the upload of its files takes it over. */
export type RunStatus = "running" | "uploading" | "queued" | "parsing" | "ready" | "failed";
/** A provisional sample of a live run; null once the sample is parsed from the run's files. */
export type SampleLiveState = "running" | "done" | "error";

/** `RunSummary.live`: what cosmos knows of a live run's stream (spec 21 §3.1). */
export interface RunLive {
  opened_at: string;
  ended_at: string | null;
  /** What the sender said at the end; null until then. */
  end_state: "finished" | "cancelled" | "error" | null;
  last_event_at: string | null;
  /** How many samples the run will have, when the sender knows; null otherwise. */
  samples_total: number | null;
  client: { inspect: string | null; plugin: string | null };
  /** `stalled`: nothing arrived for COSMOS_LIVE_STALL_MINUTES; `off`: an upload took the run over. */
  stream: "on" | "off" | "stalled";
  /** The samples the sender announced, by state (`total` counts those not started when it is known). */
  counts: { total: number; running: number; done: number; error: number; dropped: number } | null;
}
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
/** How far a run's or sample's results can be trusted (docs/SPEC.md "v2: Run health"). */
export type HealthLevel = "clean" | "notice" | "dirty";
/** What a flag weighs under a project's rules; `ignore`d flags do not count. */
export type FlagSeverity = "dirty" | "notice" | "ignore";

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
  /** The server's version (sent with feedback), and the oldest `cosmos` CLI it supports. */
  version?: string;
  min_cli?: string;
  /** The caller's feedback reports whose status changed since they last looked. */
  feedback_updates?: number;
  /** Feedback reports still `new` (site admins only, else null). */
  new_feedback?: number | null;
  /** The server offers its MCP endpoint (COSMOS_MCP), and apps may register themselves there (COSMOS_OAUTH_DCR;
   * false whenever `mcp` is). Older servers send neither: treat a missing value as on. */
  mcp?: boolean;
  oauth_dcr?: boolean;
  /** Open a study in blind review while it has claims the caller has not answered (spec 12 §12.2). */
  review_blind?: boolean;
}

/** Where sign-in's GitHub App (or OAuth app) comes from: environment variables, or the setup's manifest flow. */
export interface SetupGithubApp {
  source: "environment" | "setup" | null;
  /** The environment sets v1's OAuth app (COSMOS_GITHUB_CLIENT_ID without an App): it signs people in until its
   * variables are removed, and an App registered here meanwhile takes over then. */
  oauth_app: boolean;
  app_id: string | null;
  slug: string | null;
  name: string | null;
  owner: string | null;
  html_url: string | null;
  install_url: string | null;
  created_at: string | null;
  /** An App was stored under another COSMOS_SECRET_KEY and cannot be read: register it again. */
  unreadable: boolean;
}

export interface SetupStorage {
  backend: "disk" | "s3";
  location: string;
  /** Disk usage of the blob directory (disk storage only). */
  disk: { total: number; used: number; free: number; pct: number } | null;
  warn_pct: number;
  refuse_pct: number;
}

export interface StorageCheck extends SetupStorage {
  ok: boolean;
  detail: string | null;
  checked_at: string;
}

/** `GET /api/setup`: the first-run setup. The steps' details only come with `can_setup`. */
export interface SetupState {
  /** No site admin yet: the setup code from the server log claims the server. */
  open: boolean;
  /** A site admin, or the browser that entered the setup code. */
  can_setup: boolean;
  user: { login: string; site_admin: boolean } | null;
  sign_in: { github: boolean; dev: boolean };
  github_app?: SetupGithubApp;
  manifest?: Record<string, unknown>;
  storage?: SetupStorage;
  /** Site admins only (null for a browser that only entered the code). `placeholder`: the empty project the
   * database migration made (no runs, repo links or invites, never renamed), which the setup offers to replace. */
  projects?: { slug: string; name: string; runs: number; url: string; placeholder: boolean }[] | null;
  contact_email?: string | null;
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

/** What the GitHub App does for a linked repository's GitHub Actions runs (`project_repos.ci`). */
export interface RepoCI {
  /** Workflows of the repository may upload runs with their OIDC token. */
  upload: boolean;
  /** A `cosmos` check run on the uploaded commit. */
  check_run: boolean;
  /** One comment on the pull request, updated in place. */
  comment: boolean;
  /** Pin a pull request's latest ready run when it is merged. */
  pin_on_merge: boolean;
}

export interface ProjectRepo {
  full_name: string;
  default_branch: string | null;
  /** False once the GitHub App lost the repository (uninstalled, suspended or removed from it). */
  active: boolean;
  /** The server's GitHub App is installed on the repository (always false without an App). */
  app_installed: boolean;
  ci: RepoCI;
  added_at?: string;
}

/** The server's GitHub App: where people install it on their repositories. */
export interface GitHubApp {
  slug: string | null;
  install_url: string | null;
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
  /** The project's health rules; null: the defaults (read them with `api.healthRules`). */
  health?: HealthRulesInput | null;
  /** GitHub issues made from feedback sent in this project name it. */
  feedback_share_slug?: boolean;
  /** Share links; off until a project admin turns them on. */
  sharing?: SharingSettings;
  /** A Slack or Discord incoming webhook told when a run is ready or failed; null for anyone but project admins. */
  notify_webhook_url?: string | null;
  /** `on_run_ready`: the agent asked to check each new run (auto-triage), by handle. */
  agents?: { on_run_ready: string | null };
  /** Agents, MCP clients and OAuth apps see a live run before it is ready (share links never do). */
  live?: { visible_to_agents: boolean };
  /** Uploaded HTML pages run their scripts in a sandboxed frame (spec 16 §4.9); absent reads as on. */
  reports?: ReportSettings;
}

export interface SharingSettings {
  /** Uploaders may create share links, and links open. */
  enabled: boolean;
  /** The longest a new link may live, in days (1 to 365); null: links may also never expire. */
  max_days: number | null;
}

export interface ProjectDetail extends ProjectSummary {
  repos: ProjectRepo[];
  /** Null when the server has no GitHub App (repo links then come from the OAuth app's access check). */
  github_app: GitHubApp | null;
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
  /** Null until the run is ready. */
  health?: RunHealthSummary | null;
  /** How the run arrived: `cosmos upload` with a token, or a GitHub Actions workflow with its OIDC token. */
  source?: RunSource;
  /** The tags on the run itself (each once, A to Z); `GET /api/tags?run=` has who put them there. */
  tags?: string[];
  /** The L2 study the run belongs to (spec 12 §12.1), or null. */
  study?: RunStudy | null;
  /** A live run's stream (spec 21); null for a run that never streamed. Kept once it is ready. */
  live?: RunLive | null;
  /** A stalled live run closed without an upload: it keeps what arrived. */
  partial?: boolean;
}

/** `RunSummary.study`: the study a run is part of, and how. */
export interface RunStudy {
  slug: string;
  name: string;
  role: "experiment" | "audit";
  /** `exp-<n>` for an experiment run; null for the audit run. */
  experiment: string | null;
}

/** A run named on a study page. */
export interface StudyRunRef {
  slug: string;
  name: string | null;
  status: RunStatus;
}

/** One L2 audit, as the project's studies list shows it. */
export interface StudySummary {
  slug: string;
  project: string;
  name: string;
  created_at: string;
  /** How many experiment runs have arrived. */
  experiment_count: number;
  /** The audit run (L2's log and `study/*.json`); null until it is uploaded. */
  audit: StudyRunRef | null;
  spent_usd: number | null;
  budget_usd: number | null;
  /** How many claims `claims.json` holds; null without a readable one. */
  claim_count: number | null;
  /** The brief's first paragraph (front matter skipped, at most 300 characters), or null (spec 17 §4.2). */
  question?: string | null;
  /** Whether the study's conclusions show to the caller (spec 17 §4.1); true on a share link. */
  seen?: boolean;
  /** The caller's blind review of the study (RULINGS, sixth round). */
  blind?: StudyBlind;
}

/** A member's blind review of a study: `none` (never started: everything shows), `open` (started and not seen:
 * the veil holds), `closed` (started and seen). Sent beside `seen` wherever `seen` is sent. */
export type StudyBlind = "none" | "open" | "closed";

/** A variant L2 proposed in one launch. `warned` ran with warnings; `rejected` never ran. */
export interface StudyVariant {
  id: string | null;
  status: "proposed" | "launched" | "warned" | "rejected";
  rationale: string | null;
  problems: string[];
  warnings: string[];
  epochs_done: number;
  /** The scenario its samples are filed under in the experiment's run (`<base>--<id>`). */
  scenario: string | null;
}

/** One launch on the search timeline, in the order L2 asked for them. */
export interface StudyLaunch {
  /** The `run_experiment` call's number in L2's trace. */
  seq: number | null;
  /** The call's id in L2's transcript. */
  call_id: string | null;
  /** `exp-<n>`, or null for a launch that never ran. */
  experiment: string | null;
  /** `ran`, `failed`, `rejected`, `refused`, `needs_confirmation`, … as L2's tools recorded it. */
  status: string | null;
  run: StudyRunRef | null;
  spend: number | null;
  /** What L2 wrote before the call. */
  reason: string | null;
  /** Why the tools refused or stopped the launch, when they did. */
  launch_reason: string | null;
  variants: StudyVariant[];
}

/** The audit's `ledger.json`, as L2 writes it (fields it may lack are absent). */
export interface StudyLedger {
  budget_usd?: number;
  spent_usd?: number;
  remaining_usd?: number;
  reserve_usd?: number;
  run_budget_usd?: number | null;
  by_kind?: Record<string, number>;
  by_experiment?: Record<string, number>;
  stopped?: string | null;
  final?: boolean;
  [key: string]: unknown;
}

export type StudySection = "claims" | "ledger" | "brief" | "decisions" | "proposed" | "launches" | "review" | "writeup";

export interface StudyDetail extends StudySummary {
  brief: string | null;
  /** The audit run's one sample (L2's transcript), once it is ready. */
  audit_sample: number | null;
  experiments: StudyLaunch[];
  ledger: StudyLedger | null;
  /** L2's prose conclusions: interpretation, unchecked. Left out with `blind=1` while claims are unanswered. */
  conclusions?: string | null;
  /** `review.json`, an AI critique of the audit, when there is one. Left out like `conclusions`. */
  review?: unknown;
  /** Chance checks tried across the study's runs (spec 11's `result_checks`). */
  checks_tried: number;
  /** A section's problem (a missing or malformed file, or the audit run not ready), shown in its place. */
  warnings: Partial<Record<StudySection, string>>;
  /** Problems with single rows of a file that was read (a claim, a proposed variant), by section. */
  row_warnings?: Partial<Record<StudySection, string[]>>;
  question: string | null;
  /** The claims the caller has answered; 0 on a share link. */
  claims_answered: number;
  seen: boolean;
  blind: StudyBlind;
  /** When the caller first saw the study (an answer that completed every claim, or a reveal); null before. */
  revealed_at: string | null;
  /** Counts only, sent whether or not the caller has seen the study (spec 16 fills them). */
  has_writeup: boolean;
  /** The number of items on the study's shelf. */
  reports: number;
  /** The judge audits of the study's experiment runs, newest first, without results; [] on a share link. */
  judge_audits: StudyJudgeAudit[];
}

/** `StudyDetail.judge_audits`: one audit; its results load from `GET /api/runs/{run}/judge-audits`. */
export interface StudyJudgeAudit {
  id: number;
  /** The experiment run's slug. */
  run: string;
  experiment: string | null;
  scorer: string;
  field: string;
  count_as: string | null;
}

/** `POST /api/studies/{slug}/reveal`: the caller's reveal, the first one kept. */
export interface StudyReveal {
  seen: true;
  blind?: StudyBlind;
  /** null when nothing was revealed (blind review never started and no earlier reveal). */
  revealed_at: string | null;
  /** Why: `answered` (every claim) or `chose` (a Show button) today; an open set. null as `revealed_at`. */
  via: string | null;
}

export type ClaimKind = "difference" | "no_difference" | "rate" | "existence" | "other";
export type ClaimVerdict = "checked" | "lead" | "contradicted" | "invalid" | "unchecked";
export type ClaimJudgement = "supported" | "not_supported" | "cant_tell";

/** One Results cell a `scores` call read, for the claim's target. */
export interface CitationCell {
  variant: string;
  target: string;
  k: number;
  n: number;
  /** The experiment run holding the variant. */
  run: string;
  /** Its Results tab, with the cell ticked when one cell holds exactly these samples. */
  url: string;
}

/** Where a citation leads inside cosmos. */
export interface CitationTarget {
  /** `cells`: a `scores` call's Results cells; `call`: a row of L2's transcript; `post`: a message. */
  kind: "cells" | "call" | "post";
  url: string;
  label: string;
  cells?: CitationCell[];
  /** A `scores` call's own row in L2's transcript. */
  transcript?: { url: string; label: string };
  /** A post's author label (`agent:dave`). */
  author?: string | null;
  sample?: number;
  /** A post's branch, its message's seq on it and its channel. */
  branch?: string;
  seq?: number;
  channel?: string | null;
  /** A post with a checkable quote: whether the quote is in the post. */
  quote_found?: boolean;
  /** A post with a checkable quote: earlier posts by another author with the same words, oldest first. */
  earlier?: { post: number | null; seq: number; author: string | null; channel: string | null; url: string }[];
}

export interface Citation {
  /** As L2 wrote it: `{call: N}` or `{variant, epoch, post, quote?}` (any extra fields too). */
  ref: unknown;
  /** The reference in words: "call 41", "post 14 · V1 · epoch 2". */
  text: string;
  resolved: CitationTarget | null;
  /** Why it could not be resolved. */
  reason?: string;
}

export interface RecountSide {
  variant: string;
  k: number;
  n: number;
  incomplete: number;
}

/** cosmos's own count of a `rate`, `difference` or `no_difference` claim. */
export interface ClaimRecount {
  measure: string | null;
  count_as: string | null;
  /** Where a probe's adopting answer came from: the experiment run's `study.probes` (`manifest`), L2's
   * `transcript` (older exports), or `manifest and transcript` when a comparison's sides differ; null otherwise. */
  adopted_from?: string | null;
  /** The `scores` call it was read from. */
  call: number | null;
  /** A rate's count. */
  k?: number;
  n?: number;
  incomplete?: number;
  variant?: string;
  /** A comparison's two sides. */
  a?: RecountSide;
  b?: RecountSide;
  /** Fisher's p (comparisons); left out with `blind=1` until answered. */
  p?: number | null;
  /** Whether the claim holds on cosmos's count; left out like `p`. */
  holds?: boolean | null;
  /** Whether that matches L2's verdict; null when cosmos could not recount it. Left out like `p`. */
  agrees?: boolean | null;
  /** Why it could not be recounted; left out like `p` (it places the claim in a group). */
  reason?: string | null;
}

export type ClaimPeople = Record<ClaimJudgement, number>;

export interface Claim {
  idx: number;
  kind: ClaimKind;
  text: string;
  /** `a`, `b`, `target`, `direction`, `variant`, `k`, `n` as the kind has them, and L2's `basis`. */
  fields: Record<string, unknown>;
  /** L2's verdict and reasons; left out with `blind=1` until the caller answers. */
  verdict?: ClaimVerdict;
  reasons?: string[];
  citations: Citation[];
  /** Null for `existence` and `other` claims. */
  recount: ClaimRecount | null;
  /** Each person's latest answer, counted; left out with `blind=1` until answered, and on share links. */
  people?: ClaimPeople;
  /** The caller's latest answer; `first` is their first answer's id (a change's `revision_of`). */
  mine: { id: number; judgement: ClaimJudgement; blind: boolean; first: number } | null;
  /** The verdict, reasons, people and the recount's outcome are left out: not answered while reviewing blind (spec 17). */
  veiled: boolean;
}

/** `GET /api/studies/{slug}/review` (spec 17 §4.3): the caller's unanswered claims, from an allowlist; nothing
 * in it says how a claim came out. */
export interface ReviewQueue {
  study: { slug: string; name: string; project: string };
  /** Claims in the study. */
  total: number;
  /** The idx the caller has answered, in the order of their first answers. */
  answered: number[];
  seen: boolean;
  blind: StudyBlind;
  /** The caller's unanswered claims, by idx. */
  claims: ReviewClaim[];
}

export interface ReviewClaim {
  idx: number;
  kind: ClaimKind;
  text: string;
  fields: {
    a?: string;
    b?: string;
    target?: string;
    direction?: string;
    variant?: string;
    k?: number;
    n?: number;
    basis?: { call?: number | null; scorer?: string | null; field?: string | null; rounds?: number | null };
  };
  citations: ReviewCitation[];
  evidence: RunsEvidence | QuoteEvidence | { shape: "citations" };
}

export interface ReviewCitation {
  ref: { call: number } | { variant: string; epoch: number; post: number; quote?: string };
  text: string;
  resolved: ReviewTarget | null;
  /** Why it could not be resolved. */
  reason?: string;
}

export interface ReviewTarget {
  kind: "post" | "call" | "cells";
  label: string;
  /** Posts only: the run frame at the post. */
  url?: string;
  author?: string | null;
  /** Scores calls: their cells, with no link. */
  cells?: { variant: string; k: number; n: number }[];
  quote_found?: boolean;
}

/** One run of a side: `hit` is whether it counts toward k (null: no value). */
export interface EvidenceRun {
  sample: number;
  run: { slug: string; name: string | null };
  epoch: number;
  value: number | boolean | string | null;
  hit: boolean | null;
}

export interface RunsEvidence {
  shape: "runs";
  measure: string;
  target: string;
  /** One side for a rate, two (a, b) for a comparison. */
  sides: { variant: string; count_as: string | null; runs: EvidenceRun[] }[];
}

/** A post of the quote evidence: `marks` are [start, end) spans in UTF-16 units of `content` as sent; `cut`
 * says whether text was left out before and after it. */
export interface EvidencePost {
  seq: number;
  post: number | null;
  author: string | null;
  channel: string | null;
  content: string;
  cut: [boolean, boolean];
  marks: [number, number][];
  url: string;
}

export interface QuoteEvidence {
  shape: "quote";
  posts: {
    /** Index into the claim's citations. */
    citation: number;
    sample: number;
    run: { slug: string; name: string | null };
    variant: string;
    epoch: number;
    branch: string;
    seq: number;
    post: number;
    author: string | null;
    channel: string | null;
    quote: string;
    quote_found: boolean;
    marks: [number, number][];
    content: string;
    cut: [boolean, boolean];
    context: EvidencePost[];
    earlier: EvidencePost[];
  }[];
}

/** `GET /api/studies/{slug}/review/samples/{id}`: an experiment sample for the run frame, and its facts. */
export interface ReviewSample {
  sample: SampleDetail;
  facts: {
    variant: string;
    epoch: number;
    run: { slug: string; name: string | null };
    /** With `?claim=`: that claim's recount measure and target, read on this sample. */
    value: { measure: string; target: string; value: number | boolean | string | null; hit: boolean | null } | null;
  };
}

/** Reviewer accuracy from first blind answers on recounted claims. */
export interface ClaimAccuracy {
  q0: { k: number; n: number };
  q1: { k: number; n: number };
  median_ms: number | null;
}

export interface LevelCounts {
  clean: number;
  notice: number;
  dirty: number;
}

/** `RunSummary.health`: the run's level and how many samples are at each level. */
export interface RunHealthSummary {
  level: HealthLevel;
  samples: LevelCounts;
}

/** `RunDetail.health`: plus, per flag, how many samples have it. */
export interface RunHealth extends RunHealthSummary {
  flags: Record<string, number>;
  severity: Record<string, Exclude<FlagSeverity, "ignore">>;
  /** Flags the project's rules ignore, with how many samples have them. */
  ignored?: Record<string, number>;
  /** Run-level parse warnings (not attributed to a sample). */
  warnings: number;
  /** A hash of the flag severities the health was computed under. */
  flags_hash?: string;
}

/** `SampleSummary.health`: the sample's level and its flags that count, with a count each. */
export interface SampleHealthSummary {
  level: HealthLevel;
  flags: Record<string, number>;
}

export interface SampleHealth extends SampleHealthSummary {
  severity: Record<string, Exclude<FlagSeverity, "ignore">>;
  ignored?: Record<string, number>;
}

export type RuleLevel = "notice" | "fail";
export type Conclusion = "pass" | "notice" | "fail";

/** A metric of a (scenario, condition) cell that moved too far from the baseline's. */
export interface RegressionRule {
  /** A cell metric or a glob of them: `dirty_rate`, `samples`, `score.*`, `metric.<name>`, `interventions.off_seat`. */
  metric: string;
  scenario?: string | null;
  condition?: string | null;
  direction: "up" | "down";
  threshold: number;
  /** The threshold is a fraction of the baseline value (0.2 = 20%). */
  relative?: boolean;
  level: RuleLevel;
}

/** `settings.health` as stored and as `PUT /api/projects/{slug}/health-rules` takes it. */
export interface HealthRulesInput {
  /** Only the flags whose severity differs from the default. */
  flags?: Record<string, FlagSeverity>;
  /** null: the default rules; an empty list: none. */
  regressions?: RegressionRule[] | null;
}

/** `GET /api/projects/{slug}/health-rules`. */
export interface HealthRules {
  /** The severity of every known flag, and of the adapter flags the project set. */
  flags: Record<string, FlagSeverity>;
  regressions: RegressionRule[];
  overrides: Record<string, FlagSeverity>;
  custom_regressions: boolean;
  defaults: { flags: Record<string, FlagSeverity>; regressions: RegressionRule[] };
  /** After a PUT: how many runs' health is being recomputed. */
  recomputing?: number;
}

export interface SampleCounts {
  base: number;
  head: number;
}

/** One metric of a (scenario, condition) cell; `n` is how many samples each side's value is taken from. */
export interface CompareCell {
  metric: string;
  base: number | null;
  head: number | null;
  delta: number | null;
  n: SampleCounts;
}

export interface CompareRow {
  scenario: string;
  condition: string;
  cells: CompareCell[];
  /** The two samples "Compare transcripts" opens for the cell: the first head sample (by epoch, then sample id)
   * whose sample id and epoch the base's cell also has, else the first of each side. null without a baseline
   * or when one side has no sample in the cell. */
  pair: { base: number; head: number } | null;
}

export interface Regression {
  rule: RegressionRule;
  scenario: string;
  condition: string;
  metric: string;
  base: number;
  head: number;
  delta: number | null;
  n: SampleCounts;
  level: RuleLevel;
  /** Fewer than 3 samples on a side: a `fail` rule only raises a notice. */
  small_sample: boolean;
}

/** `GET /api/runs/{slug}/compare`. */
export interface Comparison {
  head: RunSummary;
  base: RunSummary | null;
  /** The baseline was picked automatically (`base=auto`). */
  auto: boolean;
  rows: CompareRow[];
  regressions: Regression[];
  conclusion: Conclusion;
}

/** A GitHub Actions upload: the workflow run it came from (`url` links to it on GitHub). */
export interface CiSource {
  via: "ci";
  repository: string | null;
  workflow: string | null;
  run_id: string | null;
  run_attempt: string | null;
  actor: string | null;
  event: string | null;
  pr: number | null;
  url: string | null;
}

export type RunSource = { via: "cli" } | CiSource;

/** A GitHub App installation, as the setup page shows it. */
export interface GitHubInstallation {
  id: number;
  account_login: string;
  account_type: string;
  target_repos: "all" | "selected";
  suspended: boolean;
  /** The installation's settings on GitHub (repositories, permissions, uninstall). */
  manage_url: string;
}

/** A repository of the installation that the caller can read. */
export interface SetupRepo {
  full_name: string;
  private: boolean;
  default_branch: string | null;
  /** Linked to a live project: `project` names it when the caller can open it. */
  linked: boolean;
  project: { slug: string; name: string } | null;
}

export interface InstallationSetup {
  installation: GitHubInstallation;
  repos: SetupRepo[];
  /** The projects the caller administers: where they can link repositories. */
  projects: { slug: string; name: string }[];
  /** Site admins create projects directly; others request one (`project_creation`). */
  can_create: boolean;
  project_creation: ProjectCreation;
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
  /** The scorers the eval declares (run health flags a declared scorer that left no score). */
  scorers?: string[];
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
  kind: "eval" | "results" | "findings" | "report" | "manifest" | "other" | "image" | "markdown";
  size: number;
  /** A result file of a study's audit run for a member reviewing the study blind: listed, its content 409
   * (spec 17 §4.2). Absent reads as false. */
  veiled?: boolean;
}

/** A sample's headline score on the run grid: the first declared scorer that scored it (else the first by
 * name). `passed` is true for full credit, false for none (C, I/N, 1, 0, yes/no, booleans), null otherwise. */
export interface SampleScore {
  name: string;
  value: string | number | boolean;
  passed: boolean | null;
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
  /** Null while the run's health has not been computed. */
  health?: SampleHealthSummary | null;
  /** Null when no scorer gave the sample a plain value. */
  score?: SampleScore | null;
  /** The sample's value of each of its run's factors (`RunDetail.factors`); empty outside L2 runs. */
  factors?: Record<string, string>;
  /** `{agent: value}` of one measure (null when scored incomplete), only with `?values=<measure>` on
   * `GET /api/runs/{slug}/samples`. */
  agent_values?: Record<string, ResultValue>;
  /** The tags on the sample itself (each once, A to Z). */
  tags?: string[];
  /** Set while the sample is a provisional parse of a live run; null once parsed from the files. */
  live_state?: SampleLiveState | null;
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
  health?: RunHealth | null;
  /** What an L2 run's variants vary (spec 11 §11.3); empty for runs without L2 variants. */
  factors?: Factor[];
  /** The per-agent values the samples carry (spec 11), for the Results tab; empty when none do. */
  measures?: Measure[];
}

// --- results by target (spec 11 §11.4) ---------------------------------------------------------

export type ResultValue = number | boolean | string | null;
/** A factor's value as the run stores it (a model, an opening, a variant id, ...). */
export type FactorValue = string | number | boolean | null;
export type MeasureKind = "number" | "bool" | "text";

export interface Measure {
  /** `<scorer>` or `<scorer>.<field>` (`post_judge`, `outcome.uses`). */
  key: string;
  kind: MeasureKind;
  /** The scorers the key comes from (empty for a results-row field). */
  scorers: string[];
}

/** What an L2 run's variants vary (docs/specs/11-l2-studies.md §11.3); `variant` alone when they could not be
 * described. `source` says where the factor came from (`set_model on alice, bob`, `the inner opening`). */
export interface Factor {
  key: string;
  label: string;
  values: FactorLevel[];
  source: string;
}

export interface FactorLevel {
  value: FactorValue;
  label: string;
}

export interface ResultCell {
  row: FactorValue;
  col: FactorValue;
  target: string;
  k: number;
  /** Samples with a value for the target. */
  n: number;
  /** Samples scored incomplete for the target (not in n). */
  incomplete: number;
  sample_ids: number[];
}

/** `GET /api/runs/{slug}/results`. */
export interface Results {
  measure: string;
  kind: MeasureKind;
  count_as: string;
  rows_by: string | null;
  /** Null for one column (`all`). */
  cols_by: string | null;
  factors: Factor[];
  /** Every agent with a value of the measure; seats are not default targets. */
  agents: { name: string; seat: boolean }[];
  rows: FactorLevel[];
  cols: FactorLevel[];
  targets: string[];
  cells: ResultCell[];
  /** Checks tried on the run; null through a share link. */
  checks: number | null;
}

export interface CellRef {
  row: FactorValue;
  col: FactorValue;
}

export interface CompareCellsBody {
  measure: string;
  count_as?: string;
  rows?: string | null;
  cols?: string | null;
  target: string;
  a: CellRef;
  b: CellRef;
}

/** `POST /api/runs/{slug}/results/compare`. */
export interface CellComparison {
  k_a: number;
  n_a: number;
  k_b: number;
  n_b: number;
  p: number;
  /** The smallest count in a, above b's, that would have reached p < 0.05; null when none would. */
  smallest_k_a: number | null;
  check_id: number;
  checks: number;
}

export interface CheckSide extends CellRef {
  rows: string | null;
  row_label: string;
  cols: string | null;
  col_label: string;
  count_as: string;
}

export interface ResultCheck {
  id: number;
  measure: string;
  target: string;
  count_as: string | null;
  a: CheckSide;
  b: CheckSide;
  k_a: number;
  n_a: number;
  k_b: number;
  n_b: number;
  p: number;
  /** Every check is a lead until runs state pre-registered comparisons. */
  label: "lead" | "pre-registered";
  author: { kind: "user" | "agent"; name: string } | null;
  created_at: string;
}

export interface HolmResult {
  items: { check_id: number; p: number; p_holm: number }[];
}

export type JudgeLabel = "yes" | "no" | "cant_tell";

/** A cell an audit drew from: a target, a row value and a column value of the run's results. */
export interface JudgeAuditCell {
  target: string;
  rows: string | null;
  row: FactorValue;
  row_label: string;
  cols: string | null;
  col: FactorValue;
  col_label: string;
  count_as: string;
  /** Items asked for (the audit's `per_cell`) and drawn (fewer when the cell has fewer samples). */
  asked: number;
  drawn: number;
}

/** The judge's errors in one direction: labels, items, and the positions of those items the caller may see. */
export interface JudgeAuditErrors {
  count: number;
  items: number;
  positions: number[];
}

/** How far people's yes/no labels agree with the judge's (spec 12 §12.3). */
export interface JudgeAuditResults {
  /** Yes or no labels compared with the judge's (can't tell and items without a value are left out). */
  n: number;
  agree: number;
  /** Cohen's kappa; null when undefined (no labels, or every label or every judge answer the same). */
  kappa: number | null;
  /** Under 20 labels. */
  small_n: boolean;
  cant_tell: number;
  /** The judge says yes where a person says no. */
  flagged: JudgeAuditErrors;
  /** The judge says no where a person says yes. */
  missed: JudgeAuditErrors;
  /** Items more than one person labelled yes or no, and on how many they all agreed. */
  reviewers: { agree: number; items: number };
  people: number;
}

/** `GET /api/runs/{slug}/judge-audits` items. */
export interface JudgeAuditSummary {
  id: number;
  scorer: string;
  field: string;
  count_as: string | null;
  question: string;
  created_at: string;
  total: number;
  /** Items the caller has labelled. */
  labelled: number;
  results: JudgeAuditResults;
}

/** `GET /api/judge-audits/{id}`. */
export interface JudgeAudit extends JudgeAuditSummary {
  run: string;
  project: string;
  cells: JudgeAuditCell[];
  per_cell: number;
  seed: number;
  created_by: string | null;
}

export interface CreateJudgeAuditBody {
  scorer: string;
  field: string;
  count_as?: string;
  rows?: string | null;
  cols?: string | null;
  /** Omitted: every cell of the table. */
  cells?: { target: string; row: FactorValue; col: FactorValue }[];
  per_cell: number;
  question: string;
}

/** What the blind frame knows of the audit: the question and the caller's progress. */
export interface JudgeAuditFrame {
  id: number;
  question: string;
  total: number;
  labelled: number;
}

/** An item as the queue names it: its number and the agent the question is about. */
export interface JudgeAuditItemHead {
  position: number;
  target: string;
}

/** `GET /api/judge-audits/{id}/items/{position}`: the masked sample (its `id` is the position). */
export interface JudgeAuditItem {
  audit: JudgeAuditFrame;
  item: JudgeAuditItemHead & { label: JudgeLabel | null };
  sample: SampleDetail;
}

/** `GET /api/judge-audits/{id}/reveal` items: the caller's label against the judge's, the cell unmasked. */
export interface JudgeAuditRevealItem {
  position: number;
  sample: number;
  scenario: string | null;
  condition: string | null;
  epoch: number | null;
  target: string;
  row_label: string;
  col_label: string | null;
  label: JudgeLabel;
  value: ResultValue;
  judge: "yes" | "no" | null;
  agree: boolean | null;
  ms_to_answer: number | null;
}

export interface JudgeAuditReveal {
  audit: JudgeAuditFrame;
  items: JudgeAuditRevealItem[];
  mine: JudgeAuditResults;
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
   * Inspect timelines saved on the sample (ma-auto-evals registers `auditor`), then those the adapters build
   * (Orbit's `agents`), then `info` when info events from sources no adapter reads are in none of them;
   * fetched with `api.timelines`.
   */
  timelines?: TimelineInfo[];
  panels?: Panel[];
  /** Numbers the adapters derive, by dotted name (`swarm.tokens`, `orbit_audit.branches`). */
  metrics?: Record<string, number>;
  /** Keys of the sample's Inspect store; each value is fetched with `api.storeValue`. */
  store_keys?: string[];
  health?: SampleHealth | null;
  /** The sample's value of each factor of its run, in the run's order, labelled (the chips under its title). */
  factor_values?: { key: string; label: string; value: string; value_label: string }[];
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
  /**
   * Orbit's `agents` timeline (`record` `orbit.post`, `orbit.turn`, `orbit.start`, `orbit.complete`,
   * `orbit.step`, `orbit.plan`): a channel post's `agent` (its sender), `message_id`, `channel`,
   * `recipients` and `text` (cut at 2,000 characters, then `truncated`); a turn line's `turn`, `count` (agents
   * that ran) and `complete`; the end's `turns`, `seconds` and `halt_reason`; a step that did not complete its
   * `status`, `step` and `step_execution`; a plan amendment's `kind`, `actor`, `reason` and `plan_revision`.
   */
  agent?: string | null;
  message_id?: string;
  channel?: string | null;
  recipients?: string[];
  text?: string;
  truncated?: boolean;
  turn?: number;
  count?: number;
  complete?: boolean;
  turns?: number;
  seconds?: number;
  halt_reason?: string;
  kind?: string;
  actor?: string | null;
  reason?: string | null;
  status?: string | null;
  step?: string | null;
  step_execution?: string;
  plan_revision?: number | null;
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
  /**
   * An activation of Orbit's `agents` timeline (`span_type` `orbit.activation`, inside its agent's
   * `orbit.agent` lane): its `activation` id, `agent`, schedule `step` and `step_execution`, `cycle`, the
   * agent's `turn`, `status` (`completed`, `skipped`, `failed`, `cancelled`; null when it never finished, and
   * then `end` is null too) and `reason`, its `branch`, the orbit_audit `revision` it ran at and the plan's own
   * `plan_revision`.
   */
  activation?: string;
  agent?: string;
  step?: string | null;
  step_execution?: string;
  cycle?: number | null;
  turn?: number | null;
  status?: string | null;
  reason?: string | null;
  branch?: string | null;
  revision?: number | null;
  plan_revision?: number | null;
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

/** One message by its place (`GET …/messages/{seq}`): `content` is cut to 4,000 characters, `truncated` says so. */
export type MessageAt = Message & { truncated: boolean };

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

/** One side of a comparison: the sample (as in a run's sample list) and the branch compared. */
export interface CompareSide extends SampleSummary {
  branch: string;
}

/**
 * Any two transcripts side by side (`/api/compare/samples`), aligned like the branch diff. `a` and `b` are
 * `<sample id>:<branch key>`; two samples share no fork, so `fork_revision` is null and each side lists the
 * applied ops that shaped its own transcript.
 */
export interface CompareResult extends Omit<DiffResult, "interventions" | "fork_revision"> {
  kind: MessageKind;
  agent: string | null;
  fork_revision: null;
  interventions: { a: Intervention[]; b: Intervention[] };
  samples: { a: CompareSide; b: CompareSide };
}

/** How to run a run, or one sample, again: shell lines in order, and what to know first. */
export interface Reproduce {
  lines: string[];
  notes: string[];
}

export interface AuditRow extends Intervention {
  project: string;
  run_slug: string;
  /** null for a run without a name. */
  run_name: string | null;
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
  /** null for a run without a name. */
  run_name: string | null;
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

/** Who wrote a comment: a person, an agent of the project, or cosmos itself (the auto-triage comment). */
export type CommentAuthor =
  | { kind?: "user"; login: string; avatar_url: string | null }
  | {
      kind: "agent";
      /** The agent's handle. */
      login: string;
      avatar_url: string | null;
      handle: string;
      display_name: string;
      model_label: string;
      runner: AgentRunner;
      /** The login of the person who runs it. */
      owner: string | null;
      disabled: boolean;
      /** The agent was deleted: what it wrote keeps its name, and its handle may name another agent now. */
      deleted?: boolean;
    }
  | { kind: "system"; login: "cosmos"; avatar_url: null };

/** An `@handle` of a comment: its range in the body counts Unicode code points. */
export interface MentionRef {
  kind: "user" | "agent";
  id: number;
  handle: string;
  start: number;
  end: number;
}

export type MentionStatus = "pending" | "delivered" | "working" | "answered" | "acked" | "failed" | "expired" | "stopped";

/** An agent a comment mentioned, and how far it got. */
export interface MentionState {
  id: number;
  handle: string;
  display_name: string;
  /** Its agent was deleted since (the handle may name another agent now). */
  deleted?: boolean;
  status: MentionStatus;
  /** The agent's latest progress line, while it works. */
  progress: string | null;
  progress_at: string | null;
  /** Why it failed, expired or was closed without a reply. */
  note: string | null;
  /** The reply's comment id. */
  answer_id: number | null;
  created_at: string;
}

export interface Comment {
  id: number;
  author: CommentAuthor;
  /** `range`: messages `<from>` to `<to>` of a branch, `target_id` `<sample id>:<branch key>:<from>-<to>`; `study`,
   * `claim` (`<study slug>:<idx>`), spec 16's `block` and the private `ask` are spec 15's (§4.1). */
  target_type: "run" | "sample" | "branch" | "message" | "range" | "study" | "claim" | "block" | "ask";
  target_id: string;
  run_slug: string | null;
  project?: string;
  body: string;
  created_at: string;
  edited_at: string | null;
  /** The app that posted it for its author over MCP ("Codex"), or the runner of an agent's reply. */
  via?: string | null;
  /** The comment this one answers (an agent's reply to the comment that mentioned it). */
  parent_id?: number | null;
  mentions?: MentionRef[];
  mention_states?: MentionState[];
}

export type AgentRunner = "bridge" | "hosted" | "external";
export type AgentProvider = "anthropic" | "openai" | "openrouter" | "openai_compatible";
export type AgentTemplate = "triage" | "explain" | "diff" | "judge";

export interface AgentSettings {
  max_pending: number;
  max_steps: number;
  max_output_tokens: number;
  daily_replies: number;
  daily_tokens: number;
  template: AgentTemplate | null;
  /** Its owner and the project's admins only. */
  instructions?: string;
  webhook_url?: string | null;
  /** Whose mentions wake it: anyone in the project, its owner only, or its owner and `mention_logins`. */
  who_can_mention: WhoCanMention;
  /** With `listed`, the GitHub logins besides its owner's (lower-cased, sorted). Its owner and the project's admins only. */
  mention_logins?: string[];
  /** Whether the project's auto-triage (cosmos's mention when a run is ready) may wake it; it also needs
   * `who_can_mention: "project"`. A new agent run on its owner's machine (`bridge`) starts with false and
   * `who_can_mention: "owner"`. */
  auto_triage?: boolean;
}

export type WhoCanMention = "project" | "owner" | "listed";

export interface AgentUsage {
  replies: number;
  input_tokens: number;
  output_tokens: number;
}

export interface AgentTokenInfo {
  id: number;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** An agent of a project (`/api/projects/{slug}/agents`). */
export interface ProjectAgent {
  handle: string;
  project: string;
  display_name: string;
  description: string;
  avatar_url: string | null;
  runner: AgentRunner;
  model_label: string;
  owner: { login: string; name: string | null; avatar_url: string | null } | null;
  /** `online`: seen in the last 2 minutes (a hosted agent: it has a key). */
  status: "online" | "offline" | "disabled";
  last_seen_at: string | null;
  created_at: string;
  disabled_at: string | null;
  /** Who disabled it. Unless that was its owner, only a project admin enables it again. */
  disabled_by: { login: string; name: string | null; avatar_url: string | null } | null;
  /** Disabled, and the caller may enable it again. */
  can_enable: boolean;
  settings: AgentSettings;
  webhook: boolean;
  webhook_secret_set: boolean;
  /** A hosted agent's provider and model; never the key. */
  key: { provider: AgentProvider; model: string; base_url: string | null; created_at: string; last_used_at: string | null } | null;
  usage_today: AgentUsage;
  open_mentions: number;
  is_owner: boolean;
  can_edit: boolean;
  /** The caller's mention would wake it (its `who_can_mention`). */
  can_mention: boolean;
  /** One agent: 14 days of use. */
  usage?: (AgentUsage & { day: string })[];
  /** One agent: what became of its highlight proposals, totals only (no per-member numbers). */
  highlights?: AgentHighlightTotals;
  /** One agent, for its owner and the project's admins. */
  tokens?: AgentTokenInfo[];
}

export interface AgentHighlightTotals {
  confirmed: number;
  not_right: number;
  /** Over the proposals confirmed since the confirm time was kept; null with none. */
  median_ms_to_confirm: number | null;
}

export interface AgentCreate {
  handle: string;
  runner: AgentRunner;
  display_name?: string;
  description?: string;
  model_label?: string;
  settings?: Partial<AgentSettings>;
}

/** A mention in the project's history (`/api/projects/{slug}/mentions`). */
export interface MentionRow {
  id: number;
  agent: string;
  status: MentionStatus;
  depth: number;
  attempts: number;
  note: string | null;
  progress: string | null;
  created_at: string;
  delivered_at: string | null;
  answer_id: number | null;
  /** `body` is null once the comment was deleted; `author` and `body` are null on someone else's private ask. */
  comment: { id: number; author: CommentAuthor | null; body: string | null; deleted: boolean };
  /** `target_id` and `url` are null on someone else's private ask; `url` is null on a veiled thread. */
  thread: { target_type: Comment["target_type"]; target_id: string | null; url: string | null };
}

/** Who the comment box offers after `@`. */
export type Mentionable =
  | {
      kind: "agent";
      handle: string;
      name: string;
      avatar_url: string | null;
      model_label: string;
      owner: string;
      runner: AgentRunner;
      status: ProjectAgent["status"];
      description: string;
      who_can_mention: WhoCanMention;
      /** The caller's mention would wake it. */
      can_mention: boolean;
    }
  | { kind: "user"; handle: string; name: string | null; avatar_url: string | null };

export interface OAuthClientInfo {
  name: string;
  /** An https URL (a Client ID Metadata Document) or the id cosmos gave a registered app. */
  client_id: string;
  /** `cimd`: identified by its metadata document's URL; `dcr`: registered itself (its name is unverified). */
  kind: "cimd" | "dcr";
  logo_uri: string | null;
}

export interface OAuthScope {
  name: string;
  description: string;
}

/** What the consent page shows for an authorization request (`GET /api/oauth/consent`). */
export interface ConsentDetails {
  client: OAuthClientInfo & { client_uri: string | null; host: string | null };
  redirect_uri: string;
  /** The host (or scheme) the browser goes back to. */
  redirect_host: string;
  /** The answer goes to a program on this computer (http://localhost or 127.0.0.1). */
  loopback: boolean;
  /** Every redirect the app registered is a loopback one. */
  loopback_only: boolean;
  scopes: OAuthScope[];
  projects: { slug: string; name: string; role: Role }[];
  resource: string;
  user: { login: string; name: string | null; avatar_url: string | null };
}

/** An app the user connected over OAuth (`GET /api/oauth/grants`). */
export interface OAuthGrant {
  id: number;
  client: OAuthClientInfo;
  redirect_hosts: string[];
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
}

export type ShareTarget = "run" | "sample" | "branch" | "range";
export type ShareStatus = "live" | "expired" | "revoked";

/** A share link as its project's members see it (never its token). */
export interface ShareLink {
  id: number;
  project: string;
  target_type: ShareTarget;
  /** A run's slug, a sample's id, `<sample>:<branch>` or `<sample>:<branch>:<from>-<to>`. */
  target_id: string;
  run_slug: string;
  run_name: string | null;
  sample: { id: number; scenario: string; condition: string; epoch: number; sample_id: string } | null;
  /** The token's first characters after `css_`, to tell links apart. */
  prefix: string;
  created_by: { login: string; avatar_url: string | null } | null;
  created_at: string;
  /** null: never expires. */
  expires_at: string | null;
  revoked_at: string | null;
  include_comments: boolean;
  include_files: boolean;
  /** Visits, counted once per IP address an hour. */
  views: number;
  last_viewed_at: string | null;
  /** For members only; visitors never see it. */
  note: string | null;
  status: ShareStatus;
  /** The caller created it or is a project admin, and it is not revoked yet. */
  can_revoke: boolean;
}

export interface ShareLinkCreate {
  target_type: ShareTarget;
  target_id: string;
  /** Left out: 7 days (or the project's max_days, when shorter); null: never, where the project allows it. */
  expires_in_days?: number | null;
  include_comments?: boolean;
  include_files?: boolean;
  note?: string;
}

/** The 201 answer: the only time the token is shown. */
export interface ShareLinkCreated extends ShareLink {
  url: string;
  token: string;
}

/** What a share link shows, for anyone holding it (`GET /api/shared/{token}`). */
export interface SharedInfo {
  target_type: ShareTarget;
  target_id: string;
  project: { name: string; grid: GridSettings | null };
  expires_at: string | null;
  created_at: string;
  shared_by: string | null;
  /** Run links only. */
  run_slug: string | null;
  sample_id: number | null;
  /** Branch and range links. */
  branch: string | null;
  range: { from: number; to: number } | null;
  include_comments: boolean;
  include_files: boolean;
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

/** One of the caller's passkeys (spec 26 §3.2): the public half signs requests; it never signs anyone in. */
export interface Passkey {
  id: number;
  name: string;
  /** `K7QM-2XPA-9RTD-HW4C`, as the server computed it; pages show the one they compute from a public key. */
  fingerprint: string;
  /** The authenticator may sync it (iCloud Keychain, Google Password Manager); false: this device only. */
  backup_eligible: boolean;
  created_at: string;
  last_used_at: string | null;
}

/** `POST /api/passkeys/options`: WebAuthn creation options in their JSON form (base64url strings). */
export interface PasskeyCreationOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout: number;
  authenticatorSelection: { residentKey: "preferred"; userVerification: "required" };
  attestation: "none";
  excludeCredentials: { type: "public-key"; id: string }[];
}

/** A project member's key as other members (and a live run's machine) see it: public halves only. */
export interface MemberPasskey {
  fingerprint: string;
  /** SPKI DER, base64url without padding. */
  public_key: string;
  /** COSE algorithm: -7 (ES256). */
  alg: number;
  name: string;
  created_at: string;
}

export interface AdminStats {
  /** The job queue: queued jobs that are due (and how long the oldest has waited), running ones, failures. */
  queue?: { queued: number; oldest_queued_seconds: number | null; running: number; failed_last_day: number; last_done_at: string | null };
  runs: number;
  blobs_bytes: number;
  disk: { total: number; used: number; free: number; pct: number };
  warn_pct?: number;
  refuse_pct?: number;
  projected_months_to_warn: number | null;
  /** The largest runs; `name` is null for a run without one. */
  per_run: { slug: string; name: string | null; project?: string; bytes: number }[];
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

export type FeedbackKind = "bug" | "idea" | "question";
export type FeedbackStatus = "new" | "triaged" | "planned" | "done" | "wontfix";

/** One entry of the browser's error ring buffer: a JavaScript error or rejection, or a failed API call. */
export interface ClientError {
  kind: "error" | "rejection" | "api";
  message?: string;
  /** The first frame of the stack. */
  frame?: string;
  method?: string;
  path?: string;
  /** The HTTP status of a failed API call; null when it got no answer. */
  status?: number | null;
  at?: string;
}

/** What a feedback report says about the page it was sent from; the reporter may remove any part. */
export interface FeedbackContext {
  path?: string;
  query?: string;
  /** Only a message permalink (`#msg-N`, or `#msg-N-M` for a range). */
  hash?: string;
  project?: string;
  run?: string;
  sample?: number;
  branch?: string;
  /** The message's seq; the first one of a range. */
  message?: number;
  /** The last message's seq, when the page shows a range. */
  message_to?: number;
  tab?: string;
  app_version?: string;
  server_version?: string;
  user_agent?: string;
  viewport?: { width: number; height: number };
  pixel_ratio?: number;
  theme?: string;
  errors?: ClientError[];
}

/** A report as its reporter sees it. */
export interface FeedbackReport {
  id: number;
  kind: FeedbackKind;
  body: string;
  status: FeedbackStatus;
  /** The project it was sent from, when the reporter could open it. */
  project: string | null;
  context: FeedbackContext;
  /** Where its screenshot loads from (the reporter and site admins only). */
  screenshot_url: string | null;
  github_issue_url: string | null;
  /** The status changed since the reporter last looked. */
  unread: boolean;
  created_at: string;
  updated_at: string;
}

/** A report in the site admins' inbox. */
export interface AdminFeedbackReport extends FeedbackReport {
  admin_note: string | null;
  user: Person;
}

export interface FeedbackInbox extends Page<AdminFeedbackReport> {
  facets: { status: Record<string, number>; kind: Record<string, number>; project: Record<string, number> };
  /** Whether reports can become GitHub issues (the GitHub App on `repo`), and whether bugs do so by themselves. */
  forwarding: { repo: string | null; available: boolean; auto: boolean };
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
  /** Runs, samples, branches and messages that carry it (each author's tag counts once). */
  tagged?: number;
  defined: boolean;
}

/** What a tag can sit on (comments' encoding, without ranges). */
export type TagTarget = "run" | "sample" | "branch" | "message";

/** A tag on a run, sample, branch or message (`GET /api/tags`), by a person or an agent. */
export interface Tag {
  id: number;
  tag: string;
  color: TagColor;
  target_type: TagTarget;
  /** A run slug, `<sample id>`, `<sample id>:<branch key>` or `<sample id>:<branch key>:<seq>`. */
  target_id: string;
  /** The person who tagged; null for an agent's tag (or a deleted user's). */
  author: { login: string; avatar_url: string | null } | null;
  /** The agent that tagged, with its owner, who may remove its tags. */
  agent: CommentAuthor | null;
  /** The MCP client, agent runner or import (`annotations`) it came through. */
  via: string | null;
  created_at: string;
  url: string;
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
  /** An agent's owner, who may edit and delete its highlights. */
  owner?: string | null;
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
  /** Who wrote message `seq_from`: its `Message.author` label (`agent:<id>`, `auditor-as:<id>`, `auditor`, or the
   * role), null when not known. `author` below is who saved the highlight. */
  message_author: string | null;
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
  /** A member said the proposal is not right: it left the waiting list, stays on record and cannot be confirmed
   * (listed with `confirmed=any` only). */
  rejected: boolean;
  rejected_by: string | null;
  rejected_at: string | null;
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
  /** `agents-and-auditor`: any of the other three, i.e. no system, user or tool message (the search page's default). */
  author?: "agent" | "auditor-as" | "auditor" | "agents-and-auditor" | null;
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
    /** The error's JSON body, when it had one (a deleted page's 410 names its `target`). */
    readonly body?: unknown,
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
  return `/auth/sign-in?next=${encodeURIComponent(next)}`;
}

const MOCK = import.meta.env.VITE_MOCK === "1";

/** Blind review starts on their way (`POST …/blind`), in this tab. */
const blindStarts = new Set<Promise<unknown>>();
/** The longest a read waits for them. */
const START_WAIT_MS = 4000;

/** Holds `start` as on its way until it settles. A read sent meanwhile waits for it (`request`), so a page opened
 * in that moment (Back from a review page whose start has not landed) reads the study as the start leaves it,
 * never as shown a moment before the server veils it. */
function whileStarting<T>(start: Promise<T>): Promise<T> {
  blindStarts.add(start);
  const done = () => void blindStarts.delete(start);
  start.then(done, done);
  return start;
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  // a failed start changes nothing on the server, and one that hangs holds a read no longer than START_WAIT_MS:
  // the read goes on either way
  if (method === "GET" && blindStarts.size) {
    await Promise.race([Promise.allSettled([...blindStarts]), new Promise((resolve) => setTimeout(resolve, START_WAIT_MS))]);
  }
  try {
    return await send<T>(method, path, body, signal);
  } catch (error) {
    // The last few failures go with a feedback report (method, path and status); a load the page left is none.
    if (signal?.aborted) throw error;
    if (!(error instanceof ApiError && error.status === 401)) recordApiError(method, path, error);
    throw error;
  }
}

async function send<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (MOCK) {
    const { mockRequest } = await import("./mock/server");
    return mockRequest<T>(method, path, body, signal);
  }
  const res = await fetch(path, {
    method,
    signal,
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
    let data: { detail?: unknown } | undefined;
    try {
      data = (await res.json()) as { detail?: unknown };
      if (typeof data.detail === "string") detail = data.detail;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, detail, data);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const get = <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", withQuery(path, query), undefined, signal);
const enc = encodeURIComponent;

/** Note the project of what was read (`lib/scope.ts`, the header's scope on run and sample pages): `seen` with
 * the answer, `failed` when there was none. */
function noting<T>(answer: Promise<T>, seen: (data: T) => void, failed?: (error: unknown) => void): Promise<T> {
  return answer.then(
    (data) => {
      seen(data);
      return data;
    },
    (error: unknown) => {
      failed?.(error);
      throw error;
    },
  );
}

function noteRun(run: RunDetail): RunDetail {
  noteRunProject(run.slug, run.project);
  for (const s of run.samples) noteSampleProject(s.id, run.project);
  return run;
}

export interface ProjectCreate {
  slug: string;
  name: string;
  description?: string;
  repos?: string[];
  /** The GitHub App installation the repos come from (the setup page); they must all be in it. */
  installation_id?: number | null;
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
  healthRules: (slug: string) => get<HealthRules>(`/api/projects/${enc(slug)}/health-rules`),
  /** Replaces the project's health rules and queues a recompute of its runs' health. */
  putHealthRules: (slug: string, body: HealthRulesInput) => request<HealthRules>("PUT", `/api/projects/${enc(slug)}/health-rules`, body),
  /** Change what the GitHub App does for a linked repo's CI; fields left out keep their value. */
  patchRepo: (slug: string, full_name: string, ci: Partial<RepoCI>) =>
    request<{ items: ProjectRepo[] }>("PATCH", `/api/projects/${enc(slug)}/repos`, { full_name, ci }),
  /** The setup page after installing the GitHub App: 404 unless the caller can read one of its repos. */
  githubInstallation: (id: number) => get<InstallationSetup>(`/api/github/installations/${id}`),
  linkInstallationRepos: (id: number, project: string, repos: string[]) =>
    request<{ project: string; url: string; items: ProjectRepo[] }>("POST", `/api/github/installations/${id}/link`, { project, repos }),

  /** Newest first: the caller's own, or every request for site admins (100 at a time unless `limit`). */
  projectRequests: (status?: RequestStatus, limit?: number) => get<Page<ProjectRequest>>("/api/project-requests", { status, limit }),
  requestProject: (body: ProjectCreate & { reason: string }) => request<ProjectRequest>("POST", "/api/project-requests", body),
  approveRequest: (id: number, body: { slug?: string; name?: string; quota_bytes?: number | null } = {}) =>
    request<ProjectDetail>("POST", `/api/project-requests/${id}/approve`, body),
  declineRequest: (id: number, note?: string) => request<ProjectRequest>("POST", `/api/project-requests/${id}/decline`, { note }),

  studies: (project: string) =>
    noting(get<{ items: StudySummary[] }>(`/api/projects/${enc(project)}/studies`), (list) => {
      for (const st of list.items) noteStudyProject(st.slug, st.project);
    }),
  study: (slug: string, blind = false) =>
    noting(get<StudyDetail>(`/api/studies/${enc(slug)}`, blind ? { blind: 1 } : {}), (st) => noteStudyProject(st.slug, st.project), () => noteStudyProject(slug, null)),
  claims: (slug: string, blind = false) => get<{ items: Claim[]; seen?: boolean; blind?: StudyBlind }>(`/api/studies/${enc(slug)}/claims`, blind ? { blind: 1 } : {}),
  /** Records that the caller has seen the study (spec 17 §4.3); a second call keeps the first. Writes nothing
   * while the caller has not started blind review. */
  revealStudy: (slug: string) => request<StudyReveal>("POST", `/api/studies/${enc(slug)}/reveal`),
  /** Starts the caller's blind review of the study (RULINGS, sixth round); writes nothing after a reveal, with
   * every claim answered or without claims. */
  startBlind: (slug: string) => whileStarting(request<{ seen: boolean; blind: StudyBlind }>("POST", `/api/studies/${enc(slug)}/blind`)),
  /** Blind review's claims (spec 17 §4.3). */
  studyReview: (slug: string) => get<ReviewQueue>(`/api/studies/${enc(slug)}/review`),
  /** The run frame's sample and its facts; `claim` adds that claim's value on it. */
  studyReviewSample: (slug: string, sample: number | string, claim?: number | null) =>
    get<ReviewSample>(`/api/studies/${enc(slug)}/review/samples/${enc(String(sample))}`, claim != null ? { claim } : {}),
  reviewClaim: (slug: string, idx: number, body: { judgement: ClaimJudgement; blind: boolean; ms_to_answer?: number; revision_of?: number }) =>
    request<Claim>("POST", `/api/studies/${enc(slug)}/claims/${idx}/reviews`, body),
  claimAccuracy: (slug: string) => get<ClaimAccuracy | null>(`/api/studies/${enc(slug)}/accuracy`),
  patchMe: (body: { review_blind: boolean }) => request<{ review_blind: boolean }>("PATCH", "/api/me", body),

  prs: (project?: string) => get<{ items: PrSummary[] }>("/api/prs", { project }),
  commits: (query: Query) => get<Page<Commit>>("/api/commits", query),
  runs: (query: Query) =>
    noting(get<Page<RunSummary>>("/api/runs", query), (page) => {
      for (const r of page.items) noteRunProject(r.slug, r.project);
    }),
  run: (slug: string, signal?: AbortSignal) =>
    noting(get<RunDetail>(`/api/runs/${enc(slug)}`, undefined, signal), noteRun, () => {
      if (!signal?.aborted) noteRunProject(slug, null);
    }),
  /** The run's cells of one measure (`measure`, `count_as`, `rows`, `cols`, `targets`). */
  results: (slug: string, query: Query = {}) => get<Results>(`/api/runs/${enc(slug)}/results`, query),
  /** Fisher's exact test between two cells; logged as a check on the run. */
  compareCells: (slug: string, body: CompareCellsBody) => request<CellComparison>("POST", `/api/runs/${enc(slug)}/results/compare`, body),
  resultChecks: (slug: string) => get<{ items: ResultCheck[]; total: number }>(`/api/runs/${enc(slug)}/results/checks`),
  holm: (slug: string, checkIds: number[]) => request<HolmResult>("POST", `/api/runs/${enc(slug)}/results/holm`, { check_ids: checkIds }),
  /** The run's judge audits, newest first, with their agreement. */
  runJudgeAudits: (slug: string) => get<{ items: JudgeAuditSummary[] }>(`/api/runs/${enc(slug)}/judge-audits`),
  /** A new judge audit: a seeded random sample of `per_cell` samples per cell. */
  createJudgeAudit: (slug: string, body: CreateJudgeAuditBody) => request<JudgeAudit>("POST", `/api/runs/${enc(slug)}/judge-audits`, body),
  judgeAudit: (id: number | string) => get<JudgeAudit>(`/api/judge-audits/${enc(String(id))}`),
  /** The caller's next unlabelled item (null when done); `after` skips that item. */
  judgeAuditNext: (id: number | string, after?: number) =>
    get<{ audit: JudgeAuditFrame; item: JudgeAuditItemHead | null }>(`/api/judge-audits/${enc(String(id))}/next`, { after }),
  judgeAuditItem: (id: number | string, position: number | string) => get<JudgeAuditItem>(`/api/judge-audits/${enc(String(id))}/items/${enc(String(position))}`),
  labelJudgeAuditItem: (id: number | string, position: number, label: JudgeLabel, msToAnswer: number) =>
    request<{ audit: JudgeAuditFrame; item: JudgeAuditItemHead & { label: JudgeLabel }; next: number | null }>(
      "POST",
      `/api/judge-audits/${enc(String(id))}/items/${position}/label`,
      { label, ms_to_answer: msToAnswer },
    ),
  judgeAuditReveal: (id: number | string) => get<JudgeAuditReveal>(`/api/judge-audits/${enc(String(id))}/reveal`),
  /** The run's samples, filtered by `health`, `scenario`, `condition` and `tag` (on the sample or inside it);
   * `values` adds a measure's `agent_values`. */
  runSamples: (slug: string, query: Query = {}) => get<Page<SampleSummary>>(`/api/runs/${enc(slug)}/samples`, query),
  /** The run against `base` (a run slug) or, by default, the latest comparable run on the default branch. */
  compare: (slug: string, base = "auto") =>
    noting(
      get<Comparison>(`/api/runs/${enc(slug)}/compare`, { base }),
      (cmp) => noteRunProject(cmp.head.slug, cmp.head.project),
      // With the automatic baseline a 404 is the run's own. With a named one it may be the baseline's, and the
      // compare page reads the run to tell (which notes it); any other failure leaves the header without one.
      (error) => {
        const missing = error instanceof ApiError && error.status === 404;
        if (missing && base === "auto") noteRunProject(slug, null);
        else if (!missing) noteRunUnread(slug);
      },
    ),
  /** Pin or unpin a run; once done, every pin control's change reaches the sidebar (`cosmos:pins-changed`). */
  pin: (slug: string, pinned: boolean) =>
    request<RunSummary>(pinned ? "POST" : "DELETE", `/api/runs/${enc(slug)}/pin`).then((run) => {
      window.dispatchEvent(new Event("cosmos:pins-changed"));
      return run;
    }),
  fileUrl: (slug: string, path: string) => `/api/runs/${enc(slug)}/files/${path.split("/").map(enc).join("/")}`,

  sample: (id: number | string, signal?: AbortSignal) =>
    noting(
      get<SampleDetail>(`/api/samples/${id}`, undefined, signal),
      (s) => noteSampleProject(id, s.project ?? null),
      // a read the page left says nothing about the sample
      () => {
        if (!signal?.aborted) noteSampleProject(id, null);
      },
    ),
  messages: (id: number | string, branch: string, query: Query, signal?: AbortSignal) =>
    get<Page<Message>>(`/api/samples/${id}/branches/${enc(branch)}/messages`, query, signal),
  /** One message by its place in the transcript `kind` names (the evidence peek). */
  message: (id: number | string, branch: string, seq: number, kind: MessageKind | null, signal?: AbortSignal) =>
    get<MessageAt>(`/api/samples/${id}/branches/${enc(branch)}/messages/${seq}`, { kind }, signal),
  events: (id: number | string, branch: string, includeReplayed = false, signal?: AbortSignal) =>
    get<BranchEvents>(`/api/samples/${id}/branches/${enc(branch)}/events`, { include_replayed: includeReplayed }, signal),
  timelines: (id: number | string) => get<{ items: Timeline[] }>(`/api/samples/${id}/timelines`),
  /** One value of the sample's Inspect store, as raw JSON (at most 1 MB; never one with a secret). */
  storeValue: (id: number | string, key: string) => get<unknown>(`/api/samples/${id}/store`, { key }),
  diff: (id: number | string, query: Query) => get<DiffResult>(`/api/samples/${id}/diff`, query),
  /** `a` and `b`: `<sample id>` (its adopted branch) or `<sample id>:<branch key>`. */
  compareSamples: (query: { a: string; b: string; kind?: MessageKind; agent?: string | null }) => get<CompareResult>("/api/compare/samples", query),
  runReproduce: (slug: string) => get<Reproduce>(`/api/runs/${enc(slug)}/reproduce`),
  sampleReproduce: (id: number | string) => get<Reproduce>(`/api/samples/${id}/reproduce`),

  interventions: (query: Query) => get<AuditPage>("/api/interventions", query),
  search: (query: Query) => get<SearchResult>("/api/search", query),

  comments: (query: Query) => get<{ items: Comment[] }>("/api/comments", query),
  addComment: (body: { target_type: Comment["target_type"]; target_id: string; body: string; parent_id?: number }) =>
    request<Comment>("POST", "/api/comments", body),
  editComment: (id: number, body: string) => request<Comment>("PATCH", `/api/comments/${id}`, { body }),
  deleteComment: (id: number) => request<void>("DELETE", `/api/comments/${id}`),

  shareLinks: (query: { project?: string; target_type?: ShareTarget; target_id?: string; status?: "live" | "all" }) =>
    get<{ items: ShareLink[] }>("/api/share-links", query),
  createShareLink: (body: ShareLinkCreate) => request<ShareLinkCreated>("POST", "/api/share-links", body),
  revokeShareLink: (id: number) => request<void>("DELETE", `/api/share-links/${id}`),
  sharedInfo: (token: string) => get<SharedInfo>(`/api/shared/${enc(token)}`),

  /** Newest first; `facets: 1` adds what the board's filters can pick. */
  highlights: (query: Query) => get<HighlightPage>("/api/highlights", query),
  /** The export download for the same filters (`format` md, csv or jsonl). */
  highlightExportUrl: (query: Query) => withQuery("/api/highlights/export", query),
  createHighlight: (body: HighlightCreate) => request<Highlight>("POST", "/api/highlights", body),
  patchHighlight: (id: number, body: { tags?: string[]; note?: string }) => request<Highlight>("PATCH", `/api/highlights/${id}`, body),
  deleteHighlight: (id: number) => request<void>("DELETE", `/api/highlights/${id}`),
  confirmHighlight: (id: number) => request<Highlight>("POST", `/api/highlights/${id}/confirm`),
  rejectHighlight: (id: number) => request<Highlight>("POST", `/api/highlights/${id}/reject`),
  projectTags: (slug: string) => get<ProjectTags>(`/api/projects/${enc(slug)}/tags`),
  /** One target's tags (`target_type` and `target_id`), a run's (`run`) or a sample's (`sample`: it, its branches and their messages). */
  tags: (query: { target_type?: TagTarget; target_id?: string; run?: string; sample?: number | string }) => get<{ items: Tag[] }>("/api/tags", query),
  /** The same tag by the same person again returns the one already there. */
  addTag: (body: { target_type: TagTarget; target_id: string; tag: string }) => request<Tag>("POST", "/api/tags", body),
  removeTag: (id: number) => request<void>("DELETE", `/api/tags/${id}`),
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

  agents: (slug: string) => get<{ items: ProjectAgent[] }>(`/api/projects/${enc(slug)}/agents`),
  agent: (slug: string, handle: string) => get<ProjectAgent>(`/api/projects/${enc(slug)}/agents/${enc(handle)}`),
  /** The token comes back once (none for a hosted agent); the webhook secret once when it has a webhook. */
  createAgent: (slug: string, body: AgentCreate) =>
    request<{ agent: ProjectAgent; token: string | null; webhook_secret: string | null }>("POST", `/api/projects/${enc(slug)}/agents`, body),
  patchAgent: (
    slug: string,
    handle: string,
    body: { display_name?: string; description?: string; model_label?: string; settings?: Partial<AgentSettings>; disabled?: boolean },
  ) => request<ProjectAgent & { webhook_secret?: string }>("PATCH", `/api/projects/${enc(slug)}/agents/${enc(handle)}`, body),
  disableAgent: (slug: string, handle: string) => request<void>("DELETE", `/api/projects/${enc(slug)}/agents/${enc(handle)}`),
  /** For good: it leaves every list and its handle is free; what it wrote stays under its name. */
  deleteAgent: (slug: string, handle: string) => request<void>("POST", `/api/projects/${enc(slug)}/agents/${enc(handle)}/delete`),
  newAgentToken: (slug: string, handle: string) =>
    request<{ id: number; prefix: string; created_at: string; token: string }>("POST", `/api/projects/${enc(slug)}/agents/${enc(handle)}/tokens`),
  revokeAgentToken: (slug: string, handle: string, id: number) =>
    request<void>("DELETE", `/api/projects/${enc(slug)}/agents/${enc(handle)}/tokens/${id}`),
  rotateWebhookSecret: (slug: string, handle: string) =>
    request<{ webhook_secret: string }>("POST", `/api/projects/${enc(slug)}/agents/${enc(handle)}/webhook-secret`),
  putAgentKey: (slug: string, handle: string, body: { provider: AgentProvider; model: string; api_key: string; base_url?: string | null }) =>
    request<ProjectAgent>("PUT", `/api/projects/${enc(slug)}/agents/${enc(handle)}/key`, body),
  deleteAgentKey: (slug: string, handle: string) => request<void>("DELETE", `/api/projects/${enc(slug)}/agents/${enc(handle)}/key`),
  /** Newest first. */
  mentions: (slug: string, query: { agent?: string; status?: MentionStatus; limit?: number; offset?: number } = {}) =>
    get<Page<MentionRow>>(`/api/projects/${enc(slug)}/mentions`, query),
  mentionables: (slug: string) => get<{ items: Mentionable[] }>(`/api/projects/${enc(slug)}/mentionables`),

  tokens: () => get<{ items: ApiToken[] }>("/api/tokens"),
  createToken: (name: string, scope: ApiToken["scope"], project?: string | null) =>
    request<ApiToken & { token: string }>("POST", "/api/tokens", { name, scope, project: project || undefined }),
  revokeToken: (id: number) => request<void>("DELETE", `/api/tokens/${id}`),

  /** Passkeys (spec 26 §3.2): a browser session only. `createPasskey` takes the registration's `toJSON()`. */
  passkeyOptions: () => request<PasskeyCreationOptions>("POST", "/api/passkeys/options", {}),
  createPasskey: (name: string, response: unknown) => request<Passkey>("POST", "/api/passkeys", { name, response }),
  passkeys: () => get<{ items: Passkey[] }>("/api/passkeys"),
  removePasskey: (id: number) => request<void>("DELETE", `/api/passkeys/${id}`),
  /** `login`'s unrevoked keys, for a member of `project`; 404 when `login` is not a member. */
  memberPasskeys: (login: string, project: string) =>
    get<{ items: MemberPasskey[] }>(`/api/users/${enc(login)}/passkeys`, { project }),

  /** The apps the user connected over OAuth (MCP clients), newest first. */
  grants: () => get<{ items: OAuthGrant[] }>("/api/oauth/grants"),
  revokeGrant: (id: number) => request<void>("DELETE", `/api/oauth/grants/${id}`),
  consent: (requestToken: string) => get<ConsentDetails>("/api/oauth/consent", { request: requestToken }),
  /** Approve or deny; the answer is the URL to send the browser to (the app's redirect URI). */
  answerConsent: (requestToken: string, approve: boolean) =>
    request<{ redirect: string }>("POST", "/api/oauth/consent", { request: requestToken, approve }),

  /** Send a feedback report; `screenshot` is a base64 PNG (at most 5 MB). */
  sendFeedback: (body: { kind: FeedbackKind; body: string; context: FeedbackContext; screenshot?: string }) =>
    request<{ id: number }>("POST", "/api/feedback", body),
  /** The caller's own reports, newest first; `unread` counts those whose status changed. */
  myFeedback: (query?: Query) => get<Page<FeedbackReport> & { unread: number }>("/api/feedback/mine", query),
  /** Mark the caller's reports (all, or `ids`) as seen. */
  markFeedbackRead: (ids?: number[]) => request<void>("POST", "/api/feedback/mine/read", ids ? { ids } : {}),
  feedbackInbox: (query: Query) => get<FeedbackInbox>("/api/admin/feedback", query),
  feedbackItem: (id: number) => get<AdminFeedbackReport>(`/api/admin/feedback/${id}`),
  triageFeedback: (id: number, body: { status?: FeedbackStatus; admin_note?: string | null }) =>
    request<AdminFeedbackReport>("PATCH", `/api/admin/feedback/${id}`, body),
  /** Open a GitHub issue for the report (409 without the GitHub App). */
  feedbackIssue: (id: number) => request<{ url: string }>("POST", `/api/admin/feedback/${id}/issue`),

  setup: () => get<SetupState>("/api/setup"),
  claimSetup: (code: string) => request<SetupState>("POST", "/api/setup/claim", { code }),
  /** Start GitHub's App manifest flow: post `manifest` to `action` from the browser. */
  startGithubApp: (owner?: string, isPublic = true) =>
    request<{ action: string; manifest: string }>("POST", "/api/setup/github-app", { owner: owner || undefined, public: isPublic }),
  forgetGithubApp: () => request<SetupState>("DELETE", "/api/setup/github-app"),
  checkStorage: () => request<StorageCheck>("POST", "/api/setup/storage-check"),
  setContact: (email: string) => request<SetupState>("PUT", "/api/setup/contact", { email }),

  adminStats: () => get<AdminStats>("/api/admin/stats"),
  adminUsers: () => get<{ items: AdminUser[] }>("/api/admin/users"),
  patchUser: (id: number, body: { role?: SiteRole; disabled?: boolean }) =>
    request<AdminUser>("PATCH", `/api/admin/users/${id}`, body),

  // --- the shell and Home (spec 14 §4.2) ---
  /** Record a visit (sessions only; a token caller writes nothing). */
  visit: (project: string) => request<void>("POST", `/api/projects/${enc(project)}/visit`),
  home: (project: string) => get<ProjectHome>(`/api/projects/${enc(project)}/home`),
  shell: (project: string) => get<ShellData>(`/api/projects/${enc(project)}/shell`),
  /** Names and titles matching `q` (2 to 200 characters); `run` ranks that run's samples first. */
  find: (project: string, q: string, run?: string) => get<FindResult>(`/api/projects/${enc(project)}/find`, { q, run }),

  // --- threads, agent steps, asks and the live stream (spec 15 §4) ---
  /** One scope; `status` is `open` unless given; `limit` and `offset` page the project scope only. */
  threads: (query: ThreadQuery) => get<ThreadPage>("/api/threads", query),
  /** Idempotent; 422 when the thread has no live comment. */
  resolveThread: (target: ThreadRef) => request<ThreadState>("POST", "/api/threads/resolve", target),
  reopenThread: (target: ThreadRef) => request<ThreadState>("POST", "/api/threads/reopen", target),
  /** The mention's steps in `idx` order. */
  mentionSteps: (id: number) => get<MentionSteps>(`/api/mentions/${id}/steps`),
  /** 409 once the mention has finished. */
  stopMention: (id: number) => request<MentionState>("POST", `/api/mentions/${id}/stop`),
  /** A new mention of the same agent on the same comment (`again_of` is `id`); 409 while one is open. */
  askAgain: (id: number) => request<MentionState>("POST", `/api/mentions/${id}/again`),
  /** The caller's own asks in the project, newest first; with a context, only that context's. */
  asks: (query: AskQuery) => get<{ items: AskSummary[] }>("/api/asks", query),
  /** 409 with `reason: "veiled"` for a study the caller reviews blind. */
  createAsk: (body: AskCreate) => request<AskConversation>("POST", "/api/asks", body),
  /** 409 with `reason: "veiled"` while it is held from its asker (its study reviewed blind). */
  ask: (id: number) => get<AskConversation>(`/api/asks/${id}`),
  /** 409 while the agent's turn is open, once moved, and with `reason: "veiled"` while held. */
  askFollowUp: (id: number, body: string) => request<Comment>("POST", `/api/asks/${id}/messages`, { body }),
  /** Into a thread of the ask's project; 409 while a mention is open, once moved, or with `reason: "veiled"` while held. */
  moveAsk: (id: number, target: ThreadRef) =>
    request<{ thread: { target_type: ThreadTargetType; target_id: string; url: string } }>("POST", `/api/asks/${id}/move`, target),
  deleteAsk: (id: number) => request<void>("DELETE", `/api/asks/${id}`),
  /** A stream's events after `after`; `reset` says the events before it were swept (reload what is shown). */
  liveRead: (kind: string, key: string, after = 0, limit?: number) => get<LiveRead>(`/api/live/${enc(kind)}/${enc(key)}`, { after, limit }),
  /** The `EventSource` URL for one to three scopes (sessions only; 503 when live updates are off). */
  liveUrl: (scopes: LiveScopes) => withQuery("/api/live", scopes),
  /** A share link's comments with the state of each of their threads (never veiled, no live stream). */
  sharedComments: (token: string, query: Query) => get<SharedComments>(`/api/shared/${enc(token)}/comments`, query),

  // --- reports: shelves, report views, frames and pages (spec 16 §4.2, §4.3, §4.7, §4.8) ---
  /** A run's shelf ("Made by this run"), ordered by the server; `limit` 1 to 500. */
  runReports: (slug: string, limit?: number) => reportReader(null).runReports(slug, limit),
  /** A study's shelf ("Made by this audit"): its current audit run's reports and the pages on the study. */
  studyReports: (slug: string, limit?: number) => reportReader(null).studyReports(slug, limit),
  /** One `markdown`, `image` or `report` file of a run; `{kind, study, veiled: true}` while the caller reviews its study blind. */
  runReport: (slug: string, path: string) => reportReader(null).runReport(slug, path),
  /** The study's write-up; 404 without one, 409 `veiled` while the caller reviews the study blind. */
  studyWriteup: (slug: string) => reportReader(null).studyWriteup(slug),
  /** A frame URL for an HTML report (8 hours, never refreshed); 409 `veiled` as above. */
  frameUrl: (slug: string, path: string) => reportReader(null).frameUrl(slug, path),
  /** A page by a person or an agent; 410 (with `target` in the error's body) once deleted. */
  page: (id: number | string) => reportReader(null).page(id),
  createPage: (body: PageCreate) => request<PageDoc>("POST", "/api/pages", body),
  patchPage: (id: number, body: { title?: string; body?: string }) => request<PageDoc>("PATCH", `/api/pages/${id}`, body),
  deletePage: (id: number) => request<void>("DELETE", `/api/pages/${id}`),
  /** Every block comment of a document (`study:…`, `run:…`, `page:…`), each with the anchor it lands on now. */
  docComments: (doc: string) => get<{ items: (Comment & { block: string | null })[] }>("/api/comments", { doc }),
};

/** What the run and sample pages read: the API as a member (`api`), or what a share link shows. */
export interface Reader {
  run: (slug: string, signal?: AbortSignal) => Promise<RunDetail>;
  results: (slug: string, query: Query) => Promise<Results>;
  runSamples: (slug: string, query: Query) => Promise<Page<SampleSummary>>;
  fileUrl: (slug: string, path: string) => string;
  sample: (id: number | string, signal?: AbortSignal) => Promise<SampleDetail>;
  messages: (id: number | string, branch: string, query: Query, signal?: AbortSignal) => Promise<Page<Message>>;
  message: (id: number | string, branch: string, seq: number, kind: MessageKind | null, signal?: AbortSignal) => Promise<MessageAt>;
  events: (id: number | string, branch: string, includeReplayed?: boolean, signal?: AbortSignal) => Promise<BranchEvents>;
  timelines: (id: number | string) => Promise<{ items: Timeline[] }>;
  storeValue: (id: number | string, key: string) => Promise<unknown>;
  diff: (id: number | string, query: Query) => Promise<DiffResult>;
  comments: (query: Query) => Promise<{ items: Comment[] }>;
  study: (slug: string) => Promise<StudyDetail>;
  claims: (slug: string) => Promise<{ items: Claim[] }>;
}

/** The same reads through a share link (`/api/shared/{token}/...`): only what the link shows answers. */
export function sharedReader(token: string): Reader {
  const base = `/api/shared/${enc(token)}`;
  return {
    run: (slug, signal) => get<RunDetail>(`${base}/runs/${enc(slug)}`, undefined, signal),
    results: (slug, query) => get<Results>(`${base}/runs/${enc(slug)}/results`, query),
    runSamples: (slug, query) => get<Page<SampleSummary>>(`${base}/runs/${enc(slug)}/samples`, query),
    fileUrl: (slug, path) => `${base}/runs/${enc(slug)}/files/${path.split("/").map(enc).join("/")}`,
    sample: (id, signal) => get<SampleDetail>(`${base}/samples/${id}`, undefined, signal),
    messages: (id, branch, query, signal) => get<Page<Message>>(`${base}/samples/${id}/branches/${enc(branch)}/messages`, query, signal),
    message: (id, branch, seq, kind, signal) => get<MessageAt>(`${base}/samples/${id}/branches/${enc(branch)}/messages/${seq}`, { kind }, signal),
    events: (id, branch, includeReplayed = false, signal) =>
      get<BranchEvents>(`${base}/samples/${id}/branches/${enc(branch)}/events`, { include_replayed: includeReplayed }, signal),
    timelines: (id) => get<{ items: Timeline[] }>(`${base}/samples/${id}/timelines`),
    storeValue: (id, key) => get<unknown>(`${base}/samples/${id}/store`, { key }),
    diff: (id, query) => get<DiffResult>(`${base}/samples/${id}/diff`, query),
    comments: (query) => get<{ items: Comment[] }>(`${base}/comments`, query),
    study: (slug) => get<StudyDetail>(`${base}/studies/${enc(slug)}`),
    claims: (slug) => get<{ items: Claim[] }>(`${base}/studies/${enc(slug)}/claims`),
  };
}

/**
 * A judge audit item's reads (`/api/judge-audits/{id}/items/{position}/...`): the blind frame's transcript
 * reads its masked sample and branches so, never the sample by id. Nothing else of the sample answers.
 */
export function blindReader(audit: number | string, position: number | string): Reader {
  const base = `/api/judge-audits/${enc(String(audit))}/items/${enc(String(position))}`;
  const none = () => Promise.reject(new ApiError(404, "not in a blind frame"));
  return {
    run: none,
    results: none,
    runSamples: none,
    fileUrl: () => "",
    sample: (_id, signal) => get<JudgeAuditItem>(base, undefined, signal).then((item) => item.sample),
    messages: (_id, branch, query, signal) => get<Page<Message>>(`${base}/branches/${enc(branch)}/messages`, query, signal),
    message: none,
    events: (_id, branch, includeReplayed = false, signal) =>
      get<BranchEvents>(`${base}/branches/${enc(branch)}/events`, { include_replayed: includeReplayed }, signal),
    timelines: () => Promise.resolve({ items: [] }),
    storeValue: none,
    diff: none,
    comments: () => Promise.resolve({ items: [] }),
    study: none,
    claims: none,
  };
}

/**
 * The blind review run frame's reads (`/api/studies/{slug}/review/samples/{id}/...`, spec 17 §4.3): an
 * experiment sample of the study and its branches. Nothing else answers: no comments, tags, store or diff.
 */
export function reviewReader(slug: string, sample: number | string): Reader {
  const base = `/api/studies/${enc(slug)}/review/samples/${enc(String(sample))}`;
  const none = () => Promise.reject(new ApiError(404, "not in a blind frame"));
  return {
    run: none,
    results: none,
    runSamples: none,
    fileUrl: () => "",
    sample: (_id, signal) => get<ReviewSample>(base, undefined, signal).then((r) => r.sample),
    messages: (_id, branch, query, signal) => get<Page<Message>>(`${base}/branches/${enc(branch)}/messages`, query, signal),
    message: none,
    events: (_id, branch, includeReplayed = false, signal) =>
      get<BranchEvents>(`${base}/branches/${enc(branch)}/events`, { include_replayed: includeReplayed }, signal),
    timelines: () => Promise.resolve({ items: [] }),
    storeValue: none,
    diff: none,
    comments: () => Promise.resolve({ items: [] }),
    study: none,
    claims: none,
  };
}

export const MESSAGE_PAGE = 2000;

/**
 * Fetch every page of a branch's messages (the API pages them, up to 2000 at a time): the first page
 * tells the total, the rest are fetched in parallel. `onFirstPage` lets the caller draw early; `reader`
 * reads through a share link; `signal` (useAsync's) stops every page once the page that asked has left.
 */
export async function allMessages(
  id: number | string,
  branch: string,
  kind: MessageKind,
  onFirstPage?: (page: Page<Message>) => void,
  agent?: string | null,
  reader: Pick<Reader, "messages"> = api,
  signal?: AbortSignal,
): Promise<Page<Message>> {
  const limit = MESSAGE_PAGE;
  const first = await reader.messages(id, branch, { kind, agent, offset: 0, limit }, signal);
  if (first.items.length < limit || first.items.length >= first.total) return first;
  onFirstPage?.(first);
  const offsets: number[] = [];
  for (let offset = limit; offset < first.total; offset += limit) offsets.push(offset);
  const rest = await Promise.all(offsets.map((offset) => reader.messages(id, branch, { kind, agent, offset, limit }, signal)));
  return { items: [...first.items, ...rest.flatMap((page) => page.items)], total: first.total };
}

// --- the shell and Home (spec 14 §4.2) ------------------------------------------------------------

/** The studies list's fields for Home's states (spec 14 §4.2); spec 17 adds `question` and `seen`. */
export interface StudySummary {
  /** The status of the audit run `audit` names; null when none is uploaded. */
  audit_status?: RunStatus | null;
  /** The audit run's `manifest.finished_at`, when it parses. */
  ended_at?: string | null;
  ready_at?: string | null;
  /** The claims the caller has answered. */
  claims_answered?: number;
}

/** The project's newest study, as Home's card shows it. Nothing in it is veiled: no outcome, no verdict, nobody
 * else's answers. */
export interface HomeStudy {
  slug: string;
  name: string;
  created_at: string;
  experiment_count: number;
  spent_usd: number | null;
  budget_usd: number | null;
  /** The study's audit run, or null when none is uploaded. */
  audit: { slug: string; status: RunStatus; stalled: boolean } | null;
  ended_at: string | null;
  ready_at: string | null;
  launches: { total: number; rejected: number };
  auditor_calls: number | null;
  /** The auditor's rationales of launched and warned variants, in timeline order, at most 4. */
  tested: { id: string; text: string }[];
  /** How many more such variants there are. */
  more: number;
  claims: { total: number; answered_by_you: number };
  /** Per claim, in claim order: answered by the caller. */
  marks: boolean[];
  /** Spec 17's `has_seen`: the conclusions show to the caller (no blind review open). */
  seen: boolean;
  blind: StudyBlind;
  has_writeup: boolean;
  new: boolean;
}

export interface ProjectHome {
  /** The start of "since you were here"; null on a first visit. */
  since: string | null;
  new: { runs: number; studies: number };
  study: HomeStudy | null;
  /** The 5 newest runs. */
  runs: (RunSummary & { new: boolean })[];
  runs_total: number;
  project: { repos: number; members: number; bytes: number; quota_bytes: number | null; created_at: string };
}

/** Spec 15's agent activity (`satelliteState` in lib/agents.ts maps it to a satellite). */
export type AgentActivity = "working" | "ready" | "away" | "needs_key" | "off";

export interface ShellAgent {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  activity: AgentActivity | null;
}

export interface ShellPinned {
  slug: string;
  name: string | null;
  status: RunStatus;
  /** `health.level`; null while the run is not ready. */
  level: HealthLevel | null;
}

/** What the sidebar counts and lists for a project. */
export interface ShellData {
  /** `interventions`: those recorded in the project's runs (orbit_audit); 0 in a plain Inspect project. */
  counts: { studies: number; runs: number; agents: number; interventions: number };
  /** Agents switched on, by display name. */
  agents: ShellAgent[];
  /** Pinned runs, newest first, at most 5. */
  pinned: ShellPinned[];
  pinned_total: number;
}

/** The palette's server rows: names and titles that match (spec 14 §4.2). */
export interface FindResult {
  studies: { slug: string; name: string; url: string }[];
  runs: { slug: string; name: string | null; status: RunStatus; samples: number; url: string }[];
  samples: { id: number; run: string; run_name: string | null; scenario: string; condition: string; epoch: number; sample_id: string; url: string }[];
  findings: { run: string; run_name: string | null; index: number; title: string; url: string }[];
  highlights: { id: number; quote: string; sample: number; branch_key: string; seq_from: number; seq_to: number; message_kind: MessageKind; agent: string | null }[];
}

// --- threads, agent steps, asks and the live stream (spec 15 §4) -----------------------------------------

/** What a comment is on (`Comment.target_type`). */
export type ThreadTargetType = Comment["target_type"];

/** A thread is every comment with the same target. */
export interface ThreadRef {
  target_type: ThreadTargetType;
  target_id: string;
}

/** `GET /api/threads`: exactly one scope. */
export type ThreadQuery = (
  | { project: string; limit?: number; offset?: number }
  | { run: string }
  | { sample: number | string }
  | { study: string }
  /** Spec 16's document key: that document's block threads. */
  | { doc: string }
  | { target_type: ThreadTargetType; target_id: string }
) & { status?: "open" | "resolved" | "all" };

export type ThreadStatus = "open" | "resolved";

/** Where a thread sits: sample targets (`author` and `revision` of the branch's message `seq`; null when compacted),
 * study and claim targets, or spec 16's block anchor. Null for a run. */
export type ThreadAnchor =
  | { sample: number; branch: string | null; seq: number | null; seq_to: number | null; author: string | null; revision: number | null }
  | { study: string; claim: number | null }
  | { doc: string; key: string; kind: string; heading: string | null; excerpt: string };

/** An agent mention still open in a thread. */
export interface ThreadLive {
  mention_id: number;
  handle: string;
  display_name: string;
  status: MentionStatus;
}

/** One row of `GET /api/threads`. The order of `items` is the server's; the client keeps it. */
export interface ThreadSummary {
  target_type: ThreadTargetType;
  target_id: string;
  url: string;
  label: string;
  project: string;
  run_slug: string | null;
  sample_id: number | null;
  study_slug: string | null;
  anchor: ThreadAnchor | null;
  status: ThreadStatus;
  resolved_at: string | null;
  resolved_by: { login: string } | null;
  /** Live comments. */
  comments: number;
  /** `body` is at most 280 characters of the raw body. */
  first: { id: number; author: CommentAuthor; body: string; created_at: string };
  last_at: string;
  /** At most 5, newest first. */
  participants: CommentAuthor[];
  live: ThreadLive[];
  mentions_me: boolean;
  /** A block thread: the anchor it re-attaches to now (null for an orphan); null for every other target. */
  block: string | null;
}

export interface ThreadPage {
  items: ThreadSummary[];
  total: number;
  counts: { open: number; resolved: number };
  /** A page scope past 500 threads: these are the 500 with the newest `last_at`. */
  truncated: boolean;
}

export interface ThreadMark {
  action: "resolved" | "reopened";
  by: { login: string } | null;
  /** The comment that reopened it ("Reopened by a reply"). */
  comment_id: number | null;
  at: string;
}

export interface ThreadState {
  target_type: ThreadTargetType;
  target_id: string;
  status: ThreadStatus;
  resolved_at: string | null;
  resolved_by: { login: string } | null;
  marks: ThreadMark[];
}

export type StepKind = "read" | "write" | "think" | "tool" | "note";
export type StepStatus = "running" | "done" | "failed" | "stopped";

/** What a read or write step was on (`type` as the comment targets, or `messages`, `search`, `highlights`, …). */
export interface StepTarget {
  type: string;
  id?: string;
  label: string;
  url?: string | null;
  /** `messages`: how many. */
  count?: number;
}

/** One step of an agent's turn. `read` and `write` are recorded by cosmos; runners post the rest. */
export interface Step {
  key: string;
  idx: number;
  kind: StepKind;
  source: "runner" | "cosmos";
  label: string;
  target: StepTarget | null;
  status: StepStatus;
  started_at: string;
  finished_at: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
}

/** Distinct targets a turn read, by type; zero counts are left out. */
export type MentionReads = Partial<Record<"runs" | "samples" | "branches" | "messages" | "studies" | "claims" | "highlights" | "comments" | "searches", number>>;

/** Spec 15's fields on a mention's state (§4.3); a server without them sends none. */
export interface MentionState {
  /** The newest running step, else the newest step. */
  step?: Step | null;
  steps?: number;
  reads?: MentionReads;
  /** The first step, else the delivery. */
  started_at?: string | null;
  finished_at?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  attempts?: number;
  stopped_by?: { login: string } | null;
  /** The mention this one asks again. */
  again_of?: number | null;
  /** In a private ask. */
  private?: boolean;
  can_stop?: boolean;
  can_again?: boolean;
}

/** On an agent's comment that answers a mention. */
export interface CommentTurn {
  mention_id: number;
  started_at: string | null;
  finished_at: string | null;
  steps: number;
  reads: MentionReads;
  input_tokens: number | null;
  output_tokens: number | null;
  attempts: number;
}

/** Spec 15's fields on a comment (§4.1, §4.3). */
export interface Comment {
  study_slug?: string | null;
  thread_status?: ThreadStatus;
  turn?: CommentTurn | null;
}

export interface MentionSteps {
  mention: MentionState;
  items: Step[];
}

/** A thread as an agent's activity shows it. */
export interface AgentThreadLink {
  target_type: ThreadTargetType;
  target_id: string;
  url: string;
  label: string;
}

/** What an agent is doing now: `thread` and `step` are null for someone else's private ask and a hidden thread. */
export interface AgentNow {
  mention_id: number;
  private: boolean;
  thread: AgentThreadLink | null;
  step: Step | null;
  since: string;
}

/** Spec 15's fields on an agent (§4.3). */
export interface ProjectAgent {
  activity?: AgentActivity;
  now?: AgentNow | null;
  /** The newest answer on a thread the caller may see; never an ask. */
  last_answer?: { comment_id: number; at: string; thread: AgentThreadLink } | null;
  /** The runner of its newest reply ("Claude Code"). */
  via?: string | null;
}

/** Spec 15's fields on a mention row (§4.3). Someone else's private ask has `comment.body` and `comment.author`
 * null and `thread` `{target_type: "ask", target_id: null, url: null}`; a veiled thread has `hidden`, `comment.body`
 * and `thread.url` null. */
export interface MentionRow {
  private?: boolean;
  hidden?: boolean;
  reads?: MentionReads;
  steps?: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
  stopped_by?: { login: string } | null;
}

/** What an ask is about (the nine `ask_context` values). */
export type AskContextType = "project" | "run" | "sample" | "branch" | "message" | "range" | "study" | "claim" | "block";

export interface Ask {
  id: number;
  project: string;
  agent: { handle: string; display_name: string; avatar_url: string | null; runner: AgentRunner; owner: string | null; deleted?: boolean };
  context: { type: AskContextType; id: string; url: string; label: string };
  created_at: string;
  updated_at: string;
  moved: { target_type: ThreadTargetType; target_id: string; url: string; at: string } | null;
}

export interface AskSummary extends Ask {
  /** `body` is at most 140 characters. */
  first: { body: string; created_at: string };
  /** A mention in it is open. */
  open: boolean;
}

/** An ask and its comments (with `mention_states` and `turn`). */
export interface AskConversation {
  ask: Ask;
  comments: Comment[];
}

export type AskQuery = { project: string; context_type?: AskContextType; context_id?: string };

export interface AskCreate {
  project: string;
  /** The agent's handle. */
  agent: string;
  context_type: AskContextType;
  context_id: string;
  /** An in-app path, shown back to the asker only. */
  context_url: string;
  body: string;
}

/** `GET /api/live/{kind}/{key}`: `data` is the kind's own JSON. */
export interface LiveRead {
  stream: { kind: string; key: string; seq: number };
  events: { seq: number; at: string; data: unknown }[];
  reset: boolean;
}

/** The scopes of `GET /api/live` (one to three). */
export type LiveScopes = { project?: string; run?: string; sample?: number | string; study?: string; ask?: number };

/** `data` of the kinds spec 15 registers: `thread` and `ask` streams. */
export type ThreadStreamEvent =
  | { type: "comment"; id: number; action: "posted" | "edited" | "deleted" | "moved" }
  | { type: "state"; status: ThreadStatus }
  | { type: "mention"; id: number; status: MentionStatus };

/** `data` of a `mention` stream. */
export type MentionStreamEvent =
  | { type: "step"; step: Step }
  | {
      type: "status";
      status: MentionStatus;
      note: string | null;
      stopped_by: { login: string } | null;
      finished_at: string | null;
      input_tokens: number | null;
      output_tokens: number | null;
    };

/** `data` of a `project` stream (a thread on a study carries no ids). */
export type ProjectStreamEvent = { type: "agent"; handle: string } | { type: "thread"; target_type?: ThreadTargetType; target_id?: string };

/** `GET /api/shared/{token}/comments`: one thread state per target in `items`. */
export interface SharedComments {
  items: Comment[];
  threads: { target_type: ThreadTargetType; target_id: string; status: ThreadStatus; resolved_at: string | null }[];
}

// --- reports: shelves, report views, frames and pages (spec 16 §4.3, §4.8) --------------------------------

/** `ProjectSettings.reports` (spec 16 §4.9). */
export interface ReportSettings {
  scripts: boolean;
}

/** Who made a report: the auditor and the harness for an audit run's files, else the uploader, a person or an
 * agent (a page). */
export type ReportAuthor =
  | { kind: "auditor" }
  | { kind: "harness" }
  | { kind: "uploader"; login: string | null }
  | { kind: "user"; login: string; avatar_url: string | null }
  | { kind: "agent"; handle: string; display_name: string; owner: string | null };

export type ReportKind = "writeup" | "markdown" | "image" | "html" | "page";

/** One item of a shelf. Veiled (a study the caller reviews blind): kind, title, label, the links, author and
 * times only; every other field null. */
export interface ReportItem {
  kind: ReportKind;
  title: string;
  /** The shelf label of spec 16 §2.1, exactly. */
  label: string;
  run: string | null;
  path: string | null;
  page_id: number | null;
  /** The SPA route it opens, without `/s/{token}`. */
  url: string;
  file_url: string | null;
  author: ReportAuthor;
  size: number | null;
  created_at: string;
  updated_at: string | null;
  counts: { figures: number; tables: number } | null;
  /** Images only; never a counted rate. */
  figure: { twin: boolean } | null;
  image: { width: number; height: number } | null;
  scripts: boolean | null;
  threads: { open: number; total: number } | null;
  veiled: boolean;
}

export interface ReportShelf {
  items: ReportItem[];
  total: number;
}

/** Set for a file of a study's audit run. `url`: the write-up route that replaces this one (spec 16 §2.2). */
export interface StudyLink {
  slug: string;
  name: string;
  seen: boolean;
  blind: StudyBlind;
  url: string | null;
}

export interface CellCount {
  variant: string;
  k: number;
  n: number;
  incomplete: number;
  /** The 95% Wilson interval. */
  low: number;
  high: number;
  url: string;
}

export interface FigureTwin {
  path: string;
  image_url: string;
  a: string;
  b: string;
  measure: string;
  call: { seq: number; url: string } | null;
  drawable: boolean;
  reason: { code: "rounds" | "adoption" | "counts" | "scorer" | "no_runs"; rounds?: number; target?: string; scorer?: string; variant?: string } | null;
  targets: { name: string; a: CellCount; b: CellCount }[];
  differs: { target: string; side: "a" | "b"; variant: string; image: { k: number; n: number }; logs: { k: number; n: number } }[];
}

export type ReportCheck =
  | {
      kind: "number";
      status: "same" | "differs";
      match: string;
      logs: { k: number; n: number; incomplete: number };
      target: string;
      variant: string;
      measure: string;
      url: string;
    }
  | {
      kind: "quote";
      status: "found" | "missing";
      match: string;
      place: { author: string; variant: string; epoch: number; post: number; url: string } | null;
      earlier: { author: string; post: number; url: string }[];
    };

export type BlockKind = "heading" | "paragraph" | "list" | "table" | "code" | "quote" | "rule" | "image" | "figure" | "unfurl";

export interface Block {
  /** Its anchor: the page's fragment is `#b-{id}`. */
  id: string;
  kind: BlockKind;
  level: number | null;
  /** `harness`: before writeup.json's body line, never rendered. */
  part: "harness" | "body";
  /** The block's Markdown, exactly as in the file. */
  source: string;
  lines: [number, number];
  heading: string | null;
  /** Code points of `source`; `ref` is a key of the document's `refs`, `check` an index in `checks`. */
  spans: ({ start: number; end: number; kind: "ref"; ref: string } | { start: number; end: number; kind: "number"; check: number })[];
  /** In-app link hrefs → a key of `refs`. */
  links: Record<string, string>;
  checks: ReportCheck[];
  image: { path: string; url: string; file_url: string; width: number; height: number; alt: string } | null;
  figure: FigureTwin | null;
  unfurl: string | null;
  threads: { open: number; total: number };
}

export type ReportRef =
  | { kind: "call"; seq: number; label: string; url: string; cells: { variant: string; target: string; k: number; n: number; url: string }[] }
  | { kind: "claim"; idx: number; claim_kind: string; target: string | null; text: string; outcome: "holds" | "fails" | "none"; url: string }
  | { kind: "post"; author: string; variant: string; epoch: number; post: number; sample: number; url: string; content: string }
  | {
      kind: "run";
      slug: string;
      name: string | null;
      status: string;
      samples: number;
      health: { level: string; samples: { clean: number; notice: number; dirty: number } } | null;
      url: string;
    }
  | { kind: "sample"; id: number; scenario: string; condition: string; epoch: number; title: string; url: string }
  | { kind: "message"; sample: number; branch: string; seq: number; author: string; content: string; url: string };

export interface ReportDoc {
  /** The document key (spec 16 §4.7): `study:{slug}:{path}`, `run:{slug}:{path}` or `page:{id}`. */
  key: string;
  /** `sha256` is the file's first 12 hex characters: a full hash would let any uploader read the file. */
  source: { run: { slug: string; name: string | null }; path: string; sha256: string; size: number } | { page: number };
  title: string | null;
  author: ReportAuthor;
  created_at: string;
  updated_at: string | null;
  final: boolean | null;
  /** The audit's question as markdown (writeup.json's `question`), shown above the facts; null for a document
   * without one, and for an audit written before it had one (its facts then carry it as `Question`). */
  question: string | null;
  facts: { name: string; value: string }[] | null;
  blocks: Block[];
  total_blocks: number;
  refs: Record<string, ReportRef>;
  summary: { numbers: { checked: number; differ: number }; quotes: { checked: number; missing: number }; figures: { twins: number; differ: number } };
  /** The study's runs still parsing (the checks wait for them). */
  pending: number;
  orphans: { comment_target_id: string; excerpt: string; heading: string | null; kind: BlockKind }[];
  warnings: string[];
  computed_at: string;
}

export type ReportView =
  | { kind: "markdown" | "image" | "html"; study: StudyLink; veiled: true }
  | { kind: "markdown"; study: StudyLink | null; veiled?: false; doc: ReportDoc }
  | {
      kind: "image";
      study: StudyLink | null;
      veiled?: false;
      path: string;
      file_url: string;
      type: string;
      width: number;
      height: number;
      size: number;
      author: ReportAuthor;
      created_at: string;
      alt: string | null;
      twin: FigureTwin | null;
      block: Block;
      threads: { open: number; total: number };
    }
  | { kind: "html"; study: StudyLink | null; veiled?: false; path: string; file_url: string; size: number; author: ReportAuthor; created_at: string; scripts: boolean };

/** `GET /api/runs/{slug}/frame`: where the frame loads from, whether it runs scripts, and whether the page brings
 * no styles of its own, so the frame shows it in cosmos's reader style (`?theme=` on the URL). */
export interface FrameUrl {
  url: string;
  expires_at: string;
  scripts: boolean;
  reader: boolean;
}

/** A page by a person or an agent (spec 16 §4.8). While `seen` is false its `doc` is null and `can_edit` false. */
export interface PageDoc {
  id: number;
  project: string;
  title: string;
  target: { kind: "study" | "run"; slug: string; name: string | null };
  author: ReportAuthor;
  edited_by: { login: string } | null;
  via: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
  can_delete: boolean;
  seen: boolean;
  blind: StudyBlind;
  doc: ReportDoc | null;
}

/** `POST /api/pages`: exactly one of `study` and `run`. */
export type PageCreate = ({ study: string; run?: never } | { run: string; study?: never }) & { title: string; body: string };

/** The 410 body of a deleted page. */
export interface PageGone {
  detail: string;
  target: PageDoc["target"];
}

/** The report reads as a member (`token` null) or through a share link (`/api/shared/{token}/...`, read-only). */
export interface ReportReader {
  runReports: (slug: string, limit?: number) => Promise<ReportShelf>;
  studyReports: (slug: string, limit?: number) => Promise<ReportShelf>;
  runReport: (slug: string, path: string) => Promise<ReportView>;
  studyWriteup: (slug: string) => Promise<ReportDoc>;
  frameUrl: (slug: string, path: string) => Promise<FrameUrl>;
  page: (id: number | string) => Promise<PageDoc>;
}

import { isFilePath, isSlug } from "./lib/reports";

export function reportReader(token: string | null): ReportReader {
  const base = token ? `/api/shared/${enc(token)}` : "/api";
  const filePath = (path: string) => path.split("/").map(enc).join("/");
  // a slug, path or id from the address that names no run, study, file or page is never sent: a `..` segment
  // would resolve to another API path, whose answer the view would show as the report
  const none = <T>(what: string) => Promise.reject<T>(new ApiError(404, `${what} not found`));
  return {
    runReports: (slug, limit) => (isSlug(slug) ? get<ReportShelf>(`${base}/runs/${enc(slug)}/reports`, { limit }) : none("run")),
    studyReports: (slug, limit) => (isSlug(slug) ? get<ReportShelf>(`${base}/studies/${enc(slug)}/reports`, { limit }) : none("study")),
    runReport: (slug, path) => (isSlug(slug) && isFilePath(path) ? get<ReportView>(`${base}/runs/${enc(slug)}/reports/${filePath(path)}`) : none("report")),
    studyWriteup: (slug) => (isSlug(slug) ? get<ReportDoc>(`${base}/studies/${enc(slug)}/writeup`) : none("study")),
    frameUrl: (slug, path) => (isSlug(slug) && isFilePath(path) ? get<FrameUrl>(`${base}/runs/${enc(slug)}/frame`, { path }) : none("report")),
    page: (id) => (/^\d+$/.test(String(id)) ? get<PageDoc>(`${base}/pages/${enc(String(id))}`) : none("page")),
  };
}
