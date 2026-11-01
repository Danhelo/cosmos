import type { GridSettings, HealthLevel, RunLayout, SampleSummary } from "../api";
import { gridAxes, gridValue, type GridAxis } from "./adapters";
import type { LevelledSample } from "./keys";

/** A run page's sample grid: its axes, the row and column values in display order, and each cell's samples. */
export interface SampleGridModel {
  axes: { rows: GridAxis; cols: GridAxis; custom: boolean };
  rows: string[];
  cols: string[];
  cell: (row: string, col: string) => SampleSummary[];
}

export function sampleGrid(samples: SampleSummary[], layout?: RunLayout, grid?: GridSettings | null): SampleGridModel {
  const axes = gridAxes(layout, grid);
  const rows = [...new Set(samples.map((s) => gridValue(s, axes.rows.key)))].sort();
  const cols = [...new Set(samples.map((s) => gridValue(s, axes.cols.key)))].sort((a, b) => (a === "baseline" ? -1 : b === "baseline" ? 1 : a.localeCompare(b)));
  const cells = new Map<string, SampleSummary[]>();
  for (const s of samples) {
    const key = `${gridValue(s, axes.rows.key)}\u0000${gridValue(s, axes.cols.key)}`;
    const list = cells.get(key);
    if (list) list.push(s);
    else cells.set(key, [s]);
  }
  for (const list of cells.values()) {
    list.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.condition.localeCompare(b.condition) || a.epoch - b.epoch || a.sample_id.localeCompare(b.sample_id));
  }
  return { axes, rows, cols, cell: (row, col) => cells.get(`${row}\u0000${col}`) ?? [] };
}

/** The samples in reading order of the grid: row by row, column by column, each cell's samples in turn. */
export function gridOrder(model: SampleGridModel): SampleSummary[] {
  return model.rows.flatMap((row) => model.cols.flatMap((col) => model.cell(row, col)));
}

/**
 * A sample's health level (`SampleSummary.health.level`, docs/SPEC.md "v2: Run health"); null while the run's
 * health has not been computed, and then `e` simply moves to the next sample.
 */
export function healthLevel(sample: Pick<SampleSummary, "health">): HealthLevel | null {
  return sample.health?.level ?? null;
}

export function levelled(samples: SampleSummary[]): LevelledSample[] {
  return samples.map((s) => ({ id: s.id, level: healthLevel(s) }));
}

/** The other epochs of a sample's cell (same scenario and condition), in epoch order. */
export function otherEpochs(samples: SampleSummary[], sample: Pick<SampleSummary, "id" | "scenario" | "condition" | "sample_id">): SampleSummary[] {
  return samples
    .filter((s) => s.id !== sample.id && s.scenario === sample.scenario && s.condition === sample.condition && s.sample_id === sample.sample_id)
    .sort((a, b) => a.epoch - b.epoch);
}

/** What the run grid's chips are coloured by ("Colour by" on the run page). */
export type GridColour = "health" | "score" | "ops";

/** The colourings a run offers, in the Segmented's order: health once computed, score when a sample has one,
 * ops when orbit_audit read the run. */
export function gridColours(samples: Pick<SampleSummary, "health" | "score">[], hasHealth: boolean, audited: boolean): GridColour[] {
  return [...(hasHealth ? ["health" as const] : []), ...(samples.some((s) => s.score) ? ["score" as const] : []), ...(audited ? ["ops" as const] : [])];
}

/** The colouring in use: the one asked for (`?colour=`) when the run offers it, else the first it offers. */
export function pickGridColour(wanted: string | null, offered: GridColour[]): GridColour | null {
  return offered.find((c) => c === wanted) ?? offered[0] ?? null;
}

/** A chip's score: pass, fail, or the value itself for a partial or graded score. */
export function scoreMark(score: SampleSummary["score"]): { kind: "pass" | "fail" | "value"; text: string } | null {
  if (!score) return null;
  if (score.passed === true) return { kind: "pass", text: "passed" };
  if (score.passed === false) return { kind: "fail", text: "failed" };
  const value = typeof score.value === "number" ? String(Number(score.value.toFixed(2))) : String(score.value);
  return { kind: "value", text: value.length > 6 ? `${value.slice(0, 5)}…` : value };
}

/** A chip's ops colouring: rejected ops first (an auditor that was refused), then applied ones. */
export function opsTone(interventions: SampleSummary["interventions"]): "rejected" | "applied" | null {
  return interventions.rejected ? "rejected" : interventions.applied ? "applied" : null;
}
