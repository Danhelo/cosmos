import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { Skeleton } from "./Skeleton";

export type Facet = {
  value: string;
  label: ReactNode;
  count?: number;
  /** Marks a count that needs someone's action (items waiting for review): a solid accent count. */
  alert?: boolean;
};

export type SavedFacet = { id: string | number; label: ReactNode; /** Whether new matches notify. */ notify?: boolean; onToggleNotify?: () => void; onRemove?: () => void };

/**
 * The left rail of a list page: one section of values with counts (the active one marked), and optionally the
 * saved searches with a bell toggle.
 */
export function FacetList({ label, facets, value, onPick, saved, savedValue, onPickSaved, savedLoading, loading, className }: {
  /** The section label (also the group's accessible name). */
  label: string;
  facets: Facet[];
  /** The active value ("" or undefined: none). */
  value?: string;
  onPick: (value: string | undefined) => void;
  saved?: SavedFacet[];
  savedValue?: string | number;
  onPickSaved?: (id: string | number) => void;
  /** While the saved searches load: their heading and this many rows of still shapes. */
  savedLoading?: number;
  /** While the values load: this many rows of still shapes in place of the list, so what sits under the
   * section stays put when they land. */
  loading?: number;
  className?: string;
}) {
  return (
    <section className={cx("facet-section", className)} aria-label={label}>
      <h2 className="side-heading">{label}</h2>
      {loading ? (
        <Skeleton variant="rows" rows={loading} label={`Loading ${label.toLowerCase()}`} className="facet-skeleton" />
      ) : (
        <ul className="pick-list facet-list">
          {facets.map((f) => (
            <li key={f.value}>
              <button type="button" className={f.value === value ? "active" : ""} aria-pressed={f.value === value} onClick={() => onPick(f.value === value ? undefined : f.value)}>
                <span className="facet-value">{f.label}</span>
                {f.count !== undefined ? <span className={cx("facet-count", "num", f.alert && "facet-count-action")}>{f.count}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {savedLoading ? (
        <>
          <h2 className="side-heading">Saved</h2>
          <Skeleton variant="rows" rows={savedLoading} label="Loading saved searches" className="facet-skeleton" />
        </>
      ) : saved?.length ? (
        <>
          <h2 className="side-heading">Saved</h2>
          <ul className="pick-list facet-saved">
            {saved.map((s) => (
              <li key={s.id} className={s.id === savedValue ? "current" : ""}>
                <button type="button" className={s.id === savedValue ? "active" : ""} onClick={() => onPickSaved?.(s.id)}>
                  <span className="facet-value">{s.label}</span>
                </button>
                {s.onToggleNotify ? (
                  <button type="button" className={cx("saved-bell", s.notify && "on")} aria-pressed={!!s.notify} aria-label={s.notify ? "Stop notifying" : "Notify me of new matches"} onClick={s.onToggleNotify}>
                    <Icon name="bell" size={14} />
                  </button>
                ) : null}
                {s.onRemove ? (
                  <button type="button" className="saved-remove" aria-label="Remove this saved search" onClick={s.onRemove}>
                    <Icon name="x" size={14} />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
