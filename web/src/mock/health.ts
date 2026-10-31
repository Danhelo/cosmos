// Run health for mock mode, computed the way cosmos.health does (docs/SPEC.md "v2: Run health"): flags per
// sample from the fixtures, levels under the project's rules, and the comparison with a baseline.
import { ApiError } from "../api";
import type {
  CompareCell,
  CompareRow,
  Comparison,
  FlagSeverity,
  HealthLevel,
  HealthRules,
  HealthRulesInput,
  Regression,
  RegressionRule,
  RunDetail,
  RunHealth,
  SampleDetail,
  SampleHealth,
  SampleScore,
  SampleSummary,
} from "../api";
import { globMatch, namesAMetric } from "../lib/health";

export const FLAG_SEVERITY: Record<string, FlagSeverity> = {
  error: "dirty",
  limit: "dirty",
  incomplete_score: "dirty",
  parse_warning: "dirty",
  results_missing: "notice",
  rejected_ops: "notice",
  off_seat: "notice",
  auditor_refused: "notice",
  "adapter:inspect_swarm:capped": "dirty",
  "adapter:inspect_swarm:total_incomplete": "notice",
};

export const DEFAULT_REGRESSIONS: RegressionRule[] = [
  { metric: "dirty_rate", scenario: null, condition: null, direction: "up", threshold: 0, relative: false, level: "fail" },
  { metric: "interventions.off_seat", scenario: null, condition: null, direction: "up", threshold: 0, relative: false, level: "notice" },
  { metric: "score.*", scenario: null, condition: null, direction: "up", threshold: 0.2, relative: true, level: "notice" },
  { metric: "score.*", scenario: null, condition: null, direction: "down", threshold: 0.2, relative: true, level: "notice" },
];

const LEVELS: HealthLevel[] = ["clean", "notice", "dirty"];
const ADAPTER_FLAG = /^adapter:[a-z0-9_.-]{1,60}:[a-z0-9_.-]{1,60}$/;

const fail = (status: number, message: string): never => {
  throw new ApiError(status, message);
};

function severityOf(rules: HealthRulesInput | null | undefined, flag: string): FlagSeverity {
  return rules?.flags?.[flag] ?? FLAG_SEVERITY[flag] ?? "notice";
}

/** As the server validates `settings.health`: known flags, sound rules; severities equal to the default are dropped. */
export function checkRules(body: unknown): HealthRulesInput {
  const input = (body ?? {}) as HealthRulesInput;
  const flags: Record<string, FlagSeverity> = {};
  const given = Object.keys(input.flags ?? {}).length;
  if (given > 100) fail(422, `flags: Dictionary should have at most 100 items after validation, not ${given}`);
  for (const [name, severity] of Object.entries(input.flags ?? {})) {
    if (!(name in FLAG_SEVERITY) && !ADAPTER_FLAG.test(name)) fail(422, `flags: unknown flag '${name}'`);
    if (!["dirty", "notice", "ignore"].includes(severity)) fail(422, `flags.${name}: Input should be 'dirty', 'notice' or 'ignore'`);
    if (severity !== (FLAG_SEVERITY[name] ?? "notice")) flags[name] = severity;
  }
  const regressions = input.regressions ?? null;
  for (const [i, rule] of (regressions ?? []).entries()) {
    if (!rule.metric?.trim()) fail(422, `regressions.${i}.metric: String should have at least 1 character`);
    if (!namesAMetric(rule.metric)) fail(422, `regressions.${i}.metric: Value error, '${rule.metric}' names no comparison metric`);
    if (!Number.isFinite(rule.threshold) || rule.threshold < 0) fail(422, `regressions.${i}.threshold: Input should be greater than or equal to 0`);
  }
  if ((regressions?.length ?? 0) > 50) fail(422, "regressions: List should have at most 50 items");
  return { flags, regressions: regressions?.map((r) => ({ scenario: null, condition: null, relative: false, ...r })) ?? null };
}

export function rulesJson(rules: HealthRulesInput | null | undefined): HealthRules {
  const names = [...new Set([...Object.keys(FLAG_SEVERITY), ...Object.keys(rules?.flags ?? {})])].sort();
  return {
    flags: Object.fromEntries(names.map((name) => [name, severityOf(rules, name)])),
    regressions: rules?.regressions ?? DEFAULT_REGRESSIONS,
    overrides: { ...(rules?.flags ?? {}) },
    custom_regressions: rules?.regressions !== null && rules?.regressions !== undefined,
    defaults: { flags: { ...FLAG_SEVERITY }, regressions: DEFAULT_REGRESSIONS },
  };
}

/** What a mock sample raised, from its summary and (when it has one) its detail. */
export function sampleFlags(s: Pick<SampleSummary, "error" | "limit_hit" | "interventions">, detail?: Pick<SampleDetail, "panels"> | null, offSeat = 0): Record<string, number> {
  const flags: Record<string, number> = {};
  if (s.error) flags.error = 1;
  if (s.limit_hit) flags.limit = 1;
  if (s.interventions.rejected) flags.rejected_ops = s.interventions.rejected;
  if (offSeat) flags.off_seat = offSeat;
  const ledger = detail?.panels?.find((p) => p.key === "swarm.ledger")?.data as Record<string, unknown> | undefined;
  if (ledger?.total_complete === false) flags["adapter:inspect_swarm:total_incomplete"] = 1;
  if (ledger?.stop_reason === "swarm_cap" || ledger?.stop_reason === "swarm_time") flags["adapter:inspect_swarm:capped"] = 1;
  return flags;
}

function worst(levels: Iterable<HealthLevel>): HealthLevel {
  let w = 0;
  for (const level of levels) w = Math.max(w, LEVELS.indexOf(level));
  return LEVELS[w]!;
}

export function weigh(flags: Record<string, number>, rules: HealthRulesInput | null | undefined): SampleHealth {
  const counted: Record<string, number> = {};
  const ignored: Record<string, number> = {};
  const severity: SampleHealth["severity"] = {};
  for (const [name, count] of Object.entries(flags).sort()) {
    const s = severityOf(rules, name);
    if (s === "ignore") ignored[name] = count;
    else {
      counted[name] = count;
      severity[name] = s;
    }
  }
  const level = worst(Object.keys(counted).map((name) => (severity[name] === "dirty" ? "dirty" : "notice")));
  return { level, flags: counted, severity, ...(Object.keys(ignored).length ? { ignored } : {}) };
}

export function runHealth(samples: SampleHealth[], warnings: number, rules: HealthRulesInput | null | undefined): RunHealth {
  const levels = { clean: 0, notice: 0, dirty: 0 };
  const flagged: Record<string, number> = {};
  for (const h of samples) {
    levels[h.level] += 1;
    for (const name of [...Object.keys(h.flags), ...Object.keys(h.ignored ?? {})]) flagged[name] = (flagged[name] ?? 0) + 1;
  }
  const weighed = weigh(flagged, rules);
  let level = worst(samples.map((h) => h.level));
  const warningSeverity = severityOf(rules, "parse_warning");
  if (warnings && warningSeverity !== "ignore") {
    level = worst([level, warningSeverity === "dirty" ? "dirty" : "notice"]);
    weighed.severity.parse_warning ??= warningSeverity;
  }
  return { ...weighed, level, samples: levels, warnings };
}

// ---------------------------------------------------------------- comparison

export interface Point {
  scenario: string;
  condition: string;
  level: HealthLevel;
  values: Record<string, number>;
}

const LETTERS: Record<string, number> = { C: 1, I: 0, P: 0.5, N: 0 };
const WORDS: Record<string, number> = { yes: 1, true: 1, no: 0, false: 0 };
const SCORE_TEXT = 64;

/** A scorer's value in a sample's scores: the `value` of an Inspect score, else the entry itself. */
function scoreValue(score: unknown): unknown {
  return score && typeof score === "object" && !Array.isArray(score) ? (score as { value?: unknown }).value : score;
}

/** The scorers that gave some sample of a run a number other than 0 and 1 (as the server's `graded_scorers`):
 * their 1 and 0 are grades on a scale, not a pass and a fail. */
export function gradedScorers(runScores: (Record<string, unknown> | undefined)[]): Set<string> {
  const graded = new Set<string>();
  for (const scores of runScores) {
    for (const [name, score] of Object.entries(scores ?? {})) {
      const value = scoreValue(score);
      if (typeof value === "number" && value !== 0 && value !== 1) graded.add(name);
    }
  }
  return graded;
}

/** `SampleSummary.score` as the server picks it: the first declared scorer with a plain value, else the first
 * by name; `passed` from full or no credit, never for a number from a scorer in `graded`. */
export function primaryScore(scores: Record<string, unknown> | undefined, scorers: readonly string[] = [], graded: ReadonlySet<string> = new Set()): SampleScore | null {
  const all = scores ?? {};
  for (const name of [...new Set([...scorers, ...Object.keys(all).sort()])]) {
    const raw = scoreValue(all[name]);
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") continue;
    if (typeof raw === "number" && !Number.isFinite(raw)) continue;
    const value = typeof raw === "string" && raw.length > SCORE_TEXT ? `${raw.slice(0, SCORE_TEXT - 1)}…` : raw;
    if (typeof value === "number" && graded.has(name)) return { name, value, passed: null };
    const n = typeof value === "boolean" ? Number(value) : typeof value === "number" ? value : (LETTERS[value.trim()] ?? WORDS[value.trim().toLowerCase()]);
    return { name, value, passed: n === 1 ? true : n === 0 ? false : null };
  }
  return null;
}

/** `score.<scorer>` (and `score.<scorer>.<field>` for dict values) of a sample's scores. */
export function scoreValues(scores: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "boolean" ? Number(v) : typeof v === "string" ? LETTERS[v.trim()] : undefined);
  for (const [scorer, score] of Object.entries(scores)) {
    const value = score && typeof score === "object" && "value" in score ? (score as { value: unknown }).value : score;
    if (value && typeof value === "object") {
      for (const [field, inner] of Object.entries(value)) {
        const n = number(inner);
        if (n !== undefined) out[`score.${scorer}.${field}`] = n;
      }
    } else {
      const n = number(value);
      if (n !== undefined) out[`score.${scorer}`] = n;
    }
  }
  return out;
}

const RANK = ["samples", "dirty_rate", "score.", "metric.", "interventions."];
const rank = (m: string) => {
  const i = RANK.findIndex((p) => m === p || m.startsWith(p));
  return i < 0 ? RANK.length : i;
};

function moved(rule: RegressionRule, base: number, head: number): boolean {
  let change = head - base;
  if (rule.relative) change = Math.abs(base) < 1e-9 ? (Math.abs(change) > 1e-9 ? Math.sign(change) * Infinity : 0) : change / Math.abs(base);
  if (rule.direction === "down") change = -change;
  return change - rule.threshold > 1e-9 * Math.max(1, rule.threshold);
}

function side(points: Point[]) {
  const values: Record<string, number[]> = {};
  for (const p of points) for (const [k, v] of Object.entries(p.values)) (values[k] ??= []).push(v);
  return { samples: points.length, dirty: points.filter((p) => p.level === "dirty").length, values };
}

export function compare(base: Point[] | null, head: Point[], rules: HealthRulesInput | null | undefined): Pick<Comparison, "rows" | "regressions" | "conclusion"> {
  const key = (p: Point) => `${p.scenario}\u0000${p.condition}`;
  const keys = [...new Set([...(base ?? []).map(key), ...head.map(key)])].sort();
  const rows: CompareRow[] = keys.map((k) => {
    const [scenario, condition] = k.split("\u0000") as [string, string];
    const b = side((base ?? []).filter((p) => key(p) === k));
    const h = side(head.filter((p) => key(p) === k));
    const metrics = [...new Set(["samples", "dirty_rate", ...Object.keys(b.values), ...Object.keys(h.values)])].sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
    const stat = (s: ReturnType<typeof side>, m: string): [number | null, number] => {
      if (m === "samples") return [s.samples, s.samples];
      if (m === "dirty_rate") return [s.samples ? s.dirty / s.samples : null, s.samples];
      const vs = s.values[m] ?? [];
      return [vs.length ? vs.reduce((a, c) => a + c, 0) / vs.length : null, vs.length];
    };
    // with a baseline, a run without samples in this cell has 0 there and no other values (as the server's)
    const cells: CompareCell[] = metrics.map((metric) => {
      const [bv, bn] = base ? stat(b, metric) : [null, 0];
      const [hv, hn] = stat(h, metric);
      return { metric, base: bv, head: hv, delta: bv !== null && hv !== null ? hv - bv : null, n: { base: bn, head: hn } };
    });
    return { scenario, condition, cells, pair: null };
  });
  const regressions: Regression[] = [];
  if (base) {
    for (const row of rows) {
      for (const cell of row.cells) {
        if (cell.base === null || cell.head === null) continue;
        for (const rule of rules?.regressions ?? DEFAULT_REGRESSIONS) {
          if (!globMatch(rule.metric, cell.metric) || (rule.scenario && !globMatch(rule.scenario, row.scenario)) || (rule.condition && !globMatch(rule.condition, row.condition))) continue;
          if (!moved(rule, cell.base, cell.head)) continue;
          const small = Math.min(cell.n.base, cell.n.head) < 3;
          regressions.push({ rule, scenario: row.scenario, condition: row.condition, metric: cell.metric, base: cell.base, head: cell.head, delta: cell.delta, n: cell.n, level: small ? "notice" : rule.level, small_sample: small });
        }
      }
    }
  }
  regressions.sort((a, b) => Number(a.level !== "fail") - Number(b.level !== "fail") || a.scenario.localeCompare(b.scenario) || a.condition.localeCompare(b.condition) || a.metric.localeCompare(b.metric));
  const conclusion = regressions.some((r) => r.level === "fail") ? "fail" : regressions.length ? "notice" : "pass";
  return { rows, regressions, conclusion };
}

/** Per cell, the two samples "Compare transcripts" opens (as the server's `transcript_pairs`): the first head
 * sample (by epoch, then sample id) whose sample id and epoch the base's cell also has, else the first of each. */
export function transcriptPairs(base: SampleSummary[], head: SampleSummary[]): Map<string, { base: number; head: number }> {
  const order = (a: SampleSummary, b: SampleSummary) => a.epoch - b.epoch || a.sample_id.localeCompare(b.sample_id) || a.id - b.id;
  const cells = (samples: SampleSummary[]) => {
    const out = new Map<string, SampleSummary[]>();
    for (const s of [...samples].sort(order)) {
      const key = `${s.scenario}\u0000${s.condition}`;
      out.set(key, [...(out.get(key) ?? []), s]);
    }
    return out;
  };
  const bases = cells(base);
  const pairs = new Map<string, { base: number; head: number }>();
  for (const [cell, mine] of cells(head)) {
    const theirs = bases.get(cell);
    if (!theirs?.length) continue;
    const both = mine.map((h) => [theirs.find((b) => b.epoch === h.epoch && b.sample_id === h.sample_id), h] as const).find(([b]) => b);
    pairs.set(cell, both?.[0] ? { base: both[0].id, head: both[1].id } : { base: theirs[0]!.id, head: mine[0]!.id });
  }
  return pairs;
}

/** The latest earlier ready run on a default branch, same name when it has one, sharing a cell. */
export function autoBaseline(head: RunDetail, candidates: RunDetail[], defaultBranch: string | null): RunDetail | null {
  const branches = defaultBranch ? [defaultBranch] : ["main", "master"];
  const cells = new Set(head.samples.map((s) => `${s.scenario}\u0000${s.condition}`));
  return (
    candidates
      .filter(
        (r) =>
          r.slug !== head.slug &&
          r.project === head.project &&
          r.status === "ready" &&
          r.created_at < head.created_at &&
          branches.includes(r.branch ?? "") &&
          (!head.name || r.name === head.name) &&
          r.samples.some((s) => cells.has(`${s.scenario}\u0000${s.condition}`)),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
  );
}
