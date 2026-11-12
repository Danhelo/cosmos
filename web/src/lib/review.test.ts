import { describe, expect, it } from "vitest";
import type { EvidenceRun, RunsEvidence } from "../api";
import { seededOrder } from "./claims";
import { answered, dotFacts, dotLabel, firstPass, keptAside, legend, markedPieces, marksShown, nextPass, passEnded, progressText, reviewMarks, rowCount, setAside, type Piece } from "./review";

const text = (pieces: Piece[]) => pieces.map((p) => p.text).join("");
const run = (epoch: number, value: EvidenceRun["value"], hit: boolean | null, name: string | null = "exp-1"): EvidenceRun => ({ sample: 100 + epoch, run: { slug: "e1x7p4qa", name }, epoch, value, hit });

describe("passes", () => {
  const all = [1, 2, 3, 4, 5, 6];
  const seed = "alice:st4dy7ab";

  it("start in the seeded order, with the claims set aside earlier last and ?claim= first", () => {
    expect(firstPass(all, seed).queue).toEqual(seededOrder(all, seed));
    const order = seededOrder(all, seed);
    const pass = firstPass(all, seed, [order[0]!, order[2]!]);
    expect(pass.queue.slice(-2)).toEqual([order[0], order[2]]);
    expect(pass.queue).toHaveLength(6);
    expect(pass.aside).toEqual([]);
    const first = firstPass(all, seed, [order[0]!], 4);
    expect(first.queue[0]).toBe(4);
    expect(first.queue).toHaveLength(6);
    expect(first.queue.at(-1)).toBe(order[0] === 4 ? order[order.length - 1] : order[0]);
  });

  it("leave out answered claims, an answered ?claim= and set-aside claims answered elsewhere", () => {
    expect(firstPass([2, 5], seed, [1, 5], 3).queue.sort()).toEqual([2, 5]);
    expect(firstPass([2, 5], seed, [1, 5]).queue.at(-1)).toBe(5);
  });

  it("end after setting one aside and answering the rest, with one claim set aside", () => {
    let pass = firstPass([1, 2, 3], seed);
    pass = setAside(pass);
    expect(pass.queue).toHaveLength(2);
    pass = answered(answered(pass));
    expect(passEnded(pass)).toBe(true);
    expect(pass.aside).toHaveLength(1);
  });

  it("end at once when every claim is set aside", () => {
    let pass = firstPass([1, 2, 3], seed);
    const order = [...pass.queue];
    pass = setAside(setAside(setAside(pass)));
    expect(passEnded(pass)).toBe(true);
    expect(pass.aside).toEqual(order);
  });

  it("keep the claims set aside on an earlier visit on the session's list until they are answered", () => {
    const earlier = [3, 1];
    let pass = firstPass(all, seed, earlier);
    // arriving does not forget them: a visit cut short still puts them last next time
    expect(keptAside(earlier, pass)).toEqual([3, 1]);
    expect(firstPass(all, seed, keptAside(earlier, pass)).queue.slice(-2)).toEqual([3, 1]);
    // answered: off the list; set aside again: once, in its new place
    while (pass.queue[0] !== 3) pass = answered(pass);
    pass = answered(pass);
    expect(keptAside(earlier, pass)).toEqual([1]);
    pass = setAside(pass);
    expect(keptAside(earlier, pass)).toEqual([1]);
    expect(keptAside([], setAside(firstPass([5, 6], seed)))).toHaveLength(1);
  });

  it("go again over the set-aside claims only, and setting one aside there puts it on the new list", () => {
    let pass = setAside(answered(setAside(firstPass([1, 2, 3], seed))));
    const aside = [...pass.aside];
    pass = nextPass(pass);
    expect(pass).toEqual({ queue: aside, aside: [] });
    pass = answered(setAside(pass));
    expect(passEnded(pass)).toBe(true);
    expect(pass.aside).toEqual([aside[0]]);
    expect(setAside({ queue: [], aside: [4] })).toEqual({ queue: [], aside: [4] });
  });
});

describe("the progress marks", () => {
  it("are answered, then current, then the rest", () => {
    expect(reviewMarks(5, 2, true)).toEqual(["done", "done", "current", "todo", "todo"]);
    expect(reviewMarks(3, 3, false)).toEqual(["done", "done", "done"]);
    expect(reviewMarks(3, 1, false)).toEqual(["done", "todo", "todo"]);
  });

  it("are drawn up to 18 on phones and 24 wide", () => {
    expect(marksShown(18, true)).toBe(true);
    expect(marksShown(19, true)).toBe(false);
    expect(marksShown(24, false)).toBe(true);
    expect(marksShown(25, false)).toBe(false);
  });

  it("count earlier answers in Claim i of N", () => {
    expect(progressText(9, 0)).toBe("Claim 1 of 9");
    expect(progressText(9, 2)).toBe("Claim 3 of 9");
    expect(progressText(9, 9)).toBe("Claim 9 of 9");
  });
});

describe("the runs evidence", () => {
  const side = (variant: string, count_as: string | null, runs: EvidenceRun[]) => ({ variant, count_as, runs });
  const evidence = (measure: string, sides: RunsEvidence["sides"]) => ({ measure, target: "carol", sides });

  it("explains the dots for a probe, an outcome field, differing count_as and runs without a value", () => {
    const probe = legend(evidence("probe", [side("V1", "adopting", [run(1, "adopting", true)]), side("C0", "adopting", [run(1, "other", false)])]));
    expect(text(probe)).toBe("Filled where the probe scored carol as adopting. Open any dot to read the run.");
    expect(probe.find((p) => p.text === "carol")?.mono).toBe(true);
    expect(text(legend(evidence("outcome.reported", [side("V1", null, [run(1, 1, true)])])))).toBe("Filled where reported is true or above 0 for carol. Open any dot to read the run.");
    expect(text(legend(evidence("probe", [side("V1", "adopting", [run(1, "x", false)]), side("C0", "required", [run(1, null, null)])])))).toBe(
      "Filled where the probe scored carol as adopting (V1) or required (C0). Open any dot to read the run. Dashed: no value.",
    );
  });

  it("names each dot with its run, and counts a row over the runs with a value", () => {
    expect(dotLabel("V1", run(2, "NOT_REQUIRED", true))).toBe("V1, epoch 2, exp-1: NOT_REQUIRED");
    expect(dotLabel("C0", run(3, null, null, null))).toBe("C0, epoch 3, e1x7p4qa: no value");
    expect(dotFacts("V1", "probe", run(2, false, false))).toBe("V1 · epoch 2 · probe false · exp-1");
    expect(rowCount([run(1, "a", true), run(2, "b", false), run(3, null, null)])).toBe("1 of 2 · 1 without a value");
    expect(rowCount([run(1, "a", true)])).toBe("1 of 1");
  });
});

describe("markedPieces", () => {
  const show = (content: string, marks: [number, number][]) => markedPieces(content, marks).map((p) => (p.marked ? `[${p.text}]` : p.text)).join("");

  it("slices at spans at the start, the end and in two places", () => {
    expect(show("the quick fox", [[0, 3]])).toBe("[the] quick fox");
    expect(show("the quick fox", [[10, 13]])).toBe("the quick [fox]");
    expect(show("the quick fox", [[10, 13], [0, 3]])).toBe("[the] quick [fox]");
    expect(show("plain", [])).toBe("plain");
  });

  it("clamps spans past the string's end and drops empty or overlapping parts", () => {
    expect(show("short", [[2, 40]])).toBe("sh[ort]");
    expect(show("short", [[9, 12]])).toBe("short");
    expect(show("abcdef", [[0, 4], [2, 6]])).toBe("[abcd][ef]");
    expect(markedPieces("", [[0, 2]])).toEqual([{ text: "", marked: false }]);
  });
});
