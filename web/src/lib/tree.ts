import type { BranchSummary } from "../api";

export interface TreeNodePosition {
  key: string;
  depth: number;
  /** Vertical slot: leaves get consecutive slots, parents sit at the mean of their children. */
  slot: number;
}

/** Tidy left-to-right layout of the branch tree. Unknown parents are treated as roots. */
export function layoutTree(branches: Pick<BranchSummary, "key" | "parent" | "index">[]): TreeNodePosition[] {
  const keys = new Set(branches.map((b) => b.key));
  const children = new Map<string | null, typeof branches>();
  for (const b of branches) {
    const parent = b.parent && keys.has(b.parent) && b.parent !== b.key ? b.parent : null;
    const list = children.get(parent) ?? [];
    list.push(b);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.index - b.index);

  const out: TreeNodePosition[] = [];
  const seen = new Set<string>();
  let nextLeaf = 0;
  const visit = (key: string, depth: number): number => {
    seen.add(key);
    const kids = (children.get(key) ?? []).filter((k) => !seen.has(k.key));
    let slot: number;
    if (!kids.length) {
      slot = nextLeaf;
      nextLeaf += 1;
    } else {
      const slots = kids.map((k) => visit(k.key, depth + 1));
      slot = (Math.min(...slots) + Math.max(...slots)) / 2;
    }
    out.push({ key, depth, slot });
    return slot;
  };
  for (const root of children.get(null) ?? []) visit(root.key, 0);
  // cycles or orphans that were never reached
  for (const b of branches) if (!seen.has(b.key)) visit(b.key, 0);
  return out;
}

export function edgeLabel(branch: Pick<BranchSummary, "fork_revision" | "fork_reason">, max = 36): { short: string; full: string } {
  const rev = branch.fork_revision === null ? "r?" : `r${branch.fork_revision}`;
  const full = branch.fork_reason ? `${rev}: ${branch.fork_reason}` : rev;
  return { short: full.length > max ? `${full.slice(0, max - 1).trimEnd()}…` : full, full };
}

/** The branch a sample opens on: the adopted (last completed) branch, else the newest one. */
export function defaultBranch(branches: Pick<BranchSummary, "key" | "index" | "status">[]): string | undefined {
  const sorted = [...branches].sort((a, b) => b.index - a.index);
  return (sorted.find((b) => b.status === "completed") ?? sorted[0])?.key;
}

/** Default diff pair for a sample: the newest branch against its parent. */
export function defaultDiffPair(branches: Pick<BranchSummary, "key" | "index" | "parent">[]): [string, string] | undefined {
  if (branches.length < 2) return undefined;
  const sorted = [...branches].sort((a, b) => a.index - b.index);
  const b = sorted[sorted.length - 1]!;
  const a = sorted.find((x) => x.key === b.parent) ?? sorted[0]!;
  return [a.key, b.key];
}

/** The branch tree laid out left to right: a node's width and the gap that holds a fork's label. */
export const TREE_NODE_W = 210;
export const TREE_GAP_X = 210;
/** The smallest scale at which the tree's labels stay readable (11px text at 0.85 is about 9px). */
export const TREE_MIN_SCALE = 0.85;

/** Whether a tree `depth` branches deep fits a pane `width` px wide left to right at a readable scale (with the
 * canvas's 10% padding on each side); when it does not, the tree is drawn top to bottom, as on a phone. */
export function treeFitsAcross(width: number, depth: number): boolean {
  const across = depth * TREE_NODE_W + Math.max(0, depth - 1) * TREE_GAP_X;
  return width >= across * 1.2 * TREE_MIN_SCALE;
}
