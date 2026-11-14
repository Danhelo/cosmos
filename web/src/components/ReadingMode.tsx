// Reading mode's DOM side (lib/reading.ts holds the state): which pages offer it and whether it is drawn, the
// key, Esc and the palette row (ReadingKeys, mounted once by the app's Layout and once by a share link's), and
// the page header's toggle. The shell draws it from one attribute, `data-reading-mode` on `div.app`.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useShare } from "../hooks";
import { usePaletteActions } from "../lib/palette";
import { isReading, readingOffered, readingShown, setReading, subscribeReading, useReading } from "../lib/reading";
import { usePanelState } from "../lib/sidePanel";
import { useShortcuts } from "./Shortcuts";
import { Button, cx, usePhone } from "./ui";

/** What reading mode hides; focus inside them moves to `main` when the mode starts (as does focus on what a
 * toggle unmounts: the rail's outline going in, the outline's fold coming out). */
const HIDDEN = ".app-nav, .side-panel, .report-rail";
/** The places a toggle keeps where they were: a document's blocks and the page's title. */
const PLACES = 'main [id^="b-"], main h1';

/** Whether this page offers reading mode and whether it is drawn now. */
export function useReadingMode(): { offered: boolean; shown: boolean } {
  const { pathname, search } = useLocation();
  const phone = usePhone();
  const on = useReading();
  const offered = readingOffered(pathname, search);
  return { offered, shown: readingShown(on, offered, phone) };
}

/** Whether a document's rail shows beside it (not on a phone, not while the side panel is open, not in reading
 * mode): where it does not, a block's thread opens in the side panel. */
export function useRailShowing(): boolean {
  const phone = usePhone();
  const { open } = usePanelState();
  const { shown } = useReadingMode();
  return !phone && !open && !shown;
}

const toggle = () => setReading(!isReading());
const leave = () => setReading(false);

/** The key `f`, Esc while shown and the palette row; ends the mode on a page that does not offer it; moves focus
 * out of what it hides and keeps the reading place across a toggle. */
export function ReadingKeys(): null {
  const { pathname, search } = useLocation();
  const share = useShare();
  const phone = usePhone();
  const { offered, shown } = useReadingMode();
  const active = offered && !phone;

  // a held `f` toggles once
  const repeat = useRef(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      repeat.current = event.repeat;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useShortcuts(
    {
      reading: () => {
        if (!repeat.current) toggle();
      },
      ...(shown ? { "range.clear": leave } : {}),
    },
    active,
  );
  usePaletteActions(active && !share ? [{ id: "reading", label: shown ? "Leave reading mode" : "Reading mode", icon: "reading", kbd: "f", run: toggle }] : []);

  // leaving the documents (to Claims, a sample, blind review) ends the mode, in any chrome
  useEffect(() => {
    if (!offered && isReading()) setReading(false);
  }, [offered]);

  // the first block (or the title) in view, taken before the change renders, comes back to the same height after
  const here = `${pathname}${search}`;
  const hereRef = useRef(here);
  hereRef.current = here;
  const activeRef = useRef(active);
  activeRef.current = active;
  const place = useRef<{ key: string; el: Element; top: number } | null>(null);
  const held = useRef<Element | null>(null);
  useEffect(
    () =>
      subscribeReading(() => {
        held.current = document.activeElement;
        // only a change that is drawn (on a phone, or off the documents, nothing moves)
        const el = activeRef.current ? [...document.querySelectorAll(PLACES)].find((e) => e.getBoundingClientRect().bottom > 0) : undefined;
        place.current = el ? { key: hereRef.current, el, top: el.getBoundingClientRect().top } : null;
      }),
    [],
  );
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const was = held.current;
    held.current = null;
    const toMain = () => document.getElementById("main")?.focus({ preventScroll: true });
    if (was instanceof HTMLElement && shown && was.isConnected && was.closest(HIDDEN)) toMain();
    // gone: once this commit's other effects have run (the palette gives focus back to what opened it), only if
    // focus found nothing
    else if (was instanceof HTMLElement && !was.isConnected)
      queueMicrotask(() => {
        if (!document.activeElement || document.activeElement === document.body) toMain();
      });
    const kept = place.current;
    place.current = null;
    if (!kept || kept.key !== hereRef.current || !kept.el.isConnected) return;
    window.scrollTo({ top: window.scrollY + kept.el.getBoundingClientRect().top - kept.top });
  }, [shown]);
  return null;
}

/** The page header's toggle (PageHeader's `aside`, before the side panel's), pressed as the kit's toggles are;
 * nothing where the mode is not offered or on a phone. */
export function ReadingToggle(): ReactNode {
  const phone = usePhone();
  const { offered, shown } = useReadingMode();
  if (!offered || phone) return null;
  return <Button variant="ghost" icon="reading" iconOnly aria-label="Reading mode" title="Reading mode" aria-pressed={shown} className={cx("reading-toggle", shown && "btn-active")} onClick={toggle} />;
}

/** The toggle for a header's `aside`, or undefined where it draws nothing (so the header keeps no empty slot). */
export function useReadingToggle(): ReactNode {
  const phone = usePhone();
  const { offered } = useReadingMode();
  return offered && !phone ? <ReadingToggle /> : undefined;
}
