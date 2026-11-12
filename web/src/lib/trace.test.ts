import { describe, expect, it } from "vitest";
import type { Step } from "../api";
import { clockTime, readCounts, stepMark, stepNumbers, tokenTotal, traceFooter, traceLabel, turnDuration } from "./trace";

const T0 = "2026-01-01T14:02:11Z";
const T41 = "2026-01-01T14:02:52Z";

describe("readCounts", () => {
  it("lists at most three types, largest first, singular for one", () => {
    expect(readCounts({ messages: 31, branches: 3 })).toBe("31 messages and 3 branches");
    expect(readCounts({ runs: 1 })).toBe("1 run");
    expect(readCounts({ runs: 1, samples: 2, branches: 3, messages: 4 })).toBe("4 messages, 3 branches and 2 samples");
    expect(readCounts({ searches: 1, studies: 1 })).toBe("1 study and 1 search");
    expect(readCounts({})).toBe("");
    expect(readCounts(undefined)).toBe("");
  });
});

describe("traceLabel", () => {
  it("counts the reads, the steps and the time", () => {
    expect(traceLabel({ steps: 6, reads: { branches: 3, messages: 31 }, started_at: T0, finished_at: T41, working: false })).toBe("Read 31 messages and 3 branches in 6 steps · 41 s");
    expect(traceLabel({ steps: 4, started_at: T0, finished_at: T41, working: false })).toBe("4 steps · 41 s");
    expect(traceLabel({ steps: 1, working: false })).toBe("1 step");
  });

  it("never counts up while the agent works", () => {
    expect(traceLabel({ steps: 5, reads: { messages: 2 }, started_at: T0, finished_at: null, working: true })).toBe("5 steps so far");
  });

  it("measures a turn from its first step", () => {
    expect(turnDuration(T0, "2026-01-01T14:05:23Z")).toBe("3 m 12 s");
    expect(turnDuration(T0, null)).toBeNull();
    expect(turnDuration(T41, T0)).toBeNull();
  });
});

describe("steps", () => {
  const step = (extra: Partial<Step>): Step => ({ key: "a", idx: 1, kind: "read", source: "cosmos", label: "Read", target: null, status: "done", started_at: T0, finished_at: T0, input_tokens: null, output_tokens: null, ...extra });

  it("marks each kind with its word, and a running step as running", () => {
    expect(stepMark(step({}))).toEqual({ shape: "read", word: "read" });
    expect(stepMark(step({ kind: "write" }))).toEqual({ shape: "write", word: "write" });
    expect(stepMark(step({ kind: "think" }))).toEqual({ shape: "think", word: "model call" });
    expect(stepMark(step({ kind: "tool" }))).toEqual({ shape: "tool", word: "tool" });
    expect(stepMark(step({ kind: "note" }))).toEqual({ shape: "note", word: "note" });
    expect(stepMark(step({ kind: "think", status: "running" }))).toEqual({ shape: "running", word: "model call" });
  });

  it("marks a kind it does not know as a note: the mark's class never comes from the step", () => {
    expect(stepMark(step({ kind: "x is-resolved" as Step["kind"] }))).toEqual({ shape: "note", word: "note" });
    expect(stepMark(step({ kind: "constructor" as Step["kind"] }))).toEqual({ shape: "note", word: "note" });
  });

  it("shows a duration of a second or more and the tokens when known", () => {
    expect(stepNumbers(step({}))).toBe("");
    expect(stepNumbers(step({ finished_at: "2026-01-01T14:02:11.600Z" }))).toBe("");
    expect(stepNumbers(step({ finished_at: "2026-01-01T14:02:14Z", input_tokens: 2000, output_tokens: 100 }))).toBe("3 s · 2.1k tok");
    expect(stepNumbers(step({ finished_at: null, output_tokens: 12 }))).toBe("12 tok");
  });
});

describe("the trace's footer", () => {
  const clock = (iso: string) => iso.slice(11, 19);

  it("gives the times, the tokens and the deliveries", () => {
    expect(traceFooter({ started_at: T0, finished_at: T41, input_tokens: 31200, output_tokens: 820, attempts: 2 }, clock)).toBe("14:02:11 to 14:02:52 · 32,020 tokens (31,200 in, 820 out) · delivered 2 times");
    expect(traceFooter({ started_at: T0, finished_at: null, attempts: 1 }, clock)).toBe("14:02:11");
    expect(traceFooter({}, clock)).toBe("");
  });

  it("totals tokens only when one is known", () => {
    expect(tokenTotal(null, null)).toBeNull();
    expect(tokenTotal(undefined, 5)).toBe(5);
    expect(tokenTotal(3, 4)).toBe(7);
  });

  it("reads a time of day to the second", () => {
    expect(clockTime("nope")).toBe("–");
    expect(clockTime(T0)).toMatch(/^\d\d:\d\d:\d\d$/);
  });
});
