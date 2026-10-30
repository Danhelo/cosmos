import { describe, expect, it } from "vitest";
import type { Agent } from "../api";
import { adapterBadges, adapterLabel, chipNames, formatMetric, gridAxes, gridLabels, gridValue, hasChannelPosts, isAudited, isLegacy, limitLabel, metricGroups, pickView, statusTone, transcriptViews } from "./adapters";

const agent = (name: string, extra: Partial<Agent> = {}): Agent => ({ name, role: "member", model: null, ...extra });

describe("adapter badges", () => {
  it("names the adapters in the order they run, unknown ones last", () => {
    expect(adapterBadges({ agents: 4, inspect_swarm: 4, zeta: 1, orbit: 2 }).map((b) => [b.label, b.count])).toEqual([
      ["Orbit", 2],
      ["swarm", 4],
      ["multi-agent", 4],
      ["zeta", 1],
    ]);
    expect(
      adapterBadges([
        { name: "agents", version: "1" },
        { name: "orbit_audit", version: "1" },
        { name: "orbit", version: "1" },
      ]).map((b) => [b.name, b.count]),
    ).toEqual([
      ["orbit", null],
      ["orbit_audit", null],
      ["agents", null],
    ]);
    expect(adapterBadges(undefined)).toEqual([]);
    expect(adapterBadges({})).toEqual([]);
    expect(adapterLabel("my_framework")).toBe("my_framework");
    expect(adapterBadges({ my_framework: 1 })[0]!.hint).toBe("my_framework records");
  });

  it("labels the grid by the run's layout", () => {
    expect(gridLabels("mae")).toEqual({ rows: "Scenario", cols: "Condition" });
    expect(gridLabels(undefined)).toEqual({ rows: "Scenario", cols: "Condition" });
    expect(gridLabels("inspect")).toEqual({ rows: "Task", cols: "Model" });
    expect(gridLabels("single")).toEqual({ rows: "Task", cols: "Model" });
  });

  it("lays the grid out by the project's settings.grid when it names two different keys", () => {
    expect(gridLabels("mae", { rows: "task", cols: "model" })).toEqual({ rows: "Task", cols: "Model" });
    expect(gridLabels("inspect", { rows: "model", cols: "scenario" })).toEqual({ rows: "Model", cols: "Scenario" });
    expect(gridAxes("mae", { rows: "scenario", cols: "model" })).toEqual({
      rows: { key: "scenario", label: "Scenario" },
      cols: { key: "model", label: "Model" },
      custom: true,
    });
    // no grid, or one the server would refuse: the layout's own (which groups by the names)
    for (const grid of [null, undefined, { rows: "task", cols: "task" } as const]) {
      expect(gridAxes("inspect", grid)).toEqual({ rows: { key: "scenario", label: "Task" }, cols: { key: "condition", label: "Model" }, custom: false });
    }
  });

  it("reads a sample's value on each grid key, falling back to its names before adapters", () => {
    const sample = { scenario: "release_team", condition: "l1", task: "orbit_audit_task", facets: { task: "release_team", model: "openrouter/a/model-x" } };
    expect(gridValue(sample, "scenario")).toBe("release_team");
    expect(gridValue(sample, "condition")).toBe("l1");
    expect(gridValue(sample, "task")).toBe("release_team");
    expect(gridValue(sample, "model")).toBe("openrouter/a/model-x");
    const legacy = { scenario: "capitals", condition: "beta", task: undefined, facets: undefined };
    expect(gridValue(legacy, "task")).toBe("capitals");
    expect(gridValue(legacy, "model")).toBe("beta");
    expect(gridValue({ ...legacy, task: "capitals_task" }, "task")).toBe("capitals_task");
  });

  it("names on a chip the scenario or condition its grid does not show, unless the axes already say it", () => {
    const axes = (rows: "scenario" | "condition" | "task" | "model", cols: "scenario" | "condition" | "task" | "model") => gridAxes("mae", { rows, cols });
    const sample = { scenario: "release_team", condition: "l1", task: "release_team", facets: { task: "release_team", model: "mockllm/alpha" } };
    expect(chipNames(sample, axes("scenario", "model"))).toEqual(["l1"]);
    expect(chipNames(sample, axes("task", "model"))).toEqual(["l1"]);
    expect(chipNames(sample, axes("condition", "model"))).toEqual(["release_team"]);
    expect(chipNames(sample, axes("scenario", "condition"))).toEqual([]);
    // an Inspect sample's condition is its model's short name: the model column says it already
    expect(chipNames({ ...sample, condition: "alpha" }, axes("task", "model"))).toEqual([]);
    expect(chipNames({ ...sample, scenario: "other" }, axes("task", "model"))).toEqual(["other", "l1"]);
  });
});

describe("agent picker views", () => {
  it("lists the chat, Orbit's channel posts and each agent, marking the answer", () => {
    const views = transcriptViews({
      adapters: [{ name: "orbit", version: "1" }],
      agents: [agent("pm", { is_answer: true }), agent("coder", { status: "complete" })],
    });
    expect(views.map((v) => [v.id, v.kind, v.agent, v.answer, v.status])).toEqual([
      ["chat", "chat", null, false, null],
      ["channel", "channel", null, false, null],
      ["agent:pm", "agent", "pm", true, null],
      ["agent:coder", "agent", "coder", false, "complete"],
    ]);
    expect(views.slice(0, 2).map((v) => v.label)).toEqual(["Model chat", "Channel posts"]);
  });

  it("keeps the plain chat/channel switch on a sample parsed before adapters, whatever its roster", () => {
    // v1's Orbit roster, no adapters and no facets: parsed before 0006 and not reindexed
    const legacy = { adapters: undefined, facets: undefined, agents: [agent("pm", { role: "pm" }), agent("coder", { role: "coder" }), agent("reviewer", { role: "reviewer" })] };
    expect(isLegacy(legacy)).toBe(true);
    expect(transcriptViews(legacy)).toEqual([]);
    expect(transcriptViews({ ...legacy, adapters: [], facets: {} })).toEqual([]);
    // the same roster once reindexed (Orbit read it) gets the picker
    expect(transcriptViews({ ...legacy, adapters: [{ name: "orbit", version: "1" }], facets: { task: "release_team" } }).length).toBe(5);
  });

  it("leaves channel posts out where Orbit did not read the sample", () => {
    const views = transcriptViews({ adapters: [{ name: "inspect_swarm", version: "1" }], agents: [agent("a"), agent("b")], facets: { task: "swarm_quiz" } });
    expect(views.map((v) => v.id)).toEqual(["chat", "agent:a", "agent:b"]);
    expect(hasChannelPosts({ adapters: [{ name: "orbit_audit", version: "1" }], facets: { task: "t" } })).toBe(true);
    // a plain Inspect sample has a task facet and no adapters: no channel posts, no auditor
    const plain = { adapters: [], facets: { task: "arithmetic", model: "mockllm/alpha" } };
    expect(isLegacy(plain)).toBe(false);
    expect(hasChannelPosts(plain)).toBe(false);
    expect(isAudited(plain)).toBe(false);
    // a sample parsed before adapters existed (summary facets come back null) may have both
    const legacy = { adapters: [], facets: { task: null, model: null } };
    expect(isLegacy(legacy)).toBe(true);
    expect(isLegacy({ adapters: undefined, facets: undefined })).toBe(true);
    expect(hasChannelPosts(legacy)).toBe(true);
    expect(isAudited(legacy)).toBe(true);
    // only orbit_audit has auditor ops to show
    expect(isAudited({ adapters: [{ name: "inspect_swarm", version: "1" }], facets: { task: "t" } })).toBe(false);
    expect(isAudited({ adapters: [{ name: "orbit", version: "1" }], facets: { task: "t" } })).toBe(false);
    expect(isAudited({ adapters: [{ name: "orbit_audit", version: "1" }], facets: { task: "t" } })).toBe(true);
  });

  it("has no picker for one agent or none", () => {
    expect(transcriptViews({ adapters: [], agents: [agent("solo")] })).toEqual([]);
    expect(transcriptViews({ adapters: [], agents: [] })).toEqual([]);
  });

  it("finds the view a URL asks for", () => {
    const views = transcriptViews({ adapters: [{ name: "orbit", version: "1" }], facets: { task: "t" }, agents: [agent("a"), agent("b")] });
    expect(pickView(views, "agent", "b")?.id).toBe("agent:b");
    expect(pickView(views, "agent", "ghost")).toBeNull();
    expect(pickView(views, "channel", null)?.id).toBe("channel");
    expect(pickView(views, "chat", "a")?.id).toBe("chat");
    expect(pickView(views, null, null)).toBeNull();
  });
});

describe("limits and metrics", () => {
  it("says which limit stopped a sample", () => {
    expect(limitLabel({ type: "token", limit: 3000, used: 3210 })).toBe("token limit: 3,210 of 3,000 tokens");
    expect(limitLabel({ type: "cost", limit: 0.5, used: 0.52 })).toBe("cost limit: $0.52 of $0.50");
    expect(limitLabel({ type: "time", limit: 60, used: null })).toBe("time limit: 60 s");
    expect(limitLabel({ type: "operator", limit: null, used: null })).toBe("operator limit");
    expect(limitLabel({ type: "custom", limit: 7, used: 8 })).toBe("custom limit: 8 of 7");
  });

  it("reads an agent's status at a glance", () => {
    expect(["submitted", "completed", "complete", "answer"].map(statusTone)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(["errored", "error", "failed"].map(statusTone)).toEqual(["bad", "bad", "bad"]);
    expect(["stopped", "cancelled", "unsubmitted"].map(statusTone)).toEqual(["idle", "idle", "idle"]);
    expect(["member_limit:token", "rolled_back", "running"].map(statusTone)).toEqual(["warn", "warn", "warn"]);
  });

  it("formats metrics by name", () => {
    expect(formatMetric("swarm.cost", 0.01234)).toBe("$0.0123");
    expect(formatMetric("swarm.total_cost", 12.5)).toBe("$12.50");
    expect(formatMetric("swarm.running_time", 3.14159)).toBe("3.14 s");
    expect(formatMetric("swarm.running_time", 1234.5)).toBe("1,235 s");
    expect(formatMetric("swarm.tokens", 12345)).toBe("12,345");
    expect(formatMetric("swarm.wall_clock", 0.4986)).toBe("0.50 s");
    expect(formatMetric("score", 0.5)).toBe("0.500");
    expect(formatMetric("x", Number.NaN)).toBe("–");
  });

  it("groups metrics by their prefix", () => {
    expect(metricGroups({ "swarm.tokens": 900, "swarm.cost": 0.02, "orbit_audit.branches": 3, plain: 1 })).toEqual([
      ["orbit_audit", [["branches", "3"]]],
      ["", [["plain", "1"]]],
      [
        "swarm",
        [
          ["cost", "$0.0200"],
          ["tokens", "900"],
        ],
      ],
    ]);
    expect(metricGroups(undefined)).toEqual([]);
    expect(metricGroups({ bad: "x" as unknown as number })).toEqual([]);
  });
});
