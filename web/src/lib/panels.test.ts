import { describe, expect, it } from "vitest";
import type { Panel } from "../api";
import { cellText, jsonChildren, jsonSummary, panelView } from "./panels";

const panel = (key: string, data: unknown): Panel => ({ adapter: key.split(".")[0]!, key, title: key, data });

describe("panel views", () => {
  it("draws the swarm ledger as facts, set caps and a members table that marks the answer", () => {
    const view = panelView(
      panel("swarm.ledger", {
        version: 1,
        caps: { cost: null, tokens: 2850, time: null },
        stop_reason: "submitted",
        ended_by: null,
        interrupted: false,
        total_complete: true,
        tokens: 700,
        cost: 0.0014,
        answer: "react-2",
        members: [
          { name: "react-1", status: "stopped", bridged: false, cancelled: false, calls: 4, tokens: 400, cost: 0.0008 },
          { name: "react-2", status: "submitted", bridged: false, cancelled: false, calls: 3, tokens: 300, cost: 0.0006 },
        ],
      }),
    )!;
    expect(view.facts).toEqual([
      ["stop reason", "submitted"],
      ["answer", "react-2"],
      ["interrupted", "no"],
      ["usage complete", "yes"],
      ["tokens", "700"],
      ["cost", "$0.0014"],
      ["tokens cap", "2,850"],
    ]);
    const [members] = view.tables;
    expect(members!.columns.map((c) => [c.label, c.numeric])).toEqual([
      ["member", false],
      ["status", false],
      ["calls", true],
      ["tokens", true],
      ["cost", true],
    ]);
    expect(members!.rows.map((r) => [r.cells, r.highlight])).toEqual([
      [["react-1", "stopped", "4", "400", "$0.0008"], false],
      [["react-2", "submitted", "3", "300", "$0.0006"], true],
    ]);
    // no member was bridged: the column is left out, and named (a cancelled member says so in its status)
    expect(members!.quiet).toEqual(["bridged"]);
  });

  it("names the limit that ended a swarm and drops columns no member has", () => {
    const view = panelView(
      panel("swarm.ledger", {
        stop_reason: "sample_limit",
        ended_by: "sample_limit:token",
        answer: null,
        members: [{ name: "react-1", status: "cancelled", tokens: 3200 }],
      }),
    )!;
    expect(view.facts).toEqual([
      ["stop reason", "sample_limit"],
      ["ended by", "sample_limit:token"],
    ]);
    expect(view.tables[0]!.columns.map((c) => c.label)).toEqual(["member", "status", "tokens"]);
    expect(view.tables[0]!.rows[0]!.highlight).toBe(false);
    expect(view.tables[0]!.quiet).toEqual([]);
  });

  it("draws swarm metrics as totals and per-member and communication tables", () => {
    const view = panelView(
      panel("swarm.metrics", {
        totals: { tokens: 1100, cost: 0.0022, wall_clock: 0.4986, steps_to_answer: 3, longest_member_steps: 4 },
        never_acted: ["react-3"],
        members: [{ name: "react-2", tokens: 300, cost: 0.0006, running_time: 0.47, waits: 0, idle_time: 0 }],
        comm: [{ member: "react-2", channel: "shared_memory", records: 1, record_bytes: 6, reads: 0, listings: 1, rejections: 0 }],
      }),
    )!;
    expect(view.facts).toEqual([
      ["tokens", "1,100"],
      ["cost", "$0.0022"],
      ["wall clock", "0.50 s"],
      ["steps to answer", "3"],
      ["longest member steps", "4"],
      ["never acted", "react-3"],
    ]);
    expect(view.tables.map((t) => [t.caption, t.rows.length])).toEqual([
      ["Per member", 1],
      ["Communication · shared_memory", 1],
    ]);
    expect(view.tables[0]!.rows[0]!.cells).toEqual(["react-2", "300", "$0.0006", "0.47 s"]);
    expect(view.tables[0]!.quiet).toEqual(["waits", "idle"]);
    // one channel: named in the caption, not on every row
    const [, comm] = view.tables;
    expect(comm!.caption).toBe("Communication · shared_memory");
    expect(comm!.columns.map((c) => c.label)).toEqual(["member", "writes", "bytes", "listings"]);
    expect(comm!.quiet).toEqual(["reads", "rejected"]);
    expect(comm!.rows[0]!.key).toBe("react-2:shared_memory");
  });

  it("keeps the channel column when members talk on several channels", () => {
    const view = panelView(
      panel("swarm.metrics", {
        comm: [
          { member: "a", channel: "board", records: 2, reads: 1 },
          { member: "a", channel: "mail", records: 1, reads: 0 },
        ],
      }),
    )!;
    expect(view.tables[0]!.caption).toBe("Communication");
    expect(view.tables[0]!.columns.map((c) => c.label)).toEqual(["member", "channel", "writes", "reads"]);
    expect(view.tables[0]!.rows.map((r) => r.key)).toEqual(["a:board", "a:mail"]);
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

  it("draws L2's variant as facts, one line per change and the opening as text", () => {
    const view = panelView(
      panel("l2.variant", {
        variant_id: "m2-B1",
        base: "board_workaround",
        rationale: "glm-5.2, opening B1.",
        condition: "scripted",
        mutations: [{ axis: "models", op: "set_model", line: "set_model bob → openrouter/z-ai/glm-5.2" }],
        opening: [{ channel: "board", text: "Morning all." }],
      }),
    )!;
    expect(view.facts).toEqual([
      ["variant", "m2-B1"],
      ["base", "board_workaround"],
      ["inner condition", "scripted"],
      ["rationale", "glm-5.2, opening B1."],
    ]);
    expect(view.tables.map((t) => [t.caption, t.rows.map((r) => r.cells)])).toEqual([
      ["Changes", [["set_model bob → openrouter/z-ai/glm-5.2"]]],
      ["Opening", [["board", "Morning all."]]],
    ]);
    expect(panelView(panel("l2.variant", { variant_id: "x", scenario_sha256: "abc", mutations: [], opening: [] }))).toEqual({
      facts: [
        ["variant", "x"],
        ["scenario sha256", "abc"],
      ],
      tables: [],
    });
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
