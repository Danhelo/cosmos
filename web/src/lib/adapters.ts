import type { AdapterRef, Agent, LimitHit, MessageKind, RunLayout, SampleDetail } from "../api";

/** The order adapters run in (docs/SPEC.md), which is also the order their badges show. */
export const ADAPTER_ORDER = ["orbit", "orbit_audit", "inspect_swarm", "agents"];

const LABELS: Record<string, string> = { orbit: "Orbit", orbit_audit: "orbit_audit", inspect_swarm: "swarm", agents: "multi-agent" };
const HINTS: Record<string, string> = {
  orbit: "Orbit records: roster, channel posts and the output agent",
  orbit_audit: "orbit_audit records: branches, interventions and auditor turns",
  inspect_swarm: "inspect_swarm records: members, budget, metrics and member timelines",
  agents: "agent spans: each agent's own conversation",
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
export function gridLabels(layout: RunLayout | undefined): { rows: string; cols: string } {
  return !layout || layout === "mae" ? { rows: "Scenario", cols: "Condition" } : { rows: "Task", cols: "Model" };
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
 * The Agent picker: "All (chat)", "Channel posts" (Orbit), then one entry per agent of the roster.
 * Empty when the roster has one agent or none, or when the sample predates adapters (its Orbit roster has
 * no conversations until `cosmos reindex`): the page keeps its plain chat/channel switch then.
 */
export function transcriptViews(sample: Pick<SampleDetail, "agents" | "adapters" | "facets">): TranscriptView[] {
  const agents: Agent[] = sample.agents ?? [];
  if (agents.length <= 1 || isLegacy(sample)) return [];
  const views: TranscriptView[] = [{ id: "chat", label: "All (chat)", kind: "chat", agent: null, answer: false, status: null }];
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
