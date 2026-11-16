// Pick up where you left off: Back, Forward and reload return to the place on the page, and after keyboard use
// to the control, that the person left; a new page starts at the top. This module is the pure part (the
// decisions, the record and its store) and the flags pages read; `components/ScrollMemory.tsx` is the browser
// glue. Positions belong to a tab's history entries, so the store is sessionStorage.

/** The control activated with the keyboard before leaving: its id, else its href and which of those links it was. */
export type FocusLocator = { id: string } | { href: string; n: number };

/** One history entry's place: the window's scroll, the document's height, an anchor element and its top in the
 * viewport, and the control to focus again. */
export interface ScrollRecord {
  y: number;
  h: number;
  a: [selector: string, top: number] | null;
  f: FocusLocator | null;
}

/** A restore gives up after this long from the navigation, wherever it is. */
export const RESTORE_MS = 4000;
/** After the jump the place is held against late layout for at most this many frames... */
export const PIN_FRAMES = 20;
/** ...and no longer once it has stayed put for this many. */
export const STILL_FRAMES = 3;
/** Loaded, but the content's end (or the anchor) not there: go once the end has not moved for this many frames. */
export const SETTLE_FRAMES = 30;

const STORAGE_KEY = "cosmos.scroll";

/** The store's key for a history entry: its key and its address, so entries without a key ("default") stay apart. */
export function entryKey(loc: { key: string; pathname: string; search: string }): string {
  return `${loc.key}|${loc.pathname}${loc.search}`;
}

/**
 * What a location change does to the window's scroll. `first` is the document's first render, whose
 * `documentNav` (the navigation timing's type) says whether it came by Back, Forward or reload.
 */
export function restoreAction(i: { type: "POP" | "PUSH" | "REPLACE"; first: boolean; documentNav: string; pathChanged: boolean; hasRecord: boolean }): "restore" | "top" | "none" {
  if (i.first) return i.hasRecord && (i.documentNav === "back_forward" || i.documentNav === "reload") ? "restore" : "none";
  if (i.type === "REPLACE") return "none";
  if (i.type === "POP" && i.hasRecord) return "restore";
  return i.pathChanged ? "top" : "none";
}

/**
 * Whether the page is ready to take its old place, each frame of a restore. Ready when the route's placeholders
 * are gone, the anchor (if any) is drawn and the content reaches the old viewport's bottom, so that nothing is
 * cut short when the hold goes. A page that has loaded but whose content (or anchor) stops short goes once its
 * end has stayed put for SETTLE_FRAMES; the hold makes the document tall at once, so its height never counts.
 */
export function restoreReady(i: { idle: boolean; hasAnchor: boolean; anchorFound: boolean; contentBottom: number; y: number; viewport: number; settled: number; elapsed: number }): "wait" | "go" | "stop" {
  if (i.elapsed >= RESTORE_MS) return "stop";
  if (!i.idle) return "wait";
  if ((!i.hasAnchor || i.anchorFound) && i.contentBottom >= i.y + i.viewport) return "go";
  return i.settled >= SETTLE_FRAMES ? "go" : "wait";
}

/** The scroll that puts an anchor now `anchorTop` from the viewport's top (at `scrollY`) back at `savedTop`. */
export function anchorY(anchorTop: number, scrollY: number, savedTop: number): number {
  return Math.max(0, Math.round(scrollY + anchorTop - savedTop));
}

/**
 * The record after the window has scrolled to `y` between full snapshots: the anchor's top is where it is now
 * (`top`), or, when it is no longer drawn (a row a virtualised list has dropped), where the scroll moved it.
 */
export function scrolledRecord(rec: ScrollRecord | undefined, y: number, top: number | null): ScrollRecord {
  if (!rec) return { y, h: 0, a: null, f: null };
  return { ...rec, y, a: rec.a && [rec.a[0], Math.round(top ?? rec.a[1] - (y - rec.y))] };
}

/** A CSS identifier for any string (CSSOM's `CSS.escape`, which tests under Node lack). */
function cssEscape(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    const code = ch.charCodeAt(0);
    if (code === 0) out += "\ufffd";
    else if ((code >= 1 && code <= 31) || code === 127 || (/[0-9]/.test(ch) && (i === 0 || (i === 1 && value[0] === "-")))) out += `\\${code.toString(16)} `;
    else if (i === 0 && ch === "-" && value.length === 1) out += "\\-";
    else if (code >= 128 || /[-_a-zA-Z0-9]/.test(ch)) out += ch;
    else out += `\\${ch}`;
  }
  return out;
}

/**
 * The selector that finds an element again after the page is drawn anew: its id, or a star's `data-star` (stars
 * have no id). Not React's `useId` ids (they hold ':' and change between mounts), nor `main` or `root`.
 */
export function anchorSelector(el: { id: string; dataset: { star?: string } }): string | null {
  if (el.id && !el.id.includes(":") && el.id !== "main" && el.id !== "root") return `#${cssEscape(el.id)}`;
  if (el.dataset.star) return `[data-star="${el.dataset.star.replace(/["\\]/g, "\\$&")}"]`;
  return null;
}

/** The locator of a control the keyboard activated: its id, else its href and its place among links to it. */
export function focusLocator(el: { id: string; getAttribute(n: string): string | null } | null, sameHref: (href: string) => unknown[]): FocusLocator | null {
  if (!el) return null;
  if (el.id && !el.id.includes(":")) return { id: el.id };
  const href = el.getAttribute("href");
  if (href === null) return null;
  const n = sameHref(href).indexOf(el);
  return n < 0 ? null : { href, n };
}

function isRecord(v: unknown): v is ScrollRecord {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  const a = r.a;
  const f = r.f as Record<string, unknown> | null | undefined;
  return (
    typeof r.y === "number" &&
    typeof r.h === "number" &&
    (a === null || (Array.isArray(a) && a.length === 2 && typeof a[0] === "string" && typeof a[1] === "number")) &&
    (f === null || (typeof f === "object" && f !== undefined && (typeof f.id === "string" || (typeof f.href === "string" && typeof f.n === "number"))))
  );
}

export interface ScrollStore {
  get(key: string): ScrollRecord | undefined;
  put(key: string, rec: ScrollRecord): void;
  /** Writes the records to storage. */
  flush(): void;
}

/**
 * The records, the least recently written dropped past `limit`: a Map, written to `storage` as a JSON array of
 * [key, record], oldest first, on `flush`. Junk in storage, or a storage that throws, gives a store in memory.
 */
export function createScrollStore(storage: Pick<Storage, "getItem" | "setItem"> | null, limit = 50): ScrollStore {
  const records = new Map<string, ScrollRecord>();
  try {
    const raw: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "[]");
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && isRecord(entry[1])) records.set(entry[0], entry[1]);
      }
    }
  } catch {
    records.clear();
  }
  return {
    get: (key) => records.get(key),
    put(key, rec) {
      records.delete(key);
      records.set(key, rec);
      while (records.size > limit) records.delete(records.keys().next().value!);
    },
    flush() {
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify([...records]));
      } catch {
        // full or blocked: the records stay in memory
      }
    },
  };
}

// Virtualised content: a list that draws only the rows in view registers how to bring one of its rows (by id
// prefix) into the DOM, so a restore can find its anchor.
const reveals = new Map<string, (id: string) => boolean>();

/** `reveal(id)` draws the row with that id (and says whether it knows it); the returned function unregisters. */
export function registerReveal(prefix: string, reveal: (id: string) => boolean): () => void {
  reveals.set(prefix, reveal);
  return () => {
    if (reveals.get(prefix) === reveal) reveals.delete(prefix);
  };
}

export function revealFor(id: string): ((id: string) => boolean) | undefined {
  for (const [prefix, reveal] of reveals) if (id.startsWith(prefix)) return reveal;
  return undefined;
}

// A page's own scroll to a deep link (`#b-`, `?claim=`, `#health`, a transcript's highlight) yields while a
// restore puts the window back.
let restoring = false;
export function scrollRestoring(): boolean {
  return restoring;
}
export function setScrollRestoring(on: boolean): void {
  restoring = on;
}

// The focus a restore gives back is not the person's: the evidence peek does not open on it.
let givingFocus = false;
export function restoringFocus(): boolean {
  return givingFocus;
}
export function setRestoringFocus(on: boolean): void {
  givingFocus = on;
}
