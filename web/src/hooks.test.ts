import { describe, expect, it } from "vitest";
import { sameDeps } from "./hooks";

describe("an async read's dependencies", () => {
  it("are the same when every value is", () => {
    const reader = {};
    expect(sameDeps(["12", null, reader], ["12", null, reader])).toBe(true);
    expect(sameDeps([Number.NaN], [Number.NaN])).toBe(true);
  });

  it("change with any value or their number, so a page never reads the last page's error", () => {
    expect(sameDeps(["12", null], ["13", null])).toBe(false);
    expect(sameDeps(["12", {}], ["12", {}])).toBe(false);
    expect(sameDeps(["12"], ["12", null])).toBe(false);
  });
});
