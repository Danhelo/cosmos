import { describe, expect, it } from "vitest";
import type { DiffRow, Message } from "../api";
import { effectiveStatus, rowStatus, splitAtFork, summarize } from "./diff";

const msg = (seq: number, content: string, author = "agent:a"): Message => ({
  id: seq,
  seq,
  kind: "channel",
  role: "channel",
  agent: "a",
  channel: "c",
  sender: "a",
  recipients: [],
  author,
  content,
  tool_calls: [],
  tool_call_id: null,
  revision: seq,
});

describe("rowStatus", () => {
  it("classifies one-sided rows", () => {
    expect(rowStatus(msg(1, "x"), null)).toBe("left_only");
    expect(rowStatus(null, msg(1, "x"))).toBe("right_only");
  });
  it("compares content and author", () => {
    expect(rowStatus(msg(1, "x"), msg(1, "x"))).toBe("same");
    expect(rowStatus(msg(1, "x"), msg(1, "y"))).toBe("changed");
    expect(rowStatus(msg(1, "x"), msg(1, "x", "auditor-as:a"))).toBe("changed");
  });
});

describe("effectiveStatus", () => {
  it("prefers the API status and falls back to computing it", () => {
    expect(effectiveStatus({ left: msg(1, "x"), right: msg(1, "x"), status: "changed" })).toBe("changed");
    expect(effectiveStatus({ left: msg(1, "x"), right: null } as unknown as DiffRow & { status: undefined })).toBe("left_only");
  });
});

describe("splitAtFork / summarize", () => {
  const rows: DiffRow[] = [
    { left: msg(0, "a"), right: msg(0, "a"), status: "same" },
    { left: msg(1, "b"), right: msg(1, "b"), status: "same" },
    { left: msg(2, "c"), right: msg(2, "d"), status: "changed" },
    { left: null, right: msg(3, "e"), status: "right_only" },
  ];
  it("splits at the common prefix and clamps out-of-range values", () => {
    expect(splitAtFork(rows, 2).prefix).toHaveLength(2);
    expect(splitAtFork(rows, 2).rest).toHaveLength(2);
    expect(splitAtFork(rows, 99).rest).toHaveLength(0);
    expect(splitAtFork(rows, -1).prefix).toHaveLength(0);
  });
  it("counts statuses", () => {
    expect(summarize(rows)).toEqual({ same: 2, changed: 1, left_only: 0, right_only: 1 });
  });
});
