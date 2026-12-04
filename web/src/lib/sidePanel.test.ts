import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  availableTabs,
  closePanel,
  currentRegistration,
  decidePanel,
  defaultOpen,
  defaultTab,
  endPanelExit,
  followPanelParam,
  loadPanelChoice,
  openPanel,
  pageRegistered,
  panelDecides,
  panelView,
  providePanelTabs,
  readPanelParams,
  registerPanel,
  resetPanel,
  setPanelFallback,
  setPanelNavigator,
  setTabCount,
  tabCount,
  takeAsk,
  takePanelFocus,
  togglePanel,
  type PanelRegistration,
} from "./sidePanel";
import { isReading, resetReading, setReading } from "./reading";

const run = (extra: Partial<PanelRegistration> = {}): PanelRegistration => ({
  kind: "run",
  scope: { run: "k7q2m4xa" },
  context: { type: "run", id: "k7q2m4xa", url: "/runs/k7q2m4xa", label: "nightly" },
  details: [{ id: "run-findings", title: "Findings", body: null }],
  ...extra,
});

/** A window with a working (or throwing) localStorage, the given width and an address. */
function fakeWindow(width: number, opts: { throws?: boolean; search?: string } = {}) {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => {
      if (opts.throws) throw new Error("blocked");
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (opts.throws) throw new Error("blocked");
      store.set(k, v);
    },
  };
  vi.stubGlobal("window", { innerWidth: width, localStorage: storage, location: { search: opts.search ?? "", pathname: "/runs/k7q2m4xa", hash: "" } });
  return store;
}

beforeEach(() => resetPanel());
afterEach(() => vi.unstubAllGlobals());

describe("panelDecides", () => {
  it("decides on a new page and when the page's own registration arrives, not when it changes kind", () => {
    expect(panelDecides({ pathname: "", registered: false }, "/studies/s", false)).toBe(true);
    expect(panelDecides({ pathname: "/studies/s", registered: false }, "/studies/s", true)).toBe(true);
    // the study's Transcript tab registers a sample on the same page: the panel stays as it is
    expect(panelDecides({ pathname: "/studies/s", registered: true }, "/studies/s", true)).toBe(false);
    expect(panelDecides({ pathname: "/studies/s", registered: true }, "/studies/s", false)).toBe(false);
    expect(panelDecides({ pathname: "/studies/s", registered: true }, "/samples/1", true)).toBe(true);
  });
  it("takes a page's registration while the scope waits for /api/me, and none outside a scope", () => {
    const reg = registerPanel(run());
    expect(currentRegistration()).toBeNull();
    setPanelFallback(undefined, true);
    expect(currentRegistration()?.kind).toBe("run");
    expect(pageRegistered()).toBe(true);
    setPanelFallback(undefined);
    expect(currentRegistration()).toBeNull();
    reg.remove();
  });
  it("counts the project's default as no page registration", () => {
    setPanelFallback("p");
    expect(pageRegistered()).toBe(false);
    registerPanel(run());
    expect(pageRegistered()).toBe(true);
    setPanelFallback(undefined);
  });
});

describe("defaultOpen", () => {
  it("never opens by itself at 1100px and under", () => {
    for (const kind of ["home", "sample", "run"] as const) {
      expect(defaultOpen(kind, 1100, true, true)).toBe(false);
      expect(defaultOpen(kind, 390, null)).toBe(false);
    }
  });
  it("starts closed on every kind of page until the viewer opens it", () => {
    for (const kind of ["home", "sample", "list", "run", "study", "writeup", "other"] as const) expect(defaultOpen(kind, 1280, null)).toBe(false);
  });
  it("takes the page's default over the kind's, and the stored choice over both", () => {
    expect(defaultOpen("study", 1280, null, false)).toBe(false);
    expect(defaultOpen("run", 1280, null, true)).toBe(true);
    expect(defaultOpen("home", 1280, null, false)).toBe(false);
    expect(defaultOpen("home", 1280, false, true)).toBe(false);
    expect(defaultOpen("run", 1280, true, false)).toBe(true);
  });
});

describe("readPanelParams", () => {
  it("reads the tab and keeps thread, comment and ask", () => {
    expect(readPanelParams("?panel=threads&thread=message%3A12&comment=4&tab=x")).toEqual({ tab: "threads", keep: { thread: "message:12", comment: "4" } });
    expect(readPanelParams("?panel=ask&ask=9")).toEqual({ tab: "ask", keep: { ask: "9" } });
    expect(readPanelParams("?panel=details")).toEqual({ tab: "details", keep: {} });
  });
  it("ignores an unknown tab and an absent one", () => {
    expect(readPanelParams("?panel=notes").tab).toBeUndefined();
    expect(readPanelParams("").tab).toBeUndefined();
  });
});

describe("storage", () => {
  it("reads the stored choice per kind", () => {
    const store = fakeWindow(1280);
    store.set("cosmos.panel.run", "open");
    store.set("cosmos.panel.sample", "closed");
    store.set("cosmos.panel.home", "maybe");
    expect(loadPanelChoice("run")).toBe(true);
    expect(loadPanelChoice("sample")).toBe(false);
    expect(loadPanelChoice("home")).toBeNull();
  });
  it("falls back to the defaults when storage fails or there is none", () => {
    expect(loadPanelChoice("run")).toBeNull(); // no window
    fakeWindow(1280, { throws: true });
    expect(loadPanelChoice("run")).toBeNull();
    setPanelFallback("ma-auto-evals");
    registerPanel(run());
    expect(() => openPanel("details")).not.toThrow();
    expect(() => closePanel()).not.toThrow();
  });
  it("remembers the viewer's choice above 1100px only", () => {
    const store = fakeWindow(1280);
    setPanelFallback("ma-auto-evals");
    registerPanel(run());
    openPanel("details");
    expect(store.get("cosmos.panel.run")).toBe("open");
    closePanel();
    expect(store.get("cosmos.panel.run")).toBe("closed");
    const narrow = fakeWindow(1000);
    openPanel("details");
    expect(narrow.size).toBe(0);
  });
});

describe("tabs", () => {
  const none = { threads: false, ask: false };
  it("are not available without content", () => {
    expect(availableTabs(null, { threads: true, ask: true })).toEqual([]);
    expect(availableTabs(run({ details: [] }), none)).toEqual([]);
    expect(availableTabs(run(), none)).toEqual(["details"]);
    expect(availableTabs(run(), { threads: true, ask: true })).toEqual(["threads", "ask", "details"]);
    expect(availableTabs(run({ details: undefined }), { threads: true, ask: false })).toEqual(["threads"]);
  });
  it("show Threads and Ask on a held page, with the hold in their place", () => {
    expect(availableTabs(run({ hold: "veiled", details: undefined }), none)).toEqual(["threads", "ask"]);
  });
  it("default to Threads, else Details", () => {
    expect(defaultTab(["threads", "ask", "details"])).toBe("threads");
    expect(defaultTab(["ask", "details"])).toBe("details");
    expect(defaultTab(["ask"])).toBe("ask");
  });
  it("count open threads, hidden at 0, while unknown and while held", () => {
    expect(tabCount(3, false)).toBe(3);
    expect(tabCount(0, false)).toBeUndefined();
    expect(tabCount(null, false)).toBeUndefined();
    expect(tabCount(3, true)).toBeUndefined();
    setPanelFallback("ma-auto-evals");
    providePanelTabs({ threads: true, ask: false });
    const page = registerPanel(run());
    setTabCount("threads", 4);
    expect(panelView().count).toBe(4);
    page.update(run({ hold: "veiled" }));
    expect(panelView().count).toBeUndefined();
  });
});

describe("registrations", () => {
  it("the newest wins and unmounting restores the previous one", () => {
    expect(currentRegistration()).toBeNull(); // outside a project's scope
    setPanelFallback("ma-auto-evals");
    expect(currentRegistration()).toMatchObject({ kind: "other", scope: { project: "ma-auto-evals" }, context: { type: "project", label: "this project" } });
    const a = registerPanel(run());
    const b = registerPanel(run({ kind: "sample" }));
    expect(currentRegistration()?.kind).toBe("sample");
    b.remove();
    expect(currentRegistration()?.kind).toBe("run");
    a.remove();
    expect(currentRegistration()?.kind).toBe("other");
  });
  it("show nothing outside a project's scope", () => {
    registerPanel(run());
    expect(panelView().available).toEqual([]);
    openPanel("details");
    expect(panelView().open).toBe(false);
  });
});

describe("openPanel", () => {
  beforeEach(() => setPanelFallback("ma-auto-evals"));

  it("opens Details on a section and hands the target over once", () => {
    registerPanel(run());
    openPanel("details", "run-findings");
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
    expect(takePanelFocus()).toEqual({ focus: "marked", target: "run-findings" });
    expect(takePanelFocus()).toEqual({ focus: false, target: null });
  });
  it("puts a thread key in the URL and keeps an element id as the target", () => {
    providePanelTabs({ threads: true, ask: true });
    registerPanel(run({ kind: "sample" }));
    const seen: string[] = [];
    setPanelNavigator((mutate) => {
      const params = new URLSearchParams("tab=transcript");
      mutate(params);
      seen.push(params.toString());
    });
    openPanel("threads", "message:12");
    expect(seen).toEqual(["tab=transcript&panel=threads&thread=message%3A12"]);
    expect(takePanelFocus().target).toBe("message:12");
    openPanel("threads", "sample-highlights");
    expect(seen).toHaveLength(1);
    expect(takePanelFocus().target).toBe("sample-highlights");
  });
  it("moves focus to the tab, or to the marked element when opened with a question or a target", () => {
    providePanelTabs({ threads: true, ask: true });
    registerPanel(run());
    openPanel("details");
    expect(takePanelFocus().focus).toBe("tab");
    openPanel("ask", undefined, { ask: { text: "why?", send: false } });
    expect(takePanelFocus().focus).toBe("marked");
    openPanel("threads", "message:12");
    expect(takePanelFocus().focus).toBe("marked");
  });
  it("does nothing where the page fills no tab", () => {
    registerPanel(run({ details: [] }));
    openPanel("details", "run-findings");
    expect(panelView().open).toBe(false);
    expect(takePanelFocus()).toEqual({ focus: false, target: null });
  });
  it("opens the tab only for an unknown target", () => {
    registerPanel(run());
    openPanel("details", "nowhere");
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
  it("keeps a pending question for the Ask tab, once", () => {
    providePanelTabs({ threads: true, ask: true });
    registerPanel(run());
    openPanel("ask", undefined, { ask: { text: "why?", send: true } });
    expect(panelView()).toMatchObject({ open: true, tab: "ask" });
    expect(takeAsk()).toEqual({ text: "why?", send: true });
    expect(takeAsk()).toBeNull();
  });
  it("drops the target and the question while the page holds the panel", () => {
    registerPanel(run({ hold: "veiled" }));
    const navigate = vi.fn();
    setPanelNavigator(navigate);
    openPanel("threads", "claim:3");
    expect(panelView()).toMatchObject({ open: true, tab: "threads", held: true });
    expect(takePanelFocus()).toEqual({ focus: "tab", target: null });
    expect(navigate).not.toHaveBeenCalled();
    openPanel("ask", undefined, { ask: { text: "is it real?", send: true } });
    expect(takeAsk()).toBeNull();
  });
  it("falls back to the default tab when the asked one is not available", () => {
    registerPanel(run());
    openPanel("threads");
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
});

describe("closing and toggling", () => {
  beforeEach(() => setPanelFallback("ma-auto-evals"));

  it("closes through an exit and removes the panel's parameters", () => {
    fakeWindow(1280, { search: "?panel=threads&thread=a%3A1&comment=2&ask=3&tab=x" });
    registerPanel(run());
    const seen: string[] = [];
    setPanelNavigator((mutate) => {
      const params = new URLSearchParams(window.location.search);
      mutate(params);
      seen.push(params.toString());
    });
    openPanel("details");
    closePanel();
    expect(panelView()).toMatchObject({ open: false, leaving: true });
    expect(seen).toEqual(["tab=x"]);
    endPanelExit();
    expect(panelView().leaving).toBe(false);
  });
  it("toggles, and does nothing where no tab is filled", () => {
    registerPanel(run());
    togglePanel();
    expect(panelView().open).toBe(true);
    togglePanel();
    expect(panelView().open).toBe(false);
    resetPanel();
    setPanelFallback("ma-auto-evals");
    togglePanel();
    expect(panelView().open).toBe(false);
  });
});

describe("a new page", () => {
  beforeEach(() => setPanelFallback("ma-auto-evals"));

  it("opens as ?panel= says", () => {
    registerPanel(run());
    decidePanel("?panel=details", 390);
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
  it("starts closed, and opens by default only where the page asks, above 1100px", () => {
    fakeWindow(1280);
    registerPanel(run({ kind: "sample" }));
    decidePanel("", 1280);
    expect(panelView().open).toBe(false);
    registerPanel(run({ kind: "sample", defaultOpen: true }));
    decidePanel("", 1280);
    expect(panelView().open).toBe(true);
    decidePanel("", 1000);
    expect(panelView().open).toBe(false);
  });
  it("follows a ?panel= added on the same page", () => {
    registerPanel(run());
    decidePanel("", 1280);
    expect(panelView().open).toBe(false);
    followPanelParam("?panel=details");
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
});

describe("reading mode", () => {
  beforeEach(() => {
    resetReading();
    setPanelFallback("ma-auto-evals");
    registerPanel(run());
    setReading(true);
  });
  afterEach(() => setReading(false));

  it("ends when anything opens the panel", () => {
    openPanel("details", "run-findings");
    expect(isReading()).toBe(false);
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
  it("makes the toggle show a panel it hides, not close it; without it the toggle closes", () => {
    openPanel("details");
    setReading(true);
    togglePanel();
    expect(panelView().open).toBe(true);
    expect(isReading()).toBe(false);
    togglePanel();
    expect(panelView().open).toBe(false);
  });
  it("ends on a new page whose URL opens the panel, and stays on one that does not", () => {
    decidePanel("", 1400);
    expect(isReading()).toBe(true);
    decidePanel("?panel=details", 1400);
    expect(isReading()).toBe(false);
    expect(panelView().open).toBe(true);
  });
  it("ends when ?panel= is added on the same page", () => {
    decidePanel("", 1400);
    followPanelParam("?panel=details");
    expect(isReading()).toBe(false);
    expect(panelView()).toMatchObject({ open: true, tab: "details" });
  });
  it("stays on when the URL changes and its thread link does not", () => {
    decidePanel("?panel=threads&thread=block:x", 1400);
    setReading(true);
    followPanelParam("?panel=threads&thread=block:x");
    followPanelParam("?tab=writeup&panel=threads&thread=block:x");
    expect(isReading()).toBe(true);
    followPanelParam("?tab=writeup&panel=threads&thread=block:y");
    expect(isReading()).toBe(false);
  });
  it("is left alone by closing the panel", () => {
    closePanel();
    expect(isReading()).toBe(true);
  });
});
