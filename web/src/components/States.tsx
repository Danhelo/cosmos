import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../api";
import { useShare, type AsyncState } from "../hooks";
import { Callout } from "./ui/Callout";
import { cx } from "./ui/cx";
import { EmptyDrawing, type EmptyDrawingName } from "./ui/EmptyDrawing";
import { Skeleton } from "./ui/Skeleton";

/** Rows of skeleton lines while something loads (the kit's Skeleton). */
export function Loading({ label = "Loading", rows = 4, specimen }: { label?: string; rows?: number; /** Shown for its look (the dev kit), so it is not a load. */ specimen?: boolean }) {
  return <Skeleton variant="rows" rows={rows} label={label} specimen={specimen} />;
}

export function Empty({ title, children, heading, drawing }: { title: string; children?: ReactNode; /** The title as a heading of this level (h1 when it is the page's main content). */ heading?: "h1" | "h2" | "h3"; /** A still constellation above the title (spec 19 §2.5). */ drawing?: EmptyDrawingName }) {
  const Title = heading ?? "p";
  return (
    <div className="empty">
      {drawing ? (
        <span className="empty-state-icon" aria-hidden="true">
          <EmptyDrawing name={drawing} />
        </span>
      ) : null}
      <Title className="empty-title">{title}</Title>
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}

/** Whether trying again could help: network failures and server errors, not 4xx answers. */
export function isRetryable(error: Error): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

/** Something failed: the kit's danger Callout, its title on a line of its own and the error's text under it
 * (`mono` for a machine's message, such as a parse error naming a file), with Retry when trying again could
 * help. */
export function ErrorBox({ error, onRetry, title = "Couldn't load this.", mono = false, className }: { error: Error; onRetry?: () => void; title?: string; mono?: boolean; className?: string }) {
  const notFound = error instanceof ApiError && error.status === 404;
  // On a shared page "/" is what the link shows.
  const shared = useShare() !== null;
  const retry = onRetry && isRetryable(error);
  return (
    <Callout tone="danger" role="alert" title={notFound ? "Not found." : title} className={cx("error-box", className)}>
      {error.message ? <p className={cx("error-box-text", mono && "mono small")}>{error.message}</p> : null}
      {retry || notFound ? (
        <p className="error-box-actions">
          {retry ? (
            <button type="button" className="btn btn-small" onClick={onRetry}>
              Retry
            </button>
          ) : null}
          {notFound ? (
            <Link to="/" className="btn btn-small">
              {shared ? "Back to what was shared" : "Back to your projects"}
            </Link>
          ) : null}
        </p>
      ) : null}
    </Callout>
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
