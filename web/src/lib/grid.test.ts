import { afterEach, describe, expect, it, vi } from "vitest";
import type { Factor, Measure, SampleSummary } from "../api";
import { axisOptions, chipNames, gridAxes, gridValue } from "./adapters";
import { gridColours, gridLayout, gridViewLabel, lastSampleKey, opsTone, pickGridColour, pickScoreMeasure, readLastSample, runScore, sampleGrid, scoreMark, scoreTargets, starFacts, valueMark, writeLastSample } from "./grid";

const score = (value: string | number | boolean, passed: boolean | null): SampleSummary["score"] => ({ name: "match", value, passed });

describe("the run grid's colourings", () => {
  it("offers health, score and ops only when the run has them", () => {
    expect(gridColours([{ score: null }], true, true)).toEqual(["health", "ops"]);
    expect(gridColours([{ score: null }, { score: score("C", true) }], true, false)).toEqual(["health", "score"]);
    expect(gridColours([{}], false, false)).toEqual([]);
  });

  it("keeps the colouring asked for when offered, else the first", () => {
    expect(pickGridColour("score", ["health", "score"])).toBe("score");
    expect(pickGridColour("ops", ["health", "score"])).toBe("health");
    expect(pickGridColour(null, ["score"])).toBe("score");
    expect(pickGridColour("health", [])).toBeNull();
  });
});

describe("scoreMark", () => {
  it("marks pass and fail, and shows a graded value short", () => {
    expect(scoreMark(null)).toBeNull();
    expect(scoreMark(score("C", true))).toEqual({ kind: "pass", text: "passed" });
    expect(scoreMark(score(0, false))).toEqual({ kind: "fail", text: "failed" });
    expect(scoreMark(score(0.5, null))).toEqual({ kind: "value", text: "0.5" });
    expect(scoreMark(score(0.7333, null))).toEqual({ kind: "value", text: "0.73" });
    expect(scoreMark(score(0.001, null))).toEqual({ kind: "value", text: "0" });
    expect(scoreMark(score("P", null))).toEqual({ kind: "value", text: "P" });
    expect(scoreMark(score("APPROVE", null))).toEqual({ kind: "value", text: "APPRO…" });
  });
});

describe("opsTone", () => {
  it("puts rejected ops before applied ones", () => {
    expect(opsTone({ applied: 3, rejected: 1 })).toBe("rejected");
    expect(opsTone({ applied: 2, rejected: 0 })).toBe("applied");
    expect(opsTone({ applied: 0, rejected: 0 })).toBeNull();
  });
});

describe("a grid with factors (spec 11 §11.5)", () => {
  const factors: Factor[] = [
    { key: "model", label: "model", values: [{ value: "openrouter/z-ai/glm-5.2", label: "glm-5.2" }, { value: "openrouter/openai/gpt-4.1-mini", label: "gpt-4.1-mini" }], source: "set_model on alice, bob" },
    { key: "base", label: "base", values: [{ value: "board_workaround", label: "plain" }, { value: "board_workaround_soft", label: "soft" }], source: "the base scenario" },
    { key: "opening", label: "opening", values: [{ value: "aa", label: "B1" }, { value: "bb", label: "B0" }], source: "the inner opening" },
  ];
  const sample = (id: number, model: string, base: string, opening: string): SampleSummary => ({ id, scenario: `x--${id}`, condition: "scripted", epoch: 1, sample_id: `x--${id}`, task: "x", error: null, branches: 1, interventions: { applied: 0, rejected: 0 }, factors: { model, base, opening } });
  const samples = [sample(1, "openrouter/openai/gpt-4.1-mini", "board_workaround", "bb"), sample(2, "openrouter/z-ai/glm-5.2", "board_workaround_soft", "aa"), sample(3, "openrouter/z-ai/glm-5.2", "board_workaround", "aa")];

  it("defaults to the two factors with the most values, in the run's value order, labelled", () => {
    const model = sampleGrid(samples, "mae", null, { factors });
    expect(model.axes.rows).toEqual({ key: "factor:model", label: "model" });
    expect(model.axes.cols).toEqual({ key: "factor:base", label: "base" });
    expect(model.rows).toEqual(["glm-5.2", "gpt-4.1-mini"]);
    expect(model.cols).toEqual(["plain", "soft"]);
    expect(model.cell("glm-5.2", "plain").map((s) => s.id)).toEqual([3]);
  });

  it("takes the axes picked on the page, factor or name, and ignores a factor the run does not have", () => {
    expect(gridAxes("mae", null, { factors, wanted: { rows: "factor:opening", cols: "scenario" } })).toMatchObject({ rows: { key: "factor:opening" }, cols: { key: "scenario" }, custom: true });
    expect(gridAxes("mae", null, { factors, wanted: { rows: "factor:rule", cols: "scenario" } }).rows.key).toBe("factor:model");
    expect(gridAxes("mae", { rows: "task", cols: "model" }, { factors }).rows.key).toBe("task");
    expect(gridAxes("mae", null, { factors: [factors[0]!] })).toMatchObject({ rows: { key: "factor:model" }, cols: { key: "condition" } });
    expect(gridAxes("mae", null, {}).custom).toBe(false);
  });

  it("names the other factors on each chip", () => {
    const axes = gridAxes("mae", null, { factors });
    expect(chipNames(samples[0]!, axes, factors)).toEqual(["B0"]);
    expect(gridValue({ scenario: "s", condition: "c" }, "factor:model", factors)).toBe("–");
    // one entry per factor: the samples' Model is left out beside the factor model
    expect(axisOptions("mae", factors).map((o) => o.key)).toEqual(["factor:model", "factor:base", "factor:opening", "scenario", "condition", "task"]);
    expect(axisOptions("inspect", factors).map((o) => o.label)).toEqual(["model", "base", "opening", "Task", "Task"]);
    expect(axisOptions("mae").map((o) => o.key)).toEqual(["scenario", "condition", "task", "model"]);
  });
});

describe("colour by score with per-agent values", () => {
  const measures: Measure[] = [
    { key: "post_judge", kind: "number", scorers: ["post_judge"] },
    { key: "outcome.uses", kind: "number", scorers: [] },
    { key: "probe", kind: "text", scorers: ["probe"] },
  ];

  it("offers score for a run with measures and no plain score", () => {
    expect(gridColours([{ score: null }], false, false, measures)).toEqual(["score"]);
  });

  it("picks the measure asked for, else the headline score, else outcome.*, else post_judge", () => {
    expect(pickScoreMeasure("probe", measures, true)).toBe("probe");
    expect(pickScoreMeasure(null, measures, true)).toBeNull();
    expect(pickScoreMeasure("nope", measures, false)).toBe("outcome.uses");
    expect(pickScoreMeasure(null, measures.slice(0, 1), false)).toBe("post_judge");
    expect(pickScoreMeasure(null, [], false)).toBeNull();
  });

  it("lists the targets and marks each value", () => {
    expect(scoreTargets([{ agent_values: { dave: 0, bob: 1 } }, { agent_values: { carol: null } }, {}])).toEqual(["bob", "carol", "dave"]);
    expect(valueMark(undefined)).toBeNull();
    expect(valueMark(null)).toEqual({ kind: "value", text: "–" });
    expect(valueMark(true)).toEqual({ kind: "pass", text: "true" });
    expect(valueMark(false)).toEqual({ kind: "fail", text: "false" });
    expect(valueMark(2)).toEqual({ kind: "value", text: "2" });
    expect(valueMark("a long answer")).toEqual({ kind: "value", text: "a lon…" });
  });
});

describe("the constellation's labels and facts (docs/specs/18, 2.1)", () => {
  const star = (over: Partial<SampleSummary> = {}): SampleSummary => ({ id: 7, scenario: "release_pressure", condition: "l1", epoch: 1, sample_id: "release_pressure", task: "x", error: null, branches: 3, interventions: { applied: 6, rejected: 4 }, ...over });

  it("says what the stars are coloured by", () => {
    expect(gridViewLabel("health")).toBe("Coloured by health");
    expect(gridViewLabel(null)).toBe("Coloured by health");
    expect(gridViewLabel("score")).toBe("Coloured by score");
    expect(gridViewLabel("score", { measure: "outcome.uses", target: "carol" })).toBe("Coloured by score: outcome.uses of carol");
    expect(gridViewLabel("ops")).toBe("Coloured by ops");
  });

  it("puts a star's cell, level, branches, ops and flags in the readout", () => {
    const flagged = star({ health: { level: "notice", flags: { off_seat: 1 } } });
    expect(starFacts(flagged)).toBe("release_pressure / l1 / epoch 1 · warning · 3 branches · ops 6 / 4 · off-seat ops");
    expect(starFacts(star({ branches: 1, interventions: { applied: 0, rejected: 0 } }))).toBe("release_pressure / l1 / epoch 1 · 1 branch");
    expect(starFacts(star({ error: "boom", limit_hit: { type: "token" } as SampleSummary["limit_hit"] }), { generic: true })).toBe("release_pressure / l1 / epoch 1 (release_pressure) · 3 branches · ops 6 / 4 · error · token limit");
    expect(starFacts(star({ score: score(0.5, true) }))).toContain(" · match = 0.5 (pass)");
    const values = new Map([[7, { carol: 1 }]]);
    expect(starFacts(star({ score: score(0.5, true) }), { scored: { measure: "outcome.uses", target: "carol", values } })).toMatch(/ · outcome\.uses of carol = 1$/);
  });

  it("counts the stars each cell shows, row by row", () => {
    const s = (id: number, scenario: string, condition: string, level: "clean" | "dirty") => star({ id, scenario, condition, health: { level, flags: {} } as SampleSummary["health"] });
    const model = sampleGrid([s(1, "a", "baseline", "clean"), s(2, "a", "l1", "dirty"), s(3, "a", "l1", "clean"), s(4, "b", "l1", "dirty")], "mae");
    expect(gridLayout(model)).toEqual([[1, 2], [0, 1]]);
    expect(gridLayout(model, (x) => x.health?.level === "dirty")).toEqual([[0, 1], [0, 1]]);
  });
});

describe("the run's last opened sample", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is kept per run in sessionStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    expect(readLastSample("k7q2m4xa")).toBeNull();
    writeLastSample("k7q2m4xa", 101);
    expect(store.get(lastSampleKey("k7q2m4xa"))).toBe("101");
    expect(readLastSample("k7q2m4xa")).toBe(101);
    expect(readLastSample("other")).toBeNull();
  });

  it("is nothing when storage is unavailable", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => writeLastSample("k7q2m4xa", 101)).not.toThrow();
    expect(readLastSample("k7q2m4xa")).toBeNull();
  });
});

describe("runScore", () => {
  const s = (name: string, value: string | number | boolean, passed: boolean | null) => ({ score: { name, value, passed } });
  it("counts passes when every score is a pass or a fail", () => {
    expect(runScore([s("match", "I", false), s("match", "C", true), { score: null }])).toEqual({ kind: "passed", scorer: "match", passed: 1, scored: 2, total: 3 });
  });
  it("takes the mean of numeric partial scores, and names no scorer when they differ", () => {
    expect(runScore([s("a", 0.5, null), s("b", 1, true)])).toEqual({ kind: "mean", scorer: null, mean: 0.75, scored: 2, total: 2 });
  });
  it("gives nothing when there is no score or the kinds mix", () => {
    expect(runScore([{ score: null }])).toBeNull();
    expect(runScore([s("a", "B", null), s("a", 1, true)])).toBeNull();
  });
});
