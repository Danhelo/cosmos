/**
 * The route-load store (spec 19 §2.4): whether a navigation is still waiting on its placeholders, which turns
 * the brand mark's star. `RouteMark` records navigations, the kit's `Skeleton` registers loads, `BrandMark`
 * reads `loading()`. Pure: the clock, timers and frames are injected, so it is tested without a DOM.
 */

/** A counted load turns the star after this long. */
const THRESHOLD_MS = 300;
/** Once on, the star turns for at least this long (`--dur-600`, the shortest loading turn). */
const FLOOR_MS = 600;

export type RouteLoadsClock = {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  nextFrame: (fn: () => void) => void;
};

export type RouteLoads = {
  /** A navigation to `path`; the same path again (a search or hash change) is not one. */
  navigate(path: string): void;
  /** A placeholder starts showing; the returned function ends it. Counts only while a route window is open. */
  begin(): () => void;
  loading(): boolean;
  /** No route window is open and no placeholder shows, counted or not: the page's content is in (lib/scrollMemory.ts). */
  idle(): boolean;
  subscribe(listener: () => void): () => void;
};

export function createRouteLoads(clock: RouteLoadsClock): RouteLoads {
  const listeners = new Set<() => void>();
  let path: string | undefined;
  // The route window: open from a navigation until the first frame that ends with no load counted.
  let windowOpen = false;
  let count = 0;
  // Every placeholder showing, counted or not: the page is idle only with none (lib/scrollMemory.ts).
  let showing = 0;
  // When the counted loads started; kept until a frame ends with none, so a gate's placeholder handing over
  // to the page's in the same frame stays one load.
  let since: number | undefined;
  let on = false;
  let onAt = 0;
  let timer: unknown;
  let framePending = false;

  function set(next: boolean) {
    if (next === on) return;
    on = next;
    if (on) onAt = clock.now();
    for (const listener of [...listeners]) listener();
  }

  function wake(at: number) {
    if (timer !== undefined) clock.clearTimer(timer);
    timer = clock.setTimer(
      () => {
        timer = undefined;
        update();
      },
      Math.max(0, at - clock.now()),
    );
  }

  function update() {
    const now = clock.now();
    if (!on && count > 0 && since !== undefined) {
      if (now - since >= THRESHOLD_MS) set(true);
      else wake(since + THRESHOLD_MS);
    }
    if (on && count === 0 && since === undefined) {
      if (now - onAt >= FLOOR_MS) set(false);
      else wake(onAt + FLOOR_MS);
    }
  }

  function atFrameEnd() {
    if (framePending) return;
    framePending = true;
    clock.nextFrame(() => {
      framePending = false;
      if (count > 0) return;
      windowOpen = false;
      since = undefined;
      update();
    });
  }

  return {
    navigate(next) {
      if (next === path) return;
      path = next;
      windowOpen = true;
      atFrameEnd();
    },
    begin() {
      showing += 1;
      const counted = windowOpen;
      if (counted) {
        count += 1;
        if (since === undefined) since = clock.now();
        update();
      }
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        showing -= 1;
        if (!counted) return;
        count -= 1;
        if (count === 0) atFrameEnd();
      };
    },
    loading: () => on,
    idle: () => !windowOpen && showing === 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's route loads. */
export const routeLoads: RouteLoads = createRouteLoads({
  now: () => performance.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  nextFrame: (fn) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => fn());
    else setTimeout(fn, 16);
  },
});
