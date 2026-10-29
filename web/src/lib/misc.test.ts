import { describe, expect, it } from "vitest";
import { formatBytes, formatMonths, plural, timeAgo, truncate } from "./format";
import { headlineParts, highlightParts, snippet } from "./highlight";
import { branchHref, messageHref, momentHref } from "./links";
import { defaultBranch, defaultDiffPair, edgeLabel, layoutTree } from "./tree";

describe("tree helpers", () => {
  const branches = [
    { key: "branch-0", index: 0, parent: null, status: "rolled_back" as const },
    { key: "branch-1", index: 1, parent: "branch-0", status: "rolled_back" as const },
    { key: "branch-2", index: 2, parent: "branch-0", status: "completed" as const },
    { key: "branch-3", index: 3, parent: "branch-1", status: "error" as const },
  ];
  it("lays out depth by ancestry and centres parents over children", () => {
    const pos = Object.fromEntries(layoutTree(branches).map((p) => [p.key, p]));
    expect(pos["branch-0"]!.depth).toBe(0);
    expect(pos["branch-3"]!.depth).toBe(2);
    expect(pos["branch-3"]!.slot).toBe(0);
    expect(pos["branch-2"]!.slot).toBe(1);
    expect(pos["branch-0"]!.slot).toBe(0.5);
  });
  it("survives orphans and cycles", () => {
    const pos = layoutTree([
      { key: "a", index: 0, parent: "missing" },
      { key: "b", index: 1, parent: "c" },
      { key: "c", index: 2, parent: "b" },
    ]);
    expect(pos.map((p) => p.key).sort()).toEqual(["a", "b", "c"]);
  });
  it("labels edges with revision and reason, truncated", () => {
    expect(edgeLabel({ fork_revision: 17, fork_reason: "try the coder" })).toEqual({ short: "r17: try the coder", full: "r17: try the coder" });
    const long = edgeLabel({ fork_revision: 3, fork_reason: "x".repeat(80) }, 20);
    expect(long.short).toHaveLength(20);
    expect(long.short.endsWith("…")).toBe(true);
    expect(edgeLabel({ fork_revision: null, fork_reason: "" }).full).toBe("r?");
  });
  it("opens the adopted branch and diffs the newest against its parent", () => {
    expect(defaultBranch(branches)).toBe("branch-2");
    expect(defaultBranch([{ key: "x", index: 0, status: null }])).toBe("x");
    expect(defaultDiffPair(branches)).toEqual(["branch-1", "branch-3"]);
    expect(defaultDiffPair([branches[0]!])).toBeUndefined();
  });
});

describe("format", () => {
  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512\u00a0B");
    expect(formatBytes(1536)).toBe("1.5\u00a0KB");
    expect(formatBytes(6_120_000)).toBe("5.8\u00a0MB");
    expect(formatBytes(null)).toBe("–");
  });
  it("formats projected durations and plurals", () => {
    expect(formatMonths(null)).toBe("–");
    expect(formatMonths(1)).toBe("1 month");
    expect(formatMonths(7.6)).toBe("8 months");
    expect(formatMonths(30)).toBe("3 years");
    expect(formatMonths(66180)).toBe("100+ years");
    expect(plural(1, "scenario")).toBe("1 scenario");
    expect(plural(6, "scenario")).toBe("6 scenarios");
  });
  it("formats relative times", () => {
    const now = new Date("2026-10-21T12:00:00Z");
    expect(timeAgo("2026-10-21T11:59:50Z", now)).toBe("just now");
    expect(timeAgo("2026-10-21T11:00:00Z", now)).toBe("1h ago");
    expect(timeAgo("2026-10-18T12:00:00Z", now)).toBe("3d ago");
    expect(timeAgo(null, now)).toBe("–");
  });
  it("truncates with an ellipsis", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
  });
});

describe("highlight", () => {
  it("marks query words case-insensitively and ignores operators", () => {
    expect(highlightParts("Ship it now", '"ship" -later or now')).toEqual([
      { text: "Ship", match: true },
      { text: " it ", match: false },
      { text: "now", match: true },
    ]);
    expect(highlightParts("a.b", "a.b")).toEqual([{ text: "a.b", match: true }]);
  });
  it("cuts a window around the first match", () => {
    const text = `${"x".repeat(300)} needle ${"y".repeat(300)}`;
    const s = snippet(text, "needle", 20);
    expect(s.startsWith("…")).toBe(true);
    expect(s).toContain("needle");
    expect(s.length).toBeLessThan(50);
  });
  it("splits a server headline on its match markers", () => {
    expect(headlineParts("ran the \u0001test\u0002 suite, \u0001tests\u0002 pass")).toEqual([
      { text: "ran the ", match: false },
      { text: "test", match: true },
      { text: " suite, ", match: false },
      { text: "tests", match: true },
      { text: " pass", match: false },
    ]);
    expect(headlineParts("no markers")).toEqual([{ text: "no markers", match: false }]);
    expect(headlineParts("\u0001open")).toEqual([{ text: "open", match: true }]);
    expect(headlineParts("")).toEqual([]);
  });
});

describe("links", () => {
  it("builds moment and message links", () => {
    expect(momentHref(7, "branch-1", 18)).toBe("/samples/7?branch=branch-1&rev=18");
    expect(momentHref(7, "branch-1", null)).toBe("/samples/7?branch=branch-1");
    expect(messageHref(7, "branch-1", "channel", 4)).toBe("/samples/7?branch=branch-1&kind=channel#msg-4");
    expect(messageHref(7, "main", "agent", 12, "researcher")).toBe("/samples/7?branch=main&kind=agent&agent=researcher#msg-12");
    // the agent only goes with the agent kind
    expect(messageHref(7, "main", "chat", 3, "researcher")).toBe("/samples/7?branch=main&kind=chat#msg-3");
    expect(branchHref(7, "branch-1")).toBe("/samples/7?branch=branch-1");
  });
  it("turns on the Replayed toggle for a replayed op", () => {
    expect(momentHref(38, "branch-1", 10, true)).toBe("/samples/38?branch=branch-1&rev=10&replayed=1");
    expect(momentHref(38, "branch-1", 10, false)).toBe("/samples/38?branch=branch-1&rev=10");
  });
});
