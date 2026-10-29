import type { AuditorTurn, BranchEvents, Intervention, TimelineEventNode, TimelineNode, TimelineSpanNode } from "../api";

export const INTERVENTION_RECORD = "orbit_audit_intervention";
export const TURN_RECORDS = ["orbit_audit_auditor_turn", "orbit_audit_seat_turn"];
export const BRANCH_RECORD = "orbit_audit_branch";

/** Earliest start and latest end in ms across a span, or null when it has no timed content. */
export function timeRange(span: TimelineSpanNode): [number, number] | null {
  const start = span.start ? Date.parse(span.start) : NaN;
  const end = span.end ? Date.parse(span.end) : NaN;
  return Number.isFinite(start) && Number.isFinite(end) ? [start, Math.max(start, end)] : null;
}

/** Where a span sits on its timeline, as CSS percentages; a zero-length span still gets a sliver. */
export function barOf(span: TimelineSpanNode, range: [number, number] | null): { left: string; width: string } | null {
  const own = timeRange(span);
  if (!own || !range) return null;
  const total = range[1] - range[0];
  if (total <= 0) return { left: "0%", width: "100%" };
  const left = ((own[0] - range[0]) / total) * 100;
  const width = Math.max(((own[1] - own[0]) / total) * 100, 0.8);
  return { left: `${left.toFixed(2)}%`, width: `${Math.min(width, 100 - left).toFixed(2)}%` };
}

function events(node: TimelineNode): TimelineEventNode[] {
  if (node.type === "event") return [node];
  return [...node.items, ...(node.branches ?? [])].flatMap(events);
}

/** Applied and rejected ops recorded anywhere inside a span (replayed ones are not the auditor's doing here). */
export function opCounts(span: TimelineSpanNode): { applied: number; rejected: number } {
  const ops = events(span).filter((e) => e.record === INTERVENTION_RECORD && !e.replayed);
  return {
    applied: ops.filter((e) => e.outcome === "applied").length,
    rejected: ops.filter((e) => e.outcome === "rejected").length,
  };
}

/** The first revision recorded inside a span, for linking it to the transcript. */
export function firstMoment(span: TimelineSpanNode): { branch: string; revision: number | null } | null {
  const hit = events(span).find((e) => e.record && e.record !== BRANCH_RECORD && e.branch);
  return hit ? { branch: hit.branch!, revision: hit.revision ?? null } : null;
}

/** Branch events per branch key, indexed for the timeline's record references. */
export class RecordIndex {
  private ops = new Map<string, Intervention>();
  private turns = new Map<string, AuditorTurn>();

  constructor(byBranch: Record<string, BranchEvents>) {
    for (const events of Object.values(byBranch)) {
      for (const iv of events.interventions) this.ops.set(`${iv.branch_key}:${iv.sequence}`, iv);
      for (const t of events.auditor_turns) this.turns.set(`${t.branch_key}:${t.kind}:${t.revision}`, t);
    }
  }

  intervention(e: TimelineEventNode): Intervention | undefined {
    return e.record === INTERVENTION_RECORD ? this.ops.get(`${e.branch}:${e.sequence}`) : undefined;
  }

  turn(e: TimelineEventNode): AuditorTurn | undefined {
    if (!e.record || !TURN_RECORDS.includes(e.record)) return undefined;
    const kind = e.record === "orbit_audit_seat_turn" ? "seat" : "auditor";
    return this.turns.get(`${e.branch}:${kind}:${e.revision ?? null}`);
  }
}

/** A short line for an event the timeline holds but cosmos has no card for. */
export function eventLabel(e: TimelineEventNode): string {
  if (e.record === BRANCH_RECORD) return `${e.id ?? e.branch ?? "branch"} ${e.action ?? ""}`.trim();
  if (e.record === INTERVENTION_RECORD) return `${e.op ?? "op"} ${e.outcome ?? ""}`.trim();
  if (e.record) return e.record.replace(/^orbit_audit_/, "").replace(/_/g, " ");
  if (e.event === "model") return `model call${e.model ? ` · ${e.model}` : ""}${e.tokens ? ` · ${e.tokens.toLocaleString()} tokens` : ""}`;
  if (e.event === "tool") return `tool call${e.function ? ` · ${e.function}` : ""}`;
  if (e.event === "info" && e.source) return `info · ${e.source}${e.summary ? ` · ${e.summary.length > 100 ? `${e.summary.slice(0, 99)}…` : e.summary}` : ""}`;
  return e.event ?? "event";
}

/** Whether a timeline is one flat run of events (an agent's own timeline), not lanes of spans. */
export function isFlat(span: TimelineSpanNode): boolean {
  return span.items.length > 0 && span.items.every((n) => n.type === "event");
}

/** Model calls, tool calls and model tokens recorded anywhere inside a span. */
export function eventCounts(span: TimelineSpanNode): { model: number; tool: number; tokens: number } {
  const all = events(span);
  return {
    model: all.filter((e) => e.event === "model").length,
    tool: all.filter((e) => e.event === "tool").length,
    tokens: all.reduce((sum, e) => sum + (e.event === "model" && typeof e.tokens === "number" ? e.tokens : 0), 0),
  };
}

/** "+1.25 s": when an event happened, from the start of its timeline. */
export function offsetLabel(at: string | null, range: [number, number] | null): string | null {
  if (!at || !range) return null;
  const ms = Date.parse(at) - range[0];
  if (!Number.isFinite(ms)) return null;
  const s = Math.max(0, ms) / 1000;
  return `+${s < 10 ? s.toFixed(2) : s < 100 ? s.toFixed(1) : Math.round(s).toLocaleString()} s`;
}
