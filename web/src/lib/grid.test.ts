import { describe, expect, it } from "vitest";
import type { SampleSummary } from "../api";
import { gridColours, opsTone, pickGridColour, scoreMark } from "./grid";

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
