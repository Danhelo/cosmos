import { describe, expect, it } from "vitest";
import type { SampleSummary } from "../api";
import { baselineMatch, defaultKind, otherConditions, parseRef, refString, sampleTitle } from "./compare";
import { noteRecent, readRecent, RECENT_MAX } from "./recent";
import { gridOrder, healthLevel, levelled, otherEpochs, sampleGrid } from "./grid";
import { compareHref, rangeHref } from "./links";

describe("parseRef", () => {
  it("reads ids and id:branch", () => {
    expect(parseRef("812")).toEqual({ sample: 812, branch: null });
    expect(parseRef(" 812:branch-1 ")).toEqual({ sample: 812, branch: "branch-1" });
  });
  it("reads links to sample pages, with or without the host", () => {
    expect(parseRef("https://cosmos.example/samples/812?branch=branch-2&kind=chat#msg-3")).toEqual({ sample: 812, branch: "branch-2" });
    expect(parseRef("/samples/44")).toEqual({ sample: 44, branch: null });
    expect(parseRef("http://localhost:8000/samples/7/?tab=diff")).toEqual({ sample: 7, branch: null });
  });
  it("rejects what names no sample", () => {
    for (const text of ["", "abc", "/runs/k7q2m4xa", "812:", "812:a b", "https://x/samples/abc", "-3"]) expect(parseRef(text), text).toBeNull();
  });
  it("writes refs back as the API takes them", () => {
    expect(refString({ sample: 9, branch: null })).toBe("9");
    expect(refString({ sample: 9, branch: "branch-1" })).toBe("9:branch-1");
  });
});

describe("compare helpers", () => {
  const orbit = { adapters: [{ name: "orbit", version: "1" }], facets: { task: "t" } };
  const inspect = { adapters: [], facets: { task: "t" } };
  it("compares channel posts only when both sides have them", () => {
    expect(defaultKind(orbit, orbit)).toBe("channel");
    expect(defaultKind(orbit, inspect)).toBe("chat");
    expect(defaultKind(undefined, orbit)).toBe("chat");
  });
  it("names samples and links", () => {
    expect(sampleTitle({ scenario: "mfa_rumor", condition: "l1", epoch: 2 })).toBe("mfa_rumor / l1 / epoch 2");
    expect(compareHref("1:branch-0", "2")).toBe("/compare?a=1%3Abranch-0&b=2");
    expect(compareHref("1", "2", "agent", "react-2")).toBe("/compare?a=1&b=2&kind=agent&agent=react-2");
    expect(rangeHref(5, "branch-1", "channel", { from: 2, to: 4 })).toBe("/samples/5?branch=branch-1&kind=channel#msg-2-4");
    expect(rangeHref(5, "branch-1", "agent", { from: 3, to: 3 }, "coder")).toBe("/samples/5?branch=branch-1&kind=agent&agent=coder#msg-3");
  });
});

let nextId = 1;
const s = (scenario: string, condition: string, epoch: number, extra: Partial<SampleSummary> = {}): SampleSummary => ({
  id: nextId++,
  scenario,
  condition,
  epoch,
  sample_id: "1",
  task: scenario,
  error: null,
  branches: 1,
  interventions: { applied: 0, rejected: 0 },
  ...extra,
});

describe("grid order", () => {
  const samples = [s("b", "l1", 2), s("b", "l1", 1), s("a", "l0", 1), s("a", "baseline", 1), s("b", "baseline", 1, { health: { level: "dirty", flags: { error: 1 } } })];
  it("reads the grid row by row, baseline first, epochs in order", () => {
    const order = gridOrder(sampleGrid(samples, "mae"));
    expect(order.map((x) => `${x.scenario}/${x.condition}/${x.epoch}`)).toEqual(["a/baseline/1", "a/l0/1", "b/baseline/1", "b/l1/1", "b/l1/2"]);
  });
  it("reads the sample health of run health (spec 06)", () => {
    expect(healthLevel(samples[4]!)).toBe("dirty");
    expect(healthLevel(samples[0]!)).toBeNull();
    expect(levelled([samples[4]!, samples[0]!]).map((x) => x.level)).toEqual(["dirty", null]);
  });
  it("finds the other epochs of a cell", () => {
    const [two, one] = samples;
    expect(otherEpochs(samples, one!).map((x) => x.id)).toEqual([two!.id]);
    expect(otherEpochs(samples, samples[2]!)).toEqual([]);
  });
});

describe("baseline match", () => {
  const base = [s("a", "l1", 1, { sample_id: "x" }), s("a", "l1", 2, { sample_id: "x" }), s("a", "l1", 1, { sample_id: "y" }), s("a", "l0", 3)];
  it("finds the same cell, sample id and epoch in the baseline run", () => {
    expect(baselineMatch(base, { scenario: "a", condition: "l1", epoch: 2, sample_id: "x" })).toBe(base[1]);
    expect(baselineMatch(base, { scenario: "a", condition: "l1", epoch: 1, sample_id: "y" })).toBe(base[2]);
  });
  it("falls back to the cell's first epoch, then to any sample of the cell", () => {
    expect(baselineMatch(base, { scenario: "a", condition: "l1", epoch: 5, sample_id: "x" })).toBe(base[0]);
    expect(baselineMatch(base, { scenario: "a", condition: "l0", epoch: 1, sample_id: "z" })).toBe(base[3]);
  });
  it("is null when the baseline has no such cell", () => {
    expect(baselineMatch(base, { scenario: "b", condition: "l1", epoch: 1, sample_id: "x" })).toBeNull();
    expect(baselineMatch([], { scenario: "a", condition: "l1", epoch: 1, sample_id: "x" })).toBeNull();
  });
});

describe("otherConditions", () => {
  const s = (id: number, condition: string, epoch: number, scenario = "release", sample_id = "1") => ({ id, scenario, condition, epoch, sample_id }) as SampleSummary;
  it("lists the scenario's other conditions at the same epoch, the baseline first", () => {
    const samples = [s(1, "l1", 2), s(2, "l1", 1), s(3, "l0", 1), s(4, "l0", 2), s(5, "baseline", 1), s(6, "plain", 3), s(7, "l0", 2, "other")];
    expect(otherConditions(samples, s(1, "l1", 2)).map((x) => x.id)).toEqual([5, 4, 6]);
    expect(otherConditions([s(1, "l1", 1)], s(1, "l1", 1))).toEqual([]);
  });
});

describe("recently viewed samples", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };
  const sample = (id: number) => ({ id, scenario: "release", condition: "l1", epoch: id, project: "p", run_slug: "r" });
  it("keeps each sample once, newest first, up to the limit", () => {
    const storage = memory();
    noteRecent(sample(1), 1, storage);
    noteRecent(sample(2), 2, storage);
    noteRecent(sample(1), 3, storage);
    expect(readRecent(storage).map((r) => [r.id, r.at, r.title])).toEqual([
      [1, 3, "release / l1 / epoch 1"],
      [2, 2, "release / l1 / epoch 2"],
    ]);
    for (let i = 10; i < 30; i++) noteRecent(sample(i), i, storage);
    expect(readRecent(storage)).toHaveLength(RECENT_MAX);
  });
  it("keeps the run's name when the page knows it", () => {
    const storage = memory();
    noteRecent(sample(1), 1, storage);
    expect(readRecent(storage)[0]).toMatchObject({ run: "r", runName: null });
    noteRecent(sample(1), 2, storage, "release_pressure, 2 epochs");
    expect(readRecent(storage).map((r) => [r.id, r.runName])).toEqual([[1, "release_pressure, 2 epochs"]]);
  });
  it("reads nothing from broken or missing storage", () => {
    expect(readRecent(null)).toEqual([]);
    expect(readRecent({ getItem: () => "{not json", setItem: () => undefined })).toEqual([]);
    expect(readRecent({ getItem: () => JSON.stringify([{ id: "x" }, { id: 3, title: "t", at: 1 }]), setItem: () => undefined }).map((r) => r.id)).toEqual([3]);
    const full = { getItem: () => null, setItem: () => { throw new Error("full"); } };
    expect(noteRecent(sample(1), 1, full).map((r) => r.id)).toEqual([1]);
  });
});
