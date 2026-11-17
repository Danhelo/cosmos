import { describe, expect, it } from "vitest";
import { callAnchor, callHash, callSeq, extendRange, inRange, isSpan, parseCallHash, parseRangeHash, parseRangeId, rangeHash, rangeLabel, seqsInRange } from "./ranges";
import { parseMessageHash } from "./revisions";

describe("parseRangeHash", () => {
  it("parses one message and a range", () => {
    expect(parseRangeHash("#msg-12")).toEqual({ from: 12, to: 12 });
    expect(parseRangeHash("#msg-12-18")).toEqual({ from: 12, to: 18 });
    expect(parseRangeHash("#msg-0-3")).toEqual({ from: 0, to: 3 });
  });
  it("puts a reversed range in order", () => {
    expect(parseRangeHash("#msg-18-12")).toEqual({ from: 12, to: 18 });
    expect(parseRangeHash("#msg-7-7")).toEqual({ from: 7, to: 7 });
  });
  it("rejects anything else", () => {
    for (const hash of ["", "#", "#msg-", "#msg-x", "#msg-12-", "#msg--3", "#msg-1-2-3", "#msg-12-18x", "msg-12", "#message-12", "#msg-1e3", "#msg-1234567890"]) {
      expect(parseRangeHash(hash), hash).toBeNull();
    }
  });
  it("makes a range link's first message the one #msg- links point at", () => {
    expect(parseMessageHash("#msg-12-18")).toBe(12);
    expect(parseMessageHash("#msg-4")).toBe(4);
  });
});

describe("range helpers", () => {
  it("writes the hash back, short for one message", () => {
    expect(rangeHash({ from: 12, to: 18 })).toBe("#msg-12-18");
    expect(rangeHash({ from: 3, to: 3 })).toBe("#msg-3");
    expect(parseRangeHash(rangeHash({ from: 2, to: 9 }))).toEqual({ from: 2, to: 9 });
  });
  it("extends a selection in either direction", () => {
    expect(extendRange(12, 18)).toEqual({ from: 12, to: 18 });
    expect(extendRange(12, 4)).toEqual({ from: 4, to: 12 });
  });
  it("knows what is inside and whether it spans several messages", () => {
    const range = { from: 2, to: 4 };
    expect([1, 2, 3, 4, 5].map((seq) => inRange(range, seq))).toEqual([false, true, true, true, false]);
    expect(inRange(null, 2)).toBe(false);
    expect(isSpan(range)).toBe(true);
    expect(isSpan({ from: 2, to: 2 })).toBe(false);
    expect(isSpan(null)).toBe(false);
    expect(rangeLabel(range)).toBe("#2–#4");
    expect(rangeLabel({ from: 9, to: 9 })).toBe("#9");
    expect(seqsInRange([0, 2, 3, 7, 4], range)).toEqual([2, 3, 4]);
  });
  it("reads the from-to of a range comment's target id", () => {
    expect(parseRangeId("2-4")).toEqual({ from: 2, to: 4 });
    expect(parseRangeId("4-2")).toEqual({ from: 2, to: 4 });
    expect(parseRangeId("4")).toBeNull();
    expect(parseRangeId("a-b")).toBeNull();
  });
});

describe("tool call links", () => {
  it("round-trips a call id through the hash, escaped", () => {
    expect(callHash("toolu_01AbC")).toBe("#call-toolu_01AbC");
    expect(parseCallHash(callHash("call 1/2#x"))).toBe("call 1/2#x");
    expect(parseCallHash("#call-")).toBeNull();
    expect(parseCallHash("#msg-3")).toBeNull();
    expect(parseCallHash("#call-%E0%A4%A")).toBeNull(); // malformed escape
    expect(parseMessageHash("#call-toolu_01AbC")).toBeNull(); // not a message link
    expect(callAnchor("toolu_01AbC")).toBe("call-toolu_01AbC");
  });

  it("finds the message that makes the call", () => {
    const messages = [
      { seq: 1, tool_calls: [] },
      { seq: 2, tool_calls: [{ id: "a" }, { id: "b" }] },
      { seq: 3, tool_calls: [{ function: "no_id" }] },
    ];
    expect(callSeq(messages, "b")).toBe(2);
    expect(callSeq(messages, "c")).toBeNull();
  });
});

