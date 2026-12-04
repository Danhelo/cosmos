import { describe, expect, it } from "vitest";
import type { HomeStudy, StudySummary } from "../api";
import { auditState, claimsLine, dollars, endedCell, homeHeading, isNew, runNote, studyCardLine, studyCells, studyDoors, studyFacts } from "./home";

const NOW = new Date("2026-11-12T12:00:00Z");
const HOURS_AGO = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

const study = (over: Partial<HomeStudy> = {}): HomeStudy => ({
  slug: "st4dy7ab",
  name: "mfa-fixture-audit",
  created_at: HOURS_AGO(3),
  experiment_count: 2,
  spent_usd: 0.07,
  budget_usd: 1,
  audit: { slug: "aud1t000", status: "ready", stalled: false },
  ended_at: HOURS_AGO(1),
  ready_at: HOURS_AGO(1),
  launches: { total: 3, rejected: 1 },
  auditor_calls: 11,
  tested: [],
  more: 0,
  claims: { total: 9, answered_by_you: 0 },
  marks: Array(9).fill(false),
  seen: true,
  blind: "none",
  has_writeup: true,
  new: true,
  ...over,
});

const health = (clean: number, notice: number, dirty: number) => ({ level: dirty ? ("dirty" as const) : notice ? ("notice" as const) : ("clean" as const), samples: { clean, notice, dirty } });

describe("runNote", () => {
  it("names the status while a run is not ready", () => {
    for (const status of ["uploading", "queued", "parsing"]) expect(runNote({ status })).toEqual([{ text: status, tone: "muted" }]);
    expect(runNote({ status: "failed" })).toEqual([{ text: "failed", tone: "danger" }]);
    expect(runNote({ status: "uploading", stalled: true })).toEqual([{ text: "stalled", tone: "muted" }]);
  });

  it("passes an unknown status word through", () => {
    expect(runNote({ status: "paused" })).toEqual([{ text: "paused", tone: "muted" }]);
  });

  it("says a live run is running in aurora, with how many samples finished", () => {
    const live = { opened_at: HOURS_AGO(1), ended_at: null, end_state: null, last_event_at: HOURS_AGO(0), samples_total: 36, client: { inspect: null, plugin: null }, stream: "on" as const, counts: { total: 36, running: 2, done: 7, error: 0, dropped: 0 } };
    expect(runNote({ status: "running" })).toEqual([{ text: "running", tone: "aurora" }]);
    expect(runNote({ status: "running", live })).toEqual([
      { text: "running", tone: "aurora" },
      { text: "7 of 36", tone: "muted" },
    ]);
    expect(runNote({ status: "running", live: { ...live, samples_total: null, counts: { ...live.counts, total: 9 } } })[1]).toEqual({ text: "7 samples", tone: "muted" });
    expect(runNote({ status: "running", live: { ...live, stream: "stalled" } })[0]).toEqual({ text: "stalled", tone: "notice" });
  });

  it("marks a run closed as partial before its level", () => {
    expect(runNote({ status: "ready", partial: true, health: health(3, 1, 0) })).toEqual([
      { text: "partial", tone: "notice" },
      { text: "1 warning", tone: "fg2" },
    ]);
  });

  it("gives the worst level only, as plain text", () => {
    expect(runNote({ status: "ready", health: health(10, 2, 3) })).toEqual([{ text: "3 problems", tone: "fg2" }]);
    expect(runNote({ status: "ready", health: health(10, 2, 0) })).toEqual([{ text: "2 warnings", tone: "fg2" }]);
    expect(runNote({ status: "ready", health: health(11, 0, 0) })).toEqual([{ text: "11 unflagged", tone: "fg2" }]);
    // a ready run with no parsed sample has no level to name
    expect(runNote({ status: "ready", health: health(0, 0, 0) })).toEqual([]);
  });

  it("adds rejected ops, in the plural when there are several", () => {
    expect(runNote({ status: "ready", health: health(4, 0, 0), interventions: { applied: 2, rejected: 1 } })).toEqual([
      { text: "4 unflagged", tone: "fg2" },
      { text: "1 rejected op", tone: "muted" },
    ]);
    expect(runNote({ status: "ready", health: health(4, 0, 0), interventions: { applied: 0, rejected: 3 } })[1]).toEqual({ text: "3 rejected ops", tone: "muted" });
    expect(runNote({ status: "ready", health: health(4, 0, 0), interventions: { applied: 5, rejected: 0 } })).toHaveLength(1);
  });
});

describe("claimsLine", () => {
  it("says how many the viewer has answered", () => {
    expect(claimsLine({ total: 9, answered_by_you: 0 })).toEqual({ count: "9 claims", answered: "none answered by you yet" });
    expect(claimsLine({ total: 9, answered_by_you: 3 })).toEqual({ count: "9 claims", answered: "3 of 9 answered by you" });
    expect(claimsLine({ total: 9, answered_by_you: 9 })).toEqual({ count: "9 claims", answered: "all answered by you" });
    expect(claimsLine({ total: 1, answered_by_you: 0 })?.count).toBe("1 claim");
  });

  it("is absent without claims", () => {
    expect(claimsLine({ total: 0, answered_by_you: 0 })).toBeNull();
  });
});

describe("studyDoors", () => {
  const primaries = (doors: ReturnType<typeof studyDoors>) => doors.filter((d) => d.primary).length;

  it("offers blind review first while it was never started, starting it, the write-up second", () => {
    const doors = studyDoors(study());
    expect(doors).toEqual([
      { label: "Review them blind", to: "/studies/st4dy7ab/review", primary: true, blind: true },
      { label: "Read the write-up", to: "/studies/st4dy7ab?tab=writeup", primary: false },
    ]);
    expect(primaries(doors)).toBe(1);
  });

  it("offers blind review first while it is open", () => {
    const doors = studyDoors(study({ seen: false, blind: "open", claims: { total: 9, answered_by_you: 4 } }));
    expect(doors.map((d) => [d.label, d.primary, d.blind])).toEqual([
      ["Review them blind", true, true],
      ["Read the write-up", false, undefined],
    ]);
  });

  it("offers the claims first once blind review is closed, the write-up still second", () => {
    const doors = studyDoors(study({ blind: "closed" }));
    expect(doors.map((d) => [d.label, d.primary])).toEqual([
      ["See the claims", true],
      ["Read the write-up", false],
    ]);
    expect(doors[0]!.to).toBe("/studies/st4dy7ab?tab=claims");
    expect(doors[0]!.blind).toBeUndefined();
  });

  it("offers the claims first once every claim is answered, blind or not", () => {
    for (const blind of ["none", "closed"] as const) {
      const doors = studyDoors(study({ blind, claims: { total: 9, answered_by_you: 9 }, marks: Array(9).fill(true) }));
      expect(doors.map((d) => d.label)).toEqual(["See the claims", "Read the write-up"]);
    }
  });

  it("opens the study in place of a write-up it does not have", () => {
    const doors = studyDoors(study({ has_writeup: false }));
    expect(doors.map((d) => d.label)).toEqual(["Review them blind", "Open the study"]);
    expect(doors[1]).toEqual({ label: "Open the study", to: "/studies/st4dy7ab", primary: false });
    expect(primaries(doors)).toBe(1);
  });

  it("has no review door without claims", () => {
    const doors = studyDoors(study({ claims: { total: 0, answered_by_you: 0 }, marks: [] }));
    expect(doors.map((d) => d.label)).toEqual(["Read the write-up"]);
    expect(primaries(doors)).toBe(0);
  });

  it("gives one secondary door while the audit is not uploaded or not read yet", () => {
    for (const audit of [null, { slug: "a", status: "uploading" as const, stalled: false }, { slug: "a", status: "queued" as const, stalled: false }, { slug: "a", status: "parsing" as const, stalled: false }]) {
      expect(studyDoors(study({ audit }))).toEqual([{ label: "Open the study", to: "/studies/st4dy7ab", primary: false }]);
    }
  });

  it("opens the audit run when the audit failed", () => {
    expect(studyDoors(study({ audit: { slug: "aud1t000", status: "failed", stalled: false } }))).toEqual([{ label: "Open the audit run", to: "/runs/aud1t000", primary: false }]);
  });

  it("never offers more than one primary door", () => {
    for (const blind of ["none", "open", "closed"] as const) for (const has_writeup of [true, false]) expect(primaries(studyDoors(study({ blind, has_writeup })))).toBe(1);
  });
});

describe("homeHeading", () => {
  const home = { since: HOURS_AGO(2), new: { runs: 0, studies: 0 }, study: study(), runs_total: 4 };

  it("reads Latest on a first visit, with no time", () => {
    expect(homeHeading({ ...home, since: null })).toEqual({ title: "Latest", time: false });
  });

  it("tells something new from nothing new", () => {
    expect(homeHeading({ ...home, new: { runs: 2, studies: 0 } })).toEqual({ title: "New since you were here", time: true });
    expect(homeHeading({ ...home, new: { runs: 0, studies: 1 } })).toEqual({ title: "New since you were here", time: true });
    expect(homeHeading(home)).toEqual({ title: "Nothing new since you were here", time: true });
  });

  it("reads No runs yet in an empty project", () => {
    expect(homeHeading({ ...home, study: null, runs_total: 0 })).toEqual({ title: "No runs yet", time: false });
  });
});

describe("auditState", () => {
  it("names each state of the audit", () => {
    expect(auditState(study(), NOW)).toEqual({ text: "ended 1h ago", tone: "muted", at: HOURS_AGO(1) });
    expect(auditState(study({ ended_at: null, ready_at: HOURS_AGO(2) }), NOW)).toEqual({ text: "uploaded 2h ago", tone: "muted", at: HOURS_AGO(2) });
    expect(auditState(study({ audit: null, experiment_count: 3 }), NOW).text).toBe("3 experiments so far · audit not uploaded");
    expect(auditState(study({ audit: null, experiment_count: 1 }), NOW).text).toBe("1 experiment so far · audit not uploaded");
    expect(auditState(study({ audit: { slug: "a", status: "parsing", stalled: false } }), NOW).text).toBe("audit parsing");
    expect(auditState(study({ audit: { slug: "a", status: "uploading", stalled: true } }), NOW).text).toBe("audit stalled");
    expect(auditState(study({ audit: { slug: "a", status: "failed", stalled: false } }), NOW)).toEqual({ text: "audit failed", tone: "danger", at: null });
  });
});

describe("studyFacts", () => {
  it("lists the four facts as the board draws them", () => {
    expect(studyFacts(study())).toEqual([
      { key: "launches", value: "3", label: "launches, 1 rejected" },
      { key: "experiments", value: "2", label: "experiments" },
      { key: "calls", value: "11", label: "calls by the auditor" },
      { key: "spent", value: "$0.07", label: "of a $1.00 budget" },
    ]);
  });

  it("leaves out the facts without a value", () => {
    const facts = studyFacts(study({ auditor_calls: null, spent_usd: null, launches: { total: 2, rejected: 0 } }));
    expect(facts.map((f) => f.key)).toEqual(["launches", "experiments"]);
    expect(facts[0]!.label).toBe("launches");
    expect(studyFacts(study({ budget_usd: null })).at(-1)).toEqual({ key: "spent", value: "$0.07", label: "spent" });
    expect(studyFacts(study({ audit: null })).map((f) => f.key)).toEqual(["experiments", "calls", "spent"]);
  });
});

describe("dollars", () => {
  it("writes cents, and a small amount's further digits only when they are not zeros", () => {
    expect(dollars(0.07)).toBe("$0.07");
    expect(dollars(0.41)).toBe("$0.41");
    expect(dollars(0.0732)).toBe("$0.0732");
    expect(dollars(0)).toBe("$0.00");
    expect(dollars(1)).toBe("$1.00");
    expect(dollars(12.5)).toBe("$12.50");
  });
});

describe("the studies list", () => {
  const row = (over: Partial<StudySummary> = {}): StudySummary => ({
    slug: "s",
    project: "p",
    name: "an audit",
    created_at: HOURS_AGO(5),
    experiment_count: 2,
    audit: { slug: "a", name: null, status: "ready" },
    spent_usd: 0.41,
    budget_usd: 2,
    claim_count: 4,
    audit_status: "ready",
    ended_at: HOURS_AGO(1),
    ready_at: HOURS_AGO(1),
    claims_answered: 1,
    ...over,
  });

  it("counts claims only once the audit is read", () => {
    expect(studyCells(row())).toEqual({ claims: "4", answered: "1 of 4", spent: "$0.41" });
    expect(studyCells(row({ audit_status: "parsing" }))).toEqual({ claims: "—", answered: "—", spent: "$0.41" });
    expect(studyCells(row({ claim_count: 0, spent_usd: null }))).toEqual({ claims: "0", answered: "—", spent: "—" });
  });

  it("writes the end time, else the audit's state word", () => {
    expect(endedCell(row(), NOW)).toEqual({ text: "1h ago", tone: "fg2", at: HOURS_AGO(1) });
    expect(endedCell(row({ audit: null, audit_status: null }), NOW)).toEqual({ text: "not uploaded", tone: "muted", at: null });
    expect(endedCell(row({ audit_status: "parsing" }), NOW).text).toBe("parsing");
    expect(endedCell(row({ audit_status: "failed" }), NOW).tone).toBe("danger");
  });

  it("joins a phone card's counts", () => {
    expect(studyCardLine(row())).toBe("2 experiments · 4 claims · 1 of 4 answered by you");
    expect(studyCardLine(row({ audit_status: null, audit: null, experiment_count: 1 }))).toBe("1 experiment");
  });

  it("marks a study new only after a visit", () => {
    expect(isNew(HOURS_AGO(1), HOURS_AGO(2))).toBe(true);
    expect(isNew(HOURS_AGO(3), HOURS_AGO(2))).toBe(false);
    expect(isNew(HOURS_AGO(1), null)).toBe(false);
  });
});
