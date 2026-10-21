import type { BranchStatus, RunStatus } from "../api";
import { parseAuthor } from "../lib/authors";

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

export const BRANCH_STATUS_LABEL: Record<BranchStatus, string> = {
  completed: "completed",
  rolled_back: "rolled back",
  replay_desync: "replay desync",
  budget_exhausted: "budget exhausted",
  error: "error",
};

export function BranchStatusBadge({ status }: { status: BranchStatus | null }) {
  if (!status) return <span className="badge branch-unknown">running</span>;
  return <span className={`badge branch-${status}`}>{BRANCH_STATUS_LABEL[status] ?? status}</span>;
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
