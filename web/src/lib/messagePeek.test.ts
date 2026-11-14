import { afterEach, describe, expect, it, vi } from "vitest";
import { api, sharedReader } from "../api";
import { knownProject, resetScope } from "./scope";
import { cachedMessage, createLoadCache, keptMessage, placeKey, placeKind, type MessageSource } from "./messagePeek";

/** A load that waits until the test settles it, and says whether it was aborted. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  let signal: AbortSignal | null = null;
  const calls: AbortSignal[] = [];
  const fetch = (s: AbortSignal) => {
    signal = s;
    calls.push(s);
    return new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
  };
  return { fetch, calls, resolve: (v: T) => resolve(v), reject: (e: unknown) => reject(e), aborted: () => signal?.aborted ?? false };
}

const live = () => new AbortController().signal;

describe("createLoadCache", () => {
  it("shares one request between two askers and keeps its value", async () => {
    const cache = createLoadCache<string>();
    const d = deferred<string>();
    const a = cache.load("k", d.fetch, live());
    const b = cache.load("k", d.fetch, live());
    expect(d.calls).toHaveLength(1);
    d.resolve("text");
    expect(await a).toBe("text");
    expect(await b).toBe("text");
    expect(cache.peek("k")).toBe("text");
    // read again from the cache: no request
    expect(await cache.load("k", d.fetch, live())).toBe("text");
    expect(d.calls).toHaveLength(1);
  });

  it("aborts the request only when every asker left, and keeps nothing", async () => {
    const cache = createLoadCache<string>();
    const d = deferred<string>();
    const one = new AbortController();
    const two = new AbortController();
    const a = cache.load("k", d.fetch, one.signal);
    const b = cache.load("k", d.fetch, two.signal);
    one.abort();
    await expect(a).rejects.toThrow();
    expect(d.aborted()).toBe(false);
    two.abort();
    await expect(b).rejects.toThrow();
    expect(d.aborted()).toBe(true);
    d.resolve("late");
    await Promise.resolve();
    expect(cache.has("k")).toBe(false);
    // the next asker starts a new request
    cache.load("k", d.fetch, live()).catch(() => undefined);
    expect(d.calls).toHaveLength(2);
  });

  it("keeps nothing of a failed load, and asks again next time", async () => {
    const cache = createLoadCache<string>();
    const d = deferred<string>();
    const a = cache.load("k", d.fetch, live());
    d.reject(new Error("404"));
    await expect(a).rejects.toThrow("404");
    expect(cache.has("k")).toBe(false);
    cache.load("k", d.fetch, live()).catch(() => undefined);
    expect(d.calls).toHaveLength(2);
  });

  it("refuses at once with a signal already aborted", async () => {
    const cache = createLoadCache<string>();
    const d = deferred<string>();
    const gone = new AbortController();
    gone.abort();
    await expect(cache.load("k", d.fetch, gone.signal)).rejects.toThrow();
    expect(d.calls).toHaveLength(0);
  });

  it("keeps at most its size, dropping the least recently read", async () => {
    const cache = createLoadCache<number>(50);
    for (let i = 0; i < 50; i++) await cache.load(`k${i}`, () => Promise.resolve(i), live());
    expect(cache.peek("k0")).toBe(0); // read: now the most recent
    await cache.load("k50", () => Promise.resolve(50), live());
    expect(cache.size()).toBe(50);
    expect(cache.has("k0")).toBe(true);
    expect(cache.has("k1")).toBe(false);
  });
});

describe("placeKind and placeKey", () => {
  it("reads the transcript a citation names", () => {
    expect(placeKind("/samples/1?branch=b&kind=chat#msg-2")).toBe("chat");
    expect(placeKind("/samples/1?kind=agent&agent=pm#msg-2")).toBe("agent");
    expect(placeKind("/samples/1?kind=email#msg-2")).toBeNull();
    expect(placeKind("/samples/1#msg-2?kind=chat")).toBeNull();
    expect(placeKind("/samples/1#msg-2")).toBeNull();
  });

  it("keeps a share link's reads apart from the member's", () => {
    const place = { sample: 1, branch: "b", seq: 2, kind: null };
    expect(placeKey("", place)).not.toBe(placeKey("tok", place));
    expect(placeKey("", place)).not.toBe(placeKey("", { ...place, kind: "chat" }));
  });
});

describe("cachedMessage", () => {
  it("reads a place once, its default branch once per sample, and keeps it for the card", async () => {
    const asked: string[] = [];
    const source: MessageSource<string> = {
      key: "",
      message: (sample, branch, seq, kind) => {
        asked.push(`message ${sample}:${branch}:${seq}:${kind}`);
        return Promise.resolve(`text ${seq}`);
      },
      defaultBranch: (sample) => {
        asked.push(`sample ${sample}`);
        return Promise.resolve("branch-1");
      },
    };
    const place = { sample: 901, branch: null, seq: 3, kind: null };
    expect(await cachedMessage(source, place, live())).toBe("text 3");
    expect(await cachedMessage(source, { ...place, seq: 4 }, live())).toBe("text 4");
    expect(await cachedMessage(source, place, live())).toBe("text 3");
    expect(keptMessage(source, place)).toBe("text 3");
    expect(keptMessage(source, { ...place, seq: 5 })).toBeUndefined();
    expect(asked).toEqual(["sample 901", "message 901:branch-1:3:null", "message 901:branch-1:4:null"]);
  });
});

describe("the default branch's sample read (CiteChip's defaultBranch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetScope();
  });

  it("is aborted with the peek, and an abort notes nothing about the sample", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      signals.push(init.signal ?? undefined);
      return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("left", "AbortError"))));
    });
    for (const read of [api.sample, sharedReader("tok").sample]) {
      const ctl = new AbortController();
      const answer = read(101, ctl.signal);
      ctl.abort();
      await expect(answer).rejects.toThrow("left");
      expect(signals.at(-1)).toBe(ctl.signal);
    }
    expect(knownProject("/samples/101")).toBeUndefined();
  });
});
