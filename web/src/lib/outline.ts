// A long document's outline (docs/specs/16 §2.3): its body headings at the two shallowest levels, the section each
// row belongs to, and the row on the reading line. The headings' words come from their own Markdown; a lone first
// heading at the top level is the document's title, which its header already shows.
import type { Block } from "../api";
import { toPlainText } from "./markdown/plain";

/** Fewer headings than this draw no outline. */
export const OUTLINE_MIN = 3;

export interface OutlineEntry {
  /** The heading row's block id (`#b-{id}`). */
  id: string;
  /** The heading's words as written, without marks. */
  text: string;
  depth: 0 | 1;
}

type OutlineBlock = Pick<Block, "id" | "kind" | "level" | "part" | "source">;

/** The outline's entries: body headings, the title dropped, the two shallowest remaining levels; none under
 * OUTLINE_MIN. */
export function outlineOf(blocks: readonly OutlineBlock[]): OutlineEntry[] {
  let headings = blocks
    .filter((b) => b.part === "body" && b.kind === "heading" && b.level !== null)
    .map((b) => ({ id: b.id, level: b.level!, text: toPlainText(b.source).replace(/\s+/g, " ").trim() }))
    .filter((h) => h.text);
  const top = Math.min(...headings.map((h) => h.level));
  if (headings[0]?.level === top && headings.filter((h) => h.level === top).length === 1) headings = headings.slice(1);
  const levels = [...new Set(headings.map((h) => h.level))].sort((a, b) => a - b).slice(0, 2);
  const entries = headings.filter((h) => levels.includes(h.level)).map((h): OutlineEntry => ({ id: h.id, text: h.text, depth: h.level === levels[0] ? 0 : 1 }));
  return entries.length >= OUTLINE_MIN ? entries : [];
}

/** Each row's section: the id of the last listed heading at or before it, or null before the first. */
export function sectionMap(blocks: readonly Pick<Block, "id">[], entries: readonly OutlineEntry[]): Map<string, string | null> {
  const listed = new Set(entries.map((e) => e.id));
  const out = new Map<string, string | null>();
  let section: string | null = null;
  for (const b of blocks) {
    if (listed.has(b.id)) section = b.id;
    out.set(b.id, section);
  }
  return out;
}

/** The reading row: the last row in document order on the reading line. With none on it (the line between two
 * rows, or above the first), the last row whose top is above the line, found by halving `order` with `above`. */
export function readingRow(order: readonly string[], intersecting: ReadonlySet<string>, above: (id: string) => boolean): string | null {
  for (let i = order.length - 1; i >= 0; i--) if (intersecting.has(order[i]!)) return order[i]!;
  let lo = 0;
  let hi = order.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (above(order[mid]!)) lo = mid + 1;
    else hi = mid;
  }
  return lo ? order[lo - 1]! : null;
}
