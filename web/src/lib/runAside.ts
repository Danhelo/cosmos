// The run page's aside (docs/specs/18 §2.1, "Aside"): which thread its card shows, whether the study door
// shows, and whether a study's audit run may show its findings. The page asks the veil (spec 17's `seen` and
// `blind` on the study's row of the project's studies list) and never decides it. Pure.
import type { RunSummary, StudySummary, ThreadSummary } from "../api";
import { canReviewBlind } from "./blind";

type AuditRun = Pick<RunSummary, "study">;

/** The thread card's thread: of the open threads, the newest (`last_at`) that mentions the viewer, else the
 * newest (RULINGS, "Open questions settled"); none without an open thread. */
export function pickThreadCard(items: readonly ThreadSummary[]): ThreadSummary | null {
  const open = items.filter((t) => t.status === "open");
  const newest = (list: ThreadSummary[]) => list.reduce<ThreadSummary | null>((best, t) => (!best || t.last_at > best.last_at ? t : best), null);
  return newest(open.filter((t) => t.mentions_me)) ?? newest(open);
}

/** The study's row of the studies list, for a study's audit run; null for any other run or without a row. */
function auditRow(run: AuditRun, studies: readonly StudySummary[] | null | undefined): StudySummary | null {
  if (run.study?.role !== "audit" || !studies) return null;
  return studies.find((s) => s.slug === run.study!.slug) ?? null;
}

/** Whether the study door shows: a study's audit run whose study the viewer may still review blind (a claim
 * unanswered and blind review not closed, as Home's first door). Not while the list loads, never on an experiment
 * run, never without the study's row. */
export function studyDoor(run: AuditRun, studies: readonly StudySummary[] | null | undefined): boolean {
  const row = auditRow(run, studies);
  return row !== null && canReviewBlind(row.blind ?? "none", row.claim_count ?? 0, row.claims_answered ?? 0);
}

/**
 * Whether the run's findings show: `wait` while a study's audit run has no studies list yet (nothing is drawn,
 * so findings never flash first), `veiled` while the viewer's `seen` on that study is false (spec 17's Veil in
 * their place), else `open`. Experiment runs and share links are never veiled.
 */
export function findingsState(run: AuditRun, studies: readonly StudySummary[] | null | undefined, shared = false): "open" | "wait" | "veiled" {
  if (shared || run.study?.role !== "audit") return "open";
  if (!studies) return "wait";
  return auditRow(run, studies)?.seen === false ? "veiled" : "open";
}
