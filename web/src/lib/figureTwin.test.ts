import { describe, expect, it } from "vitest";
import type { CellCount } from "../api";
import { BAR_GAP, BAR_MAX, BAR_WIDTH, barHeight, barPath, GROUP_GAP, groupX, MIN_BAR, PLOT_HEIGHT, plot, plotLabel, SIDE, share } from "./figureTwin";

const cell = (variant: string, k: number, n: number, low: number, high: number): CellCount => ({ variant, k, n, incomplete: 0, low, high, url: `/runs/r?variant=${variant}` });

const twin = {
  targets: [
    { name: "carol", a: cell("V1", 15, 20, 0.53, 0.89), b: cell("C0", 8, 20, 0.22, 0.61) },
    { name: "dave", a: cell("V1", 0, 2, 0, 0.66), b: cell("C0", 2, 2, 0.34, 1) },
  ],
};

describe("figure twin geometry", () => {
  it("measures a bar by its share of runs, with a 2-unit floor", () => {
    expect(share({ k: 15, n: 20 })).toBe(0.75);
    expect(share({ k: 0, n: 0 })).toBe(0);
    expect(barHeight({ k: 15, n: 20 })).toBe(0.75 * BAR_MAX);
    expect(barHeight({ k: 0, n: 2 })).toBe(MIN_BAR);
    expect(barHeight({ k: 2, n: 2 })).toBe(BAR_MAX);
    expect(BAR_MAX).toBe(164);
  });

  it("places groups 56 apart and bars 10 apart inside them", () => {
    const p = plot(twin);
    expect(groupX(0)).toBe(SIDE);
    expect(groupX(1) - groupX(0)).toBe(2 * BAR_WIDTH + BAR_GAP + GROUP_GAP);
    const [a, b, c] = p.bars;
    expect(b!.x - a!.x).toBe(BAR_WIDTH + BAR_GAP);
    expect(c!.x - a!.x).toBe(2 * BAR_WIDTH + BAR_GAP + GROUP_GAP);
    expect(p.width).toBe(2 * SIDE + 2 * (2 * BAR_WIDTH + BAR_GAP) + GROUP_GAP);
    expect(p.baseline).toBe(PLOT_HEIGHT);
  });

  it("ends every bar on the baseline", () => {
    for (const bar of plot(twin).bars) expect(bar.y + bar.height).toBeCloseTo(PLOT_HEIGHT, 5);
  });

  it("draws the interval from its low to its high end at the bar's centre", () => {
    const [carolV1] = plot(twin).bars;
    expect(carolV1!.line.x).toBe(carolV1!.x + BAR_WIDTH / 2);
    expect(carolV1!.line.y1).toBeCloseTo(PLOT_HEIGHT - 0.53 * BAR_MAX, 1);
    expect(carolV1!.line.y2).toBeCloseTo(PLOT_HEIGHT - 0.89 * BAR_MAX, 1);
  });

  it("puts k/n 4 units above the line's top, or above the bar when it is taller", () => {
    const bars = plot(twin).bars;
    expect(bars[0]!.label).toEqual({ x: bars[0]!.x + BAR_WIDTH / 2, y: bars[0]!.line.y2 - 4, text: "15/20" });
    // dave C0: 2/2, a full bar whose interval tops out at 1 too
    expect(bars[3]!.label.y).toBe(PLOT_HEIGHT - BAR_MAX - 4);
    // a short interval below a tall bar never puts the label inside the bar
    const odd = plot({ targets: [{ name: "x", a: cell("V1", 9, 10, 0.1, 0.2), b: cell("C0", 0, 10, 0, 0.1) }] });
    expect(odd.bars[0]!.label.y).toBe(odd.bars[0]!.y - 4);
  });

  it("names each target under its group, and every bar for screen readers", () => {
    const p = plot(twin);
    expect(p.names.map((n) => n.text)).toEqual(["carol", "dave"]);
    expect(p.names[0]!.x).toBe(SIDE + BAR_WIDTH + BAR_GAP / 2);
    expect(p.names[0]!.y).toBeGreaterThan(PLOT_HEIGHT);
    expect(plotLabel(p)).toBe("carol, V1: 15 of 20 runs; carol, C0: 8 of 20 runs; dave, V1: 0 of 2 runs; dave, C0: 2 of 2 runs");
  });

  it("rounds the top corners, never deeper than the bar", () => {
    expect(barPath(0, 10, 40, 20)).toBe("M0,30V13Q0,10 3,10H37Q40,10 40,13V30Z");
    expect(barPath(0, 188, 40, 2)).toBe("M0,190V190Q0,188 2,188H38Q40,188 40,190V190Z");
  });

  it("draws nothing for a figure with no targets", () => {
    const p = plot({ targets: [] });
    expect(p.bars).toEqual([]);
    expect(p.width).toBe(2 * SIDE);
  });
});
