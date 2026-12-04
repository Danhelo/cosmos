import { useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { routeLoads } from "../lib/loading";
import {
  anchorSelector,
  anchorY,
  createScrollStore,
  entryKey,
  focusLocator,
  PIN_FRAMES,
  RESTORE_MS,
  restoreAction,
  restoreReady,
  revealFor,
  scrolledRecord,
  setRestoringFocus,
  setScrollRestoring,
  STILL_FRAMES,
  type FocusLocator,
  type ScrollRecord,
  type ScrollStore,
} from "../lib/scrollMemory";

/** How long scrolling has to stop before the place is written down in full. */
const SCROLL_END_MS = 150;

interface Restore {
  /** Ends the restore where it is: the hold goes, no focus moves. */
  cancel(): void;
  /** A scroll that is not the person's input does not cancel: while main is out of sight (nothing there to read
   * or find, so it is the browser's or the page's own) and while a virtualised list draws the anchor. */
  tolerant(): boolean;
}

interface Memory {
  store: ScrollStore;
  /** The entry on screen; tracked here, because at popstate history.state is already the incoming entry's. */
  current: string | null;
  path: string | null;
  /** The document's first entry, while no other has been shown. */
  firstKey: string | null;
  moved: boolean;
  /** From a popstate to the commit of the entry it goes to: scroll events belong to neither page. */
  paused: boolean;
  restore: Restore | null;
  /** The last scroll the restore set, to tell the person's scrolling from its own. */
  lastSet: number;
}

function sessionStore(): ScrollStore {
  try {
    return createScrollStore(window.sessionStorage);
  } catch {
    return createScrollStore(null);
  }
}

function documentNav(): string {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return entry?.type ?? "navigate";
  } catch {
    return "navigate";
  }
}

function query(selector: string): HTMLElement | null {
  try {
    return document.querySelector<HTMLElement>(selector);
  } catch {
    return null;
  }
}

/** Sticky or fixed: an element that does not move with the page cannot anchor it. */
function pinned(el: Element, main: Element): boolean {
  for (let at: Element | null = el; at && at !== main; at = at.parentElement) {
    const position = getComputedStyle(at).position;
    if (position === "sticky" || position === "fixed") return true;
  }
  return false;
}

/** The element nearest `el` (itself or up to `main`) that can be found again, preferring one shorter than the
 * viewport; null when none is, or when it does not move with the page. */
function candidate(el: Element, main: Element): HTMLElement | null {
  let first: HTMLElement | null = null;
  for (let at: Element | null = el; at && at !== main; at = at.parentElement) {
    if (!(at instanceof HTMLElement) || !anchorSelector(at)) continue;
    if (at.getBoundingClientRect().height < window.innerHeight) return pinned(at, main) ? null : at;
    first ??= at;
  }
  return first && !pinned(first, main) ? first : null;
}

/** What the person reads: the element a third of the way down the viewport at main's centre, inside main. */
function probe(main: Element): HTMLElement | null {
  const box = main.getBoundingClientRect();
  const hits = document.elementsFromPoint(box.left + box.width / 2, window.innerHeight / 3);
  const hit = hits.find((el) => el !== main && main.contains(el));
  return hit ? candidate(hit, main) : null;
}

function inView(el: Element): boolean {
  const box = el.getBoundingClientRect();
  return box.bottom > 0 && box.top < window.innerHeight && box.height > 0;
}

/** The window's place now; `from` is the control just activated, the better anchor while it is in view. */
function snapshot(f: FocusLocator | null, from: Element | null): ScrollRecord {
  const main = document.getElementById("main");
  const near = from && main?.contains(from) ? candidate(from, main) : null;
  const anchor = near && inView(near) ? near : main ? probe(main) : null;
  const selector = anchor ? anchorSelector(anchor) : null;
  return {
    y: window.scrollY,
    h: document.documentElement.scrollHeight,
    a: anchor && selector ? [selector, Math.round(anchor.getBoundingClientRect().top)] : null,
    f,
  };
}

/** The links whose href attribute is `href`, in document order. */
function linksTo(href: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("a[href]")].filter((a) => a.getAttribute("href") === href);
}

function findFocus(f: FocusLocator): HTMLElement | null {
  if ("id" in f) return document.getElementById(f.id);
  return linksTo(f.href)[f.n] ?? null;
}

/** Back on the control the keyboard left from, when nothing else has the focus and it is in view. */
function giveFocus(f: FocusLocator | null) {
  if (!f) return;
  const active = document.activeElement;
  if (active && active !== document.body && active.id !== "main") return;
  const el = findFocus(f);
  if (!el || !inView(el)) return;
  setRestoringFocus(true);
  try {
    el.focus({ preventScroll: true });
  } finally {
    setRestoringFocus(false);
  }
}

/**
 * Pick up where you left off (lib/scrollMemory.ts): a new page starts at the top; Back, Forward and reload put
 * the window back where the person left the entry, after its content has come, and after keyboard use give the
 * focus back to the control they left from. The old place is held while the page draws (`data-restoring` and
 * `--restore-h` on :root, the hold on `.app`, main out of sight until its content is in); the person's own input,
 * a scroll once the content shows, or a new navigation ends it at once.
 * Rendered inside each router before the app, so its layout effects run before the router's and the pages'.
 */
export function ScrollMemory(): null {
  const location = useLocation();
  const type = useNavigationType();
  const memory = useRef<Memory | null>(null);
  memory.current ??= { store: sessionStore(), current: null, path: null, firstKey: null, moved: false, paused: false, restore: null, lastSet: 0 };
  const m = memory.current;

  useLayoutEffect(() => {
    try {
      window.history.scrollRestoration = "manual";
    } catch {
      // not settable here: the browser keeps its own
    }
    let frame = 0;
    let scrollEnd: number | undefined;
    const save = (f?: FocusLocator | null, from: Element | null = null) => {
      if (!m.current || m.restore) return;
      m.store.put(m.current, snapshot(f === undefined ? (m.store.get(m.current)?.f ?? null) : f, from));
    };
    const onScroll = () => {
      if (m.restore) {
        if (Math.abs(window.scrollY - m.lastSet) > 1 && !m.restore.tolerant()) m.restore.cancel();
        return;
      }
      if (m.paused || !m.current) return;
      if (!frame) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          const key = m.current;
          const rec = key ? m.store.get(key) : undefined;
          if (!key || m.paused || m.restore) return;
          const el = rec?.a ? query(rec.a[0]) : null;
          m.store.put(key, scrolledRecord(rec, window.scrollY, el ? el.getBoundingClientRect().top : null));
        });
      }
      window.clearTimeout(scrollEnd);
      scrollEnd = window.setTimeout(() => {
        if (m.paused) return;
        save();
        m.store.flush();
      }, SCROLL_END_MS);
    };
    const onClick = (event: MouseEvent) => {
      if (m.paused) return;
      const target = event.target instanceof Element ? event.target : null;
      // detail 0: activated by the keyboard (Enter or Space), not a pointer
      const control = event.detail === 0 && target instanceof HTMLElement ? target : null;
      save(focusLocator(control, linksTo), target);
      m.store.flush();
    };
    const onPopState = () => {
      save();
      m.store.flush();
      m.paused = true;
    };
    const onPageHide = () => {
      save();
      m.store.flush();
    };
    const onInput = () => m.restore?.cancel();
    const capture = { capture: true, passive: true };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("click", onClick, true);
    window.addEventListener("pagehide", onPageHide);
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(name, onInput, capture);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("pagehide", onPageHide);
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) window.removeEventListener(name, onInput, capture);
      window.cancelAnimationFrame(frame);
      window.clearTimeout(scrollEnd);
      m.restore?.cancel();
    };
  }, [m]);

  useLayoutEffect(() => {
    // a replace (a tab or a filter put in the address) is the same page: a restore under way goes on
    if (type !== "REPLACE") m.restore?.cancel();
    const key = entryKey(location);
    m.firstKey ??= location.key;
    if (location.key !== m.firstKey) m.moved = true;
    const first = !m.moved;
    const pathChanged = m.path !== null && m.path !== location.pathname;
    m.path = location.pathname;
    m.current = key;
    m.paused = false;
    const rec = m.store.get(key);
    const action = restoreAction({ type, first, documentNav: documentNav(), pathChanged, hasRecord: rec !== undefined });
    if (action === "top") {
      window.scrollTo(0, 0);
      // a new page whose link went with the old one: the focus would fall to <body>, so the keyboard and a
      // screen reader start at main instead (a control still on the page, or a field the page focused, keeps it)
      if (type === "PUSH" && pathChanged) {
        const active = document.activeElement;
        if (!active || active === document.body || !active.isConnected) document.getElementById("main")?.focus({ preventScroll: true });
      }
    }
    else if (action === "restore" && rec) m.restore = startRestore(m, rec);
  }, [m, location, type]);

  return null;
}

/** Holds the old place at once, waits each frame for the page to be ready, jumps, pins, then gives focus back. */
function startRestore(m: Memory, rec: ScrollRecord): Restore {
  const root = document.documentElement;
  const started = performance.now();
  const id = rec.a?.[0].startsWith("#") ? rec.a[0].slice(1) : null;
  let raf = 0;
  let revealed = false;
  let lastBottom = -1;
  let settled = 0;
  let pinFrames = -1;
  let still = 0;

  const set = (y: number) => {
    window.scrollTo(0, y);
    m.lastSet = window.scrollY;
  };
  const end = (focus: boolean) => {
    window.cancelAnimationFrame(raf);
    window.clearTimeout(bound);
    if (m.restore === restore) m.restore = null;
    root.removeAttribute("data-restoring");
    root.style.removeProperty("--restore-h");
    setScrollRestoring(false);
    if (focus) giveFocus(rec.f);
  };
  // a virtualised list that draws the anchor scrolls the window itself as it measures its rows
  const reveals = () => id !== null && revealFor(id) !== undefined;
  const target = (anchor: HTMLElement | null) => (anchor && rec.a ? anchorY(anchor.getBoundingClientRect().top, window.scrollY, rec.a[1]) : rec.y);

  const tick = () => {
    const anchor = rec.a ? query(rec.a[0]) : null;
    if (pinFrames >= 0) {
      const y = target(anchor);
      if (Math.abs(window.scrollY - y) > 1) {
        set(y);
        still = 0;
      } else still += 1;
      pinFrames += 1;
      if (still >= STILL_FRAMES || pinFrames >= PIN_FRAMES) return end(true);
      raf = window.requestAnimationFrame(tick);
      return;
    }
    if (rec.a && !anchor && id && !revealed && routeLoads.idle()) {
      const reveal = revealFor(id);
      if (reveal) revealed = reveal(id);
    }
    // moved while held, not by the person (their input cancels): back to the old place
    if (!reveals() && Math.abs(window.scrollY - m.lastSet) > 1) set(rec.y);
    const main = document.getElementById("main");
    const bottom = main ? Math.round(main.getBoundingClientRect().bottom + window.scrollY) : 0;
    settled = bottom === lastBottom ? settled + 1 : 0;
    lastBottom = bottom;
    const ready = restoreReady({ idle: routeLoads.idle(), hasAnchor: rec.a !== null, anchorFound: anchor !== null, contentBottom: bottom, y: rec.y, viewport: window.innerHeight, settled, elapsed: performance.now() - started });
    if (ready === "stop") return end(false);
    if (ready === "go") {
      set(target(anchor));
      root.setAttribute("data-restoring", "pin");
      pinFrames = 0;
    }
    raf = window.requestAnimationFrame(tick);
  };

  const restore: Restore = {
    cancel: () => end(false),
    tolerant: () => pinFrames < 0 || reveals(),
  };
  const bound = window.setTimeout(() => end(false), RESTORE_MS + 100);
  root.setAttribute("data-restoring", "hold");
  root.style.setProperty("--restore-h", `${rec.h}px`);
  setScrollRestoring(true);
  set(rec.y);
  raf = window.requestAnimationFrame(tick);
  return restore;
}
