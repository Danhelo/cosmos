import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../api";
import { useShare, type AsyncState } from "../hooks";
import { Icon } from "./ui/Icon";
import { Skeleton } from "./ui/Skeleton";

/** Rows of skeleton lines while something loads (the kit's Skeleton). */
export function Loading({ label = "Loading", rows = 4 }: { label?: string; rows?: number }) {
  return <Skeleton variant="rows" rows={rows} label={label} />;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}

/** Whether trying again could help: network failures and server errors, not 4xx answers. */
export function isRetryable(error: Error): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

export function ErrorBox({ error, onRetry, title = "Couldn't load this." }: { error: Error; onRetry?: () => void; title?: string }) {
  const notFound = error instanceof ApiError && error.status === 404;
  // On a shared page "/" is what the link shows.
  const shared = useShare() !== null;
  return (
    <div className="error-box" role="alert">
      <Icon name="octagon-x" className="error-box-icon" />
      <strong>{notFound ? "Not found." : title}</strong> <span>{error.message}</span>
      {onRetry && isRetryable(error) ? (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Retry
        </button>
      ) : null}
      {notFound ? (
        <Link to="/" className="btn btn-small">
          {shared ? "Back to what was shared" : "Back to your projects"}
        </Link>
      ) : null}
    </div>
  );
}

/** Loading / error / content switch for a `useAsync` state. Keeps showing stale data while reloading. */
export function Async<T>({
  state,
  children,
  rows,
}: {
  state: AsyncState<T>;
  children: (data: T) => ReactNode;
  rows?: number;
}) {
  if (state.error) return <ErrorBox error={state.error} onRetry={state.reload} />;
  if (state.data === undefined) return <Loading rows={rows} />;
  return <>{children(state.data)}</>;
}
