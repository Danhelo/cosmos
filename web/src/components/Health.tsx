import type { MouseEvent } from "react";
import type { Conclusion, HealthLevel, LevelCounts } from "../api";
import { CONCLUSION_LABEL, conclusionLevel, LEVEL_HINT, LEVEL_LABEL, LEVELS, levelCount, levelCountsText } from "../lib/health";

/** A level's shape, so it never rests on colour alone: a circle with a check, a triangle, an octagon with a cross. */
export function HealthIcon({ level, size = 12 }: { level: HealthLevel; size?: number }) {
  return (
    <svg className={`health-icon health-icon-${level}`} viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      {level === "clean" ? (
        <>
          <circle cx="8" cy="8" r="7.25" fill="currentColor" />
          <path d="M4.6 8.3 7 10.6l4.4-4.9" fill="none" className="health-glyph" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : level === "notice" ? (
        <>
          <path d="M8 1.2c.5 0 .9.25 1.15.68l6.2 10.9c.5.88-.13 1.97-1.15 1.97H1.8c-1.02 0-1.65-1.1-1.15-1.97l6.2-10.9A1.3 1.3 0 0 1 8 1.2Z" fill="currentColor" />
          <path d="M8 5.6v3.9" fill="none" className="health-glyph" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="8" cy="12" r="1.05" className="health-glyph-dot" />
        </>
      ) : (
        <>
          <path d="M5.2.9h5.6l4.3 4.3v5.6l-4.3 4.3H5.2L.9 10.8V5.2Z" fill="currentColor" strokeLinejoin="round" />
          <path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" fill="none" className="health-glyph" strokeWidth="1.9" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/** The kit's name for a level's shape (HealthIcon). */
export const HealthGlyph = HealthIcon;

/** A level (unflagged, warning, problem: LEVEL_LABEL), with its icon and a hint. */
export function HealthBadge({ level, label, title, large }: { level: HealthLevel; label?: string; title?: string; large?: boolean }) {
  return (
    <span className={`badge health-badge health-${level}${large ? " health-badge-lg" : ""}`} title={title ?? LEVEL_HINT[level]}>
      <HealthIcon level={level} size={large ? 15 : 12} />
      {label ?? LEVEL_LABEL[level]}
    </span>
  );
}

/** A comparison's conclusion (pass / notice / fail) as a badge in the colours of the level it means. */
export function ConclusionBadge({ conclusion, large }: { conclusion: Conclusion; large?: boolean }) {
  const hint = conclusion === "fail" ? "A fail rule fired: the head run regressed." : conclusion === "notice" ? "Some rules raised a warning." : "No rule fired.";
  return <HealthBadge level={conclusionLevel(conclusion)} label={CONCLUSION_LABEL[conclusion]} title={hint} large={large} />;
}

/**
 * How many samples are clean, notice and dirty, as one stacked bar. It stretches to its container (in a row,
 * the room its neighbours leave, at least 64px); `wide` spans the container at 8px high (a panel's bar);
 * `compact` is 64px (table rows).
 */
export function HealthBar({ counts, wide, compact }: { counts: LevelCounts; wide?: boolean; compact?: boolean }) {
  const total = counts.clean + counts.notice + counts.dirty;
  const text = levelCountsText(counts);
  return (
    <span className={`health-bar${wide ? " health-bar-wide" : ""}${compact ? " health-bar-compact" : ""}`} role="img" aria-label={text} title={text}>
      {total
        ? LEVELS.filter((level) => counts[level]).map((level) => <span key={level} className={`health-seg health-seg-${level}`} style={{ flexGrow: counts[level] }} />)
        : null}
    </span>
  );
}

/** The counts that are not zero, worst first: “2 problems · 1 warning”, or “none flagged”. */
export function HealthCounts({ counts }: { counts: LevelCounts }) {
  const parts = (["dirty", "notice"] as const).filter((level) => counts[level]);
  if (!parts.length) return <span className="health-counts muted">{counts.clean ? "none flagged" : "no samples"}</span>;
  return (
    <span className="health-counts">
      {parts.map((level, i) => (
        <span key={level} className={`health-count-${level}`}>
          {i ? " · " : ""}
          {levelCount(level, counts[level])}
        </span>
      ))}
    </span>
  );
}

/** A link to an element on this page that opens it first when it is a closed <details>. */
export function revealOnPage(event: MouseEvent<HTMLAnchorElement>, id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  event.preventDefault();
  if (target instanceof HTMLDetailsElement) target.open = true;
  target.scrollIntoView({ behavior: "auto", block: "center" });
  // the router keeps its entry key in the state: passing it on keeps this entry its saved place on Back
  window.history.replaceState(window.history.state, "", `#${id}`);
}
