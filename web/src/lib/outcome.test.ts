import { describe, expect, it } from "vitest";
import type { Agent } from "../api";
import { answerSource, firstLine, lastAnswer, scoreEntries } from "./outcome";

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
