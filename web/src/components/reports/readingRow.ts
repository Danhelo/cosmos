// The row being read (docs/specs/16 §2.3): the last row of a document (`#b-{id}`) on a thin reading line a third
// of the way down the screen, where `#b-` links and `j` and `k` land rows. One IntersectionObserver over every
// row, never a scroll listener: it fires only when a row crosses the line, a jump past a heading included.
import { useEffect, useState } from "react";
import { readingRow } from "../../lib/outline";

/** The band whose bottom edge is the reading line, a third of the way down: taller than the 24px gap between
 * rows, so a jump never goes from one gap to another unseen. */
const READING_BAND = "-25% 0px -66.6% 0px";

/** The id of the row on the reading line (between rows, the last row above it); null above the first row, while
 * inactive, or without IntersectionObserver. */
export function useReadingRow(ids: readonly string[], active = true): string | null {
  const [row, setRow] = useState<string | null>(null);
  useEffect(() => {
    if (!active || typeof IntersectionObserver === "undefined") {
      setRow(null);
      return;
    }
    const rows = new Map<string, HTMLElement>();
    const on = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.id.slice(2);
          if (e.isIntersecting) on.add(id);
          else on.delete(id);
        }
        const line = entries[0]?.rootBounds?.bottom ?? window.innerHeight / 3;
        setRow(readingRow(ids, on, (id) => (rows.get(id)?.getBoundingClientRect().top ?? Infinity) <= line));
      },
      { rootMargin: READING_BAND, threshold: 0 },
    );
    for (const id of ids) {
      const el = document.getElementById(`b-${id}`);
      if (!el) continue;
      rows.set(id, el);
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids, active]);
  return row;
}
