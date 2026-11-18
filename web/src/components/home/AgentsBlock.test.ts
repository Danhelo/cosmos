import { describe, expect, it } from "vitest";
import type { AgentActivity, ProjectAgent, ProjectHome } from "../../api";
import { mockRequest } from "../../mock/server";
import { agentLine, homeAgents } from "./AgentsBlock";

const NOW = new Date("2026-11-12T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const THREAD = { target_type: "run" as const, target_id: "k7q2m4xa", url: "/runs/k7q2m4xa?panel=threads", label: "nightly mock" };

function agent(over: Partial<ProjectAgent> = {}): ProjectAgent {
  return {
    handle: "vera",
    project: "p",
    display_name: "Vera",
    description: "",
    avatar_url: null,
    runner: "bridge",
    model_label: "",
    owner: { login: "danhelo", name: null, avatar_url: null },
    status: "online",
    last_seen_at: null,
    created_at: ago(100),
    disabled_at: null,
    disabled_by: null,
    can_enable: false,
    settings: { max_pending: 3, max_steps: 8, max_output_tokens: 2000, daily_replies: 50, daily_tokens: 2_000_000, template: null, who_can_mention: "project" },
    webhook: false,
    webhook_secret_set: false,
    key: null,
    usage_today: { replies: 0, input_tokens: 0, output_tokens: 0 },
    open_mentions: 0,
    is_owner: false,
    can_edit: false,
    can_mention: true,
    ...over,
  };
}

const named = (handle: string, display_name: string, activity: AgentActivity) => agent({ handle, display_name, activity });

describe("homeAgents", () => {
  it("lists switched-on agents in activity order, then by name, at most three", () => {
    const all = [named("k", "Kit", "needs_key"), named("b", "Buzz", "away"), named("t", "Triage", "ready"), named("a", "Atlas", "ready"), named("v", "Vera", "working")];
    expect(homeAgents(all).map((a) => a.handle)).toEqual(["v", "a", "t"]);
    expect(homeAgents(all.filter((a) => a.activity !== "ready")).map((a) => a.handle)).toEqual(["v", "b", "k"]);
  });

  it("leaves out agents switched off, also from a server without activity", () => {
    expect(homeAgents([named("o", "Off", "off"), agent({ handle: "d", activity: undefined, status: "disabled" }), agent({ handle: "x", activity: undefined, disabled_at: ago(1) })])).toEqual([]);
    expect(homeAgents([agent({ handle: "r", activity: undefined, status: "online" })]).map((a) => a.handle)).toEqual(["r"]);
  });
});

describe("agentLine", () => {
  const step = { key: "s1", idx: 0, kind: "read" as const, source: "runner" as const, label: "Read messages", target: { kind: "branch", label: "branch-2" }, status: "running" as const, started_at: ago(0.1), finished_at: null, input_tokens: null, output_tokens: null };
  const working = { mention_id: 4, private: false, thread: THREAD, step, since: ago(0.1) } as unknown as NonNullable<ProjectAgent["now"]>;

  it("says what a working agent is doing", () => {
    expect(agentLine(agent({ activity: "working", now: working }), NOW)).toBe("Read messages · branch-2");
    expect(agentLine(agent({ activity: "working", now: { ...working, private: true, thread: null, step: null } }), NOW)).toBe("working");
  });

  it("falls back to the last answer, then to when it was seen", () => {
    const answered = { comment_id: 9, at: ago(5), thread: THREAD };
    expect(agentLine(agent({ activity: "ready", last_answer: answered }), NOW)).toBe("answered on nightly mock · 5h ago");
    expect(agentLine(agent({ activity: "away", last_answer: null, last_seen_at: ago(5) }), NOW)).toBe("seen 5h ago");
    expect(agentLine(agent({ activity: "away", last_answer: null }), NOW)).toBe("never connected");
  });

  it("never shows a step for an agent that is not working", () => {
    expect(agentLine(agent({ activity: "ready", now: working, last_answer: null, last_seen_at: ago(2) }), NOW)).toBe("seen 2h ago");
  });
});

describe("Home's mock", () => {
  it("has the write-up door's flag from spec 16's mock", async () => {
    expect((await mockRequest<ProjectHome>("GET", "/api/projects/ma-auto-evals/home")).study?.has_writeup).toBe(true);
    expect((await mockRequest<ProjectHome>("GET", "/api/projects/red-team/home")).study?.has_writeup).toBe(false);
  });

  it("lists agents in each activity, one working", async () => {
    const { items } = await mockRequest<{ items: ProjectAgent[] }>("GET", "/api/projects/ma-auto-evals/agents");
    expect(homeAgents(items).map((a) => a.activity)[0]).toBe("working");
  });
});
