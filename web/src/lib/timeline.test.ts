import { describe, expect, it } from "vitest";
import type { AuditorTurn, Intervention, TimelineEventNode, TimelineSpanNode } from "../api";
import { barOf, eventCounts, eventLabel, firstMoment, isFlat, offsetLabel, opCounts, RecordIndex, timeRange } from "./timeline";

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
  });

  it("tells an agent's flat timeline from lanes of spans, and counts its calls", () => {
    const flat = span("2026-10-20T13:00:00Z", "2026-10-20T13:00:30Z", [
      ev({ event: "model", tokens: 1200 }),
      ev({ event: "tool", function: "think" }),
      ev({ event: "model", tokens: 300 }),
      ev({ event: "model" }),
    ]);
    expect(isFlat(flat)).toBe(true);
    expect(isFlat(span("a", "b", [flat]))).toBe(false);
    expect(isFlat(span("a", "b"))).toBe(false);
    expect(eventCounts(flat)).toEqual({ model: 3, tool: 1, tokens: 1500 });
    expect(eventCounts(span("a", "b", [flat]))).toEqual({ model: 3, tool: 1, tokens: 1500 });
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
