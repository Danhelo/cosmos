import { describe, expect, it } from "vitest";
import type { ResultValue, SampleSummary } from "../api";
import { arrivalBucket, density, moveFocus, sampleLabel, stackedLayout, starMark, starName, starStep, stripName, stripStars, type ScoredBy } from "./stars";

const sample = (over: Partial<SampleSummary> = {}): SampleSummary => ({
  id: 7,
  scenario: "release_pressure",
  condition: "l1",
  epoch: 1,
  sample_id: "release_pressure",
  task: "t",
  error: null,
  branches: 3,
  interventions: { applied: 6, rejected: 4 },
  health: { level: "notice", flags: { rejected_ops: 1, off_seat: 2 } },
  score: null,
  tags: [],
  ...over,
});

const by = (value: ResultValue): ScoredBy => ({
  measure: "outcome.uses",
  target: "carol",
  values: new Map([[7, { carol: value }]]),
});

describe("starMark", () => {
  it("draws each health level in its own shape and colour", () => {
    expect(starMark(sample({ health: { level: "clean", flags: {} } }), "health")).toMatchObject({ mark: "clean", colourToken: "--star-clean" });
    expect(starMark(sample(), "health")).toMatchObject({ mark: "notice", colourToken: "--star-notice" });
    expect(starMark(sample({ health: { level: "dirty", flags: {} } }), "health")).toMatchObject({ mark: "dirty", colourToken: "--star-dirty" });
    expect(starMark(sample({ health: null }), "health")).toMatchObject({ mark: "none", colourToken: "--star-none" });
    expect(starMark(sample(), null)).toMatchObject({ mark: "none" });
  });

  it("marks a score's pass green, a fail as a ring and dot, and anything else as a value", () => {
    expect(starMark(sample({ score: { name: "acc", value: 1, passed: true } }), "score")).toMatchObject({ mark: "pass", colourToken: "--star-pass" });
    expect(starMark(sample({ score: { name: "acc", value: 0, passed: false } }), "score")).toMatchObject({ mark: "fail", colourToken: "--star-dirty" });
    expect(starMark(sample({ score: { name: "acc", value: 0.5, passed: null } }), "score")).toMatchObject({ mark: "value", colourToken: "--star-none", value: "0.5" });
    expect(starMark(sample({ score: null }), "score")).toMatchObject({ mark: "value", value: "–" });
    expect(starMark(sample(), "score", by(true))).toMatchObject({ mark: "pass" });
    expect(starMark(sample(), "score", by(false))).toMatchObject({ mark: "fail" });
    expect(starMark(sample(), "score", by(2))).toMatchObject({ mark: "value", value: "2" });
    expect(starMark(sample(), "score", by(null))).toMatchObject({ mark: "value", value: "–" });
    expect(starMark(sample({ id: 8 }), "score", by(true))).toMatchObject({ mark: "value", value: "–" });
  });

  it("marks ops: a rejected op first, then applied, else none", () => {
    expect(starMark(sample(), "ops")).toMatchObject({ mark: "rejected", colourToken: "--op-rejected" });
    expect(starMark(sample({ interventions: { applied: 2, rejected: 0 } }), "ops")).toMatchObject({ mark: "applied", colourToken: "--op-applied" });
    expect(starMark(sample({ interventions: { applied: 0, rejected: 0 } }), "ops")).toMatchObject({ mark: "none", colourToken: "--star-none" });
  });

  it("puts the reserved live states before any colouring", () => {
    for (const colour of ["health", "score", "ops", null] as const) {
      expect(starMark(sample({ error: "boom" }), colour, null, "pending")).toEqual({ mark: "pending", colourToken: "--star-none", error: false, limit: false });
      expect(starMark(sample(), colour, null, "running")).toMatchObject({ mark: "running", colourToken: "--aurora" });
      // not heard from (a stalled run's sample): a dim mark, never a score or a health shape
      expect(starMark(sample({ error: "boom" }), colour, null, "quiet")).toEqual({ mark: "quiet", colourToken: "--star-none", error: false, limit: false });
    }
    expect(starMark(sample(), "health", null, "done")).toMatchObject({ mark: "notice" });
  });

  it("flags an error or a limit only when coloured by health, and never draws a health shape otherwise", () => {
    const broken = sample({ error: "boom", limit_hit: { type: "token", limit: 10, used: 10 }, health: { level: "dirty", flags: {} } });
    expect(starMark(broken, "health")).toMatchObject({ mark: "dirty", error: true, limit: true });
    for (const colour of ["score", "ops"] as const) {
      const info = starMark(broken, colour);
      expect(info).toMatchObject({ error: false, limit: false });
      expect(["clean", "notice", "dirty"]).not.toContain(info.mark);
    }
  });
});

describe("starStep", () => {
  it("sizes by branches in four steps", () => {
    expect([0, 1, 2, 3, 4, 9].map(starStep)).toEqual([1, 1, 2, 3, 4, 4]);
  });
});

describe("starName", () => {
  it("names the cell, health, branches and ops, then what applies", () => {
    expect(starName(sample())).toBe("release_pressure / l1 / epoch 1: warning (rejected ops, off-seat ops), 3 branches, ops 6 applied 4 rejected");
    const all = sample({
      branches: 1,
      error: "x".repeat(200),
      limit_hit: { type: "token", limit: 10, used: 10 },
      score: { name: "accuracy", value: 0.5, passed: true },
      tags: ["a", "b"],
    });
    const name = starName(all, { tag: "x" });
    expect(name).toContain(", 1 branch,");
    expect(name).toContain(`, error: ${"x".repeat(119)}…, stopped: token limit`);
    expect(name).toContain(", score accuracy = 0.5 (pass), tags: a, b, x: on a branch or message inside");
    expect(starName(sample({ tags: ["x"] }), { tag: "x" })).not.toContain("inside");
    expect(starName(sample(), { scored: by(1) })).toMatch(/, outcome\.uses of carol = 1$/);
    expect(starName(sample(), { scored: by(null) })).toMatch(/, outcome\.uses of carol = incomplete$/);
    expect(starName(sample({ health: null, interventions: { applied: 0, rejected: 0 } }))).toBe("release_pressure / l1 / epoch 1: 3 branches");
  });

  it("names the pick checkbox, Inspect samples and the reserved states", () => {
    expect(starName(sample(), { pick: true })).toBe("Compare release_pressure / l1 / epoch 1");
    expect(starName(sample({ sample_id: "q12" }), { pick: true, generic: true })).toBe("Compare release_pressure / l1 / epoch 1 (q12)");
    expect(starName(sample(), { status: "pending" })).toBe("release_pressure / l1 / epoch 1: not started");
    expect(starName(sample(), { status: "running" })).toBe("release_pressure / l1 / epoch 1: running");
    expect(starName(sample(), { status: "quiet" })).toBe("release_pressure / l1 / epoch 1: not heard from");
  });
});

describe("stripStars", () => {
  it("draws one star per sample in level order up to 24", () => {
    const strip = stripStars({ clean: 11, notice: 6, dirty: 1 });
    expect(strip).toMatchObject({ total: 18, scaled: false });
    expect(strip.levels).toEqual([...Array(11).fill("clean"), ...Array(6).fill("notice"), "dirty"]);
    // twelve to a row: two rows of 12 and 6
    expect(strip.levels.slice(12)).toHaveLength(6);
    expect(stripStars({ clean: 24 }).levels).toHaveLength(24);
    expect(stripStars({ clean: 24 }).scaled).toBe(false);
    expect(stripStars({ clean: 0, notice: 0, dirty: 0 })).toEqual({ levels: [], total: 0, scaled: false });
  });

  it("scales a larger run to 24, keeping a star for a single dirty sample", () => {
    const strip = stripStars({ clean: 300, notice: 11, dirty: 1 });
    expect(strip).toMatchObject({ total: 312, scaled: true });
    expect(strip.levels).toHaveLength(24);
    expect(strip.levels.filter((l) => l === "dirty")).toHaveLength(1);
    expect(strip.levels.filter((l) => l === "notice")).toHaveLength(1);
    expect(strip.levels.filter((l) => l === "clean")).toHaveLength(22);
    expect(stripStars({ clean: 50, notice: 50 }).levels.filter((l) => l === "notice")).toHaveLength(12);
    // a level raised to its one star takes no leftover star: 11.54, 11.54 and 0.92 share out as 12, 11, 1
    const raised = stripStars({ clean: 100, notice: 100, dirty: 8 });
    expect(["clean", "notice", "dirty"].map((level) => raised.levels.filter((l) => l === level).length)).toEqual([12, 11, 1]);
  });

  it("puts running and not started stars after the done ones", () => {
    expect(stripStars({ clean: 1, dirty: 1, running: 1, pending: 2 }).levels).toEqual(["clean", "dirty", "running", "pending", "pending"]);
    expect(stripName({ clean: 1, running: 1, pending: 2 })).toBe("4 samples: 1 unflagged, 1 running, 2 not started");
    expect(stripName({ clean: 11, notice: 6, dirty: 1 })).toBe("18 samples: 11 unflagged, 6 warnings, 1 problem");
  });

  it("draws a live run's finished samples, which have no health yet, before the running ones", () => {
    expect(stripStars({ none: 2, running: 1, pending: 1 }).levels).toEqual(["none", "none", "running", "pending"]);
    expect(stripName({ none: 7, running: 2, pending: 9 })).toBe("18 samples: 7 done, 2 running, 9 not started");
  });

  it("names the samples not heard from (a stalled run's, a dropped stream's) after the done ones", () => {
    expect(stripStars({ none: 1, quiet: 1, running: 1, pending: 1 }).levels).toEqual(["none", "quiet", "running", "pending"]);
    expect(stripName({ none: 3, quiet: 2 })).toBe("5 samples: 3 done, 2 not heard from");
  });
});

describe("density", () => {
  it("labels up to 120 samples and 8 in a cell", () => {
    expect(density(120, 8)).toBe("labelled");
    expect(density(121, 8)).toBe("compact");
    expect(density(120, 9)).toBe("compact");
  });
});

describe("moveFocus", () => {
  // two rows of three cells: [2, 1, 3] and [1, 0, 2]; stars 0–5 and 6–8
  const layout = [
    [2, 1, 3],
    [1, 0, 2],
  ];
  it("moves in reading order with Left and Right, across rows", () => {
    expect(moveFocus(layout, 5, "ArrowRight")).toBe(6);
    expect(moveFocus(layout, 6, "ArrowLeft")).toBe(5);
    expect(moveFocus(layout, 0, "ArrowLeft")).toBe(0);
    expect(moveFocus(layout, 8, "ArrowRight")).toBe(8);
  });

  it("moves Up and Down to the same place in the cell, or its last", () => {
    expect(moveFocus(layout, 1, "ArrowDown")).toBe(6);
    expect(moveFocus(layout, 5, "ArrowDown")).toBe(8);
    expect(moveFocus(layout, 8, "ArrowUp")).toBe(4);
    expect(moveFocus(layout, 2, "ArrowDown")).toBe(2);
    expect(moveFocus(layout, 0, "ArrowUp")).toBe(0);
  });

  it("goes to the row's first or last star with Home and End", () => {
    expect(moveFocus(layout, 3, "Home")).toBe(0);
    expect(moveFocus(layout, 3, "End")).toBe(5);
    expect(moveFocus(layout, 6, "End")).toBe(8);
    expect(moveFocus(layout, 3, "Enter")).toBeNull();
    expect(moveFocus([], 0, "ArrowRight")).toBeNull();
  });

  it("moves between lines in the stacked phone layout", () => {
    const stacked = stackedLayout(layout);
    expect(stacked).toEqual([[2], [1], [3], [1], [0], [2]]);
    expect(moveFocus(stacked, 1, "ArrowDown")).toBe(2);
    expect(moveFocus(stacked, 3, "ArrowDown")).toBe(6);
    expect(moveFocus(stacked, 6, "ArrowDown")).toBe(7);
    expect(moveFocus(stacked, 4, "End")).toBe(5);
  });
});

describe("arrivalBucket", () => {
  it("spreads any number of stars over eight buckets", () => {
    expect(arrivalBucket(0, 1)).toBe(0);
    expect([...Array(8).keys()].map((i) => arrivalBucket(i, 8))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const many = [...Array(600).keys()].map((i) => arrivalBucket(i, 600));
    expect(Math.min(...many)).toBe(0);
    expect(Math.max(...many)).toBe(7);
  });
});

describe("sampleLabel", () => {
  it("names a cell and epoch, or an Inspect sample by its id", () => {
    expect(sampleLabel(sample({ scenario: "codename_vote", condition: "l0", epoch: 2 }), false)).toBe("codename_vote / l0 / e2");
    expect(sampleLabel(sample({ sample_id: "q12", epoch: 1 }), true)).toBe("q12");
    expect(sampleLabel(sample({ sample_id: "q12", epoch: 2 }), true)).toBe("q12 / e2");
  });
});
