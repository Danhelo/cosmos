import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endReadingForPanelLink, isFramePath, isReading, parseReading, READING_KEY, readingOffered, readingShown, resetReading, setReading, subscribeReading } from "./reading";

/** A window with a sessionStorage that works or throws, at an address. */
function fakeWindow(opts: { throws?: boolean; stored?: string; path?: string; key?: string } = {}) {
  const store = new Map<string, string>(opts.stored ? [[READING_KEY, opts.stored]] : []);
  const guard = () => {
    if (opts.throws) throw new Error("blocked");
  };
  const sessionStorage = {
    getItem: (k: string) => (guard(), store.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void store.set(k, v)),
    removeItem: (k: string) => (guard(), void store.delete(k)),
  };
  const [pathname, search = ""] = (opts.path ?? "/pages/12").split(/(?=\?)/);
  vi.stubGlobal("window", { sessionStorage, location: { pathname, search }, history: { state: { key: opts.key ?? "k1" } } });
  return store;
}

beforeEach(() => {
  fakeWindow();
  resetReading();
});
afterEach(() => vi.unstubAllGlobals());

describe("readingOffered", () => {
  it("is offered on reports, images, HTML frames, pages and a study's Write-up tab, also on a share link", () => {
    expect(readingOffered("/runs/r1/reports/writeup.md", "")).toBe(true);
    expect(readingOffered("/runs/r1/reports/fig.png", "")).toBe(true);
    expect(readingOffered("/runs/r1/reports/report.html", "")).toBe(true);
    expect(readingOffered("/pages/12", "")).toBe(true);
    expect(readingOffered("/s/tok/pages/12", "")).toBe(true);
    expect(readingOffered("/studies/s1", "?tab=writeup")).toBe(true);
    expect(readingOffered("/s/tok/studies/s1", "?tab=writeup")).toBe(true);
  });
  it("is not offered on the editor, Claims, blind review, samples or runs", () => {
    expect(readingOffered("/pages/new", "")).toBe(false);
    expect(readingOffered("/pages/12/edit", "")).toBe(false);
    expect(readingOffered("/studies/s1", "?tab=claims")).toBe(false);
    expect(readingOffered("/studies/s1", "")).toBe(false);
    expect(readingOffered("/studies/s1/review", "?tab=writeup")).toBe(false);
    expect(readingOffered("/samples/3", "")).toBe(false);
    expect(readingOffered("/runs/r1", "")).toBe(false);
  });
});

describe("readingShown", () => {
  it("is drawn only when on, offered and not on a phone", () => {
    for (const on of [false, true]) {
      for (const offered of [false, true]) {
        for (const phone of [false, true]) expect(readingShown(on, offered, phone)).toBe(on && offered && !phone);
      }
    }
  });
});

describe("parseReading", () => {
  it("accepts only on", () => {
    expect(parseReading("on")).toBe(true);
    for (const text of [null, "", "off", "true", "1", "ON"]) expect(parseReading(text)).toBe(false);
  });
});

describe("isFramePath", () => {
  it("knows an HTML report by its extension", () => {
    expect(isFramePath("a/report.html")).toBe(true);
    expect(isFramePath("x.HTM")).toBe(true);
    expect(isFramePath("a.md")).toBe(false);
    expect(isFramePath("html/a.png")).toBe(false);
  });
});

describe("setReading", () => {
  it("keeps the flag in sessionStorage for the tab, and starts from it", () => {
    const store = fakeWindow();
    resetReading();
    expect(isReading()).toBe(false);
    setReading(true);
    expect(store.get(READING_KEY)).toBe("on");
    setReading(false);
    expect(store.has(READING_KEY)).toBe(false);
    fakeWindow({ stored: "on" });
    resetReading();
    expect(isReading()).toBe(true);
  });
  it("lasts for the page load when storage throws", () => {
    fakeWindow({ throws: true, stored: "on" });
    resetReading();
    expect(isReading()).toBe(false);
    setReading(true);
    expect(isReading()).toBe(true);
    setReading(false);
    expect(isReading()).toBe(false);
  });
  it("calls its listeners once per change and not for a repeated value", () => {
    const listener = vi.fn();
    const stop = subscribeReading(listener);
    setReading(true);
    setReading(true);
    expect(listener).toHaveBeenCalledTimes(1);
    setReading(false);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    setReading(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("endReadingForPanelLink", () => {
  it("ends the mode, and does nothing while it is off", () => {
    const listener = vi.fn();
    subscribeReading(listener);
    endReadingForPanelLink();
    expect(listener).not.toHaveBeenCalled();
    setReading(true);
    endReadingForPanelLink();
    expect(isReading()).toBe(false);
  });
  it("keeps it on the page the tab was reloaded on, and ends it elsewhere", () => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] });
    fakeWindow({ stored: "on", path: "/pages/12?panel=threads&thread=block:x" });
    resetReading();
    endReadingForPanelLink();
    expect(isReading()).toBe(true);
    fakeWindow({ stored: "on", path: "/pages/13?panel=threads" });
    endReadingForPanelLink();
    expect(isReading()).toBe(false);
  });
  it("ends it on a link to the address the tab was reloaded on (a new history entry)", () => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] });
    fakeWindow({ stored: "on", path: "/pages/12?panel=threads", key: "k1" });
    resetReading();
    fakeWindow({ stored: "on", path: "/pages/12?panel=threads", key: "k2" });
    endReadingForPanelLink();
    expect(isReading()).toBe(false);
  });
  it("ends it on a page opened by a link, whatever its address", () => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "navigate" }] });
    fakeWindow({ stored: "on", path: "/pages/12?panel=threads" });
    resetReading();
    endReadingForPanelLink();
    expect(isReading()).toBe(false);
  });
});
