import { describe, expect, it } from "vitest";
import type { SampleDetail } from "../../api";
import { DEEP_SAMPLE } from "../../mock/fixtures";
import { mockRequest } from "../../mock/server";
import { sampleDetails, seatOf, type BranchFacts } from "./SampleDetails";

const facts: BranchFacts = { key: "branch-1", status: "abandoned", messages: 12, agent: null, ops: { applied: 2, rejected: 1 }, auditorTurns: 3, ended: null };

describe("sampleDetails", () => {
  it("gives the Transcript tab every section, in order, with the spec's ids and titles", async () => {
    const sample = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    const sections = sampleDetails({ sample, seat: seatOf(sample), legendSource: [], branchFacts: facts, tab: "transcript" });
    const ids = sections.map((s) => s.id);
    const order = ["sample-health", "sample-scores", "sample-meta", "sample-branch", "sample-authors", "sample-agents", "sample-metrics", "sample-store"];
    const present = order.filter((id) => ids.includes(id));
    expect(ids.filter((id) => order.includes(id))).toEqual(present);
    expect(ids).toContain("sample-meta");
    expect(ids).toContain("sample-branch");
    expect(ids).toContain("sample-authors");
    expect(sections.find((s) => s.id === "sample-branch")?.title).toBe("Branch branch-1");
    for (const panel of sample.panels ?? []) expect(ids).toContain(`sample-panel-${panel.key}`);
    expect(ids).not.toContain("sample-highlights");
  });

  it("keeps the sample-level sections on the other tabs", async () => {
    const sample = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    const ids = sampleDetails({ sample, seat: null, legendSource: [], branchFacts: facts, tab: "branches" }).map((s) => s.id);
    expect(ids).not.toContain("sample-branch");
    expect(ids).not.toContain("sample-authors");
    expect(ids).toContain("sample-meta");
  });

  it("leaves out what a plain sample has nothing for, and lists the interim highlights last", () => {
    const plain = { id: 1, task: "t", sample_id: "s1", epoch: 1, adapters: [], agents: [], scores: {}, results: null, health: null, branches: [], facets: {} } as unknown as SampleDetail;
    const sections = sampleDetails({ sample: plain, seat: null, legendSource: [], tab: "transcript", interim: "highlights" });
    expect(sections.map((s) => [s.id, s.title])).toEqual([
      ["sample-meta", "Sample"],
      ["sample-authors", "Authors"],
      ["sample-highlights", "Highlights here"],
    ]);
  });
});
