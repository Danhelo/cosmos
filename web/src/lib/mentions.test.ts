import { describe, expect, it } from "vitest";
import type { MentionRef, MentionState, Mentionable } from "../api";
import { applyMention, filterMentionables, mentionQuery, segments, stateLine, waitingOnAgents } from "./mentions";

const agent = (handle: string, name = handle): Mentionable => ({
  kind: "agent",
  handle,
  name,
  avatar_url: null,
  model_label: "gpt-5",
  owner: "ada",
  runner: "bridge",
  status: "online",
  description: "",
});
const user = (handle: string, name: string | null = null): Mentionable => ({ kind: "user", handle, name, avatar_url: null });

const state = (status: MentionState["status"], fields: Partial<MentionState> = {}): MentionState => ({
  id: 1,
  handle: "vera",
  display_name: "Vera",
  status,
  progress: null,
  progress_at: null,
  note: null,
  answer_id: null,
  created_at: "2026-10-30T10:00:00Z",
  ...fields,
});

describe("mentionQuery", () => {
  it("finds the handle typed at the caret", () => {
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("hi @ve", 6)).toEqual({ start: 3, query: "ve" });
    expect(mentionQuery("hi @vera-2 there", 10)).toEqual({ start: 3, query: "vera-2" });
    expect(mentionQuery("line one\n@tri", 13)).toEqual({ start: 9, query: "tri" });
    expect(mentionQuery("(@tri", 5)).toEqual({ start: 1, query: "tri" });
  });

  it("only from the caret back to the @", () => {
    expect(mentionQuery("@vera and more", 3)).toEqual({ start: 0, query: "ve" });
    expect(mentionQuery("@vera and more", 8)).toBeNull();
  });

  it("ignores an @ glued to a word, an e-mail address or a path", () => {
    expect(mentionQuery("ada@example", 11)).toBeNull();
    expect(mentionQuery("see ./@scope", 12)).toBeNull();
    expect(mentionQuery("@@vera", 6)).toBeNull();
    expect(mentionQuery("no at sign", 5)).toBeNull();
  });

  it("refuses what cannot be a handle", () => {
    expect(mentionQuery("@-x", 3)).toBeNull();
    expect(mentionQuery(`@${"a".repeat(40)}`, 41)).toBeNull();
  });
});

describe("applyMention", () => {
  it("replaces the query with the handle and a space", () => {
    const at = mentionQuery("hi @ve", 6)!;
    expect(applyMention("hi @ve", at, "vera")).toEqual({ text: "hi @vera ", caret: 9 });
  });

  it("keeps the text after it, without doubling a space", () => {
    const at = mentionQuery("hi @ve what now", 6)!;
    expect(applyMention("hi @ve what now", at, "vera")).toEqual({ text: "hi @vera what now", caret: 9 });
    const glued = mentionQuery("@tr,", 3)!;
    expect(applyMention("@tr,", glued, "triage")).toEqual({ text: "@triage ,", caret: 8 });
  });
});

describe("filterMentionables", () => {
  const items = [agent("triage", "Triage"), agent("vera", "Vera"), user("ada", "Ada Lovelace"), user("travis")];

  it("offers everyone for an empty query, up to the limit", () => {
    expect(filterMentionables(items, "")).toHaveLength(4);
    expect(filterMentionables(items, "", 2).map((i) => i.handle)).toEqual(["triage", "vera"]);
  });

  it("puts handles that start with the query before other matches", () => {
    expect(filterMentionables(items, "tr").map((i) => i.handle)).toEqual(["triage", "travis"]);
    expect(filterMentionables(items, "A").map((i) => i.handle)).toEqual(["ada", "triage", "vera", "travis"]);
  });

  it("matches names too, ignoring case", () => {
    expect(filterMentionables(items, "love").map((i) => i.handle)).toEqual(["ada"]);
    expect(filterMentionables(items, "zzz")).toEqual([]);
  });
});

describe("segments", () => {
  const ref = (handle: string, start: number, end: number, kind: MentionRef["kind"] = "agent"): MentionRef => ({ kind, id: 1, handle, start, end });

  it("cuts the body into text and mentions", () => {
    expect(segments("@vera look at this, @ada", [ref("vera", 0, 5), ref("ada", 20, 24, "user")])).toEqual([
      { text: "@vera", mention: ref("vera", 0, 5) },
      { text: " look at this, " },
      { text: "@ada", mention: ref("ada", 20, 24, "user") },
    ]);
  });

  it("counts code points, as the server does", () => {
    // "🙂" is one code point and two UTF-16 units
    const body = "🙂 @vera ok";
    expect(segments(body, [ref("vera", 2, 7)])).toEqual([{ text: "🙂 " }, { text: "@vera", mention: ref("vera", 2, 7) }, { text: " ok" }]);
  });

  it("keeps ranges that no longer hold the handle as text", () => {
    expect(segments("hello there", [ref("vera", 0, 5)])).toEqual([{ text: "hello there" }]);
    expect(segments("@vera", [ref("vera", 0, 9)])).toEqual([{ text: "@vera" }]);
    expect(segments("@vera @vera", [ref("vera", 0, 5), ref("vera", 2, 7)])).toEqual([{ text: "@vera", mention: ref("vera", 0, 5) }, { text: " @vera" }]);
  });

  it("returns the body alone without mentions", () => {
    expect(segments("<b>plain</b>", undefined)).toEqual([{ text: "<b>plain</b>" }]);
    expect(segments("", [])).toEqual([]);
  });
});

describe("stateLine", () => {
  it("says what the agent is doing", () => {
    expect(stateLine(state("pending"))).toEqual({ text: "waiting for @vera", tone: "busy" });
    expect(stateLine(state("delivered"))).toEqual({ text: "@vera is reading the thread", tone: "busy" });
    expect(stateLine(state("working"))).toEqual({ text: "@vera is working on it", tone: "busy" });
    expect(stateLine(state("working", { progress: "Calling get_run" }))).toEqual({ text: "@vera: Calling get_run", tone: "busy" });
  });

  it("and how it ended", () => {
    expect(stateLine(state("answered"))).toEqual({ text: "@vera answered", tone: "done" });
    expect(stateLine(state("acked"))).toEqual({ text: "@vera had nothing to add", tone: "muted" });
    expect(stateLine(state("acked", { note: "a duplicate" }))).toEqual({ text: "@vera closed it: a duplicate", tone: "muted" });
    expect(stateLine(state("failed", { note: "daily budget reached" }))).toEqual({ text: "@vera couldn't answer: daily budget reached", tone: "warn" });
    expect(stateLine(state("failed"))).toEqual({ text: "@vera couldn't answer", tone: "warn" });
  });

  it("explains an expired mention", () => {
    expect(stateLine(state("expired"))).toEqual({ text: "@vera didn't answer", tone: "warn" });
    expect(stateLine(state("expired", { note: "no answer within 24 hours" }))).toEqual({ text: "@vera didn't answer within 24 hours", tone: "warn" });
    expect(stateLine(state("expired", { note: "not woken: @vera has 5 open mentions, its limit" }))).toEqual({
      text: "@vera was not woken: @vera has 5 open mentions, its limit",
      tone: "warn",
    });
    expect(stateLine(state("expired", { note: "@vera was disabled" }))).toEqual({ text: "@vera was disabled", tone: "warn" });
    expect(stateLine(state("expired", { note: "not answered: the comment was deleted" }))).toEqual({ text: "@vera didn't answer: the comment was deleted", tone: "warn" });
    expect(stateLine(state("expired", { note: "its owner left the project" }))).toEqual({ text: "@vera didn't answer: its owner left the project", tone: "warn" });
  });
});

describe("waitingOnAgents", () => {
  it("is true while a mention is open", () => {
    expect(waitingOnAgents([])).toBe(false);
    expect(waitingOnAgents([{}, { mention_states: [] }])).toBe(false);
    expect(waitingOnAgents([{ mention_states: [state("answered"), state("failed")] }])).toBe(false);
    expect(waitingOnAgents([{ mention_states: [state("answered")] }, { mention_states: [state("working")] }])).toBe(true);
    expect(waitingOnAgents([{ mention_states: [state("pending")] }])).toBe(true);
  });
});
