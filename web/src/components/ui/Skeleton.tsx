import { useEffect, useState } from "react";
import { routeLoads } from "../../lib/loading";
import { cx } from "./cx";

export type SkeletonVariant = "text" | "rows" | "table" | "card" | "transcript";

/** Placeholders stay hidden this long, holding their space, so a quick load shows nothing (spec 19 §2.4). */
const WAIT_MS = 200;

/**
 * Still shapes of the content to come while something loads; they show after 200 ms and never move. Each one
 * counts toward the route load that turns the brand mark's star. Widths come from classes, not inline styles.
 */
export function Skeleton({ variant = "rows", rows = 4, label = "Loading", className, specimen = false }: { variant?: SkeletonVariant; /** How many lines, rows or messages. */ rows?: number; /** Announced to screen readers. */ label?: string; className?: string; /** Shown for its look (the dev kit), so it is not a load. */ specimen?: boolean }) {
  const [wait, setWait] = useState(true);
  useEffect(() => {
    const end = specimen ? () => {} : routeLoads.begin();
    const timer = setTimeout(() => setWait(false), WAIT_MS);
    return () => {
      clearTimeout(timer);
      end();
    };
  }, [specimen]);
  return (
    <div className={cx("loading", "skeleton-group", `skeleton-${variant}`, wait && "skeleton-wait", className)} role="status" aria-live="polite">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cx("skeleton", `skeleton-w${i % 5}`)} />
      ))}
    </div>
  );
}
