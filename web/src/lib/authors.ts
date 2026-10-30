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
