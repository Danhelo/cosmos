// Threads (docs/specs/15 §2.1 to §2.9, §5.3): every comment with the same target is one thread, open until
// someone resolves it. What the Threads tab computes from the server's rows and comments: thread keys, the
// scope of a page, anchor labels, the state line of a row and of an agent's turn, who may change a comment, and
// the reducer that keeps the rows the client shows in the server's order. Pure.
import type { Comment, CommentAuthor, LiveScopes, Me, MentionState, MessageKind, ThreadMark, ThreadQuery, ThreadRef, ThreadStatus, ThreadSummary, ThreadTargetType } from "../api";
import { elsewhereLabel } from "./comments";
import { canDeleteComment } from "./projects";
import type { PanelScope, ThreadTarget, TranscriptFacts } from "./sidePanel";

const TYPES: readonly ThreadTargetType[] = ["run", "sample", "branch", "message", "range", "study", "claim", "block", "ask"];

/** A thread's key: `<target_type>:<target_id>` (the panel's `thread` parameter, a stream's key). */
export function threadKey(target: { target_type: string; target_id: string }): string {
  return `${target.target_type}:${target.target_id}`;
}

/** The thread a key names, or null for a key that names none. The id keeps every `:` and `#` after the type. */
export function parseThreadKey(key: string | null | undefined): ThreadRef | null {
  if (!key) return null;
  const at = key.indexOf(":");
  if (at <= 0) return null;
  const type = key.slice(0, at) as ThreadTargetType;
  const id = key.slice(at + 1);
  if (!TYPES.includes(type) || !id) return null;
  return { target_type: type, target_id: id };
}

/** `GET /api/threads`'s scope for a page's panel scope. */
export function scopeQuery(scope: PanelScope): ThreadQuery {
  if ("run" in scope) return { run: scope.run };
  if ("sample" in scope) return { sample: scope.sample };
  if ("study" in scope) return { study: scope.study };
  return { project: scope.project };
}

/** The live feed's scopes for a page's panel scope. */
export function liveScopes(scope: PanelScope): LiveScopes {
  if ("run" in scope) return { run: scope.run };
  if ("sample" in scope) return { sample: scope.sample };
  if ("study" in scope) return { study: scope.study };
  return { project: scope.project };
}

/** A scope's identity, for caches and effects. */
export function scopeKey(scope: PanelScope): string {
  return JSON.stringify(scopeQuery(scope));
}

/** The parts of a sample target id: `<sample>`, `<sample>:<branch>`, `<sample>:<branch>:<seq>` or `…:<from>-<to>`. */
export function samplePlace(target: { target_type: string; target_id: string }): { sample: number; branch: string | null; from: number | null; to: number | null } | null {
  if (!["sample", "branch", "message", "range"].includes(target.target_type)) return null;
  const parts = target.target_id.split(":");
  const sample = Number(parts[0]);
  if (!Number.isInteger(sample)) return null;
  if (target.target_type === "sample") return { sample, branch: null, from: null, to: null };
  const branch = parts[1] ?? null;
  if (target.target_type === "branch") return { sample, branch, from: null, to: null };
  const seqs = (parts[2] ?? "").split("-").map(Number);
  const from = seqs[0];
  if (from === undefined || !Number.isInteger(from)) return { sample, branch, from: null, to: null };
  const to = target.target_type === "range" && seqs[1] !== undefined && Number.isInteger(seqs[1]) ? seqs[1] : from;
  return { sample, branch, from, to };
}

/** What a page knows when it labels an anchor: its scope and, on the sample page, the transcript on screen. */
export interface LabelContext {
  scope?: PanelScope;
  transcript?: Pick<TranscriptFacts, "messages" | "kind" | "loaded" | "transcriptSize">;
}

type Labelled = { target_type: string; target_id: string; label?: string; anchor?: ThreadSummary["anchor"] };

/** The anchor label of §2.9, computed, never written: "this run", the branch's key, "#16 · reviewer",
 * "#12–18 in channel posts", "claim 3", "Private question"; the server's label where cosmos computes none. */
export function anchorLabel(t: Labelled, ctx: LabelContext = {}): string {
  const scope = ctx.scope;
  const fallback = t.label ?? t.target_id;
  switch (t.target_type) {
    case "run":
      return scope && "run" in scope && scope.run === t.target_id ? "this run" : fallback;
    case "sample":
      return scope && "sample" in scope && String(scope.sample) === t.target_id ? "this sample" : fallback;
    case "branch":
      return samplePlace(t)?.branch ?? fallback;
    case "message":
    case "range": {
      const place = samplePlace(t);
      if (!place || place.from === null) return fallback;
      const base = t.target_type === "range" ? `#${place.from}–${place.to}` : `#${place.from}`;
      const transcript = ctx.transcript;
      const message = transcript?.messages.get(place.from);
      const anchor = t.anchor && "sample" in t.anchor ? t.anchor : null;
      if (transcript?.loaded && !message) return `${base} ${elsewhereLabel(place.from, transcript.kind as MessageKind, transcript.transcriptSize)}`;
      if (t.target_type === "range") return base;
      const author = message?.author ?? anchor?.author ?? null;
      return author ? `${base} · ${author}` : base;
    }
    case "study":
      return t.label?.replace(/^study /, "") ?? t.target_id;
    case "claim": {
      const idx = t.target_id.split(":")[1];
      return idx ? `claim ${idx}` : fallback;
    }
    case "ask":
      return "Private question";
    default:
      return fallback;
  }
}

/** The thread a page's target names, as the panel's `ThreadTarget`. */
export function asTarget(t: ThreadRef, label: string): ThreadTarget {
  return { target_type: t.target_type, target_id: t.target_id, label };
}

/** An author's name as a thread shows it: an agent's display name, else the login. */
export function authorName(author: CommentAuthor): string {
  return author.kind === "agent" ? author.display_name || author.handle : author.login;
}

export const OPEN_MENTION: MentionState["status"][] = ["pending", "delivered", "working"];

/** The state line of a thread row (§2.2): an agent answering, a mention of the viewer, an agent's answer, the
 * viewer's draft, else the replies. `null` when there is nothing to say. */
export function rowState(t: ThreadSummary, draft: boolean): { text: string; tone: "live" | "accent" | "muted"; at?: string } | null {
  const live = t.live.find((m) => OPEN_MENTION.includes(m.status));
  if (live) return { text: `${live.display_name || live.handle} is answering`, tone: "live" };
  if (t.mentions_me) return { text: "mentions you", tone: "accent", at: t.last_at };
  const newest = t.participants[0];
  if (newest?.kind === "agent") return { text: `${authorName(newest)} answered`, tone: "muted", at: t.last_at };
  if (draft) return { text: "Draft", tone: "muted" };
  const replies = t.comments - 1;
  if (replies > 0) return { text: replies === 1 ? "1 reply" : `${replies} replies`, tone: "muted" };
  return null;
}

/** The notes of a guard that kept an agent from being woken (the server's "not woken: …"), as §2.6 names them. */
const GUARDS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/chain/i, () => "chain limit"],
  [/thread limit|too many .*thread|per thread/i, () => "thread limit"],
  [/(\d+) open mentions/i, (m) => `${m[1]} open mentions`],
  [/disabled|switched off/i, () => "switched off"],
  [/^@\S+ was deleted/i, () => "deleted"],
  [/comment (was )?deleted/i, () => "comment deleted"],
  [/run (was )?deleted/i, () => "run deleted"],
];

/** The state line of an agent's turn while it has no answer (§2.6, the table); null once answered. `muted` is
 * the runner's note or a closing note, shown muted after the line. */
export function turnLine(state: Pick<MentionState, "status" | "handle" | "note" | "progress"> & Partial<Pick<MentionState, "step" | "stopped_by">>): { text: string; muted?: string } | null {
  const who = `@${state.handle}`;
  switch (state.status) {
    case "pending":
      return { text: `Waiting for ${who}` };
    case "delivered":
      return { text: `Delivered to ${who}` };
    case "working": {
      const step = state.step;
      if (step) return { text: step.kind === "read" && step.target ? `${step.label} · ${step.target.label}` : step.label };
      return { text: state.progress || "Working" };
    }
    case "stopped":
      return { text: `Stopped by ${state.stopped_by?.login ?? state.note?.replace(/^stopped by /, "") ?? "someone"}` };
    case "failed":
      return state.note ? { text: "Couldn't answer", muted: state.note } : { text: "Couldn't answer" };
    case "expired": {
      const note = state.note ?? "";
      const hours = /no answer within (\d+) hours?/i.exec(note);
      if (hours) return { text: `No answer within ${hours[1]} hours` };
      if (/^not woken|^not answered|was disabled|switched off|^@\S+ was deleted/i.test(note)) {
        for (const [pattern, name] of GUARDS) {
          const m = note.match(pattern);
          if (m) return { text: `Not woken · ${name(m)}` };
        }
        return { text: `Not woken · ${note.replace(/^not (woken|answered): /i, "")}` };
      }
      return note ? { text: `No answer · ${note}` } : { text: "No answer" };
    }
    case "acked":
      return state.note ? { text: "Closed without an answer", muted: state.note } : { text: "Closed without an answer" };
    case "answered":
      return null;
  }
}

/** Whether `me` may edit or delete a comment (today's server rule): its author, the owner of the agent that
 * wrote it, a project admin. Never on a share link. */
export function canChangeComment(me: Me | undefined, comment: Pick<Comment, "author" | "project">, project: string | undefined): boolean {
  const author = comment.author.kind === "agent" ? (comment.author.owner ?? "") : comment.author.kind === "system" ? "" : comment.author.login;
  return canDeleteComment(me, author, comment.project ?? project);
}

/** What changed in a list the client shows: the server's rows again (`reset`), one row inserted or replaced
 * (`upsert`), one gone (`remove`). */
export type RowChange<T> = { type: "reset"; items: T[] } | { type: "upsert"; item: T } | { type: "remove"; key: string };

/**
 * Applies a change to rows in the server's order. A reset takes the server's order and keeps the identity of
 * every row whose content did not change (so a refetch re-renders only rows that changed); an upsert replaces
 * a row in place, or adds a new one at the end (the next reset places it); a remove drops it.
 */
export function reduceRows<T>(rows: T[], change: RowChange<T>, keyOf: (row: T) => string): T[] {
  if (change.type === "remove") return rows.some((r) => keyOf(r) === change.key) ? rows.filter((r) => keyOf(r) !== change.key) : rows;
  if (change.type === "upsert") {
    const key = keyOf(change.item);
    const at = rows.findIndex((r) => keyOf(r) === key);
    if (at < 0) return [...rows, change.item];
    if (same(rows[at], change.item)) return rows;
    const next = [...rows];
    next[at] = change.item;
    return next;
  }
  const old = new Map(rows.map((r) => [keyOf(r), r]));
  const next = change.items.map((item) => {
    const before = old.get(keyOf(item));
    return before !== undefined && same(before, item) ? before : item;
  });
  return next.length === rows.length && next.every((r, i) => r === rows[i]) ? rows : next;
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** A comment's key for `reduceRows`. */
export const commentKey = (c: Pick<Comment, "id">) => String(c.id);
/** A thread row's key for `reduceRows`. */
export const rowKey = (t: Pick<ThreadSummary, "target_type" | "target_id">) => threadKey(t);

/**
 * The rows of a sample page's list (§2.1): the sample's own thread, then the branch being read ("On <branch>":
 * its own thread, then its message and range threads by first seq), then the other branches' keys and counts
 * ("Also on"). Rows of other targets keep the server's order after them.
 */
export function sampleGroups(rows: ThreadSummary[], branch: string | null): { top: ThreadSummary[]; onBranch: ThreadSummary[]; elsewhere: [string, number][] } {
  const top: ThreadSummary[] = [];
  const onBranch: ThreadSummary[] = [];
  const elsewhere = new Map<string, number>();
  for (const row of rows) {
    const place = samplePlace(row);
    if (!place || place.branch === null || branch === null) top.push(row);
    else if (place.branch === branch) onBranch.push(row);
    else elsewhere.set(place.branch, (elsewhere.get(place.branch) ?? 0) + 1);
  }
  return { top, onBranch, elsewhere: [...elsewhere] };
}

/**
 * A thread's status and marks as its view shows them (§2.5): what the view knows (the last resolve or reopen
 * response, else the row's last resolve), and "Reopened by a reply" when the comments loaded since say the
 * thread is open again and one of them came after that resolve.
 */
export function shownState(status: ThreadStatus, marks: ThreadMark[], comments: Pick<Comment, "id" | "created_at" | "thread_status">[]): { status: ThreadStatus; marks: ThreadMark[] } {
  const last = marks[marks.length - 1];
  const newest = comments[comments.length - 1];
  if (status !== "resolved" || last?.action !== "resolved" || newest?.thread_status !== "open") return { status, marks };
  const reply = comments.find((c) => c.created_at > last.at);
  if (!reply) return { status, marks };
  return { status: "open", marks: [...marks, { action: "reopened", by: null, comment_id: reply.id, at: reply.created_at }] };
}

/** Where a turn sits: an agent's answer is shown inside the turn of the mention it answers, not as a comment. */
export function answerIds(comments: Comment[]): Set<number> {
  const ids = new Set<number>();
  for (const c of comments) for (const s of c.mention_states ?? []) if (s.answer_id !== null) ids.add(s.answer_id);
  return ids;
}
