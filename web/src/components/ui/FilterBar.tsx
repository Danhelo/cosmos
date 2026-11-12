import { useState, type ReactNode } from "react";
import { Button } from "./Button";
import { cx } from "./cx";
import { Sheet } from "./Dialog";
import { FilterChip } from "./FilterChip";
import { Icon } from "./Icon";
import { PHONE_QUERY, useMediaQuery } from "./media";
import { Popover } from "./Popover";

export type ActiveFilter = { key: string; label: ReactNode; onRemove: () => void };

/**
 * The filters of a list page: the text query, up to four inline controls, "More filters (n)" for the rest, the
 * active filters as removable chips, and Clear at the end of the row, shown only while a filter is set (pass
 * `onClear` only then). Under 720px only the query stays in the page, beside a "Filters (n)" button that opens
 * a sheet with the controls, the rest and Clear.
 */
export function FilterBar({ query, controls, more, moreCount = 0, active = [], onClear, label = "Filters", count, className }: {
  /** The text query control (stays visible on phones). */
  query?: ReactNode;
  /** Up to four inline controls. */
  controls?: ReactNode;
  /** The rest, in the "More filters" popover (in the sheet on phones). */
  more?: ReactNode;
  /** How many of the "more" filters are set. */
  moreCount?: number;
  active?: ActiveFilter[];
  onClear?: () => void;
  /** The bar's accessible name, and the phone sheet's title. */
  label?: string;
  /** How many filters are set, for the phone button "Filters (n)" (default: the active chips, else moreCount). */
  count?: number;
  className?: string;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const set = count ?? (active.length || moreCount);
  const clear = onClear ? (
    <Button
      variant="ghost"
      size="sm"
      className="filter-bar-clear"
      disabled={!active.length && !moreCount && !set}
      onClick={(e) => {
        // Clear turns itself off: the keyboard goes on to the first filter field of the bar (or of the sheet)
        const scope = e.currentTarget.closest("[role=dialog], [role=search]");
        onClear();
        window.setTimeout(() => {
          const now = document.activeElement;
          if (now && now !== document.body && !(now as HTMLButtonElement).disabled) return;
          scope?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)")?.focus();
        });
      }}
    >
      Clear
    </Button>
  ) : null;
  const chips = active.length ? (
    <div className="filter-bar-active chip-list">
      {active.map((f) => (
        <FilterChip key={f.key} active onRemove={f.onRemove}>
          {f.label}
        </FilterChip>
      ))}
    </div>
  ) : null;

  if (phone) {
    const hasSheet = !!(controls || more);
    return (
      <div className={cx("filter-bar", "filter-bar-compact", className)} role="search" aria-label={label}>
        <div className="filter-bar-phone">
          {query ? <div className="filter-bar-query">{query}</div> : null}
          {hasSheet ? (
            <Button icon="filter" className="filter-bar-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
              Filters{set ? <span className="num"> ({set})</span> : null}
            </Button>
          ) : null}
        </div>
        {chips}
        {hasSheet ? (
          <Sheet
            open={open}
            onClose={() => setOpen(false)}
            title={label}
            icon="filter"
            footer={
              <>
                {clear}
                <Button variant="primary" onClick={() => setOpen(false)}>
                  Show results
                </Button>
              </>
            }
          >
            <div className="filter-bar-sheet-body">
              {controls}
              {more ? <div className="filter-bar-sheet-section">{more}</div> : null}
            </div>
          </Sheet>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cx("filter-bar", className)} role="search" aria-label={label}>
      <div className="filters filter-bar-row">
        <span className="filter-bar-label">
          <Icon name="filter" size={14} /> Filters
        </span>
        {query ? <div className="filter-bar-query">{query}</div> : null}
        {controls}
        {more ? (
          <Popover label={`More filters${moreCount ? ` (${moreCount})` : ""}`} className="filter-bar-more">
            {() => <div className="filter-bar-more-body">{more}</div>}
          </Popover>
        ) : null}
        {clear}
      </div>
      {chips}
    </div>
  );
}
