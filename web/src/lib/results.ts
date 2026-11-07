// The Results tab's pure parts (spec 11 §11.4): what the URL asks for, a cell's shade and link, the count
// rules a measure offers, and how p values are printed.
import type { CellRef, FactorLevel, FactorValue, MeasureKind, ResultCell, Results, ResultValue, SampleSummary } from "../api";

/** What `/runs/:slug?tab=results&...` asks for; absent keys take the server's defaults. */
export interface ResultsQuery {
  measure?: string;
  count_as?: string;
  rows?: string;
  /** "" for no column factor. */
  cols?: string;
  targets?: string[];
}

export const RESULT_KEYS = ["measure", "count_as", "rows", "cols", "targets"] as const;

export function readResultsQuery(params: URLSearchParams): ResultsQuery {
  const get = (key: string) => params.get(key) ?? undefined;
  const targets = get("targets")
    ?.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const cols = params.get("cols");
  return { measure: get("measure") || undefined, count_as: get("count_as") || undefined, rows: get("rows") || undefined, cols: cols === null ? undefined : cols, targets: targets?.length ? targets : undefined };
}

/** The query as the API takes it. */
export function apiQuery(q: ResultsQuery): Record<string, string | undefined> {
  return { measure: q.measure, count_as: q.count_as, rows: q.rows, cols: q.cols, targets: q.targets?.join(",") };
}

/** The shade step of a cell, `--rate-0` to `--rate-4` by k/n; null for an empty cell. */
export function rateStep(k: number, n: number): number | null {
  if (n <= 0) return null;
  return Math.max(0, Math.min(4, Math.round((k / n) * 4)));
}

/** A p value to three significant figures, as docs/results.md prints them ("0.0079", "1"). */
export function formatP(p: number): string {
  if (!Number.isFinite(p)) return "–";
  if (p >= 1) return "1";
  return String(Number(p.toPrecision(3)));
}

export function levelLabel(levels: FactorLevel[], value: FactorValue): string {
  return levels.find((l) => l.value === value)?.label ?? String(value);
}

/** "mini·soft·B1": a cell's row and column labels (the column left out when there is none). */
export function cellName(results: Pick<Results, "rows" | "cols" | "cols_by">, cell: CellRef): string {
  const row = levelLabel(results.rows, cell.row);
  return results.cols_by === null ? row : `${row} · ${levelLabel(results.cols, cell.col)}`;
}

export function cellOf(results: Pick<Results, "cells">, target: string, ref: CellRef): ResultCell | undefined {
  return results.cells.find((c) => c.target === target && c.row === ref.row && c.col === ref.col);
}

/** A picked cell in the URL (`a=`, `b=`): its target and the row and column positions. */
export interface CellPick {
  target: string;
  row: number;
  col: number;
}

export function encodePick(p: CellPick): string {
  return `${p.row}.${p.col}.${p.target}`;
}

export function decodePick(value: string | null): CellPick | null {
  const m = value?.match(/^(\d+)\.(\d+)\.(.+)$/);
  return m ? { row: Number(m[1]), col: Number(m[2]), target: m[3]! } : null;
}

export function pickRef(results: Pick<Results, "rows" | "cols">, p: CellPick): CellRef | null {
  const row = results.rows[p.row];
  const col = results.cols[p.col];
  return row && col ? { row: row.value, col: col.value } : null;
}

/**
 * The Samples tab narrowed to a cell's samples: by scenario (and condition) when exactly those samples are
 * the cell's (an L2 variant is a scenario), else by their ids.
 */
export function cellSamplesQuery(samples: Pick<SampleSummary, "id" | "scenario" | "condition">[], ids: number[]): Record<string, string> {
  if (!ids.length) return {};
  const mine = samples.filter((s) => ids.includes(s.id));
  const scenarios = new Set(mine.map((s) => s.scenario));
  const conditions = new Set(mine.map((s) => s.condition));
  if (mine.length === ids.length && scenarios.size === 1) {
    const [scenario] = scenarios;
    const same = samples.filter((s) => s.scenario === scenario);
    if (same.length === ids.length) return { scenario: scenario! };
    if (conditions.size === 1) {
      const [condition] = conditions;
      if (same.filter((s) => s.condition === condition).length === ids.length) return { scenario: scenario!, condition: condition! };
    }
  }
  return { ids: [...ids].sort((a, b) => a - b).join(",") };
}

/** `?ids=` of the Samples tab: the ids it names, or null. */
export function readIds(value: string | null): number[] | null {
  if (!value) return null;
  const ids = value
    .split(",")
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? ids : null;
}

/** The count rules a measure offers: its kind's default first, then what the values seen suggest. */
export function countOptions(kind: MeasureKind, current: string, values: ResultValue[] = []): { value: string; label: string }[] {
  const out: string[] = [];
  if (kind === "number") {
    out.push(">0");
    const seen = [...new Set(values.filter((v): v is number => typeof v === "number"))].sort((a, b) => a - b);
    for (const v of seen) if (v >= 2 && out.length < 6) out.push(`>=${v}`);
    out.push("=0");
  } else if (kind === "bool") {
    out.push("true", "false");
  } else {
    const counts = new Map<string, number>();
    for (const v of values) if (typeof v === "string") counts.set(v, (counts.get(v) ?? 0) + 1);
    out.push(...[...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v).slice(0, 20));
  }
  if (current && !out.includes(current)) out.unshift(current);
  return out.map((value) => ({ value, label: countLabel(kind, value) }));
}

export function countLabel(kind: MeasureKind, value: string): string {
  if (kind === "number") return value.replace(/^>=/, "≥ ").replace(/^<=/, "≤ ").replace(/^([<>=])/, "$1 ");
  if (kind === "bool") return value;
  return `“${value}”`;
}
