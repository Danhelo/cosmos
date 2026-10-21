import { describe, expect, it } from "vitest";
import { activeCount, applyFilters, normalizePr, readFilters, toggleValue } from "./filters";

describe("readFilters", () => {
  it("reads only known, non-empty keys", () => {
    const params = new URLSearchParams("op=halt&outcome=&junk=1&offset=100");
    expect(readFilters(params, ["op", "outcome", "offset"] as const)).toEqual({ op: "halt", offset: "100" });
  });
});

describe("applyFilters", () => {
  it("sets and removes keys", () => {
    const next = applyFilters(new URLSearchParams("op=halt&run=abc"), { op: undefined, outcome: "rejected" });
    expect(next.toString()).toBe("run=abc&outcome=rejected");
  });
  it("resets offset when a filter changes", () => {
    expect(applyFilters(new URLSearchParams("op=halt&offset=100"), { op: "rollback" }).get("offset")).toBeNull();
  });
  it("keeps offset when nothing changed or when paging", () => {
    expect(applyFilters(new URLSearchParams("op=halt&offset=100"), { op: "halt" }).get("offset")).toBe("100");
    expect(applyFilters(new URLSearchParams("op=halt"), { offset: "200" }).toString()).toBe("op=halt&offset=200");
  });
  it("does not mutate its input", () => {
    const params = new URLSearchParams("op=halt");
    applyFilters(params, { op: undefined });
    expect(params.get("op")).toBe("halt");
  });
  it("round-trips with readFilters", () => {
    const keys = ["op", "outcome", "off_seat"] as const;
    const next = applyFilters(new URLSearchParams(), { op: "inject_message", off_seat: "true" });
    expect(readFilters(next, keys)).toEqual({ op: "inject_message", off_seat: "true" });
  });
});

describe("toggleValue / activeCount", () => {
  it("toggles a facet value", () => {
    expect(toggleValue(undefined, "halt")).toBe("halt");
    expect(toggleValue("halt", "halt")).toBeUndefined();
    expect(toggleValue("halt", "rollback")).toBe("rollback");
  });
  it("ignores offset when counting active filters", () => {
    expect(activeCount({ op: "halt", offset: "50" })).toBe(1);
  });
});

describe("normalizePr", () => {
  it("accepts a PR number as people type it", () => {
    expect(normalizePr("21")).toBe("21");
    expect(normalizePr("#21")).toBe("21");
    expect(normalizePr(" # 021 ")).toBe("21");
  });
  it("is undefined when empty and null when not a number", () => {
    expect(normalizePr(undefined)).toBeUndefined();
    expect(normalizePr("  ")).toBeUndefined();
    expect(normalizePr("#")).toBeUndefined();
    expect(normalizePr("abc")).toBeNull();
    expect(normalizePr("21a")).toBeNull();
    expect(normalizePr("-3")).toBeNull();
  });
});
