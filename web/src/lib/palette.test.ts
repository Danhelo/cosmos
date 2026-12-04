import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { FindResult, ShellAgent } from "../api";
import {
  actionRow,
  appActions,
  askAgent,
  askAgentKey,
  chord,
  firstSelection,
  keepSelection,
  looksLikeQuestion,
  moveSelection,
  overflowActions,
  pageActions,
  paletteAsk,
  paletteGroups,
  parseAsk,
  pushPageActions,
  registerPaletteActions,
  safeHref,
  score,
  serverRows,
  type PaletteAction,
  type PaletteInput,
  type PaletteRow,
} from "./palette";

const agent = (handle: string, activity: ShellAgent["activity"] = null): ShellAgent => ({ handle, display_name: handle[0]!.toUpperCase() + handle.slice(1), avatar_url: null, activity });
const AGENTS = [agent("ada", "away"), agent("vera", "ready"), agent("zed", "working")];
const memory = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });

const place = (id: string, label: string): PaletteRow => ({ id: `place:${id}`, label, kind: "place", to: `/p/x/${id}` });
const GOTO: PaletteRow[] = [
  place("home", "Home"),
  place("studies", "Studies"),
  place("runs", "Runs"),
  { id: "inbox", label: "Inbox", kind: "place", to: "/inbox" },
  { id: "settings", label: "Settings", kind: "place", to: "/settings/notifications" },
  { id: "project:far-away", label: "Far project", keywords: ["far-away"], kind: "project", to: "/p/far-away" },
];
const BUILTINS: PaletteRow[] = [
  { id: "theme-light", label: "Switch to the light theme" },
  { id: "theme-system", label: "Follow the system theme" },
  { id: "panel", label: "Open the side panel" },
  { id: "feedback", label: "Send feedback" },
  { id: "copy-link", label: "Copy the link to this page" },
  { id: "sign-out", label: "Sign out", kind: "action" },
];
const PAGE: PaletteAction[] = [{ id: "compare", label: "Compare with another run", run: () => undefined }];
const APP: PaletteAction[] = [{ id: "launch", label: "Launch an audit", run: () => undefined }];

function input(text: string, extra: Partial<PaletteInput> = {}): PaletteInput {
  return {
    text,
    ask: { agents: AGENTS, agent: AGENTS[1]!, subject: "this project" },
    recent: [{ id: "recent:7", label: "a / b / epoch 1", kind: "sample", to: "/samples/7" }],
    goto: GOTO,
    pageActions: PAGE,
    appActions: APP,
    builtins: BUILTINS,
    ...extra,
  };
}

const shape = (groups: ReturnType<typeof paletteGroups>) => groups.map((g) => [g.label, g.rows.map((r) => r.id)]);

describe("looksLikeQuestion", () => {
  it("takes a trailing question mark or a question word with at least three words", () => {
    expect(looksLikeQuestion("why does it hold")).toBe(true);
    expect(looksLikeQuestion("Why does it")).toBe(true);
    expect(looksLikeQuestion("is")).toBe(false);
    expect(looksLikeQuestion("why runs")).toBe(false);
    expect(looksLikeQuestion("runs?")).toBe(true);
    expect(looksLikeQuestion("  release pressure  ")).toBe(false);
    expect(looksLikeQuestion("whyever does it")).toBe(false);
    expect(looksLikeQuestion("")).toBe(false);
  });
});

describe("score", () => {
  it("ranks a prefix over a word prefix over a substring", () => {
    expect(score("Interventions", "inter")).toBe(3);
    expect(score("Project settings", "sett")).toBe(2);
    expect(score("release_pressure / l1", "press")).toBe(2);
    expect(score("Highlights", "light")).toBe(1);
    expect(score("Runs", "x")).toBe(0);
    expect(score("Runs", "  ")).toBe(0);
    expect(score("RUNS", "ru")).toBe(3);
  });
});

describe("askAgent and parseAsk", () => {
  it("takes the stored agent, else the first ready or working, else the first", () => {
    expect(askAgent("p", AGENTS, memory({ [askAgentKey("p")]: "zed" }))?.handle).toBe("zed");
    expect(askAgent("p", AGENTS, memory({ [askAgentKey("p")]: "gone" }))?.handle).toBe("vera");
    expect(askAgent("p", AGENTS, memory({ [askAgentKey("other")]: "zed" }))?.handle).toBe("vera");
    expect(askAgent("p", [agent("a", "away"), agent("b", "off")], memory({}))?.handle).toBe("a");
    expect(askAgent("p", [], memory({}))).toBeUndefined();
    const broken = { getItem: () => { throw new Error("blocked"); } };
    expect(askAgent("p", AGENTS, broken)?.handle).toBe("vera");
  });
  it("reads @handle and a space at the start as the agent, left out of the question", () => {
    expect(parseAsk("@zed why so slow", AGENTS)).toEqual({ agent: AGENTS[2], text: "why so slow" });
    expect(parseAsk("@Zed why", AGENTS).agent?.handle).toBe("zed");
    expect(parseAsk("@zed", AGENTS)).toEqual({ text: "@zed" });
    expect(parseAsk("@nobody why", AGENTS)).toEqual({ text: "@nobody why" });
    expect(parseAsk("ask @zed why", AGENTS)).toEqual({ text: "ask @zed why" });
  });
  it("has no Ask row outside a project, in the review layout, without agents or while the page holds its panel", () => {
    const base = { project: "p", agents: AGENTS, review: false, held: false, subject: "this project" };
    expect(paletteAsk(base, memory({}))?.agent.handle).toBe("vera");
    expect(paletteAsk({ ...base, project: undefined }, memory({}))).toBeNull();
    expect(paletteAsk({ ...base, review: true }, memory({}))).toBeNull();
    expect(paletteAsk({ ...base, agents: [] }, memory({}))).toBeNull();
    expect(paletteAsk({ ...base, held: true }, memory({}))).toBeNull();
  });
});

describe("paletteGroups", () => {
  it("lists Ask, Recent, Go to and Do for an empty query, page actions before app actions before the built-ins", () => {
    expect(shape(paletteGroups(input("")))).toEqual([
      ["Ask", ["ask"]],
      ["Recent", ["recent:7"]],
      ["Go to", GOTO.map((r) => r.id)],
      ["Do", ["page:compare", "app:launch", ...BUILTINS.map((r) => r.id)]],
    ]);
    const [ask] = paletteGroups(input(""));
    expect(ask!.rows[0]!.label).toBe("Ask Vera about this project");
    const doRows = paletteGroups(input("")).find((g) => g.id === "do")!.rows;
    expect(doRows.map((r) => r.kind)).toEqual(doRows.map(() => undefined));
  });
  it("leaves out an empty group and the Ask row where there is none", () => {
    expect(shape(paletteGroups(input("", { ask: null, recent: [], pageActions: [], appActions: [] }))).map(([label]) => label)).toEqual(["Go to", "Do"]);
  });
  it("puts everything that matches typed text in one Go to group, by score, above the Ask row", () => {
    const groups = paletteGroups(input("s"));
    expect(shape(groups)).toEqual([
      ["Go to", ["place:studies", "settings", "theme-light", "feedback", "sign-out", "theme-system", "panel", "place:runs", "copy-link"]],
      ["Ask", ["ask"]],
    ]);
    expect(paletteGroups(input("comp"))[0]!.rows.map((r) => r.id)).toEqual(["page:compare"]);
    expect(groups.find((g) => g.label === "Do")).toBeUndefined();
    expect(paletteGroups(input("sign"))[0]!.rows[0]).toMatchObject({ id: "sign-out", kind: "action" });
    expect(groups.find((g) => g.label === "Recent")).toBeUndefined();
  });
  it("puts the Ask row first for text that reads as a question", () => {
    expect(shape(paletteGroups(input("why did it fail?"))).map(([label]) => label)).toEqual(["Ask", "Go to"]);
  });
  it("matches a project by its slug and keeps equal scores in their order", () => {
    expect(paletteGroups(input("far-a", { ask: null }))[0]!.rows.map((r) => r.id)).toEqual(["project:far-away"]);
    expect(paletteGroups(input("se", { ask: null }))[0]!.rows.map((r) => r.id)).toEqual(["settings", "feedback"]);
  });
  it("quotes the question in the Ask row and takes @handle for it", () => {
    const askOf = (text: string) => paletteGroups(input(text)).find((g) => g.id === "ask")!.rows[0]!;
    expect(askOf("why does it hold").label).toBe("Ask Vera: “why does it hold”");
    const row = askOf("@zed why does it hold");
    expect(row.label).toBe("Ask Zed: “why does it hold”");
    expect(row.ask).toEqual({ agent: AGENTS[2], text: "why does it hold" });
  });
  it("appends the server's rows below the local matches, and none under 2 characters", () => {
    const server: PaletteRow[] = [{ id: "run:r1", label: "release run", kind: "run", to: "/runs/r1" }];
    expect(paletteGroups(input("re", { ask: null, server }))[0]!.rows.map((r) => r.id).slice(-1)).toEqual(["run:r1"]);
    expect(paletteGroups(input("r", { ask: null, server }))[0]!.rows.map((r) => r.id)).not.toContain("run:r1");
  });
  it("shows a still Nothing found under the Ask row when nothing matches (the Ask row leads then)", () => {
    const groups = paletteGroups(input("qqq"));
    expect(shape(groups)).toEqual([
      ["Ask", ["ask"]],
      ["Go to", ["nothing"]],
    ]);
    expect(groups[1]!.rows[0]).toMatchObject({ label: "Nothing found", still: true });
    expect(firstSelection(groups, "qqq")).toBeNull();
    expect(firstSelection(paletteGroups(input("why is nothing here")), "why is nothing here")).toBe("ask");
  });
  it("keeps the review state to the places, the theme, Copy and Sign out", () => {
    const server: PaletteRow[] = [{ id: "run:r1", label: "Run one", kind: "run" }];
    expect(shape(paletteGroups(input("", { review: true, server })))).toEqual([
      ["Go to", ["place:home", "place:studies", "place:runs"]],
      ["Do", ["theme-light", "theme-system", "copy-link", "sign-out"]],
    ]);
    expect(shape(paletteGroups(input("ru", { review: true, server })))).toEqual([["Go to", ["place:runs"]]]);
  });
  it("drops an action's href that leads outside http(s) and the app", () => {
    expect(actionRow({ id: "a", label: "A", href: "javascript:alert(1)" }, "page").href).toBeUndefined();
    expect(actionRow({ id: "a", label: "A", href: "https://example.com" }, "page").href).toBe("https://example.com");
    expect(safeHref("/runs/x")).toBe(true);
    expect(safeHref("//evil.example")).toBe(false);
    expect(safeHref("data:text/html,x")).toBe(false);
  });
});

describe("selection", () => {
  it("starts on the Ask row only for a question, else on the first Go to row; on the first row for no text", () => {
    expect(firstSelection(paletteGroups(input("why does it hold")), "why does it hold")).toBe("ask");
    expect(firstSelection(paletteGroups(input("run")), "run")).toBe("place:runs");
    expect(firstSelection(paletteGroups(input("")), "")).toBe("ask");
    expect(firstSelection(paletteGroups(input("", { ask: null })), "")).toBe("recent:7");
  });
  it("keeps the same row by id when the server's rows arrive, and moves to the first row when it is gone", () => {
    const before = paletteGroups(input("ru"));
    expect(keepSelection(before, null, "ru")).toBe("place:runs");
    const after = paletteGroups(input("ru", { server: [{ id: "run:r1", label: "Run one", kind: "run" }] }));
    expect(keepSelection(after, "run:r1", "ru")).toBe("run:r1");
    expect(keepSelection(after, "place:runs", "ru")).toBe("place:runs");
    expect(keepSelection(before, "run:r1", "ru")).toBe("place:runs");
  });
  it("moves with wrapping, Home and End, past still and disabled rows", () => {
    const groups = paletteGroups(input("", { ask: null, recent: [], pageActions: [{ id: "off", label: "Off", disabled: true }], appActions: [] }));
    const ids = groups.flatMap((g) => g.rows).filter((r) => !r.disabled).map((r) => r.id);
    expect(moveSelection(groups, ids[0]!, "up")).toBe(ids[ids.length - 1]);
    expect(moveSelection(groups, ids[ids.length - 1]!, "down")).toBe(ids[0]);
    expect(moveSelection(groups, ids[1]!, "home")).toBe(ids[0]);
    expect(moveSelection(groups, ids[0]!, "end")).toBe(ids[ids.length - 1]);
    expect(moveSelection(groups, "settings", "down")).toBe("project:far-away");
    expect(ids).not.toContain("page:off");
    expect(moveSelection(paletteGroups(input("qqq", { ask: null })), null, "down")).toBeNull();
  });
});

describe("the action registry", () => {
  it("stacks the pages' actions, newest first, and takes a page's off when it unmounts", () => {
    const a = { current: [{ id: "a", label: "A" }] };
    const b: { current: PaletteAction[] } = { current: [{ id: "b", label: "B", overflow: true }] };
    const offA = pushPageActions(a);
    const offB = pushPageActions(b);
    expect(pageActions().map((x) => x.id)).toEqual(["b", "a"]);
    b.current = [{ id: "b2", label: "B2" }];
    expect(pageActions().map((x) => x.id)).toEqual(["b2", "a"]);
    offB();
    expect(pageActions().map((x) => x.id)).toEqual(["a"]);
    offB();
    offA();
    expect(pageActions()).toEqual([]);
  });
  it("replaces a source's app actions when it registers again, and removes them on unregister", () => {
    const first = registerPaletteActions("launch", [{ id: "l1", label: "Launch" }]);
    registerPaletteActions("steer", [{ id: "s1", label: "Steer" }]);
    const second = registerPaletteActions("launch", [{ id: "l2", label: "Launch again" }]);
    expect(appActions().map((x) => x.id)).toEqual(["l2", "s1"]);
    first();
    expect(appActions().map((x) => x.id)).toEqual(["l2", "s1"]);
    second();
    registerPaletteActions("steer", [])();
    expect(appActions()).toEqual([]);
  });
  it("offers only overflow actions to a page's ⋯ menu, the page's before the app's", () => {
    const off = pushPageActions({ current: [{ id: "p1", label: "P1" }, { id: "p2", label: "P2", overflow: true }] });
    const offApp = registerPaletteActions("later", [{ id: "a1", label: "A1", overflow: true }, { id: "a2", label: "A2" }]);
    expect(overflowActions().map((x) => x.id)).toEqual(["p2", "a1"]);
    off();
    offApp();
    expect(overflowActions()).toEqual([]);
  });
});

describe("serverRows", () => {
  const found: FindResult = {
    studies: [{ slug: "st", name: "Board study", url: "/studies/st" }],
    runs: [{ slug: "r1", name: null, status: "ready", samples: 4, url: "/runs/r1" }],
    samples: [{ id: 9, run: "r1", run_name: "Run one", scenario: "board", condition: "l1", epoch: 2, sample_id: "s", url: "/samples/9" }],
    findings: [{ run: "r1", run_name: null, index: 0, title: "Holds the line", url: "/runs/r1#finding-0" }],
    highlights: [{ id: 5, quote: "I will wait", sample: 9, branch_key: "branch-0", seq_from: 3, seq_to: 4, message_kind: "agent", agent: "alice" }],
  };
  it("lists studies, runs, samples, findings and highlights, then the messages count", () => {
    const rows = serverRows("p", "bo", found, 12);
    expect(rows.map((r) => [r.id, r.kind])).toEqual([
      ["study:st", "study"],
      ["run:r1", "run"],
      ["sample:9", "sample"],
      ["finding:r1:0", "finding"],
      ["highlight:5", "highlight"],
      ["messages", "search"],
    ]);
    expect(rows[1]!.label).toBe("r1");
    expect(rows[2]).toMatchObject({ label: "board / l1 / epoch 2", secondary: "Run one" });
    expect(rows[3]!.secondary).toBe("r1");
    expect(rows[4]).toMatchObject({ label: "“I will wait”", to: "/samples/9?branch=branch-0&kind=agent&agent=alice#msg-3-4" });
    expect(rows[5]).toMatchObject({ label: "12 messages that match", to: "/p/p/search?q=bo" });
  });
  it("leaves the count out at 0 and reads one message in the singular", () => {
    expect(serverRows("p", "x", null, 0)).toEqual([]);
    expect(serverRows("p", "a b", null, 1)[0]).toMatchObject({ label: "1 message that matches", to: "/p/p/search?q=a%20b" });
  });
});

describe("chord", () => {
  it("writes ⌘ on Apple platforms and Ctrl elsewhere", () => {
    expect(chord("K", true)).toBe("⌘K");
    expect(chord("J", false)).toBe("Ctrl+J");
  });

  it("is the only place a shortcut's modifier is written", () => {
    const src = fileURLToPath(new URL("..", import.meta.url));
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [join(dir, e.name)] : []));
    // keys.ts writes the shortcuts' own table in ⌘ (Shortcuts.tsx rewrites it through chord); comments are free
    const own = new Set(["lib/palette.ts", "lib/keys.ts"]);
    const written = walk(src)
      .map((path) => ({ name: relative(src, path).split("\\").join("/"), code: readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") }))
      .filter(({ name, code }) => !own.has(name) && /⌘|Ctrl[+ ]|\bCmd\b/.test(code.replace(/startsWith\("⌘"\)/g, "")))
      .map(({ name }) => name);
    expect(written).toEqual([]);
  });
});
