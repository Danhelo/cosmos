import { describe, expect, it } from "vitest";
import { ApiError, type AskSummary } from "../../api";
import type { Citation } from "../../lib/markdown";
import { askHighlight, contextKey, earlierAsks, earlierLabel, heldAsk, linkedAsk, loadedFor, moveChoices, moveLabel, openingAsk, rememberAsk, rememberedAsk, sentHere } from "./ask";

const NOW = new Date("2026-11-12T12:00:00Z");

function summary(id: number, body: string, moved = false): AskSummary {
  return {
    id,
    project: "p",
    agent: { handle: "vera", display_name: "Vera", avatar_url: null, runner: "bridge", owner: "ada-park" },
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

describe("a conversation held from its asker (spec 15 §4.12)", () => {
  it("is a 409 whose reason is veiled, as the server answers while its study is reviewed blind", () => {
    expect(heldAsk(new ApiError(409, "shown after you see the study", { detail: "shown after you see the study", reason: "veiled" }))).toBe(true);
  });

  it("is no other refusal or error", () => {
    expect(heldAsk(new ApiError(409, "this conversation is in a thread now", { detail: "this conversation is in a thread now" }))).toBe(false);
    expect(heldAsk(new ApiError(404, "ask not found", { detail: "ask not found", reason: "veiled" }))).toBe(false);
    expect(heldAsk(new ApiError(409, "veiled"))).toBe(false);
    expect(heldAsk(new Error("offline"))).toBe(false);
    expect(heldAsk(undefined)).toBe(false);
  });
});

describe("the conversation a link names", () => {
  it("is a whole positive number, as the server writes an id", () => {
    expect(linkedAsk("42")).toBe(42);
    expect(linkedAsk(null)).toBeNull();
  });

  it("is none for any other spelling, which the server would refuse to read", () => {
    for (const value of ["", "0", "-3", "1.5", "1e3", "0x1f", " 7", "7 ", "Infinity", "NaN", "7/move", "../7", "99999999999999999999"]) expect(linkedAsk(value)).toBeNull();
  });
});

describe("what belongs to the context shown", () => {
  const agents = [{ handle: "vera" }];

  it("reads a load's answer only once it is this project's or page's", () => {
    expect(loadedFor({ key: "p", items: agents }, "p")).toBe(agents);
    expect(loadedFor({ key: "p", items: agents }, "q")).toBeUndefined();
    expect(loadedFor(undefined, "p")).toBeUndefined();
  });

  it("sends a question from the palette only where it was asked", () => {
    expect(sentHere({ send: true, key: "p|sample:101" }, "p|sample:101")).toBe(true);
    expect(sentHere({ send: true, key: "p|sample:101" }, "q|project:q")).toBe(false);
    expect(sentHere({ send: false, key: "p|sample:101" }, "p|sample:101")).toBe(false);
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
    expect(moveLabel({ target_type: "sample", target_id: "7", label: "release_team / l1 / epoch 1" })).toBe("release_team / l1 / epoch 1");
  });

  it("starts on the target the question was about", () => {
    expect(moveChoices(targets, { type: "message", id: "101:branch-2:14", label: "#14" }).chosen).toBe(2);
    expect(moveChoices(targets, { type: "sample", id: "101", label: "this sample" }).chosen).toBe(0);
    expect(moveChoices(targets, { type: "project", id: "p", label: "this project" }).chosen).toBe(0);
    expect(moveChoices(undefined, { type: "project", id: "p", label: "this project" })).toEqual({ choices: [], chosen: 0 });
  });

  it("offers the ask's own target first when the page does not list it", () => {
    const own = { type: "run", id: "k7q2m4xa", label: "release sweep" };
    expect(moveChoices(targets, own)).toEqual({ choices: [{ target_type: "run", target_id: "k7q2m4xa", label: "release sweep" }, ...targets], chosen: 0 });
    expect(moveChoices(undefined, own)).toEqual({ choices: [{ target_type: "run", target_id: "k7q2m4xa", label: "release sweep" }], chosen: 0 });
    expect(moveChoices(targets, { type: "branch", id: "101:branch-2", label: "branch-2" })).toEqual({ choices: targets, chosen: 1 });
    expect(moveChoices(undefined, { type: "project", id: "p", label: "this project" })).toEqual({ choices: [], chosen: 0 });
  });
});

describe("save as a highlight", () => {
  const cited: Citation = { kind: "message", href: "/samples/7?branch=main#m3", label: "#3", title: "#3", sample: 7, branch: "main", seq: 3 };

  it("takes the message or range the question was asked about", () => {
    expect(askHighlight({ type: "message", id: "101:branch-2:14" }, cited)).toMatchObject({ sample_id: 101, branch_key: "branch-2", seq_from: 14, seq_to: 14, place: "sample 101 · branch-2 #14" });
    expect(askHighlight({ type: "range", id: "101:branch-2:14-16" }, null)).toMatchObject({ seq_from: 14, seq_to: 16, place: "sample 101 · branch-2 #14–16" });
  });

  it("else the first message the answer cites, else nothing", () => {
    expect(askHighlight({ type: "sample", id: "101" }, cited)).toMatchObject({ sample_id: 7, branch_key: "main", seq_from: 3, seq_to: 3 });
    expect(askHighlight({ type: "project", id: "p" }, null)).toBeNull();
  });
});
