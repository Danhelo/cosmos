// The row being read (docs/specs/16 §2.3): the last row of a document (`#b-{id}`) on a thin reading line a third
// of the way down the screen, where `#b-` links and `j` and `k` land rows. One IntersectionObserver over every
// row, never a scroll listener: it fires only when a row crosses the line, a jump past a heading included.
import { useEffect, useState } from "react";
import { readingRow } from "../../lib/outline";

/** The line: the viewport with its top third and bottom two thirds cut away. */
const READING_LINE = "-33% 0px -66% 0px";

/** The id of the row on the reading line (the one before while the line is between rows); null before any row
 * reaches it, while inactive, or without IntersectionObserver. */
export function useReadingRow(ids: readonly string[], active = true): string | null {
  const [row, setRow] = useState<string | null>(null);
  useEffect(() => {
    if (!active || typeof IntersectionObserver === "undefined") {
      setRow(null);
      return;
    }
    const on = new Set<string>();
    let previous: string | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.id.slice(2);
          if (e.isIntersecting) on.add(id);
          else on.delete(id);
        }
        const next = readingRow(ids, on, previous);
        previous = next;
        setRow(next);
      },
      { rootMargin: READING_LINE, threshold: 0 },
    );
    for (const id of ids) {
      const el = document.getElementById(`b-${id}`);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids, active]);
  return row;
}
