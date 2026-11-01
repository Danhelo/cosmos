import { describe, expect, it } from "vitest";
import type { Comment } from "../api";
import { branchThreads, draftRanges, draftSeqs, elsewhereLabel, messageTarget, rangeTarget, sameThread, threadCount, threadTarget } from "./comments";

let nextId = 1;
const c = (target_type: Comment["target_type"], target_id: string): Comment => ({
  id: nextId++,
  author: { login: "vera", avatar_url: null },
  target_type,
  target_id,
  run_slug: "r1",
  body: `on ${target_id}`,
  created_at: "2026-10-21T12:00:00Z",
  edited_at: null,
});

describe("branchThreads", () => {
  const comments = [
    c("run", "r1"),
    c("sample", "7"),
    c("sample", "70"),
    c("branch", "7:branch-1"),
    c("message", "7:branch-1:12"),
    c("message", "7:branch-1:3"),
    c("message", "7:branch-1:12"),
    c("branch", "7:branch-0"),
    c("message", "7:branch-0:2"),
    c("message", "70:branch-1:3"),
  ];
  const threads = branchThreads(comments, 7, "branch-1");

  it("keeps the sample's and the branch's own threads", () => {
    expect(threads.sample.map((x) => x.target_id)).toEqual(["7"]);
    expect(threads.branch.map((x) => x.target_id)).toEqual(["7:branch-1"]);
  });
  it("groups message comments by seq, in seq order and posting order", () => {
    expect([...threads.messages.keys()]).toEqual([3, 12]);
    expect(threads.messages.get(12)!.map((x) => x.id)).toEqual([comments[4]!.id, comments[6]!.id]);
  });
  it("counts other branches' comments and ignores other samples", () => {
    expect([...threads.elsewhere]).toEqual([["branch-0", 2]]);
    expect(threadCount(threads)).toBe(5);
  });
});

describe("range threads", () => {
  const comments = [
    c("range", "7:branch-1:12-18"),
    c("range", "7:branch-1:2-4"),
    c("message", "7:branch-1:3"),
    c("range", "7:branch-1:12-18"),
    c("range", "7:branch-0:1-2"),
    c("range", "7:branch-1:x-y"),
    c("range", "70:branch-1:2-4"),
  ];
  const threads = branchThreads(comments, 7, "branch-1");
  it("groups range comments by range, in the order of their first message", () => {
    expect([...threads.ranges.keys()]).toEqual(["2-4", "12-18"]);
    expect(threads.ranges.get("12-18")!.range).toEqual({ from: 12, to: 18 });
    expect(threads.ranges.get("12-18")!.comments.map((x) => x.id)).toEqual([comments[0]!.id, comments[3]!.id]);
    expect([...threads.messages.keys()]).toEqual([3]);
  });
  it("counts them with the branch's threads, and other branches' as elsewhere", () => {
    expect(threadCount(threads)).toBe(4);
    expect([...threads.elsewhere]).toEqual([["branch-0", 1]]);
  });
  it("builds a range thread's target and finds its drafts", () => {
    expect(threadTarget({ type: "range", from: 2, to: 4 }, 7, "branch-1")).toEqual({ target_type: "range", target_id: "7:branch-1:2-4" });
    expect(rangeTarget(7, "branch-1", { from: 5, to: 9 })).toBe("7:branch-1:5-9");
    expect(sameThread({ type: "range", from: 2, to: 4 }, { type: "range", from: 2, to: 4 })).toBe(true);
    expect(sameThread({ type: "range", from: 2, to: 4 }, { type: "range", from: 2, to: 5 })).toBe(false);
    const drafts = { "7:branch-1:2-4": "draft", "7:branch-1:3": "message draft", "7:branch-0:2-4": "other branch", "7:branch-1:5-6": "" };
    expect(draftRanges(drafts, 7, "branch-1")).toEqual([{ from: 2, to: 4 }]);
    expect(draftSeqs(drafts, 7, "branch-1")).toEqual([3]);
  });
});

describe("thread targets", () => {
  it("builds the API target of each thread", () => {
    expect(threadTarget({ type: "sample" }, 7, "branch-1")).toEqual({ target_type: "sample", target_id: "7" });
    expect(threadTarget({ type: "branch" }, 7, "branch-1")).toEqual({ target_type: "branch", target_id: "7:branch-1" });
    expect(threadTarget({ type: "message", seq: 4 }, 7, "branch-1")).toEqual({ target_type: "message", target_id: messageTarget(7, "branch-1", 4) });
  });
  it("compares threads", () => {
    expect(sameThread({ type: "message", seq: 4 }, { type: "message", seq: 4 })).toBe(true);
    expect(sameThread({ type: "message", seq: 4 }, { type: "message", seq: 5 })).toBe(false);
    expect(sameThread({ type: "sample" }, { type: "branch" })).toBe(false);
    expect(sameThread(null, { type: "branch" })).toBe(false);
  });
});

describe("draftSeqs", () => {
  it("finds this branch's messages with unposted text", () => {
    const drafts = { "7": "on the sample", "7:branch-1": "on the branch", "7:branch-1:12": "half-written", "7:branch-1:3": "note", "7:branch-0:5": "other branch", "70:branch-1:4": "other sample" };
    expect(draftSeqs(drafts, 7, "branch-1").sort((a, b) => a - b)).toEqual([3, 12]);
    expect(draftSeqs(drafts, 7, "branch-2")).toEqual([]);
    expect(draftSeqs({ "7:branch-1:3": "" }, 7, "branch-1")).toEqual([]);
  });
});

describe("elsewhereLabel", () => {
  it("names the view a commented message is in", () => {
    // no agent conversations: the other transcript view
    expect(elsewhereLabel(4, "chat")).toBe("in channel posts");
    expect(elsewhereLabel(9, "channel")).toBe("in model chat");
    // a branch with 12 transcript messages: from #12 on, the agents' own conversations
    expect(elsewhereLabel(4, "chat", 12)).toBe("in channel posts");
    expect(elsewhereLabel(15, "chat", 12)).toBe("in an agent's conversation");
    expect(elsewhereLabel(4, "agent", 12)).toBe("in the transcript");
    expect(elsewhereLabel(15, "agent", 12)).toBe("in another agent's conversation");
  });
});
