// The branch path over a transcript (docs/specs/18 §2.2 "Branch path"): the branches from the root to the one
// being read, the middle folded when the path is long, and the first children of the branch being read. Pure.
import type { BranchSummary } from "../api";

type Branch = Pick<BranchSummary, "key" | "parent" | "index">;

/** Above this many ancestors the middle of the path folds to `…`. */
export const MAX_ANCESTORS = 5;
/** Children of the branch being read drawn after it; the rest are counted. */
export const MAX_CHILDREN = 2;

/** The path from the root to `key`, `key` last. A parent missing from the list (or a cycle) ends the walk there:
 * the path starts at the last branch found. Empty when `key` is not a branch. */
export function ancestorPath<T extends Branch>(branches: readonly T[], key: string): T[] {
  const byKey = new Map(branches.map((b) => [b.key, b]));
  const path: T[] = [];
  const seen = new Set<string>();
  let at = byKey.get(key);
  while (at && !seen.has(at.key)) {
    seen.add(at.key);
    path.unshift(at);
    at = at.parent ? byKey.get(at.parent) : undefined;
  }
  return path;
}

/** A node of the drawn path, or the fold that stands for `hidden` ancestors. */
export type PathItem<T> = { type: "branch"; branch: T } | { type: "fold"; hidden: number };

/** The path as it is drawn: with more than five ancestors (and not `expanded`), the root, then `…`, then the
 * last two ancestors and the branch being read. */
export function foldPath<T>(path: readonly T[], expanded = false): PathItem<T>[] {
  const ancestors = path.length - 1;
  const all = path.map((branch): PathItem<T> => ({ type: "branch", branch }));
  if (expanded || ancestors <= MAX_ANCESTORS) return all;
  const keepEnd = 3; // the last two ancestors and the current branch
  const hidden = path.length - 1 - keepEnd;
  return [all[0]!, { type: "fold", hidden }, ...all.slice(path.length - keepEnd)];
}

/** The children of `key` in index order: the first two drawn, and how many more there are. */
export function childrenTail<T extends Branch>(branches: readonly T[], key: string, max = MAX_CHILDREN): { shown: T[]; more: number } {
  const children = branches.filter((b) => b.parent === key && b.key !== key).sort((a, b) => a.index - b.index);
  return { shown: children.slice(0, max), more: Math.max(0, children.length - max) };
}
