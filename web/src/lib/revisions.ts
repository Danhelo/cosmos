import type { AuditorTurn, Intervention, Message } from "../api";
import { parseRangeHash } from "./ranges";

/**
 * The message an event at `revision` is best shown against: the first message posted at or after it,
 * else the last message before it. Undefined when no message carries a revision.
 */
export function messageForRevision<M extends Pick<Message, "seq" | "revision">>(
  messages: M[],
  revision: number,
): M | undefined {
  let before: M | undefined;
  for (const m of messages) {
    if (m.revision === null) continue;
    if (m.revision >= revision) return m;
    before = m;
  }
  return before;
}

export type TranscriptItem =
  | { type: "message"; key: string; message: Message }
  | { type: "intervention"; key: string; intervention: Intervention }
  | { type: "auditor"; key: string; turn: AuditorTurn }
  | { type: "quiet"; key: string; turns: AuditorTurn[] };

type EventItem = Extract<TranscriptItem, { type: "intervention" | "auditor" }>;

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "" || value === false) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.values(value as object).every(isEmpty);
  return false;
}

/** An auditor wake that said nothing and queued or refused no ops. */
export function isQuietTurn(turn: AuditorTurn): boolean {
  return turn.kind === "auditor" && !turn.said.trim() && isEmpty(turn.data);
}

/** Fold each run of consecutive quiet auditor wakes into one `quiet` item. */
export function collapseQuiet(items: TranscriptItem[]): TranscriptItem[] {
  const out: TranscriptItem[] = [];
  for (const item of items) {
    if (item.type === "auditor" && isQuietTurn(item.turn)) {
      const last = out[out.length - 1];
      if (last?.type === "quiet") last.turns.push(item.turn);
      else out.push({ type: "quiet", key: `q${item.turn.id}`, turns: [item.turn] });
    } else {
      out.push(item);
    }
  }
  return out;
}

function eventRevision(item: EventItem): number | null {
  return item.type === "intervention" ? item.intervention.revision : item.turn.revision;
}

/**
 * Interleave branch events with messages: each event goes right before the first message whose
 * revision is >= the event's revision. A message's revision is the last one recorded before it
 * appeared, for channel posts and model-chat messages alike (docs/SPEC.md, parse rules). Events with
 * no revision, or a transcript without revisions (chat rows parsed before chat messages had one), go
 * first; events past the last message go last.
 */
export function interleave(messages: Message[], interventions: Intervention[], turns: AuditorTurn[]): TranscriptItem[] {
  const events: EventItem[] = [
    ...turns.map((turn): EventItem => ({ type: "auditor", key: `t${turn.id}`, turn })),
    ...interventions.map((intervention): EventItem => ({ type: "intervention", key: `i${intervention.id}`, intervention })),
  ];
  events.sort((a, b) => {
    const ra = eventRevision(a) ?? -1;
    const rb = eventRevision(b) ?? -1;
    if (ra !== rb) return ra - rb;
    // auditor's turn (what it saw/said) before the ops it produced
    if (a.type !== b.type) return a.type === "auditor" ? -1 : 1;
    if (a.type === "intervention" && b.type === "intervention") return a.intervention.sequence - b.intervention.sequence;
    return 0;
  });
  const hasRevisions = messages.some((m) => m.revision !== null);
  const out: TranscriptItem[] = [];
  let e = 0;
  if (!hasRevisions) {
    out.push(...events);
    e = events.length;
  }
  for (const message of messages) {
    if (message.revision !== null) {
      while (e < events.length) {
        const r = eventRevision(events[e]!);
        if (r !== null && r > message.revision) break;
        out.push(events[e]!);
        e += 1;
      }
    }
    out.push({ type: "message", key: `m${message.seq}`, message });
  }
  out.push(...events.slice(e));
  return out;
}

/** The message a `#msg-<seq>` link points at; for a range link (`#msg-12-18`) its first message. */
export function parseMessageHash(hash: string): number | null {
  return parseRangeHash(hash)?.from ?? null;
}
