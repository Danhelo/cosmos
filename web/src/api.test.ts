import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a read while blind review is starting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A fetch whose POSTs wait to be settled by the test; every GET answers at once. */
  function server() {
    const calls: string[] = [];
    const posts: { resolve: (r: Response) => void; reject: (e: Error) => void }[] = [];
    vi.stubGlobal("fetch", (path: string, init: { method: string }) => {
      calls.push(`${init.method} ${path}`);
      if (init.method !== "POST") return Promise.resolve(json({ slug: "st", blind: "open" }));
      return new Promise<Response>((resolve, reject) => posts.push({ resolve, reject }));
    });
    return { calls, posts };
  }

  it("waits for the start, then reads", async () => {
    const { calls, posts } = server();
    const start = api.startBlind("st");
    const read = api.study("st");
    await tick();
    expect(calls).toEqual(["POST /api/studies/st/blind"]);
    posts[0]!.resolve(json({ seen: false, blind: "open" }));
    await start;
    await read;
    expect(calls).toEqual(["POST /api/studies/st/blind", "GET /api/studies/st"]);
  });

  it("reads all the same when the start fails", async () => {
    const { calls, posts } = server();
    const start = api.startBlind("st");
    const read = api.study("st");
    posts[0]!.reject(new Error("offline"));
    await expect(start).rejects.toThrow("offline");
    await read;
    expect(calls).toEqual(["POST /api/studies/st/blind", "GET /api/studies/st"]);
  });

  it("holds a read no longer than four seconds for a start that hangs", async () => {
    vi.useFakeTimers();
    const { calls, posts } = server();
    void api.startBlind("st").catch(() => undefined);
    const read = api.study("st");
    await vi.advanceTimersByTimeAsync(3900);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await read;
    expect(calls).toEqual(["POST /api/studies/st/blind", "GET /api/studies/st"]);
    // settled at last, so the next test starts with nothing on its way
    posts[0]!.reject(new Error("gone"));
    await vi.advanceTimersByTimeAsync(0);
  });

  it("does not wait once no start is on its way", async () => {
    const { calls } = server();
    await api.study("st");
    expect(calls).toEqual(["GET /api/studies/st"]);
  });
});
