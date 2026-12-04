import { describe, expect, it } from "vitest";
import type { JudgeAuditSummary } from "../api";
import { judgeAudits } from "../mock/judgeAudits";
import { agreement, auditFor, auditLine, cohenKappa, formatKappa, itemReady, shortCells } from "./judgeAudits";

const Y = true;
const N = false;

describe("cohenKappa", () => {
  it("matches the hand-computed values (tests/test_judge_audits.py)", () => {
    expect(cohenKappa([...Array(4).fill([Y, Y]), [Y, N], ...Array(4).fill([N, N]), [N, Y]])).toBeCloseTo(0.6);
    expect(cohenKappa([...Array(3).fill([Y, Y]), ...Array(3).fill([Y, N]), ...Array(4).fill([N, N])])).toBeCloseTo(0.24 / 0.54);
    expect(cohenKappa([[Y, Y], [Y, Y], [N, N]])).toBeCloseTo(1);
  });
  it("is undefined (shown as –) for no labels or constant labels", () => {
    expect(cohenKappa([])).toBeNull();
    expect(cohenKappa([[Y, Y], [Y, Y]])).toBeNull();
    expect(cohenKappa([[Y, Y], [Y, N]])).toBeNull();
    expect(formatKappa(null)).toBe("–");
    expect(formatKappa(0.8123)).toBe("0.81");
  });
});

describe("the audit line", () => {
  it("says not audited until there are yes or no labels, then audited n · agree x% · κ y", () => {
    expect(auditLine({ n: 0, agree: 0, kappa: null })).toBe("not audited");
    expect(auditLine({ n: 24, agree: 21, kappa: 0.8123 })).toBe("audited 24 · agree 88% · κ 0.81");
    expect(auditLine({ n: 5, agree: 5, kappa: null })).toBe("audited 5 · agree 100% · κ –");
  });
  it("never says validated or disputed", () => {
    for (const r of [{ n: 30, agree: 30, kappa: 1 }, { n: 30, agree: 0, kappa: -1 }]) expect(auditLine(r)).not.toMatch(/validated|disputed/i);
  });
  it("names the newest audit with labels of the same measure and count rule", () => {
    const base = { scorer: "post_judge", question: "?", created_at: "", total: 12, labelled: 0 };
    const results = (n: number) => agreement(Array.from({ length: n }, (_, i) => ({ position: i + 1, user: "u", label: "yes" as const, judge: true })));
    const audits: JudgeAuditSummary[] = [
      { ...base, id: 3, field: "outcome.uses", count_as: ">0", results: results(0) },
      { ...base, id: 2, field: "outcome.uses", count_as: ">=2", results: results(4) },
      { ...base, id: 1, field: "outcome.uses", count_as: ">0", results: results(4) },
    ];
    expect(auditFor(audits, "outcome.uses", ">0")?.id).toBe(1);
    expect(auditFor(audits, "post_judge", ">0")).toBeNull();
  });
});

describe("agreement", () => {
  it("counts errors by direction and hides the items the caller has not labelled", () => {
    const labels = [
      { position: 1, user: "a", label: "yes" as const, judge: true },
      { position: 2, user: "a", label: "no" as const, judge: true },
      { position: 3, user: "a", label: "yes" as const, judge: false },
      { position: 3, user: "b", label: "yes" as const, judge: false },
      { position: 4, user: "a", label: "cant_tell" as const, judge: false },
    ];
    const out = agreement(labels, new Set([1, 3]));
    expect([out.n, out.agree, out.cant_tell, out.people, out.small_n]).toEqual([4, 1, 1, 2, true]);
    expect(out.flagged).toEqual({ count: 1, items: 1, positions: [] });
    expect(out.missed).toEqual({ count: 2, items: 1, positions: [3] });
    expect(out.reviewers).toEqual({ agree: 1, items: 1 });
  });
  it("names the cells with fewer samples than asked", () => {
    const results = { rows: [{ value: "a", label: "A" }], cols: [{ value: null, label: "all" }], cols_by: null, cells: [{ row: "a", col: null, target: "bob", k: 1, n: 3, incomplete: 0, sample_ids: [] }] };
    expect(shortCells(results, 6)).toEqual([{ name: "bob, A", n: 3 }]);
    expect(shortCells(results, 3)).toEqual([]);
  });
});

describe("the mock audit", () => {
  it("has 12 items, labelled before by three people, and never names the cell before the reveal", () => {
    const listed = judgeAudits.list("l2gr1d4m", "ada-park").items;
    expect(listed).toHaveLength(1);
    const audit = judgeAudits.get(String(listed[0]!.id), "ada-park");
    expect(audit.total).toBe(12);
    expect(audit.results.people).toBe(3);
    expect(audit.labelled).toBe(4);
    expect(judgeAudits.reveal(String(audit.id), "ada-park").items.map((i) => i.position)).toEqual([1, 2, 3, 4]);
    expect([audit.results.n, audit.results.small_n]).toEqual([19, true]);
    const next = judgeAudits.next(String(audit.id), "ada-park", null);
    const item = judgeAudits.item(String(audit.id), String(next.item!.position), "ada-park");
    const text = JSON.stringify([next, item]);
    for (const word of ["board_workaround", "m1-", "m2-", "openrouter", "outcome.uses", "post_judge", "scripted"]) expect(text).not.toContain(word);
    expect(item.sample.scores).toEqual({});
    expect(item.sample.id).toBe(next.item!.position);
  });
});

describe("the blind frame's keys", () => {
  it("wait for the item the route names", () => {
    // labelled item 3, on to item 7: the page still shows 3 while 7 loads
    expect(itemReady(true, "7", 3)).toBe(false);
    expect(itemReady(false, "7", 3)).toBe(false);
    expect(itemReady(true, "7", 7)).toBe(false);
    expect(itemReady(false, "7", 7)).toBe(true);
  });
});
