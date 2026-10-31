// The sample page's outcome strip (docs/SPEC.md "v2: Reading tools › Frontend"): what a sample ended with, read
// from its detail: its scores and where its answer is.
import type { Message, MessageKind, SampleDetail } from "../api";
import { hasChannelPosts } from "./adapters";

/** One scorer's result: its name, its value as text, and its explanation (for a tooltip). */
export interface ScoreEntry {
  name: string;
  value: string;
  explanation?: string;
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "–";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The scorers of a sample in their order: `{verdict: {value: "APPROVE", explanation}}` gives verdict APPROVE. */
export function scoreEntries(scores: SampleDetail["scores"] | null | undefined): ScoreEntry[] {
  return Object.entries(scores ?? {}).map(([name, score]) => {
    if (score && typeof score === "object" && "value" in score) {
      const { value, explanation } = score as { value: unknown; explanation?: unknown };
      return { name, value: text(value), explanation: explanation ? String(explanation) : undefined };
    }
    return { name, value: text(score) };
  });
}

/**
 * Where a sample's answer is:
 * - `score`: a scorer recorded the answer it read (Inspect's `Score.answer`);
 * - `messages`: the last message of the answering agent in a view of the adopted branch: the output agent's
 *   channel posts (Orbit), the answer member's own conversation (a swarm), or the model chat's last assistant
 *   message (a single agent).
 * Null when nothing says which message holds the answer (several agents, none of them the answer).
 */
export type AnswerSource =
  | { type: "score"; scorer: string; text: string }
  | { type: "messages"; kind: MessageKind; agent: string | null; name: string | null };

export function answerSource(sample: Pick<SampleDetail, "scores" | "agents" | "adapters" | "facets">): AnswerSource | null {
  for (const [scorer, score] of Object.entries(sample.scores ?? {})) {
    const answer = score && typeof score === "object" ? (score as { answer?: unknown }).answer : undefined;
    if (typeof answer === "string" && answer.trim()) return { type: "score", scorer, text: answer.trim() };
  }
  const agents = sample.agents ?? [];
  const answering = agents.find((a) => a.is_answer);
  if (answering) {
    if (hasChannelPosts(sample) && answering.source !== "inspect_swarm") return { type: "messages", kind: "channel", agent: null, name: answering.name };
    return { type: "messages", kind: "agent", agent: answering.name, name: answering.name };
  }
  if (agents.length <= 1) return { type: "messages", kind: "chat", agent: null, name: agents[0]?.name ?? null };
  return null;
}

/** The message that holds the answer: the last one the answering agent wrote with any text. */
export function lastAnswer(messages: Pick<Message, "seq" | "author" | "role" | "content">[], source: Extract<AnswerSource, { type: "messages" }>): { seq: number; content: string } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (!m.content.trim()) continue;
    const mine = source.kind === "channel" ? m.author === `agent:${source.name}` : m.role === "assistant";
    if (mine) return { seq: m.seq, content: m.content };
  }
  return null;
}

/** The first line of a text, cut to `max` characters (the strip shows one line). */
export function firstLine(content: string, max = 160): string {
  const line = content.trim().split("\n").find((l) => l.trim()) ?? "";
  const one = line.trim().replace(/\s+/g, " ");
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}
