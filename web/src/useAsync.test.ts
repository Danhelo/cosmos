// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { useAsync, type AsyncOptions, type AsyncState } from "./hooks";
import { flush, mount } from "./test/dom";

/** A load that the test settles by hand, with the signal it was given. */
interface Pending {
  key: string;
  signal: AbortSignal;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

function harness(options?: AsyncOptions) {
  const calls: Pending[] = [];
  const seen: AsyncState<string>[] = [];
  function Probe({ id }: { id: string }) {
    const state = useAsync(
      (signal) =>
        new Promise<string>((resolve, reject) => {
          calls.push({ key: id, signal, resolve, reject });
        }),
      [id],
      options,
    );
    seen.push(state);
    return null;
  }
  return { calls, seen, last: () => seen[seen.length - 1]!, Probe };
}

const settle = (fn: () => void) =>
  act(async () => {
    fn();
    await Promise.resolve();
  });

describe("useAsync", () => {
  it("shows the newest deps' answer, whichever answer comes first", async () => {
    const t = harness();
    const m = await mount(h(t.Probe, { id: "a" }));
    await m.render(h(t.Probe, { id: "b" }));
    const [a, b] = [t.calls.find((c) => c.key === "a")!, t.calls.find((c) => c.key === "b")!];
    await settle(() => b.resolve("B"));
    await settle(() => a.resolve("A"));
    expect(t.last().data).toBe("B");
    expect(t.last().loading).toBe(false);
    await m.unmount();
  });

  it("aborts the last load when the deps change, and on unmount", async () => {
    const t = harness();
    const m = await mount(h(t.Probe, { id: "a" }));
    const a = t.calls.find((c) => c.key === "a" && !c.signal.aborted)!;
    await m.render(h(t.Probe, { id: "b" }));
    expect(a.signal.aborted).toBe(true);
    const b = t.calls[t.calls.length - 1]!;
    expect(b.signal.aborted).toBe(false);
    await m.unmount();
    expect(b.signal.aborted).toBe(true);
  });

  it("shows no data of the last deps while the next load, unless asked to keep it", async () => {
    const fresh = harness();
    const m = await mount(h(fresh.Probe, { id: "a" }));
    await settle(() => fresh.calls[fresh.calls.length - 1]!.resolve("A"));
    expect(fresh.last().data).toBe("A");
    await m.render(h(fresh.Probe, { id: "b" }));
    // on the very render where the deps changed, not only after the effect
    expect(fresh.seen.some((s, i) => i > 0 && s.data === undefined && s.loading)).toBe(true);
    expect(fresh.last()).toMatchObject({ data: undefined, loading: true });
    await m.unmount();

    const kept = harness({ keepPrevious: true });
    const k = await mount(h(kept.Probe, { id: "a" }));
    await settle(() => kept.calls[kept.calls.length - 1]!.resolve("A"));
    await k.render(h(kept.Probe, { id: "b" }));
    expect(kept.last()).toMatchObject({ data: "A", loading: true });
    await settle(() => kept.calls[kept.calls.length - 1]!.resolve("B"));
    expect(kept.last()).toMatchObject({ data: "B", loading: false });
    await k.unmount();
  });

  it("keeps the data it has on reload, and aborts the load the reload replaces", async () => {
    const t = harness();
    const m = await mount(h(t.Probe, { id: "a" }));
    await settle(() => t.calls[t.calls.length - 1]!.resolve("A1"));
    const before = t.calls.length;
    await act(async () => t.last().reload());
    expect(t.calls.length).toBe(before + 1);
    expect(t.last()).toMatchObject({ data: "A1", loading: true });
    await act(async () => t.last().reload());
    expect(t.calls[before]!.signal.aborted).toBe(true);
    await settle(() => t.calls[t.calls.length - 1]!.resolve("A2"));
    expect(t.last()).toMatchObject({ data: "A2", loading: false });
    await m.unmount();
  });

  it("drops the last deps' error at once, and ignores a load that fails after it was aborted", async () => {
    const t = harness();
    const m = await mount(h(t.Probe, { id: "a" }));
    await settle(() => t.calls[t.calls.length - 1]!.reject(new Error("a failed")));
    expect(t.last().error?.message).toBe("a failed");
    await m.render(h(t.Probe, { id: "b" }));
    expect(t.last().error).toBeUndefined();
    const b = t.calls[t.calls.length - 1]!;
    await m.render(h(t.Probe, { id: "c" }));
    await settle(() => b.reject(new Error("aborted")));
    await flush();
    expect(t.last().error).toBeUndefined();
    expect(t.last().loading).toBe(true);
    await m.unmount();
  });
});
