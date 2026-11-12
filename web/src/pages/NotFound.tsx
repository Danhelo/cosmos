import type { ReactNode } from "react";
import { ButtonLink, EmptyState } from "../components/ui";
import { useDocumentTitle, useShare } from "../hooks";
import { useOpenSky } from "../lib/sky";

/** No page at this address, under the open sky; `inShell`: inside the account or site admin shell, next to its
 * section nav (no stars there). */
export function NotFound({ inShell = false }: { inShell?: boolean }) {
  useDocumentTitle("Not found");
  useOpenSky(!inShell);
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
 * shared page leads back to what its link shows). The caller gives the page frame; the sky is open. */
export function ItemNotFound({ title, children }: { title: string; children?: ReactNode }) {
  const shared = useShare() !== null;
  useOpenSky();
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
