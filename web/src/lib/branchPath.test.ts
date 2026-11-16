import { describe, expect, it } from "vitest";
import { ancestorPath, childrenTail, foldPath } from "./branchPath";

const b = (key: string, parent: string | null, index: number) => ({ key, parent, index });

describe("ancestorPath", () => {
  const branches = [b("branch-0", null, 0), b("branch-1", "branch-0", 1), b("branch-2", "branch-1", 2), b("branch-3", "branch-0", 3)];

  it("walks from the root to the branch", () => {
    expect(ancestorPath(branches, "branch-2").map((x) => x.key)).toEqual(["branch-0", "branch-1", "branch-2"]);
    expect(ancestorPath(branches, "branch-3").map((x) => x.key)).toEqual(["branch-0", "branch-3"]);
  });

  it("is the branch alone for a root", () => {
    expect(ancestorPath(branches, "branch-0").map((x) => x.key)).toEqual(["branch-0"]);
  });

  it("starts at the last branch found when a parent is missing", () => {
    expect(ancestorPath([b("branch-4", "branch-9", 4), b("branch-5", "branch-4", 5)], "branch-5").map((x) => x.key)).toEqual(["branch-4", "branch-5"]);
  });

  it("stops on a cycle and is empty for an unknown key", () => {
    expect(ancestorPath([b("a", "c", 0), b("c", "a", 1)], "a").map((x) => x.key)).toEqual(["c", "a"]);
    expect(ancestorPath(branches, "nope")).toEqual([]);
  });
});

describe("foldPath", () => {
  const path = (n: number) => Array.from({ length: n }, (_, i) => `branch-${i}`);
  const keys = (items: ReturnType<typeof foldPath<string>>) => items.map((it) => (it.type === "branch" ? it.branch : `…${it.hidden}`));

  it("draws five ancestors in full", () => {
    expect(keys(foldPath(path(6)))).toEqual(path(6));
  });

  it("folds the middle above five ancestors", () => {
    expect(keys(foldPath(path(7)))).toEqual(["branch-0", "…3", "branch-4", "branch-5", "branch-6"]);
    expect(keys(foldPath(path(12)))).toEqual(["branch-0", "…8", "branch-9", "branch-10", "branch-11"]);
  });

  it("draws everything once expanded", () => {
    expect(keys(foldPath(path(9), true))).toEqual(path(9));
  });
});

describe("childrenTail", () => {
  const branches = [b("root", null, 0), b("c3", "root", 3), b("c1", "root", 1), b("c2", "root", 2), b("g", "c1", 4)];

  it("draws the first two children in index order and counts the rest", () => {
    const tail = childrenTail(branches, "root");
    expect(tail.shown.map((x) => x.key)).toEqual(["c1", "c2"]);
    expect(tail.more).toBe(1);
  });

  it("has nothing for a leaf", () => {
    expect(childrenTail(branches, "c2")).toEqual({ shown: [], more: 0 });
    expect(childrenTail(branches, "c1")).toEqual({ shown: [branches[4]], more: 0 });
  });
});
