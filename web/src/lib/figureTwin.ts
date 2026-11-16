// The geometry of a figure drawn from the logs (docs/specs/16 §2.3 "Figure block"): per target a group of two
// bars, 40 units wide and 10 apart, groups 56 apart, in a plot 190 high with 26 above the tallest possible bar.
// A bar's height is the share of runs k/n (at least 2 units, so a 0 shows); a line marks the 95% Wilson interval
// and `k/n` sits 4 units above the line's top. Pure: FigureTwin.tsx draws what these return as SVG attributes.
import type { CellCount, FigureTwin } from "../api";

export const BAR_WIDTH = 40;
export const BAR_GAP = 10;
export const GROUP_GAP = 56;
export const PLOT_HEIGHT = 190;
export const HEADROOM = 26;
/** The plot's sides: the board's 24 units of padding left and right of the groups. */
export const SIDE = 24;
/** Under the baseline: the target names. */
export const NAMES_HEIGHT = 24;
export const MIN_BAR = 2;
export const CORNER = 3;
export const LABEL_GAP = 4;

/** The tallest possible bar (a share of 1). */
export const BAR_MAX = PLOT_HEIGHT - HEADROOM;
const GROUP_WIDTH = 2 * BAR_WIDTH + BAR_GAP;

export interface Bar {
  side: "a" | "b";
  target: string;
  variant: string;
  k: number;
  n: number;
  /** Left edge and top of the bar; it ends on the baseline. */
  x: number;
  y: number;
  height: number;
  /** The bar's outline: from the baseline, with rounded top corners. */
  path: string;
  /** The interval line, at the bar's centre. */
  line: { x: number; y1: number; y2: number };
  /** Where `k/n` is drawn (its centre and baseline). */
  label: { x: number; y: number; text: string };
  url: string;
  aria: string;
}

export interface Plot {
  width: number;
  height: number;
  baseline: number;
  bars: Bar[];
  names: { x: number; y: number; text: string }[];
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const round = (v: number) => Math.round(v * 100) / 100;

/** The share of runs a cell shows: k of n (incomplete runs are already left out of both); 0 without runs. */
export function share(cell: Pick<CellCount, "k" | "n">): number {
  return cell.n > 0 ? clamp01(cell.k / cell.n) : 0;
}

/** A bar's height in plot units: its share of the tallest bar, never under 2 units. */
export function barHeight(cell: Pick<CellCount, "k" | "n">): number {
  return round(Math.max(MIN_BAR, share(cell) * BAR_MAX));
}

/** A bar from the baseline up to `y`, with its top corners rounded (a corner never deeper than the bar). */
export function barPath(x: number, y: number, width: number, height: number): string {
  const r = Math.min(CORNER, height, width / 2);
  const base = round(y + height);
  return `M${x},${base}V${round(y + r)}Q${x},${round(y)} ${round(x + r)},${round(y)}H${round(x + width - r)}Q${round(x + width)},${round(y)} ${round(x + width)},${round(y + r)}V${base}Z`;
}

/** The left edge of a target's group. */
export function groupX(index: number): number {
  return SIDE + index * (GROUP_WIDTH + GROUP_GAP);
}

/** The whole plot: every bar, its interval line and label, and the target names under the groups. */
export function plot(twin: Pick<FigureTwin, "targets">): Plot {
  const groups = twin.targets.length;
  const width = groups ? 2 * SIDE + groups * GROUP_WIDTH + (groups - 1) * GROUP_GAP : 2 * SIDE;
  const baseline = PLOT_HEIGHT;
  const bars: Bar[] = [];
  const names: Plot["names"] = [];
  twin.targets.forEach((t, i) => {
    const left = groupX(i);
    (["a", "b"] as const).forEach((side, j) => {
      const cell = t[side];
      const x = left + j * (BAR_WIDTH + BAR_GAP);
      const height = barHeight(cell);
      const y = round(baseline - height);
      const centre = x + BAR_WIDTH / 2;
      const y1 = round(baseline - clamp01(cell.low) * BAR_MAX);
      const y2 = round(baseline - clamp01(cell.high) * BAR_MAX);
      // above the line's top, or above the bar when the interval is lower than the bar (never inside it)
      const top = Math.min(y2, y);
      bars.push({
        side,
        target: t.name,
        variant: cell.variant,
        k: cell.k,
        n: cell.n,
        x,
        y,
        height,
        path: barPath(x, y, BAR_WIDTH, height),
        line: { x: centre, y1, y2 },
        label: { x: centre, y: round(top - LABEL_GAP), text: `${cell.k}/${cell.n}` },
        url: cell.url,
        aria: `${t.name}, ${cell.variant}: ${cell.k} of ${cell.n} runs`,
      });
    });
    names.push({ x: left + GROUP_WIDTH / 2, y: baseline + NAMES_HEIGHT - 6, text: t.name });
  });
  return { width, height: baseline + NAMES_HEIGHT, baseline, bars, names };
}

/** The SVG's accessible name: every bar, in drawing order. */
export function plotLabel(p: Pick<Plot, "bars">): string {
  return p.bars.map((b) => b.aria).join("; ");
}
