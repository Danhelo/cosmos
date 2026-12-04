/* Hooks shared by the stage and the beats' DOM controls. */
import { useReducedMotion } from "motion/react";
import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { STORY_END } from "./story";
import { controls, subscribe } from "./store";

/** Story time for a pinned track: viewports scrolled past the track's top, clamped to [0, STORY_END]. */
export function readStoryTime(track: HTMLElement) {
  const vh = window.innerHeight || 1;
  return Math.max(0, Math.min(STORY_END, -track.getBoundingClientRect().top / vh));
}

/** True while `ref` is within `margin` of the viewport. Used to start and stop loops. */
export function useInViewport(ref: RefObject<Element | null>, margin = "200px 0px") {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? false), { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, margin]);
  return inView;
}

/** prefers-reduced-motion as a boolean (false until known). */
export function useReduced() {
  return useReducedMotion() ?? false;
}

/** Re-renders when a control or a shown value in the store changes; returns `pick(controls)`. */
export function useControls<T>(pick: (c: typeof controls) => T): T {
  return useSyncExternalStore(subscribe, () => pick(controls), () => pick(controls));
}

/**
 * A drag with a keyboard equivalent, for a role="slider" handle. The handle itself sets
 * `touch-action: none`; everything around it stays `pan-y`, so a touch elsewhere never traps
 * the page scroll. `onDrag` gets the pointer's movement since the last event in CSS px;
 * `onStep` gets +1/-1 for arrow keys (Right/Up forward), and "start"/"end" for Home/End.
 */
export function useDragHandle(opts: {
  onDrag: (dx: number, dy: number, e: PointerEvent<HTMLElement>) => void;
  onStep: (step: 1 | -1 | "start" | "end") => void;
  onRelease?: () => void;
}) {
  const last = useRef<{ x: number; y: number; id: number } | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      last.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const l = last.current;
      if (!l || l.id !== e.pointerId) return;
      optsRef.current.onDrag(e.clientX - l.x, e.clientY - l.y, e);
      last.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      if (last.current?.id !== e.pointerId) return;
      last.current = null;
      optsRef.current.onRelease?.();
    },
    onPointerCancel() {
      last.current = null;
      optsRef.current.onRelease?.();
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      const map: Record<string, 1 | -1 | "start" | "end"> = {
        ArrowRight: 1,
        ArrowUp: 1,
        ArrowLeft: -1,
        ArrowDown: -1,
        Home: "start",
        End: "end",
      };
      const step = map[e.key];
      if (step === undefined) return;
      e.preventDefault();
      optsRef.current.onStep(step);
    },
  };
}
