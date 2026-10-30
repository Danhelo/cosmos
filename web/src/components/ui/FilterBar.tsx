import type { ReactNode } from "react";
import { Button } from "./Button";
import { cx } from "./cx";
import { FilterChip } from "./FilterChip";
import { Icon } from "./Icon";
import { Popover } from "./Popover";

export type ActiveFilter = { key: string; label: ReactNode; onRemove: () => void };

/**
 * The filters of a list page: the text query, up to four inline controls, "More filters (n)" for the rest, the
 * active filters as removable chips, and Clear in the same place every time. Under 720px everything but the
 * query goes behind a "Filters (n)" button.
 */
export function FilterBar({ query, controls, more, moreCount = 0, active = [], onClear, label = "Filters", className }: {
  /** The text query control (stays visible on phones). */
  query?: ReactNode;
  /** Up to four inline controls. */
  controls?: ReactNode;
  /** The rest, in the "More filters" popover. */
  more?: ReactNode;
  /** How many of the "more" filters are set. */
  moreCount?: number;
  active?: ActiveFilter[];
  onClear?: () => void;
  /** The bar's accessible name. */
  label?: string;
  className?: string;
}) {
  return (
    <div className={cx("filter-bar", className)} role="search" aria-label={label}>
      <div className="filters filter-bar-row">
        <span className="filter-bar-label small muted">
          <Icon name="filter" size={14} /> Filters
        </span>
        {query}
        {controls}
        {more ? (
          <Popover label={`More filters${moreCount ? ` (${moreCount})` : ""}`} className="filter-bar-more">
            {() => <div className="filter-bar-more-body">{more}</div>}
          </Popover>
        ) : null}
        {onClear ? (
          <Button variant="ghost" size="sm" className="filter-bar-clear" disabled={!active.length && !moreCount} onClick={onClear}>
            Clear
          </Button>
        ) : null}
      </div>
      {active.length ? (
        <div className="filter-bar-active chip-list">
          {active.map((f) => (
            <FilterChip key={f.key} active onRemove={f.onRemove}>
              {f.label}
            </FilterChip>
          ))}
        </div>
      ) : null}
    </div>
  );
}
