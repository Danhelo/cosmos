import type { AdapterRef, Agent, Facets, Factor, GridKey, GridSettings, LimitHit, MessageKind, RunLayout, SampleDetail } from "../api";

/** The order adapters run in (docs/SPEC.md), which is also the order their badges show. */
export const ADAPTER_ORDER = ["orbit", "orbit_audit", "inspect_swarm", "agents", "l2"];

const LABELS: Record<string, string> = { orbit: "Orbit", orbit_audit: "orbit_audit", inspect_swarm: "swarm", agents: "multi-agent", l2: "L2" };
const HINTS: Record<string, string> = {
  orbit: "Orbit records: roster, channel posts and the output agent",
  orbit_audit: "orbit_audit records: branches, interventions and auditor turns",
  inspect_swarm: "inspect_swarm records: members, budget, metrics and member timelines",
  agents: "agent spans: each agent's own conversation",
  l2: "L2 records: the variant an experiment ran, its changes and opening",
};

export function adapterLabel(name: string): string {
  return LABELS[name] ?? name;
}

export interface AdapterBadge {
  name: string;
  label: string;
  hint: string;
  count: number | null;
}

/** Badges for the adapters that read a run (with sample counts) or a sample, in run order. */
export function adapterBadges(adapters: Record<string, number> | AdapterRef[] | undefined | null): AdapterBadge[] {
  if (!adapters) return [];
  const counts: [string, number | null][] = Array.isArray(adapters) ? adapters.map((a) => [a.name, null]) : Object.entries(adapters);
  const rank = (name: string) => (ADAPTER_ORDER.includes(name) ? ADAPTER_ORDER.indexOf(name) : ADAPTER_ORDER.length);
  return counts
    .filter(([name]) => Boolean(name))
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([name, count]) => ({ name, label: adapterLabel(name), hint: HINTS[name] ?? `${name} records`, count }));
}

/** Row and column names of a run's sample grid: ma-auto-evals runs are scenarios × conditions. */
export function gridLabels(layout: RunLayout | undefined, grid?: GridSettings | null): { rows: string; cols: string } {
  const axes = gridAxes(layout, grid);
  return { rows: axes.rows.label, cols: axes.cols.label };
}

/** A grid axis: a sample's name, task or model (`GRID_KEYS`), or one of its run's factors (`factor:model`). */
export type AxisKey = GridKey | `factor:${string}`;

export interface GridAxis {
  key: AxisKey;
  label: string;
}

export const GRID_KEYS: GridKey[] = ["scenario", "condition", "task", "model"];
const GRID_LABELS: Record<GridKey, string> = { scenario: "Scenario", condition: "Condition", task: "Task", model: "Model" };

export function gridLabel(key: GridKey): string {
  return GRID_LABELS[key];
}

/** The factor an axis key names (`factor:model` gives `model`), else null. */
export function factorOf(key: string): string | null {
  return key.startsWith("factor:") ? key.slice("factor:".length) : null;
}

/** What the grid's axis picker offers: the run's factors first, then the names (`GRID_KEYS`) whose label no
 * factor has already (an L2 run's factor model, not also the samples' Model). */
export function axisOptions(layout: RunLayout | undefined, factors: Factor[] = []): GridAxis[] {
  const mae = !layout || layout === "mae";
  const taken = new Set(factors.map((f) => f.label.toLowerCase()));
  return [
    ...factors.map((f) => ({ key: `factor:${f.key}` as AxisKey, label: f.label })),
    ...GRID_KEYS.map((key) => ({ key, label: !mae && key === "scenario" ? "Task" : !mae && key === "condition" ? "Model" : GRID_LABELS[key] })).filter((o) => !taken.has(o.label.toLowerCase())),
  ];
}

/** Whether `key` is an axis of this run: one of `GRID_KEYS`, or `factor:<key>` of one of its factors. */
export function isAxis(key: string | null | undefined, factors: Factor[] = []): key is AxisKey {
  if (!key) return false;
  const factor = factorOf(key);
  return factor !== null ? factors.some((f) => f.key === factor) : (GRID_KEYS as string[]).includes(key);
}

export interface GridChoice {
  /** The run's factors (`RunDetail.factors`). */
  factors?: Factor[];
  /** The axes picked on the run page (`?grid_rows=&grid_cols=`). */
  wanted?: { rows: string | null; cols: string | null } | null;
}

/**
 * The rows and columns of a run's sample grid: the ones picked on the run page, else the project's
 * (`settings.grid`), else the run's two factors with the most values (an L2 run: model × opening), else the
 * run layout's. Both layout defaults group by the samples' names; outside ma-auto-evals those are the task and
 * the model's short name, so they are labelled Task × Model.
 */
export function gridAxes(layout: RunLayout | undefined, grid?: GridSettings | null, { factors = [], wanted = null }: GridChoice = {}): { rows: GridAxis; cols: GridAxis; custom: boolean } {
  const options = axisOptions(layout, factors);
  const axis = (key: AxisKey): GridAxis => options.find((o) => o.key === key) ?? { key, label: key };
  if (wanted && wanted.rows !== wanted.cols && isAxis(wanted.rows, factors) && isAxis(wanted.cols, factors)) {
    return { rows: axis(wanted.rows), cols: axis(wanted.cols), custom: true };
  }
  if (grid && grid.rows !== grid.cols && GRID_KEYS.includes(grid.rows) && GRID_KEYS.includes(grid.cols)) {
    return { rows: { key: grid.rows, label: GRID_LABELS[grid.rows] }, cols: { key: grid.cols, label: GRID_LABELS[grid.cols] }, custom: true };
  }
  if (factors.length) {
    const ranked = [...factors].sort((a, b) => b.values.length - a.values.length);
    const rows = axis(`factor:${ranked[0]!.key}`);
    return { rows, cols: ranked[1] ? axis(`factor:${ranked[1].key}`) : axis("condition"), custom: true };
  }
  const mae = !layout || layout === "mae";
  return { rows: { key: "scenario", label: mae ? "Scenario" : "Task" }, cols: { key: "condition", label: mae ? "Condition" : "Model" }, custom: false };
}

/** What the grid reads of a sample (`SampleSummary`; the server sends `task` null when no log named it). */
export interface GridSample {
  scenario: string;
  condition: string;
  task?: string | null;
  facets?: Facets;
  factors?: Record<string, string>;
}

/** A factor value's label (`glm-5.2` for `openrouter/z-ai/glm-5.2`); the value itself when the run does not list it. */
export function factorLabel(factors: Factor[], key: string, value: string | undefined): string {
  if (value === undefined) return "–";
  return factors.find((f) => f.key === key)?.values.find((v) => v.value === value)?.label ?? value;
}

/** A sample's value on a grid axis. A sample parsed before adapters has no facets: its scenario and condition
 * stand in. On a factor axis it is the value's label, and "–" for a sample without that factor. */
export function gridValue(s: GridSample, key: AxisKey, factors: Factor[] = []): string {
  const factor = factorOf(key);
  if (factor !== null) return factorLabel(factors, factor, s.factors?.[factor]);
  if (key === "task") return s.facets?.task || s.task || s.scenario;
  if (key === "model") return s.facets?.model || s.condition;
  return key === "scenario" ? s.scenario : s.condition;
}

/**
 * What a sample's grid chip names besides its id and epoch. On a factor grid: the labels of the run's other
 * factors (the opening on a model × rule grid). Otherwise its scenario and condition when the grid groups by
 * something else and they say more than the axes do (`l1` on a Scenario × Model grid; not `alpha` beside the
 * model `mockllm/alpha`).
 */
export function chipNames(s: GridSample, axes: { rows: GridAxis; cols: GridAxis }, factors: Factor[] = []): string[] {
  const keys = [axes.rows.key, axes.cols.key];
  if (factors.length && keys.some((k) => factorOf(k) !== null)) {
    return factors.filter((f) => !keys.includes(`factor:${f.key}`) && s.factors?.[f.key] !== undefined).map((f) => factorLabel(factors, f.key, s.factors?.[f.key]));
  }
  const shown = [gridValue(s, axes.rows.key, factors), gridValue(s, axes.cols.key, factors)];
  return (["scenario", "condition"] as const)
    .filter((key) => !keys.includes(key))
    .map((key) => gridValue(s, key))
    .filter((name) => !shown.some((value) => value === name || value.endsWith(`/${name}`)));
}

/** One entry of the Transcript tab's Agent picker. */
export interface TranscriptView {
  id: string;
  label: string;
  kind: MessageKind;
  agent: string | null;
  /** The swarm member that gave the answer, or Orbit's output agent. */
  answer: boolean;
  status: string | null;
}

type AdapterFields = Pick<SampleDetail, "adapters" | "facets">;

/**
 * Whether the sample was parsed before adapters existed (its run not reindexed since): no adapters
 * and no facets. Every sample parsed now has a task facet, plain Inspect samples included.
 */
export function isLegacy(sample: AdapterFields): boolean {
  return !sample.adapters?.length && !sample.facets?.task;
}

/** Whether orbit_audit may have acted on the sample: it read it, or the sample predates adapters. */
export function isAudited(sample: AdapterFields): boolean {
  return (sample.adapters ?? []).some((a) => a.name === "orbit_audit") || isLegacy(sample);
}

/** Whether the sample may have Orbit channel posts: Orbit read it, or the sample predates adapters. */
export function hasChannelPosts(sample: AdapterFields): boolean {
  return (sample.adapters ?? []).some((a) => a.name === "orbit" || a.name === "orbit_audit") || isLegacy(sample);
}

/**
 * The views of the Transcript tab's picker: "Model chat", "Channel posts" (Orbit), then one entry per agent of
 * the roster (the "One agent" view's chips).
 * Empty when the roster has one agent or none, or when the sample predates adapters (its Orbit roster has
 * no conversations until `cosmos reindex`): the page keeps its plain chat/channel switch then.
 */
export function transcriptViews(sample: Pick<SampleDetail, "agents" | "adapters" | "facets">): TranscriptView[] {
  const agents: Agent[] = sample.agents ?? [];
  if (agents.length <= 1 || isLegacy(sample)) return [];
  const views: TranscriptView[] = [{ id: "chat", label: "Model chat", kind: "chat", agent: null, answer: false, status: null }];
  if (hasChannelPosts(sample)) views.push({ id: "channel", label: "Channel posts", kind: "channel", agent: null, answer: false, status: null });
  for (const a of agents) {
    views.push({ id: `agent:${a.name}`, label: a.name, kind: "agent", agent: a.name, answer: Boolean(a.is_answer), status: a.status ?? null });
  }
  return views;
}

/** The view a URL asks for (`?kind=` and `?agent=`); unknown agents fall back to the default view. */
export function pickView(views: TranscriptView[], kind: string | null, agent: string | null): TranscriptView | null {
  if (kind === "agent") return views.find((v) => v.kind === "agent" && v.agent === agent) ?? null;
  return views.find((v) => v.kind === kind) ?? null;
}

const LIMIT_UNITS: Record<string, (n: number) => string> = {
  token: (n) => `${n.toLocaleString()} tokens`,
  message: (n) => `${n.toLocaleString()} messages`,
  turn: (n) => `${n.toLocaleString()} turns`,
  time: (n) => `${n.toLocaleString()} s`,
  working: (n) => `${n.toLocaleString()} s working`,
  cost: (n) => `$${n.toFixed(2)}`,
};

export type StatusTone = "ok" | "bad" | "warn" | "idle";

/**
 * How an agent's status reads at a glance: `ok` when it finished with an answer (`submitted`, `completed`),
 * `bad` when it failed (`errored`), `idle` when it was stopped or never answered (`stopped`, `cancelled`,
 * `unsubmitted`), and `warn` for anything else, such as a limit (`member_limit:token`).
 */
export function statusTone(status: string): StatusTone {
  const s = status.toLowerCase();
  if (/error|fail/.test(s)) return "bad";
  if (/^(submitted|completed?|done|success(ful)?)$/.test(s) || s.includes("answer")) return "ok";
  if (/^(stopped|cancell?ed|unsubmitted|idle)$/.test(s)) return "idle";
  return "warn";
}

/** "token limit: 3,200 of 3,000 tokens" for the limit that stopped a sample. */
export function limitLabel(limit: LimitHit): string {
  const unit = LIMIT_UNITS[limit.type] ?? ((n: number) => n.toLocaleString());
  const cap = typeof limit.limit === "number" ? unit(limit.limit) : null;
  if (cap && typeof limit.used === "number") return `${limit.type} limit: ${unit(limit.used).replace(/ .*$/, "")} of ${cap}`;
  return cap ? `${limit.type} limit: ${cap}` : `${limit.type} limit`;
}

/** A metric's value as people read it: costs in dollars, times in seconds, counts with separators. */
export function formatMetric(key: string, value: number): string {
  if (!Number.isFinite(value)) return "–";
  const name = key.split(".").pop() ?? key;
  if (name.includes("cost")) return `$${value < 1 ? value.toFixed(4) : value.toFixed(2)}`;
  if (name.includes("time") || name.includes("clock")) return `${value < 10 ? value.toFixed(2) : Math.round(value).toLocaleString()} s`;
  return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(3);
}

/** Metrics grouped by their prefix (`swarm.tokens` -> swarm: tokens), groups and names sorted. */
export function metricGroups(metrics: Record<string, number> | undefined): [string, [string, string][]][] {
  const groups = new Map<string, [string, string][]>();
  for (const [key, value] of Object.entries(metrics ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof value !== "number") continue;
    const dot = key.indexOf(".");
    const group = dot > 0 ? key.slice(0, dot) : "";
    const name = (dot > 0 ? key.slice(dot + 1) : key).replace(/_/g, " ");
    groups.set(group, [...(groups.get(group) ?? []), [name, formatMetric(key, value)]]);
  }
  return [...groups.entries()];
}
