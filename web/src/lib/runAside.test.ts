import { describe, expect, it } from "vitest";
import type { RunStudy, StudySummary, ThreadSummary } from "../api";
import { findingsState, pickThreadCard, studyDoor } from "./runAside";

const thread = (id: string, last_at: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  target_type: "run",
  target_id: id,
  url: `/runs/${id}`,
  label: "this run",
  project: "p",
  run_slug: id,
  sample_id: null,
  study_slug: null,
  anchor: null,
  status: "open",
  resolved_at: null,
  resolved_by: null,
  comments: 1,
  first: { id: 1, author: { login: "ada", avatar_url: null }, body: "hi", created_at: last_at },
  last_at,
  participants: [],
  live: [],
  mentions_me: false,
  block: null,
  ...over,
});

const audit: { study: RunStudy } = { study: { slug: "st", name: "Study", role: "audit", experiment: null } };
const experiment: { study: RunStudy } = { study: { slug: "st", name: "Study", role: "experiment", experiment: "exp-1" } };
/** The study's row: `blind` "open" is the only state where `seen` is false. */
const row = (seen: boolean, blind: StudySummary["blind"] = seen ? "none" : "open", answered = 0): StudySummary => ({
  slug: "st",
  project: "p",
  name: "Study",
  created_at: "2026-11-01T00:00:00Z",
  experiment_count: 2,
  audit: null,
  spent_usd: null,
  budget_usd: null,
  claim_count: 3,
  claims_answered: answered,
  seen,
  blind,
});

describe("pickThreadCard", () => {
  it("prefers a thread that mentions the viewer over a newer one", () => {
    const mine = thread("a", "2026-11-10T00:00:00Z", { mentions_me: true });
    const newer = thread("b", "2026-11-11T00:00:00Z");
    expect(pickThreadCard([newer, mine])).toBe(mine);
  });

  it("takes the newest open thread when none mentions the viewer", () => {
    const old = thread("a", "2026-11-09T00:00:00Z");
    const newest = thread("b", "2026-11-11T00:00:00Z");
    const resolved = thread("c", "2026-11-12T00:00:00Z", { status: "resolved", mentions_me: true });
    expect(pickThreadCard([old, newest, resolved])).toBe(newest);
  });

  it("gives none without an open thread", () => {
    expect(pickThreadCard([])).toBeNull();
    expect(pickThreadCard([thread("a", "2026-11-09T00:00:00Z", { status: "resolved" })])).toBeNull();
  });
});

describe("studyDoor", () => {
  it("shows on an audit run whose study the viewer may still review blind", () => {
    expect(studyDoor(audit, [row(true, "none")])).toBe(true);
    expect(studyDoor(audit, [row(false, "open", 2)])).toBe(true);
  });
  it("hides once blind review is closed or every claim is answered, on experiment runs, without a row and while the list loads", () => {
    expect(studyDoor(audit, [row(true, "closed")])).toBe(false);
    expect(studyDoor(audit, [row(true, "none", 3)])).toBe(false);
    expect(studyDoor(experiment, [row(false)])).toBe(false);
    expect(studyDoor(audit, [])).toBe(false);
    expect(studyDoor(audit, null)).toBe(false);
    expect(studyDoor({ study: null }, [row(false)])).toBe(false);
  });
});

describe("findingsState", () => {
  it("is open on an experiment run and a run of no study", () => {
    expect(findingsState(experiment, null)).toBe("open");
    expect(findingsState({ study: null }, undefined)).toBe("open");
  });
  it("waits on an audit run until the studies list is there", () => {
    expect(findingsState(audit, null)).toBe("wait");
    expect(findingsState(audit, undefined)).toBe("wait");
  });
  it("is veiled only while blind review is open, open by default and once it is closed", () => {
    expect(findingsState(audit, [row(false)])).toBe("veiled");
    expect(findingsState(audit, [row(true, "none")])).toBe("open");
    expect(findingsState(audit, [row(true, "closed")])).toBe("open");
  });
  it("is open on a share link", () => {
    expect(findingsState(audit, null, true)).toBe("open");
    expect(findingsState(audit, [row(false)], true)).toBe("open");
  });
});
