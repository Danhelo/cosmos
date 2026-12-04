import type { HealthLevel } from "../api";
import { RESERVED, stripName, stripStars, type StarKind, type StripCounts } from "../lib/stars";

/**
 * Samples as stars (docs/specs/18, 2.1 and 2.3). The shapes are CSS on spans (pages/stars.css): a disc, a
 * ring, a ring and dot, a diamond, each inside its own box and drawn in `currentColor`, so a meaning never
 * rests on colour alone.
 */

/**
 * One sample's mark in a box of its branch step (`--star-1`…`--star-4`, centred in a 20 px slot on the grid);
 * `strip` draws it in the strip's 5 px box and `level` at 8 px. The reserved live states keep step 1.
 * `className` and `live` are the run grid's (`.star-selected`, `data-live`).
 */
export function StarMark({ mark, step = 1, size = "grid", className, live }: { mark: StarKind; step?: 1 | 2 | 3 | 4; size?: "grid" | "strip" | "level"; className?: string; live?: boolean }) {
  const shown = RESERVED.includes(mark) ? 1 : step;
  return <span className={`star-mark star-size-${size}${size === "grid" ? ` star-s${shown}` : ""}${className ? ` ${className}` : ""}`} data-mark={mark} data-live={live ? "on" : undefined} aria-hidden="true" />;
}

/** One 8 px star for a health level (the runs list's phone rows, Needs a look). */
export function LevelStar({ level }: { level: HealthLevel }) {
  return <span className="level-star" data-mark={level} aria-hidden="true" />;
}

/**
 * A run's samples as a strip of small stars, one per sample in level order (clean, notice, dirty), twelve to a
 * row; over `max` samples drawn to scale. For live runs, finished samples without health yet (dim discs), running
 * stars (aurora) and not started ones (dim rings) follow; `quiet` ones (not heard from) are dim discs too. `total` adds the count after the strip. Without counts
 * it is a muted dash.
 */
export function StarStrip({ counts, level, max = 24, total, finished = 0, pending = 0, running = 0, quiet = 0 }: { counts: { clean: number; notice: number; dirty: number } | null | undefined; level?: HealthLevel | null; max?: number; total?: boolean; finished?: number; pending?: number; running?: number; quiet?: number }) {
  const all: StripCounts = { ...(counts ?? {}), none: finished, quiet, running, pending };
  const strip = stripStars(all, max);
  if (!strip.total && !counts) return <span className="star-strip star-strip-none muted">–</span>;
  const name = stripName(all);
  return (
    <span className="star-strip" data-level={level ?? undefined} data-scaled={strip.scaled ? "" : undefined} role="img" aria-label={name} title={name}>
      <span className="star-strip-stars" aria-hidden="true">
        {strip.levels.map((mark, i) => (
          <span key={i} className="strip-star" data-mark={mark} />
        ))}
      </span>
      {total ? (
        <span className="star-strip-total mono num" aria-hidden="true">
          {strip.total}
        </span>
      ) : null}
    </span>
  );
}
