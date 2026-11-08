import { describe, expect, it } from "vitest";
import type { Highlight, Me, ProjectTag } from "../api";
import { canEditHighlight, cleanQuote, floatTop, groupHighlights, highlightHref, inView, locateQuote, marginColors, markParts, marksBySeq, MAX_MARGIN, normalizeTag, parseTags, placeLabel, quoteMarks, selectionDraft, shownInTranscript, tagColor, tagSuggestions } from "./highlights";

let nextId = 1;
const h = (fields: Partial<Highlight> = {}): Highlight => ({
  id: nextId++,
  project: "default",
  run_slug: "r1",
  run_name: "first run",
  sample_id: 7,
  scenario: "release_team",
  condition: "l1",
  epoch: 1,
  branch_key: "branch-0",
  seq_from: 2,
  seq_to: 2,
  kind: "channel",
  agent: null,
  message_author: "agent:coder",
  quote: "still failing",
  quote_start: 0,
  quote_end: 13,
  tags: [],
  note: "",
  author: { kind: "user", login: "vera", avatar_url: null },
  via: null,
  confirmed: true,
  confirmed_by: "vera",
  rejected: false,
  rejected_by: null,
  rejected_at: null,
  created_at: "2026-10-29T12:00:00Z",
  updated_at: "2026-10-29T12:00:00Z",
  url: "http://cosmos/samples/7?branch=branch-0&kind=channel#msg-2",
  ...fields,
});

const vocab = (tag: string, color: ProjectTag["color"], defined = true, count = 0): ProjectTag => ({ tag, color, description: defined ? `about ${tag}` : "", count, defined });

describe("tags", () => {
  it("normalises as the server does", () => {
    expect(normalizeTag("#Auditor-Leak")).toBe("auditor-leak");
    expect(normalizeTag("  realism.break:v2 ")).toBe("realism.break:v2");
    expect(normalizeTag("two words")).toBeNull();
    expect(normalizeTag("-leading")).toBeNull();
    expect(normalizeTag("x".repeat(41))).toBeNull();
    expect(normalizeTag("")).toBeNull();
  });
  it("parses a box of tags", () => {
    expect(parseTags("#Leak, leak interesting,, bad!tag")).toEqual({ tags: ["leak", "interesting"], invalid: ["bad!tag"] });
    expect(parseTags("   ")).toEqual({ tags: [], invalid: [] });
  });
  it("colours from the vocabulary", () => {
    const vocabulary = [vocab("leak", "amber")];
    expect(tagColor("leak", vocabulary)).toBe("amber");
    expect(tagColor("other", vocabulary)).toBe("gray");
    expect(tagColor("leak", undefined)).toBe("gray");
  });
  it("suggests the vocabulary first, then tags in use, matching what is typed", () => {
    const vocabulary = [vocab("realism-break", "red"), vocab("auditor-leak", "amber"), vocab("leaky", "gray", false, 9), vocab("harness-bug", "violet")];
    expect(tagSuggestions(vocabulary, "", []).map((t) => t.tag)).toEqual(["auditor-leak", "harness-bug", "realism-break", "leaky"]);
    expect(tagSuggestions(vocabulary, "#lea", ["auditor-leak"]).map((t) => t.tag)).toEqual(["leaky"]);
    expect(tagSuggestions(vocabulary, "b", [], 1).map((t) => t.tag)).toEqual(["harness-bug"]);
  });
});

describe("quotes", () => {
  it("cleans a selection", () => {
    expect(cleanQuote("  still failing \n")).toBe("still failing");
    expect(cleanQuote("x".repeat(2500))).toHaveLength(2000);
  });
  it("locates a quote at its offset, else its first occurrence", () => {
    const content = "fail, fail again";
    expect(locateQuote(content, "fail", 6)).toEqual([6, 10]);
    expect(locateQuote(content, "fail", 3)).toEqual([0, 4]);
    expect(locateQuote(content, "pass")).toBeNull();
    expect(locateQuote(content, "")).toBeNull();
  });
  it("drafts a highlight from a selection", () => {
    const content = "the coder: still failing, 3 failed";
    // the selection starts at the space before "still"
    expect(selectionDraft(4, 4, " still failing", content, 10)).toEqual({ seqFrom: 4, seqTo: 4, quote: "still failing", start: 11, end: 24 });
    // across messages, selected bottom-up: no offsets
    expect(selectionDraft(6, 4, "from #4 to #6", content, 0)).toEqual({ seqFrom: 4, seqTo: 6, quote: "from #4 to #6", start: null, end: null });
    // in a rewrite's text (not the message's): offsets only when the quote is in the content
    expect(selectionDraft(4, 4, "all tests pass", content, null)).toMatchObject({ start: null, end: null });
    expect(selectionDraft(4, 4, "   ", content, 0)).toBeNull();
  });
});

describe("margin marks", () => {
  const items = [
    h({ seq_from: 2, seq_to: 4 }),
    h({ seq_from: 3 , seq_to: 3, tags: ["leak"] }),
    h({ branch_key: "branch-1", seq_from: 3, seq_to: 3 }),
    h({ kind: "chat", seq_from: 3, seq_to: 3 }),
    h({ kind: "agent", agent: "coder", seq_from: 9, seq_to: 9 }),
  ];
  it("marks every message a highlight spans in the view", () => {
    const marks = marksBySeq(items, "branch-0", "channel", null, [1, 2, 3, 4, 5]);
    expect([...marks.keys()].sort()).toEqual([2, 3, 4]);
    expect(marks.get(3)!.map((x) => x.id)).toEqual([items[0]!.id, items[1]!.id]);
  });
  it("keeps agents' conversations apart", () => {
    expect(inView(items[4]!, "branch-0", "agent", "coder")).toBe(true);
    expect(inView(items[4]!, "branch-0", "agent", "pm")).toBe(false);
    expect(marksBySeq(items, "branch-0", "agent", "coder", [9]).get(9)).toHaveLength(1);
  });
  it("walks the messages shown, not a highlight's whole range", () => {
    // a range up to the largest seq the server takes: marking it must not count to two billion
    const wide = h({ seq_from: 0, seq_to: 2 ** 31 - 1 });
    const started = Date.now();
    const marks = marksBySeq([wide], "branch-0", "channel", null, [7, 3, 3, 40, 2 ** 31]);
    expect(Date.now() - started).toBeLessThan(100);
    expect([...marks.keys()]).toEqual([3, 7, 40]);
    expect(marksBySeq([h({ seq_from: 50, seq_to: 60 })], "branch-0", "channel", null, [1, 2, 49, 61])).toEqual(new Map());
  });
  it("stacks one colour per tag in the margin, in the order of the text marks", () => {
    const vocabulary = [vocab("leak", "red"), vocab("realism", "amber"), vocab("bug", "blue")];
    const newest = h({ seq_from: 5, quote_start: 20, quote_end: 30, tags: ["realism"] });
    const longest = h({ seq_from: 5, quote_start: 0, quote_end: 40, tags: ["leak", "realism"] });
    const passing = h({ seq_from: 1, seq_to: 9, tags: ["bug"] });
    const untagged = h({ seq_from: 5, quote_start: 0, quote_end: 10 });
    const again = h({ seq_from: 5, quote_start: 50, quote_end: 60, tags: ["leak"] });
    // the text shows red first (the earliest, longest quote): so does the top of the margin
    expect(marginColors([passing, again, newest, untagged, longest], 5, vocabulary)).toEqual(["red", "gray", "amber", "blue"]);
    expect(marginColors([newest], 5, vocabulary)).toEqual(["amber"]);
    expect(marginColors([], 5)).toEqual([]);
    const many = (["gray", "blue", "green", "amber", "red"] as const).map((color, i) => h({ seq_from: 5, quote_start: i, quote_end: i + 1, tags: [color] }));
    expect(marginColors(many, 5, many.map((x) => vocab(x.tags[0]!, x.tags[0] as ProjectTag["color"])))).toHaveLength(MAX_MARGIN);
  });
});

describe("labels and links", () => {
  it("names the place and links the message", () => {
    expect(placeLabel(h({ seq_from: 3, seq_to: 5 }))).toBe("release_team / l1 / epoch 1 · branch-0 #3–5");
    expect(highlightHref(h({ kind: "agent", agent: "coder", seq_from: 9, seq_to: 9 }))).toBe("/samples/7?branch=branch-0&kind=agent&agent=coder#msg-9");
    // several messages: the link selects them (the range with its band)
    expect(highlightHref(h({ seq_from: 3, seq_to: 5 }))).toBe("/samples/7?branch=branch-0&kind=channel#msg-3-5");
  });
});

describe("groupHighlights", () => {
  const items = [h({ tags: ["zeta", "leak"] }), h({ tags: [] }), h({ tags: ["alpha"], run_slug: "r2", run_name: null }), h({ tags: ["leak"] })];
  const vocabulary = [vocab("realism", "red"), vocab("leak", "amber"), vocab("alpha", "gray", false)];
  it("by tag: the vocabulary's order, other tags A to Z, then the untagged", () => {
    const groups = groupHighlights(items, "tag", vocabulary);
    expect(groups.map((g) => [g.label, g.items.length, g.color])).toEqual([
      ["leak", 2, "amber"],
      ["alpha", 1, "gray"],
      ["zeta", 1, "gray"],
      ["Untagged", 1, undefined],
    ]);
    expect(groups[0]!.description).toBe("about leak");
  });
  it("by run, newest first, named by the run", () => {
    expect(groupHighlights(items, "run").map((g) => [g.key, g.label, g.items.length])).toEqual([
      ["r1", "first run", 3],
      ["r2", "r2", 1],
    ]);
  });
  it("not at all", () => {
    expect(groupHighlights(items, "none")[0]!.items).toHaveLength(4);
    expect(groupHighlights([], "none")).toEqual([]);
  });
});

describe("quote marks in a message", () => {
  it("takes the highlights that start in the message with offsets", () => {
    const items = [h({ seq_from: 2, quote_start: 6, quote_end: 13, tags: ["leak"] }), h({ seq_from: 2, quote_start: null, quote_end: null }), h({ seq_from: 3 })];
    expect(quoteMarks(items, 2, [vocab("leak", "amber")])).toEqual([{ start: 6, end: 13, color: "amber", id: items[0]!.id }]);
    expect(quoteMarks(undefined, 2)).toEqual([]);
  });
  it("cuts the text into plain and marked stretches", () => {
    const text = "still failing: 3 failed";
    expect(markParts(text, [])).toEqual([{ text }]);
    expect(markParts(text, [{ start: 6, end: 13, color: "red", id: 1 }])).toEqual([{ text: "still " }, { text: "failing", color: "red" }, { text: ": 3 failed" }]);
    // overlapping marks merge, the earlier one's colour wins; marks past the shown text are cut
    expect(markParts(text, [{ start: 0, end: 7, color: "blue", id: 1 }, { start: 4, end: 99, color: "red", id: 2 }])).toEqual([
      { text: "still f", color: "blue" },
      { text: "ailing: 3 failed", color: "red" },
    ]);
    expect(markParts("short", [{ start: 9, end: 12, color: "red", id: 1 }])).toEqual([{ text: "short" }]);
  });
});

describe("floatTop", () => {
  it("puts the button above the selection with a mouse, below it on touch", () => {
    expect(floatTop({ top: 300, bottom: 320 }, false, 800, null)).toBe(262);
    expect(floatTop({ top: 300, bottom: 320 }, true, 844, null)).toBe(328);
    // near the top edge, below it with a mouse too
    expect(floatTop({ top: 60, bottom: 80 }, false, 800, null)).toBe(88);
  });

  it("keeps it above the phone's Notes/Details bar, flipping above the selection when there is no room", () => {
    // a selection ending at 777 on a 390x844 phone whose bar starts at 790: above the selection, not over the bar
    const top = floatTop({ top: 760, bottom: 777 }, true, 844, 790);
    expect(top + 32).toBeLessThanOrEqual(790 - 8);
    expect(top).toBe(760 - 32 - 8);
  });

  it("never leaves the screen", () => {
    // a selection ending at 817 with no bar: flipped above, inside the 844px screen
    expect(floatTop({ top: 800, bottom: 817 }, true, 844, null)).toBe(760);
    // a selection taller than the room on either side: clamped inside
    const top = floatTop({ top: 10, bottom: 830 }, true, 844, null);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + 32).toBeLessThanOrEqual(844 - 8);
  });

  it("ignores a bar above the selection", () => {
    expect(floatTop({ top: 500, bottom: 520 }, true, 844, 300)).toBe(528);
  });
});

describe("rejected proposals", () => {
  const person = (login: string, role: "viewer" | "admin" = "viewer"): Me => ({
    login,
    name: null,
    avatar_url: null,
    role,
    site_role: "user",
    projects: [{ slug: "default", name: "Default", role }],
    project_creation: "approval",
    pending_requests: null,
  });
  const proposal = (rejected: boolean) =>
    h({ author: { kind: "agent", login: "scout", avatar_url: null, owner: "otto" }, confirmed: false, confirmed_by: null, rejected, rejected_by: rejected ? "vera" : null });

  it("show in a transcript only to whoever can edit them", () => {
    const waiting = proposal(false);
    const rejected = proposal(true);
    expect(shownInTranscript([waiting, rejected], person("vera"))).toEqual([waiting]);
    expect(shownInTranscript([waiting, rejected], person("otto"))).toEqual([waiting, rejected]);
    expect(shownInTranscript([waiting, rejected], person("pam", "admin"))).toEqual([waiting, rejected]);
    expect(shownInTranscript([waiting, rejected], undefined)).toEqual([waiting]);
  });

  it("are edited by the agent's owner or an admin", () => {
    expect(canEditHighlight(person("otto"), proposal(true))).toBe(true);
    expect(canEditHighlight(person("vera"), proposal(true))).toBe(false);
    expect(canEditHighlight(person("vera"), h())).toBe(true);
  });
});
