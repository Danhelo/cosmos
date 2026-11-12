import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { useInScope } from "../ScopedLink";
import type { Citation } from "../../lib/markdown/links";

/**
 * A citation to a message, range, moment, branch, sample, run, study or claim (spec 15 §2.7): a small mono chip
 * that opens it. `onCitation` lets the page handle a plain click (the sample page jumps to a message of the
 * sample on screen) and returns true when it did; otherwise the chip navigates. On a share link a chip outside
 * the link's scope is its label, not a link.
 */
export function CitationChip({ citation, label, onCitation, title }: { citation: Citation; label?: string; onCitation?: (c: Citation) => boolean; title?: string }) {
  const inScope = useInScope();
  const text = label ?? citation.label;
  if (!inScope(citation.href)) return <>{text}</>;
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onCitation || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (onCitation(citation)) e.preventDefault();
  };
  return (
    <Link to={citation.href} className="cite-chip" title={title ?? citation.title} onClick={click}>
      {text}
    </Link>
  );
}
