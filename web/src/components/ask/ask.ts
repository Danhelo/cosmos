// The Ask tab's pure parts (docs/specs/15 §2.10): which conversation the tab shows, the labels of "Earlier on
// this page" and of the Move dialog's choices. The tab keeps, while the page lives, the conversation it shows
// for each context ("New conversation" and a move empty it); a fresh page shows the one the URL names
// (`?panel=ask&ask=<id>`, a notification's link), else the newest one here that is not in a thread.
import type { AskSummary } from "../../api";
import { timeAgo } from "../../lib/format";
import { toPlainText, type Citation } from "../../lib/markdown";
import type { HighlightDraft } from "../Highlights";
import type { AskContext, ThreadTarget } from "../../lib/sidePanel";
import { samplePlace } from "../../lib/threads";

/** The words of a question an earlier conversation shows. */
const FIRST_WORDS = 8;

/** One key per project and context: `<project>|<type>:<id>`. */
export function contextKey(project: string, context: Pick<AskContext, "type" | "id">): string {
  return `${project}|${context.type}:${context.id}`;
}

/** The conversation `?ask=` names: a whole positive number, as the server writes an id. Any other spelling
 * ("1.5", "1e3", "Infinity") names none, where the server would refuse the request and leave the tab on an error. */
export function linkedAsk(value: string | null): number | null {
  if (value === null || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/** A load's answer once it is `key`'s: `useAsync` keeps the last answer until the next one arrives, and the
 * last one may be another project's agents or another page's conversations. */
export function loadedFor<T>(answer: { key: string; items: T } | undefined, key: string): T | undefined {
  return answer?.key === key ? answer.items : undefined;
}

/** Whether a question from the palette is sent: only when it asks to be, and only while the tab shows the
 * context it was asked on (`key`). Anywhere else it stays that context's unsent text. */
export function sentHere(pending: { send: boolean; key: string }, key: string): boolean {
  return pending.send && pending.key === key;
}

/** What the tab shows for a context: `null` is no conversation (the empty state). */
export type Shown = { ask: number } | null;

const shown = new Map<string, Shown>();

/** The conversation the tab showed last for this context while the page lives (undefined: none yet). */
export function rememberedAsk(key: string): Shown | undefined {
  return shown.get(key);
}

export function rememberAsk(key: string, value: Shown): void {
  shown.set(key, value);
}

/** The conversation a context opens on: the remembered one, else the newest here that was not moved. */
export function openingAsk(remembered: Shown | undefined, asks: readonly AskSummary[]): Shown {
  if (remembered !== undefined) return remembered;
  const newest = asks.find((a) => !a.moved);
  return newest ? { ask: newest.id } : null;
}

/** "Earlier on this page": the other conversations here that are still private, newest first. */
export function earlierAsks(asks: readonly AskSummary[], current: number | null): AskSummary[] {
  return asks.filter((a) => !a.moved && a.id !== current);
}

/** "<first words of the question> · <time>". */
export function earlierLabel(ask: Pick<AskSummary, "first">, now?: Date): string {
  const words = toPlainText(ask.first.body).split(/\s+/).filter(Boolean);
  const head = words.slice(0, FIRST_WORDS).join(" ");
  return `${words.length > FIRST_WORDS ? `${head}…` : head} · ${timeAgo(ask.first.created_at, now)}`;
}

/** A Move choice's label: "This sample", the branch's key, the message or range as the page names it. */
export function moveLabel(target: ThreadTarget): string {
  if (target.target_type === "branch") return samplePlace(target)?.branch ?? target.label;
  const label = target.label;
  return target.target_type === "message" || target.target_type === "range" ? label : label.charAt(0).toUpperCase() + label.slice(1);
}

/** The Move dialog's choices, in the page's order, and the one chosen at first: the target the question was
 * asked about when the page lists it, else the first. */
export function moveChoices(targets: readonly ThreadTarget[] | undefined, context: Pick<AskContext, "type" | "id">): { choices: ThreadTarget[]; chosen: number } {
  const choices = (targets ?? []).filter((t) => t.target_type !== "ask");
  const at = choices.findIndex((t) => t.target_type === context.type && t.target_id === context.id);
  return { choices, chosen: Math.max(at, 0) };
}

/** "Save as a highlight" on an answer in an ask (§2.11): the message or range the question was asked about,
 * else the first message or range the answer cites; null when there is neither. */
export function askHighlight(context: Pick<AskContext, "type" | "id">, cited: Citation | null): HighlightDraft | null {
  const own = samplePlace({ target_type: context.type, target_id: context.id });
  let place = own && own.branch && own.from !== null ? { sample: own.sample, branch: own.branch, from: own.from, to: own.to ?? own.from } : null;
  if (!place && cited?.sample !== undefined && cited.branch && cited.seq !== undefined) place = { sample: cited.sample, branch: cited.branch, from: cited.seq, to: cited.to ?? cited.seq };
  if (!place) return null;
  const seqs = place.from === place.to ? `#${place.from}` : `#${place.from}–${place.to}`;
  return { sample_id: place.sample, branch_key: place.branch, seq_from: place.from, seq_to: place.to, quote: null, quote_start: null, quote_end: null, place: `sample ${place.sample} · ${place.branch} ${seqs}` };
}
