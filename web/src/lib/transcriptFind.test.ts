import { describe, expect, it } from "vitest";
import type { Message } from "../api";
import type { TranscriptItem } from "./revisions";
import { isFindChord } from "../pages/sample/TranscriptFind";
import { findMatches, firstMatchFrom, matchLabel, occurrences, searchableText, stepMatch } from "./transcriptFind";

function message(seq: number, content: string, extra: Partial<Message> = {}): TranscriptItem {
  const m: Message = { id: seq, seq, kind: "chat", role: "assistant", agent: null, channel: null, sender: null, recipients: [], author: "agent:alice", content, tool_calls: [], tool_call_id: null, revision: null, ...extra };
  return { type: "message", key: `m${seq}`, message: m };
}

const items: TranscriptItem[] = [
  message(1, "Deploy the Release now"),
  { type: "quiet", key: "q1", turns: [] },
  message(2, "nothing here", { tool_calls: [{ id: "c1", function: "run_tests", arguments: { suite: "release" } }] }),
  message(3, "see above", { rewrites: [{ recipients: ["bob"], content: "the RELEASE is off", revision: 2 }] }),
  message(4, "unrelated"),
];

describe("transcript find", () => {
  it("finds a word in content, tool calls and rewrites, case-insensitively, by item position", () => {
    expect(findMatches(items, "release")).toEqual([0, 2, 3]);
    expect(findMatches(items, "  RUN_TESTS ")).toEqual([2]);
    expect(findMatches(items, "alice")).toEqual([0, 2, 3, 4]);
    expect(findMatches(items, "")).toEqual([]);
    expect(findMatches(items, "   ")).toEqual([]);
    expect(findMatches(items, "absent")).toEqual([]);
  });

  it("reads each message's text once across queries", () => {
    const texts = new WeakMap<Message, string>();
    findMatches(items, "release", texts);
    const first = items[0]!.type === "message" ? items[0]!.message : null;
    expect(texts.get(first!)).toBe(searchableText(first!));
    expect(findMatches(items, "deploy", texts)).toEqual([0]);
  });

  it("steps through matches and wraps at both ends", () => {
    expect(stepMatch(3, 0, 1)).toBe(1);
    expect(stepMatch(3, 2, 1)).toBe(0);
    expect(stepMatch(3, 0, -1)).toBe(2);
    expect(stepMatch(3, -1, 1)).toBe(0);
    expect(stepMatch(3, -1, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(-1);
  });

  it("starts a new query at the first match from where the reader is", () => {
    expect(firstMatchFrom([0, 2, 3], 1)).toBe(1);
    expect(firstMatchFrom([0, 2, 3], 3)).toBe(2);
    expect(firstMatchFrom([0, 2, 3], 9)).toBe(0);
    expect(firstMatchFrom([], 0)).toBe(-1);
  });

  it("finds every occurrence in a text node, without overlaps", () => {
    expect(occurrences("Release, release, RELEASE", "release")).toEqual([
      [0, 7],
      [9, 16],
      [18, 25],
    ]);
    expect(occurrences("aaaa", "aa")).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(occurrences("x", "")).toEqual([]);
  });

  it("says where the reader is among the matches", () => {
    expect(matchLabel("", 0, -1)).toBe("");
    expect(matchLabel("x", 0, -1)).toBe("No matches");
    expect(matchLabel("x", 1200, 2)).toBe("3 of 1,200");
  });

  it("opens on Ctrl+F or ⌘F alone, not with Shift or Alt held", () => {
    const press = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) => isFindChord({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
    expect(press("f", { ctrlKey: true })).toBe(true);
    expect(press("F", { metaKey: true })).toBe(true);
    expect(press("f", {})).toBe(false);
    expect(press("f", { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(press("f", { metaKey: true, altKey: true })).toBe(false);
    expect(press("g", { ctrlKey: true })).toBe(false);
  });
});
