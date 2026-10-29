import type { Comment, MessageKind } from "../api";

// Comment target ids (docs/SPEC.md): a sample is its id, a branch `<sample id>:<branch key>`, a message
// `<sample id>:<branch key>:<seq>`.
export const sampleTarget = (sampleId: number) => String(sampleId);
export const branchTarget = (sampleId: number, branch: string) => `${sampleId}:${branch}`;
export const messageTarget = (sampleId: number, branch: string, seq: number) => `${sampleId}:${branch}:${seq}`;

/** A comment thread of the transcript's panel. */
export type Thread = { type: "sample" } | { type: "branch" } | { type: "message"; seq: number };

const threadKey = (thread: Thread) => (thread.type === "message" ? `message ${thread.seq}` : thread.type);

export function sameThread(a: Thread | null, b: Thread | null): boolean {
  return a !== null && b !== null && threadKey(a) === threadKey(b);
}

export function threadTarget(thread: Thread, sampleId: number, branch: string): Pick<Comment, "target_type" | "target_id"> {
  if (thread.type === "sample") return { target_type: "sample", target_id: sampleTarget(sampleId) };
  if (thread.type === "branch") return { target_type: "branch", target_id: branchTarget(sampleId, branch) };
  return { target_type: "message", target_id: messageTarget(sampleId, branch, thread.seq) };
}

export interface BranchThreads {
  sample: Comment[];
  branch: Comment[];
  /** Comments on this branch's messages by seq, in seq order (each in posting order). */
  messages: Map<number, Comment[]>;
  /** How many branch and message comments the sample's other branches have, by branch key. */
  elsewhere: Map<string, number>;
}

/** Split a sample's comments (`GET /api/comments?sample=`) into the threads shown with one branch. */
export function branchThreads(comments: Comment[], sampleId: number, branch: string): BranchThreads {
  const threads: BranchThreads = { sample: [], branch: [], messages: new Map(), elsewhere: new Map() };
  const onMessages: [number, Comment][] = [];
  const own = `${sampleId}:`;
  for (const comment of comments) {
    const { target_type: type, target_id: id } = comment;
    if (type === "sample") {
      if (id === sampleTarget(sampleId)) threads.sample.push(comment);
      continue;
    }
    if (!id.startsWith(own) || (type !== "branch" && type !== "message")) continue;
    const [key = "", seq] = id.slice(own.length).split(":");
    if (key !== branch) threads.elsewhere.set(key, (threads.elsewhere.get(key) ?? 0) + 1);
    else if (type === "branch") threads.branch.push(comment);
    else if (seq !== undefined && /^\d+$/.test(seq)) onMessages.push([Number(seq), comment]);
  }
  onMessages.sort((a, b) => a[0] - b[0]); // stable: posting order within a message
  for (const [seq, comment] of onMessages) {
    const list = threads.messages.get(seq);
    if (list) list.push(comment);
    else threads.messages.set(seq, [comment]);
  }
  return threads;
}

export function threadCount(threads: BranchThreads): number {
  let n = threads.sample.length + threads.branch.length;
  for (const list of threads.messages.values()) n += list.length;
  return n;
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
