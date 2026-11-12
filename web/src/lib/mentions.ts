import type { MentionRef, MentionState, Mentionable } from "../api";

// @-mentions in comments (docs/SPEC.md "v2: Agents in threads"). The server finds them in the body and stores
// their ranges in Unicode code points; the web app only styles those ranges, as text.

/** What the server takes as a handle: a GitHub login or an agent handle. */
const HANDLE = /[A-Za-z0-9-]/;
/** Characters that make an `@` part of something else (an e-mail address, a path, a word). */
const GLUED = /[\w@./+-]/;

export interface MentionQuery {
  /** Index of the `@` in the text (UTF-16, like the textarea's caret). */
  start: number;
  /** What is typed after it so far. */
  query: string;
}

/** The `@handle` being typed at the caret, or null: the caret must sit right after `@` and handle characters,
 * and the `@` must start a word. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  let i = caret;
  while (i > 0 && HANDLE.test(text.charAt(i - 1))) i -= 1;
  if (i === 0 || text[i - 1] !== "@") return null;
  const start = i - 1;
  if (start > 0 && GLUED.test(text.charAt(start - 1))) return null;
  const query = text.slice(i, caret);
  if (query.length > 39 || query.startsWith("-")) return null;
  return { start, query };
}

/** The text with the `@query` at `start` replaced by `@handle ` and where the caret goes after it. */
export function applyMention(text: string, at: MentionQuery, handle: string): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const rest = text.slice(end);
  const insert = `@${handle}${rest.startsWith(" ") ? "" : " "}`;
  return { text: text.slice(0, at.start) + insert + rest, caret: at.start + insert.length + (rest.startsWith(" ") ? 1 : 0) };
}

/** The people and agents to offer for `query`: handles that start with it first, then names or handles that
 * contain it; agents before people (the order the server lists them in), at most `limit`. */
export function filterMentionables(items: Mentionable[], query: string, limit = 8): Mentionable[] {
  const q = query.toLowerCase();
  if (!q) return items.slice(0, limit);
  const starts: Mentionable[] = [];
  const contains: Mentionable[] = [];
  for (const item of items) {
    const handle = item.handle.toLowerCase();
    if (handle.startsWith(q)) starts.push(item);
    else if (handle.includes(q) || (item.name ?? "").toLowerCase().includes(q)) contains.push(item);
  }
  return [...starts, ...contains].slice(0, limit);
}

export type Segment = { text: string } | { text: string; mention: MentionRef };

/** The body cut into plain text and mentions (by the stored code point ranges). A range that does not hold
 * `@handle` (an edited body, say) stays plain text. */
export function segments(body: string, mentions: MentionRef[] | undefined): Segment[] {
  const points = Array.from(body);
  const sorted = [...(mentions ?? [])].sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let at = 0;
  for (const mention of sorted) {
    if (mention.start < at || mention.end > points.length || mention.end <= mention.start) continue;
    const text = points.slice(mention.start, mention.end).join("");
    if (text.toLowerCase() !== `@${mention.handle.toLowerCase()}`) continue;
    if (mention.start > at) out.push({ text: points.slice(at, mention.start).join("") });
    out.push({ text, mention });
    at = mention.end;
  }
  if (at < points.length) out.push({ text: points.slice(at).join("") });
  return out;
}

export type StateTone = "busy" | "done" | "warn" | "muted";

/** How a comment shows what became of an agent it mentioned. */
export function stateLine(state: MentionState): { text: string; tone: StateTone } {
  const who = `@${state.handle}`;
  switch (state.status) {
    case "pending":
      return { text: `waiting for ${who}`, tone: "busy" };
    case "delivered":
      return { text: `${who} is reading the thread`, tone: "busy" };
    case "working":
      return { text: state.progress ? `${who}: ${state.progress}` : `${who} is working on it`, tone: "busy" };
    case "answered":
      return { text: `${who} answered`, tone: "done" };
    case "acked":
      return { text: state.note ? `${who} closed it: ${state.note}` : `${who} had nothing to add`, tone: "muted" };
    case "failed":
      return { text: `${who} couldn't answer${state.note ? `: ${state.note}` : ""}`, tone: "warn" };
    case "stopped":
      return { text: state.stopped_by ? `Stopped by ${state.stopped_by.login}` : `${who} was stopped`, tone: "muted" };
    case "expired": {
      // the server's notes: "no answer within 24 hours", "not woken: …", "not answered: …", "@x was disabled"
      const note = state.note ?? "";
      if (!note) return { text: `${who} didn't answer`, tone: "warn" };
      if (note.startsWith("no answer ")) return { text: `${who} didn't answer ${note.slice(10)}`, tone: "warn" };
      if (note.startsWith("not woken: ")) return { text: `${who} was not woken: ${note.slice(11)}`, tone: "warn" };
      if (note.startsWith(`${who} `)) return { text: note, tone: "warn" };
      return { text: `${who} didn't answer: ${note.replace(/^not answered: /, "")}`, tone: "warn" };
    }
  }
}

export const OPEN_STATUSES: MentionState["status"][] = ["pending", "delivered", "working"];

/** Whether any comment still waits for an agent (the list then refreshes itself). */
export function waitingOnAgents(comments: { mention_states?: MentionState[] }[]): boolean {
  return comments.some((c) => (c.mention_states ?? []).some((s) => OPEN_STATUSES.includes(s.status)));
}
