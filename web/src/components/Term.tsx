// A word from cosmos's vocabulary with its definition on hover or keyboard focus (the kit's peek: dismissible,
// hoverable, persistent), from the one glossary (lib/glossary.ts). It links to the word on the guide's Glossary
// page, so a tap on a touch screen, which opens no peek, still finds the definition. Never inside a link or a
// button: put it on a label, a column header or a badge's word.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { glossaryEntry, glossaryHref } from "../lib/glossary";
import { useInScope } from "./ScopedLink";
import { cx, usePeek } from "./ui";

export function Term({ id, children, className }: { id: string; children?: ReactNode; className?: string }) {
  const entry = glossaryEntry(id);
  const inScope = useInScope();
  const href = glossaryHref(id);
  const { trigger, layer } = usePeek(() => (
    <span className="term-card">
      <span className="term-card-word">{entry.term}</span>
      <span className="term-card-text">{entry.definition}</span>
    </span>
  ));
  const label = children ?? entry.term;
  return (
    <>
      {inScope(href) ? (
        <Link to={href} className={cx("term", className)} {...trigger}>
          {label}
        </Link>
      ) : (
        // a share link's page reaches no guide: the word keeps its definition on focus and hover
        <span className={cx("term", className)} tabIndex={0} {...trigger}>
          {label}
        </span>
      )}
      {layer}
    </>
  );
}
