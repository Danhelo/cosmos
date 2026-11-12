import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, loadTheme, nextTheme, switchTheme } from "./theme";

function stubStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  return store;
}

afterEach(() => vi.unstubAllGlobals());

describe("theme", () => {
  it("starts dark when nothing was picked", () => {
    stubStorage();
    expect(loadTheme()).toBe("dark");
    stubStorage({ "cosmos-theme": "bogus" });
    expect(loadTheme()).toBe("dark");
    vi.stubGlobal("localStorage", undefined);
    expect(loadTheme()).toBe("dark");
  });

  it("remembers every choice, Auto included", () => {
    const store = stubStorage();
    const root = { dataset: {} as Record<string, string> };
    vi.stubGlobal("document", { documentElement: root });
    applyTheme("system");
    expect(store.get("cosmos-theme")).toBe("system");
    expect(root.dataset.theme).toBeUndefined();
    expect(loadTheme()).toBe("system");
    applyTheme("light");
    expect(root.dataset.theme).toBe("light");
    expect(loadTheme()).toBe("light");
    applyTheme("dark");
    expect(loadTheme()).toBe("dark");
  });

  it("cycles Auto, Light, Dark", () => {
    expect([nextTheme("system"), nextTheme("light"), nextTheme("dark")]).toEqual(["light", "dark", "system"]);
  });

  describe("switchTheme", () => {
    /** A document whose root records its attributes, with or without view transitions. */
    function stubPage({ reduce = false, transitions = true, settle = "resolve" }: { reduce?: boolean; transitions?: boolean; settle?: "resolve" | "reject" } = {}) {
      const store = stubStorage();
      const attributes = new Map<string, string>();
      const root = {
        dataset: {} as Record<string, string>,
        setAttribute: (name: string, value: string) => void attributes.set(name, value),
        removeAttribute: (name: string) => void attributes.delete(name),
      };
      let finish: () => void = () => {};
      let fail: (e: Error) => void = () => {};
      const calls: string[] = [];
      const startViewTransition = vi.fn((update: () => void) => {
        calls.push(`switching=${attributes.has("data-theme-switching")}`);
        update();
        const finished = new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
        return { finished };
      });
      vi.stubGlobal("document", { documentElement: root, ...(transitions ? { startViewTransition } : {}) });
      vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: reduce && query.includes("reduce") }) });
      return { store, root, attributes, startViewTransition, calls, end: () => (settle === "resolve" ? finish() : fail(new Error("skipped"))) };
    }

    it("cross-fades through a view transition, marked while it runs", async () => {
      const page = stubPage();
      switchTheme("light");
      expect(page.startViewTransition).toHaveBeenCalledTimes(1);
      expect(page.calls).toEqual(["switching=true"]);
      expect(page.root.dataset.theme).toBe("light");
      expect(page.store.get("cosmos-theme")).toBe("light");
      expect(page.attributes.has("data-theme-switching")).toBe(true);
      page.end();
      await Promise.resolve();
      await Promise.resolve();
      expect(page.attributes.has("data-theme-switching")).toBe(false);
    });

    it("clears the mark when the transition is skipped", async () => {
      const page = stubPage({ settle: "reject" });
      switchTheme("dark");
      page.end();
      await Promise.resolve();
      await Promise.resolve();
      expect(page.attributes.has("data-theme-switching")).toBe(false);
      expect(page.store.get("cosmos-theme")).toBe("dark");
    });

    it("switches at once without view transitions", () => {
      const page = stubPage({ transitions: false });
      switchTheme("light");
      expect(page.root.dataset.theme).toBe("light");
      expect(page.store.get("cosmos-theme")).toBe("light");
      expect(page.attributes.size).toBe(0);
    });

    it("switches at once under reduced motion", () => {
      const page = stubPage({ reduce: true });
      switchTheme("system");
      expect(page.startViewTransition).not.toHaveBeenCalled();
      expect(page.root.dataset.theme).toBeUndefined();
      expect(page.store.get("cosmos-theme")).toBe("system");
      expect(page.attributes.size).toBe(0);
    });
  });
});
