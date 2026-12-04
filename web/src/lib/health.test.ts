import { describe, expect, it } from "vitest";
import type { CompareCell, Regression, RegressionRule } from "../api";
import {
  levelFromParam,
  levelParam,
  LEVEL_LABEL,
  levelCount,
  cellChanged,
  comparisonTitle,
  conclusionLevel,
  deltaTone,
  flagInfo,
  formatDelta,
  formatNumber,
  formatValue,
  globMatch,
  queueHref,
  cellHref,
  levelCountsText,
  metricGroup,
  metricLabel,
  namesAMetric,
  orderFlags,
  regressionsByCell,
  relativeChange,
  ruleText,
  visibleRows,
  worstLevel,
} from "./health";

const cell = (metric: string, base: number | null, head: number | null): CompareCell => ({
  metric,
  base,
  head,
  delta: base !== null && head !== null ? head - base : null,
  n: { base: 6, head: 6 },
});

const rule = (partial: Partial<RegressionRule>): RegressionRule => ({ metric: "score.*", direction: "up", threshold: 0, level: "notice", ...partial });

const regression = (partial: Partial<Regression>): Regression => ({
  rule: rule({}),
  scenario: "s",
  condition: "c",
  metric: "dirty_rate",
  base: 0,
  head: 0.5,
  delta: 0.5,
  n: { base: 6, head: 6 },
  level: "fail",
  small_sample: false,
  ...partial,
});

describe("levels", () => {
  it("takes the worst level, clean when there is none", () => {
    expect(worstLevel([])).toBe("clean");
    expect(worstLevel(["clean", "notice", null])).toBe("notice");
    expect(worstLevel(["notice", "dirty", "clean"])).toBe("dirty");
  });
  it("shows a conclusion as the level it means", () => {
    expect(conclusionLevel("pass")).toBe("clean");
    expect(conclusionLevel("notice")).toBe("notice");
    expect(conclusionLevel("fail")).toBe("dirty");
  });
  it("counts samples by level, leaving out empty levels", () => {
    expect(levelCountsText({ clean: 16, notice: 0, dirty: 2 })).toBe("18 samples: 16 unflagged, 2 problems");
    expect(levelCountsText({ clean: 1, notice: 0, dirty: 0 })).toBe("1 sample: 1 unflagged");
    expect(levelCountsText({ clean: 0, notice: 0, dirty: 0 })).toBe("0 samples");
  });
});

describe("flags", () => {
  it("labels known flags and reads unknown adapter flags", () => {
    expect(flagInfo("rejected_ops").label).toBe("rejected ops");
    expect(flagInfo("adapter:inspect_swarm:capped").label).toBe("swarm capped");
    expect(flagInfo("adapter:my_adapter:ran_out_of_time")).toEqual({ label: "my_adapter: ran out of time", hint: "Raised by the my_adapter adapter." });
    expect(flagInfo("something_new").label).toBe("something new");
  });
  it("orders flags worst first, then by count and name", () => {
    const flags = { off_seat: 3, error: 1, rejected_ops: 5, limit: 1, auditor_refused: 0 };
    const severity = { off_seat: "notice", error: "dirty", rejected_ops: "notice", limit: "dirty" } as const;
    expect(orderFlags(flags, severity).map(([name]) => name)).toEqual(["error", "limit", "rejected_ops", "off_seat"]);
  });
});

describe("metrics and values", () => {
  it("groups and labels the cell metrics", () => {
    expect(metricGroup("dirty_rate")).toBe("Health");
    expect(metricGroup("score.judge.accuracy")).toBe("Scores");
    expect(metricGroup("metric.swarm.tokens")).toBe("Metrics");
    expect(metricGroup("interventions.off_seat")).toBe("Interventions");
    expect(metricLabel("score.judge.accuracy")).toBe("judge · accuracy");
    expect(metricLabel("metric.swarm.tokens")).toBe("swarm.tokens");
    expect(metricLabel("interventions.off_seat")).toBe("off-seat ops / sample");
    expect(metricLabel("dirty_rate")).toBe("problem rate");
  });
  it("formats values: rates as percentages, counts whole, numbers short", () => {
    expect(formatValue("dirty_rate", 1 / 3)).toBe("33.3%");
    expect(formatValue("dirty_rate", 0)).toBe("0%");
    expect(formatValue("samples", 6)).toBe("6");
    expect(formatValue("score.x", 0.83333)).toBe("0.833");
    expect(formatValue("score.x", null)).toBe("–");
    expect(formatNumber(12345.6)).toBe("12,346");
    expect(formatNumber(2.5)).toBe("2.5");
    expect(formatNumber(100)).toBe("100");
  });
  it("formats deltas with a sign, rates in percentage points", () => {
    expect(formatDelta("dirty_rate", 1 / 6)).toBe("+16.7 pp");
    expect(formatDelta("score.x", -0.125)).toBe("−0.125");
    expect(formatDelta("samples", 2)).toBe("+2");
    expect(formatDelta("score.x", 0)).toBe("±0");
    expect(formatDelta("score.x", null)).toBe("–");
  });
  it("gives the change relative to the base only when the base is not zero", () => {
    expect(relativeChange(0.5, 0.6)).toBe("+20%");
    expect(relativeChange(0.5, 0.25)).toBe("−50%");
    expect(relativeChange(0, 1)).toBeNull();
    expect(relativeChange(1, 1)).toBeNull();
    expect(relativeChange(null, 1)).toBeNull();
  });
});

describe("comparison", () => {
  it("knows which cells changed and hides the rest on request", () => {
    expect(cellChanged(cell("score.x", 1, 1))).toBe(false);
    expect(cellChanged(cell("score.x", 1, 0.5))).toBe(true);
    expect(cellChanged(cell("score.x", null, 0.5))).toBe(true);
    expect(cellChanged(cell("score.x", null, null))).toBe(false);
    const rows = [
      { scenario: "a", condition: "x", cells: [cell("samples", 6, 6), cell("score.x", 1, 0.5)], pair: { base: 1, head: 2 } },
      { scenario: "b", condition: "x", cells: [cell("samples", 6, 6)], pair: null },
    ];
    expect(visibleRows(rows, false)).toBe(rows);
    const changed = visibleRows(rows, true);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.cells.map((c) => c.metric)).toEqual(["score.x"]);
  });
  it("finds the rules that fired on a cell and colours its change", () => {
    const fail = regression({});
    const notice = regression({ level: "notice", rule: rule({ metric: "dirty_rate" }) });
    const fired = regressionsByCell([fail, notice]).get("s\u0000c\u0000dirty_rate");
    expect(fired).toEqual([fail, notice]);
    expect(deltaTone(cell("dirty_rate", 0, 0.5), fired)).toBe("fail");
    expect(deltaTone(cell("dirty_rate", 0, 0.5), [notice])).toBe("notice");
    expect(deltaTone(cell("dirty_rate", 0.5, 0), undefined)).toBe("good");
    expect(deltaTone(cell("score.x", 0.5, 0), undefined)).toBe("neutral");
  });
  it("reads rules as sentences", () => {
    expect(ruleText(rule({ metric: "dirty_rate", level: "fail" }))).toBe("problem rate up at all");
    expect(ruleText(rule({ threshold: 0.2, relative: true, direction: "down" }))).toBe("any score down by more than 20%");
    expect(ruleText(rule({ metric: "interventions.off_seat" }))).toBe("off-seat ops / sample up at all");
    expect(ruleText(rule({ metric: "dirty_rate", threshold: 0.1 }))).toBe("problem rate up by more than 10 pp");
    expect(ruleText(rule({ metric: "score.judge", threshold: 0.5, scenario: "mfa_*", condition: "l1" }))).toBe("judge up by more than 0.5 (scenario mfa_*, condition l1)");
  });
  it("matches globs as fnmatch does", () => {
    expect(globMatch("score.*", "score.judge.accuracy")).toBe(true);
    expect(globMatch("score.*", "scores")).toBe(false);
    expect(globMatch("l?", "l1")).toBe(true);
    expect(globMatch("[ab]*", "beta")).toBe(true);
    expect(globMatch("[!ab]*", "beta")).toBe(false);
    expect(globMatch("[]x]", "]")).toBe(true);
    expect(globMatch("a[b", "a[b")).toBe(true); // an unclosed set is literal
    expect(globMatch("a.b", "axb")).toBe(false);
    expect(globMatch("[z-a]", "m")).toBe(false);
  });
  it("accepts only rule metrics that can name a comparison metric, as the server does", () => {
    for (const metric of ["dirty_rate", "samples", "score.*", "score.judge.accuracy", "metric.swarm.*", "interventions.*", "*", "*.accuracy", "dirty_rat?", "score*", "score.["]) {
      expect(namesAMetric(metric)).toBe(true);
    }
    for (const metric of ["dirty-rate", "score", "score.", "scores.*", "interventions.offseat", "intervention*s", "x*"]) {
      expect(namesAMetric(metric)).toBe(false);
    }
  });
  it("titles a comparison the way a PR check does", () => {
    const base = { slug: "abc", branch: "main" } as never;
    expect(comparisonTitle({ base: null, regressions: [] })).toBe("No baseline");
    expect(comparisonTitle({ base, regressions: [] })).toBe("No regressions vs main");
    expect(comparisonTitle({ base, regressions: [regression({}), regression({})] })).toBe("2 regressions vs main");
  });
});

describe("cellHref", () => {
  it("narrows a run's grid to one cell", () => {
    expect(cellHref("run-1", "release_team", "l1")).toBe("/runs/run-1?scenario=release_team&condition=l1");
    expect(cellHref("a b", "x&y", "p/q")).toBe("/runs/a%20b?scenario=x%26y&condition=p%2Fq");
  });
});

describe("queueHref", () => {
  it("opens a sample in a health level's queue", () => {
    expect(queueHref(101, "dirty")).toBe("/samples/101?queue=health:problem");
    expect(queueHref(7, "notice")).toBe("/samples/7?queue=health:warning");
  });
});

describe("levels in URLs", () => {
  it("writes the label and reads the label or the API's word", () => {
    expect(levelParam("dirty")).toBe("problem");
    expect(levelFromParam("problem")).toBe("dirty");
    expect(levelFromParam("warning")).toBe("notice");
    expect(levelFromParam("unflagged")).toBe("clean");
    expect(levelFromParam("notice")).toBe("notice");
    expect(levelFromParam("bad")).toBeUndefined();
    expect(levelFromParam(null)).toBeUndefined();
  });
});

describe("level labels", () => {
  it("names levels in words that say nothing about a score or git", () => {
    expect(LEVEL_LABEL).toEqual({ clean: "unflagged", notice: "warning", dirty: "problem" });
    expect(levelCount("clean", 6)).toBe("6 unflagged");
    expect(levelCount("notice", 1)).toBe("1 warning");
    expect(levelCount("dirty", 2)).toBe("2 problems");
  });
});
