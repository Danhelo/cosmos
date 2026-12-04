// The transcript's find box (pages/sample/TranscriptFind.tsx): which messages match, and stepping through them.
// The transcript is virtualised, so the browser's own find sees only the rows on screen; this searches every
// loaded message. Pure.
import type { Message } from "../api";
import type { TranscriptItem } from "./revisions";

/** The text of a message that find reads: its content, what any rewrite showed instead, its author, and its tool
 * calls (name and arguments), all lower-cased. */
export function searchableText(message: Message): string {
  const parts = [message.author, message.content];
  for (const rewrite of message.rewrites ?? []) parts.push(rewrite.content);
  for (const call of message.tool_calls) {
    if (call.function) parts.push(call.function);
    if (call.arguments !== undefined) parts.push(typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments));
  }
  return parts.join("\n").toLowerCase();
}

/** The positions in `items` of the messages that contain `query` (case-insensitive, trimmed); none for an empty
 * query. `texts` caches each message's searchable text across queries. */
export function findMatches(items: readonly TranscriptItem[], query: string, texts?: WeakMap<Message, string>): number[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const out: number[] = [];
  items.forEach((item, i) => {
    if (item.type !== "message") return;
    let text = texts?.get(item.message);
    if (text === undefined) {
      text = searchableText(item.message);
      texts?.set(item.message, text);
    }
    if (text.includes(needle)) out.push(i);
  });
  return out;
}

/** The next match from `current` by `delta`, wrapping at both ends; -1 when there is none. */
export function stepMatch(count: number, current: number, delta: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta > 0 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/** The first match at or after item `from` (where the reader is), else the first: where a new query starts. */
export function firstMatchFrom(matches: readonly number[], from: number): number {
  if (!matches.length) return -1;
  const at = matches.findIndex((i) => i >= from);
  return at >= 0 ? at : 0;
}

/** Where `needle` (lower-case) occurs in `text`, as [start, end) offsets, case-insensitively. */
export function occurrences(text: string, needle: string): [number, number][] {
  if (!needle) return [];
  const hay = text.toLowerCase();
  const out: [number, number][] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) out.push([at, at + needle.length]);
  return out;
}

/** What the count says: "3 of 12", "No matches", or nothing before anything is typed. */
export function matchLabel(query: string, count: number, current: number): string {
  if (!query.trim()) return "";
  if (!count) return "No matches";
  return `${current + 1} of ${count.toLocaleString()}`;
}
