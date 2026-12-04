import { describe, expect, it } from "vitest";
import { createKeyReader, growRange, healthQueue, isTyping, neighbour, nextSameLevel, queueSteps, SHARED_ACTIONS, shortcutPage, SHORTCUTS, shownShortcuts, step, type Action } from "./keys";

/** Feed keys to a fresh reader, `ms` apart; the actions they complete, in order. */
function read(keys: string[], ms = 100, reader = createKeyReader()): (Action | null)[] {
  return keys.map((key, i) => reader({ key }, i * ms));
}

describe("createKeyReader", () => {
  it("maps single keys to their actions", () => {
    expect(read(["j", "k", "n", "p", "[", "]", "e", "/", "c", "h", "?"])).toEqual([
      "message.next",
      "message.prev",
      "event.next",
      "event.prev",
      "branch.prev",
      "branch.next",
      "sample.next",
      "search",
      "comment",
      "highlight",
      "help",
    ]);
  });
  it("maps the shifted letters, Escape and the digits", () => {
    expect(read(["J", "K", "Escape", "E", "1", "5", "s", "y"])).toEqual(["range.next", "range.prev", "range.clear", "sample.prev", "tab.1", "tab.5", "share", "copy.link"]);
  });
  it("reads g sequences", () => {
    expect(read(["g", "r"])).toEqual([null, "go.run"]);
    expect(read(["g", "s"])).toEqual([null, "go.search"]);
    expect(read(["g", "i"])).toEqual([null, "go.interventions"]);
  });
  it("reads g h as Home, and lists it in the overlay's Go to group", () => {
    expect(read(["g", "h"])).toEqual([null, "go.home"]);
    expect(read(["g", "h"], 2000)).toEqual([null, "highlight"]);
    expect(SHORTCUTS.find((s) => s.action === "go.home")).toMatchObject({ keys: ["g h"], label: "Go to Home", group: "Go to" });
    expect(SHARED_ACTIONS.has("go.home")).toBe(false);
  });
  it("leaves the palette's and the panel's chords to the palette: a modified K or J reads as nothing", () => {
    const reader = createKeyReader();
    expect(reader({ key: "k", metaKey: true }, 0)).toBeNull();
    expect(reader({ key: "k", ctrlKey: true }, 10)).toBeNull();
    expect(reader({ key: "j", metaKey: true }, 20)).toBeNull();
    expect(SHORTCUTS.filter((s) => s.group === "Go to").map((s) => s.keys[0])).toEqual(["⌘K", "/", "⌘J", "g h", "g r", "g s", "g i"]);
    expect(SHORTCUTS.find((s) => s.action === "search")!.label).toBe("Search: the page's search box, else the palette");
  });
  it("forgets a g after the timeout, and reads a second key that completes no sequence on its own", () => {
    expect(read(["g", "r"], 2000)).toEqual([null, null]);
    expect(read(["g", "s"], 2000)).toEqual([null, "share"]);
    expect(read(["g", "j"])).toEqual([null, "message.next"]);
    expect(read(["g", "g", "r"])).toEqual([null, null, "go.run"]);
  });
  it("ignores unknown keys, other upper case letters and keys with modifiers", () => {
    expect(read(["x", "Q", "Enter", "6", "Tab"])).toEqual([null, null, null, null, null]);
    const reader = createKeyReader();
    expect(reader({ key: "j", ctrlKey: true }, 0)).toBeNull();
    expect(reader({ key: "k", metaKey: true }, 10)).toBeNull();
    expect(reader({ key: "c", altKey: true }, 20)).toBeNull();
    expect(reader({ key: "g" }, 30)).toBeNull();
    expect(reader({ key: "r", metaKey: true }, 40)).toBeNull();
    expect(reader({ key: "r" }, 50)).toBeNull();
  });
  it("lists every key it reads in the help overlay", () => {
    const listed = SHORTCUTS.flatMap((s) => s.keys.flatMap((k) => k.split(" ")));
    for (const key of ["j", "k", "n", "p", "[", "]", "e", "/", "c", "h", "g", "r", "s", "i", "?", "y", "1", "5", "Esc", "Shift+J", "Shift+K", "Shift+E"]) expect(listed).toContain(key);
  });
});

describe("the Run grid rows of the ? overlay", () => {
  const grid = SHORTCUTS.filter((s) => s.group === "Run grid");

  it("are three display rows with no action, for run pages only", () => {
    expect(grid.map((s) => [s.keys.join(" "), s.label])).toEqual([
      ["← → ↑ ↓", "Move between samples on the grid"],
      ["Home End", "First or last sample of the row"],
      ["Enter", "Open the sample"],
    ]);
    for (const s of grid) {
      expect(s).toMatchObject({ display: true, pages: ["run"] });
      expect("action" in s).toBe(false);
    }
  });

  it("are listed on a run page and not on a sample page or elsewhere", () => {
    expect(shownShortcuts("run", false).filter((s) => s.group === "Run grid")).toHaveLength(3);
    expect(shownShortcuts("sample", false).some((s) => s.group === "Run grid")).toBe(false);
    expect(shownShortcuts(null, false).some((s) => s.group === "Run grid")).toBe(false);
    // every row without `pages` shows everywhere
    expect(shownShortcuts("sample", false)).toHaveLength(SHORTCUTS.filter((s) => !s.pages).length);
  });

  it("stay on a share link's run page, where the action rows follow SHARED_ACTIONS", () => {
    const shared = shownShortcuts("run", true);
    expect(shared.filter((s) => s.display)).toHaveLength(3);
    for (const s of shared.filter((r) => !r.display)) expect(SHARED_ACTIONS.has(s.action!), s.label).toBe(true);
    expect(shared.some((s) => s.action === "go.run")).toBe(false);
  });

  it("knows a run page and a sample page from the path, also under a share link", () => {
    expect(shortcutPage("/runs/k7q2m4xa")).toBe("run");
    expect(shortcutPage("/s/abc123/runs/k7q2m4xa")).toBe("run");
    expect(shortcutPage("/runs/k7q2m4xa/compare")).toBeNull();
    expect(shortcutPage("/samples/101")).toBe("sample");
    expect(shortcutPage("/s/abc123/samples/101")).toBe("sample");
    expect(shortcutPage("/p/ma-auto-evals")).toBeNull();
  });

  it("change no key the reader reads", () => {
    expect(read(["ArrowLeft", "ArrowDown", "Home", "End", "Enter"])).toEqual([null, null, null, null, null]);
  });
});

describe("the Blind review rows of the ? overlay", () => {
  it("are two display rows for blind review only", () => {
    const rows = SHORTCUTS.filter((s) => s.group === "Blind review");
    expect(rows.map((s) => [s.keys.join(" "), s.label])).toEqual([
      ["1 2 3", "Answer the claim"],
      ["e", "Set the claim aside"],
    ]);
    for (const s of rows) expect(s).toMatchObject({ display: true, pages: ["review"] });
    expect(shownShortcuts("review", false).filter((s) => s.group === "Blind review")).toHaveLength(2);
    expect(shownShortcuts("sample", false).some((s) => s.group === "Blind review")).toBe(false);
  });

  it("know blind review from its path, and not its run frame", () => {
    expect(shortcutPage("/studies/st4dy7ab/review")).toBe("review");
    expect(shortcutPage("/studies/st4dy7ab/review/samples/101")).toBeNull();
    expect(shortcutPage("/studies/st4dy7ab")).toBeNull();
  });
});

describe("reading mode's rows and key", () => {
  it("reads f as reading mode, also after a g that completes nothing", () => {
    expect(read(["f"])).toEqual(["reading"]);
    expect(read(["g", "f"])).toEqual([null, "reading"]);
  });
  it("are listed in the Write-up group on documents only, also on a share link", () => {
    const labels = (rows: { label: string }[]) => rows.map((s) => s.label);
    expect(labels(shownShortcuts("writeup", false))).toEqual(expect.arrayContaining(["Enter or leave reading mode", "Leave reading mode"]));
    expect(labels(shownShortcuts("writeup", true))).toEqual(expect.arrayContaining(["Enter or leave reading mode", "Leave reading mode"]));
    expect(labels(shownShortcuts("run", false))).not.toContain("Enter or leave reading mode");
    expect(labels(shownShortcuts("run", false))).not.toContain("Leave reading mode");
    expect(SHARED_ACTIONS.has("reading")).toBe(true);
  });
});

describe("SHARED_ACTIONS", () => {
  it("keeps a share link's pages to reading: nothing that leads outside the link or writes", () => {
    for (const action of ["go.run", "go.search", "go.interventions", "search", "sample.next", "sample.prev", "highlight", "share"] as const) expect(SHARED_ACTIONS.has(action), action).toBe(false);
    for (const action of ["message.next", "message.prev", "range.next", "range.clear", "event.next", "branch.prev", "tab.1", "comment", "copy.link", "help"] as const) expect(SHARED_ACTIONS.has(action), action).toBe(true);
  });
});

describe("isTyping", () => {
  it("is true in text fields and editable content", () => {
    expect(isTyping({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTyping({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isTyping({ tagName: "input", type: "" })).toBe(true);
    expect(isTyping({ tagName: "SELECT" })).toBe(true);
    expect(isTyping({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });
  it("is false on checkboxes, buttons, links and nothing", () => {
    expect(isTyping({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTyping({ tagName: "BUTTON" })).toBe(false);
    expect(isTyping({ tagName: "A" })).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});

describe("step", () => {
  const events = [false, true, false, false, true, false];
  it("finds the next and previous match", () => {
    expect(step(events, 0, 1)).toBe(1);
    expect(step(events, 1, 1)).toBe(4);
    expect(step(events, 4, 1)).toBeNull();
    expect(step(events, 4, -1)).toBe(1);
    expect(step(events, 1, -1)).toBeNull();
  });
  it("starts at the top going forward and at the bottom going back", () => {
    expect(step(events, -1, 1)).toBe(1);
    expect(step(events, -1, -1)).toBe(4);
    expect(step([], -1, 1)).toBeNull();
  });
});

describe("neighbour", () => {
  const branches = ["branch-0", "branch-1", "branch-2"];
  it("moves one step and stops at the ends", () => {
    expect(neighbour(branches, "branch-1", 1)).toBe("branch-2");
    expect(neighbour(branches, "branch-1", -1)).toBe("branch-0");
    expect(neighbour(branches, "branch-2", 1)).toBeNull();
    expect(neighbour(branches, "branch-0", -1)).toBeNull();
  });
  it("starts at an end from nowhere", () => {
    expect(neighbour(branches, null, 1)).toBe("branch-0");
    expect(neighbour(branches, "gone", -1)).toBe("branch-2");
    expect(neighbour([], "x", 1)).toBeNull();
  });
});

describe("nextSameLevel", () => {
  const order = [
    { id: 1, level: "clean" },
    { id: 2, level: "dirty" },
    { id: 3, level: "clean" },
    { id: 4, level: "notice" },
    { id: 5, level: "dirty" },
  ];
  it("opens the next sample with the same level, wrapping around", () => {
    expect(nextSameLevel(order, 1)).toBe(3);
    expect(nextSameLevel(order, 3)).toBe(1);
    expect(nextSameLevel(order, 2)).toBe(5);
    expect(nextSameLevel(order, 5)).toBe(2);
  });
  it("has nowhere to go when no other sample has the level", () => {
    expect(nextSameLevel(order, 4)).toBeNull();
    expect(nextSameLevel(order, 99)).toBeNull();
    expect(nextSameLevel([{ id: 1, level: null }], 1)).toBeNull();
  });
  it("moves to the next sample when the server sends no levels", () => {
    const plain = [1, 2, 3].map((id) => ({ id, level: null }));
    expect(nextSameLevel(plain, 1)).toBe(2);
    expect(nextSameLevel(plain, 3)).toBe(1);
  });
  it("goes back with delta -1 (E), wrapping around", () => {
    expect(nextSameLevel(order, 3, -1)).toBe(1);
    expect(nextSameLevel(order, 1, -1)).toBe(3);
    expect(nextSameLevel(order, 2, -1)).toBe(5);
    expect(nextSameLevel(order, 4, -1)).toBeNull();
    expect(nextSameLevel([1, 2, 3].map((id) => ({ id, level: null })), 1, -1)).toBe(3);
  });
});

describe("queueSteps", () => {
  const order = [
    { id: 1, level: "clean" },
    { id: 2, level: "dirty" },
    { id: 3, level: "clean" },
    { id: 4, level: "notice" },
    { id: 5, level: "dirty" },
    { id: 6, level: "dirty" },
  ];
  it("steps through the queue's samples in grid order", () => {
    expect(queueSteps(order, 5, "dirty")).toEqual({ ids: [2, 5, 6], at: 1, before: 2, after: 6 });
  });
  it("stops at the queue's ends instead of wrapping (the bar and the keys alike)", () => {
    expect(queueSteps(order, 2, "dirty")).toMatchObject({ at: 0, before: null, after: 5 });
    expect(queueSteps(order, 6, "dirty")).toMatchObject({ at: 2, before: 5, after: null });
    expect(queueSteps(order, 4, "notice")).toMatchObject({ at: 0, before: null, after: null });
  });
  it("from a sample outside the queue opens the queue's first sample, whatever its own level", () => {
    // sample 1 is clean: in the dirty queue, e goes to the first dirty sample, never to the next clean one
    expect(queueSteps(order, 1, "dirty")).toEqual({ ids: [2, 5, 6], at: -1, before: null, after: 2 });
    expect(queueSteps(order, 3, "notice")).toMatchObject({ at: -1, before: null, after: 4 });
  });
  it("has nothing to open in an empty queue", () => {
    expect(queueSteps(order, 1, "unknown")).toEqual({ ids: [], at: -1, before: null, after: null });
    expect(queueSteps([], 1, "dirty")).toEqual({ ids: [], at: -1, before: null, after: null });
  });
});

describe("healthQueue", () => {
  it("reads health:<level> and ignores anything else", () => {
    expect(healthQueue("health:dirty")).toBe("dirty");
    expect(healthQueue("health:notice")).toBe("notice");
    expect(healthQueue("health:warning")).toBe("notice");
    expect(healthQueue("health:problem")).toBe("dirty");
    expect(healthQueue("health:unflagged")).toBe("clean");
    expect(healthQueue("health:clean")).toBe("clean");
    expect(healthQueue("health:bad")).toBeNull();
    expect(healthQueue("tag:x")).toBeNull();
    expect(healthQueue(null)).toBeNull();
  });
});

describe("growRange", () => {
  const seqs = [0, 1, 2, 4, 5];
  it("grows a single message down or up", () => {
    expect(growRange(seqs, { from: 2, to: 2 }, null, 1)).toEqual({ from: 2, to: 4 });
    expect(growRange(seqs, { from: 2, to: 2 }, null, -1)).toEqual({ from: 1, to: 2 });
  });
  it("moves the end away from the anchor, shrinking back through it", () => {
    expect(growRange(seqs, { from: 1, to: 4 }, 1, 1)).toEqual({ from: 1, to: 5 });
    expect(growRange(seqs, { from: 1, to: 4 }, 1, -1)).toEqual({ from: 1, to: 2 });
    expect(growRange(seqs, { from: 1, to: 2 }, 2, -1)).toEqual({ from: 0, to: 2 });
    expect(growRange(seqs, { from: 1, to: 2 }, 2, 1)).toEqual({ from: 2, to: 2 });
  });
  it("stops at the ends and without a range", () => {
    expect(growRange(seqs, { from: 4, to: 5 }, 4, 1)).toBeNull();
    expect(growRange(seqs, { from: 0, to: 0 }, null, -1)).toBeNull();
    expect(growRange(seqs, null, null, 1)).toBeNull();
  });
});
