// The side panel's contract (docs/specs/14 §2.7, §5.5): what a page registers with `usePanel` and how anything
// opens the panel. One store holds the open state, the selected tab, full width, the pending question and target,
// the Threads count and the registrations (the newest mounted wins); components/SidePanel.tsx draws it. The pure
// parts (`defaultOpen`, `readPanelParams`, `availableTabs`, `defaultTab`, `tabCount`) are exported for the tests.
// Storage reads and writes are in try/catch: missing or unreadable means the defaults.
import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { Message, MessageKind } from "../api";
import { endReadingForPanelLink, isReading, setReading } from "./reading";

export type PanelTab = "threads" | "ask" | "details";
export type PanelKind = "home" | "list" | "run" | "sample" | "study" | "writeup" | "other";
export type PanelScope = { project: string } | { run: string } | { sample: number } | { study: string };
/** What the Ask tab asks about (spec 15's nine types); `label` is also the palette's Ask row subject. */
export interface AskContext {
  type: string;
  id: string;
  url: string;
  label: string;
}
export interface ThreadTarget {
  target_type: string;
  target_id: string;
  label: string;
}
export interface DetailsSection {
  id: string;
  title: string;
  open?: boolean;
  body: ReactNode;
}
/** The sample page's transcript, handed to spec 15's ThreadsTab as it is. */
export interface TranscriptFacts {
  messages: Map<number, Message>;
  kind: MessageKind;
  loaded: boolean;
  transcriptSize?: number;
  agent?: string | null;
  /** False on a live run's provisional sample: its messages take no thread until the run's files are uploaded. */
  anchors?: boolean;
  onJump: (seq: number, to?: number) => void;
}
export type PendingAsk = { text: string; send: boolean };

export interface PanelRegistration {
  kind: PanelKind;
  scope: PanelScope;
  context: AskContext;
  targets?: ThreadTarget[];
  details?: DetailsSection[];
  threadsLead?: ReactNode;
  threadsAfter?: ReactNode;
  transcript?: TranscriptFacts;
  hold?: ReactNode;
  defaultOpen?: boolean;
}

/** Which of spec 15's tabs exist yet (components/SidePanel.tsx says, from its two marked lines). */
export interface ProvidedTabs {
  threads: boolean;
  ask: boolean;
}

/** The URL parameters the frame keeps while the panel is open; spec 15 reads the last three. */
const PANEL_PARAMS = ["panel", "thread", "comment", "ask"] as const;
const TABS: readonly PanelTab[] = ["threads", "ask", "details"];
/** Above this width the panel sits beside `main` and may open by itself; at or under it, never. */
const WIDE = 1100;

// ------------------------------------------------------------------ pure

/** Whether the panel starts open: never at 1100px or under; above, the viewer's stored choice for the kind, else
 * the page's own default, else closed: a first visit gets the whole width, not a column of empty threads. The
 * kind only keys the stored choice. */
export function defaultOpen(_kind: PanelKind, width: number, stored: boolean | null, page?: boolean): boolean {
  if (width <= WIDE) return false;
  if (stored !== null) return stored;
  return page ?? false;
}

/** Whether the panel decides again (`decidePanel`): on a new page, and on the same page once the page's own
 * registration first arrives (before it, the project's default stands in). A page that registers again under another kind (a study's Transcript tab registers a sample)
 * keeps the panel as it is. `was` is the last decision's page and whether it had a registration. */
export function panelDecides(was: { pathname: string; registered: boolean }, pathname: string, registered: boolean): boolean {
  return was.pathname !== pathname || (!was.registered && registered);
}

/** `?panel=threads|ask|details` and the parameters that ride along with it (`thread`, `comment`, `ask`). */
export function readPanelParams(search: string): { tab?: PanelTab; keep: Record<string, string> } {
  const params = new URLSearchParams(search);
  const panel = params.get("panel");
  const keep: Record<string, string> = {};
  for (const key of PANEL_PARAMS.slice(1)) {
    const value = params.get(key);
    if (value !== null) keep[key] = value;
  }
  return { tab: TABS.find((t) => t === panel), keep };
}

/** The tabs a registration fills, in order. Threads and Ask need spec 15's content, or a `hold` to show in their
 * place; Details needs a section. No registration (outside a project's scope): none. */
export function availableTabs(reg: PanelRegistration | null, provided: ProvidedTabs): PanelTab[] {
  if (!reg) return [];
  const held = reg.hold !== undefined && reg.hold !== null;
  const tabs: PanelTab[] = [];
  if (provided.threads || held) tabs.push("threads");
  if (provided.ask || held) tabs.push("ask");
  if (reg.details?.length) tabs.push("details");
  return tabs;
}

/** Threads when shown, else Details, else what there is. */
export function defaultTab(available: PanelTab[]): PanelTab {
  if (available.includes("threads")) return "threads";
  if (available.includes("details")) return "details";
  return available[0] ?? "details";
}

/** The Threads tab's count: hidden at 0, while unknown and while the panel is held. */
export function tabCount(n: number | null, held: boolean): number | undefined {
  return n && n > 0 && !held ? n : undefined;
}

const storageKey = (kind: PanelKind) => `cosmos.panel.${kind}`;

/** The viewer's open or closed choice for a page kind, or null when none is stored or storage fails. */
export function loadPanelChoice(kind: PanelKind): boolean | null {
  try {
    const value = window.localStorage.getItem(storageKey(kind));
    return value === "open" ? true : value === "closed" ? false : null;
  } catch {
    return null;
  }
}

function savePanelChoice(kind: PanelKind, open: boolean): void {
  try {
    if (window.innerWidth <= WIDE) return; // the choice applies above 1100px only
    window.localStorage.setItem(storageKey(kind), open ? "open" : "closed");
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}

// ------------------------------------------------------------------ the store

interface Entry {
  id: number;
  reg: PanelRegistration;
}

interface State {
  open: boolean;
  /** The chosen tab; null (or one not available) means the default tab. */
  tab: PanelTab | null;
  full: boolean;
  ask: PendingAsk | null;
  /** A Details section id or an element id the panel scrolls to once it renders, then clears. */
  target: string | null;
  /** Focus moves into the panel when it next renders (opened by the viewer, not by default or the URL): to the
   * selected tab, or, opened with a question or a target, to the tab's `[data-panel-autofocus]` element. */
  focus: false | "tab" | "marked";
  threads: number | null;
  /** A close request is under way: the frame keeps the panel, inert, until its exit ends (endPanelExit). */
  leaving: boolean;
}

const CLOSED: State = { open: false, tab: null, full: false, ask: null, target: null, focus: false, threads: null, leaving: false };

let entries: Entry[] = [];
let nextId = 0;
let fallback: PanelRegistration | null = null;
// the page's project is known but `/api/me`, which says whether the viewer is in it, is not yet
let scopePending = false;
let provided: ProvidedTabs = { threads: false, ask: false };
let state: State = { ...CLOSED };
let opener: HTMLElement | null = null;
let navigate: ((mutate: (params: URLSearchParams) => void) => void) | null = null;
let version = 0;
const listeners = new Set<() => void>();

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

function set(next: Partial<State>) {
  state = { ...state, ...next };
  emit();
}

/** Subscribes to every change of the panel (for useSyncExternalStore). */
export function subscribePanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A number that changes with every change of the panel (useSyncExternalStore's snapshot). */
export function panelVersion(): number {
  return version;
}

/** Whether a page has registered its own panel (not only the project's default). */
export function pageRegistered(): boolean {
  return currentRegistration() !== null && entries.length > 0;
}

/** The live registration: the newest a page mounted, else the project's default, else none (outside a scope).
 * While the scope waits for `/api/me`, a page that loaded its own data counts already, so its panel opens with
 * its content instead of a frame later (which would shift the page). */
export function currentRegistration(): PanelRegistration | null {
  if (!fallback) return scopePending ? (entries[entries.length - 1]?.reg ?? null) : null;
  return entries[entries.length - 1]?.reg ?? fallback;
}

/** Adds a page's registration (the newest wins); `remove` restores the one before it. */
export function registerPanel(reg: PanelRegistration): { update: (reg: PanelRegistration) => void; remove: () => void } {
  const entry: Entry = { id: ++nextId, reg };
  entries = [...entries, entry];
  emit();
  return {
    update(next) {
      if (sameRegistration(entry.reg, next)) return;
      entry.reg = next;
      emit();
    },
    remove() {
      entries = entries.filter((e) => e.id !== entry.id);
      emit();
    },
  };
}

function sameRegistration(a: PanelRegistration, b: PanelRegistration): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof PanelRegistration>;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    // scope and context are usually written inline: compare their fields
    if ((key === "scope" || key === "context") && x && y && JSON.stringify(x) === JSON.stringify(y)) continue;
    return false;
  }
  return true;
}

/** The registration of a page in a project's scope that registers nothing (kind `other`, the project's
 * context); null outside any project's scope, where the panel is not shown. */
export function setPanelFallback(project: string | undefined, pending = false): void {
  const next: PanelRegistration | null = project
    ? { kind: "other", scope: { project }, context: { type: "project", id: project, url: `/p/${project}`, label: "this project" } }
    : null;
  if (fallback?.context.id === next?.context.id && scopePending === pending) return;
  fallback = next;
  scopePending = pending;
  emit();
}

/** Which of spec 15's tabs exist (called once by components/SidePanel.tsx). */
export function providePanelTabs(tabs: ProvidedTabs): void {
  provided = tabs;
  emit();
}

/** How the frame changes the URL (set by the provider, which has the router). */
export function setPanelNavigator(fn: typeof navigate): void {
  navigate = fn;
}

/** The tabs the live registration fills. */
export function panelTabs(): PanelTab[] {
  return availableTabs(currentRegistration(), provided);
}

/** What the frame draws: the state, the tab in effect, the tabs and whether the page holds the panel. */
export function panelView() {
  const reg = currentRegistration();
  const available = availableTabs(reg, provided);
  const tab = state.tab && available.includes(state.tab) ? state.tab : defaultTab(available);
  const held = !!reg && reg.hold !== undefined && reg.hold !== null;
  return { ...state, open: state.open && available.length > 0, tab, available, held, reg, count: tabCount(state.threads, held) };
}

/** Opens the panel on `tab`. `target` is a Details section id (that section opens, scrolls into view and takes
 * focus), a thread key `<target_type>:<target_id>` (the URL gains `thread`; spec 15 resolves it) or an element
 * id inside the tab (it scrolls into view). While the page holds the panel, Threads and Ask open on the held
 * node and the target and the pending question are dropped. */
export function openPanel(tab: PanelTab, target?: string, opts?: { ask?: PendingAsk }): void {
  const reg = currentRegistration();
  if (!reg || !availableTabs(reg, provided).length) return;
  // the panel shows what was asked for: reading mode, which hides it, ends
  if (isReading()) setReading(false);
  const held = reg.hold !== undefined && reg.hold !== null;
  const drop = held && tab !== "details";
  const marked = !drop && (target !== undefined || opts?.ask !== undefined);
  rememberOpener();
  set({ open: true, leaving: false, tab, focus: marked ? "marked" : "tab", target: drop ? null : (target ?? null), ask: drop ? null : (opts?.ask ?? state.ask) });
  if (!drop && tab === "threads" && target?.includes(":")) {
    navigate?.((params) => {
      params.set("panel", "threads");
      params.set("thread", target);
    });
  }
  savePanelChoice(reg.kind, true);
}

/** Closes the panel: focus goes back to what opened it (else `main`) at once, and the URL loses `panel`,
 * `thread`, `comment` and `ask`. */
export function closePanel(): void {
  if (!state.open) return;
  const reg = currentRegistration();
  set({ open: false, leaving: true, target: null, ask: null, focus: false });
  const back = opener && opener.isConnected ? opener : typeof document !== "undefined" ? document.getElementById("main") : null;
  opener = null;
  back?.focus({ preventScroll: true });
  clearPanelParams();
  if (reg) savePanelChoice(reg.kind, false);
}

/** ⌘J and the page header's toggle: opens the panel on its tab, or closes it; in reading mode, which hides an
 * open panel, shows it. Nothing where no tab is filled. */
export function togglePanel(): void {
  const view = panelView();
  if (!view.available.length) return;
  if (view.open && !isReading()) closePanel();
  else openPanel(view.tab);
}

/** The tab row's choice. */
export function selectPanelTab(tab: PanelTab): void {
  set({ tab });
}

/** The closing panel's exit has ended (or there is none): it unmounts, and full width is off again. */
export function endPanelExit(): void {
  if (!state.leaving) return;
  set({ leaving: false, full: false });
}

/** "Open full width" and "Return to the side". */
export function setPanelFull(full: boolean): void {
  set({ full });
}

/** The pending question of `openPanel("ask", …)`, once; then null. */
export function takeAsk(): PendingAsk | null {
  const ask = state.ask;
  if (ask) state = { ...state, ask: null }; // no emit: the Ask tab that takes it is already rendering
  return ask;
}

/** The target to scroll to and whether focus moves in, once (the frame calls it after it renders). */
export function takePanelFocus(): { focus: State["focus"]; target: string | null } {
  const out = { focus: state.focus, target: state.target };
  if (out.focus || out.target) state = { ...state, focus: false, target: null };
  return out;
}

/** The Threads tab's count of open threads in scope (spec 15's ThreadsTab); null while unknown. */
export function setTabCount(_tab: "threads", n: number | null): void {
  if (state.threads === n) return;
  set({ threads: n });
}

/** The panel's params the URL last held (decidePanel, followPanelParam): only a new link ends reading mode. */
let followed = "";
const panelLink = (search: string) => {
  const params = new URLSearchParams(search);
  return PANEL_PARAMS.map((key) => params.get(key) ?? "").join("\n");
};

/** A new page (or the page's kind changed): open as `?panel=` says, else by default for the kind and width. */
export function decidePanel(search: string, width: number): void {
  const reg = currentRegistration();
  const { tab } = readPanelParams(search);
  const open = tab !== undefined || (!!reg && defaultOpen(reg.kind, width, loadPanelChoice(reg.kind), reg.defaultOpen));
  if (tab !== undefined) endReadingForPanelLink();
  followed = panelLink(search);
  state = { ...CLOSED, open, tab: tab ?? null };
  emit();
}

/** The URL gained `?panel=` on the same page (a link to a thread): open on that tab. */
export function followPanelParam(search: string): void {
  const { tab } = readPanelParams(search);
  // a new link to a thread shows it, also when the panel is already open behind reading mode
  const link = panelLink(search);
  if (tab && link !== followed) endReadingForPanelLink();
  followed = link;
  if (!tab || (state.open && state.tab === tab)) return;
  set({ open: true, leaving: false, tab });
}

function clearPanelParams() {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (!PANEL_PARAMS.some((key) => params.has(key))) return;
  navigate?.((p) => {
    for (const key of PANEL_PARAMS) p.delete(key);
  });
}

function rememberOpener() {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return;
  if (active.closest(".side-panel, .panel-sheet")) return; // a tab or button inside: keep the first opener
  opener = active;
}

/** For the tests: forget every registration and close. */
export function resetPanel(): void {
  entries = [];
  fallback = null;
  scopePending = false;
  provided = { threads: false, ask: false };
  state = { ...CLOSED };
  opener = null;
  navigate = null;
  emit();
}

// ------------------------------------------------------------------ hooks

/** The page's panel content while it is mounted. Exactly one registration is live: the newest mounted;
 * unmounting it restores the one before. */
export function usePanel(p: PanelRegistration): void {
  const handle = useRef<ReturnType<typeof registerPanel> | null>(null);
  const latest = useRef(p);
  latest.current = p;
  useLayoutEffect(() => {
    handle.current = registerPanel(latest.current);
    return () => {
      handle.current?.remove();
      handle.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    handle.current?.update(p);
  });
}

type PanelState = { open: boolean; tab: PanelTab; full: boolean; available: PanelTab[]; held: boolean; ask: PendingAsk | null };
let cached: PanelState = { open: false, tab: "details", full: false, available: [], held: false, ask: null };

function panelState(): PanelState {
  const v = panelView();
  const same =
    cached.open === v.open && cached.tab === v.tab && cached.full === v.full && cached.held === v.held && cached.ask === v.ask && cached.available.join() === v.available.join();
  if (!same) cached = { open: v.open, tab: v.tab, full: v.full, available: v.available, held: v.held, ask: v.ask };
  return cached;
}

/** The panel's state for the palette, the toggles and spec 15's tabs. It changes only when one of these fields
 * does, so a page may read it without re-rendering on its own registration. */
export function usePanelState(): PanelState {
  return useSyncExternalStore(subscribePanel, panelState, panelState);
}
