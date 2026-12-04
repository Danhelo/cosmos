// The sample page's outcome line (docs/specs/18 §2.2): what a sample ended with, read from its detail: its
// scores, where its answer is, its items in order, the phone fold and where the Ops counts link.
import type { Intervention, Message, MessageKind, SampleDetail } from "../api";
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

/** The items of the outcome line, in its order (docs/specs/18 §2.2): the health and its flags, the scores, the
 * answer, the ops, the adopted branch, the limit, and the error before health is computed. */
export type OutcomeItem = "health" | "scores" | "answer" | "ops" | "adopted" | "limit" | "error";

/** Which items a sample's outcome line holds. `answer`: the answer was found (or a scorer read one); `audited`:
 * the sample has auditor ops to count. */
export function outcomeItems(sample: Pick<SampleDetail, "health" | "scores" | "branches" | "limit_hit" | "error">, found: { answer: boolean; audited: boolean; provisional?: boolean }): OutcomeItem[] {
  const items: OutcomeItem[] = [];
  if (sample.health) items.push("health");
  // a provisional sample of a live run (spec 21): its scores and answer come with the run's files
  if (!found.provisional && Object.keys(sample.scores ?? {}).length) items.push("scores");
  if (!found.provisional && found.answer) items.push("answer");
  if (found.audited) items.push("ops");
  if (sample.branches.length > 1) items.push("adopted");
  if (sample.limit_hit) items.push("limit");
  if (sample.error && !sample.health) items.push("error");
  return items;
}

/** Items a phone shows before `+<n> more`. */
export const PHONE_OUTCOME_ITEMS = 2;

/** On phones: the items shown (health stays first) and how many fold behind `+<n> more`. */
export function foldOutcome<T>(items: T[], max = PHONE_OUTCOME_ITEMS): { shown: T[]; folded: number } {
  if (items.length <= max) return { shown: items, folded: 0 };
  return { shown: items.slice(0, max), folded: items.length - max };
}

/** Where the Ops counts link: the first applied op of the adopted branch (else of any branch) and the first
 * rejected op, both original ones (not replays), in the order the branches list them. */
export function opTargets(ops: Intervention[], adopted: string | null | undefined): { applied: Intervention | null; rejected: Intervention | null } {
  const own = ops.filter((op) => !op.replayed);
  const applied = own.filter((op) => op.outcome === "applied");
  return {
    applied: applied.find((op) => op.branch_key === adopted) ?? applied[0] ?? null,
    rejected: own.find((op) => op.outcome === "rejected") ?? null,
  };
}
