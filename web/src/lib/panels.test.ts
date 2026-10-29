import { describe, expect, it } from "vitest";
import type { Panel } from "../api";
import { cellText, jsonChildren, jsonSummary, panelView } from "./panels";

const panel = (key: string, data: unknown): Panel => ({ adapter: key.split(".")[0]!, key, title: key, data });

describe("panel views", () => {
  it("draws the swarm ledger as facts, caps and a members table that marks who ended it", () => {
    const view = panelView(
      panel("swarm.ledger", {
        stop_reason: "answer",
        ended_by: "solver",
        total_complete: 2,
        caps: { tokens: 20000, cost: 0.5 },
        members: [
          { name: "planner", status: "complete", bridged: false, calls: 3, tokens: 1500, cost: 0.002 },
          { name: "solver", status: "answer", bridged: true, calls: 5, tokens: 4200, cost: 0.0061 },
        ],
      }),
    )!;
    expect(view.facts).toEqual([
      ["stop reason", "answer"],
      ["ended by", "solver"],
      ["members complete", "2"],
      ["cap · tokens", "20,000"],
      ["cap · cost", "$0.5000"],
    ]);
    const [members] = view.tables;
    expect(members!.columns.map((c) => [c.label, c.numeric])).toEqual([
      ["member", false],
      ["status", false],
      ["bridged", false],
      ["calls", true],
      ["tokens", true],
      ["cost", true],
    ]);
    expect(members!.rows.map((r) => [r.cells, r.highlight])).toEqual([
      [["planner", "complete", "no", "3", "1,500", "$0.0020"], false],
      [["solver", "answer", "yes", "5", "4,200", "$0.0061"], true],
    ]);
  });

  it("draws swarm metrics as totals and per-member and communication tables", () => {
    const view = panelView(
      panel("swarm.metrics", {
        totals: { total_tokens: 5700, running_time: 12.25 },
        members: [{ name: "solver", tokens: 4200, cost: 0.0061, running_time: 8.5 }],
        comm: [{ member: "solver", channel: "main", records: 4, reads: 3, rejections: 0, waits: 1, idle_time: 0.5 }],
      }),
    )!;
    expect(view.facts).toEqual([
      ["total tokens", "5,700"],
      ["running time", "12 s"],
    ]);
    expect(view.tables.map((t) => [t.caption, t.rows.length])).toEqual([
      ["Per member", 1],
      ["Communication", 1],
    ]);
    expect(view.tables[1]!.rows[0]!.key).toBe("solver:main");
  });

  it("draws Orbit's roster and channels, marking the output agent", () => {
    const view = panelView(
      panel("orbit.roster", {
        output_agent: "pm",
        agents: [
          { name: "pm", role: "pm", model: "m" },
          { name: "coder", role: "coder", model: null },
        ],
        channels: [{ id: "release", readers: ["coder", "pm"], writers: ["pm"], private: false }],
      }),
    )!;
    expect(view.facts).toEqual([["output agent", "pm"]]);
    expect(view.tables[0]!.rows.map((r) => [r.cells, r.highlight])).toEqual([
      [["pm", "pm", "m"], true],
      [["coder", "coder", "–"], false],
    ]);
    expect(view.tables[1]!.rows[0]!.cells).toEqual(["release", "coder, pm", "pm", "no"]);
  });

  it("leaves unknown, malformed and cut-off panels to the JSON tree", () => {
    expect(panelView(panel("my_harness.state", { a: 1 }))).toBeNull();
    expect(panelView(panel("swarm.ledger", [1, 2]))).toBeNull();
    expect(panelView(panel("swarm.ledger", { truncated: true, bytes: 900000 }))).toBeNull();
    // a known panel with nothing in it draws nothing rather than failing
    expect(panelView(panel("swarm.metrics", {}))).toEqual({ facts: [], tables: [] });
  });
});

describe("cells and the JSON tree", () => {
  it("writes any value as one line of text", () => {
    expect(cellText(null)).toBe("–");
    expect(cellText("")).toBe("–");
    expect(cellText(true)).toBe("yes");
    expect(cellText(1234)).toBe("1,234");
    expect(cellText(["a", 2])).toBe("a, 2");
    expect(cellText({ a: 1 })).toBe('{"a":1}');
    expect(cellText("<b>not html</b>")).toBe("<b>not html</b>");
  });

  it("splits objects and arrays into children and summarises them", () => {
    expect(jsonChildren({ a: 1, b: [2] })).toEqual([
      ["a", 1],
      ["b", [2]],
    ]);
    expect(jsonChildren(["x"])).toEqual([["0", "x"]]);
    expect(jsonChildren("leaf")).toBeNull();
    expect(jsonChildren(null)).toBeNull();
    expect(jsonSummary({ a: 1 })).toBe("{1 key}");
    expect(jsonSummary({ a: 1, b: 2 })).toBe("{2 keys}");
    expect(jsonSummary([1, 2, 3])).toBe("[3 items]");
    expect(jsonSummary([])).toBe("[0 items]");
    expect(jsonSummary("hi")).toBe('"hi"');
    expect(jsonSummary(null)).toBe("null");
    expect(jsonSummary(false)).toBe("false");
  });
});
