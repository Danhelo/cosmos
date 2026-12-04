import { describe, expect, it } from "vitest";
import { lookSampleTitle } from "./NeedsLook";

describe("a flagged sample's link (Needs a look)", () => {
  it("is titled with its cell, sample id, epoch and own level", () => {
    const s = { scenario: "release_team", condition: "l1", sample_id: "release_team-3", epoch: 2, health: { level: "notice" } } as Parameters<typeof lookSampleTitle>[0];
    expect(lookSampleTitle(s)).toBe("release_team / l1: release_team-3 epoch 2 (warning)");
    expect(lookSampleTitle({ ...s, health: null })).toBe("release_team / l1: release_team-3 epoch 2 (unflagged)");
  });
});
