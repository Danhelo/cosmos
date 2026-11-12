import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { routeLoads } from "../lib/loading";

/** Milliseconds from a computed time token ("180ms" or "0.18s"); 0 when it cannot be read. */
function ms(value: string): number {
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  return value.trim().endsWith("ms") ? n : n * 1000;
}

/**
 * The brand mark (spec 19 §2.4): a starlight ring and its star. While a route load lasts over 300 ms the star
 * orbits the centre (M7, motion.css), and when it ends the star glides home. `loading` forces the turn (the dev
 * kit's toggle); without it the mark follows the route-load store. Decorative: the link around it is named.
 */
export function BrandMark({ size = 22, loading }: { size?: number; loading?: boolean }) {
  const routeLoading = useSyncExternalStore(routeLoads.subscribe, routeLoads.loading, () => false);
  const on = loading ?? routeLoading;
  const svg = useRef<SVGSVGElement>(null);
  const dot = useRef<SVGCircleElement>(null);
  const glide = useRef<Animation>();
  // The attribute is set here, not in JSX, so React never removes it from under the animation.
  useLayoutEffect(() => {
    const mark = svg.current;
    const star = dot.current;
    if (!mark || !star) return;
    if (on) {
      // A turn that starts again while the star glides home ends the glide
      glide.current?.cancel();
      mark.setAttribute("data-loading", "");
      return;
    }
    if (!mark.hasAttribute("data-loading")) return;
    // Read where the star is before the turn stops, then glide it home from there (under reduced motion it is
    // already home, and only the attribute goes).
    const from = getComputedStyle(star).transform;
    mark.removeAttribute("data-loading");
    if (!from || from === "none" || typeof star.animate !== "function") return;
    const tokens = getComputedStyle(document.documentElement);
    const duration = ms(tokens.getPropertyValue("--dur-180"));
    if (duration <= 0) return;
    glide.current = star.animate([{ transform: from }, { transform: "none" }], { duration, easing: tokens.getPropertyValue("--ease").trim() || "linear" });
  }, [on]);
  return (
    <svg ref={svg} viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" className="brand-mark">
      <circle className="brand-ring" cx="8" cy="8" r="7.45" fill="none" strokeWidth="1.1" />
      <circle ref={dot} className="brand-dot" cx="8" cy="8" r="1.8" />
    </svg>
  );
}
