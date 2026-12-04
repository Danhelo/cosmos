import { useLayoutEffect, type DependencyList, type RefObject } from "react";

/**
 * What sticks under the page's top on a reading page, as custom properties on `layout` for what sits under
 * it: `--reading-top`, what stays on screen above `layout` (the top bar where it stays, 0 where it scrolls away
 * or there is none, plus the sample bar when `layout` sits under it), and with a `toolbar`, `--toolbar-h`, its
 * height where it sticks (0 where it scrolls away). The sample page measures its bar so; the transcript under
 * it measures its own toolbar. Measured again when any of them changes size, and when `deps` change.
 */
export function useStickyTop(layout: RefObject<HTMLElement>, toolbar?: RefObject<HTMLElement>, deps: DependencyList = []): void {
  useLayoutEffect(() => {
    const root = layout.current;
    if (!root) return;
    const bar = toolbar?.current ?? null;
    const topbar = document.querySelector<HTMLElement>("header.topbar");
    // the sample bar of the page `layout` is in, when `layout` is under it rather than holding it
    const page = root.closest<HTMLElement>(".sample-page");
    const above = page?.querySelector<HTMLElement>(".sample-bar") ?? null;
    const over = above && !root.contains(above) && above !== bar ? above : null;
    const stays = (el: Element) => ["sticky", "fixed"].includes(getComputedStyle(el).position);
    const height = (el: HTMLElement | null) => (el && stays(el) ? Math.ceil(el.getBoundingClientRect().height) : 0);
    const measure = () => {
      root.style.setProperty("--reading-top", `${height(topbar) + height(over)}px`);
      if (bar) root.style.setProperty("--toolbar-h", `${height(bar)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [bar, topbar, over]) if (el) observer.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps say when the bars may have changed
  }, deps);
}
