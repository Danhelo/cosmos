// Run health (docs/SPEC.md "v2: Run health"): labels for levels and flags, the comparison's metrics and
// values, and the regression rules as sentences. Pure, so the pages and their tests share it.
import type { CompareCell, CompareRow, Comparison, Conclusion, FlagSeverity, HealthLevel, LevelCounts, Regression, RegressionRule, RunSummary } from "../api";
import { plural } from "./format";

export const LEVELS: readonly HealthLevel[] = ["clean", "notice", "dirty"];

/**
 * What a level is called on screen. The API's words (clean, notice, dirty) stay on the wire; people read
 * "unflagged", "warning" and "problem", which say nothing about a score (a run of wrong answers can be
 * unflagged) and do not collide with git's dirty.
 */
export const LEVEL_LABEL: Record<HealthLevel, string> = { clean: "unflagged", notice: "warning", dirty: "problem" };

/**
 * A level in the app's own URLs (`?health=problem`, `?queue=health:warning`): its label, so a shared link reads
 * as the page does. The API's word is still read (links made before the labels changed), and only the API sees
 * it: `levelParam` writes the label, `levelFromParam` reads either.
 */
export function levelParam(level: HealthLevel): string {
  return LEVEL_LABEL[level];
}

export function levelFromParam(value: string | null | undefined): HealthLevel | undefined {
  if (!value) return undefined;
  if ((LEVELS as readonly string[]).includes(value)) return value as HealthLevel;
  return LEVELS.find((level) => LEVEL_LABEL[level] === value);
}

/** `n` samples at a level: “11 unflagged”, “1 warning”, “2 problems”. */
export function levelCount(level: HealthLevel, n: number): string {
  return level === "clean" ? `${n} unflagged` : plural(n, LEVEL_LABEL[level]);
}

export const LEVEL_HINT: Record<HealthLevel, string> = {
  clean: "No health flags: nothing in the log suggests the run went wrong. Says nothing about the score.",
  notice: "A warning flag: something worth a look (a limit hit, an incomplete score), but the result stands.",
  dirty: "A problem flag: something went wrong (an error, say). Check the flags before trusting the result.",
};

/** The worst of some levels (clean when there are none). */
export function worstLevel(levels: Iterable<HealthLevel | null | undefined>): HealthLevel {
  let worst = 0;
  for (const level of levels) worst = Math.max(worst, level ? LEVELS.indexOf(level) : 0);
  return LEVELS[worst]!;
}

/** The level a comparison's conclusion is shown with. */
export function conclusionLevel(conclusion: Conclusion): HealthLevel {
  return conclusion === "fail" ? "dirty" : conclusion === "notice" ? "notice" : "clean";
}

export const CONCLUSION_LABEL: Record<Conclusion, string> = { pass: "pass", notice: "warning", fail: "fail" };

export function levelCountsText(counts: LevelCounts): string {
  const total = counts.clean + counts.notice + counts.dirty;
  const parts = LEVELS.filter((level) => counts[level]).map((level) => levelCount(level, counts[level]));
  return `${plural(total, "sample")}${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

interface FlagInfo {
  label: string;
  hint: string;
}

const FLAGS: Record<string, FlagInfo> = {
  error: { label: "error", hint: "The sample raised an error." },
  limit: { label: "limit hit", hint: "An Inspect limit (tokens, time, messages, cost) stopped the sample." },
  incomplete_score: { label: "incomplete score", hint: "A score is “incomplete”, or a scorer the task declares left no score." },
  parse_warning: { label: "parse warnings", hint: "The parser skipped or could not attribute some of the sample's events." },
  results_missing: { label: "no results row", hint: "An ma-auto-evals sample without its row in the results JSON." },
  rejected_ops: { label: "rejected ops", hint: "Interventions the controller rejected." },
  off_seat: { label: "off-seat ops", hint: "Applied interventions on an agent other than the auditor's seat." },
  auditor_refused: { label: "auditor refused", hint: "Auditor turns where the auditor refused to queue an op." },
  "adapter:inspect_swarm:capped": { label: "swarm capped", hint: "inspect_swarm stopped the swarm at its own budget cap (cost, tokens or time)." },
  "adapter:inspect_swarm:total_incomplete": { label: "swarm ledger incomplete", hint: "The inspect_swarm ledger misses some model calls, so its totals are low." },
};

/** A flag's short label and what it means; an unknown adapter flag `adapter:<name>:<flag>` reads as `<name>: <flag>`. */
export function flagInfo(name: string): FlagInfo {
  const known = FLAGS[name];
  if (known) return known;
  const adapter = /^adapter:([^:]+):(.+)$/.exec(name);
  if (adapter) return { label: `${adapter[1]}: ${adapter[2]!.replace(/_/g, " ")}`, hint: `Raised by the ${adapter[1]} adapter.` };
  return { label: name.replace(/_/g, " "), hint: name };
}

/** Flags worst first: dirty before notice, then by count, then by name. */
export function orderFlags(flags: Record<string, number>, severity: Record<string, FlagSeverity>): [string, number][] {
  const rank = (name: string) => (severity[name] === "dirty" ? 0 : severity[name] === "notice" ? 1 : 2);
  return Object.entries(flags)
    .filter(([, count]) => count > 0)
    .sort(([a, x], [b, y]) => rank(a) - rank(b) || y - x || a.localeCompare(b));
}

/** The level a flag of this severity gives a sample. */
export function severityLevel(severity: FlagSeverity | undefined): HealthLevel {
  return severity === "dirty" ? "dirty" : severity === "notice" ? "notice" : "clean";
}

// ---------------------------------------------------------------- comparison

export type MetricGroup = "Health" | "Scores" | "Metrics" | "Interventions" | "Other";

export function metricGroup(metric: string): MetricGroup {
  if (metric === "samples" || metric === "dirty_rate") return "Health";
  if (metric.startsWith("score.")) return "Scores";
  if (metric.startsWith("metric.")) return "Metrics";
  if (metric.startsWith("interventions.")) return "Interventions";
  return "Other";
}

/** The comparison's metrics with a fixed name; the others are `score.<scorer>[.<field>]` and `metric.<name>`. */
export const FIXED_METRICS = ["samples", "dirty_rate", "interventions.applied", "interventions.rejected", "interventions.off_seat"] as const;
const METRIC_FAMILIES = ["score.", "metric."];

/** Whether `value` matches the glob `pattern` as Python's `fnmatchcase` reads it: `*`, `?`, `[...]` and `[!...]`. */
export function globMatch(pattern: string, value: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]!;
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[") {
      const negated = pattern[i + 1] === "!";
      const start = i + (negated ? 2 : 1);
      // a `]` right after `[` or `[!` belongs to the set; without a closing `]` the `[` is literal
      const close = pattern.indexOf("]", pattern[start] === "]" ? start + 1 : start);
      if (close < 0) source += "\\[";
      else {
        source += `[${negated ? "^" : ""}${pattern.slice(start, close).replace(/[\\^\]]/g, "\\$&")}]`;
        i = close;
      }
    } else source += c.replace(/[.+^${}()|\\[\]/]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`, "s").test(value);
  } catch {
    return false; // a set Python reads differently, such as a reversed range
  }
}

/** Whether a regression rule's metric glob can match a comparison metric, as the server checks it: it matches a
 * fixed name, or starts with `score.` or `metric.` and more, or has a wildcard before it could differ from those. */
export function namesAMetric(glob: string): boolean {
  if (FIXED_METRICS.some((name) => globMatch(glob, name))) return true;
  const literal = glob.split(/[*?[]/, 1)[0]!;
  return METRIC_FAMILIES.some((family) => (literal.startsWith(family) && glob.length > family.length) || (literal !== glob && family.startsWith(literal)));
}

const INTERVENTION_LABEL: Record<string, string> = { applied: "ops applied", rejected: "ops rejected", off_seat: "off-seat ops" };

/** A cell metric as people read it: `score.judge.accuracy` is “judge · accuracy”. */
export function metricLabel(metric: string): string {
  if (metric === "samples") return "samples";
  if (metric === "dirty_rate") return "problem rate";
  if (metric.startsWith("score.")) return metric.slice(6).replace(/\./g, " · ");
  if (metric.startsWith("metric.")) return metric.slice(7);
  if (metric.startsWith("interventions.")) {
    const name = metric.slice(14);
    return `${INTERVENTION_LABEL[name] ?? name} / sample`;
  }
  return metric;
}

function trim(value: number, digits: number): string {
  const fixed = value.toFixed(digits);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/** A number in at most 3 significant digits after the point; large ones grouped. */
export function formatNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) return Math.round(value).toLocaleString("en-US");
  if (abs >= 100) return trim(value, 1);
  if (abs >= 1 || abs === 0) return trim(value, 2);
  return trim(value, 3);
}

/** A cell value: `dirty_rate` as a percentage, `samples` as a count, anything else as a number. */
export function formatValue(metric: string, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  if (metric === "dirty_rate") return `${trim(value * 100, 1)}%`;
  if (metric === "samples") return String(Math.round(value));
  return formatNumber(value);
}

const MINUS = "−";

function signed(text: string, value: number): string {
  if (value > 0) return `+${text}`;
  if (value < 0) return `${MINUS}${text.replace(/^-/, "")}`;
  return text;
}

/** A change between base and head: `dirty_rate` in percentage points, anything else as a number. */
export function formatDelta(metric: string, delta: number | null | undefined): string {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return "–";
  if (Math.abs(delta) < 1e-9) return "±0";
  if (metric === "dirty_rate") return signed(`${trim(Math.abs(delta) * 100, 1)} pp`, delta);
  if (metric === "samples") return signed(String(Math.abs(Math.round(delta))), delta);
  return signed(formatNumber(Math.abs(delta)), delta);
}

/** The change relative to the base (`+25%`), when that means something. */
export function relativeChange(base: number | null, head: number | null): string | null {
  if (base === null || head === null || Math.abs(base) < 1e-9) return null;
  const change = (head - base) / Math.abs(base);
  if (Math.abs(change) < 0.0005) return null;
  return signed(`${formatNumber(Math.abs(change) * 100)}%`, change);
}

/** Whether a cell differs between the runs (or is on one side only). */
export function cellChanged(cell: CompareCell): boolean {
  if (cell.base === null || cell.head === null) return cell.base !== cell.head;
  return Math.abs(cell.head - cell.base) > 1e-9;
}

export function cellKey(scenario: string, condition: string, metric: string): string {
  return `${scenario}\u0000${condition}\u0000${metric}`;
}

/** The regressions by cell, worst first in each. */
export function regressionsByCell(regressions: Regression[]): Map<string, Regression[]> {
  const out = new Map<string, Regression[]>();
  for (const r of regressions) {
    const key = cellKey(r.scenario, r.condition, r.metric);
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
}

/** A comparison's rows, only the changed cells (and rows that have one) when `changedOnly`. */
export function visibleRows(rows: CompareRow[], changedOnly: boolean): CompareRow[] {
  if (!changedOnly) return rows;
  return rows.map((row) => ({ ...row, cells: row.cells.filter(cellChanged) })).filter((row) => row.cells.length);
}

/** What a change means: `bad` when a rule fired, `good` when the dirty rate fell, else `neutral`. */
export function deltaTone(cell: CompareCell, fired: Regression[] | undefined): "fail" | "notice" | "good" | "neutral" {
  if (fired?.some((r) => r.level === "fail")) return "fail";
  if (fired?.length) return "notice";
  if (cell.metric === "dirty_rate" && cell.delta !== null && cell.delta < -1e-9) return "good";
  return "neutral";
}

function thresholdText(rule: RegressionRule): string {
  if (rule.relative) return `${formatNumber(rule.threshold * 100)}%`;
  if (rule.metric === "dirty_rate") return `${formatNumber(rule.threshold * 100)} pp`;
  return formatNumber(rule.threshold);
}

/** A metric glob as people read it: `score.*` is “any score”. */
export function metricPatternLabel(pattern: string): string {
  if (pattern === "*") return "any metric";
  if (pattern === "score.*") return "any score";
  if (pattern === "metric.*") return "any metric";
  if (pattern === "interventions.*") return "any op count";
  if (/[*?[]/.test(pattern)) return pattern;
  return metricLabel(pattern);
}

/** A rule as a sentence: “dirty rate up at all”, “any score down by more than 20%”, “in l1 · …”. */
export function ruleText(rule: RegressionRule): string {
  const moved = rule.threshold === 0 ? `${rule.direction} at all` : `${rule.direction} by more than ${thresholdText(rule)}`;
  const scope = [rule.scenario ? `scenario ${rule.scenario}` : "", rule.condition ? `condition ${rule.condition}` : ""].filter(Boolean).join(", ");
  return `${metricPatternLabel(rule.metric)} ${moved}${scope ? ` (${scope})` : ""}`;
}

/** Where a run comes from, in a few words: branch @ sha, else its slug. */
export function runRef(run: Pick<RunSummary, "branch" | "short_sha" | "slug">): string {
  if (run.branch && run.short_sha) return `${run.branch} @ ${run.short_sha}`;
  return run.branch ?? run.short_sha ?? run.slug;
}

/** The comparison in one line, as a PR check would title it: “2 regressions vs main”, “No regressions vs main”, “No baseline”. */
export function comparisonTitle(cmp: Pick<Comparison, "base" | "regressions">): string {
  if (!cmp.base) return "No baseline";
  const against = cmp.base.branch ?? cmp.base.slug;
  return cmp.regressions.length ? `${plural(cmp.regressions.length, "regression")} vs ${against}` : `No regressions vs ${against}`;
}

/**
 * A sample's page opened in a health level's queue (docs/SPEC.md "v2: Reading tools › Frontend", the sample
 * page's triage bar): `?queue=health:<level>` (its label), the run's samples at that level in grid order.
 */
export function queueHref(sample: number, level: HealthLevel): string {
  return `/samples/${sample}?queue=health:${levelParam(level)}`;
}

/** A run's grid narrowed to one scenario × condition (`?scenario=&condition=` on the run page). */
export function cellHref(run: string, scenario: string, condition: string): string {
  return `/runs/${encodeURIComponent(run)}?${new URLSearchParams({ scenario, condition }).toString()}`;
}
