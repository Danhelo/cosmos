// The sliding markers (spec 19, M9): a tab row's underline and the sidebar's active marker move to the new
// place. The hook measures; the CSS (ui/tabs.css, shell.css) draws and transitions.
import { useLayoutEffect, type RefObject } from "react";

const ACTIVE = '.active, [aria-current="page"]';

/** Writes the active item's offset and size along `axis` on the container, when they changed. */
function place(container: HTMLElement, axis: "x" | "y") {
  const active = container.querySelector<HTMLElement>(ACTIVE);
  let pos = 0;
  let size = 0;
  if (active) {
    const c = container.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    pos = axis === "x" ? a.left - c.left - container.clientLeft + container.scrollLeft : a.top - c.top - container.clientTop + container.scrollTop;
    size = axis === "x" ? a.width : a.height;
  }
  // measured values, written as custom properties (never a style={{ }} re-render per change)
  const nextPos = `${Math.round(pos * 100) / 100}px`;
  const nextSize = `${Math.round(size * 100) / 100}`;
  if (container.style.getPropertyValue("--marker-pos") !== nextPos) container.style.setProperty("--marker-pos", nextPos);
  if (container.style.getPropertyValue("--marker-size") !== nextSize) container.style.setProperty("--marker-size", nextSize);
}

/**
 * Keeps a sliding marker on the container's active item (`.active` or `[aria-current="page"]`): sets
 * `--marker-pos` (a length) and `--marker-size` (a number of pixels) along `axis`, in a layout effect after
 * every render and whenever an item resizes or changes class, and `data-marker="ready"` after the first frame,
 * so the first placement does not slide.
 */
export function useSlidingMarker(container: RefObject<HTMLElement | null>, axis: "x" | "y" = "x"): void {
  useLayoutEffect(() => {
    if (container.current) place(container.current, axis);
  });
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    place(el, axis);
    const frame = requestAnimationFrame(() => {
      el.dataset.marker = "ready";
    });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place(el, axis));
    const watch = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
    };
    watch();
    // a link tab turns active when the route changes, which need not re-render the list
    const mutation =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            if (records.some((r) => r.type === "childList")) watch();
            place(el, axis);
          });
    mutation?.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "aria-current"] });
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
      delete el.dataset.marker;
    };
  }, [container, axis]);
}
