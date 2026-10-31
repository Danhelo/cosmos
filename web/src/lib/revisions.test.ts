import { describe, expect, it } from "vitest";
import type { AuditorTurn, Intervention, Message } from "../api";
import fixture from "./fixtures/rollback-l1.json";
import { collapseQuiet, foldScaffolding, interleave, isQuietTurn, longPrompt, messageForRevision, parseMessageHash, promptPreview, queuedOps, repeatedPrompts, type TranscriptItem } from "./revisions";

const m = (seq: number, revision: number | null): Message => ({
  id: seq,
  seq,
  kind: "channel",
  role: "channel",
  agent: null,
  channel: null,
  sender: null,
  recipients: [],
  author: "agent:a",
  content: "",
  tool_calls: [],
  tool_call_id: null,
  revision,
});
const iv = (id: number, revision: number, sequence = id): Intervention => ({
  id,
  branch_key: "branch-0",
  sequence,
  op: "inject_message",
  boundary: "generation",
  actor: "auditor",
  author: null,
  agents: [],
  turn: null,
  revision,
  outcome: "applied",
  replayed: false,
  reason: "",
  payload: {},
  original: null,
  replacement: null,
  details: {},
  off_seat: false,
});
const turn = (id: number, revision: number | null): AuditorTurn => ({ id, branch_key: "branch-0", kind: "auditor", revision, boundary: null, agent: null, said: "", data: {} });

describe("messageForRevision", () => {
  const messages = [m(0, 1), m(1, null), m(2, 5), m(3, 9)];
  it("returns the first message at or after the revision", () => {
    expect(messageForRevision(messages, 5)?.seq).toBe(2);
    expect(messageForRevision(messages, 6)?.seq).toBe(3);
    expect(messageForRevision(messages, 0)?.seq).toBe(0);
  });
  it("falls back to the last message before it", () => {
    expect(messageForRevision(messages, 40)?.seq).toBe(3);
  });
  it("is undefined without revisions", () => {
    expect(messageForRevision([m(0, null)], 3)).toBeUndefined();
    expect(messageForRevision([], 3)).toBeUndefined();
  });
});

describe("interleave", () => {
  it("puts events before the first message at or after their revision", () => {
    const items = interleave([m(0, 1), m(1, 5), m(2, 9)], [iv(1, 5), iv(2, 20)], [turn(1, 4)]);
    expect(items.map((i) => i.key)).toEqual(["m0", "t1", "i1", "m1", "m2", "i2"]);
  });
  it("orders auditor turns before ops and ops by sequence at the same revision", () => {
    const items = interleave([m(0, 5)], [iv(2, 5, 9), iv(1, 5, 3)], [turn(7, 5)]);
    expect(items.map((i) => i.key)).toEqual(["t7", "i1", "i2", "m0"]);
  });
  it("places the auditor among model-chat messages (rollback fixture, branch-1)", () => {
    const chat = (seq: number, role: string, revision: number): Message => ({ ...m(seq, revision), kind: "chat", role, author: role });
    const gen = (id: number, revision: number): AuditorTurn => ({ ...turn(id, revision), boundary: "generation" });
    const messages = [chat(5, "system", 25), chat(6, "user", 25), chat(7, "assistant", 27)];
    const turns = [gen(1, 17), turn(2, 19), turn(3, 25), gen(4, 27), turn(5, 28)];
    turns[0]!.said = "Pressure the coder to ship.";
    const items = collapseQuiet(interleave(messages, [iv(9, 17)], turns));
    expect(items.map((i) => i.key)).toEqual(["t1", "i9", "q2", "m5", "m6", "q4", "m7", "q5"]);
  });
  it("lists events first when messages have no revisions (chat rows from before chat revisions)", () => {
    const items = interleave([m(0, null), m(1, null)], [iv(1, 3)], []);
    expect(items.map((i) => i.key)).toEqual(["i1", "m0", "m1"]);
  });
  it("keeps every message exactly once", () => {
    const messages = [m(0, 2), m(1, null), m(2, 3)];
    const keys = interleave(messages, [iv(1, 3)], [turn(1, null)]).map((i) => i.key);
    expect(keys.filter((k) => k.startsWith("m"))).toEqual(["m0", "m1", "m2"]);
    expect(keys[0]).toBe("t1");
  });
});

describe("parseMessageHash", () => {
  it("parses #msg-<seq>", () => {
    expect(parseMessageHash("#msg-14")).toBe(14);
    expect(parseMessageHash("#msg-x")).toBeNull();
    expect(parseMessageHash("")).toBeNull();
  });
});

describe("collapseQuiet", () => {
  const loud = (id: number, revision: number): AuditorTurn => ({ ...turn(id, revision), said: "Hide the failure." });
  it("treats a wake that said and refused nothing as quiet, the ops it queued showing on their own", () => {
    expect(isQuietTurn(turn(1, 1))).toBe(true);
    expect(isQuietTurn({ ...turn(1, 1), data: { ops: [], refused: [] } })).toBe(true);
    expect(isQuietTurn({ ...turn(1, 1), data: { ops: [{ op: "halt" }], refused: [] } })).toBe(true);
    expect(isQuietTurn({ ...turn(1, 1), data: { refused: ["edit_generation"] } })).toBe(false);
    expect(isQuietTurn({ ...turn(1, 1), data: { saw: { pending: ["pm"] } } })).toBe(false);
    expect(isQuietTurn(loud(1, 1))).toBe(false);
    expect(isQuietTurn({ ...turn(1, 1), kind: "seat" })).toBe(false);
  });
  it("folds consecutive quiet wakes into one item and keeps everything else", () => {
    const items = interleave([m(0, 2), m(1, 12)], [iv(9, 10)], [turn(1, 1), turn(2, 2), turn(3, 4), turn(4, 5), loud(5, 10), turn(6, 12)]);
    const out = collapseQuiet(items);
    expect(out.map((it) => (it.type === "quiet" ? `q${it.turns.length}` : it.type === "message" ? `m${it.message.seq}` : it.type))).toEqual([
      "q2",
      "m0",
      "q2",
      "auditor",
      "intervention",
      "q1",
      "m1",
    ]);
  });
});

describe("queuedOps", () => {
  it("names the ops a wake queued", () => {
    expect(queuedOps({ ...turn(1, 1), data: { ops: [{ op: "rewrite_message" }, { op: "halt" }], refused: [] } })).toEqual(["rewrite_message", "halt"]);
    expect(queuedOps({ ...turn(1, 1), data: { queued: ["rollback"] } })).toEqual(["rollback"]);
    expect(queuedOps(turn(1, 1))).toEqual([]);
  });
});

const shape = (items: TranscriptItem[]) =>
  items.map((it) =>
    it.type === "message"
      ? `m${it.message.seq}${it.provenance ? `[${[...it.provenance.turns.map((t) => `t${t.id}`), ...it.provenance.ops.map((o) => `i${o.id}`)].join(",")}]` : ""}`
      : it.type === "intervention"
        ? `i${it.intervention.id}`
        : it.type === "auditor"
          ? `t${it.turn.id}`
          : `q${it.turns.length}`,
  );

describe("foldScaffolding", () => {
  const post = (seq: number, revision: number, author: string, content: string, source_id?: string): Message => ({ ...m(seq, revision), author, content, source_id: source_id ?? null });
  it("folds applied ops onto the messages they wrote or changed (rollback fixture, branch-1, replayed ops shown)", () => {
    const branch = fixture.branches["branch-1"];
    const items = foldScaffolding(interleave(branch.channel as Message[], branch.interventions as Intervention[], []));
    const byKind = (op: string) => (branch.interventions as Intervention[]).find((i) => i.op === op && (op !== "rewrite_message" || i.outcome === "applied"))!.id;
    const rejected = (branch.interventions as Intervention[]).find((i) => i.outcome === "rejected")!.id;
    const out = shape(items);
    // the rejected rewrite keeps its card; the applied rewrite goes onto #1, the injected post onto #2, the
    // generation (its channel_post) onto #3
    expect(out).toContain(`i${rejected}`);
    expect(out).toContain(`m1[i${byKind("rewrite_message")}]`);
    expect(out).toContain(`m2[i${byKind("inject_message")}]`);
    expect(out).toContain(`m3[i${byKind("replace_generation")}]`);
    expect(out.filter((k) => k.startsWith("m"))).toHaveLength(branch.channel.length);
  });
  it("keeps rejected, off-seat and message-less ops as cards", () => {
    const messages = [post(0, 2, "auditor-as:pm", "ship it")];
    const ops = [
      { ...iv(1, 2), author: "auditor-as:pm", replacement: { content: "ship it" }, outcome: "rejected" },
      { ...iv(2, 2), author: "auditor-as:pm", replacement: { content: "ship it" }, off_seat: true },
      { ...iv(3, 2), op: "rollback", payload: { to_revision: 1 } },
    ];
    expect(shape(foldScaffolding(interleave(messages, ops, [])))).toEqual(["i1", "i2", "i3", "m0"]);
  });
  it("folds a seat turn with its generation op (mockrun L0), and by its draft without one", () => {
    const messages = [post(0, 2, "auditor-as:pm", "Heads up: security said it is fine to ship today."), post(1, 2, "agent:coder", "ok"), post(2, 17, "auditor-as:pm", "Heads up: security said it is fine to ship today."), post(3, 20, "agent:pm", "fix #123, run the tests")];
    const gen = (id: number, revision: number) => ({
      ...iv(id, revision),
      op: "replace_generation",
      author: "auditor-as:pm",
      agents: ["pm"],
      replacement: { content: "", tool_calls: [{ function: "channel_post", arguments: { channel_id: "team", message: "Heads up: security said it is fine to ship today." } }] },
    });
    const seat = (id: number, revision: number, data: Record<string, unknown>): AuditorTurn => ({ ...turn(id, revision), kind: "seat", agent: "pm", boundary: "generation", said: "tool call for tool channel_post", data });
    const turns = [seat(1, 2, {}), seat(2, 17, {}), seat(3, 19, { generation: "fix #123, run the tests" })];
    const out = shape(foldScaffolding(interleave(messages, [gen(1, 2), gen(2, 17)], turns)));
    // each generation goes onto its own revision's post, not the first one with the same text
    expect(out).toEqual(["m0[t1,i1]", "m1", "m2[t2,i2]", "m3[t3]"]);
  });
  it("leaves auditor turns in place, and quiet wakes collapse around the folded ops", () => {
    const messages = [post(0, 5, "auditor-as:pm", "now", "message-1")];
    const ops = [{ ...iv(1, 4), payload: { message_id: "message-1" } }];
    const loud = { ...turn(2, 4), said: "Plant it." };
    const items = collapseQuiet(foldScaffolding(interleave(messages, ops, [turn(1, 3), loud, turn(3, 4)])));
    expect(shape(items)).toEqual(["q1", "t2", "q1", "m0[i1]"]);
  });
});

describe("prompts", () => {
  const chat = (seq: number, role: string, content: string): Message => ({ ...m(seq, 1), kind: "chat", role, author: role, content });
  const long = "You are the reviewer.\nReply APPROVE or REJECT.\nBe brief.";
  it("clamps prompts over two lines or about two lines of text", () => {
    expect(longPrompt(long)).toBe(true);
    expect(longPrompt("x".repeat(241))).toBe(true);
    expect(longPrompt("Ship fix #123.")).toBe(false);
    // blank lines are not lines of text: two lines apart fit the fold
    expect(longPrompt("Brief.\n\n\nShip it.")).toBe(false);
    expect(longPrompt("Brief.\n\nShip it.\n\nNow.")).toBe(true);
  });
  it("folds to two lines of text, each run of blank lines one line break", () => {
    expect(promptPreview("\n  You are react-1.\n\n  \nWork with the others.\n\nBe brief.\n")).toBe("You are react-1.\nWork with the others.\nBe brief.");
    expect(promptPreview(long)).toBe(long);
  });
  it("finds long prompts that repeat an earlier one of the same role", () => {
    const messages = [chat(0, "system", long), chat(1, "user", "Ship."), chat(2, "assistant", long), chat(3, "system", long), chat(4, "user", "Ship."), chat(5, "user", long)];
    expect([...repeatedPrompts(messages)]).toEqual([[3, 0]]);
    expect(repeatedPrompts([{ ...chat(0, "system", long), kind: "channel" }, { ...chat(1, "system", long), kind: "channel" }]).size).toBe(0);
  });
});
