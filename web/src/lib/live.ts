// The one live slot (spec 19 §2.2.4): at rest at most one live indicator moves. A working agent's satellite
// outranks a selected star; among equals the first registered holds the slot; when the holder goes or turns
// inactive the next one takes it before listeners are told. The holder renders data-live="on", every other
// instance renders still. A pure store (testable without a DOM) and a thin hook.
import { useEffect, useRef, useSyncExternalStore } from "react";

export type LiveKind = "satellite" | "star";

export type LiveSlots = {
  register(kind: LiveKind): number;
  setActive(id: number, active: boolean): void;
  unregister(id: number): void;
  holder(): number | null;
  subscribe(listener: () => void): () => void;
};

export function createLiveSlots(): LiveSlots {
  const entries: { id: number; kind: LiveKind; active: boolean }[] = [];
  const listeners = new Set<() => void>();
  let next = 1;
  let current: number | null = null;
  const pick = (): number | null =>
    (entries.find((e) => e.active && e.kind === "satellite") ?? entries.find((e) => e.active && e.kind === "star"))?.id ?? null;
  // listeners hear only a change of holder, once per handover
  const settle = () => {
    const held = pick();
    if (held === current) return;
    current = held;
    for (const listener of [...listeners]) listener();
  };
  return {
    register(kind) {
      const id = next++;
      entries.push({ id, kind, active: false });
      return id;
    },
    setActive(id, active) {
      const entry = entries.find((e) => e.id === id);
      if (!entry || entry.active === active) return;
      entry.active = active;
      settle();
    },
    unregister(id) {
      const i = entries.findIndex((e) => e.id === id);
      if (i < 0) return;
      entries.splice(i, 1);
      settle();
    },
    holder: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's slot. */
export const liveSlots = createLiveSlots();

/** Whether this instance holds the live slot: registers on mount, follows `active`, unregisters on unmount. */
export function useLiveSlot(kind: LiveKind, active: boolean): boolean {
  const id = useRef<number | null>(null);
  useEffect(() => {
    const own = liveSlots.register(kind);
    id.current = own;
    return () => {
      liveSlots.unregister(own);
      id.current = null;
    };
  }, [kind]);
  useEffect(() => {
    if (id.current !== null) liveSlots.setActive(id.current, active);
  }, [kind, active]);
  return useSyncExternalStore(
    liveSlots.subscribe,
    () => id.current !== null && liveSlots.holder() === id.current,
    () => false,
  );
}
