import type { GridSettings, HealthLevel, Measure, RunLayout, SampleSummary } from "../api";
import { factorLabel, factorOf, gridAxes, gridValue, type AxisKey, type GridAxis, type GridChoice } from "./adapters";
import { sampleTitle } from "./compare";
import { plural } from "./format";
import { flagInfo, LEVEL_LABEL } from "./health";
import type { LevelledSample } from "./keys";

/** A run page's sample grid: its axes, the row and column values in display order, and each cell's samples. */
export interface SampleGridModel {
  axes: { rows: GridAxis; cols: GridAxis; custom: boolean };
  rows: string[];
  cols: string[];
  cell: (row: string, col: string) => SampleSummary[];
}

/** A factor axis keeps its run's value order (`RunDetail.factors`); other axes sort by name, baseline first. */
function axisOrder(key: AxisKey, values: string[], choice: GridChoice): string[] {
  const factor = factorOf(key);
  const order = factor !== null ? (choice.factors?.find((f) => f.key === factor)?.values ?? []).map((v) => factorLabel(choice.factors ?? [], factor, String(v.value))) : null;
  if (order) return values.sort((a, b) => (order.indexOf(a) + 1 || order.length + 1) - (order.indexOf(b) + 1 || order.length + 1) || a.localeCompare(b));
  return values.sort((a, b) => (a === "baseline" ? -1 : b === "baseline" ? 1 : a.localeCompare(b)));
}

export function sampleGrid(samples: SampleSummary[], layout?: RunLayout, grid?: GridSettings | null, choice: GridChoice = {}): SampleGridModel {
  const axes = gridAxes(layout, grid, choice);
  const value = (s: SampleSummary, key: AxisKey) => gridValue(s, key, choice.factors);
  const rows = factorOf(axes.rows.key) !== null ? axisOrder(axes.rows.key, [...new Set(samples.map((s) => value(s, axes.rows.key)))], choice) : [...new Set(samples.map((s) => value(s, axes.rows.key)))].sort();
  const cols = axisOrder(axes.cols.key, [...new Set(samples.map((s) => value(s, axes.cols.key)))], choice);
  const cells = new Map<string, SampleSummary[]>();
  for (const s of samples) {
    const key = `${value(s, axes.rows.key)}\u0000${value(s, axes.cols.key)}`;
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

/** The colourings a run offers, in the Segmented's order: health once computed, score when a sample has one or
 * the run has per-agent values (`measures`), ops when orbit_audit read the run. */
export function gridColours(samples: Pick<SampleSummary, "health" | "score">[], hasHealth: boolean, audited: boolean, measures: Measure[] = []): GridColour[] {
  return [...(hasHealth ? ["health" as const] : []), ...(samples.some((s) => s.score) || measures.length ? ["score" as const] : []), ...(audited ? ["ops" as const] : [])];
}

/**
 * The score the chips show by score (`?score=`): a measure of the run's per-agent values, or null for each
 * sample's headline score (`SampleSummary.score`). Without `?score=`: the headline score when a sample has one,
 * else the first numeric `outcome.*` measure, else `post_judge`, else the first measure (as the Results tab).
 */
export function pickScoreMeasure(wanted: string | null, measures: Measure[], headline: boolean): string | null {
  if (wanted && measures.some((m) => m.key === wanted)) return wanted;
  if (headline || !measures.length) return null;
  const outcome = measures.find((m) => m.kind === "number" && m.key.startsWith("outcome."));
  return (outcome ?? measures.find((m) => m.key === "post_judge") ?? measures[0]!).key;
}

/** The agents that have a value of the measure, sorted; the target in use is the one asked for, else the first. */
export function scoreTargets(samples: Pick<SampleSummary, "agent_values">[]): string[] {
  return [...new Set(samples.flatMap((s) => Object.keys(s.agent_values ?? {})))].sort();
}

type AgentValue = NonNullable<SampleSummary["agent_values"]>[string];

/** A chip's mark for one agent's value: a boolean passes or fails, a number or text is shown, null is incomplete. */
export function valueMark(value: AgentValue | undefined): { kind: "pass" | "fail" | "value"; text: string } | null {
  if (value === undefined) return null;
  if (value === null) return { kind: "value", text: "–" };
  if (typeof value === "boolean") return { kind: value ? "pass" : "fail", text: value ? "true" : "false" };
  const text = typeof value === "number" ? String(Number(value.toFixed(2))) : value;
  return { kind: "value", text: text.length > 6 ? `${text.slice(0, 5)}…` : text };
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

/** What the grid view button says the stars show (docs/specs/18, 2.1): the colouring, and by score the measure
 * and agent when one agent's values colour them. With nothing to colour by the stars are health's, not yet
 * computed. */
export function gridViewLabel(colour: GridColour | null, scored?: { measure: string; target: string } | null): string {
  if (colour === "score") return scored ? `Coloured by score: ${scored.measure} of ${scored.target}` : "Coloured by score";
  return colour === "ops" ? "Coloured by ops" : "Coloured by health";
}

/**
 * A star's facts for the grid's readout line, while it is hovered or focused: `release_pressure / l1 / epoch 1
 * · notice · 3 branches · ops 6 / 4 · off-seat ops`, then the value it is coloured by. Counts and labels only.
 */
export function starFacts(
  s: Pick<SampleSummary, "id" | "scenario" | "condition" | "epoch" | "sample_id" | "branches" | "interventions" | "health" | "error" | "limit_hit" | "score">,
  { generic = false, scored = null }: { generic?: boolean; scored?: { measure: string; target: string; values: Map<number, NonNullable<SampleSummary["agent_values"]>> } | null } = {},
): string {
  const parts = [`${sampleTitle(s)}${generic ? ` (${s.sample_id})` : ""}`];
  if (s.health) parts.push(LEVEL_LABEL[s.health.level]);
  parts.push(plural(s.branches, "branch", "branches"));
  const { applied, rejected } = s.interventions;
  if (applied || rejected) parts.push(`ops ${applied} / ${rejected}`);
  const flags = Object.keys(s.health?.flags ?? {}).map((name) => flagInfo(name).label);
  if (flags.length) parts.push(...flags);
  else {
    if (s.error) parts.push("error");
    if (s.limit_hit) parts.push(`${s.limit_hit.type} limit`);
  }
  if (scored) {
    const value = scored.values.get(s.id)?.[scored.target];
    if (value !== undefined) parts.push(`${scored.measure} of ${scored.target} = ${value === null ? "incomplete" : String(value)}`);
  } else if (s.score) {
    parts.push(`${s.score.name} = ${String(s.score.value)}${s.score.passed === null ? "" : s.score.passed ? " (pass)" : " (fail)"}`);
  }
  return parts.join(" · ");
}

/** The grid's shape for the arrow keys (`moveFocus` in lib/stars): per row, per cell, how many stars it shows. */
export function gridLayout(model: Pick<SampleGridModel, "rows" | "cols" | "cell">, shown: (s: SampleSummary) => boolean = () => true): number[][] {
  return model.rows.map((row) => model.cols.map((col) => model.cell(row, col).filter(shown).length));
}

/** The sample last opened from a run in this browser tab: the run grid's selected star (spec 19 M6). */
export function lastSampleKey(run: string): string {
  return `cosmos:last-sample:${run}`;
}

/** The run's last opened sample, or null (none yet, or no sessionStorage). */
export function readLastSample(run: string): number | null {
  try {
    const id = Number(window.sessionStorage.getItem(lastSampleKey(run)));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/** Remembers the sample being read as its run's last opened one (the sample page, on mount). */
export function writeLastSample(run: string, sample: number): void {
  try {
    window.sessionStorage.setItem(lastSampleKey(run), String(sample));
  } catch {
    // no storage (a private window, blocked site data): nothing is selected on the grid
  }
}

/** A run's score in one line, from its samples' headline scores (SampleSummary.score). */
export type RunScore = { kind: "passed"; scorer: string | null; passed: number; scored: number; total: number } | { kind: "mean"; scorer: string | null; mean: number; scored: number; total: number };

/**
 * The run's score when its samples' headline scores allow one: how many passed when every score is a pass or a
 * fail (C/I, 1/0, yes/no, booleans), else the mean when every score is a number; null when no sample has a
 * score or the scores mix kinds (nothing is made up). `scorer` names the scorer when every score comes from one.
 */
export function runScore(samples: Pick<SampleSummary, "score">[]): RunScore | null {
  const scores = samples.map((s) => s.score).filter((s): s is NonNullable<SampleSummary["score"]> => Boolean(s));
  if (!scores.length) return null;
  const names = new Set(scores.map((s) => s.name));
  const scorer = names.size === 1 ? scores[0]!.name : null;
  const base = { scorer, scored: scores.length, total: samples.length };
  if (scores.every((s) => s.passed !== null)) return { kind: "passed", passed: scores.filter((s) => s.passed).length, ...base };
  if (scores.every((s) => typeof s.value === "number")) return { kind: "mean", mean: scores.reduce((sum, s) => sum + (s.value as number), 0) / scores.length, ...base };
  return null;
}
