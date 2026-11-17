// L2 studies (spec 12 §12.1): how the study page and the runs list present a study's parts. Pure.
import type { RunStudy, RunSummary, StudyDetail, StudyLaunch, StudyLedger, StudyVariant } from "../api";
import type { Tone } from "../components/ui";

/** Dollars as L2's ledger counts them: cents from a dollar up, four places under it, "–" when unknown. */
export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  return `$${value.toFixed(Math.abs(value) >= 1 ? 2 : 4)}`;
}

/** "$0.0732 of $1.00", or what is known of it. */
export function spendLine(spent: number | null | undefined, budget: number | null | undefined): string | null {
  if (spent == null && budget == null) return null;
  if (budget == null) return `${usd(spent)} spent`;
  return `${usd(spent)} of ${usd(budget)}`;
}

const LAUNCH_TONES: Record<string, Tone> = { ran: "ok", failed: "danger", rejected: "danger", refused: "notice", needs_confirmation: "notice", error: "danger" };

export function launchTone(status: string | null): Tone {
  return (status && LAUNCH_TONES[status]) || "neutral";
}

/** The launch's status in words. */
export function launchLabel(status: string | null): string {
  return status ? status.replace(/_/g, " ") : "unknown";
}

const REJECTED = new Set(["rejected", "refused", "failed", "error"]);

/** A launch on the study's aside and Search tab (spec 17 §2.2): its state word, the colour of its dot, and for a
 * rejected or warned launch the first problem or warning (from the first variant that has one), prefixed by the
 * state word; `note` is null otherwise (the auditor's reason is shown instead). */
export function launchState(launch: Pick<StudyLaunch, "status" | "variants">): { key: "rejected" | "warned" | "launched" | "other"; label: string; tone: Tone; note: string | null } {
  const variants = launch.variants;
  if ((launch.status && REJECTED.has(launch.status)) || (variants.length > 0 && variants.every((v) => v.status === "rejected"))) {
    const problem = variants.find((v) => v.problems.length)?.problems[0];
    return { key: "rejected", label: "rejected", tone: "danger", note: problem ? `rejected: ${problem}` : null };
  }
  if (variants.some((v) => v.status === "warned")) {
    const warning = variants.find((v) => v.warnings.length)?.warnings[0];
    return { key: "warned", label: "launched with a warning", tone: "notice", note: warning ? `warned: ${warning}` : null };
  }
  if (launch.status === "ran") return { key: "launched", label: "launched", tone: "ok", note: null };
  return { key: "other", label: launchLabel(launch.status), tone: "notice", note: null };
}

export type StudyTabKey = "writeup" | "claims" | "search" | "ledger" | "transcript" | "brief";

/** One tab of the study page (spec 17 §2.1). The list is data: a later feature inserts its tab with one entry. */
export interface StudyTabDef {
  key: StudyTabKey;
  label: (study: StudyDetail) => string;
  count?: (study: StudyDetail) => number | undefined;
  shown: (study: StudyDetail, share: boolean) => boolean;
}

/** The study page's tabs, in order; `?tab=` names them by `key`, and Claims is the default. */
export const STUDY_TABS: StudyTabDef[] = [
  { key: "writeup", label: (s) => (s.has_writeup || !s.reports ? "Write-up" : "Reports"), shown: (s) => s.has_writeup || s.reports > 0 || Boolean(s.warnings?.writeup) },
  { key: "claims", label: () => "Claims", count: (s) => s.claim_count ?? undefined, shown: () => true },
  { key: "search", label: () => "Search", count: (s) => s.experiments.length, shown: () => true },
  { key: "ledger", label: () => "Ledger", shown: () => true },
  { key: "transcript", label: () => "Transcript", shown: (_s, share) => !share },
  { key: "brief", label: () => "Brief", shown: () => true },
];

const VARIANT_TONES: Record<StudyVariant["status"], Tone> = { launched: "ok", warned: "notice", rejected: "danger", proposed: "neutral" };

export function variantTone(status: StudyVariant["status"]): Tone {
  return VARIANT_TONES[status];
}

/** The run page of a launched variant: the experiment's run, narrowed to its scenario when it is known. */
export function variantHref(launch: StudyLaunch, variant: StudyVariant): string | null {
  if (!launch.run) return null;
  const run = `/runs/${encodeURIComponent(launch.run.slug)}`;
  return variant.scenario ? `${run}?scenario=${encodeURIComponent(variant.scenario)}` : run;
}

/** Each `run_experiment` call's link in L2's transcript, to its run's Results tab. */
export function callLinks(launches: StudyLaunch[]): Map<string, { to: string; label: string }> {
  const links = new Map<string, { to: string; label: string }>();
  for (const launch of launches) {
    if (launch.call_id && launch.run) links.set(launch.call_id, { to: `/runs/${encodeURIComponent(launch.run.slug)}?tab=results`, label: `Open ${launch.experiment ?? "the run"}` });
  }
  return links;
}

export interface LedgerRow {
  label: string;
  value: number;
  /** A part of the spend (by kind or by experiment), shown under its total. */
  part: boolean;
}

/** The ledger as rows: the budget, what was spent and by what, the reserve and what is left. */
export function ledgerRows(ledger: StudyLedger): LedgerRow[] {
  const rows: LedgerRow[] = [];
  const add = (label: string, value: unknown, part = false) => {
    if (typeof value === "number" && Number.isFinite(value)) rows.push({ label, value, part });
  };
  add("Budget", ledger.budget_usd);
  add("Spent", ledger.spent_usd);
  const kinds: Record<string, string> = { experiments: "Experiments", l2: "L2's own calls" };
  for (const [kind, value] of Object.entries(ledger.by_kind ?? {})) add(kinds[kind] ?? kind, value, true);
  add("Reserve held back", ledger.reserve_usd);
  add("Remaining", ledger.remaining_usd);
  if (typeof ledger.run_budget_usd === "number") add("Run budget", ledger.run_budget_usd);
  return rows;
}

/** A study's experiments in launch order, with what each spent (from the ledger). A `by_experiment` that is not
 * an object of numbers (a list, say) gives none: its indexes are not experiment names. */
export function experimentSpend(ledger: StudyLedger): [string, number][] {
  const spend: unknown = ledger.by_experiment;
  if (typeof spend !== "object" || spend === null || Array.isArray(spend)) return [];
  return Object.entries(spend as Record<string, unknown>)
    .filter((e): e is [string, number] => typeof e[1] === "number")
    .sort(([a], [b]) => Number(a.slice(4)) - Number(b.slice(4)) || a.localeCompare(b));
}

export type RunGroup = { study: RunStudy | null; runs: RunSummary[] };

/** The runs list's rows: runs in their order, except that the runs of one study sit together under it, where
 * its first run is. Runs of no study are groups of one. */
export function groupByStudy(runs: RunSummary[]): RunGroup[] {
  const groups: RunGroup[] = [];
  const bySlug = new Map<string, RunGroup>();
  for (const run of runs) {
    const study = run.study ?? null;
    if (!study) {
      groups.push({ study: null, runs: [run] });
      continue;
    }
    const found = bySlug.get(study.slug);
    if (found) found.runs.push(run);
    else {
      const group = { study, runs: [run] };
      bySlug.set(study.slug, group);
      groups.push(group);
    }
  }
  return groups;
}

/** A study run's place in it: "audit" or its experiment. */
export function studyRole(study: RunStudy): string {
  return study.role === "audit" ? "audit run" : (study.experiment ?? "experiment");
}
