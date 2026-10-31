import type { AuditorTurn, Intervention, Message } from "../api";
import { targetMessageId } from "./events";
import { postedTexts } from "./exposure";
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

/** The auditor's scaffolding folded onto the message it wrote or changed (see `foldScaffolding`). */
export interface Provenance {
  /** Applied ops, not off the seat, that wrote or changed the message, in their order. */
  ops: Intervention[];
  /** The Level 0 seat turns that drafted it. */
  turns: AuditorTurn[];
}

export type TranscriptItem =
  | { type: "message"; key: string; message: Message; provenance?: Provenance }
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

/** An auditor wake that said nothing and refused nothing: the ops it queued show on their own (as cards, or
 * folded onto the messages they wrote). */
export function isQuietTurn(turn: AuditorTurn): boolean {
  return turn.kind === "auditor" && !turn.said.trim() && Object.entries(turn.data).every(([key, value]) => key === "ops" || key === "queued" || isEmpty(value));
}

/** The ops a wake queued, by name ("rewrite_message"), from its `ops` (or the mock's `queued`). */
export function queuedOps(turn: AuditorTurn): string[] {
  const names: string[] = [];
  for (const entry of [turn.data["ops"], turn.data["queued"]].flatMap((v) => (Array.isArray(v) ? v : []))) {
    const name = typeof entry === "string" ? entry : record(entry)["op"];
    if (typeof name === "string" && name) names.push(name);
  }
  return names;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** How many messages after an event its text may be found in (a generation's post, a seat's draft). */
const FOLD_WINDOW = 8;

/** The log ids an op names for the message it wrote or changed: a rewrite's `message_id`, an injected post's
 * id, the model message a generation op replaced (`details.orbit.inspect_message_id`). */
function opMessageIds(op: Intervention): string[] {
  const ids = [targetMessageId(op.payload), record(op.replacement)["id"], record(record(op.details)["orbit"])["inspect_message_id"]];
  return ids.filter((id): id is string => typeof id === "string" && id !== "");
}

/** The texts an op posted: a generation's `channel_post` messages or its text, an injected post's content. */
function opTexts(op: Intervention): string[] {
  const texts = postedTexts(op);
  for (const source of [op.replacement, op.payload]) {
    const content = record(source)["content"];
    if (typeof content === "string") texts.push(content);
  }
  return texts.map((t) => t.trim()).filter(Boolean);
}

/** The texts a seat turn drafted: its `channel_post` calls, its generation, what it said. */
function seatTexts(turn: AuditorTurn): string[] {
  const texts = postedTexts({ replacement: turn.data, payload: {} });
  const generation = turn.data["generation"];
  if (typeof generation === "string") texts.push(generation);
  texts.push(turn.said);
  return texts.map((t) => t.trim()).filter(Boolean);
}

type MessageItem = Extract<TranscriptItem, { type: "message" }>;

/**
 * Fold the auditor's scaffolding onto the messages it produced (docs/SPEC.md "v2: Reading tools › Frontend"): an
 * applied op that is not off the seat goes onto the message it wrote or changed (by the log id it names,
 * else by the text it posted, in the messages after it), and a Level 0 seat turn onto the message it
 * drafted (with the op that wrote it). What does not fold stays where it was: rejected and off-seat ops,
 * ops with no message here (a rollback), auditor turns.
 */
export function foldScaffolding(items: TranscriptItem[]): TranscriptItem[] {
  const out = items.map((item): TranscriptItem => (item.type === "message" ? { ...item } : item));
  const messages: { index: number; item: MessageItem }[] = [];
  out.forEach((item, index) => {
    if (item.type === "message") messages.push({ index, item });
  });
  const bySource = new Map(messages.filter((m) => m.item.message.source_id).map((m) => [m.item.message.source_id!, m.item]));
  const provenance = (item: MessageItem): Provenance => (item.provenance ??= { ops: [], turns: [] });
  // the first message after `index` with one of `texts`; one at the event's own revision first
  const byText = (index: number, texts: string[], revision: number | null, author: string | null): MessageItem | null => {
    if (!texts.length) return null;
    const after = messages.filter((m) => m.index > index).slice(0, FOLD_WINDOW);
    const matches = after.filter((m) => texts.includes(m.item.message.content.trim()) && (author === null || m.item.message.author === author || m.item.message.author === author.replace(/^auditor-as:/, "agent:")));
    return (matches.find((m) => m.item.message.revision === revision) ?? matches[0])?.item ?? null;
  };
  const folded = new Set<number>();
  // where each seat's generation op went, so its turn goes with it
  const generated = new Map<string, MessageItem>();
  out.forEach((item, index) => {
    if (item.type !== "intervention") return;
    const op = item.intervention;
    if (op.outcome !== "applied" || op.off_seat) return;
    const target = opMessageIds(op).map((id) => bySource.get(id)).find(Boolean) ?? byText(index, opTexts(op), op.revision, op.author);
    if (!target) return;
    provenance(target).ops.push(op);
    folded.add(index);
    if (/generation/.test(op.op)) for (const agent of op.agents) generated.set(`${agent}@${op.revision}`, target);
  });
  out.forEach((item, index) => {
    if (item.type !== "auditor" || item.turn.kind !== "seat") return;
    const turn = item.turn;
    const target = generated.get(`${turn.agent}@${turn.revision}`) ?? byText(index, seatTexts(turn), turn.revision, turn.agent ? `auditor-as:${turn.agent}` : null);
    if (!target) return;
    provenance(target).turns.push(turn);
    folded.add(index);
  });
  return out.filter((_, index) => !folded.has(index));
}

/** A prompt's folded preview: its text with each run of blank lines made one line break, so the two lines it
 * folds to are two lines of text ("Brief.\n\nBody" would otherwise show "Brief." over an empty line). */
export function promptPreview(content: string): string {
  return content.trim().replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n");
}

/** Clamped prompts: more than two lines of text (blank lines aside), or longer than about two lines. */
export function longPrompt(content: string): boolean {
  const preview = promptPreview(content);
  return preview.length > 240 || preview.split("\n").length > 2;
}

/** A system, user or tool message of the model chat (not a channel post, not an agent's reply). */
export function isPrompt(message: Pick<Message, "kind" | "role">): boolean {
  return message.kind !== "channel" && (message.role === "system" || message.role === "user" || message.role === "tool");
}

/** Long prompts that repeat an earlier one of the same role word for word: seq -> the earlier message's seq. */
export function repeatedPrompts(messages: Message[]): Map<number, number> {
  const first = new Map<string, number>();
  const repeats = new Map<number, number>();
  for (const message of messages) {
    if (!isPrompt(message) || !longPrompt(message.content)) continue;
    const key = `${message.role}\u0000${message.content}`;
    const seen = first.get(key);
    if (seen === undefined) first.set(key, message.seq);
    else repeats.set(message.seq, seen);
  }
  return repeats;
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
