import type { ReactNode } from "react";
import type { BranchStatus as BranchStatusValue, RunStatus } from "../api";
import { statusTone } from "../lib/adapters";
import { parseAuthor } from "../lib/authors";
import { cx } from "./ui/cx";

const STALLED_HINT = "Nothing has arrived for over an hour, so the upload was probably interrupted. Its uploader can resume it by running the same cosmos upload again; otherwise the server deletes it after a while.";

export function RunStatusBadge({ status, stalled }: { status: RunStatus; stalled?: boolean }) {
  if (stalled && status === "uploading") {
    return (
      <span className="badge run-stalled" title={STALLED_HINT}>
        stalled
      </span>
    );
  }
  return <span className={`badge run-${status}`}>{status}</span>;
}

export const BRANCH_STATUS_LABEL: Record<BranchStatusValue, string> = {
  completed: "completed",
  rolled_back: "rolled back",
  replay_desync: "replay desync",
  budget_exhausted: "budget exhausted",
  error: "error",
};

/** A branch's status in words, as its badge says it (no status yet: running); for a branch <option>. */
export function branchStatusLabel(status: BranchStatusValue | null | undefined): string {
  return status ? (BRANCH_STATUS_LABEL[status] ?? status.replace(/_/g, " ")) : "running";
}

/** A branch's status as a badge; `adopted` names the completed branch as the branch tree does (spec 18 §2.2). */
export function BranchStatusBadge({ status, adopted = false }: { status: BranchStatusValue | null; adopted?: boolean }) {
  if (!status) return <span className="badge branch-unknown">running</span>;
  return <span className={`badge branch-${status}`}>{adopted && status === "completed" ? "adopted" : (BRANCH_STATUS_LABEL[status] ?? status)}</span>;
}

/** A branch's status as a dot and its label (no status yet: running). */
export function BranchStatus({ status }: { status: BranchStatusValue | null }) {
  return (
    <span className="branch-status">
      <span className={`dot status-dot-${status ?? "unknown"}`} aria-hidden="true" /> {status ? (BRANCH_STATUS_LABEL[status] ?? status) : "running"}
    </span>
  );
}

/** An agent's status (Inspect's or a framework's word for how its run ended) as a dot named by the word. */
export function StatusDot({ status }: { status: string | null }) {
  if (!status) return null;
  return <span className={`status-dot status-${statusTone(status)}`} role="img" title={status} aria-label={status} />;
}

export function OutcomeBadge({ outcome }: { outcome: string }) {
  return <span className={`badge outcome-${outcome === "applied" || outcome === "rejected" ? outcome : "other"}`}>{outcome}</span>;
}

export function AuthorChip({ author }: { author: string }) {
  const info = parseAuthor(author);
  return (
    <span className={`author author-${info.tone}`} title={author}>
      {info.label}
    </span>
  );
}

export function Counts({ applied, rejected }: { applied: number; rejected: number }) {
  if (!applied && !rejected) return <span className="muted">–</span>;
  return (
    <span className="counts" title={`${applied} applied, ${rejected} rejected interventions`}>
      <span className="count-applied">{applied}</span>
      <span className="muted">/</span>
      <span className={rejected ? "count-rejected" : "muted"}>{rejected}</span>
    </span>
  );
}

/**
 * Metadata about a run or a sample, as an outline badge: its framework or adapter (`value` is the adapter's
 * name, as `lib/adapters.ts` gives it), its layout or a model.
 */
export function MetaBadge({ kind, value, title, children }: { kind: "framework" | "adapter" | "layout" | "model" | "factor"; value?: string; title?: string; children: ReactNode }) {
  const today = kind === "model" || kind === "factor" ? "model-badge mono" : kind === "layout" ? "layout-badge" : cx("adapter-badge", value && `adapter-${value}`);
  return (
    <span className={cx("badge", "meta-badge", `meta-badge-${kind}`, today)} title={title}>
      {children}
    </span>
  );
}

/** A count next to a label: neutral, or solid accent when it needs action (requests waiting, unread). */
export function CountBadge({ count, needsAction = false, title }: { count: number; needsAction?: boolean; title?: string }) {
  return (
    <span className={cx(needsAction ? "count-badge" : "tab-count", "num")} title={title}>
      {count}
    </span>
  );
}
