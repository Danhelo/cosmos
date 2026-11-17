// Range links (docs/SPEC.md "v2: Reading tools"): `#msg-12` is message 12 of a transcript, `#msg-12-18` the
// messages 12 to 18 (both included). Seqs run on from the channel posts into the model chat, so a range means
// the same messages in either view.

import type { Message } from "../api";

/** Messages `from` to `to` of one branch, `from <= to`; a single message has `from === to`. */
export interface MessageRange {
  from: number;
  to: number;
}

const HASH = /^#msg-(\d{1,9})(?:-(\d{1,9}))?$/;

/** `#msg-<seq>` or `#msg-<from>-<to>` (either order) as a range; null for anything else. */
export function parseRangeHash(hash: string): MessageRange | null {
  const m = HASH.exec(hash);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] === undefined ? a : Number(m[2]);
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

/** The hash of a range: `#msg-12` for one message, `#msg-12-18` for several. */
export function rangeHash(range: MessageRange): string {
  return range.from === range.to ? `#msg-${range.from}` : `#msg-${range.from}-${range.to}`;
}

/** The range between the message a selection started at and the one shift-clicked, in either order. */
export function extendRange(anchor: number, seq: number): MessageRange {
  return { from: Math.min(anchor, seq), to: Math.max(anchor, seq) };
}

export function inRange(range: MessageRange | null, seq: number): boolean {
  return range !== null && seq >= range.from && seq <= range.to;
}

/** More than one message. */
export function isSpan(range: MessageRange | null): range is MessageRange {
  return range !== null && range.to > range.from;
}

/** How a range is named: `#12` or `#12–#18`. */
export function rangeLabel(range: MessageRange): string {
  return range.from === range.to ? `#${range.from}` : `#${range.from}–#${range.to}`;
}

/** `from-to` of a range comment's target id (`<sample id>:<branch key>:<from>-<to>`), as the server stores it. */
export function parseRangeId(value: string): MessageRange | null {
  const m = /^(\d{1,9})-(\d{1,9})$/.exec(value);
  if (!m) return null;
  return extendRange(Number(m[1]), Number(m[2]));
}

/**
 * The messages of a selection that the current view shows: those of `seqs` (the view's, in order) inside the
 * range. A range can reach into the other view (seqs run on from the channel posts into the model chat).
 */
export function seqsInRange(seqs: number[], range: MessageRange): number[] {
  return seqs.filter((seq) => inRange(range, seq));
}

// Tool call links: `#call-<id>` is the message that makes tool call <id> (its id as the log has it), and the call in
// it. The transcript turns it into that message's `#msg-<seq>` and scrolls to the call.
const CALL = /^#call-(.{1,300})$/;

/** The hash of a tool call's link. */
export function callHash(id: string): string {
  return `#call-${encodeURIComponent(id)}`;
}

/** The tool call id a `#call-<id>` link names; null for anything else. */
export function parseCallHash(hash: string): string | null {
  const m = CALL.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** The element id of a tool call in the transcript. */
export function callAnchor(id: string): string {
  return `call-${id}`;
}

/** The seq of the message that makes tool call `id`, else null. */
export function callSeq(messages: readonly Pick<Message, "seq" | "tool_calls">[], id: string): number | null {
  return messages.find((m) => m.tool_calls.some((c) => c.id !== undefined && c.id !== null && String(c.id) === id))?.seq ?? null;
}

