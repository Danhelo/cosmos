/**
 * Moves the keyboard on when the control that has it goes away or turns itself off (a revoked row, a deleted
 * card, a list that reloads without it): to `target` (an element or its id). Call it once the action is done;
 * it waits (up to 5 s) for the focused control to leave the page or be disabled, then focuses the target. A
 * heading or a list that is not focusable gets `tabIndex=-1` first. Nothing happens when the person moved focus
 * somewhere else meanwhile.
 */
export function focusAfterRemoval(target: string | HTMLElement | null | undefined): void {
  const from = document.activeElement;
  const started = Date.now();
  const gone = (el: Element | null) => !el || el === document.body || !el.isConnected || (el as HTMLButtonElement).disabled === true;
  const tick = () => {
    const now = document.activeElement;
    if (now !== from && !gone(now)) return; // focus went somewhere on purpose
    if (!gone(now)) {
      if (Date.now() - started < 5000) window.setTimeout(tick, 50);
      return;
    }
    const el = typeof target === "string" ? document.getElementById(target) : target;
    if (!el || !el.isConnected) return;
    if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.tabIndex = -1;
    el.focus();
  };
  window.setTimeout(tick);
}

/**
 * Scrolls `el` into view inside its nearest scrolling ancestor (the sample rail's panel, a sheet's body), and
 * the window only when there is none and `el` is off screen. `scrollIntoView` and a plain `focus()` scroll
 * every ancestor, so in the sticky rail they also scroll the page and take what the reader was looking at away.
 */
export function scrollIntoScroller(el: HTMLElement): void {
  for (let box = el.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const outer = box.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top;
    else if (inner.bottom > outer.bottom) box.scrollTop += Math.min(inner.bottom - outer.bottom, inner.top - outer.top);
    return;
  }
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: "nearest" });
}
