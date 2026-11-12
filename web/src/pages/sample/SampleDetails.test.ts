import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Highlight, SampleDetail } from "../../api";
import { DEEP_SAMPLE } from "../../mock/fixtures";
import { mockRequest } from "../../mock/server";
import { HighlightsHere, sampleDetails, seatOf, type BranchFacts } from "./SampleDetails";

const facts: BranchFacts = { key: "branch-1", status: "abandoned", messages: 12, agent: null, ops: { applied: 2, rejected: 1 }, auditorTurns: 3, ended: null };

describe("sampleDetails", () => {
  it("gives the Transcript tab every section, in order, with the spec's ids and titles", async () => {
    const deep = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    // the fixture with what it lacks: metrics, a framework panel and the store
    const sample: SampleDetail = {
      ...deep,
      metrics: { "orbit_audit.branches": 3 },
      panels: [{ adapter: "inspect_swarm", key: "swarm.ledger", title: "Swarm budget", data: {} }],
      store_keys: ["answer"],
    };
    const sections = sampleDetails({ sample, seat: seatOf(sample), legendSource: [], branchFacts: facts, tab: "transcript" });
    expect(sections.map((s) => s.id)).toEqual([
      "sample-health",
      "sample-scores",
      "sample-meta",
      "sample-branch",
      "sample-authors",
      "sample-agents",
      "sample-metrics",
      "sample-panel-swarm.ledger",
      "sample-store",
    ]);
    const titles = sections.map((s) => s.title);
    expect(titles.filter((t) => !t.startsWith("Swarm budget"))).toEqual(["Health", "Scores", "Sample", "Branch branch-1", "Authors", "Agents", "Metrics", "Store"]);
  });

  it("keeps the sample-level sections on the other tabs", async () => {
    const sample = await mockRequest<SampleDetail>("GET", `/api/samples/${DEEP_SAMPLE}`);
    const ids = sampleDetails({ sample, seat: null, legendSource: [], branchFacts: facts, tab: "branches" }).map((s) => s.id);
    expect(ids).not.toContain("sample-branch");
    expect(ids).not.toContain("sample-authors");
    expect(ids).toContain("sample-meta");
  });

  it("leaves out what a plain sample has nothing for, and never lists Highlights here (it is under the threads)", () => {
    const plain = { id: 1, task: "t", sample_id: "s1", epoch: 1, adapters: [], agents: [], scores: {}, results: null, health: null, branches: [], facets: {} } as unknown as SampleDetail;
    const sections = sampleDetails({ sample: plain, seat: null, legendSource: [], tab: "transcript" });
    expect(sections.map((s) => [s.id, s.title])).toEqual([
      ["sample-meta", "Sample"],
      ["sample-authors", "Authors"],
    ]);
  });
});

describe("Highlights here", () => {
  const hl = (branch_key: string, id: number) => ({ id, branch_key, kind: "chat", agent: null, seq_from: id, seq_to: id, tags: [] }) as unknown as Highlight;
  const here = (items: Highlight[] | undefined) =>
    renderToStaticMarkup(
      createElement(HighlightsHere, { project: undefined, items, branchKey: "main", kind: "chat", agent: null, bare: true, onJump: () => undefined, onEdit: () => undefined, onChanged: () => undefined }),
    );

  it("counts the highlights on this view beside its heading, whose text stays the same", () => {
    // one on another branch: none on this view
    expect(here([hl("branch-2", 1)])).toContain('<h3 id="sample-highlights-heading">Highlights here</h3><span class="tab-count num">0</span>');
  });

  it("shows no count before the highlights load", () => {
    expect(here(undefined)).not.toContain("tab-count");
  });
});
