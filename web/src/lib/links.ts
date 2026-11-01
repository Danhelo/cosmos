import { rangeHash, type MessageRange } from "./ranges";

/**
 * Link to the transcript moment for an event at `revision` on `branch` (resolved to #msg-<seq> on load).
 * `replayed` turns on the transcript's Replayed toggle, so a replayed op is on the page it links to.
 */
export function momentHref(sampleId: number, branch: string, revision: number | null, replayed = false): string {
  const q = new URLSearchParams({ branch });
  if (revision !== null) q.set("rev", String(revision));
  if (replayed) q.set("replayed", "1");
  return `/samples/${sampleId}?${q.toString()}`;
}

/** Link to message #seq in a view of the transcript; `agent` names whose conversation (`kind` agent). */
export function messageHref(sampleId: number, branch: string, kind: string, seq: number, agent?: string | null): string {
  const q = new URLSearchParams({ branch, kind });
  if (kind === "agent" && agent) q.set("agent", agent);
  return `/samples/${sampleId}?${q.toString()}#msg-${seq}`;
}

export function branchHref(sampleId: number, branch: string): string {
  return `/samples/${sampleId}?${new URLSearchParams({ branch }).toString()}`;
}

/** Link to messages `from` to `to` of a view of the transcript (`#msg-<from>-<to>`; one message: `#msg-<seq>`). */
export function rangeHref(sampleId: number, branch: string, kind: string, range: MessageRange, agent?: string | null): string {
  const q = new URLSearchParams({ branch, kind });
  if (kind === "agent" && agent) q.set("agent", agent);
  return `/samples/${sampleId}?${q.toString()}${rangeHash(range)}`;
}

/** The compare page for two transcripts (`<sample id>` or `<sample id>:<branch key>` each). */
export function compareHref(a: string, b: string, kind?: string | null, agent?: string | null): string {
  const q = new URLSearchParams({ a, b });
  if (kind) q.set("kind", kind);
  if (kind === "agent" && agent) q.set("agent", agent);
  return `/compare?${q.toString()}`;
}
