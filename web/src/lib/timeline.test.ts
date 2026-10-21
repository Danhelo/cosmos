import { describe, expect, it } from "vitest";
import type { AuditorTurn, Intervention, TimelineEventNode, TimelineSpanNode } from "../api";
import { barOf, eventLabel, firstMoment, opCounts, RecordIndex, timeRange } from "./timeline";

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
});
