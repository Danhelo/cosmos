import { describe, expect, it } from "vitest";
import type { AuditorTurn, Intervention, Message } from "../api";
import { collapseQuiet, interleave, isQuietTurn, messageForRevision, parseMessageHash } from "./revisions";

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
  it("treats empty said with no ops or refusals as quiet", () => {
    expect(isQuietTurn(turn(1, 1))).toBe(true);
    expect(isQuietTurn({ ...turn(1, 1), data: { ops: [], refused: [] } })).toBe(true);
    expect(isQuietTurn({ ...turn(1, 1), data: { ops: [{ op: "halt" }], refused: [] } })).toBe(false);
    expect(isQuietTurn({ ...turn(1, 1), data: { refused: ["edit_generation"] } })).toBe(false);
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
