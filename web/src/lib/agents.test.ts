import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mentionable, ProjectAgent, Step } from "../api";
import { activityLabel, answeredLine, compactCount, defaultAskAgent, handleProblem, highlightTotalsLine, inboxCurl, localPath, mcpConfig, mentionLimitText, nowLine, PRESETS, rememberAskAgent, runCommand, runnerLabel, runnerPhrase, satelliteState, seenLine, splitLogins, statusText, tokenLine, turnSatellite, turnWhere, waitLabel } from "./agents";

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

  it("is always a path of this app, whatever the URL holds", () => {
    // a router link takes "<scheme>:" and "//" as another site's address
    for (const url of ["x:javascript:alert(1)", "javascript:alert(1)", "data:text/html,hi", "mailto:a@b", "https://cosmos.example.org//evil.example/x", "https://cosmos.example.org/\\\\evil.example/x", "//evil.example/x", "http://["]) {
      const path = localPath(url);
      expect(path, url).toMatch(/^\/(?![/\\\\])/);
      expect(new URL(path, "https://cosmos.example.org").origin, url).toBe("https://cosmos.example.org");
    }
    expect(localPath("x:javascript:alert(1)")).toBe("/javascript:alert(1)");
    expect(localPath("https://cosmos.example.org//evil.example/x?a=1#b")).toBe("/evil.example/x?a=1#b");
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

describe("agents in threads (spec 15 §2.3, §2.6, §2.10)", () => {
  const NOW = new Date("2026-01-01T12:00:00Z");
  afterEach(() => vi.unstubAllGlobals());

  it("words an agent's activity", () => {
    expect(activityLabel({ activity: "working" })).toBe("working");
    expect(activityLabel({ activity: "ready" })).toBe("ready");
    expect(activityLabel({ activity: "away" })).toBe("away");
    expect(activityLabel({ activity: "needs_key" })).toBe("needs an API key");
    expect(activityLabel({ activity: "off" })).toBe("switched off");
    expect(activityLabel({})).toBe("away");
  });

  it("maps activity and mention status to the satellite", () => {
    expect(satelliteState("working")).toBe("working");
    expect(satelliteState("ready")).toBe("idle");
    for (const a of ["away", "needs_key", "off", null, undefined] as const) expect(satelliteState(a)).toBe("away");
    expect(turnSatellite("delivered")).toBe("working");
    expect(turnSatellite("working")).toBe("working");
    expect(turnSatellite("answered")).toBe("done");
    for (const s of ["pending", "stopped", "failed", "expired", "acked"] as const) expect(turnSatellite(s)).toBe("idle");
  });

  it("says where a turn's agent runs", () => {
    expect(turnWhere({ runner: "bridge", owner: "dan", model_label: "claude-sonnet" }, "Claude Code", "otto")).toBe("Claude Code on dan's machine");
    expect(turnWhere({ runner: "bridge", owner: "dan", model_label: "claude-sonnet" }, null, "dan")).toBe("claude-sonnet on your machine");
    expect(turnWhere({ runner: "hosted", owner: "dan", model_label: "claude-sonnet" }, "cosmos", "dan")).toBe("claude-sonnet · hosted");
    expect(turnWhere({ runner: "external", owner: "wl", model_label: "gpt" }, "Buzz", "dan")).toBe("Buzz · run by wl");
    expect(turnWhere({ runner: "external", owner: "wl", model_label: "gpt" }, null, "dan")).toBe("gpt · run by wl");
    // an agent deleted since runs nowhere
    expect(turnWhere({ runner: "bridge", owner: "dan", model_label: "claude-sonnet", deleted: true }, "Claude Code", "dan")).toBe("Claude Code · deleted");
    expect(turnWhere({ runner: "hosted", owner: "dan", model_label: "", deleted: true }, null, "dan")).toBe("deleted");
  });

  it("says who runs an agent, with 'your' for its owner", () => {
    expect(runnerPhrase("bridge", "dan", "otto")).toBe("Runs on dan's machine");
    expect(runnerPhrase("bridge", "dan", "dan")).toBe("Runs on your machine");
    expect(runnerPhrase("hosted", "dan", "otto")).toBe("Hosted here with dan's key");
    expect(runnerPhrase("hosted", "dan", "dan")).toBe("Hosted here with your key");
    expect(runnerPhrase("external", "wl", "dan")).toBe("Run by wl");
    expect(runnerPhrase("external", "wl", "wl")).toBe("Run by you");
  });

  it("says what an agent is doing now, never more than the viewer may see", () => {
    const step = { kind: "read", label: "Read messages", target: { type: "branch", label: "branch-2" } } as Step;
    const thread = { target_type: "run" as const, target_id: "x", url: "/runs/x", label: "this run" };
    expect(nowLine({ now: null })).toBeNull();
    expect(nowLine({ now: { mention_id: 1, private: false, thread, step, since: "" } })).toBe("Read messages · branch-2");
    expect(nowLine({ now: { mention_id: 1, private: false, thread, step: { ...step, kind: "tool", label: "Ran a query" }, since: "" } })).toBe("Ran a query");
    // a private ask, or a thread the viewer may not see (veiled)
    expect(nowLine({ now: { mention_id: 1, private: true, thread: null, step, since: "" } })).toBe("working");
    expect(nowLine({ now: { mention_id: 1, private: false, thread, step: null, since: "" } })).toBe("working");
  });

  it("says when an agent last answered and was seen", () => {
    expect(answeredLine({ last_answer: null }, NOW)).toBeNull();
    expect(answeredLine({ last_answer: { comment_id: 1, at: "2026-01-01T11:55:00Z", thread: { target_type: "run", target_id: "x", url: "", label: "release check" } } }, NOW)).toMatch(/^answered on release check · /);
    expect(seenLine({ last_seen_at: null }, NOW)).toBe("never connected");
    expect(seenLine({ last_seen_at: "2026-01-01T11:55:00Z" }, NOW)).toMatch(/^seen /);
  });

  it("picks the Ask tab's agent: the last asked, else the first ready or working by name, else the first on", () => {
    const a = (handle: string, activity: ProjectAgent["activity"], status: ProjectAgent["status"] = "online") => ({ handle, display_name: handle.toUpperCase(), status, activity });
    const agents = [a("zed", "ready"), a("bob", "away"), a("amy", "working"), a("off", "off"), a("dis", "ready", "disabled")];
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    expect(defaultAskAgent("p", agents)?.handle).toBe("amy");
    rememberAskAgent("p", "bob");
    expect(store.get("cosmos.ask.agent.p")).toBe("bob");
    expect(defaultAskAgent("p", agents)?.handle).toBe("bob");
    // a remembered agent that is switched off does not count
    rememberAskAgent("p", "dis");
    expect(defaultAskAgent("p", agents)?.handle).toBe("amy");
    expect(defaultAskAgent("p", [a("bob", "away"), a("al", "needs_key")])?.handle).toBe("al");
    expect(defaultAskAgent("p", [a("off", "off")])).toBeNull();
  });

  it("works without storage", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => rememberAskAgent("p", "x")).not.toThrow();
    expect(defaultAskAgent("p", [{ handle: "x", display_name: "", status: "online", activity: "ready" }])?.handle).toBe("x");
  });
});

describe("splitLogins", () => {
  it("reads logins as the server stores them", () => {
    expect(splitLogins(" @Octocat, wlanderson0\n octocat,,")).toEqual(["octocat", "wlanderson0"]);
    expect(splitLogins("")).toEqual([]);
  });
});

describe("mentionLimitText", () => {
  const agent = (who: "project" | "owner" | "listed", can: boolean): Extract<Mentionable, { kind: "agent" }> => ({
    kind: "agent",
    handle: "urania",
    name: "Urania",
    avatar_url: null,
    model_label: "",
    owner: "danhelo",
    runner: "external",
    status: "online",
    description: "",
    who_can_mention: who,
    can_mention: can,
  });

  it("says nothing of an agent anyone wakes", () => {
    expect(mentionLimitText(agent("project", true))).toBeNull();
  });

  it("tells someone it will not wake for them who it answers", () => {
    expect(mentionLimitText(agent("owner", false))).toBe("answers only danhelo");
    expect(mentionLimitText(agent("listed", false))).toBe("answers only people danhelo chose");
  });

  it("tells those it answers that it is limited", () => {
    expect(mentionLimitText(agent("owner", true))).toBe("answers only you");
    expect(mentionLimitText(agent("listed", true))).toBe("answers chosen people");
  });
});
