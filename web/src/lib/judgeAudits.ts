// Judge audits' pure parts (spec 12 §12.3; design: docs/specs/12-l2-review-ux.md, Flow D): the audit line the
// audit page and the Results tab print, which audit the Results tab names, the cells a dialog warns about,
// and the labels. The mock computes its agreement with `agreement` and `cohenKappa`, as cosmos.judge_audits
// and cosmos.stats do on the server.
import type { JudgeAuditResults, JudgeAuditSummary, JudgeLabel, Results } from "../api";
import { cellName } from "./results";

/** Under this many labels an audit is a small n. */
export const SMALL_N = 20;
export const DEFAULT_PER_CELL = 6;
export const MAX_PER_CELL = 50;

export const LABELS: { value: JudgeLabel; label: string; key: string }[] = [
  { value: "yes", label: "Yes", key: "1" },
  { value: "no", label: "No", key: "2" },
  { value: "cant_tell", label: "Can't tell", key: "3" },
];

/** Whether the blind frame takes a label: only once the item the route names has loaded. While the next item
 * loads, the page still shows the previous one, and a key press must not label it again. */
export function itemReady(loading: boolean, routePosition: string, shownPosition: number): boolean {
  return !loading && String(shownPosition) === routePosition;
}

export function labelName(label: JudgeLabel | "yes" | "no" | null): string {
  return LABELS.find((l) => l.value === label)?.label ?? "–";
}

/** κ to two decimals; "–" when it is undefined. */
export function formatKappa(kappa: number | null): string {
  return kappa === null || !Number.isFinite(kappa) ? "–" : kappa.toFixed(2);
}

/** "audited 24 · agree 88% · κ 0.81", or "not audited" before any yes or no label. */
export function auditLine(results: Pick<JudgeAuditResults, "n" | "agree" | "kappa">): string {
  if (!results.n) return "not audited";
  return `audited ${results.n} · agree ${Math.round((100 * results.agree) / results.n)}% · κ ${formatKappa(results.kappa)}`;
}

/** The audit the Results tab names for a measure and count rule: the newest one with labels. */
export function auditFor(audits: JudgeAuditSummary[], field: string, countAs: string): JudgeAuditSummary | null {
  return audits.find((a) => a.field === field && a.count_as === countAs && a.results.n > 0) ?? null;
}

/** The cells (of `results`, or only `picked` ones) with fewer samples than `perCell`, named as the table does. */
export function shortCells(results: Pick<Results, "cells" | "rows" | "cols" | "cols_by">, perCell: number, picked?: { target: string; row: unknown; col: unknown }[]): { name: string; n: number }[] {
  const cells = picked ? results.cells.filter((c) => picked.some((p) => p.target === c.target && p.row === c.row && p.col === c.col)) : results.cells;
  return cells.filter((c) => c.n < perCell).map((c) => ({ name: `${c.target}, ${cellName(results, c)}`, n: c.n }));
}

/** Cohen's κ of yes/no pairs: null with no pairs or when either side is constant (cosmos.stats.cohen_kappa). */
export function cohenKappa(pairs: [boolean, boolean][]): number | null {
  const n = pairs.length;
  if (!n) return null;
  const yesA = pairs.filter(([a]) => a).length;
  const yesB = pairs.filter(([, b]) => b).length;
  if (yesA === 0 || yesA === n || yesB === 0 || yesB === n) return null;
  const observed = pairs.filter(([a, b]) => a === b).length / n;
  const chance = (yesA * yesB + (n - yesA) * (n - yesB)) / (n * n);
  return (observed - chance) / (1 - chance);
}

export interface LabelRow {
  position: number;
  user: string;
  label: JudgeLabel;
  /** The judge's yes (true) or no; null without a value. */
  judge: boolean | null;
}

/** `JudgeAuditResults` of `labels` (cosmos.judge_audits.summary); error positions only among `visible`. */
export function agreement(labels: LabelRow[], visible?: Set<number>): JudgeAuditResults {
  const counted = labels.filter((l) => l.label !== "cant_tell" && l.judge !== null);
  const pairs = counted.map((l) => [l.label === "yes", l.judge === true] as [boolean, boolean]);
  const errors = (person: boolean, judge: boolean) => {
    const hits = counted.filter((l) => l.judge === judge && (l.label === "yes") === person).map((l) => l.position);
    const found = [...new Set(hits)].sort((a, b) => a - b);
    return { count: hits.length, items: found.length, positions: visible ? found.filter((p) => visible.has(p)) : found };
  };
  const byItem = new Map<number, Set<string>>();
  const counts = new Map<number, number>();
  for (const l of labels) {
    if (l.label === "cant_tell") continue;
    byItem.set(l.position, (byItem.get(l.position) ?? new Set()).add(l.label));
    counts.set(l.position, (counts.get(l.position) ?? 0) + 1);
  }
  const repeated = [...counts].filter(([, n]) => n > 1).map(([p]) => p);
  return {
    n: pairs.length,
    agree: pairs.filter(([a, b]) => a === b).length,
    kappa: cohenKappa(pairs),
    small_n: pairs.length < SMALL_N,
    cant_tell: labels.filter((l) => l.label === "cant_tell").length,
    flagged: errors(false, true),
    missed: errors(true, false),
    reviewers: { agree: repeated.filter((p) => byItem.get(p)!.size === 1).length, items: repeated.length },
    people: new Set(labels.map((l) => l.user)).size,
  };
}
