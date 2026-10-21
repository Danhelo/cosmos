import type { DiffRow, DiffStatus, Message } from "../api";

/** Status of a diff row from its two sides (the API sends one too; this is the fallback and the reference). */
export function rowStatus(left: Message | null, right: Message | null): DiffStatus {
  if (left && !right) return "left_only";
  if (right && !left) return "right_only";
  if (!left || !right) return "same";
  return left.content === right.content && left.author === right.author && left.sender === right.sender
    ? "same"
    : "changed";
}

export function effectiveStatus(row: DiffRow): DiffStatus {
  return row.status ?? rowStatus(row.left, row.right);
}

export interface DiffSections {
  /** Rows shared by both branches before the fork. */
  prefix: DiffRow[];
  /** Rows from the fork point on. */
  rest: DiffRow[];
}

export function splitAtFork(rows: DiffRow[], commonPrefix: number): DiffSections {
  const cut = Math.max(0, Math.min(commonPrefix, rows.length));
  return { prefix: rows.slice(0, cut), rest: rows.slice(cut) };
}

export type DiffSummary = Record<DiffStatus, number>;

export function summarize(rows: DiffRow[]): DiffSummary {
  const out: DiffSummary = { same: 0, changed: 0, left_only: 0, right_only: 0 };
  for (const row of rows) out[effectiveStatus(row)] += 1;
  return out;
}

export const STATUS_LABEL: Record<DiffStatus, string> = {
  same: "same",
  changed: "changed",
  left_only: "only in A",
  right_only: "only in B",
};
