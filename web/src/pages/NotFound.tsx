import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { ButtonLink, EmptyState } from "../components/ui";
import { useDocumentTitle, useMe, useShare } from "../hooks";
import { shellLayout } from "../lib/shell";
import { useOpenSky } from "../lib/sky";

/** Holds the sky open only outside the app shell (RULINGS, fourth round): there the sidebar would cover the left
 * margin's stars and leave the right one's alone. */
function useOpenSkyOutsideShell(on = true): void {
  const { pathname } = useLocation();
  const me = useMe();
  useOpenSky(on && shellLayout(pathname, me) !== "app");
}

/** No page at this address, under the open sky outside the app shell; `inShell`: inside the account or site
 * admin shell, next to its section nav (no stars there). */
export function NotFound({ inShell = false }: { inShell?: boolean }) {
  useDocumentTitle("Not found");
  useOpenSkyOutsideShell(!inShell);
  const empty = (
    <EmptyState
      variant="page"
      icon="search"
      heading="h1"
      title="Nothing at this address."
      action={
        <ButtonLink to="/" size="sm">
          Back to your projects
        </ButtonLink>
      }
    >
      The link may be old, or the page may have moved.
    </EmptyState>
  );
  return inShell ? empty : <div className="page page-reading">{empty}</div>;
}

/** A run, a sample or a baseline that is not there, or not for this person: the same calm page for each (a
 * shared page leads back to what its link shows). The caller gives the page frame; the sky is open outside the
 * app shell (blind review, a judge audit's item). */
export function ItemNotFound({ title, children }: { title: string; children?: ReactNode }) {
  const shared = useShare() !== null;
  useOpenSkyOutsideShell();
  return (
    <EmptyState
      variant="page"
      icon="search"
      heading="h1"
      title={title}
      action={
        <ButtonLink to="/" size="sm">
          {shared ? "Back to what was shared" : "Back to your projects"}
        </ButtonLink>
      }
    >
      {children ?? (shared ? "The link no longer shows it." : "It was deleted, or it is in a project you cannot open.")}
    </EmptyState>
  );
}
