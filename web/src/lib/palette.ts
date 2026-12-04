// The command palette's actions and rows (docs/specs/14 §2.6, §5.5): the page action stack and the app-wide
// registry (any feature adds to either without a change here), the palette's open state, and the pure parts of
// what it lists: the groups and their order, the scoring, the Ask row and its agent, and the selection.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { FindResult, ShellAgent } from "../api";
import type { IconName } from "../components/ui";
import { plural } from "./format";
import { rangeHref } from "./links";
import { projectPath } from "./projects";

export interface PaletteAction {
  id: string;
  label: string;
  keywords?: string[];
  icon?: IconName;
  kbd?: string;
  run?: () => void;
  to?: string;
  href?: string;
  disabled?: boolean;
  /** Also listed in the page's ⋯ menu (usePageOverflowActions). */
  overflow?: boolean;
}

// ------------------------------------------------------------------ the store

type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getVersion = () => version;

/** Re-render on any change of the actions or the palette's open state. */
export function usePaletteStore(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

/** The pages' registrations, oldest first; each holds its latest actions. */
const pages: { current: PaletteAction[] }[] = [];
/** The app-wide actions, by source, in the order the sources first registered. */
const app = new Map<string, PaletteAction[]>();

/** Puts a page's actions on the stack; returns the call that takes them off. */
export function pushPageActions(entry: { current: PaletteAction[] }): () => void {
  pages.push(entry);
  changed();
  return () => {
    const at = pages.indexOf(entry);
    if (at < 0) return;
    pages.splice(at, 1);
    changed();
  };
}

/** The pages' actions, newest page first. */
export function pageActions(): PaletteAction[] {
  return [...pages].reverse().flatMap((entry) => entry.current);
}

/** The app-wide actions, in the order their sources registered. */
export function appActions(): PaletteAction[] {
  return [...app.values()].flat();
}

/** A page's actions, while it is mounted (a stack, newest page first). The actions may change on every render;
 * the palette lists the latest. */
export function usePaletteActions(actions: PaletteAction[]): void {
  const entry = useRef({ current: actions });
  entry.current.current = actions;
  useEffect(() => pushPageActions(entry.current), []);
}

/** App-wide actions from a feature, keyed by `source` (registering again replaces them); returns unregister. */
export function registerPaletteActions(source: string, actions: PaletteAction[]): () => void {
  app.set(source, actions);
  changed();
  return () => {
    if (app.get(source) !== actions) return;
    app.delete(source);
    changed();
  };
}

/** The registered actions with `overflow`, the page's then the app's. */
export function overflowActions(): PaletteAction[] {
  return [...pageActions(), ...appActions()].filter((a) => a.overflow);
}

/** The registered actions with `overflow`, the page's then the app's: a page's ⋯ menu lists them after its own
 * items, under a separator, and nothing extra when there are none. */
export function usePageOverflowActions(): PaletteAction[] {
  usePaletteStore();
  return overflowActions();
}

/** Whether the palette is open, and the text it opened with. */
let state: { open: boolean; text: string } = { open: false, text: "" };
/** Palettes mounted (one in the app and review layouts; none on focused and share pages). */
let mounted = 0;

export function paletteState(): { open: boolean; text: string } {
  return state;
}

/** A palette mounts itself here; opening does nothing while none is. */
export function mountPalette(): () => void {
  mounted += 1;
  return () => {
    mounted -= 1;
    if (!mounted && state.open) {
      state = { open: false, text: "" };
      changed();
    }
  };
}

/** Opens the palette, with `text` typed. */
export function openPalette(text?: string): void {
  if (!mounted) return;
  state = { open: true, text: text ?? "" };
  changed();
}

export function closePalette(): void {
  if (!state.open) return;
  state = { open: false, text: "" };
  changed();
}

// ------------------------------------------------------------------ words and matching

const QUESTION_WORDS = new Set(["why", "how", "what", "which", "who", "when", "where", "does", "do", "did", "is", "are", "was", "were", "can", "could", "should", "would", "will"]);

/** Whether typed text reads as a question for the Ask row: it ends with "?", or it starts with a question word
 * and has at least 3 words. */
export function looksLikeQuestion(q: string): boolean {
  const text = q.trim();
  if (!text) return false;
  if (text.endsWith("?")) return true;
  const words = text.split(/\s+/);
  return words.length >= 3 && QUESTION_WORDS.has(words[0]!.toLowerCase());
}

/** How well `label` matches `q`: 3 prefix, 2 word prefix, 1 substring, 0. Case does not count. */
export function score(label: string, q: string): number {
  const query = q.trim().toLowerCase();
  if (!query) return 0;
  const text = label.toLowerCase();
  if (text.startsWith(query)) return 3;
  let at = text.indexOf(query, 1);
  while (at > 0) {
    if (!/[\p{L}\p{N}]/u.test(text.charAt(at - 1))) return 2;
    at = text.indexOf(query, at + 1);
  }
  return text.includes(query) ? 1 : 0;
}

type Store = Pick<Storage, "getItem">;

function storage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Where spec 15's Ask tab keeps the agent the viewer asked last in a project. */
export const askAgentKey = (project: string) => `cosmos.ask.agent.${project}`;

/** The agent the Ask row asks in `project` (spec 15's default): the last one the viewer asked there, else the
 * first that is ready or working, else the first switched on (`agents` comes in `/shell`'s order). */
export function askAgent(project: string, agents: ShellAgent[], store: Store | null = storage()): ShellAgent | undefined {
  let last: string | null = null;
  try {
    last = store?.getItem(askAgentKey(project)) ?? null;
  } catch {
    last = null;
  }
  return agents.find((a) => a.handle === last) ?? agents.find((a) => a.activity === "ready" || a.activity === "working") ?? agents[0];
}

/** `@handle ` at the start of the text picks that agent; the handle is left out of the question. */
export function parseAsk(text: string, agents: ShellAgent[]): { agent?: ShellAgent; text: string } {
  const m = /^\s*@([\w.-]+)\s+([\s\S]*)$/.exec(text);
  const agent = m ? agents.find((a) => a.handle.toLowerCase() === m[1]!.toLowerCase()) : undefined;
  return agent ? { agent, text: m![2]!.trim() } : { text: text.trim() };
}

function platform(): string {
  if (typeof navigator === "undefined") return "";
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return data?.platform ?? navigator.platform ?? "";
}

/** Apple platforms show ⌘ for the palette's and the panel's chords; the rest Ctrl. */
export const isApple: boolean = /mac|iphone|ipad|ipod/i.test(platform());

/** A chord as this platform writes it: "⌘K", or "Ctrl+K" (as the `?` overlay writes it). */
export function chord(key: string, apple = isApple): string {
  return apple ? `⌘${key}` : `Ctrl+${key}`;
}

/** An action's `href` may lead to http(s) or inside the app only. */
export function safeHref(href: string): boolean {
  return /^https?:\/\//i.test(href) || (href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/\\"));
}

// ------------------------------------------------------------------ rows and groups

export type PaletteKind = "place" | "project" | "action" | "study" | "run" | "sample" | "finding" | "highlight" | "search";

export interface PaletteRow {
  /** Unique in the list: the selection follows it when rows come and go. */
  id: string;
  label: string;
  keywords?: string[];
  icon?: IconName;
  /** A project's avatar in place of the icon. */
  project?: string;
  /** A run's name, a sample's run: muted, dropped first when the row is short of room. */
  secondary?: string;
  kind?: PaletteKind;
  kbd?: string;
  to?: string;
  href?: string;
  run?: () => void;
  disabled?: boolean;
  /** The Ask row: whom it asks and the question (empty: open the Ask tab). */
  ask?: { agent: ShellAgent; text: string };
  /** "Nothing found": still, never selected. */
  still?: boolean;
}

export type PaletteGroupId = "ask" | "recent" | "goto" | "do";

export interface PaletteGroup {
  id: PaletteGroupId;
  label: string;
  rows: PaletteRow[];
}

const GROUP_LABELS: Record<PaletteGroupId, string> = { ask: "Ask", recent: "Recent", goto: "Go to", do: "Do" };

/** Ids of the built-in rows of Do that the review layout keeps. */
const REVIEW_BUILTINS = /^(theme-|copy-link$|sign-out$)/;

export interface PaletteInput {
  /** What is typed. */
  text: string;
  /** The review layout: Go to with the places only, Do with the theme, Copy and Sign out; nothing else. */
  review?: boolean;
  /** The Ask row's agents and the page's subject; null where there is no Ask row. */
  ask?: { agents: ShellAgent[]; agent: ShellAgent; subject: string } | null;
  /** Samples opened lately and pinned runs. */
  recent?: PaletteRow[];
  /** The places (ids `place:*`), Inbox, Settings, My feedback, Project settings, then the projects. */
  goto: PaletteRow[];
  pageActions?: PaletteAction[];
  appActions?: PaletteAction[];
  /** The rest of Do: theme, side panel, Send feedback, Copy the link, Sign out (ids as REVIEW_BUILTINS). */
  builtins: PaletteRow[];
  /** Rows from the server, appended to Go to while typing (studies, runs, samples, findings, highlights, then
   * the messages count). */
  server?: PaletteRow[];
}

/** A registered action as a row of Do (or of Go to while typing). */
export function actionRow(action: PaletteAction, source: "page" | "app"): PaletteRow {
  return {
    id: `${source}:${action.id}`,
    label: action.label,
    keywords: action.keywords,
    icon: action.icon,
    kind: "action",
    kbd: action.kbd,
    run: action.run,
    to: action.to,
    href: action.href && safeHref(action.href) ? action.href : undefined,
    disabled: action.disabled,
  };
}

/** The Ask row's input: in a project with an enabled agent, outside the review layout, and not on a page that
 * holds its panel (a study the viewer reviews blind: agents stay out until then); null otherwise. */
export function paletteAsk(p: { project?: string; agents?: ShellAgent[]; review: boolean; held: boolean; subject: string }, store: Store | null = storage()): PaletteInput["ask"] {
  if (!p.project || p.review || p.held || !p.agents?.length) return null;
  const agent = askAgent(p.project, p.agents, store);
  return agent ? { agents: p.agents, agent, subject: p.subject } : null;
}

function askRow(ask: NonNullable<PaletteInput["ask"]>, text: string): PaletteRow {
  const parsed = parseAsk(text, ask.agents);
  const agent = parsed.agent ?? ask.agent;
  const name = agent.display_name || agent.handle;
  return {
    id: "ask",
    label: parsed.text ? `Ask ${name}: “${parsed.text}”` : `Ask ${name} about ${ask.subject}`,
    ask: { agent, text: parsed.text },
  };
}

function best(row: PaletteRow, q: string): number {
  return Math.max(score(row.label, q), ...(row.keywords ?? []).map((k) => score(k, q)));
}

/** The palette's groups, in their fixed order; an empty group is left out. */
export function paletteGroups(input: PaletteInput): PaletteGroup[] {
  const text = input.text.trim();
  const review = !!input.review;
  const ask = review ? null : input.ask;
  const goto = review ? input.goto.filter((r) => r.id.startsWith("place:")) : input.goto;
  const actions = review ? [] : [...(input.pageActions ?? []).map((a) => actionRow(a, "page")), ...(input.appActions ?? []).map((a) => actionRow(a, "app"))];
  const builtins = review ? input.builtins.filter((r) => REVIEW_BUILTINS.test(r.id)) : input.builtins;
  const groups: PaletteGroup[] = [];
  const add = (id: PaletteGroupId, rows: PaletteRow[]) => rows.length && groups.push({ id, label: GROUP_LABELS[id], rows });

  if (!text) {
    if (ask) add("ask", [askRow(ask, input.text)]);
    if (!review) add("recent", input.recent ?? []);
    add("goto", goto);
    // the group's name says what its rows are: no kind word on them, only their keys
    add("do", [...actions, ...builtins].map((row) => ({ ...row, kind: undefined })));
    return groups;
  }
  // one Go to group: local matches by score (ties keep their order), then the server's rows as they arrive
  const local = [...goto, ...actions, ...builtins]
    .map((row, i) => ({ row, i, s: best(row, text) }))
    .filter((m) => m.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((m) => m.row);
  const server = review || text.length < 2 ? [] : (input.server ?? []);
  const rows = [...local, ...server];
  // text that finds something here and is not a question is looking for it: the matches lead and the Ask row
  // follows them (decided on the local matches, so the server's rows arriving never move the Ask row up)
  const askFirst = !local.length || looksLikeQuestion(text);
  if (ask && askFirst) add("ask", [askRow(ask, input.text)]);
  add("goto", rows.length ? rows : [{ id: "nothing", label: "Nothing found", still: true }]);
  if (ask && !askFirst) add("ask", [askRow(ask, input.text)]);
  return groups;
}

/** The rows that can be selected, in order. */
export function selectable(groups: PaletteGroup[]): PaletteRow[] {
  return groups.flatMap((g) => g.rows).filter((r) => !r.still && !r.disabled);
}

/** Where the selection starts: while typing, on the Ask row for a question, else on the first Go to row (none
 * when nothing matches); with no text, on the first row. */
export function firstSelection(groups: PaletteGroup[], text: string): string | null {
  const rows = selectable(groups);
  if (!text.trim()) return rows[0]?.id ?? null;
  const ask = rows.find((r) => r.ask);
  if (ask && looksLikeQuestion(text)) return ask.id;
  return groups.find((g) => g.id === "goto")?.rows.find((r) => !r.still && !r.disabled)?.id ?? null;
}

/** The selected row after rows come or go: the same row by id; if it is gone, the first row; `prev` null (new
 * text): where the selection starts. */
export function keepSelection(groups: PaletteGroup[], prev: string | null, text: string): string | null {
  const rows = selectable(groups);
  if (prev === null) return firstSelection(groups, text);
  return rows.some((r) => r.id === prev) ? prev : (rows[0]?.id ?? null);
}

/** ↑ and ↓ (wrapping), Home and End. */
export function moveSelection(groups: PaletteGroup[], current: string | null, key: "up" | "down" | "home" | "end"): string | null {
  const ids = selectable(groups).map((r) => r.id);
  if (!ids.length) return null;
  if (key === "home") return ids[0]!;
  if (key === "end") return ids[ids.length - 1]!;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return key === "down" ? ids[0]! : ids[ids.length - 1]!;
  return ids[(at + (key === "down" ? 1 : -1) + ids.length) % ids.length]!;
}

/** The server's rows for typed text, in their order: studies, runs, samples, findings, highlights, then one row
 * for the messages that match (left out at 0 or while unknown). */
export function serverRows(project: string, text: string, found: FindResult | null, messages: number | null): PaletteRow[] {
  const rows: PaletteRow[] = [];
  if (found) {
    for (const s of found.studies) rows.push({ id: `study:${s.slug}`, label: s.name, icon: "flask", kind: "study", to: s.url });
    // runs often share a name (a nightly job): the slug and the sample count tell them apart
    for (const r of found.runs) rows.push({ id: `run:${r.slug}`, label: r.name || r.slug, secondary: r.name ? `${r.slug} · ${plural(r.samples, "sample")}` : plural(r.samples, "sample"), icon: "grid", kind: "run", to: r.url });
    for (const s of found.samples) rows.push({ id: `sample:${s.id}`, label: `${s.scenario} / ${s.condition} / epoch ${s.epoch}`, secondary: s.run_name || s.run, icon: "circle-dot", kind: "sample", to: s.url });
    for (const f of found.findings) rows.push({ id: `finding:${f.run}:${f.index}`, label: f.title, secondary: f.run_name || f.run, icon: "bulb", kind: "finding", to: f.url });
    for (const h of found.highlights) {
      rows.push({ id: `highlight:${h.id}`, label: `“${h.quote}”`, icon: "highlighter", kind: "highlight", to: rangeHref(h.sample, h.branch_key, h.message_kind, { from: h.seq_from, to: h.seq_to }, h.agent) });
    }
  }
  if (messages) {
    rows.push({ id: "messages", label: `${plural(messages, "message")} that ${messages === 1 ? "matches" : "match"}`, icon: "search", kind: "search", to: projectPath(project, `/search?q=${encodeURIComponent(text.trim())}`) });
  }
  return rows;
}
