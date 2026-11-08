import { describe, expect, it } from "vitest";
import type { RunSummary, StudyLaunch } from "../api";
import { callLinks, experimentSpend, groupByStudy, launchLabel, launchTone, ledgerRows, spendLine, studyRole, usd, variantHref, variantTone } from "./studies";

const run = (slug: string, study: RunSummary["study"] = null) => ({ slug, study }) as RunSummary;
const S = { slug: "st", name: "audit", role: "experiment" as const, experiment: "exp-1" };

describe("studies", () => {
  it("prints dollars as the ledger counts them", () => {
    expect(usd(0.0732)).toBe("$0.0732");
    expect(usd(1)).toBe("$1.00");
    expect(usd(41.2)).toBe("$41.20");
    expect(usd(null)).toBe("–");
    expect(usd(Number.NaN)).toBe("–");
    expect(spendLine(0.0732, 1)).toBe("$0.0732 of $1.00");
    expect(spendLine(0.5, null)).toBe("$0.5000 spent");
    expect(spendLine(null, null)).toBeNull();
  });

  it("names launches and variants by their status", () => {
    expect([launchTone("ran"), launchTone("rejected"), launchTone("refused"), launchTone(null), launchTone("odd")]).toEqual(["ok", "danger", "notice", "neutral", "neutral"]);
    expect(launchLabel("needs_confirmation")).toBe("needs confirmation");
    expect(launchLabel(null)).toBe("unknown");
    expect([variantTone("launched"), variantTone("warned"), variantTone("rejected"), variantTone("proposed")]).toEqual(["ok", "notice", "danger", "neutral"]);
  });

  it("links variants and run_experiment calls to their runs", () => {
    const launch: StudyLaunch = { seq: 2, call_id: "c1", experiment: "exp-1", status: "ran", run: { slug: "r 1", name: null, status: "ready" }, spend: 0.04, reason: null, launch_reason: null, variants: [] };
    const variant = { id: "V1", status: "launched" as const, rationale: null, problems: [], warnings: [], epochs_done: 2, scenario: "mfa_rumor--V1" };
    expect(variantHref(launch, variant)).toBe("/runs/r%201?scenario=mfa_rumor--V1");
    expect(variantHref(launch, { ...variant, scenario: null })).toBe("/runs/r%201");
    expect(variantHref({ ...launch, run: null }, variant)).toBeNull();
    expect([...callLinks([launch, { ...launch, call_id: "c2", run: null }, { ...launch, call_id: null }])]).toEqual([["c1", { to: "/runs/r%201?tab=results", label: "Open exp-1" }]]);
  });

  it("reads the ledger into rows", () => {
    const ledger = { budget_usd: 1, spent_usd: 0.07, by_kind: { experiments: 0.06, l2: 0.01 }, reserve_usd: 0.1, remaining_usd: 0.93, run_budget_usd: null, by_experiment: { "exp-10": 0.01, "exp-2": 0.02, "exp-1": 0.04 } };
    expect(ledgerRows(ledger).map((r) => [r.label, r.value, r.part])).toEqual([
      ["Budget", 1, false],
      ["Spent", 0.07, false],
      ["Experiments", 0.06, true],
      ["L2's own calls", 0.01, true],
      ["Reserve held back", 0.1, false],
      ["Remaining", 0.93, false],
    ]);
    expect(ledgerRows({ spent_usd: "x" as unknown as number })).toEqual([]);
    expect(experimentSpend(ledger).map(([name]) => name)).toEqual(["exp-1", "exp-2", "exp-10"]);
    // a malformed ledger's list is not read as experiments named "0", "1"
    expect(experimentSpend({ by_experiment: [0.04, 0.02] as unknown as Record<string, number> })).toEqual([]);
  });

  it("groups a study's runs where its first run is", () => {
    const audit = { ...S, role: "audit" as const, experiment: null };
    const groups = groupByStudy([run("a"), run("e2", { ...S, experiment: "exp-2" }), run("b"), run("e1", S), run("x", audit), run("o", { ...S, slug: "other" })]);
    expect(groups.map((g) => [g.study?.slug ?? null, g.runs.map((r) => r.slug)])).toEqual([
      [null, ["a"]],
      ["st", ["e2", "e1", "x"]],
      [null, ["b"]],
      ["other", ["o"]],
    ]);
    expect(studyRole(audit)).toBe("audit run");
    expect(studyRole(S)).toBe("exp-1");
  });
});
