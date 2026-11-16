// Reading mode (docs/specs/redesign/RULINGS.md, seventh round): on a write-up, a report view or a page, one key
// (`f`), the header's toggle or the palette hides the sidebar, the side panel and the rail and centres the
// document. One boolean, kept in memory and mirrored to sessionStorage so a reload keeps it and a new tab starts
// without it; what is drawn is derived (`readingShown`). Storage reads and writes are in try/catch: blocked
// storage means the mode lasts for this page load. components/ReadingMode.tsx is the DOM side.
import { useSyncExternalStore } from "react";
import { shortcutPage } from "./keys";

export const READING_KEY = "cosmos.reading-mode";

/** Whether the mode is offered here: exactly where the `?` overlay shows its Write-up group (a run's report,
 * a page, a study's Write-up tab; also on a share link). */
export function readingOffered(pathname: string, search: string): boolean {
  return shortcutPage(pathname, search) === "writeup";
}

/** Whether the mode is drawn: on, offered here, and not on a phone (a phone's page is one column already). */
export function readingShown(on: boolean, offered: boolean, phone: boolean): boolean {
  return on && offered && !phone;
}

/** The stored flag: on only for "on". */
export function parseReading(text: string | null): boolean {
  return text === "on";
}

/** An HTML report's path: its view keeps full width in reading mode, so the uploaded page gains the room. */
export function isFramePath(path: string): boolean {
  return /[.]html?$/i.test(path);
}

function load(): boolean {
  try {
    return parseReading(window.sessionStorage.getItem(READING_KEY));
  } catch {
    return false;
  }
}

/** The history entry here: its address and the router's key (a link to the same address is a new entry). */
function entry(): string {
  return `${window.location.pathname}${window.location.search} ${(window.history?.state as { key?: string } | null)?.key ?? ""}`;
}

/** The entry this tab was reloaded (or restored) on, else null: a reload in reading mode of a page whose URL
 * opens a thread (`?panel=`) keeps the mode, where a link to that thread ends it. */
function reloadedAt(): string | null {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav && nav.type !== "navigate" ? entry() : null;
  } catch {
    return null;
  }
}

let on = load();
let landing = reloadedAt();
const listeners = new Set<() => void>();

export function isReading(): boolean {
  return on;
}

/** Turns the mode on or off: the memory first, then sessionStorage, then the listeners. A repeated value does
 * nothing. */
export function setReading(next: boolean): void {
  if (next === on) return;
  on = next;
  try {
    if (next) window.sessionStorage.setItem(READING_KEY, "on");
    else window.sessionStorage.removeItem(READING_KEY);
  } catch {
    // storage blocked: the mode lasts for this page load
  }
  for (const listener of [...listeners]) listener();
}

/** A link that opens the side panel (`?panel=`: a link to a thread) ends the mode, so the thread shows; the
 * entry this tab was reloaded on keeps it. */
export function endReadingForPanelLink(): void {
  if (!on) return;
  try {
    if (landing !== null && landing === entry()) return;
  } catch {
    // no address: end it
  }
  setReading(false);
}

/** Calls `listener` on each change (before React renders it); returns the call that stops. */
export function subscribeReading(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The stored flag, kept up to date. */
export function useReading(): boolean {
  return useSyncExternalStore(subscribeReading, isReading, isReading);
}

/** For the tests: read the flag and the landing address again, and forget the listeners. */
export function resetReading(): void {
  on = load();
  landing = reloadedAt();
  listeners.clear();
}
