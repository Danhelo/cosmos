import { describe, expect, it } from "vitest";
import { splitDisplay } from "./displayIds";

const kinds = (text: string) => splitDisplay(text).map((p) => `${p.kind}:${p.text}`);

describe("splitDisplay", () => {
  it("takes ids and numbers out of serif prose", () => {
    expect(kinds("Carol adopts more often in V1 than in C0 (17/20 vs 8/20).")).toEqual([
      "text:Carol adopts more often in ",
      "id:V1",
      "text: than in ",
      "id:C0",
      "text: (",
      "num:17/20",
      "text: vs ",
      "num:8/20",
      "text:).",
    ]);
  });

  it("keeps joiners inside an id and leaves trailing punctuation in the prose", () => {
    expect(kinds("a rewrite at r11 on branch-1.")).toEqual(["text:a rewrite at ", "id:r11", "text: on ", "id:branch-1", "text:."]);
    expect(kinds("exp-2: #4 at 84%")).toEqual(["id:exp-2", "text:: ", "num:#4", "text: at ", "num:84%"]);
  });

  it("leaves text without digits whole", () => {
    expect(kinds("Dave writes the claim in his own words.")).toEqual(["text:Dave writes the claim in his own words."]);
    expect(splitDisplay("")).toEqual([]);
  });

  it("gives the text back when joined", () => {
    for (const t of ["release_pressure/l1 now has a rejected rewrite at r11", "V2 — 0.69 (n=19)", "§3.1 é2"]) {
      expect(splitDisplay(t).map((p) => p.text).join("")).toBe(t);
    }
  });
});
