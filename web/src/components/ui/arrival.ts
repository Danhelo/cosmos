// Content arrival (spec 19 §2.4, M2): a page's content fades in once, 4px, when its data first lands, never
// again on a re-render, a refetch, polling or a tab switch inside the page.
import { useRef } from "react";

export type ArrivalState = { key?: string; on: boolean };

/**
 * The pure core of useArrival: on from the first render in which `ready` is true, kept through renders that are
 * not ready for the same key, and off on a new key until that key is ready.
 */
export function nextArrival(prev: ArrivalState, ready: boolean, key?: string): ArrivalState {
  if (key !== prev.key) return { key, on: ready };
  if (prev.on || !ready) return prev;
  return { key, on: true };
}

/**
 * `"arrive"` (the class of M2) from the first render in which `ready` is true until `key` changes; then nothing
 * until `ready` is true for the new key. `key` is the object the page shows (a run's slug, a sample's id), never
 * a tab. Put it on the element that replaces the placeholder, never on one that showed while loading. A page
 * with nothing to wait for calls `useArrival(true)`.
 */
export function useArrival(ready: boolean, key?: string): string | undefined {
  const state = useRef<ArrivalState>({ on: false });
  state.current = nextArrival(state.current, ready, key);
  return state.current.on ? "arrive" : undefined;
}
