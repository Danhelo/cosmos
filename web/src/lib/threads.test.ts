import { describe, expect, it } from "vitest";
import type { Comment, CommentAuthor, Me, Message, MentionState, Step, ThreadMark, ThreadSummary } from "../api";
import { anchorLabel, answerIds, authorName, canChangeComment, parseThreadKey, reduceRows, rowKey, rowState, sampleGroups, samplePlace, scopeQuery, shownState, threadKey, turnLine } from "./threads";

const person = (login: string): CommentAuthor => ({ kind: "user", login, avatar_url: null }) as CommentAuthor;
const agent = (handle: string, display_name = ""): CommentAuthor => ({ kind: "agent", handle, display_name, avatar_url: null, runner: "bridge", owner: "dan", model_label: "m" }) as CommentAuthor;

function row(target_type: ThreadSummary["target_type"], target_id: string, extra: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    target_type,
    target_id,
    url: "/runs/x",
    label: target_id,
    project: "p",
    run_slug: "x",
    sample_id: null,
    study_slug: null,
    anchor: null,
    status: "open",
    resolved_at: null,
    resolved_by: null,
    comments: 1,
    first: { id: 1, author: person("dan"), body: "hello", created_at: "2026-01-01T00:00:00Z" },
    last_at: "2026-01-01T00:00:00Z",
    participants: [person("dan")],
    live: [],
    mentions_me: false,
    block: null,
    ...extra,
  };
}

describe("thread keys", () => {
  it("round-trips ids that hold ':' and '#'", () => {
    for (const t of [
      { target_type: "range", target_id: "12:branch-1:3-9" },
      { target_type: "claim", target_id: "st4dy7ab:3" },
      { target_type: "block", target_id: "doc:a#b:c" },
      { target_type: "run", target_id: "k7q2m4xa" },
    ] as const) {
      expect(parseThreadKey(threadKey(t))).toEqual(t);
    }
  });

  it("names no thread for an unknown type, an empty id or no key", () => {
    expect(parseThreadKey("nope:1")).toBeNull();
    expect(parseThreadKey("run:")).toBeNull();
    expect(parseThreadKey(":x")).toBeNull();
    expect(parseThreadKey(null)).toBeNull();
    expect(parseThreadKey("")).toBeNull();
  });

  it("maps a page's scope to the threads query", () => {
    expect(scopeQuery({ project: "p" })).toEqual({ project: "p" });
    expect(scopeQuery({ run: "r" })).toEqual({ run: "r" });
    expect(scopeQuery({ sample: 4 })).toEqual({ sample: 4 });
    expect(scopeQuery({ study: "s" })).toEqual({ study: "s" });
  });

  it("splits a sample target id", () => {
    expect(samplePlace({ target_type: "sample", target_id: "12" })).toEqual({ sample: 12, branch: null, from: null, to: null });
    expect(samplePlace({ target_type: "branch", target_id: "12:branch-1" })).toEqual({ sample: 12, branch: "branch-1", from: null, to: null });
    expect(samplePlace({ target_type: "message", target_id: "12:branch-1:16" })).toEqual({ sample: 12, branch: "branch-1", from: 16, to: 16 });
    expect(samplePlace({ target_type: "range", target_id: "12:branch-1:12-18" })).toEqual({ sample: 12, branch: "branch-1", from: 12, to: 18 });
    expect(samplePlace({ target_type: "run", target_id: "x" })).toBeNull();
  });
});

describe("anchorLabel (§2.9)", () => {
  const messages = new Map<number, Message>([[16, { seq: 16, author: "reviewer" } as Message]]);
  const transcript = { messages, kind: "chat" as const, loaded: true, transcriptSize: 40 };

  it("names the page's own run and sample", () => {
    expect(anchorLabel({ target_type: "run", target_id: "x", label: "release check" }, { scope: { run: "x" } })).toBe("this run");
    expect(anchorLabel({ target_type: "run", target_id: "x", label: "release check" }, { scope: { project: "p" } })).toBe("release check");
    expect(anchorLabel({ target_type: "sample", target_id: "12", label: "a / b / epoch 1" }, { scope: { sample: 12 } })).toBe("this sample");
    expect(anchorLabel({ target_type: "sample", target_id: "12", label: "a / b / epoch 1" })).toBe("a / b / epoch 1");
  });

  it("labels branches, messages and ranges", () => {
    expect(anchorLabel({ target_type: "branch", target_id: "12:branch-1" })).toBe("branch-1");
    expect(anchorLabel({ target_type: "message", target_id: "12:branch-1:16" }, { transcript })).toBe("#16 · reviewer");
    expect(anchorLabel({ target_type: "message", target_id: "12:branch-1:16", anchor: { sample: 12, branch: "branch-1", seq: 16, seq_to: null, author: "auditor", revision: 1 } })).toBe("#16 · auditor");
    expect(anchorLabel({ target_type: "message", target_id: "12:branch-1:16" })).toBe("#16");
    expect(anchorLabel({ target_type: "range", target_id: "12:branch-1:12-18" })).toBe("#12–18");
  });

  it("adds where the message is when another view is shown", () => {
    expect(anchorLabel({ target_type: "message", target_id: "12:branch-1:7" }, { transcript })).toBe("#7 in channel posts");
    expect(anchorLabel({ target_type: "range", target_id: "12:branch-1:3-5" }, { transcript })).toBe("#3–5 in channel posts");
  });

  it("labels studies, claims and asks", () => {
    expect(anchorLabel({ target_type: "study", target_id: "s", label: "study Board workaround" })).toBe("Board workaround");
    expect(anchorLabel({ target_type: "claim", target_id: "s:3" })).toBe("claim 3");
    expect(anchorLabel({ target_type: "ask", target_id: "9" })).toBe("Private question");
    expect(anchorLabel({ target_type: "block", target_id: "d:k", label: "Report · table" })).toBe("Report · table");
  });
});

describe("rowState (§2.2)", () => {
  it("puts an answering agent first", () => {
    const t = row("run", "x", { live: [{ mention_id: 1, handle: "vera", display_name: "Vera", status: "working" }], mentions_me: true });
    expect(rowState(t, true)).toEqual({ text: "Vera is answering", tone: "live" });
  });

  it("then a mention of the viewer, an agent's answer, a draft and the replies", () => {
    expect(rowState(row("run", "x", { mentions_me: true }), true)).toEqual({ text: "mentions you", tone: "accent", at: "2026-01-01T00:00:00Z" });
    expect(rowState(row("run", "x", { participants: [agent("vera", "Vera"), person("dan")] }), true)).toMatchObject({ text: "Vera answered", tone: "muted" });
    expect(rowState(row("run", "x"), true)).toEqual({ text: "Draft", tone: "muted" });
    expect(rowState(row("run", "x", { comments: 2 }), false)).toEqual({ text: "1 reply", tone: "muted" });
    expect(rowState(row("run", "x", { comments: 5 }), false)).toEqual({ text: "4 replies", tone: "muted" });
    expect(rowState(row("run", "x"), false)).toBeNull();
  });

  it("ignores a finished mention", () => {
    expect(rowState(row("run", "x", { live: [{ mention_id: 1, handle: "vera", display_name: "", status: "answered" }] }), false)).toBeNull();
  });
});

describe("turnLine (§2.6)", () => {
  const base = { handle: "vera", note: null, progress: null } as Pick<MentionState, "status" | "handle" | "note" | "progress">;
  const step = (extra: Partial<Step>): Step => ({ key: "a", idx: 1, kind: "read", source: "cosmos", label: "Read messages", target: { type: "branch", label: "branch-2" }, status: "running", started_at: "", finished_at: null, input_tokens: null, output_tokens: null, ...extra });

  it("covers every status", () => {
    expect(turnLine({ ...base, status: "pending" })).toEqual({ text: "Waiting for @vera" });
    expect(turnLine({ ...base, status: "delivered" })).toEqual({ text: "Delivered to @vera" });
    expect(turnLine({ ...base, status: "working" })).toEqual({ text: "Working" });
    expect(turnLine({ ...base, status: "working", step: step({}) })).toEqual({ text: "Read messages · branch-2" });
    expect(turnLine({ ...base, status: "working", step: step({ kind: "tool", label: "Looked up the diff" }) })).toEqual({ text: "Looked up the diff" });
    expect(turnLine({ ...base, status: "stopped", stopped_by: { login: "dan" } })).toEqual({ text: "Stopped by dan" });
    expect(turnLine({ ...base, status: "failed", note: "rate limited" })).toEqual({ text: "Couldn't answer", muted: "rate limited" });
    expect(turnLine({ ...base, status: "failed" })).toEqual({ text: "Couldn't answer" });
    expect(turnLine({ ...base, status: "expired", note: "no answer within 24 hours" })).toEqual({ text: "No answer within 24 hours" });
    expect(turnLine({ ...base, status: "acked", note: "nothing to add" })).toEqual({ text: "Closed without an answer", muted: "nothing to add" });
    expect(turnLine({ ...base, status: "acked" })).toEqual({ text: "Closed without an answer" });
    expect(turnLine({ ...base, status: "answered" })).toBeNull();
  });

  it("names the guard that kept an agent from being woken", () => {
    expect(turnLine({ ...base, status: "expired", note: "not woken: chain limit reached" })).toEqual({ text: "Not woken · chain limit" });
    expect(turnLine({ ...base, status: "expired", note: "not woken: 5 open mentions" })).toEqual({ text: "Not woken · 5 open mentions" });
    expect(turnLine({ ...base, status: "expired", note: "not woken: agent was disabled" })).toEqual({ text: "Not woken · switched off" });
    expect(turnLine({ ...base, status: "expired", note: "not woken: run deleted" })).toEqual({ text: "Not woken · run deleted" });
    expect(turnLine({ ...base, status: "expired", note: "@vera was deleted" })).toEqual({ text: "Not woken · deleted" });
    expect(turnLine({ ...base, status: "expired", note: "not woken: comment was deleted" })).toEqual({ text: "Not woken · comment deleted" });
  });
});

describe("canChangeComment", () => {
  const me = (login: string, role: "viewer" | "admin", site_admin = false) => ({ login, site_admin, projects: [{ slug: "p", name: "P", role }] }) as unknown as Me;

  it("lets the author, the agent's owner and a project admin change a comment", () => {
    expect(canChangeComment(me("dan", "viewer"), { author: person("dan"), project: "p" }, "p")).toBe(true);
    expect(canChangeComment(me("otto", "viewer"), { author: person("dan"), project: "p" }, "p")).toBe(false);
    expect(canChangeComment(me("dan", "viewer"), { author: agent("vera"), project: "p" }, "p")).toBe(true);
    expect(canChangeComment(me("ann", "admin"), { author: person("dan"), project: "p" }, "p")).toBe(true);
  });

  it("never on a share link or for nobody", () => {
    expect(canChangeComment(undefined, { author: person("dan"), project: "p" }, "p")).toBe(false);
    expect(canChangeComment(me("dan", "viewer"), { author: { kind: "system" } as CommentAuthor, project: "p" }, "p")).toBe(false);
  });
});

describe("reduceRows", () => {
  const a = row("run", "a");
  const b = row("run", "b");

  it("keeps the server's order and the identity of unchanged rows", () => {
    const rows = [a, b];
    const same = reduceRows(rows, { type: "reset", items: [structuredClone(a), structuredClone(b)] }, rowKey);
    expect(same).toBe(rows);
    const flipped = reduceRows(rows, { type: "reset", items: [structuredClone(b), structuredClone(a)] }, rowKey);
    expect(flipped.map(rowKey)).toEqual(["run:b", "run:a"]);
    expect(flipped[0]).toBe(b);
    const changed = reduceRows(rows, { type: "reset", items: [a, { ...b, comments: 3 }] }, rowKey);
    expect(changed[0]).toBe(a);
    expect(changed[1]).not.toBe(b);
  });

  it("upserts in place or at the end, and removes", () => {
    const rows = [a, b];
    expect(reduceRows(rows, { type: "upsert", item: { ...a, comments: 2 } }, rowKey).map((r) => r.comments)).toEqual([2, 1]);
    expect(reduceRows(rows, { type: "upsert", item: row("run", "c") }, rowKey).map(rowKey)).toEqual(["run:a", "run:b", "run:c"]);
    expect(reduceRows(rows, { type: "upsert", item: structuredClone(a) }, rowKey)).toBe(rows);
    expect(reduceRows(rows, { type: "remove", key: "run:a" }, rowKey)).toEqual([b]);
    expect(reduceRows(rows, { type: "remove", key: "run:z" }, rowKey)).toBe(rows);
  });
});

describe("sampleGroups (§2.1)", () => {
  it("groups the sample's rows by the branch being read", () => {
    const rows = [row("sample", "12"), row("branch", "12:branch-1"), row("message", "12:branch-1:4"), row("message", "12:branch-0:2"), row("range", "12:branch-0:3-5"), row("message", "12:branch-2:9")];
    const groups = sampleGroups(rows, "branch-1");
    expect(groups.top.map(rowKey)).toEqual(["sample:12"]);
    expect(groups.onBranch.map(rowKey)).toEqual(["branch:12:branch-1", "message:12:branch-1:4"]);
    expect(groups.elsewhere).toEqual([
      ["branch-0", 2],
      ["branch-2", 1],
    ]);
  });

  it("keeps every row at the top with no branch", () => {
    expect(sampleGroups([row("message", "12:branch-1:4")], null).top).toHaveLength(1);
  });
});

describe("authorName and answerIds", () => {
  it("names people by login and agents by display name", () => {
    expect(authorName(person("dan"))).toBe("dan");
    expect(authorName(agent("vera", "Vera"))).toBe("Vera");
    expect(authorName(agent("vera"))).toBe("vera");
  });

  it("finds the answers that sit inside a turn", () => {
    const comments = [{ id: 1, mention_states: [{ answer_id: 3 }, { answer_id: null }] }, { id: 3 }] as unknown as Comment[];
    expect([...answerIds(comments)]).toEqual([3]);
  });
});

describe("shownState (§2.5)", () => {
  const resolvedAt: ThreadMark = { action: "resolved", by: { login: "dan" }, comment_id: null, at: "2026-01-01T10:00:00Z" };
  const before = { id: 1, created_at: "2026-01-01T09:00:00Z", thread_status: "open" as const };
  const reply = { id: 2, created_at: "2026-01-01T11:00:00Z", thread_status: "open" as const };

  it("keeps a resolve the comments have not seen yet", () => {
    expect(shownState("resolved", [resolvedAt], [before])).toEqual({ status: "resolved", marks: [resolvedAt] });
    expect(shownState("resolved", [resolvedAt], [{ ...before, thread_status: "resolved" }]).status).toBe("resolved");
  });

  it("reopens on a reply after the resolve, with the mark of that reply", () => {
    expect(shownState("resolved", [resolvedAt], [before, reply])).toEqual({
      status: "open",
      marks: [resolvedAt, { action: "reopened", by: null, comment_id: 2, at: reply.created_at }],
    });
  });

  it("leaves an open thread and one resolved after its last comment alone", () => {
    expect(shownState("open", [], [before, reply])).toEqual({ status: "open", marks: [] });
    expect(shownState("resolved", [{ ...resolvedAt, at: "2026-01-01T12:00:00Z" }], [before, { ...reply, thread_status: "resolved" }]).status).toBe("resolved");
  });
});
