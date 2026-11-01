import type { AuditorTurn, BranchEvents, Intervention, TimelineEventNode, TimelineNode, TimelineSpanNode } from "../api";
import { queuedOps } from "./revisions";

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

/** Every event inside a node, its branches' too. */
export function events(node: TimelineNode): TimelineEventNode[] {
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

/** A lane's title, its id apart from the note after it: "branch-1 (forked from branch-0 @ r17)" is the
 * branch id `branch-1` (the link) and "forked from branch-0 @ r17" (context, set apart). */
export function laneTitle(span: Pick<TimelineSpanNode, "id" | "name">): { id: string; note: string | null } {
  const name = span.name.trim();
  if (!span.id || !name.startsWith(span.id) || !/^($|[\s(])/.test(name.slice(span.id.length))) return { id: name, note: null };
  const rest = name.slice(span.id.length).trim();
  const note = /^\((.*)\)$/.exec(rest)?.[1]?.trim() ?? rest;
  return { id: span.id, note: note || null };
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
  if (e.event === "info" && e.source === "inspect_swarm" && e.summary) return `swarm · ${e.summary}`;
  if (e.event === "info" && (e.source || e.summary)) {
    const summary = e.summary ? ` · ${e.summary.length > 100 ? `${e.summary.slice(0, 99)}…` : e.summary}` : "";
    return `info${e.source ? ` · ${e.source}` : ""}${summary}`;
  }
  return e.event ?? "event";
}

/** Events a timeline keeps that say nothing on their own: span markers and state or store changes. */
const QUIET = new Set(["span_begin", "span_end", "state", "store", "step"]);

/**
 * An agent's own timeline as one run of events, or null when the timeline is lanes of spans. A swarm
 * member's timeline is a chain of single spans (the root, then the member's agent span) around its model
 * calls, tool calls and tool spans: the chain is unwrapped, tool spans are opened in place, and span
 * markers and state changes are left out.
 */
export function flatLane(root: TimelineSpanNode): { span: TimelineSpanNode; events: TimelineEventNode[] } | null {
  let span = root;
  for (;;) {
    const only = span.items.length === 1 && !span.branches?.length ? span.items[0] : undefined;
    if (only?.type !== "span") break;
    span = only;
  }
  if (span !== root && span.span_type !== "agent") return null;
  if (!span.items.length || span.branches?.length) return null;
  if (!span.items.every((n) => n.type === "event" || n.span_type === "tool")) return null;
  const shown = events(span).filter((e) => !QUIET.has(e.event ?? ""));
  // A tool call is logged when it returns, after what it did; with every time known, order by when each began.
  const times = shown.map((e) => (e.at ? Date.parse(e.at) : NaN));
  if (!times.every(Number.isFinite)) return { span, events: shown };
  const order = shown.map((_, i) => i).sort((a, b) => times[a]! - times[b]! || a - b);
  return { span, events: order.map((i) => shown[i]!) };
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

/** What a wake row says: its revision, the agent and boundary it woke at, the ops recorded in it (not
 * replays), the ops its turn queued that are not among those (they apply later, outside the wake's span) and
 * whether its turn said anything; from its turn record, else from its first op. Null for a span that is not
 * a wake (no turn and no op recorded in it). */
export interface WakeFacts {
  revision: number | null;
  agent: string | null;
  boundary: string | null;
  ops: Intervention[];
  queued: string[];
  said: boolean;
}

export function wakeFacts(span: TimelineSpanNode, index: RecordIndex): WakeFacts | null {
  const inside = events(span);
  const turn = inside.map((e) => index.turn(e)).find(Boolean);
  const ops = inside.filter((e) => !e.replayed).map((e) => index.intervention(e)).filter((op): op is Intervention => Boolean(op));
  if (!turn && !ops.length) return null;
  const first = ops[0];
  const recorded = new Set(ops.map((op) => op.op));
  return {
    revision: turn?.revision ?? first?.revision ?? null,
    agent: turn?.agent ?? first?.agents[0] ?? null,
    boundary: turn?.boundary ?? first?.boundary ?? null,
    ops,
    queued: [...new Set(turn ? queuedOps(turn) : [])].filter((name) => !recorded.has(name)),
    said: Boolean(turn?.said.trim()),
  };
}

export type LaneRow = { type: "node"; node: TimelineNode } | { type: "quiet"; spans: TimelineSpanNode[]; revisions: number[] };

/**
 * A lane's rows, with each run of two or more quiet wakes (no op recorded or queued, and nothing said) folded
 * into one row ("5 quiet wakes r19–r25"). A wake whose turn queued an op is where the auditor decided to
 * intervene: it never folds.
 */
export function foldQuietWakes(items: TimelineNode[], index: RecordIndex): LaneRow[] {
  const rows: LaneRow[] = [];
  let run: { span: TimelineSpanNode; revision: number | null }[] = [];
  const flush = () => {
    if (run.length >= 2) rows.push({ type: "quiet", spans: run.map((r) => r.span), revisions: run.map((r) => r.revision).filter((r): r is number => r !== null) });
    else rows.push(...run.map((r): LaneRow => ({ type: "node", node: r.span })));
    run = [];
  };
  for (const node of items) {
    const facts = node.type === "span" ? wakeFacts(node, index) : null;
    const counts = node.type === "span" ? opCounts(node) : null;
    if (node.type === "span" && facts && !facts.ops.length && !facts.queued.length && !facts.said && counts && !counts.applied && !counts.rejected) {
      run.push({ span: node, revision: facts.revision });
      continue;
    }
    flush();
    rows.push({ type: "node", node });
  }
  flush();
  return rows;
}

/** The kind of an event, for its colour: a model call, a tool call, a channel message, a framework record. */
export type EventKind = "model" | "tool" | "channel" | "framework";

export function eventKind(e: TimelineEventNode): EventKind {
  if (e.event === "model") return "model";
  if (e.event === "tool") return "tool";
  if (e.source === "inspect_swarm" && e.summary && /^(sent|delivered|received)\b/.test(e.summary)) return "channel";
  return "framework";
}

/** An event's line in words, the identifiers (a model, a function, a source) apart so they can be set in mono. */
export function eventLine(e: TimelineEventNode): { text: string; code: string | null; extra: string | null } {
  if (e.record === BRANCH_RECORD) return { text: `branch ${e.action ?? ""}`.trim(), code: e.id ?? e.branch ?? null, extra: null };
  if (e.record === INTERVENTION_RECORD) return { text: e.outcome ?? "op", code: e.op ?? null, extra: null };
  if (e.record) return { text: e.record.replace(/^orbit_audit_/, "").replace(/_/g, " "), code: null, extra: null };
  if (e.event === "model") return { text: "model call", code: e.model ?? null, extra: e.tokens ? `${e.tokens.toLocaleString()} tokens` : null };
  if (e.event === "tool") return { text: "tool call", code: e.function ?? null, extra: null };
  if (e.event === "info" && e.source === "inspect_swarm" && e.summary) return { text: "swarm", code: null, extra: e.summary };
  if (e.event === "info" && (e.source || e.summary)) {
    return { text: "info", code: e.source ?? null, extra: e.summary ? (e.summary.length > 100 ? `${e.summary.slice(0, 99)}…` : e.summary) : null };
  }
  return { text: e.event ?? "event", code: null, extra: null };
}
