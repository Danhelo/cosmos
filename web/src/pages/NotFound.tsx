import { ButtonLink, EmptyState } from "../components/ui";
import { useDocumentTitle } from "../hooks";

/** No page at this address; `inShell`: inside the account or site admin shell, next to its section nav. */
export function NotFound({ inShell = false }: { inShell?: boolean }) {
  useDocumentTitle("Not found");
  const empty = (
    <EmptyState
      variant="page"
      icon="search"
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
