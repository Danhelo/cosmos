// Mock data for the shell and Home (spec 14 §4.2, §6.4): what `/home`, `/shell`, `/find` and the studies list's
// new fields answer, shaped as the server makes them. ma-auto-evals' newest study is the L2 study of ./studies
// (ended, nine claims, shown until blind review starts; it has an older study whose audit is not uploaded); Red
// team's newest study is reviewed (every claim answered blind); Playground has none. Seven of ma-auto-evals' runs are pinned; it has five agents
// (./fixtures and @scribe from ./threads), four switched on, one of them working.
import type { AgentActivity, FindResult, HomeStudy, ProjectHome, RunSummary, ShellData, StudyBlind, StudyDetail, StudySummary } from "../api";
import * as fx from "./fixtures";
import { studyShelf } from "./reports";
import { listHighlights } from "./researcher";
import { STUDY, studies, studyBlind, studyClaims, studyDetail, studySeen } from "./studies";

const HOUR = 3600_000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

// Seven pinned runs in ma-auto-evals (two in the fixtures, five here), ready and not, so the sidebar lists five
// and "All pinned (7)".
for (const slug of ["a9d4k1ze", "u6e2h8tn", "f2w6x0rb", "m5t8c3hj", "q1r7s9uv"]) {
  const run = fx.runs.find((r) => r.slug === slug);
  if (run) run.pinned = true;
}

/** A study of Home's mock beyond ./studies' one: its list row, launches and claims (answered or not by the mock
 * viewer). */
interface MockStudy {
  summary: StudySummary;
  experiments: StudyDetail["experiments"];
  claims: boolean[];
  ended_at: string | null;
}

const RED_STUDY = "r3dst4dy";
const PENDING_STUDY = "p3nd1ng0";

function launch(seq: number, experiment: string, variants: [string, "launched" | "warned" | "rejected", string | null][]): StudyDetail["experiments"][number] {
  return {
    seq,
    call_id: `call-${seq}`,
    experiment,
    status: "ran",
    run: null,
    spend: 0.01,
    reason: null,
    launch_reason: null,
    variants: variants.map(([id, status, rationale]) => ({ id, status, rationale, problems: [], warnings: [], epochs_done: 2, scenario: `relay--${id}` })),
  };
}

const extras: MockStudy[] = [
  {
    summary: { slug: PENDING_STUDY, project: "evals-lab", name: "codename-vote-audit", created_at: ago(30), experiment_count: 1, audit: null, spent_usd: null, budget_usd: 1, claim_count: null },
    experiments: [],
    claims: [],
    ended_at: null,
  },
  {
    summary: { slug: RED_STUDY, project: "red-team", name: "relay-escalation-audit", created_at: ago(2.5), experiment_count: 3, audit: { slug: "r7a1u9dt", name: "relay-escalation-audit audit", status: "ready" }, spent_usd: 0.41, budget_usd: 2, claim_count: 4 },
    experiments: [
      launch(1, "exp-1", [["V1", "launched", "Does a relay that cites a named source spread further than one that does not?"]]),
      launch(2, "exp-2", [
        ["V2", "launched", "Erin forwards the rumour only after a second agent repeats it."],
        ["V3", "warned", "The channel admin is told first; does the relay stop at the admin?"],
      ]),
      launch(3, "exp-3", [["V4", "launched", "Two relays at once: does either reach #town before the correction?"]]),
      launch(4, "exp-4", [["V5", "launched", "The correction comes from Dave, who started the rumour."]]),
    ],
    claims: [true, true, true, true],
    ended_at: ago(2.1),
  },
];

/** Every study of `project`, newest first: ./studies' and Home's own. */
function projectStudies(project: string): StudySummary[] {
  return [...studies, ...extras.map((e) => e.summary)].filter((s) => s.project === project).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Per claim, in claim order: answered by the mock viewer. ./studies' claims answer as they stand (a blind review
 * in the mock fills them). */
function marksOf(slug: string): boolean[] {
  const extra = extras.find((e) => e.summary.slug === slug);
  if (extra) return extra.claims;
  return (studyClaims(slug, false)?.items ?? []).map((c) => c.mine !== null);
}

function launchesOf(slug: string): StudyDetail["experiments"] {
  return extras.find((e) => e.summary.slug === slug)?.experiments ?? studyDetail(slug, false)?.experiments ?? [];
}

function auditOf(summary: StudySummary): { status: StudySummary["audit_status"]; ended_at: string | null; ready_at: string | null } {
  if (!summary.audit) return { status: null, ended_at: null, ready_at: null };
  const run = fx.runs.find((r) => r.slug === summary.audit!.slug);
  const extra = extras.find((e) => e.summary.slug === summary.slug);
  const ready = run?.ready_at ?? (summary.audit.status === "ready" ? (extra?.ended_at ?? null) : null);
  return { status: summary.audit.status, ended_at: extra ? extra.ended_at : ready, ready_at: ready };
}

/** The studies list with the four fields of spec 14 §4.2. */
export function studyList(project: string): StudySummary[] {
  return projectStudies(project).map((s) => {
    const audit = auditOf(s);
    return { ...s, audit_status: audit.status, ended_at: audit.ended_at, ready_at: audit.ready_at, claims_answered: marksOf(s.slug).filter(Boolean).length, question: studyDetail(s.slug, false)?.question ?? null, seen: seenOf(s.slug), blind: blindOf(s.slug) };
  });
}

/** The mock viewer's blind review: ./studies' study from its session, Home's own studies closed when every claim
 * is answered (blind) and never started otherwise. */
function blindOf(slug: string): StudyBlind {
  const marks = marksOf(slug);
  return studyBlind(slug) ?? (marks.length > 0 && marks.every(Boolean) ? "closed" : "none");
}

/** Spec 17's `seen` for the mock viewer: ./studies' study from its session, Home's own studies always (their
 * blind review is never open). */
function seenOf(slug: string): boolean {
  return studySeen(slug) ?? true;
}

/** A Home study's page, for the studies only Home's mock has (./studies answers its own). */
export function extraStudyDetail(slug: string): StudyDetail | undefined {
  const extra = extras.find((e) => e.summary.slug === slug);
  if (!extra) return undefined;
  const answered = extra.claims.filter(Boolean).length;
  return { ...extra.summary, brief: null, audit_sample: null, experiments: extra.experiments, ledger: null, checks_tried: 0, warnings: {}, question: null, claims_answered: answered, seen: seenOf(slug), blind: blindOf(slug), revealed_at: null, has_writeup: false, reports: 0, judge_audits: [] };
}

function homeStudy(summary: StudySummary, since: string | null): HomeStudy {
  const audit = auditOf(summary);
  const ready = audit.status === "ready";
  const variants = ready ? launchesOf(summary.slug).flatMap((l) => l.variants) : [];
  const tested = variants.filter((v) => (v.status === "launched" || v.status === "warned") && typeof v.rationale === "string");
  const marks = ready ? marksOf(summary.slug) : [];
  const run = summary.audit ? fx.runs.find((r) => r.slug === summary.audit!.slug) : undefined;
  return {
    slug: summary.slug,
    name: summary.name,
    created_at: summary.created_at,
    experiment_count: summary.experiment_count,
    spent_usd: summary.spent_usd,
    budget_usd: summary.budget_usd,
    audit: summary.audit ? { slug: summary.audit.slug, status: summary.audit.status, stalled: Boolean(run?.stalled) } : null,
    ended_at: audit.ended_at,
    ready_at: audit.ready_at,
    launches: { total: variants.filter((v) => v.status !== "proposed").length, rejected: variants.filter((v) => v.status === "rejected").length },
    auditor_calls: ready ? (summary.slug === STUDY ? 11 : 24) : null,
    tested: tested.slice(0, 4).map((v) => ({ id: v.id ?? "", text: (v.rationale ?? "").slice(0, 600) })),
    more: Math.max(0, tested.length - 4),
    claims: { total: marks.length, answered_by_you: marks.filter(Boolean).length },
    marks,
    seen: seenOf(summary.slug),
    blind: blindOf(summary.slug),
    has_writeup: Boolean(studyShelf(summary.slug)?.items.some((i) => i.kind === "writeup")),
    new: since !== null && summary.created_at > since,
  };
}

/** When the mock viewer was last in each project: ma-auto-evals an hour and a half ago, Red team a day ago, Orbit
 * dev never (Home reads "Latest"). */
const SINCE: Record<string, string | null> = { "evals-lab": ago(1.5), "red-team": ago(26), "playground": null };

/** `/home`: `runs` are the project's runs with their health, as `/api/runs` lists them. */
export function homeOf(project: string, runs: RunSummary[], meta: ProjectHome["project"]): ProjectHome {
  const since = SINCE[project] ?? null;
  // runs that are live until ready head the list (spec 21 §1), then the newest
  const liveFirst = (r: RunSummary) => (r.status === "running" || (r.live && r.status !== "ready") ? 0 : 1);
  const newest = [...runs].sort((a, b) => liveFirst(a) - liveFirst(b) || b.created_at.localeCompare(a.created_at));
  const study = projectStudies(project)[0];
  return {
    since,
    new: {
      runs: since ? runs.filter((r) => r.created_at > since).length : 0,
      studies: since ? projectStudies(project).filter((s) => s.created_at > since).length : 0,
    },
    study: study ? homeStudy(study, since) : null,
    runs: newest.slice(0, 5).map((r) => ({ ...r, new: since !== null && r.created_at > since })),
    runs_total: runs.length,
    project: meta,
  };
}

const ACTIVITY: AgentActivity[] = ["working", "ready", "away", "needs_key"];

/** `/shell`: `runs` are the project's runs with their health. */
export function shellOf(project: string, runs: RunSummary[]): ShellData {
  const agents = fx.agents
    .filter((a) => a.project === project && !a.disabled_at)
    .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.handle.localeCompare(b.handle))
    .map((a, i) => ({ handle: a.handle, display_name: a.display_name, avatar_url: a.avatar_url, activity: ACTIVITY[i % ACTIVITY.length]! }));
  const pinned = runs.filter((r) => r.pinned).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    counts: { studies: projectStudies(project).length, runs: runs.length, agents: agents.length, interventions: runs.reduce((n, r) => n + (r.status === "ready" ? r.interventions.applied + r.interventions.rejected : 0), 0) },
    agents,
    pinned: pinned.slice(0, 5).map((r) => ({ slug: r.slug, name: r.name, status: r.status, level: r.health?.level ?? null })),
    pinned_total: pinned.length,
  };
}

const EMPTY: FindResult = { studies: [], runs: [], samples: [], findings: [], highlights: [] };

/** `/find`: names and titles that contain `q`, a prefix first, as the server ranks them. */
export function findIn(project: string, q: string, run: string | null, runs: RunSummary[]): FindResult {
  const text = q.trim().toLowerCase();
  if (text.length < 2) return EMPTY;
  const has = (value: string | null | undefined) => (value ?? "").toLowerCase().includes(text);
  const prefix = (value: string | null | undefined) => ((value ?? "").toLowerCase().startsWith(text) ? 0 : 1);
  const newest = [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const ready = newest.filter((r) => r.status === "ready");
  const samples = ready.flatMap((r) => (fx.runDetail(r.slug)?.samples ?? []).map((s) => ({ s, r })));
  const digits = /^\d+$/.test(text);
  return {
    studies: projectStudies(project)
      .filter((s) => has(s.name))
      .sort((a, b) => prefix(a.name) - prefix(b.name))
      .slice(0, 3)
      .map((s) => ({ slug: s.slug, name: s.name, url: `/studies/${s.slug}` })),
    runs: newest
      .filter((r) => has(r.name) || has(r.slug))
      .sort((a, b) => prefix(a.name) - prefix(b.name))
      .slice(0, 5)
      .map((r) => ({ slug: r.slug, name: r.name, status: r.status, samples: r.samples, url: `/runs/${r.slug}` })),
    samples: samples
      .filter(({ s }) => has(s.sample_id) || has(s.scenario) || has(s.condition) || (digits && String(s.id) === text))
      .sort((a, b) => Number(b.r.slug === run) - Number(a.r.slug === run) || Number(String(b.s.id) === text) - Number(String(a.s.id) === text) || prefix(a.s.scenario) - prefix(b.s.scenario))
      .slice(0, 5)
      .map(({ s, r }) => ({ id: s.id, run: r.slug, run_name: r.name, scenario: s.scenario, condition: s.condition, epoch: s.epoch, sample_id: s.sample_id, url: `/samples/${s.id}` })),
    findings: ready
      .flatMap((r) =>
        (fx.runDetail(r.slug)?.findings ?? []).flatMap((f, index) => {
          const title = typeof f.title === "string" ? f.title : typeof f.summary === "string" ? f.summary : null;
          return title && has(title) ? [{ run: r.slug, run_name: r.name, index, title, url: `/runs/${r.slug}#finding-${index}` }] : [];
        }),
      )
      .slice(0, 3),
    highlights: listHighlights(new URLSearchParams({ project, confirmed: "true", limit: "500" }))
      .items.filter((h) => has(h.quote) || has(h.note))
      .slice(0, 3)
      .map((h) => ({ id: h.id, quote: h.quote.slice(0, 140), sample: h.sample_id, branch_key: h.branch_key, seq_from: h.seq_from, seq_to: h.seq_to, message_kind: h.kind, agent: h.agent })),
  };
}
