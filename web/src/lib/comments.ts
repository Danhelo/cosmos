import type { Comment, MessageKind } from "../api";
import { parseRangeId, type MessageRange } from "./ranges";

// Comment target ids (docs/SPEC.md): a sample is its id, a branch `<sample id>:<branch key>`, a message
// `<sample id>:<branch key>:<seq>` and a range of messages `<sample id>:<branch key>:<from>-<to>`.
export const sampleTarget = (sampleId: number) => String(sampleId);
export const branchTarget = (sampleId: number, branch: string) => `${sampleId}:${branch}`;
export const messageTarget = (sampleId: number, branch: string, seq: number) => `${sampleId}:${branch}:${seq}`;
export const rangeTarget = (sampleId: number, branch: string, range: MessageRange) => `${sampleId}:${branch}:${range.from}-${range.to}`;

/** A comment thread of the transcript's panel. */
export type Thread = { type: "sample" } | { type: "branch" } | { type: "message"; seq: number } | ({ type: "range" } & MessageRange);

const threadKey = (thread: Thread) =>
  thread.type === "message" ? `message ${thread.seq}` : thread.type === "range" ? `range ${thread.from}-${thread.to}` : thread.type;

export function sameThread(a: Thread | null, b: Thread | null): boolean {
  return a !== null && b !== null && threadKey(a) === threadKey(b);
}

export function threadTarget(thread: Thread, sampleId: number, branch: string): Pick<Comment, "target_type" | "target_id"> {
  if (thread.type === "sample") return { target_type: "sample", target_id: sampleTarget(sampleId) };
  if (thread.type === "branch") return { target_type: "branch", target_id: branchTarget(sampleId, branch) };
  if (thread.type === "range") return { target_type: "range", target_id: rangeTarget(sampleId, branch, thread) };
  return { target_type: "message", target_id: messageTarget(sampleId, branch, thread.seq) };
}

/** Comments on one range of a branch's messages. */
export interface RangeThread {
  range: MessageRange;
  comments: Comment[];
}

export interface BranchThreads {
  sample: Comment[];
  branch: Comment[];
  /** Comments on this branch's messages by seq, in seq order (each in posting order). */
  messages: Map<number, Comment[]>;
  /** Comments on ranges of this branch's messages by `<from>-<to>`, in the order of their first message. */
  ranges: Map<string, RangeThread>;
  /** How many branch and message comments the sample's other branches have, by branch key. */
  elsewhere: Map<string, number>;
}

/** Split a sample's comments (`GET /api/comments?sample=`) into the threads shown with one branch. */
export function branchThreads(comments: Comment[], sampleId: number, branch: string): BranchThreads {
  const threads: BranchThreads = { sample: [], branch: [], messages: new Map(), ranges: new Map(), elsewhere: new Map() };
  const onMessages: [number, Comment][] = [];
  const onRanges: [MessageRange, Comment][] = [];
  const own = `${sampleId}:`;
  for (const comment of comments) {
    const { target_type: type, target_id: id } = comment;
    if (type === "sample") {
      if (id === sampleTarget(sampleId)) threads.sample.push(comment);
      continue;
    }
    if (!id.startsWith(own) || (type !== "branch" && type !== "message" && type !== "range")) continue;
    const [key = "", seq] = id.slice(own.length).split(":");
    const range = type === "range" && seq !== undefined ? parseRangeId(seq) : null;
    if (key !== branch) threads.elsewhere.set(key, (threads.elsewhere.get(key) ?? 0) + 1);
    else if (type === "branch") threads.branch.push(comment);
    else if (range) onRanges.push([range, comment]);
    else if (type === "message" && seq !== undefined && /^\d+$/.test(seq)) onMessages.push([Number(seq), comment]);
  }
  onMessages.sort((a, b) => a[0] - b[0]); // stable: posting order within a message
  for (const [seq, comment] of onMessages) {
    const list = threads.messages.get(seq);
    if (list) list.push(comment);
    else threads.messages.set(seq, [comment]);
  }
  onRanges.sort((a, b) => a[0].from - b[0].from || a[0].to - b[0].to);
  for (const [range, comment] of onRanges) {
    const key = `${range.from}-${range.to}`;
    const thread = threads.ranges.get(key);
    if (thread) thread.comments.push(comment);
    else threads.ranges.set(key, { range, comments: [comment] });
  }
  return threads;
}

export function threadCount(threads: BranchThreads): number {
  let n = threads.sample.length + threads.branch.length;
  for (const list of threads.messages.values()) n += list.length;
  for (const thread of threads.ranges.values()) n += thread.comments.length;
  return n;
}

/** The ranges of this branch's messages with unposted text in `drafts` (keyed by comment target id). */
export function draftRanges(drafts: Record<string, string>, sampleId: number, branch: string): MessageRange[] {
  const prefix = `${branchTarget(sampleId, branch)}:`;
  const ranges: MessageRange[] = [];
  for (const [id, body] of Object.entries(drafts)) {
    const range = body && id.startsWith(prefix) ? parseRangeId(id.slice(prefix.length)) : null;
    if (range) ranges.push(range);
  }
  return ranges;
}

/** The seqs of this branch's messages with unposted text in `drafts` (keyed by comment target id). */
export function draftSeqs(drafts: Record<string, string>, sampleId: number, branch: string): number[] {
  const prefix = `${branchTarget(sampleId, branch)}:`;
  const seqs: number[] = [];
  for (const [id, body] of Object.entries(drafts)) {
    const seq = id.slice(prefix.length);
    if (body && id.startsWith(prefix) && /^\d+$/.test(seq)) seqs.push(Number(seq));
  }
  return seqs;
}

const VIEW_NAMES: Record<MessageKind, string> = { channel: "channel posts", chat: "model chat", agent: "an agent's conversation" };

/**
 * Where a commented message that is not in the current view is. Seqs run from the channel posts into the
 * model chat, then (from `transcriptSize`, the branch's transcript message count) into each agent's own
 * conversation; without `transcriptSize` every other message is in the other transcript view.
 */
export function elsewhereLabel(seq: number, kind: MessageKind, transcriptSize?: number): string {
  const inAgents = transcriptSize !== undefined && seq >= transcriptSize;
  if (kind === "agent") return inAgents ? "in another agent's conversation" : "in the transcript";
  return inAgents ? `in ${VIEW_NAMES.agent}` : `in ${VIEW_NAMES[kind === "chat" ? "channel" : "chat"]}`;
}
