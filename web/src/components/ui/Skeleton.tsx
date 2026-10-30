import { cx } from "./cx";

export type SkeletonVariant = "text" | "rows" | "table" | "card" | "transcript";

/** A placeholder while something loads; static under reduced motion. Widths come from classes, not inline styles. */
export function Skeleton({ variant = "rows", rows = 4, label = "Loading", className }: { variant?: SkeletonVariant; /** How many lines, rows or messages. */ rows?: number; /** Announced to screen readers. */ label?: string; className?: string }) {
  return (
    <div className={cx("loading", "skeleton-group", `skeleton-${variant}`, className)} role="status" aria-live="polite">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cx("skeleton", `skeleton-w${i % 5}`)} />
      ))}
    </div>
  );
}
