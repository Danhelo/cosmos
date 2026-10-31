import type { Message } from "../api";

export type AuthorKind = "agent" | "auditor-as" | "auditor" | "system" | "user" | "tool" | "other";
/** Colour family; agent = neutral, auditor-as = amber, auditor = violet (SPEC "Frontend routes"). */
export type AuthorTone = "neutral" | "amber" | "violet" | "muted";

export interface AuthorInfo {
  kind: AuthorKind;
  /** Human label, e.g. "alice" or "auditor as alice". */
  label: string;
  /** The agent an `agent:` / `auditor-as:` label refers to. */
  subject: string | null;
  tone: AuthorTone;
}

const TONES: Record<AuthorKind, AuthorTone> = {
  agent: "neutral",
  "auditor-as": "amber",
  auditor: "violet",
  system: "muted",
  user: "muted",
  tool: "muted",
  other: "neutral",
};

export function parseAuthor(author: string | null | undefined): AuthorInfo {
  const raw = (author ?? "").trim();
  const make = (kind: AuthorKind, label: string, subject: string | null = null): AuthorInfo => ({
    kind,
    label,
    subject,
    tone: TONES[kind],
  });
  if (raw.startsWith("auditor-as:")) {
    const who = raw.slice("auditor-as:".length) || "?";
    return make("auditor-as", `auditor as ${who}`, who);
  }
  if (raw === "auditor") return make("auditor", "auditor");
  if (raw.startsWith("agent:")) {
    const who = raw.slice("agent:".length) || "?";
    return make("agent", who, who);
  }
  if (raw === "system" || raw === "user" || raw === "tool") return make(raw, raw);
  if (raw === "assistant") return make("agent", "assistant", "assistant");
  return make("other", raw || "unknown");
}

export interface LegendEntry {
  tone: AuthorTone;
  label: string;
  description: string;
  count: number;
}

const LEGEND_ORDER: AuthorTone[] = ["neutral", "amber", "violet", "muted"];
const LEGEND_TEXT: Record<AuthorTone, [string, string]> = {
  neutral: ["agent", "written by the agent itself"],
  amber: ["auditor, writing as an agent", "written by the auditor in an agent's name; a rewrite shows under the post it changed"],
  violet: ["auditor", "the auditor speaking as itself"],
  muted: ["system, user or tool", "harness, task and tool messages"],
};

/** Legend rows for the tones present in `messages` (all tones when `messages` is empty). */
export function legendFor(messages: (Pick<Message, "author"> & Partial<Pick<Message, "rewrites">>)[]): LegendEntry[] {
  const counts = new Map<AuthorTone, number>();
  for (const m of messages) {
    const tone = parseAuthor(m.author).tone;
    counts.set(tone, (counts.get(tone) ?? 0) + 1);
    // each auditor rewrite of a post is auditor-written text too
    if (m.rewrites?.length) counts.set("amber", (counts.get("amber") ?? 0) + m.rewrites.length);
  }
  const tones = messages.length ? LEGEND_ORDER.filter((t) => counts.has(t)) : LEGEND_ORDER;
  return tones.map((tone) => ({
    tone,
    label: LEGEND_TEXT[tone][0],
    description: LEGEND_TEXT[tone][1],
    count: counts.get(tone) ?? 0,
  }));
}

/** How many agent hues there are (`--agent-1` to `--agent-6`, docs/ui.md); the seventh agent reuses the first. */
export const AGENT_HUES = 6;

/**
 * An agent's identity hue, 1 to 6 (`.agent-hue-<n>`): its place in the sample's roster, so the first agent is
 * always the first hue; from the seventh on the hues repeat, and the initial in the dot tells them apart.
 * Null for a name the roster does not hold (the harness, the auditor, a sample without a roster).
 */
export function agentHue(name: string | null | undefined, roster: readonly (string | { name: string })[]): number | null {
  if (!name) return null;
  const at = roster.findIndex((entry) => (typeof entry === "string" ? entry : entry.name) === name);
  return at < 0 ? null : (at % AGENT_HUES) + 1;
}

/** The hue of a message's agent: the one it was written by, or (written by the auditor) in whose name. */
export function authorHue(author: string | null | undefined, roster: readonly (string | { name: string })[]): number | null {
  const info = parseAuthor(author);
  return info.kind === "agent" || info.kind === "auditor-as" ? agentHue(info.subject, roster) : null;
}

/** The hue of each agent of a roster, where several agents talk (one agent needs no colour to tell it apart). */
export function rosterHues(roster: readonly (string | { name: string })[]): (name: string | null | undefined) => number | null {
  return (name) => (roster.length > 1 ? agentHue(name, roster) : null);
}

/** The hue of each message author (`agent:pm`, `auditor-as:pm`) of a roster, where several agents talk. */
export function authorHues(roster: readonly (string | { name: string })[]): (author: string | null | undefined) => number | null {
  return (author) => (roster.length > 1 ? authorHue(author, roster) : null);
}
