import { describe, expect, it } from "vitest";
import { anchorSelector, anchorY, createScrollStore, entryKey, focusLocator, registerReveal, RESTORE_MS, restoreAction, restoreReady, revealFor, scrolledRecord, SETTLE_FRAMES, type ScrollRecord } from "./scrollMemory";

const rec = (y: number): ScrollRecord => ({ y, h: 3000, a: null, f: null });

function fakeStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set("cosmos.scroll", initial);
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe("restoreAction", () => {
  const base = { type: "POP" as const, first: false, documentNav: "navigate", pathChanged: true, hasRecord: true };
  it("restores a document load only by Back, Forward or reload, with a record", () => {
    expect(restoreAction({ ...base, first: true })).toBe("none");
    expect(restoreAction({ ...base, first: true, documentNav: "back_forward" })).toBe("restore");
    expect(restoreAction({ ...base, first: true, documentNav: "reload" })).toBe("restore");
    expect(restoreAction({ ...base, first: true, documentNav: "reload", hasRecord: false })).toBe("none");
  });
  it("restores Back and Forward, and starts a page without a record at the top", () => {
    expect(restoreAction(base)).toBe("restore");
    expect(restoreAction({ ...base, pathChanged: false })).toBe("restore");
    expect(restoreAction({ ...base, hasRecord: false })).toBe("top");
    expect(restoreAction({ ...base, hasRecord: false, pathChanged: false })).toBe("none");
  });
  it("starts a new page at the top, and leaves a tab, a hash and a replace alone", () => {
    expect(restoreAction({ ...base, type: "PUSH" })).toBe("top");
    expect(restoreAction({ ...base, type: "PUSH", pathChanged: false })).toBe("none");
    expect(restoreAction({ ...base, type: "REPLACE" })).toBe("none");
  });
});

describe("restoreReady", () => {
  const base = { idle: true, hasAnchor: true, anchorFound: true, contentBottom: 1800, y: 1000, viewport: 800, settled: 0, elapsed: 100 };
  it("waits while the route's placeholders show", () => {
    expect(restoreReady({ ...base, idle: false })).toBe("wait");
  });
  it("waits for the anchor, and goes once it is drawn", () => {
    expect(restoreReady({ ...base, anchorFound: false })).toBe("wait");
    expect(restoreReady(base)).toBe("go");
  });
  it("waits for the content under a drawn anchor to reach the old viewport's bottom", () => {
    expect(restoreReady({ ...base, contentBottom: 1200 })).toBe("wait");
  });
  it("without an anchor, waits for the content to reach the old viewport's bottom", () => {
    const none = { ...base, hasAnchor: false, anchorFound: false };
    expect(restoreReady({ ...none, contentBottom: 1799 })).toBe("wait");
    expect(restoreReady({ ...none, contentBottom: 1800 })).toBe("go");
  });
  it("goes when loaded content stops short and stays put", () => {
    expect(restoreReady({ ...base, hasAnchor: false, anchorFound: false, contentBottom: 1200, settled: SETTLE_FRAMES })).toBe("go");
    expect(restoreReady({ ...base, anchorFound: false, settled: SETTLE_FRAMES })).toBe("go");
    expect(restoreReady({ ...base, idle: false, settled: SETTLE_FRAMES })).toBe("wait");
  });
  it("stops at the bound", () => {
    expect(restoreReady({ ...base, idle: false, elapsed: RESTORE_MS })).toBe("stop");
  });
});

describe("the record", () => {
  it("puts the anchor back at its old top", () => {
    expect(anchorY(300, 1000, 200)).toBe(1100);
    expect(anchorY(-50, 1000, 200)).toBe(750);
    expect(anchorY(0, 0, 200)).toBe(0);
  });
  it("anchors on a stable id or a star", () => {
    expect(anchorSelector({ id: "msg-12", dataset: {} })).toBe("#msg-12");
    expect(anchorSelector({ id: "1x", dataset: {} })).toBe("#\\31 x");
    expect(anchorSelector({ id: "b-a.b", dataset: {} })).toBe("#b-a\\.b");
    expect(anchorSelector({ id: ":r1:", dataset: {} })).toBeNull();
    expect(anchorSelector({ id: "main", dataset: {} })).toBeNull();
    expect(anchorSelector({ id: "root", dataset: {} })).toBeNull();
    expect(anchorSelector({ id: "", dataset: { star: "81" } })).toBe('[data-star="81"]');
    expect(anchorSelector({ id: "", dataset: {} })).toBeNull();
  });
  it("finds a control by id, else by its href and place", () => {
    const a = { id: "", getAttribute: (n: string) => (n === "href" ? "/samples/3" : null) };
    const b = { id: "", getAttribute: (n: string) => (n === "href" ? "/samples/3" : null) };
    expect(focusLocator({ id: "claim-2", getAttribute: () => null }, () => [])).toEqual({ id: "claim-2" });
    expect(focusLocator(b, () => [a, b])).toEqual({ href: "/samples/3", n: 1 });
    expect(focusLocator({ id: ":r3:", getAttribute: () => null }, () => [])).toBeNull();
    expect(focusLocator(null, () => [])).toBeNull();
  });
  it("keeps the anchor true to the scroll between full snapshots", () => {
    const at: ScrollRecord = { y: 1000, h: 3000, a: ['[data-star="8"]', 200], f: { id: "x" } };
    expect(scrolledRecord(at, 1300, 412.4)).toEqual({ y: 1300, h: 3000, a: ['[data-star="8"]', 412], f: { id: "x" } });
    expect(scrolledRecord(at, 1300, null)).toEqual({ y: 1300, h: 3000, a: ['[data-star="8"]', -100], f: { id: "x" } });
    expect(scrolledRecord({ ...at, a: null }, 1300, null).a).toBeNull();
    expect(scrolledRecord(undefined, 40, null)).toEqual({ y: 40, h: 0, a: null, f: null });
  });
  it("keeps entries without a key apart by address", () => {
    expect(entryKey({ key: "default", pathname: "/runs/a", search: "" })).not.toBe(entryKey({ key: "default", pathname: "/runs/b", search: "" }));
    expect(entryKey({ key: "k1", pathname: "/runs/a", search: "?tab=b" })).toBe("k1|/runs/a?tab=b");
  });
});

describe("the store", () => {
  it("drops the least recently written past its limit", () => {
    const store = createScrollStore(fakeStorage(), 50);
    for (let i = 0; i < 51; i++) store.put(`k${i}`, rec(i));
    expect(store.get("k0")).toBeUndefined();
    expect(store.get("k50")?.y).toBe(50);
    store.put("k1", rec(100));
    store.put("k51", rec(51));
    expect(store.get("k1")?.y).toBe(100);
    expect(store.get("k2")).toBeUndefined();
  });
  it("reads back what it flushed", () => {
    const storage = fakeStorage();
    const store = createScrollStore(storage);
    store.put("a", { y: 10, h: 900, a: ['[data-star="8"]', 120], f: { href: "/samples/8", n: 0 } });
    store.flush();
    expect(createScrollStore(storage).get("a")).toEqual({ y: 10, h: 900, a: ['[data-star="8"]', 120], f: { href: "/samples/8", n: 0 } });
  });
  it("works in memory over junk or a storage that throws", () => {
    for (const storage of [fakeStorage("{not json"), fakeStorage('[["a", {"y": "x"}], 3]'), { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } }, null]) {
      const store = createScrollStore(storage);
      expect(store.get("a")).toBeUndefined();
      store.put("a", rec(5));
      store.flush();
      expect(store.get("a")?.y).toBe(5);
    }
  });
});

describe("reveals", () => {
  it("finds a reveal by prefix until it unregisters", () => {
    const reveal = () => true;
    const off = registerReveal("msg-", reveal);
    expect(revealFor("msg-4")).toBe(reveal);
    expect(revealFor("claim-4")).toBeUndefined();
    off();
    expect(revealFor("msg-4")).toBeUndefined();
  });
});
