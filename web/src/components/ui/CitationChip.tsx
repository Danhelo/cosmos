import type { MouseEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import { useInScope } from "../ScopedLink";
import type { Citation } from "../../lib/markdown/links";
import { usePeek } from "./Peek";

/**
 * A citation to a message, range, moment, branch, sample, run, study or claim (spec 15 §2.7): a small mono chip
 * that opens it. `onCitation` lets the page handle a plain click (the sample page jumps to a message of the
 * sample on screen) and returns true when it did; otherwise the chip navigates. On a share link a chip outside
 * the link's scope is its label, not a link. With `peek`, hovering or focusing the chip shows that card (the
 * evidence peek, usePeek) and the chip carries no native title; without it the chip is exactly as before.
 */
export function CitationChip({ citation, label, onCitation, title, peek }: { citation: Citation; label?: string; onCitation?: (c: Citation) => boolean; title?: string; peek?: () => ReactNode }) {
  const inScope = useInScope();
  const text = label ?? citation.label;
  if (!inScope(citation.href)) return <>{text}</>;
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onCitation || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (onCitation(citation)) e.preventDefault();
  };
  if (peek) return <PeekChip href={citation.href} text={text} onClick={click} peek={peek} />;
  return (
    <Link to={citation.href} className="cite-chip" title={title ?? citation.title} onClick={click}>
      {text}
    </Link>
  );
}

function PeekChip({ href, text, onClick, peek }: { href: string; text: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void; peek: () => ReactNode }) {
  const { trigger, layer } = usePeek(peek);
  return (
    <>
      <Link to={href} className="cite-chip" onClick={onClick} {...trigger}>
        {text}
      </Link>
      {layer}
    </>
  );
}
