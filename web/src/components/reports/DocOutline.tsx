// A long document's outline (docs/specs/16 §2.3): its headings as a quiet list, first in the rail where the rail
// sits beside the text, else a fold at the top of the article. The section being read carries
// `aria-current="location"`; choosing an entry lands its heading where `#b-` links land rows, without selecting it.
import { useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { ReportDoc } from "../../api";
import { outlineOf, sectionMap, type OutlineEntry } from "../../lib/outline";
import { shownBlocks } from "../../lib/writeup";
import { useRailShowing } from "../ReadingMode";
import { COLUMNS_QUERY, DisclosureIcon, useMediaQuery } from "../ui";
import { useReadingRow } from "./readingRow";
import { landRow } from "./WriteupView";

/** Whether the rail sits beside the article, so the outline goes there and not in the fold. */
export function useOutlineBeside(): boolean {
  const showing = useRailShowing();
  return useMediaQuery(COLUMNS_QUERY) && showing;
}

/** A document's outline in its two homes: `rail`, the rail's first section where the rail sits beside the text,
 * and `fold`, the entries for WriteupView's fold everywhere else (one of the two is empty). */
export function useDocOutline(doc: ReportDoc | null): { rail: ReactNode; fold: OutlineEntry[] | undefined } {
  const beside = useOutlineBeside();
  const { rows, entries } = useMemo(() => {
    const shown = doc ? shownBlocks(doc) : [];
    return { rows: shown.map((b) => b.id), entries: outlineOf(shown) };
  }, [doc]);
  if (!entries.length) return { rail: null, fold: undefined };
  return beside ? { rail: <DocOutline entries={entries} rows={rows} />, fold: undefined } : { rail: null, fold: entries };
}

export function DocOutline({ entries, rows, fold = false }: { entries: OutlineEntry[]; rows: readonly string[]; fold?: boolean }) {
  const id = useId();
  const details = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const sections = useMemo(() => sectionMap(rows.map((r) => ({ id: r })), entries), [rows, entries]);
  const row = useReadingRow(rows, entries.length > 0 && (!fold || open));
  const current = row === null ? null : (sections.get(row) ?? null);
  if (!entries.length) return null;

  const choose = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    // a modified or middle click keeps the link: `#b-{id}` is the block's deep link
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (details.current) details.current.open = false;
    landRow(to, { focus: true });
  };
  const list = (
    <ol>
      {entries.map((entry) => (
        <li key={entry.id}>
          <a href={`#b-${encodeURIComponent(entry.id)}`} data-depth={entry.depth} aria-current={entry.id === current ? "location" : undefined} onClick={choose(entry.id)}>
            <span>{entry.text}</span>
          </a>
        </li>
      ))}
    </ol>
  );

  if (fold) {
    return (
      <details ref={details} className="doc-outline-fold" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <DisclosureIcon />
          <span id={id}>Outline</span>
          <span className="doc-outline-count num">{entries.length}</span>
        </summary>
        <nav className="doc-outline" aria-labelledby={id}>
          {list}
        </nav>
      </details>
    );
  }
  return (
    <nav className="doc-outline" aria-labelledby={id}>
      <h2 id={id} className="doc-outline-heading">
        Outline
      </h2>
      {list}
    </nav>
  );
}
