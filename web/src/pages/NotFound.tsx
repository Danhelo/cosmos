import type { ReactNode } from "react";
import { ButtonLink, EmptyState } from "../components/ui";
import { useDocumentTitle, useShare } from "../hooks";

// Neither page opens the sky itself (RULINGS, fourth round): in the app shell the sidebar would cover the left
// margin's stars and leave the right one's alone, and the focused and review shells already hold it open.

/** No page at this address; `inShell`: inside the account or site admin shell, next to its section nav. */
export function NotFound({ inShell = false }: { inShell?: boolean }) {
  useDocumentTitle("Not found");
  const empty = (
    <EmptyState
      variant="page"
      drawing="away"
      heading="h1"
      title="Nothing at this address"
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

/** A run, a sample or a baseline that is not there, or not for this person: the same calm page for each, under
 * the `away` drawing (spec 19 §2.5; a shared page leads back to what its link shows). The caller gives the page
 * frame and a title without a full stop. */
export function ItemNotFound({ title, children }: { title: string; children?: ReactNode }) {
  const shared = useShare() !== null;
  return (
    <EmptyState
      variant="page"
      drawing="away"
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
