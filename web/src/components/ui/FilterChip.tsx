import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { TagColor } from "../../api";
import { cx } from "./cx";
import { Icon } from "./Icon";

export type FilterChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Selected: a soft accent fill and border, never a ring (rings mean keyboard focus). */
  active?: boolean;
  /** A count after the label, in tabular figures. */
  count?: number;
  /** While the count loads: the width of this many figures, held empty, so the chip does not grow when it lands. */
  countHeld?: number;
  /** A tag colour's dot before the label. */
  dot?: TagColor;
  /** Adds a × that removes the filter (with its own 24px hit area). */
  onRemove?: () => void;
  /** The ×'s accessible name; default "Remove <label>" when the label is a string. */
  removeLabel?: string;
  children: ReactNode;
};

/** A pill that toggles one filter value (or shows an active filter that can be removed). */
export function FilterChip({ active = false, count, countHeld, dot, onRemove, removeLabel, className, children, type = "button", ...rest }: FilterChipProps) {
  const chip = (
    <button type={type} className={cx("chip", "filter-chip", active && "filter-chip-active", className)} aria-pressed={onRemove ? undefined : active} {...rest}>
      {dot ? <span className={cx("chip-dot", `tag-dot-${dot}`)} aria-hidden="true" /> : null}
      <span className="filter-chip-label">{children}</span>
      {count !== undefined ? (
        <span className="filter-chip-count num">{count}</span>
      ) : countHeld ? (
        <span className="filter-chip-count num filter-chip-count-held" aria-hidden="true">
          {"0".repeat(countHeld)}
        </span>
      ) : null}
    </button>
  );
  if (!onRemove) return chip;
  return (
    <span className={cx("filter-chip-removable", active && "filter-chip-active")}>
      {chip}
      <button type="button" className="filter-chip-remove" onClick={onRemove} aria-label={removeLabel ?? (typeof children === "string" ? `Remove ${children}` : "Remove")}>
        <Icon name="x" size={14} />
      </button>
    </span>
  );
}
