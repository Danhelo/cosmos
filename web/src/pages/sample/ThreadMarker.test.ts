import { describe, expect, it } from "vitest";
import type { CommentAuthor } from "../../api";
import { markerNames } from "./ThreadMarker";

const user = (login: string): CommentAuthor => ({ login, avatar_url: null });

describe("markerNames", () => {
  it("names up to three participants", () => {
    expect(markerNames({ participants: [] })).toBe("");
    expect(markerNames({ participants: [user("danhelo")] })).toBe("danhelo");
    expect(markerNames({ participants: ["danhelo", "vera", "wlanderson0"].map(user) })).toBe("danhelo, vera, wlanderson0");
  });

  it("counts the rest after three", () => {
    expect(markerNames({ participants: ["a", "b", "c", "d", "e"].map(user) })).toBe("a, b, c +2");
  });
});
