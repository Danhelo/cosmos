import { describe, expect, it } from "vitest";
import type { Tag } from "../api";
import { byTarget, canRemoveTag, carriesLabel, groupByName, removable, splitTagQuery, taggedBy, targetKey } from "./tags";

function tag(id: number, name: string, by: { login?: string; agent?: string; owner?: string }, target = "12:branch-0:4"): Tag {
  return {
    id,
    tag: name,
    color: "gray",
    target_type: "message",
    target_id: target,
    author: by.login ? { login: by.login, avatar_url: null } : null,
    agent: by.agent
      ? { kind: "agent", login: by.agent, handle: by.agent, avatar_url: null, display_name: by.agent, model_label: "", runner: "external", owner: by.owner ?? null, disabled: false }
      : null,
    via: null,
    created_at: "2026-11-05T12:00:00Z",
    url: "http://cosmos.test/samples/12",
  };
}

describe("tags", () => {
  it("groups a sample's tags by target and by name", () => {
    const tags = [tag(1, "off-dose", { login: "vera" }), tag(2, "off-dose", { agent: "l2", owner: "uli" }), tag(3, "rollback", { login: "uli" }, "12:branch-1")];
    const map = byTarget(tags);
    expect([...map.keys()]).toEqual([targetKey("message", "12:branch-0:4"), "message:12:branch-1"]);
    const groups = groupByName(map.get("message:12:branch-0:4")!);
    expect(groups.map((g) => [g.tag, g.items.map(taggedBy)])).toEqual([["off-dose", ["vera", "@l2"]]]);
  });

  it("lets authors, agent owners and admins remove a tag", () => {
    const mine = tag(1, "a", { login: "vera" });
    const agents = tag(2, "a", { agent: "l2", owner: "uli" });
    expect(canRemoveTag(mine, "vera", false)).toBe(true);
    expect(canRemoveTag(mine, "otto", false)).toBe(false);
    expect(canRemoveTag(agents, "uli", false)).toBe(true);
    expect(canRemoveTag(agents, "vera", false)).toBe(false);
    expect(canRemoveTag(agents, undefined, true)).toBe(true);
    expect(canRemoveTag(mine, undefined, false)).toBe(false);
    const group = { tag: "a", items: [agents, mine] };
    expect(removable(group, "vera", false)?.id).toBe(1); // their own first
    expect(removable(group, "uli", false)?.id).toBe(2);
    expect(removable(group, "otto", false)).toBeNull();
    expect(removable(group, "pam", true)?.id).toBe(2);
  });

  it("takes tag: out of a filter bar's text", () => {
    expect(splitTagQuery("tag:off-dose")).toEqual({ tag: "off-dose", rest: "" });
    expect(splitTagQuery("rollback TAG:#Off-Dose  branch")).toEqual({ tag: "off-dose", rest: "rollback branch" });
    expect(splitTagQuery("tag:a tag:b")).toEqual({ tag: "b", rest: "" });
    expect(splitTagQuery("tag:")).toEqual({ tag: null, rest: "" });
    expect(splitTagQuery("tag:no/slash x")).toEqual({ tag: null, rest: "x" });
    expect(splitTagQuery("hashtag:x")).toEqual({ tag: undefined, rest: "hashtag:x" });
    expect(splitTagQuery("  plain words ")).toEqual({ tag: undefined, rest: "plain words" });
  });

  it("says where a filtered row carries its tag", () => {
    expect(carriesLabel(["off-dose"], "off-dose")).toBe("on it");
    expect(carriesLabel([], "off-dose")).toBe("inside");
    expect(carriesLabel(undefined, "off-dose")).toBe("inside");
  });
});
