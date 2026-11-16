// An agent's trace (docs/specs/15 §2.6 item 3): the counted label of its disclosure, each step's mark and
// numbers, and the line under the steps. Counts only, computed from what cosmos recorded; never a sentence. Pure.
import type { MentionReads, Step } from "../api";
import { compactCount, waitLabel } from "./agents";

/** The read types, as they are counted, with their words. */
const WORDS: [keyof MentionReads, string, string][] = [
  ["runs", "run", "runs"],
  ["samples", "sample", "samples"],
  ["branches", "branch", "branches"],
  ["messages", "message", "messages"],
  ["studies", "study", "studies"],
  ["claims", "claim", "claims"],
  ["highlights", "highlight", "highlights"],
  ["comments", "comment", "comments"],
  ["searches", "search", "searches"],
];

/** "a", "a and b", "a, b and c". */
function joined(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

const steps = (n: number) => (n === 1 ? "1 step" : `${n} steps`);

/** What was read, largest first, at most three types: "3 branches and 31 messages"; "" with no reads. */
export function readCounts(reads: MentionReads | undefined): string {
  const counted = WORDS.map(([key, one, many], order) => ({ n: reads?.[key] ?? 0, one, many, order }))
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n || a.order - b.order)
    .slice(0, 3);
  return joined(counted.map((c) => `${c.n} ${c.n === 1 ? c.one : c.many}`));
}

/** How long a turn took, from its first step to its answer ("41 s", "3 m 12 s"); null while unknown. */
export function turnDuration(started: string | null | undefined, finished: string | null | undefined): string | null {
  if (!started || !finished) return null;
  const ms = Date.parse(finished) - Date.parse(started);
  return Number.isFinite(ms) && ms >= 0 ? waitLabel(ms) : null;
}

/**
 * The trace toggle's label: "Read 3 branches and 31 messages in 6 steps · 41 s"; with no reads "4 steps · 12 s";
 * while the agent works "5 steps so far" (no duration: numbers never count up).
 */
export function traceLabel(p: { steps: number; reads?: MentionReads; started_at?: string | null; finished_at?: string | null; working: boolean }): string {
  if (p.working) return `${steps(p.steps)} so far`;
  const counts = readCounts(p.reads);
  const duration = turnDuration(p.started_at, p.finished_at);
  const head = counts ? `Read ${counts} in ${steps(p.steps)}` : steps(p.steps);
  return duration ? `${head} · ${duration}` : head;
}

/** A step's 6px mark (§2.6): its shape and the word that names it (visually hidden, and its title). */
export type MarkShape = "running" | "read" | "write" | "think" | "tool" | "note";

const MARK_WORDS: Record<Step["kind"], string> = { read: "read", write: "write", think: "model call", tool: "tool", note: "note" };

/** A kind this build does not know is marked as a note: the mark's class and word never come from the step. */
export function stepMark(step: Pick<Step, "kind" | "status">): { shape: MarkShape; word: string } {
  const kind = Object.hasOwn(MARK_WORDS, step.kind) ? step.kind : "note";
  return { shape: step.status === "running" ? "running" : kind, word: MARK_WORDS[kind] };
}

/** A step's numbers at the right: its duration when 1 s or more, and its tokens when known ("2.1k tok"). */
export function stepNumbers(step: Pick<Step, "started_at" | "finished_at" | "input_tokens" | "output_tokens">): string {
  const parts: string[] = [];
  if (step.finished_at) {
    const ms = Date.parse(step.finished_at) - Date.parse(step.started_at);
    if (Number.isFinite(ms) && ms >= 1000) parts.push(waitLabel(ms));
  }
  if (step.input_tokens !== null || step.output_tokens !== null) parts.push(`${compactCount((step.input_tokens ?? 0) + (step.output_tokens ?? 0))} tok`);
  return parts.join(" · ");
}

/** A total of tokens, when any is known. */
export function tokenTotal(input: number | null | undefined, output: number | null | undefined): number | null {
  if ((input ?? null) === null && (output ?? null) === null) return null;
  return (input ?? 0) + (output ?? 0);
}

/** The line under the steps: "14:02:11 to 14:02:52 · 32,020 tokens (31,200 in, 820 out) · delivered 2 times". */
export function traceFooter(p: { started_at?: string | null; finished_at?: string | null; input_tokens?: number | null; output_tokens?: number | null; attempts?: number }, clock: (iso: string) => string): string {
  const parts: string[] = [];
  if (p.started_at) parts.push(p.finished_at ? `${clock(p.started_at)} to ${clock(p.finished_at)}` : clock(p.started_at));
  const total = tokenTotal(p.input_tokens, p.output_tokens);
  if (total !== null) parts.push(`${total.toLocaleString("en-US")} tokens (${(p.input_tokens ?? 0).toLocaleString("en-US")} in, ${(p.output_tokens ?? 0).toLocaleString("en-US")} out)`);
  if ((p.attempts ?? 1) > 1) parts.push(`delivered ${p.attempts} times`);
  return parts.join(" · ");
}

/** A time of day in the viewer's zone, to the second ("14:02:11"). */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
