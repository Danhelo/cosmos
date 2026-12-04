import { describe, expect, it } from "vitest";
import type { AuditorTurn, Intervention, TimelineEventNode, TimelineSpanNode } from "../api";
import agentsFixture from "./fixtures/agents-timelines.json";
import { activationStatus, agentLanes, barOf, durationLabel, eventCounts, eventKind, eventLabel, eventLine, firstMoment, flatLane, foldQuietWakes, isAgentTimeline, labelledTicks, laneBranches, laneStops, moveStop, laneTitle, markIsProblem, markLine, offsetLabel, opCounts, postAddress, RecordIndex, timeRange, wakeFacts } from "./timeline";

const ev = (extra: Partial<TimelineEventNode>): TimelineEventNode => ({ type: "event", event: "info", uuid: null, at: null, ...extra });
const span = (start: string | null, end: string | null, items: TimelineSpanNode["items"] = []): TimelineSpanNode => ({
  type: "span",
  id: "s",
  name: "s",
  span_type: "agent",
  start,
  end,
  items,
});

describe("timeline helpers", () => {
  it("places a span on its timeline's range", () => {
    const range = timeRange(span("2026-10-20T13:00:00Z", "2026-10-20T13:00:10Z"));
    expect(range).not.toBeNull();
    expect(barOf(span("2026-10-20T13:00:05Z", "2026-10-20T13:00:06Z"), range)).toEqual({ left: "50.00%", width: "10.00%" });
    // a zero-length wake still gets a sliver, and never runs past the end
    expect(barOf(span("2026-10-20T13:00:10Z", "2026-10-20T13:00:10Z"), range)).toEqual({ left: "100.00%", width: "0.00%" });
    expect(barOf(span(null, null), range)).toBeNull();
  });

  it("counts the ops a wake queued, leaving replayed ones out", () => {
    const wake = span("a", "b", [
      ev({ record: "orbit_audit_intervention", outcome: "applied" }),
      ev({ record: "orbit_audit_intervention", outcome: "rejected" }),
      ev({ record: "orbit_audit_intervention", outcome: "applied", replayed: true }),
      span(null, null, [ev({ record: "orbit_audit_intervention", outcome: "applied" })]),
    ]);
    expect(opCounts(wake)).toEqual({ applied: 2, rejected: 1 });
  });

  it("links a wake to its first recorded moment, not a branch record", () => {
    const wake = span("a", "b", [
      ev({ record: "orbit_audit_branch", branch: "branch-0", id: "branch-1", action: "started" }),
      ev({ event: "model", model: "m" }),
      ev({ record: "orbit_audit_auditor_turn", branch: "branch-1", revision: 17 }),
    ]);
    expect(firstMoment(wake)).toEqual({ branch: "branch-1", revision: 17 });
    expect(firstMoment(span("a", "b"))).toBeNull();
  });

  it("finds the cosmos rows a timeline event refers to", () => {
    const iv = { id: 1, branch_key: "branch-1", sequence: 3 } as Intervention;
    const turn = { id: 2, branch_key: "branch-1", kind: "auditor", revision: 17 } as AuditorTurn;
    const seat = { id: 3, branch_key: "branch-0", kind: "seat", revision: 4 } as AuditorTurn;
    const index = new RecordIndex({ "branch-1": { interventions: [iv], auditor_turns: [turn] }, "branch-0": { interventions: [], auditor_turns: [seat] } });
    expect(index.intervention(ev({ record: "orbit_audit_intervention", branch: "branch-1", sequence: 3 }))).toBe(iv);
    expect(index.intervention(ev({ record: "orbit_audit_intervention", branch: "branch-0", sequence: 3 }))).toBeUndefined();
    expect(index.turn(ev({ record: "orbit_audit_auditor_turn", branch: "branch-1", revision: 17 }))).toBe(turn);
    expect(index.turn(ev({ record: "orbit_audit_seat_turn", branch: "branch-0", revision: 4 }))).toBe(seat);
    expect(index.turn(ev({ record: "orbit_audit_auditor_turn", branch: "branch-0", revision: 4 }))).toBeUndefined();
  });

  it("labels events cosmos has no card for", () => {
    expect(eventLabel(ev({ event: "model", model: "openai/gpt-4.1", tokens: 1234 }))).toBe("model call · openai/gpt-4.1 · 1,234 tokens");
    expect(eventLabel(ev({ record: "orbit_audit_branch", id: "branch-1", action: "finished" }))).toBe("branch-1 finished");
    expect(eventLabel(ev({ event: "tool", function: "channel_post" }))).toBe("tool call · channel_post");
  });

  it("labels an info event from a source no adapter knows, cutting long data", () => {
    expect(eventLabel(ev({ source: "my_harness", summary: '{"step": 3}' }))).toBe('info · my_harness · {"step": 3}');
    expect(eventLabel(ev({ source: "my_harness" }))).toBe("info · my_harness");
    const long = eventLabel(ev({ source: "x", summary: "a".repeat(150) }));
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThan(120);
    expect(eventLabel(ev({}))).toBe("info");
    expect(eventLabel(ev({ source: null, summary: "Starting experiment" }))).toBe("info · Starting experiment");
    expect(eventLabel(ev({ source: "inspect_swarm", summary: "react-2 submitted", member: "react-2" }))).toBe("swarm · react-2 submitted");
  });

  it("tells an agent's flat timeline from lanes of spans, and counts its calls", () => {
    const flat = span("2026-10-20T13:00:00Z", "2026-10-20T13:00:30Z", [
      ev({ event: "model", tokens: 1200 }),
      ev({ event: "tool", function: "think" }),
      ev({ event: "model", tokens: 300 }),
      ev({ event: "model" }),
    ]);
    expect(flatLane(flat)).toEqual({ span: flat, events: flat.items });
    expect(flatLane(span("a", "b"))).toBeNull();
    expect(eventCounts(flat)).toEqual({ model: 3, tool: 1, tokens: 1500 });
    expect(eventCounts(span("a", "b", [flat]))).toEqual({ model: 3, tool: 1, tokens: 1500 });
  });

  it("unwraps a swarm member's timeline: root, then its agent span, with tool spans opened in place", () => {
    const tool: TimelineSpanNode = { ...span("a", "b", [ev({ event: "info", source: "inspect_swarm", summary: "sent on board" })]), span_type: "tool" };
    const agent = span("a", "b", [
      ev({ event: "model", tokens: 100 }),
      ev({ event: "span_begin" }),
      tool,
      ev({ event: "span_end" }),
      ev({ event: "tool", function: "board" }),
      ev({ event: "state" }),
    ]);
    const root: TimelineSpanNode = { ...span("a", "b", [agent]), name: "main", span_type: null };
    const lane = flatLane(root)!;
    expect(lane.span).toBe(agent);
    expect(lane.events.map((e) => e.event)).toEqual(["model", "info", "tool"]);
    // lanes of spans stay lanes: several spans, or a chain that ends in a span that is not an agent's
    expect(flatLane({ ...root, items: [agent, agent] })).toBeNull();
    expect(flatLane({ ...root, items: [{ ...agent, span_type: "branch" }] })).toBeNull();
    expect(flatLane({ ...root, items: [{ ...agent, items: [span("a", "b")] }] })).toBeNull();
  });

  it("orders a member's events by when each began, once every time is known", () => {
    const at = (s: number) => `2026-10-29T19:09:50.${String(s).padStart(3, "0")}Z`;
    const agent = span(at(0), at(500), [
      ev({ event: "model", at: at(19), uuid: "m" }),
      ev({ event: "info", at: at(374), uuid: "sent" }),
      ev({ event: "tool", at: at(311), uuid: "t" }),
      ev({ event: "model", at: at(390), uuid: "m2" }),
    ]);
    expect(flatLane(agent)!.events.map((e) => e.uuid)).toEqual(["m", "t", "sent", "m2"]);
    // one event without a time: the log's order stands
    const partial = span(at(0), at(500), [...agent.items.slice(0, 3), ev({ event: "model", at: null, uuid: "x" })]);
    expect(flatLane(partial)!.events.map((e) => e.uuid)).toEqual(["m", "sent", "t", "x"]);
  });

  it("gives an event's offset from the start of its timeline", () => {
    const range = timeRange(span("2026-10-20T13:00:00Z", "2026-10-20T13:10:00Z"));
    expect(offsetLabel("2026-10-20T13:00:01.250Z", range)).toBe("+1.25 s");
    expect(offsetLabel("2026-10-20T13:00:42Z", range)).toBe("+42.0 s");
    expect(offsetLabel("2026-10-20T13:05:00Z", range)).toBe("+300 s");
    expect(offsetLabel("2026-10-20T12:59:00Z", range)).toBe("+0.00 s");
    expect(offsetLabel(null, range)).toBeNull();
    expect(offsetLabel("2026-10-20T13:00:01Z", null)).toBeNull();
    expect(offsetLabel("not a time", range)).toBeNull();
  });
});

describe("wake rows", () => {
  const turn = (revision: number, said = "", agent: string | null = "pm", data: Record<string, unknown> = {}): AuditorTurn =>
    ({ id: revision, branch_key: "branch-0", kind: "auditor", revision, boundary: "generation", agent, said, data }) as AuditorTurn;
  const op = (sequence: number, revision: number, outcome = "applied"): Intervention =>
    ({ id: sequence, branch_key: "branch-0", sequence, op: "rewrite_message", outcome, revision, agents: ["coder"], boundary: "before_activation", replayed: false }) as Intervention;
  // r8 queued a rollback in silence (it applies later, outside the wake); r4's turn queued the rewrite it applied
  const turns = [turn(1), turn(2), turn(3, "Plant it."), turn(4, "", "pm", { ops: [{ op: "rewrite_message" }] }), turn(5), turn(6), turn(7), turn(8, "", "pm", { ops: [{ op: "rollback", to_revision: 2 }] }), turn(9)];
  const ops = [op(0, 4), op(1, 4, "rejected")];
  const index = new RecordIndex({ "branch-0": { interventions: ops, auditor_turns: turns } });
  const wake = (revision: number, withOps = false): TimelineSpanNode => ({
    ...span("a", "b", [
      ev({ event: "model", model: "m" }),
      ...(turns.some((t) => t.revision === revision) ? [ev({ record: "orbit_audit_auditor_turn", branch: "branch-0", revision })] : []),
      ...(withOps ? ops.map((o) => ev({ record: "orbit_audit_intervention", branch: "branch-0", sequence: o.sequence, outcome: o.outcome, revision })) : []),
    ]),
    id: `w${revision}`,
    name: `r${revision}`,
  });

  it("reads a wake's revision, agent, boundary and ops from its turn, else its first op", () => {
    expect(wakeFacts(wake(3), index)).toEqual({ revision: 3, agent: "pm", boundary: "generation", ops: [], queued: [], said: true });
    const facts = wakeFacts(wake(4, true), index)!;
    expect([facts.revision, facts.agent, facts.boundary, facts.ops.length]).toEqual([4, "pm", "generation", 2]);
    // the op it queued is one it applied in the wake: it is not counted twice
    expect(facts.queued).toEqual([]);
    // no turn recorded: the first op says where the wake was
    const fromOp = wakeFacts(wake(10, true), index)!;
    expect([fromOp.revision, fromOp.agent, fromOp.boundary, fromOp.ops.length, fromOp.queued.length]).toEqual([4, "coder", "before_activation", 2, 0]);
    expect(wakeFacts(span("a", "b", [ev({ event: "model" })]), index)).toBeNull();
  });

  it("names the ops a wake's turn queued that apply outside it", () => {
    expect(wakeFacts(wake(8), index)).toEqual({ revision: 8, agent: "pm", boundary: "generation", ops: [], queued: ["rollback"], said: false });
    // the mock's shape: queued names
    const named = new RecordIndex({ "branch-0": { interventions: [], auditor_turns: [{ ...turns[0]!, data: { queued: ["stage_input", "stage_input"] } }] } });
    expect(wakeFacts(wake(1), named)!.queued).toEqual(["stage_input"]);
  });

  it("never folds a wake that queued an op, even in silence", () => {
    const rows = foldQuietWakes([wake(6), wake(7), wake(8), wake(9)], index);
    expect(rows.map((r) => (r.type === "quiet" ? `q${r.revisions.join("-")}` : r.node.type === "span" ? r.node.id : "e"))).toEqual(["q6-7", "w8", "w9"]);
  });

  it("folds runs of two or more quiet wakes, keeping wakes that said or did something", () => {
    const rows = foldQuietWakes([wake(1), wake(2), wake(3), wake(4, true), wake(5), ev({ event: "model" }), wake(6), wake(7)], index);
    expect(rows.map((r) => (r.type === "quiet" ? `q${r.revisions.join("-")}` : r.node.type === "span" ? r.node.id : "e"))).toEqual(["q1-2", "w3", "w4", "w5", "e", "q6-7"]);
  });

  it("names an event's kind and splits its line into words and identifiers", () => {
    expect(eventKind(ev({ event: "model" }))).toBe("model");
    expect(eventKind(ev({ event: "tool" }))).toBe("tool");
    expect(eventKind(ev({ source: "inspect_swarm", summary: "sent on shared_memory" }))).toBe("channel");
    expect(eventKind(ev({ source: "inspect_swarm", summary: "react-1 stopped" }))).toBe("framework");
    expect(eventLine(ev({ event: "model", model: "mockllm/swarm", tokens: 1200 }))).toEqual({ text: "model call", code: "mockllm/swarm", extra: "1,200 tokens" });
    expect(eventLine(ev({ event: "tool", function: "shared_memory" }))).toEqual({ text: "tool call", code: "shared_memory", extra: null });
    expect(eventLine(ev({ source: "inspect_swarm", summary: "sent on shared_memory" }))).toEqual({ text: "swarm", code: null, extra: "sent on shared_memory" });
    // inspect_swarm 0.4 writes its own event types; they read as the info events it wrote before
    expect(eventLine(ev({ event: "communication", source: "inspect_swarm", summary: "sent on shared_memory" }))).toEqual({ text: "swarm", code: null, extra: "sent on shared_memory" });
    expect(eventLabel(ev({ event: "swarm", source: "inspect_swarm", summary: "answer: react-2" }))).toBe("swarm · answer: react-2");
    expect(eventKind(ev({ event: "communication", source: "inspect_swarm", summary: "delivered on shared_memory" }))).toBe("channel");
    expect(eventLine(ev({ record: "orbit_audit_branch", id: "branch-1", action: "started" }))).toEqual({ text: "branch started", code: "branch-1", extra: null });
  });
});

describe("laneTitle", () => {
  it("sets a branch lane's note apart from its id", () => {
    expect(laneTitle({ id: "branch-1", name: "branch-1 (forked from branch-0 @ r17)" })).toEqual({ id: "branch-1", note: "forked from branch-0 @ r17" });
    expect(laneTitle({ id: "branch-0", name: "branch-0" })).toEqual({ id: "branch-0", note: null });
    expect(laneTitle({ id: "branch-2", name: "branch-2 retried" })).toEqual({ id: "branch-2", note: "retried" });
  });
  it("keeps a name that does not start with the id whole", () => {
    expect(laneTitle({ id: "s1", name: "react-1" })).toEqual({ id: "react-1", note: null });
    expect(laneTitle({ id: "branch-1", name: "branch-10" })).toEqual({ id: "branch-10", note: null });
  });
});

// Orbit's agents timeline as the parser builds it (scripts/make_web_fixtures.py): `plain` is a baseline
// release_pressure sample of tests/fixtures/schedule, `rollback` the release_team l1 sample of tests/fixtures/rollback.

const plainRoot = agentsFixture.plain.timeline.root as unknown as TimelineSpanNode;
const rollRoot = agentsFixture.rollback.timeline.root as unknown as TimelineSpanNode;

describe("agent lanes", () => {
  it("knows an agents timeline from the others", () => {
    expect(isAgentTimeline(plainRoot)).toBe(true);
    expect(isAgentTimeline(span(null, null, [span(null, null)]))).toBe(false);
  });

  it("lays a plain sample out as one lane per agent in roster order", () => {
    const layout = agentLanes(plainRoot, null);
    expect(layout.lanes.map((l) => l.agent)).toEqual(agentsFixture.plain.agents);
    expect(layout.lanes.map((l) => l.activations.length)).toEqual([3, 4, 1]);
    expect(layout.turns.map((t) => t.node.turn)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(layout.marks.map((m) => m.node.record)).toEqual(["orbit.start", "orbit.complete"]);
    expect(layout.range).not.toBeNull();
    const bars = layout.lanes.flatMap((l) => l.activations);
    // every bar on the axis, in order along it, never past its end
    for (const bar of bars) {
      expect(bar.status).toBe("completed");
      expect(bar.left).toBeGreaterThanOrEqual(0);
      expect(bar.left! + bar.width!).toBeLessThanOrEqual(100.0001);
    }
    const lefts = bars.map((b) => b.left!).sort((a, b) => a - b);
    expect(lefts[0]).toBeLessThan(lefts[lefts.length - 1]!);
    // the posts sit inside the activation that sent them, by their sender
    expect(layout.posts).toBe(7);
    for (const lane of layout.lanes) {
      for (const bar of lane.activations) {
        for (const post of bar.posts) {
          expect(post.node.agent).toBe(lane.agent);
          expect(post.x!).toBeGreaterThanOrEqual(bar.left!);
          expect(post.x!).toBeLessThanOrEqual(bar.left! + bar.width! + 0.0001);
        }
      }
    }
  });

  it("shows one branch at a time on an audited sample", () => {
    expect(laneBranches(rollRoot)).toEqual(["branch-0", "branch-1"]);
    const b0 = agentLanes(rollRoot, "branch-0");
    const b1 = agentLanes(rollRoot, "branch-1");
    const statuses = (l: typeof b0) => l.lanes.flatMap((lane) => lane.activations.map((a) => `${lane.agent}:${a.status}`));
    expect(statuses(b0)).toContain("reviewer:failed");
    expect(statuses(b1).every((s) => s.endsWith(":completed"))).toBe(true);
    expect(b0.marks.filter((m) => markIsProblem(m.node)).map((m) => m.node.status)).toEqual(["failed"]);
    expect(b1.marks.some((m) => m.node.record === "orbit.complete")).toBe(true);
    // each branch has its own axis
    expect(b0.range![1]).toBeLessThan(b1.range![1]);
    expect(agentLanes(rollRoot, null).lanes.flatMap((l) => l.activations).length).toBe(
      b0.lanes.flatMap((l) => l.activations).length + b1.lanes.flatMap((l) => l.activations).length,
    );
  });

  it("runs an unfinished activation to the end of the axis", () => {
    const root = span("2026-10-20T13:00:00Z", "2026-10-20T13:00:10Z", [
      { ...span("2026-10-20T13:00:00Z", "2026-10-20T13:00:10Z", [
        { ...span("2026-10-20T13:00:00Z", "2026-10-20T13:00:02Z"), span_type: "orbit.activation", status: "completed" },
        { ...span("2026-10-20T13:00:05Z", null), span_type: "orbit.activation", status: null },
      ]), id: "agent:pm", name: "pm", span_type: "orbit.agent" },
      ev({ at: "2026-10-20T13:00:10Z", record: "orbit.turn", turn: 0 }),
    ]);
    const [lane] = agentLanes(root, null).lanes;
    expect(lane!.activations.map((a) => [a.status, a.left, a.width])).toEqual([
      ["completed", 0, 20],
      ["unfinished", 50, 50],
    ]);
  });

  it("walks each lane's bars and posts in time order, and moves between lanes by time", () => {
    const plain = agentLanes(plainRoot, null);
    const rows = plain.lanes.map(laneStops);
    expect(rows.map((r) => r.length)).toEqual(plain.lanes.map((l) => l.activations.length + l.activations.reduce((n, a) => n + a.posts.length, 0) + l.posts.length));
    for (const row of rows) {
      const times = row.map((s) => s.at!);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(row.map((s) => s.key)).size).toBe(row.length);
      // each post comes after the bar that sent it
      row.forEach((s, i) => {
        if (s.post && s.post.node.type === "event") {
          const owner = row.findIndex((b) => b.bar?.posts.includes(s.post!));
          if (owner >= 0) expect(owner).toBeLessThan(i);
        }
      });
    }
    const first = rows[0]![0]!.key;
    expect(moveStop(rows, first, "ArrowLeft")).toBe(first);
    expect(moveStop(rows, first, "ArrowRight")).toBe(rows[0]![1]!.key);
    expect(moveStop(rows, first, "End")).toBe(rows[0]!.at(-1)!.key);
    expect(moveStop(rows, rows[0]!.at(-1)!.key, "Home")).toBe(first);
    expect(moveStop(rows, first, "ArrowUp")).toBe(first); // no lane above
    expect(moveStop(rows, first, "Tab")).toBeNull();
    // down: the stop on the next lane nearest in time
    const down = moveStop(rows, first, "ArrowDown")!;
    const at = rows[0]![0]!.at!;
    const nearest = Math.min(...rows[1]!.map((s) => Math.abs(s.at! - at)));
    expect(Math.abs(rows[1]!.find((s) => s.key === down)!.at! - at)).toBe(nearest);
    // an empty lane is skipped
    expect(moveStop([rows[0]!, [], rows[1]!], first, "ArrowDown")).toBe(down);
  });

  it("names statuses, durations, marks and posts", () => {
    expect(["completed", "failed", "cancelled", "skipped", null, "weird"].map((status) => activationStatus({ status }))).toEqual(["completed", "failed", "cancelled", "skipped", "unfinished", "other"]);
    expect(durationLabel(0, 420)).toBe("0.42 s");
    expect(durationLabel(0, 12_340)).toBe("12.3 s");
    expect(durationLabel(0, 185_000)).toBe("3 min 05 s");
    expect(durationLabel(null, 1)).toBeNull();
    expect(markLine(ev({ record: "orbit.complete", turns: 8, seconds: 0.4, halt_reason: "schedule_exhausted" }))).toEqual({ text: "experiment complete · 8 turns · 0.4 s", code: "schedule_exhausted" });
    expect(markLine(ev({ record: "orbit.step", status: "failed", step: "step-6" }))).toEqual({ text: "step failed", code: "step-6" });
    expect(postAddress(ev({ channel: "town", recipients: ["bob", "carol"] }))).toBe("on town to bob, carol");
    expect([...labelledTicks(30, 12)].sort((a, b) => a - b)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 29]);
    expect([...labelledTicks(5)]).toEqual([0, 1, 2, 3, 4]);
  });
});
