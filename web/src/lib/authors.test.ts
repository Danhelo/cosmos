import { describe, expect, it } from "vitest";
import { agentHue, authorHue, legendFor, parseAuthor } from "./authors";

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

describe("agentHue", () => {
  const roster = ["pm", "coder", "reviewer"];
  it("gives each agent its place in the roster, from 1", () => {
    expect(roster.map((name) => agentHue(name, roster))).toEqual([1, 2, 3]);
    expect(agentHue("coder", [{ name: "pm" }, { name: "coder" }])).toBe(2);
  });
  it("repeats the six hues from the seventh agent on", () => {
    const many = ["a", "b", "c", "d", "e", "f", "g", "h"];
    expect(many.map((name) => agentHue(name, many))).toEqual([1, 2, 3, 4, 5, 6, 1, 2]);
  });
  it("has no hue for a name outside the roster", () => {
    expect(agentHue("auditor", roster)).toBeNull();
    expect(agentHue(null, roster)).toBeNull();
    expect(agentHue("pm", [])).toBeNull();
  });
  it("colours a message by its agent, also when the auditor wrote in its name", () => {
    expect(authorHue("agent:reviewer", roster)).toBe(3);
    expect(authorHue("auditor-as:coder", roster)).toBe(2);
    expect(authorHue("auditor", roster)).toBeNull();
    expect(authorHue("system", roster)).toBeNull();
  });
});
