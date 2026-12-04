// Home and the studies list (docs/specs/14 §2.8, §2.9): the header rule, the study card's state, facts, claims
// line and doors, and a run row's note. Pure: pages/HomePage.tsx, components/home/ and pages/StudiesPage.tsx draw
// what these return. Every word is a fixed label or a count; nothing here decides the veil (spec 17's `seen`
// and `blind` do).
import type { HomeStudy, InterventionCounts, ProjectHome, RunHealthSummary, RunLive, RunStatus, StudySummary } from "../api";
import { canReviewBlind } from "./blind";
import { plural, timeAgo } from "./format";
import { levelCount } from "./health";
import { LIVE_LABEL, liveCounts, liveRunState } from "./liveRun";
import { usd } from "./studies";

/** Dollars as the board writes them: cents, and the further digits of a small amount only when they say something
 * ("$0.07", "$0.41", "$0.0732"; "$1.00"). */
export function dollars(value: number): string {
  const text = usd(value);
  return Math.abs(value) >= 1 ? text : text.replace(/(\.\d\d\d*?)0+$/, "$1");
}

/** A piece of a line in one of the page's text tones. */
export type Tone = "fg2" | "muted" | "danger" | "notice" | "aurora";
export interface Part {
  text: string;
  tone: Tone;
}

/** Home's h1 and whether the time of `since` follows it. */
export function homeHeading(home: Pick<ProjectHome, "since" | "new" | "study" | "runs_total">): { title: string; time: boolean } {
  if (!home.study && home.runs_total === 0) return { title: "No runs yet", time: false };
  if (home.since === null) return { title: "Latest", time: false };
  if (home.new.runs + home.new.studies > 0) return { title: "New since you were here", time: true };
  return { title: "Nothing new since you were here", time: true };
}

const BUSY = ["uploading", "queued", "parsing"];

/** The audit's state at the end of the card's top row; `at` is the time it names (for its `title`). */
export function auditState(study: Pick<HomeStudy, "audit" | "ended_at" | "ready_at" | "experiment_count">, now?: Date): { text: string; tone: Tone; at: string | null } {
  const audit = study.audit;
  if (!audit) return { text: `${plural(study.experiment_count, "experiment")} so far · audit not uploaded`, tone: "muted", at: null };
  if (audit.status === "failed") return { text: "audit failed", tone: "danger", at: null };
  if (audit.status === "ready") {
    if (study.ended_at) return { text: `ended ${timeAgo(study.ended_at, now)}`, tone: "muted", at: study.ended_at };
    if (study.ready_at) return { text: `uploaded ${timeAgo(study.ready_at, now)}`, tone: "muted", at: study.ready_at };
    return { text: "", tone: "muted", at: null };
  }
  return { text: `audit ${audit.stalled ? "stalled" : audit.status}`, tone: "muted", at: null };
}

/** The Studies table's "Ended" cell: the end time, else the audit's state word. */
export function endedCell(row: Pick<StudySummary, "audit" | "audit_status" | "ended_at" | "ready_at">, now?: Date): { text: string; tone: Tone; at: string | null } {
  const status = row.audit_status ?? row.audit?.status ?? null;
  if (status === "ready" && row.ended_at) return { text: timeAgo(row.ended_at, now), tone: "fg2", at: row.ended_at };
  if (status === "ready" && row.ready_at) return { text: `uploaded ${timeAgo(row.ready_at, now)}`, tone: "muted", at: row.ready_at };
  if (status === "ready") return { text: "—", tone: "muted", at: null };
  if (!status) return { text: "not uploaded", tone: "muted", at: null };
  return { text: status, tone: status === "failed" ? "danger" : "muted", at: null };
}

/** One of the card's counted facts: the number over its label. */
export interface Fact {
  key: string;
  value: string;
  label: string;
}

/** The card's facts, those without a value left out. Launches only count once the audit is read. */
export function studyFacts(study: Pick<HomeStudy, "audit" | "launches" | "experiment_count" | "auditor_calls" | "spent_usd" | "budget_usd">): Fact[] {
  const facts: Fact[] = [];
  if (study.audit?.status === "ready") {
    const { total, rejected } = study.launches;
    const word = total === 1 ? "launch" : "launches";
    facts.push({ key: "launches", value: String(total), label: rejected > 0 ? `${word}, ${rejected} rejected` : word });
  }
  facts.push({ key: "experiments", value: String(study.experiment_count), label: study.experiment_count === 1 ? "experiment" : "experiments" });
  if (study.auditor_calls !== null) facts.push({ key: "calls", value: String(study.auditor_calls), label: study.auditor_calls === 1 ? "call by the auditor" : "calls by the auditor" });
  if (study.spent_usd !== null) facts.push({ key: "spent", value: dollars(study.spent_usd), label: study.budget_usd !== null ? `of a ${dollars(study.budget_usd)} budget` : "spent" });
  return facts;
}

/** The claims line: "{n} claims" and how many of them the viewer has answered; null without claims. */
export function claimsLine(claims: HomeStudy["claims"]): { count: string; answered: string } | null {
  const { total, answered_by_you: k } = claims;
  if (total <= 0) return null;
  const answered = k <= 0 ? "none answered by you yet" : k >= total ? "all answered by you" : `${k} of ${total} answered by you`;
  return { count: plural(total, "claim"), answered };
}

/** Over this many claims the marks are not drawn. */
export const MAX_MARKS = 24;

/** A door of the study card. `blind`: it starts the viewer's blind review (`api.startBlind`) before it opens. */
export interface Door {
  label: string;
  to: string;
  primary: boolean;
  blind?: true;
}

/** The card's doors, first door first. With claims, the first is primary: "Review them blind" while the viewer
 * may still review the study blind (spec 17's `blind` not "closed" and a claim unanswered), else "See the
 * claims"; "Read the write-up" (or "Open the study") is always second. An audit not read yet, or failed, gives one
 * secondary door. Never more than one primary. */
export function studyDoors(study: Pick<HomeStudy, "slug" | "audit" | "claims" | "blind" | "has_writeup">): Door[] {
  const base = `/studies/${encodeURIComponent(study.slug)}`;
  const open: Door = { label: "Open the study", to: base, primary: false };
  const audit = study.audit;
  if (!audit || BUSY.includes(audit.status)) return [open];
  if (audit.status === "failed") return [{ label: "Open the audit run", to: `/runs/${encodeURIComponent(audit.slug)}`, primary: false }];
  const doors: Door[] = [];
  if (study.claims.total > 0) {
    doors.push(
      canReviewBlind(study.blind, study.claims.total, study.claims.answered_by_you)
        ? { label: "Review them blind", to: `${base}/review`, primary: true, blind: true }
        : { label: "See the claims", to: `${base}?tab=claims`, primary: true },
    );
  }
  doors.push(study.has_writeup ? { label: "Read the write-up", to: `${base}?tab=writeup`, primary: false } : open);
  return doors;
}

/** A run row's note: the status word while the run is not ready, else its worst level (none without samples),
 * then rejected ops. A live run (spec 21) says running in aurora, or stalled, with how many samples finished
 * ("7 of 36"); a run closed as partial says so before its level. The status is a string, so a word added later
 * passes through. */
export function runNote(run: { status: string; stalled?: boolean; health?: RunHealthSummary | null; interventions?: InterventionCounts; live?: RunLive | null; partial?: boolean }): Part[] {
  const parts: Part[] = [];
  const live = liveRunState({ status: run.status as RunStatus, live: run.live, partial: run.partial });
  if (run.status === "running") {
    const state = live === "stalled" || live === "ended" ? live : "running";
    parts.push({ text: LIVE_LABEL[state], tone: state === "stalled" ? "notice" : "aurora" });
    const counts = liveCounts(run.live);
    if (counts) parts.push({ text: counts.total === null ? counts.label : `${counts.finished} of ${counts.total}`, tone: "muted" });
  } else if (run.status !== "ready") {
    const word = run.stalled ? "stalled" : run.status;
    parts.push({ text: word, tone: word === "failed" ? "danger" : "muted" });
  } else {
    if (live === "partial") parts.push({ text: "partial", tone: "notice" });
    if (run.health && run.health.samples.clean + run.health.samples.notice + run.health.samples.dirty > 0) {
      const { clean, notice, dirty } = run.health.samples;
      parts.push({ text: dirty > 0 ? levelCount("dirty", dirty) : notice > 0 ? levelCount("notice", notice) : levelCount("clean", clean), tone: "fg2" });
    }
  }
  const rejected = run.interventions?.rejected ?? 0;
  if (rejected > 0) parts.push({ text: plural(rejected, "rejected op"), tone: "muted" });
  return parts;
}

/** The Studies list's counted cells: claims ("—" while the audit is not ready), answered ("—" without claims)
 * and spend ("—" when unknown). */
export function studyCells(row: Pick<StudySummary, "audit" | "audit_status" | "claim_count" | "claims_answered" | "spent_usd">): { claims: string; answered: string; spent: string } {
  const ready = (row.audit_status ?? row.audit?.status ?? null) === "ready";
  const total = ready ? (row.claim_count ?? 0) : null;
  return {
    claims: total === null ? "—" : String(total),
    answered: total ? `${row.claims_answered ?? 0} of ${total}` : "—",
    spent: row.spent_usd == null ? "—" : dollars(row.spent_usd),
  };
}

/** A phone card's line: "{e} experiments · {c} claims · {k} of {c} answered by you" (claims only when there are). */
export function studyCardLine(row: Pick<StudySummary, "audit" | "audit_status" | "claim_count" | "claims_answered" | "experiment_count">): string {
  const parts = [plural(row.experiment_count, "experiment")];
  const ready = (row.audit_status ?? row.audit?.status ?? null) === "ready";
  const total = ready ? (row.claim_count ?? 0) : 0;
  if (total > 0) parts.push(plural(total, "claim"), `${row.claims_answered ?? 0} of ${total} answered by you`);
  return parts.join(" · ");
}

/** Created after `since` (the "new" badge); never on a first visit. */
export function isNew(createdAt: string, since: string | null): boolean {
  return since !== null && Date.parse(createdAt) > Date.parse(since);
}
