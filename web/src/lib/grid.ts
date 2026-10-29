import type { GridSettings, RunLayout, SampleSummary } from "../api";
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
 * A sample's health level, when the server sends one (`SampleSummary.health.level`, from run health); null
 * otherwise, and then `e` simply moves to the next sample.
 */
export function healthLevel(sample: SampleSummary): string | null {
  const health = (sample as SampleSummary & { health?: { level?: unknown } | null }).health;
  return typeof health?.level === "string" && health.level ? health.level : null;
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
