import { useLayoutEffect, type DependencyList, type RefObject } from "react";

/**
 * What sticks under the page's top on a reading page, as custom properties on `layout` for what sits under
 * it: `--reading-top`, the top bar's height where it stays on screen (0 where it scrolls away), and with a
 * `toolbar`, `--toolbar-h`, its height where it sticks (0 where it scrolls away). Measured again when either
 * changes size, and when `deps` change.
 */
export function useStickyTop(layout: RefObject<HTMLElement>, toolbar?: RefObject<HTMLElement>, deps: DependencyList = []): void {
  useLayoutEffect(() => {
    const root = layout.current;
    if (!root) return;
    const bar = toolbar?.current ?? null;
    const topbar = document.querySelector<HTMLElement>("header.topbar");
    const stays = (el: Element) => ["sticky", "fixed"].includes(getComputedStyle(el).position);
    const measure = () => {
      if (topbar) root.style.setProperty("--reading-top", stays(topbar) ? `${Math.ceil(topbar.getBoundingClientRect().height)}px` : "0px");
      if (bar) root.style.setProperty("--toolbar-h", stays(bar) ? `${Math.ceil(bar.getBoundingClientRect().height)}px` : "0px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (bar) observer.observe(bar);
    if (topbar) observer.observe(topbar);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, deps);
}
