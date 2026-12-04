// Highlights (docs/specs/08-researcher-ux.md "Highlights board"): tags as the server normalises them, where
// a selected quote sits in its message, the margin marks of a transcript view, and the board's groups.
// Pure: the transcript reads the DOM selection and passes plain values here.
import type { Highlight, Me, MessageKind, ProjectTag, TagColor } from "../api";
import { hasRole, roleIn } from "./projects";
import { messageHref, rangeHref } from "./links";

export const MAX_QUOTE = 2000;
export const MAX_NOTE = 4000;
export const MAX_TAGS = 12;
const TAG = /^[a-z0-9][a-z0-9._:-]{0,39}$/;
export const UNTAGGED = "Untagged";

/** A tag as the server stores it (`#Auditor-Leak` → `auditor-leak`), or null when it is not one. */
export function normalizeTag(raw: string): string | null {
  const tag = raw.trim().toLowerCase().replace(/^#+/, "");
  return TAG.test(tag) ? tag : null;
}

/** Tags typed into one box, split at commas and spaces, normalised, without duplicates. */
export function parseTags(text: string): { tags: string[]; invalid: string[] } {
  const tags: string[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[\s,]+/)) {
    if (!part) continue;
    const tag = normalizeTag(part);
    if (tag === null) invalid.push(part);
    else if (!tags.includes(tag)) tags.push(tag);
  }
  return { tags, invalid };
}

/** The colour of a tag: its vocabulary entry's, else gray. */
export function tagColor(tag: string, vocabulary: readonly Pick<ProjectTag, "tag" | "color">[] | undefined): TagColor {
  return vocabulary?.find((t) => t.tag === tag)?.color ?? "gray";
}

/** The text of a selection as a quote: trimmed and cut to what the server keeps. */
export function cleanQuote(text: string): string {
  const quote = text.replace(/\u00a0/g, " ").trim();
  return quote.length > MAX_QUOTE ? quote.slice(0, MAX_QUOTE) : quote;
}

/**
 * Where `quote` sits in `content`: at `start` when it is there (the selection's own offset), else its first
 * occurrence, else null (the server then keeps the quote without offsets).
 */
export function locateQuote(content: string, quote: string, start?: number | null): [number, number] | null {
  if (!quote) return null;
  if (start != null && start >= 0 && content.slice(start, start + quote.length) === quote) return [start, start + quote.length];
  const found = content.indexOf(quote);
  return found >= 0 ? [found, found + quote.length] : null;
}

/** What a selection in the transcript becomes: the messages it spans and its text. */
export interface SelectionDraft {
  seqFrom: number;
  seqTo: number;
  quote: string;
  /** Offsets in message `seqFrom` when the selection is inside its text. */
  start: number | null;
  end: number | null;
}

/**
 * A highlight draft from a selection that starts in message `a` and ends in message `b` (in either order).
 * `offset` is where the selection starts in the first message's text when it starts there.
 */
export function selectionDraft(a: number, b: number, text: string, content?: string, offset?: number | null): SelectionDraft | null {
  const quote = cleanQuote(text);
  if (!quote) return null;
  const seqFrom = Math.min(a, b);
  const seqTo = Math.max(a, b);
  // trimming moved the start: find the trimmed quote from the selection's offset on
  const lead = offset == null ? null : offset + (text.length - text.trimStart().length);
  const at = seqFrom === seqTo && content !== undefined ? locateQuote(content, quote, lead) : null;
  return { seqFrom, seqTo, quote, start: at?.[0] ?? null, end: at?.[1] ?? null };
}

/** Whether a highlight is on this view of the transcript (the branch, its kind, and the agent's own conversation). */
export function inView(h: Highlight, branch: string, kind: MessageKind, agent: string | null): boolean {
  return h.branch_key === branch && h.kind === kind && (kind !== "agent" || h.agent === agent);
}

/** The index of the first of the ascending `sorted` that is `value` or more (`sorted.length` when none is). */
function firstAtOrAfter(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid]! < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The highlights of each message of a view, by seq: every message from `seq_from` to `seq_to` carries it. It
 * walks the messages shown (`seqs`), never the range itself, so a highlight's far-apart ends cost nothing.
 */
export function marksBySeq(items: readonly Highlight[], branch: string, kind: MessageKind, agent: string | null, seqs: readonly number[]): Map<number, Highlight[]> {
  const marks = new Map<number, Highlight[]>();
  const shown = [...new Set(seqs)].sort((a, b) => a - b);
  for (const h of items) {
    if (!inView(h, branch, kind, agent)) continue;
    for (let i = firstAtOrAfter(shown, h.seq_from); i < shown.length && shown[i]! <= h.seq_to; i += 1) {
      const seq = shown[i]!;
      const list = marks.get(seq) ?? [];
      list.push(h);
      marks.set(seq, list);
    }
  }
  return marks;
}

/** At most this many colours in a message's margin mark. */
export const MAX_MARGIN = 4;

/**
 * The colours of a message's margin mark, one per tag colour among its highlights (each highlight's first
 * tag, gray without one), top to bottom in the order of the text marks: the quotes starting in this message
 * by where they start (the longer first), then the highlights that only pass through it, oldest first.
 */
export function marginColors(items: readonly Highlight[], seq: number, vocabulary?: readonly Pick<ProjectTag, "tag" | "color">[]): TagColor[] {
  const marked = (h: Highlight) => h.seq_from === seq && h.quote_start != null && h.quote_end != null && h.quote_end > h.quote_start;
  const ordered = [...items].sort((a, b) => {
    const am = marked(a);
    const bm = marked(b);
    if (am !== bm) return am ? -1 : 1;
    if (am) return a.quote_start! - b.quote_start! || b.quote_end! - a.quote_end! || a.id - b.id;
    return a.seq_from - b.seq_from || a.id - b.id;
  });
  const colors: TagColor[] = [];
  for (const h of ordered) {
    const color = h.tags.length ? tagColor(h.tags[0]!, vocabulary) : "gray";
    if (!colors.includes(color)) colors.push(color);
  }
  return colors.slice(0, MAX_MARGIN);
}

/** `#3` or `#3–5`. */
export function seqLabel(h: Pick<Highlight, "seq_from" | "seq_to">): string {
  return h.seq_to !== h.seq_from ? `#${h.seq_from}–${h.seq_to}` : `#${h.seq_from}`;
}

/** Where a highlight is: `release_team / l1 / epoch 1 · branch-0 #3`. */
export function placeLabel(h: Highlight): string {
  return `${h.scenario} / ${h.condition} / epoch ${h.epoch} · ${h.branch_key} ${seqLabel(h)}`;
}

/** The web app's link to the highlighted message, or to its range of messages (selected, with its band). */
export function highlightHref(h: Highlight): string {
  if (h.seq_to > h.seq_from) return rangeHref(h.sample_id, h.branch_key, h.kind, { from: h.seq_from, to: h.seq_to }, h.agent);
  return messageHref(h.sample_id, h.branch_key, h.kind, h.seq_from, h.agent);
}

export type GroupBy = "tag" | "run" | "none";

export interface HighlightGroup {
  key: string;
  label: string;
  /** For tag groups: the tag's colour. */
  color?: TagColor;
  description?: string;
  items: Highlight[];
}

/**
 * The board's groups. By tag: the vocabulary's tags first (in its order), then the other tags A to Z, then
 * the untagged ones; a highlight with two tags shows under both, as in the Markdown export. By run: newest
 * first, as the highlights come. Groups keep the order of the items within them.
 */
export function groupHighlights(items: readonly Highlight[], by: GroupBy, vocabulary: readonly ProjectTag[] = []): HighlightGroup[] {
  if (by === "none") return items.length ? [{ key: "all", label: "All highlights", items: [...items] }] : [];
  const groups = new Map<string, Highlight[]>();
  const add = (key: string, h: Highlight) => groups.set(key, [...(groups.get(key) ?? []), h]);
  if (by === "run") {
    for (const h of items) add(h.run_slug, h);
    return [...groups].map(([slug, list]) => ({ key: slug, label: list[0]!.run_name || slug, items: list }));
  }
  for (const h of items) for (const tag of h.tags.length ? h.tags : [UNTAGGED]) add(tag, h);
  const known = vocabulary.filter((t) => t.defined).map((t) => t.tag);
  const order = [
    ...known.filter((t) => groups.has(t)),
    ...[...groups.keys()].filter((t) => t !== UNTAGGED && !known.includes(t)).sort(),
    ...(groups.has(UNTAGGED) ? [UNTAGGED] : []),
  ];
  return order.map((tag) => {
    const entry = vocabulary.find((t) => t.tag === tag);
    return {
      key: tag,
      label: tag === UNTAGGED ? "Untagged" : tag,
      color: tag === UNTAGGED ? undefined : (entry?.color ?? "gray"),
      description: entry?.description || undefined,
      items: groups.get(tag)!,
    };
  });
}

/** Tags to suggest while typing: the vocabulary's first, then those in use, matching what is typed, minus the chosen. */
export function tagSuggestions(vocabulary: readonly ProjectTag[], typed: string, chosen: readonly string[], limit = 8): ProjectTag[] {
  const needle = typed.trim().toLowerCase().replace(/^#+/, "");
  return vocabulary
    .filter((t) => !chosen.includes(t.tag) && (!needle || t.tag.includes(needle)))
    .sort((x, y) => Number(y.defined) - Number(x.defined) || Number(y.tag.startsWith(needle)) - Number(x.tag.startsWith(needle)) || y.count - x.count || x.tag.localeCompare(y.tag))
    .slice(0, limit);
}

export interface QuoteMark {
  start: number;
  end: number;
  color: TagColor;
  id: number;
}

/** The quotes highlighted inside one message's text, from the highlights that start there with offsets. */
export function quoteMarks(items: readonly Highlight[] | undefined, seq: number, vocabulary?: readonly ProjectTag[]): QuoteMark[] {
  return (items ?? [])
    .filter((h) => h.seq_from === seq && h.quote_start != null && h.quote_end != null && h.quote_end > h.quote_start)
    .map((h) => ({ start: h.quote_start!, end: h.quote_end!, color: h.tags.length ? tagColor(h.tags[0]!, vocabulary) : "gray", id: h.id }));
}

export interface TextPart {
  text: string;
  /** Set on a highlighted stretch: the colour of the first highlight over it. */
  color?: TagColor;
}

/** `text` cut into plain and highlighted stretches (overlapping highlights merge; the earliest one's colour wins). */
export function markParts(text: string, marks: readonly QuoteMark[]): TextPart[] {
  const usable = marks.filter((m) => m.start < text.length && m.end > m.start).sort((a, b) => a.start - b.start || b.end - a.end);
  if (!usable.length) return [{ text }];
  const parts: TextPart[] = [];
  let at = 0;
  for (const mark of usable) {
    const start = Math.max(mark.start, at);
    const end = Math.min(mark.end, text.length);
    if (end <= start) continue;
    if (start > at) parts.push({ text: text.slice(at, start) });
    parts.push({ text: text.slice(start, end), color: mark.color });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** The floating button's height (its touch height on touch screens) and its distance from the selection. */
const FLOAT_H = 30;
const FLOAT_H_TOUCH = 32;
const FLOAT_GAP = 8;

/**
 * Where the floating button goes for a selection whose first line is `rect`: above it, or below it on touch
 * screens (their own selection menu sits above) and near the top; always whole on screen, above the phone's
 * Notes/Details bar (`.rail-dock`) when that bar is below the selection, on the other side when there is no room.
 */
export function floatTop(rect: { top: number; bottom: number }, touch: boolean, screenBottom: number, dockTop: number | null): number {
  const height = touch ? FLOAT_H_TOUCH : FLOAT_H;
  const bottom = dockTop !== null && dockTop > rect.top && dockTop < screenBottom ? dockTop : screenBottom;
  const limit = bottom - FLOAT_GAP;
  let top = touch || rect.top < 96 ? rect.bottom + FLOAT_GAP : rect.top - height - FLOAT_GAP;
  if (top + height > limit) top = rect.top - height - FLOAT_GAP;
  return Math.max(FLOAT_GAP, Math.min(top, limit - height));
}

/** Whether `me` may edit or delete a highlight: its author (for an agent's proposal, the agent's owner) or an
 * admin of its project. */
export function canEditHighlight(me: Me | undefined, item: Pick<Highlight, "author" | "project">): boolean {
  if (!me) return false;
  const mine = (item.author.kind === "user" ? item.author.login : item.author.owner) === me.login;
  return mine || hasRole(roleIn(me, item.project), "admin");
}

/** A transcript's highlights: a proposal a member said is not right shows only to those who can edit it (its
 * author, its agent's owner, an admin), who see it as rejected. */
export function shownInTranscript(items: Highlight[], me: Me | undefined): Highlight[] {
  return items.filter((h) => !h.rejected || canEditHighlight(me, h));
}
