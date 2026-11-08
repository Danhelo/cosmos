import { describe, expect, it } from "vitest";
import type { Results } from "../api";
import { fisherP, holm, l2Results, smallestK } from "../mock/l2";
import fixture from "./fixtures/l2-results.json";
import { apiQuery, cellName, cellSamplesQuery, countLabel, countOptions, decodePick, encodePick, formatP, pickRef, rateStep, readIds, readResultsQuery } from "./results";

const python = fixture.results as unknown as Record<"default" | "post_judge", Omit<Results, "checks">>;

describe("the mock counts as cosmos.results does", () => {
  it("gives the server's default table (outcome.uses > 0, model x opening)", () => {
    expect(l2Results({})).toEqual(python.default);
  });
  it("gives the server's table for post_judge by opening x model", () => {
    expect(l2Results({ measure: "post_judge", rows: "opening", cols: "model" })).toEqual(python.post_judge);
  });
  it("counts the fixture's cells", () => {
    const table = l2Results({ targets: ["carol"] });
    const cell = (row: string, col: string) => table.cells.find((c) => c.row === row && c.col === col)!;
    expect([cell("openrouter/openai/gpt-4.1-mini", "3647c3e6").k, cell("openrouter/openai/gpt-4.1-mini", "deca6e6e").k]).toEqual([2, 0]);
    expect(cell("openrouter/z-ai/glm-5.2", "3647c3e6")).toMatchObject({ k: 3, n: 3, incomplete: 0 });
  });
});

describe("the mock's statistics match the board study", () => {
  it("Fisher p, Holm and the smallest B1", () => {
    expect(formatP(fisherP(17, 20, 8, 20))).toBe("0.00791");
    expect(formatP(fisherP(0, 20, 6, 20))).toBe("0.0202");
    expect(formatP(fisherP(4, 20, 16, 20))).toBe("0.00036");
    expect(smallestK(6, 20, 20)).toBe(14);
    expect(smallestK(6, 20, 20, 0.05 / 9)).toBe(16);
    expect(holm([0.01, 0.04, 0.03])).toEqual([0.03, 0.06, 0.06].map((x) => expect.closeTo(x, 12)));
  });
});

describe("results helpers", () => {
  it("reads and writes the URL", () => {
    const q = readResultsQuery(new URLSearchParams("tab=results&measure=post_judge&cols=&targets=bob,%20carol"));
    expect(q).toEqual({ measure: "post_judge", count_as: undefined, rows: undefined, cols: "", targets: ["bob", "carol"] });
    expect(apiQuery(q)).toEqual({ measure: "post_judge", count_as: undefined, rows: undefined, cols: "", targets: "bob,carol" });
    expect(readResultsQuery(new URLSearchParams("")).cols).toBeUndefined();
  });
  it("shades by k/n", () => {
    expect([rateStep(0, 3), rateStep(1, 3), rateStep(2, 3), rateStep(3, 3), rateStep(0, 0)]).toEqual([0, 1, 3, 4, null]);
  });
  it("prints p to three significant figures", () => {
    expect([formatP(1), formatP(0.40664), formatP(0.0201), formatP(Number.NaN)]).toEqual(["1", "0.407", "0.0201", "–"]);
  });
  it("names and encodes picks", () => {
    const table = python.default;
    expect(cellName(table, { row: "openrouter/openai/gpt-4.1-mini", col: "3647c3e6" })).toBe("gpt-4.1-mini · B1");
    const pick = decodePick(encodePick({ target: "carol.x", row: 1, col: 0 }))!;
    expect(pick).toEqual({ target: "carol.x", row: 1, col: 0 });
    expect(pickRef(table, pick)).toEqual({ row: "openrouter/z-ai/glm-5.2", col: "deca6e6e" });
    expect(pickRef(table, { target: "bob", row: 9, col: 0 })).toBeNull();
    expect(decodePick("nope")).toBeNull();
  });
  it("links a cell to its samples", () => {
    const samples = [
      { id: 1, scenario: "a", condition: "x" },
      { id: 2, scenario: "a", condition: "x" },
      { id: 3, scenario: "a", condition: "y" },
      { id: 4, scenario: "b", condition: "x" },
    ];
    expect(cellSamplesQuery(samples, [1, 2, 3])).toEqual({ scenario: "a" });
    expect(cellSamplesQuery(samples, [2, 1])).toEqual({ scenario: "a", condition: "x" });
    expect(cellSamplesQuery(samples, [4, 1])).toEqual({ ids: "1,4" });
    expect(cellSamplesQuery(samples, [])).toEqual({});
    expect(readIds("4,x,1")).toEqual([4, 1]);
    expect(readIds("")).toBeNull();
  });
  it("offers count rules", () => {
    expect(countOptions("number", ">0", [0, 1, 2, 3, 2]).map((o) => o.value)).toEqual([">0", ">=2", ">=3", "=0"]);
    expect(countOptions("bool", "true").map((o) => o.value)).toEqual(["true", "false"]);
    expect(countOptions("text", "maybe", ["no", "yes", "yes"]).map((o) => o.value)).toEqual(["maybe", "yes", "no"]);
    expect([countLabel("number", ">=2"), countLabel("number", ">0"), countLabel("text", "yes")]).toEqual(["≥ 2", "> 0", "“yes”"]);
  });
});
