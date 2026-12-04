import { describe, expect, it } from "vitest";
import { offSeatTitle, revisionSpan, rollbackRevision, targetMessageId, wokeAt } from "./events";
import { provenance } from "./provenance";

describe("event labels", () => {
  it("names the affected agents and the seat in the off-seat tooltip", () => {
    expect(offSeatTitle(["coder"], "pm")).toBe("affects coder; the seat is pm");
    expect(offSeatTitle(["pm", "reviewer"], "pm")).toBe("affects reviewer; the seat is pm");
    expect(offSeatTitle([], "pm")).toBe("affects another agent; the seat is pm");
    expect(offSeatTitle(["coder"], null)).toBe("affects an agent other than the seat");
  });
  it("says where the auditor woke", () => {
    expect(wokeAt({ agent: "pm", boundary: "tool_result" })).toBe("at pm · tool result");
    expect(wokeAt({ agent: null, boundary: "between_turns" })).toBe("between turns");
    expect(wokeAt({ agent: "pm", boundary: null })).toBe("at pm");
  });
  it("spans revisions", () => {
    expect(revisionSpan([{ revision: 7 }, { revision: 4 }, { revision: null }])).toBe("r4–r7");
    expect(revisionSpan([{ revision: 3 }])).toBe("r3");
    expect(revisionSpan([{ revision: null }])).toBe("");
  });
  it("reads op targets and rollback revisions", () => {
    expect(targetMessageId({ message_id: "message-4d9c" })).toBe("message-4d9c");
    expect(targetMessageId({})).toBeNull();
    expect(rollbackRevision({ to_revision: 17 }, {})).toBe(17);
    expect(rollbackRevision({}, { to_revision: 9 })).toBe(9);
    expect(rollbackRevision({}, {})).toBeNull();
  });
});

describe("provenance", () => {
  it("shows tree state, models and epochs from the manifest", () => {
    expect(provenance({ dirty: true, epochs: 2, models: { target: "openrouter/openai/gpt-4.1-nano", agents: { x: {} } } })).toEqual([
      ["Working tree", "dirty (uncommitted changes)"],
      ["Models", "target: gpt-4.1-nano"],
      ["Epochs", "2"],
    ]);
    expect(provenance({ dirty: false })).toEqual([["Working tree", "clean"]]);
    expect(provenance(null)).toEqual([]);
  });

  it("shows manifest v2's frameworks, repository and notes", () => {
    expect(
      provenance({
        schema: "cosmos.manifest/2",
        framework: [{ name: "inspect_ai", version: "0.3.263" }, { name: "inspect_swarm" }, { version: "1" }, "junk"],
        origin: "https://github.com/ada-park/cosmos.git",
        notes: "  first swarm run  ",
      }),
    ).toEqual([
      ["Framework", "inspect_ai 0.3.263, inspect_swarm"],
      ["Repository", "github.com/ada-park/cosmos"],
      ["Notes", "first swarm run"],
    ]);
    expect(provenance({ framework: [], origin: "", notes: " " })).toEqual([]);
  });
});
