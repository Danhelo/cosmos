import { describe, expect, it } from "vitest";
import { CHUNK_RELOAD_KEY, CHUNK_RELOAD_WINDOW_MS, claimChunkReload, crashMessage, isChunkLoadError } from "./crash";

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe("crash", () => {
  it("knows a failed dynamic import in each browser's words", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/RunPage-abc.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/BranchesTab-1.css"))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(false);
  });

  it("reloads once for a failed chunk, then not again within the window", () => {
    const s = store();
    expect(claimChunkReload(s, 1_000)).toBe(true);
    expect(s.data.get(CHUNK_RELOAD_KEY)).toBe("1000");
    expect(claimChunkReload(s, 1_000 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(claimChunkReload(s, 1_000 + CHUNK_RELOAD_WINDOW_MS)).toBe(true);
  });

  it("never reloads without storage, or when storage throws", () => {
    expect(claimChunkReload(null, 1)).toBe(false);
    const throwing = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(claimChunkReload(throwing, 1)).toBe(false);
  });

  it("ignores a stored value that is not a time", () => {
    expect(claimChunkReload(store({ [CHUNK_RELOAD_KEY]: "garbage" }), 5)).toBe(true);
  });

  it("shows the message, never the stack, cut to a readable length", () => {
    const error = new Error("bad shape");
    error.stack = "Error: bad shape\n    at Card (Card.tsx:1:1)";
    expect(crashMessage(error)).toBe("bad shape");
    expect(crashMessage(new Error(""))).toBe("Unknown error");
    expect(crashMessage(new Error("x".repeat(400)))).toHaveLength(300);
    expect(crashMessage("plain")).toBe("plain");
  });
});
