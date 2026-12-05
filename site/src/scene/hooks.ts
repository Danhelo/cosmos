/* Hooks shared by the stage and the beats' DOM controls. */
import { useReducedMotion } from "motion/react";
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

import { controls, subscribe } from "./store";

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
