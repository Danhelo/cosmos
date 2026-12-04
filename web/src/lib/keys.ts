// Keyboard shortcuts (docs/SPEC.md "v2: Reading tools"): which keys there are, what they do, and the pure
// parts of handling them. `components/Shortcuts.tsx` listens for keys and runs the handlers pages register.

export type Action =
  | "message.next"
  | "message.prev"
  | "range.next"
  | "range.prev"
  | "range.clear"
  | "event.next"
  | "event.prev"
  | "branch.prev"
  | "branch.next"
  | "tab.1"
  | "tab.2"
  | "tab.3"
  | "tab.4"
  | "tab.5"
  | "sample.next"
  | "sample.prev"
  | "search"
  | "comment"
  | "highlight"
  | "share"
  | "copy.link"
  | "go.home"
  | "go.run"
  | "go.search"
  | "go.interventions"
  | "palette"
  | "panel"
  | "reading"
  | "help";

export type ShortcutGroup = "Transcript" | "Samples" | "Run grid" | "Blind review" | "Write-up" | "Go to" | "Help";

/** The kinds of page a row of the `?` overlay can be limited to. */
export type ShortcutPage = "run" | "sample" | "review" | "writeup";

interface ShortcutRow {
  /** What to press: each entry is one key, a key sequence written with a space (`g r`), or a chord written
   * with a plus (`Shift+J`). */
  keys: string[];
  label: string;
  group: ShortcutGroup;
  /** How the overlay joins the keys: "/" (one or the other, the default), "–" (a run of keys, 1–5) or " "
   * (keys listed side by side, `← → ↑ ↓`). */
  join?: "/" | "–" | " ";
  /** Only on pages of these kinds (unset: every page). */
  pages?: ShortcutPage[];
}

/** A shortcut the app's key reader runs (`action`), or a row that only lists keys a part of a page handles
 * itself while it has focus (`display`, the run grid's arrows). */
export type Shortcut = (ShortcutRow & { action: Action; display?: undefined }) | (ShortcutRow & { display: true; action?: undefined });

/** Every shortcut, in the order the `?` overlay lists them. */
export const SHORTCUTS: Shortcut[] = [
  { keys: ["j", "k"], action: "message.next", label: "Next / previous message", group: "Transcript" },
  { keys: ["Shift+J", "Shift+K"], action: "range.next", label: "Extend the selected range down / up a message", group: "Transcript" },
  { keys: ["Esc"], action: "range.clear", label: "Clear the selected range", group: "Transcript" },
  { keys: ["n", "p"], action: "event.next", label: "Next / previous auditor event or intervention", group: "Transcript" },
  { keys: ["[", "]"], action: "branch.prev", label: "Previous / next branch", group: "Transcript" },
  { keys: ["c"], action: "comment", label: "Comment on the focused message (or the selected range)", group: "Transcript" },
  { keys: ["h"], action: "highlight", label: "Highlight the selected text (else the focused message or the selected range)", group: "Transcript" },
  { keys: ["y"], action: "copy.link", label: "Copy the link to the focused message (or the selected range)", group: "Transcript" },
  { keys: ["s"], action: "share", label: "Share the selected range, else the sample", group: "Transcript" },
  { keys: ["1", "5"], join: "–", action: "tab.1", label: "Switch to the sample's 1st to 5th tab (Transcript, Branches, …)", group: "Samples" },
  { keys: ["e"], action: "sample.next", label: "Next sample in the run grid with the same health level (in a health queue, the queue's next)", group: "Samples" },
  { keys: ["Shift+E"], action: "sample.prev", label: "Previous sample in the run grid with the same health level (in a health queue, the queue's previous)", group: "Samples" },
  { keys: ["←", "→", "↑", "↓"], join: " ", display: true, label: "Move between samples on the grid", group: "Run grid", pages: ["run"] },
  { keys: ["Home", "End"], join: " ", display: true, label: "First or last sample of the row", group: "Run grid", pages: ["run"] },
  { keys: ["Enter"], display: true, label: "Open the sample", group: "Run grid", pages: ["run"] },
  { keys: ["1", "2", "3"], display: true, label: "Answer the claim", group: "Blind review", pages: ["review"] },
  { keys: ["e"], display: true, label: "Set the claim aside", group: "Blind review", pages: ["review"] },
  { keys: ["j", "k"], display: true, label: "Next / previous block", group: "Write-up", pages: ["writeup"] },
  { keys: ["c"], display: true, label: "Comment on the selected block", group: "Write-up", pages: ["writeup"] },
  { keys: ["f"], action: "reading", label: "Enter or leave reading mode", group: "Write-up", pages: ["writeup"] },
  // reading mode takes Esc through `range.clear` (components/ReadingMode.tsx); a document part that registers its
  // own `range.clear` must call `setReading(false)` first while the mode is shown, or use the kit's Popover
  { keys: ["Esc"], display: true, label: "Leave reading mode", group: "Write-up", pages: ["writeup"] },
  { keys: ["⌘K"], action: "palette", label: "Search, go to or ask", group: "Go to" },
  { keys: ["/"], action: "search", label: "Search: the page's search box, else the palette", group: "Go to" },
  { keys: ["⌘J"], action: "panel", label: "Open or close the side panel", group: "Go to" },
  { keys: ["g h"], action: "go.home", label: "Go to Home", group: "Go to" },
  { keys: ["g r"], action: "go.run", label: "Go to the run", group: "Go to" },
  { keys: ["g s"], action: "go.search", label: "Go to search", group: "Go to" },
  { keys: ["g i"], action: "go.interventions", label: "Go to interventions", group: "Go to" },
  { keys: ["?"], action: "help", label: "Show or hide this help", group: "Help" },
];

/** What works on a share link's read-only pages: moving through the transcript, opening a thread that has
 * comments, and this help. Nothing that leads outside the link or writes. */
export const SHARED_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "message.next",
  "message.prev",
  "range.next",
  "range.prev",
  "range.clear",
  "event.next",
  "event.prev",
  "branch.next",
  "branch.prev",
  "tab.1",
  "tab.2",
  "tab.3",
  "tab.4",
  "tab.5",
  "comment",
  "copy.link",
  "reading",
  "help",
]);

/** The kind of page a path shows, for the overlay's rows: a run (`/runs/x`, also on a share link), a sample, a
 * study's blind review, or a write-up (a report, a page, a study's Write-up tab). */
export function shortcutPage(pathname: string, search = ""): ShortcutPage | null {
  if (/^\/studies\/[^/]+\/review\/?$/.test(pathname)) return "review";
  if (/^(\/s\/[^/]+)?\/runs\/[^/]+\/reports\/./.test(pathname) || /^(\/s\/[^/]+)?\/pages\/\d+\/?$/.test(pathname)) return "writeup";
  if (/^(\/s\/[^/]+)?\/studies\/[^/]+\/?$/.test(pathname) && new URLSearchParams(search).get("tab") === "writeup") return "writeup";
  if (/^(\/s\/[^/]+)?\/runs\/[^/]+\/?$/.test(pathname)) return "run";
  if (/^(\/s\/[^/]+)?\/samples\//.test(pathname)) return "sample";
  return null;
}

/** The rows the `?` overlay lists on a page of this kind; on a share link's pages the actions are the reading
 * ones (`SHARED_ACTIONS`) and the rows that only list keys stay. */
export function shownShortcuts(page: ShortcutPage | null, shared: boolean): Shortcut[] {
  return SHORTCUTS.filter((s) => (!s.pages || (page !== null && s.pages.includes(page))) && (s.display || !shared || SHARED_ACTIONS.has(s.action)));
}

const SINGLE: Record<string, Action> = {
  j: "message.next",
  k: "message.prev",
  // Shift+J and Shift+K (the key a shifted letter types)
  J: "range.next",
  K: "range.prev",
  Escape: "range.clear",
  n: "event.next",
  p: "event.prev",
  "[": "branch.prev",
  "]": "branch.next",
  "1": "tab.1",
  "2": "tab.2",
  "3": "tab.3",
  "4": "tab.4",
  "5": "tab.5",
  e: "sample.next",
  E: "sample.prev",
  "/": "search",
  c: "comment",
  h: "highlight",
  s: "share",
  y: "copy.link",
  f: "reading",
  "?": "help",
};

const SEQUENCES: Record<string, Action> = {
  "g h": "go.home",
  "g r": "go.run",
  "g s": "go.search",
  "g i": "go.interventions",
};

/** How long the second key of a sequence (`g r`) may take. */
export const SEQUENCE_MS = 1500;

export interface KeyStroke {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/**
 * A reader of keystrokes: each call takes one key press and returns the action it completes, if any. `g`
 * starts a sequence; a second key that completes none is read on its own (so `g j` still moves on). Keys
 * with Ctrl, Cmd or Alt are the browser's (⌘K and ⌘J are read by the palette's chords, components/Palette.tsx).
 */
export function createKeyReader(timeout = SEQUENCE_MS): (stroke: KeyStroke, now: number) => Action | null {
  let pending: { key: string; at: number } | null = null;
  return (stroke, now) => {
    const started = pending;
    pending = null;
    if (stroke.ctrlKey || stroke.metaKey || stroke.altKey) return null;
    if (started && now - started.at <= timeout) {
      const action = SEQUENCES[`${started.key} ${stroke.key}`];
      if (action) return action;
    }
    if (stroke.key === "g") {
      pending = { key: "g", at: now };
      return null;
    }
    return SINGLE[stroke.key] ?? null;
  };
}

/** What a focused element is, as far as typing goes. */
export interface FocusTarget {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

const TEXT_INPUTS = new Set(["", "text", "search", "email", "number", "password", "url", "tel", "date", "datetime-local", "month", "time", "week"]);

/** Whether keys typed into `target` are text (shortcuts are ignored then). A checkbox or a button is not. */
export function isTyping(target: FocusTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && TEXT_INPUTS.has((target.type ?? "").toLowerCase());
}

/**
 * The index of the next entry of `matches` after `from` (`delta` 1) or before it (-1); null when there is
 * none. From nowhere (`from` -1), forward starts at the top and backward at the bottom.
 */
export function step(matches: boolean[], from: number, delta: 1 | -1): number | null {
  if (from < 0 && delta < 0) from = matches.length;
  for (let i = from + delta; i >= 0 && i < matches.length; i += delta) {
    if (matches[i]) return i;
  }
  return null;
}

/** The entry of `list` next to `current` (clamped at both ends; null when that would not move). */
export function neighbour<T>(list: T[], current: T | null | undefined, delta: 1 | -1): T | null {
  if (!list.length) return null;
  const at = current === null || current === undefined ? -1 : list.indexOf(current);
  if (at < 0) return delta > 0 ? list[0]! : list[list.length - 1]!;
  const next = at + delta;
  return next >= 0 && next < list.length ? list[next]! : null;
}

/** A sample as the `e` key sees it: its id and its health level (null when the server sends none). */
export interface LevelledSample {
  id: number;
  level: string | null;
}

/**
 * The sample `e` opens from `currentId` (`E`: `delta` -1): the next (previous) one in grid order with the same
 * health level, wrapping around; when the run has no health levels, simply the next (previous) sample. Null
 * when there is none.
 */
export function nextSameLevel(order: LevelledSample[], currentId: number, delta: 1 | -1 = 1): number | null {
  const at = order.findIndex((s) => s.id === currentId);
  if (at < 0 || order.length < 2) return null;
  const level = order[at]!.level;
  for (let i = 1; i < order.length; i += 1) {
    const s = order[(((at + delta * i) % order.length) + order.length) % order.length]!;
    if (level === null || s.level === level) return s.id;
  }
  return null;
}

/** Where a sample sits in a triage queue (`?queue=health:<level>`): the run's samples at that level, in grid
 * order (`ids`), the sample's place among them (`at`, -1 when it is not one of them), and the samples the
 * triage bar's steps and `E` / `e` open (`before`, `after`). A queue has ends: no step wraps around. From a
 * sample outside the queue, `e` opens the queue's first sample and `E` nothing. */
export function queueSteps(order: LevelledSample[], currentId: number, level: string): { ids: number[]; at: number; before: number | null; after: number | null } {
  const ids = order.filter((s) => s.level === level).map((s) => s.id);
  const at = ids.indexOf(currentId);
  return { ids, at, before: at > 0 ? ids[at - 1]! : null, after: at >= 0 ? (ids[at + 1] ?? null) : (ids[0] ?? null) };
}

/** A triage queue from a sample link's `?queue=health:<level>` (the run's health panel links them): the level,
 * or null for no queue or one this page does not know (ignored). */
export function healthQueue(param: string | null): "clean" | "notice" | "dirty" | null {
  const m = /^health:(clean|notice|dirty|unflagged|warning|problem)$/.exec(param ?? "");
  return m ? (QUEUE_LEVELS[m[1]!] ?? null) : null;
}

/** A queue's level by its word in the URL: the label (`warning`) or the API's word (`notice`, older links). */
const QUEUE_LEVELS: Record<string, "clean" | "notice" | "dirty"> = { clean: "clean", notice: "notice", dirty: "dirty", unflagged: "clean", warning: "notice", problem: "dirty" };

/** The range Shift+J (`delta` 1) or Shift+K (-1) makes: from the anchor to one message past the range's far
 * end (the end away from the anchor), over the given message seqs in order. A single focused message is a
 * range of one, anchored on itself. Null when there is no message to grow to. */
export function growRange(seqs: number[], range: { from: number; to: number } | null, anchor: number | null, delta: 1 | -1): { from: number; to: number } | null {
  if (!range) return null;
  const start = anchor !== null && anchor >= range.from && anchor <= range.to ? anchor : delta > 0 ? range.from : range.to;
  const end = start === range.from ? range.to : range.from;
  const at = seqs.indexOf(end);
  const next = at < 0 ? null : seqs[at + delta];
  if (next === undefined || next === null) return null;
  return { from: Math.min(start, next), to: Math.max(start, next) };
}

/** The event the transcript sends on `h`; the highlight dialog's `SelectionHighlighter` (pages/sample/Highlights.tsx)
 * listens for it on `window`. */
export const HIGHLIGHT_EVENT = "cosmos:highlight";

/** What `h` asks to highlight: the selected text and the message(s) it is in. */
export interface HighlightRequest {
  sampleId: number;
  branch: string;
  kind: string;
  agent: string | null;
  /** The message the selection starts in, else the focused one. */
  seqFrom: number | null;
  seqTo: number | null;
  /** The selected text (empty when nothing is selected). */
  quote: string;
}
