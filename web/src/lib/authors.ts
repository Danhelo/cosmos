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

/** The order a roster takes the hues in: teal, blue, pink, olive, cyan, slate (the tokens are teal, blue, pink,
 * cyan, olive, slate). Teal and cyan are the closest pair, so they go to the 1st and 5th agents: a roster of four,
 * the usual size above three, never shows both. */
const HUE_ORDER = [1, 2, 3, 5, 4, 6] as const;

const nameOf = (entry: string | { name: string }) => (typeof entry === "string" ? entry : entry.name);

/**
 * An agent's identity hue, 1 to 6 (`.agent-hue-<n>`): its place in the sample's roster, so the first agent is
 * always the first hue (in `HUE_ORDER`); from the seventh on the hues repeat, and the character in the dot
 * tells them apart. Null for a name the roster does not hold (the harness, the auditor, a sample without a
 * roster).
 */
export function agentHue(name: string | null | undefined, roster: readonly (string | { name: string })[]): number | null {
  if (!name) return null;
  const at = roster.findIndex((entry) => nameOf(entry) === name);
  return at < 0 ? null : HUE_ORDER[at % AGENT_HUES]!;
}

/** The hue of a message's agent: the one it was written by, or (written by the auditor) in whose name. */
export function authorHue(author: string | null | undefined, roster: readonly (string | { name: string })[]): number | null {
  const info = parseAuthor(author);
  return info.kind === "agent" || info.kind === "auditor-as" ? agentHue(info.subject, roster) : null;
}

const firstChar = (name: string) => (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? name.trim().charAt(0)).toUpperCase();
const words = (name: string) => name.match(/\p{L}+|\p{N}+/gu) ?? [];

/**
 * The character each agent's dot shows: its first letter, except where several names share their first word
 * (react-1, react-2; agent-a, agent-b; worker1, worker2): there the first character of the word where they part
 * (1, 2; A, B), or that word's last character when the first ones still clash. Names that differ from their
 * first word on (alice, anna) keep their first letters: their hues tell them apart.
 */
export function agentInitials(names: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const stems = new Map<string, string[]>();
  for (const name of new Set(names)) {
    const stem = (words(name)[0] ?? name).toLowerCase();
    stems.set(stem, [...(stems.get(stem) ?? []), name]);
  }
  for (const group of stems.values()) {
    if (group.length < 2) {
      for (const name of group) out.set(name, firstChar(name));
      continue;
    }
    const split = group.map(words);
    let at = 1;
    while (split.every((w) => w[at] !== undefined && w[at]!.toLowerCase() === split[0]![at]!.toLowerCase())) at += 1;
    const pick = (w: string[], name: string, last: boolean) => {
      const word = w[at];
      return word ? (last ? word.charAt(word.length - 1) : word.charAt(0)).toUpperCase() : firstChar(name);
    };
    const firsts = group.map((name, i) => pick(split[i]!, name, false));
    group.forEach((name, i) => out.set(name, firsts.filter((c) => c === firsts[i]).length > 1 ? pick(split[i]!, name, true) : firsts[i]!));
  }
  return out;
}

/** What an agent's dot shows: its hue (1..6) and the character that tells it from the roster's others. */
export interface AgentMark {
  hue: number;
  initial: string;
}

/** Each agent's mark in a roster, where several agents talk (one agent needs no colour to tell it apart). */
export function rosterMarks(roster: readonly (string | { name: string })[]): (name: string | null | undefined) => AgentMark | null {
  const initials = agentInitials(roster.map(nameOf));
  return (name) => {
    if (roster.length < 2 || !name) return null;
    const hue = agentHue(name, roster);
    return hue === null ? null : { hue, initial: initials.get(name) ?? firstChar(name) };
  };
}

/** The mark of each message author (`agent:pm`, `auditor-as:pm`) of a roster, where several agents talk. */
export function authorMarks(roster: readonly (string | { name: string })[]): (author: string | null | undefined) => AgentMark | null {
  const marks = rosterMarks(roster);
  return (author) => {
    const info = parseAuthor(author);
    return info.kind === "agent" || info.kind === "auditor-as" ? marks(info.subject) : null;
  };
}
