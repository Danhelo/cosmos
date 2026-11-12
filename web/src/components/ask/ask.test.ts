import { describe, expect, it } from "vitest";
import type { AskSummary } from "../../api";
import { contextKey, earlierAsks, earlierLabel, moveChoices, moveLabel, openingAsk, rememberAsk, rememberedAsk } from "./ask";

const NOW = new Date("2026-11-12T12:00:00Z");

function summary(id: number, body: string, moved = false): AskSummary {
  return {
    id,
    project: "p",
    agent: { handle: "vera", display_name: "Vera", avatar_url: null, runner: "bridge", owner: "danhelo" },
    context: { type: "sample", id: "101", url: "/samples/101", label: "s / c / epoch 1" },
    created_at: "2026-11-12T11:00:00Z",
    updated_at: "2026-11-12T11:00:00Z",
    moved: moved ? { target_type: "sample", target_id: "101", url: "/samples/101", at: "2026-11-12T11:30:00Z" } : null,
    first: { body, created_at: "2026-11-12T11:58:00Z" },
    open: false,
  };
}

describe("which conversation the tab shows", () => {
  it("opens on the newest one here that is not in a thread", () => {
    expect(openingAsk(undefined, [summary(3, "a", true), summary(2, "b"), summary(1, "c")])).toEqual({ ask: 2 });
    expect(openingAsk(undefined, [summary(3, "a", true)])).toBeNull();
    expect(openingAsk(undefined, [])).toBeNull();
  });

  it("keeps what the page showed last, an empty tab included", () => {
    const key = contextKey("p", { type: "sample", id: "101" });
    expect(key).toBe("p|sample:101");
    expect(rememberedAsk(key)).toBeUndefined();
    rememberAsk(key, null);
    expect(openingAsk(rememberedAsk(key), [summary(2, "b")])).toBeNull();
    rememberAsk(key, { ask: 1 });
    expect(openingAsk(rememberedAsk(key), [summary(2, "b")])).toEqual({ ask: 1 });
  });
});

describe("earlier on this page", () => {
  it("lists the other private conversations", () => {
    const asks = [summary(3, "a", true), summary(2, "b"), summary(1, "c")];
    expect(earlierAsks(asks, 2).map((a) => a.id)).toEqual([1]);
    expect(earlierAsks(asks, null).map((a) => a.id)).toEqual([2, 1]);
  });

  it("names each by its first words and time", () => {
    expect(earlierLabel(summary(1, "Which branch should I read first?"), NOW)).toBe("Which branch should I read first? · 2m ago");
    expect(earlierLabel(summary(1, "one two three four five six seven eight nine ten"), NOW)).toBe("one two three four five six seven eight… · 2m ago");
    expect(earlierLabel(summary(1, "**Why** does `branch-2`\n\nfail?"), NOW)).toBe("Why does branch-2 fail? · 2m ago");
  });
});

describe("move choices", () => {
  const targets = [
    { target_type: "sample", target_id: "101", label: "this sample" },
    { target_type: "branch", target_id: "101:branch-2", label: "branch-2" },
    { target_type: "message", target_id: "101:branch-2:14", label: "#14 · reviewer" },
  ];

  it("labels them as the page reads them", () => {
    expect(targets.map(moveLabel)).toEqual(["This sample", "branch-2", "#14 · reviewer"]);
    expect(moveLabel({ target_type: "run", target_id: "k7", label: "this run" })).toBe("This run");
  });

  it("starts on the target the question was about", () => {
    expect(moveChoices(targets, { type: "message", id: "101:branch-2:14" }).chosen).toBe(2);
    expect(moveChoices(targets, { type: "sample", id: "101" }).chosen).toBe(0);
    expect(moveChoices(targets, { type: "project", id: "p" }).chosen).toBe(0);
    expect(moveChoices(undefined, { type: "project", id: "p" })).toEqual({ choices: [], chosen: 0 });
  });
});
