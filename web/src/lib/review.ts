// Blind review (spec 17 §2.9, §2.10): passes over the claims, the progress marks, and the words of the runs
// evidence (its legend, a dot's label and facts, a row's count) and of a quote's marks. Pure.
import type { EvidenceRun, RunsEvidence } from "../api";
import { seededOrder } from "./claims";

/** A pass under way: the claims still to show (the current one first) and the ones set aside in it. */
export interface PassState {
  queue: number[];
  aside: number[];
}

/** The first pass of a visit: the unanswered claims in the person's seeded order, the claims set aside earlier
 * in this browser session at the end (in their set-aside order), and `claim` (when unanswered) at the front.
 * The set-aside list starts empty: its claims are back in the pass. */
export function firstPass(unanswered: number[], seed: string, aside: number[] = [], claim: number | null = null): PassState {
  const open = new Set(unanswered);
  const later = aside.filter((idx, i) => open.has(idx) && aside.indexOf(idx) === i);
  const parked = new Set(later);
  const queue = [...seededOrder(unanswered, seed).filter((idx) => !parked.has(idx)), ...later];
  if (claim === null || !open.has(claim)) return { queue, aside: [] };
  return { queue: [claim, ...queue.filter((idx) => idx !== claim)], aside: [] };
}

/** The set-aside list kept for this browser session: the claims set aside on an earlier visit (`earlier`) that
 * still wait at the end of this pass, then the ones set aside in it. Kept so that a visit that ends before those
 * claims come round (a run opened from a claim, then `Back to the claim`) still puts them last next time. */
export function keptAside(earlier: number[], state: PassState): number[] {
  const waiting = new Set(state.queue);
  const now = new Set(state.aside);
  return [...earlier.filter((idx, i) => waiting.has(idx) && !now.has(idx) && earlier.indexOf(idx) === i), ...state.aside];
}

/** The current claim was answered: it leaves the pass. */
export function answered(state: PassState): PassState {
  return { queue: state.queue.slice(1), aside: state.aside };
}

/** The current claim is set aside: it leaves the pass and waits on the set-aside list. */
export function setAside(state: PassState): PassState {
  const current = state.queue[0];
  if (current === undefined) return state;
  return { queue: state.queue.slice(1), aside: [...state.aside, current] };
}

/** A pass ends when every claim in it has been answered or set aside. */
export function passEnded(state: PassState): boolean {
  return state.queue.length === 0;
}

/** The next pass: only the set-aside claims, in their set-aside order; the set-aside list empties as it starts. */
export function nextPass(state: PassState): PassState {
  return { queue: [...state.aside], aside: [] };
}

export type MarkState = "done" | "current" | "todo";

/** One mark per claim of the study: the answered claims first, then the current one, then the rest (claims
 * still to come and claims set aside alike). */
export function reviewMarks(total: number, done: number, current: boolean): MarkState[] {
  return Array.from({ length: total }, (_, i) => (i < done ? "done" : i === done && current ? "current" : "todo"));
}

/** Whether the marks are drawn: 24 at most on wide screens, 18 on phones (18 marks and their gaps fit 358px). */
export function marksShown(total: number, phone: boolean): boolean {
  return total <= (phone ? 18 : 24);
}

/** The progress text: `Claim {i} of {N}`, i the claims answered plus one (never past N). */
export function progressText(total: number, done: number): string {
  return `Claim ${Math.min(done + 1, Math.max(total, 1))} of ${total}`;
}

/** A piece of a line: identifiers (a target, a field) are `mono`. */
export interface Piece {
  text: string;
  mono?: boolean;
}

/** The legend of the runs evidence: what a filled dot means, with the target as recorded, then "Open any dot to
 * read the run." and, when a run has no value, "Dashed: no value." */
export function legend(evidence: Pick<RunsEvidence, "measure" | "target" | "sides">): Piece[] {
  const target: Piece = { text: evidence.target, mono: true };
  const [a, b] = evidence.sides;
  let lead: Piece[];
  if (evidence.measure.startsWith("outcome.")) {
    lead = [{ text: "Filled where " }, { text: evidence.measure.slice("outcome.".length), mono: true }, { text: " is true or above 0 for " }, target, { text: "." }];
  } else if (a && b && a.count_as !== b.count_as) {
    lead = [
      { text: "Filled where the probe scored " },
      target,
      { text: ` as ${a.count_as ?? "–"} (` },
      { text: a.variant, mono: true },
      { text: `) or ${b.count_as ?? "–"} (` },
      { text: b.variant, mono: true },
      { text: ")." },
    ];
  } else {
    lead = [{ text: "Filled where the probe scored " }, target, { text: ` as ${a?.count_as ?? "–"}.` }];
  }
  const none = evidence.sides.some((s) => s.runs.some((r) => r.value === null));
  return [...lead, { text: " Open any dot to read the run." }, ...(none ? [{ text: " Dashed: no value." }] : [])];
}

/** A run's value in words: `no value` when it has none. */
export function valueText(value: EvidenceRun["value"]): string {
  if (value === null) return "no value";
  return String(value);
}

const runName = (run: EvidenceRun) => run.run.name ?? run.run.slug;

/** A dot's accessible name: `{variant}, epoch {epoch}, {run name}: {value}`. */
export function dotLabel(variant: string, run: EvidenceRun): string {
  return `${variant}, epoch ${run.epoch}, ${runName(run)}: ${valueText(run.value)}`;
}

/** The facts line under the rows for a hovered or focused dot: `{variant} · epoch {epoch} · {measure} {value} ·
 * {run name}`. */
export function dotFacts(variant: string, measure: string, run: EvidenceRun): string {
  return `${variant} · epoch ${run.epoch} · ${measure} ${valueText(run.value)} · ${runName(run)}`;
}

/** A row's count at its end: `{k} of {n}` over the runs with a value, then `· {i} without a value` when any. */
export function rowCount(runs: EvidenceRun[]): string {
  const valued = runs.filter((r) => r.value !== null);
  const hits = valued.filter((r) => r.hit === true).length;
  const missing = runs.length - valued.length;
  return `${hits} of ${valued.length}${missing ? ` · ${missing} without a value` : ""}`;
}

/** A piece of a post's text: plain, or marked as the quoted words. */
export interface MarkedPiece {
  text: string;
  marked: boolean;
}

/** `content` sliced at the server's spans ([start, end) in UTF-16 units) into plain and marked pieces. Spans are
 * clamped to the string, sorted, and one that overlaps the one before is cut to start after it; no matching of
 * its own. */
export function markedPieces(content: string, marks: [number, number][]): MarkedPiece[] {
  const spans = marks
    .map(([s, e]) => [Math.max(0, Math.min(s, content.length)), Math.max(0, Math.min(e, content.length))] as const)
    .filter(([s, e]) => e > s)
    .sort((x, y) => x[0] - y[0]);
  const out: MarkedPiece[] = [];
  let at = 0;
  for (const [s, e] of spans) {
    const start = Math.max(s, at);
    if (e <= start) continue;
    if (start > at) out.push({ text: content.slice(at, start), marked: false });
    out.push({ text: content.slice(start, e), marked: true });
    at = e;
  }
  if (at < content.length || !out.length) out.push({ text: content.slice(at), marked: false });
  return out.filter((p) => p.text.length > 0 || out.length === 1);
}
