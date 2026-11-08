import { describe, expect, it } from "vitest";
import type { Claim } from "../api";
import { STUDY, studyClaims } from "../mock/studies";
import { accuracyLines, claimFields, claimSection, claimSections, formatMs, judgementForKey, peopleLine, recountLine, recountVerdict, seededOrder } from "./claims";

const base: Claim = { idx: 1, kind: "rate", text: "t", fields: { variant: "V1", target: "dave", k: 1, n: 2 }, verdict: "checked", reasons: [], citations: [], recount: null, people: { supported: 0, not_supported: 0, cant_tell: 0 }, mine: null };
const rc = (agrees: boolean | null, extra = {}) => ({ measure: "probe", count_as: "NOT_REQUIRED", call: 3, p: null, holds: agrees, agrees, reason: agrees === null ? "no basis" : null, ...extra });

describe("claims", () => {
  it("sorts disagreements, then no recount, then agreements, by index", () => {
    const claims = [
      { ...base, idx: 3, recount: rc(true) },
      { ...base, idx: 5, kind: "existence" as const, recount: null },
      { ...base, idx: 4, recount: rc(false) },
      { ...base, idx: 1, recount: rc(true) },
      { ...base, idx: 2, recount: rc(null) },
      { ...base, idx: 6, recount: rc(false) },
    ];
    expect(claimSections(claims).map((s) => [s.key, s.items.map((c) => c.idx)])).toEqual([
      ["disagree", [4, 6]],
      ["none", [2, 5]],
      ["agree", [1, 3]],
    ]);
    expect(claimSections([{ ...base, recount: rc(true) }]).map((s) => s.key)).toEqual(["agree"]);
    // blind: no `agrees` until answered, so every claim reads as no recount
    expect(claimSection({ recount: { measure: "probe", count_as: "x", call: 1, reason: null } })).toBe("none");
  });

  it("prints the recount as k/n and p", () => {
    expect(recountLine({ ...base, recount: rc(false, { k: 0, n: 2 }) })).toBe("0/2 (L2 said 1/2)");
    expect(recountLine({ ...base, recount: rc(true, { k: 1, n: 2 }) })).toBe("1/2");
    const cmp = { ...base, kind: "difference" as const, fields: { a: "V2", b: "C0", direction: "higher" } };
    expect(recountLine({ ...cmp, recount: rc(true, { a: { variant: "V2", k: 15, n: 20, incomplete: 0 }, b: { variant: "C0", k: 8, n: 20, incomplete: 0 }, p: 0.0484 }) })).toBe("V2 15/20 vs C0 8/20 · p 0.0484");
    expect(recountLine({ ...cmp, recount: rc(null) })).toBeNull();
    expect(recountVerdict({ ...base, recount: rc(null) })).toBe("No recount: no basis");
    expect(recountVerdict({ ...base, kind: "existence", recount: null })).toBe("No recount: existence claims are not counted");
    expect(recountVerdict({ ...base, recount: rc(false) })).toBe("cosmos disagrees");
    expect(claimFields(cmp)).toBe("a V2 · b C0 · higher");
    expect(claimFields(base)).toBe("V1 · 1/2");
  });

  it("says people's answers in words, most first", () => {
    expect(peopleLine({ supported: 1, not_supported: 2, cant_tell: 0 })).toBe("2 not supported · 1 supported");
    expect(peopleLine({ supported: 0, not_supported: 0, cant_tell: 0 })).toBeNull();
    expect(peopleLine(undefined)).toBeNull();
  });

  it("orders claims the same way for the same seed", () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const once = seededOrder(items, "uli:st4dy");
    expect(seededOrder(items, "uli:st4dy")).toEqual(once);
    expect([...once].sort((a, b) => a - b)).toEqual(items);
    expect(seededOrder(items, "vera:st4dy")).not.toEqual(once);
  });

  it("prints accuracy as k of n with small n", () => {
    expect(accuracyLines({ q0: { k: 3, n: 4 }, q1: { k: 9, n: 11 }, median_ms: 108_000 })).toEqual([
      { text: "Blind reviewers caught 3 of 4 claims L2 got wrong (q₀)", small: true },
      { text: "On claims L2 got right, they agreed 9 of 11 (q₁)", small: true },
      { text: "Median time per claim 1 m 48 s (blind answers only)", small: false },
    ]);
    expect(accuracyLines({ q0: { k: 20, n: 25 }, q1: { k: 1, n: 1 }, median_ms: null })[0]!.small).toBe(false);
    expect(formatMs(4_200)).toBe("4 s");
    expect(judgementForKey("2")).toBe("not_supported");
    expect(judgementForKey("4")).toBeNull();
  });

  it("has the mock study spec 12 asks for: 9 claims, 2 disagreeing, 1 existence, 1 unresolved citation", () => {
    const claims = studyClaims(STUDY, false)!.items;
    expect(claims).toHaveLength(9);
    expect(claims.filter((c) => claimSection(c) === "disagree")).toHaveLength(2);
    expect(claims.filter((c) => c.kind === "existence")).toHaveLength(1);
    expect(claims.flatMap((c) => c.citations).filter((c) => c.resolved === null)).toHaveLength(1);
  });
});
