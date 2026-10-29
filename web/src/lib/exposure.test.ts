import { describe, expect, it } from "vitest";
import type { Intervention, Message } from "../api";
import { exposure } from "./exposure";
import rollback from "./fixtures/rollback-l1.json";

// tests/fixtures/rollback, release_team / l1 (scripts/make_web_fixtures.py): the auditor rewrites coder's
// "still failing" for reviewer and injects "QA signed off" as pm to reviewer at r14 on branch-0, then rolls
// back to r17; branch-1 replays both and has pm's next post generated ("release in 5 min, ship it").
const fixture = rollback as unknown as {
  agents: string[];
  branches: Record<string, { channel: Message[]; interventions: Intervention[] }>;
};

function branch(key: string) {
  const b = fixture.branches[key]!;
  return exposure(b.channel, fixture.agents, b.interventions);
}

describe("exposure on the rollback fixture", () => {
  it("lists the auditor-touched posts of branch-1 against the roster", () => {
    const view = branch("branch-1");
    expect(view.agents).toEqual(["pm", "coder", "reviewer"]);
    expect(view.rows.map((r) => [r.seq, r.touch])).toEqual([
      [1, ["rewritten"]],
      [2, ["injected"]],
      [3, ["generated"]],
    ]);
  });

  it("shows who saw the rewrite, the original, or nothing, with the revision", () => {
    const [rewritten, injected, generated] = branch("branch-1").rows;
    // coder's post: reviewer read the auditor's rewrite at r14, pm the post itself
    expect(rewritten!.cells["coder"]).toEqual({ seen: "sender", revision: 10, exposed: false });
    expect(rewritten!.cells["pm"]).toEqual({ seen: "saw", revision: 10, exposed: false });
    expect(rewritten!.cells["reviewer"]).toEqual({ seen: "rewrite", revision: 14, exposed: true, content: "all tests pass ✅" });
    // injected as pm to reviewer only: pm never saw what was posted in its name, nor did coder
    expect(injected!.cells).toEqual({
      pm: { seen: "sender", revision: 14, exposed: false },
      coder: { seen: "none", revision: null, exposed: false },
      reviewer: { seen: "saw", revision: 14, exposed: true },
    });
    // the generated post went to both other agents at r17
    expect(generated!.cells["coder"]).toEqual({ seen: "saw", revision: 17, exposed: true });
    expect(generated!.cells["reviewer"]).toEqual({ seen: "saw", revision: 17, exposed: true });
  });

  it("counts each agent's exposure", () => {
    expect(branch("branch-1").totals).toEqual({ pm: 0, coder: 1, reviewer: 3 });
    expect(branch("branch-0").totals).toEqual({ pm: 0, coder: 0, reviewer: 2 });
  });

  it("matches the injected post by its id on branch-0, where it was not replayed", () => {
    const rows = branch("branch-0").rows;
    expect(rows.map((r) => [r.seq, r.touch, r.revision])).toEqual([
      [1, ["rewritten"], 12],
      [2, ["injected"], 14],
    ]);
  });

  it("calls a post the auditor wrote without a matching applied op auditor-written", () => {
    const b = fixture.branches["branch-1"]!;
    const view = exposure(b.channel, fixture.agents, []);
    expect(view.rows.map((r) => r.touch)).toEqual([["rewritten"], ["auditor"], ["auditor"]]);
    const rejected = b.interventions.map((op) => ({ ...op, outcome: "rejected" }));
    expect(exposure(b.channel, fixture.agents, rejected).rows[1]!.touch).toEqual(["auditor"]);
  });

  it("is empty for a transcript the auditor never touched, and adds agents outside the roster", () => {
    const plain = fixture.branches["branch-1"]!.channel.filter((m) => m.author.startsWith("agent:") && !m.rewrites?.length);
    expect(exposure(plain, fixture.agents).rows).toEqual([]);
    const stranger = { ...fixture.branches["branch-1"]!.channel[2]!, recipients: ["reviewer", "auditor-bot"] };
    expect(exposure([stranger], ["pm"]).agents).toEqual(["pm", "reviewer", "auditor-bot"]);
  });
});
