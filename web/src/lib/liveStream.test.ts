import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveHub, debounceSignals, ERROR_WINDOW_MS, HELLO_MS, mergeScopes, POLL_MS, RETRY_MAX_MS, RETRY_MS, type EventSourceLike, type LiveSignal } from "./liveStream";

class FakeSource implements EventSourceLike {
  readyState = 0;
  closed = false;
  private handlers = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data?: unknown) {
    if (type === "hello") this.readyState = 1;
    for (const handler of this.handlers.get(type) ?? []) handler({ data: data === undefined ? "" : JSON.stringify(data) } as MessageEvent);
  }
  fail(state: number) {
    this.readyState = state;
    this.emit("error");
  }
}

function first(sources: FakeSource[]): FakeSource {
  const source = sources[0];
  if (!source) throw new Error("no stream was opened");
  return source;
}

function setup(open: "source" | "none" = "source") {
  const sources: FakeSource[] = [];
  const hub = createLiveHub({
    open: (url) => {
      if (open === "none") return null;
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
    url: (scopes) => `/api/live?${new URLSearchParams(Object.entries(scopes).map(([k, v]) => [k, String(v)]))}`,
  });
  const heard: Record<string, LiveSignal[]> = {};
  const listen = (name: string) => {
    heard[name] = [];
    return hub.subscribe(name, (signal) => (heard[name] ??= []).push(signal));
  };
  return { hub, sources, heard, listen };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the live hub", () => {
  it("opens one stream for the page's scopes, reloads on hello and passes moved to its stream's listeners", () => {
    const { hub, sources, heard, listen } = setup();
    listen("thread:run:abc");
    listen("project:1");
    const release = hub.request({ run: "abc" });
    expect(sources.map((s) => s.url)).toEqual(["/api/live?run=abc"]);
    expect(hub.mode()).toBe("connecting");
    first(sources).emit("hello", { at: 1 });
    expect(hub.mode()).toBe("live");
    expect(heard["thread:run:abc"]).toEqual([{ type: "reload" }]);
    first(sources).emit("moved", { stream: "thread:run:abc", seq: 4 });
    first(sources).emit("moved", { stream: "mention:9", seq: 2 });
    expect(heard["thread:run:abc"]).toEqual([{ type: "reload" }, { type: "moved", seq: 4 }]);
    expect(heard["project:1"]).toEqual([{ type: "reload" }]);
    release();
    expect(first(sources).closed).toBe(true);
    expect(hub.mode()).toBe("off");
  });

  it("shares one connection between requests, merging their scopes", () => {
    const { hub, sources } = setup();
    const panel = hub.request({ run: "abc" });
    hub.request({ project: "p" });
    expect(sources.map((s) => s.url)).toEqual(["/api/live?run=abc", "/api/live?run=abc&project=p"]);
    expect(first(sources).closed).toBe(true);
    panel();
    expect(sources.at(-1)?.url).toBe("/api/live?project=p");
    expect(mergeScopes([{ run: "a", sample: 1 }, { study: "s", project: "p" }])).toEqual({ sample: 1, study: "s", project: "p" });
  });

  it("falls back to polling every 4 s when hello does not arrive within 10 s", () => {
    const { hub, sources, heard, listen } = setup();
    listen("thread:run:abc");
    hub.request({ run: "abc" });
    vi.advanceTimersByTime(HELLO_MS - 1);
    expect(hub.mode()).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(hub.mode()).toBe("polling");
    expect(first(sources).closed).toBe(true);
    vi.advanceTimersByTime(POLL_MS * 2);
    expect(heard["thread:run:abc"]).toEqual([{ type: "reload" }, { type: "reload" }]);
  });

  it("falls back after three errors in a minute, not after errors spread wider", () => {
    const { hub, sources } = setup();
    hub.request({ run: "abc" });
    first(sources).emit("hello");
    first(sources).fail(0);
    first(sources).emit("hello");
    vi.advanceTimersByTime(ERROR_WINDOW_MS);
    first(sources).emit("hello");
    first(sources).fail(0);
    first(sources).emit("hello");
    first(sources).fail(0);
    first(sources).emit("hello");
    expect(hub.mode()).toBe("live");
    first(sources).fail(0);
    expect(hub.mode()).toBe("polling");
    expect(first(sources).closed).toBe(true);
  });

  it("falls back at once when the server refuses the stream (503: the browser does not retry)", () => {
    const { hub, sources } = setup();
    hub.request({ project: "p" });
    first(sources).fail(2);
    expect(hub.mode()).toBe("polling");
    // and the page keeps polling, also for other scopes
    hub.request({ run: "abc" });
    expect(sources).toHaveLength(1);
    expect(hub.mode()).toBe("polling");
  });

  it("tries the stream again after a wait that doubles with each failure, and stays live once it holds", () => {
    const { hub, sources } = setup();
    hub.request({ run: "abc" });
    sources[0]!.fail(2);
    expect(hub.mode()).toBe("polling");
    vi.advanceTimersByTime(RETRY_MS - 1);
    expect(sources).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sources).toHaveLength(2);
    expect(hub.mode()).toBe("connecting");
    // refused again: twice the wait
    sources[1]!.fail(2);
    vi.advanceTimersByTime(RETRY_MS * 2 - 1);
    expect(sources).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sources).toHaveLength(3);
    sources[2]!.emit("hello");
    expect(hub.mode()).toBe("live");
    // a hello starts the count again: the next failure waits the first wait
    sources[2]!.fail(2);
    vi.advanceTimersByTime(RETRY_MS);
    expect(sources).toHaveLength(4);
  });

  it("never waits longer than five minutes between tries", () => {
    const { hub, sources } = setup();
    hub.request({ run: "abc" });
    for (let i = 0; i < 8; i++) {
      sources[sources.length - 1]!.fail(2);
      const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** i);
      vi.advanceTimersByTime(wait - 1);
      expect(sources).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(sources).toHaveLength(i + 2);
    }
  });

  it("tries the stream again at once when the tab shows again or the browser is back online", () => {
    const { hub, sources } = setup();
    hub.request({ run: "abc" });
    sources[0]!.fail(2);
    hub.retry();
    expect(sources).toHaveLength(2);
    sources[1]!.fail(2);
    hub.setVisible(false);
    hub.setVisible(true);
    expect(sources).toHaveLength(3);
    expect(hub.mode()).toBe("connecting");
    // only while polling after a failure: a live stream is left alone
    sources[2]!.emit("hello");
    hub.retry();
    expect(sources).toHaveLength(3);
  });

  it("polls when there is no stream to open (mock mode)", () => {
    const { hub, heard, listen } = setup("none");
    listen("mention:4");
    hub.request({ sample: 101 });
    expect(hub.mode()).toBe("polling");
    vi.advanceTimersByTime(POLL_MS);
    expect(heard["mention:4"]).toEqual([{ type: "reload" }]);
    // and only polls: there is never a stream to try again
    vi.advanceTimersByTime(RETRY_MAX_MS * 2);
    hub.retry();
    expect(hub.mode()).toBe("polling");
  });

  it("closes while the tab is hidden and reconnects when it shows again", () => {
    const { hub, sources } = setup();
    hub.request({ run: "abc" });
    hub.setVisible(false);
    expect(first(sources).closed).toBe(true);
    expect(hub.mode()).toBe("off");
    vi.advanceTimersByTime(HELLO_MS * 2);
    expect(hub.mode()).toBe("off");
    hub.setVisible(true);
    expect(sources).toHaveLength(2);
    expect(hub.mode()).toBe("connecting");
  });

  it("ignores moved events it cannot read", () => {
    const { hub, sources, heard, listen } = setup();
    listen("thread:run:abc");
    hub.request({ run: "abc" });
    first(sources).emit("moved", { stream: 4 });
    first(sources).emit("moved", { stream: "thread:run:abc" });
    expect(heard["thread:run:abc"]).toEqual([]);
  });
});

describe("debounceSignals", () => {
  it("passes one signal after the last within the window: the highest seq, or a reload", () => {
    const heard: LiveSignal[] = [];
    const debounced = debounceSignals((s) => heard.push(s), 500);
    debounced.push({ type: "moved", seq: 3 });
    vi.advanceTimersByTime(400);
    debounced.push({ type: "moved", seq: 5 });
    debounced.push({ type: "moved", seq: 4 });
    vi.advanceTimersByTime(499);
    expect(heard).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual([{ type: "moved", seq: 5 }]);
    debounced.push({ type: "moved", seq: 6 });
    debounced.push({ type: "reload" });
    debounced.push({ type: "moved", seq: 7 });
    vi.advanceTimersByTime(500);
    expect(heard.at(-1)).toEqual({ type: "reload" });
    debounced.push({ type: "moved", seq: 8 });
    debounced.cancel();
    vi.advanceTimersByTime(500);
    expect(heard).toHaveLength(2);
  });
});
