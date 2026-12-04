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
  // inspect_swarm records: info events before 0.4, its own `swarm` and `communication` events since
  if (e.source === "inspect_swarm" && e.summary) return `swarm · ${e.summary}`;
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
  if (e.source === "inspect_swarm" && e.summary) return { text: "swarm", code: null, extra: e.summary };
  if (e.event === "info" && (e.source || e.summary)) {
    return { text: "info", code: e.source ?? null, extra: e.summary ? (e.summary.length > 100 ? `${e.summary.slice(0, 99)}…` : e.summary) : null };
  }
  return { text: e.event ?? "event", code: null, extra: null };
}

// ------------------------------------------------------------------ Orbit's agents timeline

export const AGENT_LANE = "orbit.agent";
export const ACTIVATION_SPAN = "orbit.activation";
export const POST_RECORD = "orbit.post";
export const TURN_RECORD = "orbit.turn";

/** Whether a timeline is Orbit's `agents` timeline: a lane span per agent, holding its activations. */
export function isAgentTimeline(root: TimelineSpanNode): boolean {
  return root.items.some((n) => n.type === "span" && n.span_type === AGENT_LANE);
}

/** How an activation ended, for its glyph and colour; `unfinished` when Orbit never recorded its end. */
export type ActivationStatus = "completed" | "skipped" | "failed" | "cancelled" | "unfinished" | "other";

export function activationStatus(node: Pick<TimelineSpanNode, "status">): ActivationStatus {
  const s = node.status;
  if (!s) return "unfinished";
  return s === "completed" || s === "skipped" || s === "failed" || s === "cancelled" ? s : "other";
}

export interface PostMark {
  node: TimelineEventNode;
  at: number | null;
  /** Percent from the left of the axis, or null without a time. */
  x: number | null;
}

export interface ActivationBar {
  node: TimelineSpanNode;
  start: number | null;
  /** When it ended; an unfinished activation runs to the end of the axis. */
  end: number | null;
  status: ActivationStatus;
  /** Percent from the left of the axis and width, or null without a start. */
  left: number | null;
  width: number | null;
  posts: PostMark[];
}

export interface AgentLane {
  agent: string;
  activations: ActivationBar[];
  /** Posts sent while none of the agent's activations ran. */
  posts: PostMark[];
}

export interface AxisMark {
  node: TimelineEventNode;
  at: number | null;
  x: number | null;
}

export interface AgentLanes {
  range: [number, number] | null;
  lanes: AgentLane[];
  /** Turn lines, in order. */
  turns: AxisMark[];
  /** The experiment's start and end, a step that did not complete, a plan amendment. */
  marks: AxisMark[];
  posts: number;
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const known = (n: number) => (Number.isFinite(n) ? n : null);

/** The branches an agents timeline covers, in the order it first meets them (none without orbit_audit). */
export function laneBranches(root: TimelineSpanNode): string[] {
  const seen = new Set<string>();
  const visit = (n: TimelineNode) => {
    if (n.branch) seen.add(n.branch);
    if (n.type === "span") n.items.forEach(visit);
  };
  root.items.forEach(visit);
  return [...seen];
}

/**
 * An agents timeline laid out for one branch (null: every node): each lane's activations as bars on a shared
 * axis from the first to the last time it holds, the posts as marks at their time, the turn lines and the
 * other sample-level marks. Lanes keep their order (the roster's) and stay when they have nothing on the branch.
 */
export function agentLanes(root: TimelineSpanNode, branch: string | null): AgentLanes {
  const on = (n: { branch?: string | null }) => branch === null || n.branch === branch;
  const laneSpans = root.items.filter((n): n is TimelineSpanNode => n.type === "span" && n.span_type === AGENT_LANE);
  const markers = root.items.filter((n): n is TimelineEventNode => n.type === "event" && on(n));
  const times: number[] = [];
  const keep = (t: number) => (Number.isFinite(t) ? (times.push(t), t) : t);
  const shaped = laneSpans.map((lane) => {
    const activations = lane.items.filter((n): n is TimelineSpanNode => n.type === "span" && n.span_type === ACTIVATION_SPAN && on(n));
    const stray = lane.items.filter((n): n is TimelineEventNode => n.type === "event" && n.record === POST_RECORD && on(n));
    for (const a of activations) {
      keep(ms(a.start));
      keep(ms(a.end));
      for (const p of a.items) if (p.type === "event") keep(ms(p.at));
    }
    for (const p of stray) keep(ms(p.at));
    return { agent: lane.name, activations, stray };
  });
  for (const m of markers) keep(ms(m.at));
  const range: [number, number] | null = times.length ? [Math.min(...times), Math.max(...times)] : null;
  const x = (t: number | null) => {
    if (t === null || !range) return null;
    const total = range[1] - range[0];
    return total > 0 ? ((t - range[0]) / total) * 100 : 0;
  };
  const mark = (node: TimelineEventNode): PostMark => {
    const at = known(ms(node.at));
    return { node, at, x: x(at) };
  };
  let posts = 0;
  const lanes = shaped.map(({ agent, activations, stray }): AgentLane => ({
    agent,
    posts: stray.map(mark),
    activations: activations.map((node): ActivationBar => {
      const start = known(ms(node.start));
      const status = activationStatus(node);
      const end = known(ms(node.end)) ?? (status === "unfinished" && range ? range[1] : null);
      const left = x(start);
      const right = x(end ?? start);
      const own = node.items.filter((p): p is TimelineEventNode => p.type === "event" && p.record === POST_RECORD).map(mark);
      posts += own.length;
      return { node, start, end, status, left, width: left === null || right === null ? null : Math.max(0, right - left), posts: own };
    }),
  }));
  posts += lanes.reduce((n, l) => n + l.posts.length, 0);
  const axis = (node: TimelineEventNode): AxisMark => {
    const at = known(ms(node.at));
    return { node, at, x: x(at) };
  };
  return {
    range,
    lanes,
    turns: markers.filter((m) => m.record === TURN_RECORD).map(axis),
    marks: markers.filter((m) => m.record !== TURN_RECORD && m.record !== POST_RECORD).map(axis),
    posts,
  };
}

/** Which of `count` turn ticks get a label, so that at most `most` do: every nth, the last one always. */
export function labelledTicks(count: number, most = 12): Set<number> {
  const every = Math.max(1, Math.ceil(count / Math.max(1, most)));
  const out = new Set<number>();
  for (let i = 0; i < count; i += every) out.add(i);
  if (count) out.add(count - 1);
  return out;
}

/** "0.42 s", "12.3 s", "3 min 05 s": how long something took. */
export function durationLabel(start: number | null, end: number | null): string | null {
  if (start === null || end === null) return null;
  const s = Math.max(0, end - start) / 1000;
  if (s < 10) return `${s.toFixed(2)} s`;
  if (s < 100) return `${s.toFixed(1)} s`;
  if (s < 600) return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`;
  return `${Math.round(s / 60)} min`;
}

/** A sample-level mark in words: "experiment complete · 8 turns · 0.5 s · schedule_exhausted". */
export function markLine(e: TimelineEventNode): { text: string; code: string | null } {
  switch (e.record) {
    case "orbit.start":
      return { text: "experiment started", code: e.summary ?? null };
    case "orbit.complete":
      return { text: `experiment complete${e.turns !== undefined ? ` · ${e.turns} turns` : ""}${e.seconds !== undefined ? ` · ${e.seconds} s` : ""}`, code: e.halt_reason ?? null };
    case "orbit.step":
      return { text: `step ${e.status ?? "ended"}`, code: e.step ?? e.step_execution ?? null };
    case "orbit.plan":
      return { text: `plan amended${e.actor ? ` by ${e.actor}` : ""}${e.reason ? `: ${e.reason}` : ""}`, code: e.kind ?? null };
    case TURN_RECORD:
      return { text: `turn ${e.turn ?? "?"}${e.complete ? " · complete" : ""}`, code: null };
    default:
      return eventLine(e);
  }
}

/** Whether a mark says something went wrong: a step that failed, was cancelled or could not run. */
export function markIsProblem(e: TimelineEventNode): boolean {
  return e.record === "orbit.step" && e.status !== "completed";
}

/** A post's address: "on town to bob, carol". */
export function postAddress(e: TimelineEventNode): string {
  const to = e.recipients?.length ? ` to ${e.recipients.join(", ")}` : "";
  return `${e.channel ? `on ${e.channel}` : "posted"}${to}`;
}

/** One keyboard stop on a lane of the chart: an activation's bar or a post's dot. */
export interface LaneStop {
  key: string;
  at: number | null;
  bar: ActivationBar | null;
  post: PostMark | null;
}

/**
 * A lane's bars and post dots in time order, each activation's posts right after its bar: the order the chart
 * draws them in and the arrow keys walk them. Keys are unique within a layout (`a:<node id>`, `p:<agent>:<id>`).
 */
export function laneStops(lane: AgentLane): LaneStop[] {
  const out: LaneStop[] = [];
  const post = (p: PostMark, fallback: number | null): LaneStop => ({
    key: `p:${lane.agent}:${p.node.message_id ?? p.node.uuid ?? out.length}`,
    at: p.at ?? fallback,
    bar: null,
    post: p,
  });
  for (const a of lane.activations) {
    out.push({ key: `a:${a.node.id}`, at: a.start, bar: a, post: null });
    for (const p of a.posts) out.push(post(p, a.start));
  }
  for (const p of lane.posts) out.push(post(p, null));
  // stable: a bar stays ahead of the posts it sent at its own start; stops without a time go last
  const rank = (s: LaneStop) => s.at ?? Number.POSITIVE_INFINITY;
  return out.map((s, i) => [s, i] as const).sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).map(([s]) => s);
}

/**
 * Where an arrow key goes from the stop `key` among lanes of stops: Left and Right along the lane, Home and End
 * to its ends, Up and Down to the stop nearest in time on the next lane that has any. Null for any other key.
 */
export function moveStop(rows: LaneStop[][], key: string, keyName: string): string | null {
  const r = rows.findIndex((row) => row.some((s) => s.key === key));
  if (r < 0) return null;
  const row = rows[r]!;
  const i = row.findIndex((s) => s.key === key);
  switch (keyName) {
    case "ArrowRight":
      return row[Math.min(i + 1, row.length - 1)]!.key;
    case "ArrowLeft":
      return row[Math.max(i - 1, 0)]!.key;
    case "Home":
      return row[0]!.key;
    case "End":
      return row[row.length - 1]!.key;
    case "ArrowDown":
    case "ArrowUp": {
      const step = keyName === "ArrowDown" ? 1 : -1;
      let next = r + step;
      while (next >= 0 && next < rows.length && !rows[next]!.length) next += step;
      const target = rows[next];
      if (!target) return key;
      const at = row[i]!.at;
      if (at === null) return target[0]!.key;
      let best = target[0]!;
      for (const s of target) if (s.at !== null && (best.at === null || Math.abs(s.at - at) < Math.abs(best.at - at))) best = s;
      return best.key;
    }
    default:
      return null;
  }
}
