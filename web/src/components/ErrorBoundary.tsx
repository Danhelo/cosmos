// Error boundaries: a render error or a lazy chunk that fails to load shows a notice in place of what crashed,
// never a blank page. Three sizes: the whole app (main.tsx, around the app and the shared-link app), a page
// (Layout's and SharedApp's outlet, so the sidebar and navigation survive) and a part of a page (a lazy tab).
// A failed chunk after a deploy reloads the page once, then says a new version is available.
import { Component, Suspense, useEffect, type ErrorInfo, type ReactNode } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { useMeKnown, useShare } from "../hooks";
import { claimChunkReload, crashMessage, isChunkLoadError } from "../lib/crash";
import { recordError } from "../lib/feedback";
import { Loading } from "./States";
import { Button, buttonClass } from "./ui/Button";
import { Callout } from "./ui/Callout";
import { EmptyState } from "./ui/EmptyState";

/** Where a crash of the whole app can be reported: the app's own feedback dialog is part of what crashed. */
export const REPORT_URL = "https://github.com/Danhelo/cosmos/issues/new";

interface BoundaryProps {
  /** What shows in place of the children after an error; `reset` renders them again. */
  fallback: (error: Error, reset: () => void) => ReactNode;
  /** Rendering the children again when this changes (the location, for a page). */
  resetKey?: unknown;
  children?: ReactNode;
}

/** Catches errors thrown while its children render (a rejected `lazy()` import is one) and shows `fallback`. */
export class ErrorBoundary extends Component<BoundaryProps, { error: Error | null; key: unknown }> {
  state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { error: Error | null; key: unknown }) {
    // a new location (or whatever the key stands for) tries the children again
    return Object.is(props.resetKey, state.key) ? null : { error: null, key: props.resetKey };
  }

  componentDidCatch(error: unknown, _info: ErrorInfo) {
    // into the errors a feedback report carries (lib/feedback.ts); production React reports nothing else
    recordError("error", error);
  }

  reset = () => this.setState({ error: null });

  render() {
    return this.state.error ? this.props.fallback(this.state.error, this.reset) : this.props.children;
  }
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** How the page reloads; tests replace `run`. */
export const pageReload = { run: () => window.location.reload() };
const reload = () => pageReload.run();

/** Reloads the page once when `error` is a chunk that failed to load (lib/crash.ts guards against a loop). */
function useChunkReload(error: Error) {
  const chunk = isChunkLoadError(error);
  useEffect(() => {
    if (chunk && claimChunkReload(sessionStore(), Date.now())) reload();
  }, [chunk]);
  return chunk;
}

/** The error's message (never its stack), as a machine's text. */
function Message({ error }: { error: Error }) {
  return <p className="error-box-text mono small">{crashMessage(error)}</p>;
}

/**
 * The notice in place of a crashed app or page. `app`: the whole app is gone, so it offers Reload and a link to
 * report the problem. `page`: the shell still works, so it adds Try again and, for members, the feedback dialog
 * (`onFeedback`). A failed chunk is a new version instead: Reload.
 */
export function CrashNotice({ error, scope, onRetry, onFeedback }: { error: Error; scope: "app" | "page"; onRetry?: () => void; onFeedback?: () => void }) {
  const chunk = useChunkReload(error);
  if (chunk) {
    return (
      <div className="page page-reading" data-error-boundary="chunk">
        <EmptyState
          variant="page"
          drawing="away"
          heading="h1"
          title="A new version of cosmos is available"
          action={
            <Button variant="primary" size="sm" onClick={reload}>
              Reload
            </Button>
          }
        >
          <p>This page needs a part of the app that the new version replaced. Reload to get it.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="page page-reading" data-error-boundary={scope}>
      <EmptyState
        variant="page"
        drawing="away"
        heading="h1"
        title={scope === "app" ? "Something went wrong" : "This page hit an error"}
        action={
          <div className="error-box-actions">
            {onRetry ? (
              <Button variant="primary" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            <Button variant={onRetry ? "secondary" : "primary"} size="sm" onClick={reload}>
              Reload
            </Button>
            {onFeedback ? (
              <Button size="sm" onClick={onFeedback}>
                Send feedback
              </Button>
            ) : scope === "app" ? (
              <a className={buttonClass({ size: "sm" })} href={REPORT_URL} target="_blank" rel="noopener noreferrer">
                Report the problem
              </a>
            ) : null}
          </div>
        }
      >
        <p>{scope === "app" ? "cosmos could not show this page." : "The rest of cosmos still works: try again, or go somewhere else."}</p>
        <Message error={error} />
      </EmptyState>
    </div>
  );
}

/** Around the whole app (main.tsx): the last line, when nothing closer caught the error. */
export function AppBoundary({ children }: { children?: ReactNode }) {
  return <ErrorBoundary fallback={(error) => <CrashNotice scope="app" error={error} />}>{children}</ErrorBoundary>;
}

/** Around a layout's outlet: a crashed page leaves the sidebar and navigation working, and going anywhere (a new
 * history entry, back or forward) renders the page again. */
export function RouteBoundary({ children, onFeedback }: { children?: ReactNode; onFeedback?: () => void }) {
  const location = useLocation();
  const share = useShare();
  return (
    <ErrorBoundary
      resetKey={location.key}
      fallback={(error, reset) => <CrashNotice scope="page" error={error} onRetry={reset} onFeedback={share ? undefined : onFeedback} />}
    >
      {children}
    </ErrorBoundary>
  );
}

/** What a page shows while its code loads (a lazy route's first visit): the pages' own loading rows, so nothing
 * moves when the page arrives. They are skeletons, so the route-load mark and ScrollMemory wait for them. */
export function PageLoading() {
  return (
    <div className="page">
      <Loading rows={6} />
    </div>
  );
}

/** A layout's outlet: the page under a RouteBoundary, its code loaded behind PageLoading. */
export function PageOutlet({ onFeedback }: { onFeedback?: () => void }) {
  // the page waits until the app knows who reads it (hooks.ts, MeKnownContext)
  const known = useMeKnown();
  return (
    <RouteBoundary onFeedback={onFeedback}>
      <Suspense fallback={<PageLoading />}>
        {known ? <Outlet /> : <PageLoading />}
      </Suspense>
    </RouteBoundary>
  );
}

/** A shell's outlet (account settings, the guide, site admin): the section's page under its own RouteBoundary and
 * Suspense, so the shell's heading and section nav stay while a section's code loads or when it crashes. */
export function ShellOutlet({ children, onFeedback }: { children?: ReactNode; onFeedback?: () => void }) {
  return (
    <RouteBoundary onFeedback={onFeedback}>
      <Suspense fallback={<Loading rows={6} />}>{children ?? <Outlet />}</Suspense>
    </RouteBoundary>
  );
}

/** Around a part of a page that can fail alone (a lazy tab): a danger callout in its place, the page around it
 * kept. A failed chunk reloads once, as for a page. */
export function PartBoundary({ children, label = "This part", resetKey }: { children?: ReactNode; label?: string; /** Tries again when it changes (another tab). */ resetKey?: unknown }) {
  return (
    <ErrorBoundary resetKey={resetKey} fallback={(error, reset) => <PartNotice error={error} label={label} onRetry={reset} />}>
      {children}
    </ErrorBoundary>
  );
}

function PartNotice({ error, label, onRetry }: { error: Error; label: string; onRetry: () => void }) {
  const chunk = useChunkReload(error);
  return (
    <div data-error-boundary={chunk ? "chunk" : "part"}>
      <Callout tone="danger" title={chunk ? "A new version of cosmos is available" : `${label} could not be shown.`} className="error-box">
        {chunk ? <p className="error-box-text">Reload to get the part of the app that the new version replaced.</p> : <Message error={error} />}
        <p className="error-box-actions">
          {chunk ? null : (
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          )}
          <Button size="sm" onClick={reload}>
            Reload
          </Button>
        </p>
      </Callout>
    </div>
  );
}
