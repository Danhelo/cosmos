import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, loadTheme, nextTheme } from "./theme";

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
});
