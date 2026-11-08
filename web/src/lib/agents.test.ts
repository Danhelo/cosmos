import { describe, expect, it } from "vitest";
import { compactCount, handleProblem, highlightTotalsLine, inboxCurl, localPath, mcpConfig, PRESETS, runCommand, runnerLabel, statusText, tokenLine, waitLabel } from "./agents";

const ORIGIN = "https://cosmos.example.org";

describe("runCommand", () => {
  it("names the agent, the server and the preset", () => {
    expect(runCommand(ORIGIN, "vera", "claude")).toBe("cosmos agent run --agent vera --url https://cosmos.example.org -- claude");
    expect(runCommand(ORIGIN, "vera", "codex")).toBe("cosmos agent run --agent vera --url https://cosmos.example.org -- codex");
    expect(runCommand(ORIGIN, "vera", "gemini")).toBe("cosmos agent run --agent vera --url https://cosmos.example.org -- gemini");
  });

  it("takes ACP agents and plain commands", () => {
    expect(runCommand(ORIGIN, "vera", "acp")).toBe("cosmos agent run --agent vera --url https://cosmos.example.org --acp -- my-acp-agent");
    expect(runCommand(ORIGIN, "vera", "exec")).toBe("cosmos agent run --agent vera --url https://cosmos.example.org --exec -- ./answer.sh");
  });

  it("adds the agent's template", () => {
    expect(runCommand(ORIGIN, "triage", "claude", "triage")).toBe("cosmos agent run --agent triage --url https://cosmos.example.org --template triage -- claude");
    expect(runCommand(ORIGIN, "triage", "claude", null)).not.toContain("--template");
  });

  it("has a preset for each CLI the spec names", () => {
    expect(PRESETS.map((p) => p.id)).toEqual(["claude", "codex", "gemini", "acp", "exec"]);
  });
});

describe("tokens and config", () => {
  it("puts the token in the variable the bridge reads", () => {
    expect(tokenLine()).toBe("export COSMOS_AGENT_TOKEN=<agent token>");
    expect(tokenLine("cosa_fake")).toBe("export COSMOS_AGENT_TOKEN=cosa_fake");
  });

  it("gives external agents the MCP server with a bearer header", () => {
    expect(JSON.parse(mcpConfig(ORIGIN))).toEqual({
      mcpServers: { cosmos: { type: "http", url: "https://cosmos.example.org/mcp", headers: { Authorization: "Bearer <agent token>" } } },
    });
    expect(mcpConfig(ORIGIN, "cosa_fake")).toContain('"Bearer cosa_fake"');
  });

  it("long-polls the inbox without printing the token", () => {
    expect(inboxCurl(ORIGIN)).toBe('curl -H "Authorization: Bearer $COSMOS_AGENT_TOKEN" "https://cosmos.example.org/api/agent/inbox?wait=30"');
  });
});

describe("labels", () => {
  it("names runners", () => {
    expect(runnerLabel("bridge")).toBe("On your machine");
    expect(runnerLabel("hosted")).toBe("Hosted by cosmos");
    expect(runnerLabel("external")).toBe("External");
  });

  it("says whether an agent can answer", () => {
    expect(statusText({ status: "disabled", runner: "hosted", key: null })).toBe("disabled");
    expect(statusText({ status: "offline", runner: "hosted", key: null })).toBe("needs an API key");
    const key = { provider: "anthropic" as const, model: "m", base_url: null, created_at: "", last_used_at: null };
    expect(statusText({ status: "online", runner: "hosted", key })).toBe("ready");
    expect(statusText({ status: "online", runner: "bridge", key: null })).toBe("online");
    expect(statusText({ status: "offline", runner: "external", key: null })).toBe("offline");
  });

  it("shortens counts", () => {
    expect(compactCount(0)).toBe("0");
    expect(compactCount(950)).toBe("950");
    expect(compactCount(1000)).toBe("1k");
    expect(compactCount(12_345)).toBe("12k");
    expect(compactCount(1_250)).toBe("1.3k");
    expect(compactCount(2_100_000)).toBe("2.1M");
    expect(compactCount(25_000_000)).toBe("25M");
  });
});

describe("handleProblem", () => {
  it("takes what the server takes", () => {
    expect(handleProblem("")).toBeNull();
    expect(handleProblem("vera")).toBeNull();
    expect(handleProblem("buzz-scout-2")).toBeNull();
    expect(handleProblem("v")).not.toBeNull();
    expect(handleProblem("Vera")).not.toBeNull();
    expect(handleProblem("-vera")).not.toBeNull();
    expect(handleProblem("vera_2")).not.toBeNull();
    expect(handleProblem("a".repeat(32))).not.toBeNull();
    expect(handleProblem("a".repeat(31))).toBeNull();
  });
});

describe("localPath", () => {
  it("keeps the path, query and fragment of a cosmos link", () => {
    expect(localPath("https://cosmos.example.org/samples/12?branch=branch-1#msg-4")).toBe("/samples/12?branch=branch-1#msg-4");
    expect(localPath("/runs/k7q2m4xa")).toBe("/runs/k7q2m4xa");
  });
});

describe("highlightTotalsLine", () => {
  it("prints the totals, and the median only once a confirm time is known", () => {
    expect(highlightTotalsLine({ confirmed: 81, not_right: 9, median_ms_to_confirm: 6000 })).toBe("confirmed 81 · not right 9 · median time to confirm 6 s");
    expect(highlightTotalsLine({ confirmed: 0, not_right: 2, median_ms_to_confirm: null })).toBe("confirmed 0 · not right 2");
  });

  it("says a wait in seconds, minutes, hours or days", () => {
    expect(waitLabel(400)).toBe("0 s");
    expect(waitLabel(59_400)).toBe("59 s");
    expect(waitLabel(252_000)).toBe("4 m 12 s");
    expect(waitLabel(120_000)).toBe("2 m");
    expect(waitLabel(7_500_000)).toBe("2 h 5 m");
    expect(waitLabel(3 * 86_400_000 + 4 * 3_600_000)).toBe("3 d 4 h");
  });
});
