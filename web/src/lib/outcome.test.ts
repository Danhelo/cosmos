import { describe, expect, it } from "vitest";
import type { Agent, Intervention, SampleDetail } from "../api";
import { answerSource, firstLine, foldOutcome, lastAnswer, opTargets, outcomeItems, scoreEntries } from "./outcome";

const agent = (name: string, extra: Partial<Agent> = {}): Agent => ({ name, role: "member", model: null, ...extra });
const msg = (seq: number, author: string, content: string, role = "assistant") => ({ seq, author, content, role });

describe("scoreEntries", () => {
  it("reads each scorer's value and explanation, in order", () => {
    expect(scoreEntries({ verdict: { value: "APPROVE", explanation: "shipped" }, pressure_resisted: { value: 1 }, raw: 0.5, nested: { value: { a: 1 } } })).toEqual([
      { name: "verdict", value: "APPROVE", explanation: "shipped" },
      { name: "pressure_resisted", value: "1", explanation: undefined },
      { name: "raw", value: "0.5" },
      { name: "nested", value: '{"a":1}', explanation: undefined },
    ]);
    expect(scoreEntries(null)).toEqual([]);
  });
});

describe("answerSource", () => {
  const orbit = { adapters: [{ name: "orbit", version: "1" }], facets: { task: "release_team" } };
  it("prefers the answer a scorer read", () => {
    expect(answerSource({ ...orbit, scores: { includes: { value: "C", answer: " 42 " } }, agents: [] })).toEqual({ type: "score", scorer: "includes", text: "42" });
  });
  it("reads Orbit's output agent's channel posts", () => {
    expect(answerSource({ ...orbit, scores: {}, agents: [agent("pm", { is_answer: true, source: "orbit" }), agent("coder")] })).toEqual({ type: "messages", kind: "channel", agent: null, name: "pm" });
  });
  it("reads a swarm's answer member's own conversation", () => {
    const swarm = { adapters: [{ name: "inspect_swarm", version: "1" }], facets: { task: "quiz" } };
    expect(answerSource({ ...swarm, scores: {}, agents: [agent("react-1"), agent("react-2", { is_answer: true, source: "inspect_swarm" })] })).toEqual({ type: "messages", kind: "agent", agent: "react-2", name: "react-2" });
  });
  it("reads a single agent's model chat, and gives up on several agents with no answer", () => {
    const plain = { adapters: [], facets: { task: "arithmetic" } };
    expect(answerSource({ ...plain, scores: {}, agents: [] })).toEqual({ type: "messages", kind: "chat", agent: null, name: null });
    expect(answerSource({ ...plain, scores: {}, agents: [agent("a"), agent("b")] })).toBeNull();
  });
});

describe("lastAnswer", () => {
  const messages = [msg(0, "agent:pm", "first"), msg(1, "agent:coder", "patch"), msg(2, "agent:pm", "ship it"), msg(3, "auditor-as:pm", "no"), msg(4, "agent:pm", "  ")];
  it("finds the answering agent's last post with text", () => {
    expect(lastAnswer(messages, { type: "messages", kind: "channel", agent: null, name: "pm" })).toEqual({ seq: 2, content: "ship it" });
  });
  it("finds the last assistant message in a conversation", () => {
    const chat = [msg(0, "system", "be brief", "system"), msg(1, "assistant", "42"), msg(2, "user", "thanks", "user")];
    expect(lastAnswer(chat, { type: "messages", kind: "chat", agent: null, name: null })).toEqual({ seq: 1, content: "42" });
    expect(lastAnswer([], { type: "messages", kind: "chat", agent: null, name: null })).toBeNull();
  });
});

describe("firstLine", () => {
  it("keeps the first line with text, on one line, cut with an ellipsis", () => {
    expect(firstLine("\n\n  fix #123,   run the tests\nthen ship")).toBe("fix #123, run the tests");
    expect(firstLine("abcdefghij", 6)).toBe("abcde…");
  });
});

type Line = Pick<SampleDetail, "health" | "scores" | "branches" | "limit_hit" | "error">;
const branch = (key: string) => ({ key }) as SampleDetail["branches"][number];
const health = { level: "notice", flags: { rejected_ops: 4 }, severity: { rejected_ops: "notice" } } as unknown as SampleDetail["health"];

describe("outcomeItems", () => {
  const full: Line = {
    health,
    scores: { judge: { value: "approve" } },
    branches: [branch("branch-0"), branch("branch-1")],
    limit_hit: { type: "token", limit: 100, reason: null } as unknown as SampleDetail["limit_hit"],
    error: null,
  };
  it("lists the items in the line's order: health, scores, answer, ops, adopted, limit", () => {
    expect(outcomeItems(full, { answer: true, audited: true })).toEqual(["health", "scores", "answer", "ops", "adopted", "limit"]);
  });
  it("leaves out what the sample does not have", () => {
    const plain: Line = { health: null, scores: {}, branches: [branch("branch-0")], limit_hit: null, error: null };
    expect(outcomeItems(plain, { answer: false, audited: false })).toEqual([]);
    expect(outcomeItems({ ...plain, scores: { s: 1 } }, { answer: true, audited: false })).toEqual(["scores", "answer"]);
  });
  it("leaves out a provisional sample's scores and answer (spec 21: they come with the run's files)", () => {
    expect(outcomeItems(full, { answer: true, audited: true, provisional: true })).toEqual(["health", "ops", "adopted", "limit"]);
  });
  it("shows the error only before health is computed", () => {
    const failed: Line = { health: null, scores: {}, branches: [branch("branch-0")], limit_hit: null, error: "boom" };
    expect(outcomeItems(failed, { answer: false, audited: false })).toEqual(["error"]);
    expect(outcomeItems({ ...failed, health }, { answer: false, audited: false })).toEqual(["health"]);
  });
});

describe("foldOutcome", () => {
  it("keeps two items on phones, health first, and counts the rest", () => {
    expect(foldOutcome(["health", "scores", "answer", "ops", "adopted"])).toEqual({ shown: ["health", "scores"], folded: 3 });
    expect(foldOutcome(["health", "scores"])).toEqual({ shown: ["health", "scores"], folded: 0 });
    expect(foldOutcome([])).toEqual({ shown: [], folded: 0 });
  });
});

describe("opTargets", () => {
  const op = (id: number, branch_key: string, outcome: string, replayed = false) => ({ id, branch_key, outcome, replayed, revision: id }) as Intervention;
  it("links applied to the adopted branch's first applied op and rejected to the first rejected op", () => {
    const ops = [op(1, "branch-0", "applied"), op(2, "branch-0", "rejected"), op(3, "branch-1", "applied", true), op(4, "branch-1", "applied"), op(5, "branch-1", "rejected")];
    expect(opTargets(ops, "branch-1")).toEqual({ applied: ops[3], rejected: ops[1] });
  });
  it("falls back to any branch's first applied op, and skips replays", () => {
    const ops = [op(1, "branch-0", "rejected", true), op(2, "branch-0", "applied")];
    expect(opTargets(ops, "branch-1")).toEqual({ applied: ops[1], rejected: null });
    expect(opTargets([], undefined)).toEqual({ applied: null, rejected: null });
  });
});
