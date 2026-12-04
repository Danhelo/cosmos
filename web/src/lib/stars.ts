import type { HealthLevel, LevelCounts, ResultValue, SampleSummary } from "../api";
import { sampleTitle } from "./compare";
import { truncate, plural } from "./format";
import { opsTone, scoreMark, valueMark, type GridColour } from "./grid";
import { flagInfo, LEVEL_LABEL, LEVELS, levelCount, levelCountsText } from "./health";
import { carriesLabel } from "./tags";

/**
 * Samples as stars (docs/specs/18, 2.1): what a star's mark shows, how large it is, its accessible name, the
 * small stars of a run's strip, and the constellation's keyboard moves. Pure: Stars.tsx and the run grid draw
 * what these return.
 */

/** What a star's mark shows (`data-mark`): its meaning within one colouring, each with its own shape. */
export type StarKind = "clean" | "notice" | "dirty" | "none" | "pass" | "fail" | "value" | "rejected" | "applied" | "pending" | "running" | "quiet";

/** A sample's state while a run is live: not started, running, not heard from (announced running in a run that
 * stalled or ended: `liveStarStatus`), or done. */
export type StarStatus = "pending" | "running" | "quiet" | "done";

/** Colour by score with a per-agent measure: each sample's value of `measure` for `target` (by sample id). */
export interface ScoredBy {
  measure: string;
  target: string;
  values: Map<number, Record<string, ResultValue>>;
}

export interface StarMarkInfo {
  mark: StarKind;
  /** The token the mark is drawn in (stars.css sets it from `data-mark`; listed here for tests and the kit). */
  colourToken: string;
  /** The caption's value when the mark shows a value (`–` for incomplete or none). */
  value?: string;
  /** An error or a limit marks the star (`.star-error`, `.star-limit`) only when coloured by health. */
  error: boolean;
  limit: boolean;
}

const COLOUR: Record<StarKind, string> = {
  clean: "--star-clean",
  notice: "--star-notice",
  dirty: "--star-dirty",
  none: "--star-none",
  pass: "--star-pass",
  fail: "--star-dirty",
  value: "--star-none",
  rejected: "--op-rejected",
  applied: "--op-applied",
  pending: "--star-none",
  running: "--aurora",
  quiet: "--star-none",
};

/** The reserved states of a live run: drawn at the smallest step whatever the branches. */
export const RESERVED: readonly StarKind[] = ["pending", "running", "quiet"];

/**
 * A sample's mark under a colouring (the 2.1 table). `pending` and `running` come first; coloured by score or
 * ops no health shape is drawn, so a fail never looks like a dirty sample. With no colouring (`null`) a star
 * is a dim disc.
 */
export function starMark(sample: SampleSummary, colour: GridColour | null, scored?: ScoredBy | null, status?: StarStatus): StarMarkInfo {
  const info = (mark: StarKind, value?: string): StarMarkInfo => {
    const byHealth = colour === "health" && !RESERVED.includes(mark);
    return { mark, colourToken: COLOUR[mark], ...(value === undefined ? {} : { value }), error: byHealth && !!sample.error, limit: byHealth && !!sample.limit_hit };
  };
  if (status === "pending" || status === "running" || status === "quiet") return info(status);
  if (colour === "score") {
    const score = scored ? valueMark(scored.values.get(sample.id)?.[scored.target]) : scoreMark(sample.score);
    if (!score) return info("value", "–");
    return score.kind === "value" ? info("value", score.text) : info(score.kind);
  }
  if (colour === "ops") return info(opsTone(sample.interventions) ?? "none");
  if (colour === "health") return info(sample.health?.level ?? "none");
  return info("none");
}

/** A star's size step from its branch count: 1 branch 1, 2 → 2, 3 → 3, 4 or more → 4. */
export function starStep(branches: number): 1 | 2 | 3 | 4 {
  return Math.min(4, Math.max(1, Math.floor(branches) || 1)) as 1 | 2 | 3 | 4;
}

export interface StarNameOptions {
  /** Inspect and single runs: the sample's id follows its cell. */
  generic?: boolean;
  scored?: ScoredBy | null;
  /** The tag the grid is filtered by. */
  tag?: string | null;
  /** Pick mode: the checkbox's name. */
  pick?: boolean;
  status?: StarStatus;
}

/**
 * A star's accessible name (also its title): `release_pressure / l1 / epoch 1: notice (rejected ops), 3
 * branches, ops 6 applied 4 rejected`, then the error, the limit, the score, the tags and where the filter's
 * tag sits, as they apply. Pick mode names the checkbox `Compare <cell / epoch>`.
 */
export function starName(sample: SampleSummary, opts: StarNameOptions = {}): string {
  const head = `${sampleTitle(sample)}${opts.generic ? ` (${sample.sample_id})` : ""}`;
  if (opts.pick) return `Compare ${head}`;
  if (opts.status === "pending") return `${head}: not started`;
  if (opts.status === "running") return `${head}: running`;
  if (opts.status === "quiet") return `${head}: not heard from`;
  const parts: string[] = [];
  const health = sample.health;
  if (health) {
    const flags = Object.keys(health.flags ?? {}).map((name) => flagInfo(name).label);
    parts.push(`${LEVEL_LABEL[health.level]}${flags.length ? ` (${flags.join(", ")})` : ""}`);
  }
  parts.push(plural(sample.branches, "branch", "branches"));
  const { applied, rejected } = sample.interventions;
  if (applied || rejected) parts.push(`ops ${applied} applied ${rejected} rejected`);
  let name = `${head}: ${parts.join(", ")}`;
  if (sample.error) name += `, error: ${truncate(sample.error, 120)}`;
  if (sample.limit_hit) name += `, stopped: ${sample.limit_hit.type} limit`;
  const scored = opts.scored;
  if (scored) {
    const value = scored.values.get(sample.id)?.[scored.target];
    if (value !== undefined) name += `, ${scored.measure} of ${scored.target} = ${value === null ? "incomplete" : String(value)}`;
  } else if (sample.score) {
    const { name: measure, value, passed } = sample.score;
    name += `, score ${measure} = ${String(value)}${passed === null ? "" : passed ? " (pass)" : " (fail)"}`;
  }
  const own = sample.tags ?? [];
  if (own.length) name += `, tags: ${own.join(", ")}`;
  if (opts.tag && carriesLabel(own, opts.tag) === "inside") name += `, ${opts.tag}: on a branch or message inside`;
  return name;
}

/** What one star of a strip stands for: a health level, or a live run's states (`none`: finished, its health
 * not computed until the final parse; `quiet`: not heard from, a stalled run's or a dropped stream's). */
export type StripLevel = HealthLevel | "none" | "quiet" | "running" | "pending";

/** The strip's order: clean, notice, dirty (the Main board), then finished without health, not heard from,
 * running and not started. */
export const STRIP_ORDER: readonly StripLevel[] = [...LEVELS, "none", "quiet", "running", "pending"];

export type StripCounts = Partial<Record<StripLevel, number>>;

/**
 * A run's strip: one star per sample in level order, or, over `max` samples, `max` stars shared out by level
 * (largest remainder, at least one star for any level with a sample). `scaled` says the strip is drawn to scale.
 */
export function stripStars(counts: StripCounts, max = 24): { levels: StripLevel[]; total: number; scaled: boolean } {
  const n = (level: StripLevel) => Math.max(0, Math.floor(counts[level] ?? 0));
  const total = STRIP_ORDER.reduce((sum, level) => sum + n(level), 0);
  const spread = (shares: Map<StripLevel, number>) => STRIP_ORDER.flatMap((level) => Array<StripLevel>(shares.get(level) ?? 0).fill(level));
  if (total <= max) return { levels: spread(new Map(STRIP_ORDER.map((level) => [level, n(level)]))), total, scaled: false };
  const present = STRIP_ORDER.filter((level) => n(level) > 0);
  const quota = (level: StripLevel) => (n(level) * max) / total;
  const shares = new Map(present.map((level) => [level, Math.max(1, Math.floor(quota(level)))]));
  const sum = () => [...shares.values()].reduce((a, b) => a + b, 0);
  // the largest remainders take the stars left over; a level raised to one star has used its remainder
  const remainder = (level: StripLevel) => quota(level) - shares.get(level)!;
  const byRemainder = [...present].sort((a, b) => remainder(b) - remainder(a) || STRIP_ORDER.indexOf(a) - STRIP_ORDER.indexOf(b));
  for (let i = 0; sum() < max; i++) {
    const level = byRemainder[i % byRemainder.length]!;
    shares.set(level, shares.get(level)! + 1);
  }
  // a level kept at one star may push the sum over: the largest share gives one back
  while (sum() > max) {
    const largest = [...shares.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    shares.set(largest, shares.get(largest)! - 1);
  }
  return { levels: spread(shares), total, scaled: true };
}

/** The strip's accessible name: `18 samples: 11 unflagged, 6 warnings, 1 problem`, then any finished without
 * health, not heard from, running or not started. */
export function stripName(counts: StripCounts): string {
  const levels: LevelCounts = { clean: counts.clean ?? 0, notice: counts.notice ?? 0, dirty: counts.dirty ?? 0 };
  const finished = counts.none ?? 0;
  const quiet = counts.quiet ?? 0;
  const running = counts.running ?? 0;
  const pending = counts.pending ?? 0;
  if (!finished && !quiet && !running && !pending) return levelCountsText(levels);
  const done = LEVELS.filter((level) => levels[level]).map((level) => levelCount(level, levels[level]));
  const total = levels.clean + levels.notice + levels.dirty + finished + quiet + running + pending;
  const parts = [...done, ...(finished ? [`${finished} done`] : []), ...(quiet ? [`${quiet} not heard from`] : []), ...(running ? [`${running} running`] : []), ...(pending ? [`${pending} not started`] : [])];
  return `${plural(total, "sample")}: ${parts.join(", ")}`;
}

/** The constellation's density: labelled tiles up to 120 samples and 8 in a cell, else compact 24 px stars. */
export function density(samples: number, cellMax: number): "labelled" | "compact" {
  return samples <= 120 && cellMax <= 8 ? "labelled" : "compact";
}

/**
 * The grid's shape for the arrow keys: per row, per cell, how many stars it holds. Stars are numbered in
 * reading order (row by row, cell by cell, within a cell in order).
 */
export type StarLayout = number[][];

/** The phone layout: every cell on a line of its own (the stacked grid), so Up and Down move between lines. */
export function stackedLayout(layout: StarLayout): StarLayout {
  return layout.flatMap((row) => row.map((cell) => [cell]));
}

/**
 * The star the key moves keyboard focus to from star `from`: Left and Right the previous or next in reading
 * order, Up and Down the star at the same place in the cell above or below (its last when that cell has
 * fewer; empty cells are passed over), Home and End the first or last of the row. The same star when it
 * cannot move; null for any other key.
 */
export function moveFocus(layout: StarLayout, from: number, key: string): number | null {
  const starts: number[][] = [];
  let total = 0;
  for (const row of layout) {
    starts.push(row.map((count) => {
      const start = total;
      total += Math.max(0, count);
      return start;
    }));
  }
  if (!total) return null;
  const at = Math.min(Math.max(0, from), total - 1);
  let r = 0;
  let c = 0;
  find: for (r = 0; r < layout.length; r++) {
    for (c = 0; c < layout[r]!.length; c++) {
      if (at < starts[r]![c]! + Math.max(0, layout[r]![c]!)) break find;
    }
  }
  const row = layout[r]!;
  const place = at - starts[r]![c]!;
  const rowStart = starts[r]![0]!;
  const rowEnd = rowStart + row.reduce((sum, count) => sum + Math.max(0, count), 0) - 1;
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, at - 1);
    case "ArrowRight":
      return Math.min(total - 1, at + 1);
    case "Home":
      return rowStart;
    case "End":
      return rowEnd;
    case "ArrowUp":
    case "ArrowDown": {
      const step = key === "ArrowUp" ? -1 : 1;
      for (let next = r + step; next >= 0 && next < layout.length; next += step) {
        const count = Math.max(0, layout[next]![c] ?? 0);
        if (count) return starts[next]![c]! + Math.min(place, count - 1);
      }
      return at;
    }
    default:
      return null;
  }
}

/** A star's arrival delay bucket (M3): `floor(i × 8 / n)`, 0 to 7, so the stagger stays short for any n. */
export function arrivalBucket(i: number, n: number): number {
  if (n <= 0) return 0;
  return Math.min(7, Math.max(0, Math.floor((i * 8) / n)));
}

/** A sample in a few words: its cell and epoch (`codename_vote / l0 / e2`), or (Inspect runs) its id. */
export function sampleLabel(s: Pick<SampleSummary, "scenario" | "condition" | "epoch" | "sample_id">, generic: boolean): string {
  return generic ? `${s.sample_id}${s.epoch > 1 ? ` / e${s.epoch}` : ""}` : `${s.scenario} / ${s.condition} / e${s.epoch}`;
}
