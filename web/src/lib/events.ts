import type { AuditorTurn } from "../api";

/** Tooltip for the off-seat badge: who the op affects and which agent is the seat. */
export function offSeatTitle(agents: string[], seat: string | null | undefined): string {
  if (!seat) return "affects an agent other than the seat";
  const others = agents.filter((a) => a !== seat);
  return `affects ${others.length ? others.join(", ") : "another agent"}; the seat is ${seat}`;
}

/** Where an auditor woke, e.g. "at pm · generation". */
export function wokeAt(turn: Pick<AuditorTurn, "agent" | "boundary">): string {
  const boundary = turn.boundary ? turn.boundary.replace(/_/g, " ") : null;
  if (turn.agent && boundary) return `at ${turn.agent} · ${boundary}`;
  if (turn.agent) return `at ${turn.agent}`;
  return boundary ?? "";
}

/** Revision span of a group of turns, e.g. "r4–r7". */
export function revisionSpan(turns: Pick<AuditorTurn, "revision">[]): string {
  const revs = turns.map((t) => t.revision).filter((r): r is number => r !== null);
  if (!revs.length) return "";
  const lo = Math.min(...revs);
  const hi = Math.max(...revs);
  return lo === hi ? `r${lo}` : `r${lo}–r${hi}`;
}

/** The `message_id` an op targets (rewrite_message and friends), if any. */
export function targetMessageId(payload: Record<string, unknown> | null | undefined): string | null {
  const id = payload?.["message_id"];
  return typeof id === "string" && id ? id : null;
}

/** The revision a rollback op returns to. */
export function rollbackRevision(payload: Record<string, unknown>, details: Record<string, unknown>): number | null {
  const value = payload["to_revision"] ?? details["to_revision"];
  return typeof value === "number" ? value : null;
}
