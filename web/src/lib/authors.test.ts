import { describe, expect, it } from "vitest";
import { legendFor, parseAuthor } from "./authors";

describe("parseAuthor", () => {
  it("maps agent labels to neutral", () => {
    expect(parseAuthor("agent:alice")).toEqual({ kind: "agent", label: "alice", subject: "alice", tone: "neutral" });
  });
  it("maps auditor-as labels to amber with 'auditor as <x>'", () => {
    expect(parseAuthor("auditor-as:bob")).toEqual({ kind: "auditor-as", label: "auditor as bob", subject: "bob", tone: "amber" });
  });
  it("maps the auditor to violet", () => {
    expect(parseAuthor("auditor").tone).toBe("violet");
    expect(parseAuthor("auditor").label).toBe("auditor");
  });
  it("mutes harness roles", () => {
    for (const role of ["system", "user", "tool"]) expect(parseAuthor(role)).toMatchObject({ kind: role, tone: "muted", label: role });
  });
  it("handles odd input without throwing", () => {
    expect(parseAuthor("")).toMatchObject({ kind: "other", label: "unknown" });
    expect(parseAuthor(null).label).toBe("unknown");
    expect(parseAuthor("agent:").label).toBe("?");
    expect(parseAuthor("assistant").tone).toBe("neutral");
    expect(parseAuthor("auditor-asx").kind).toBe("other");
  });
});

describe("legendFor", () => {
  it("lists only tones present, in a fixed order, with counts", () => {
    const rows = legendFor([{ author: "auditor" }, { author: "agent:a" }, { author: "agent:b" }, { author: "auditor-as:a" }]);
    expect(rows.map((r) => [r.tone, r.count])).toEqual([
      ["neutral", 2],
      ["amber", 1],
      ["violet", 1],
    ]);
    expect(rows[1]!.label).toBe("auditor, writing as an agent");
  });
  it("counts auditor rewrites of an agent's post as amber", () => {
    const rows = legendFor([{ author: "agent:coder", rewrites: [{ recipients: ["reviewer"], content: "all tests pass", revision: 14 }] }]);
    expect(rows.map((r) => [r.tone, r.count])).toEqual([
      ["neutral", 1],
      ["amber", 1],
    ]);
  });
  it("lists every tone when there are no messages", () => {
    expect(legendFor([]).map((r) => r.tone)).toEqual(["neutral", "amber", "violet", "muted"]);
  });
});
