import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "./cx";

export type Crumb = { label: ReactNode; to?: string };

/** Where the page sits: 12px muted links with › between them; the last one is the page itself, not a link. */
export function Crumbs({ items, className }: { items: Crumb[]; className?: string }) {
  if (!items.length) return null;
  return (
    <nav className={cx("crumbs", className)} aria-label="Breadcrumbs">
      {items.map((c, i) => {
        const last = i === items.length - 1;
        return (
          <Fragment key={i}>
            {i ? (
              <span className="crumb-sep" aria-hidden="true">
                {" › "}
              </span>
            ) : null}
            {c.to && !last ? <Link to={c.to}>{c.label}</Link> : <span aria-current={last ? "page" : undefined}>{c.label}</span>}
          </Fragment>
        );
      })}
    </nav>
  );
}

/**
 * The top of a page: crumbs; the title row, with the h1 and its inline badges on the left and the pin toggle,
 * at most two actions and an overflow menu on the right of the same row (they wrap under the title when the
 * row is too narrow for both); a muted meta line under it; an optional tabs row below. The source order (and
 * so the reading and focus order) is title, meta line, actions on every width; on phones the actions come
 * after the meta line too, unless the header is `compact`. The `aside` (the side panel's toggle) comes after the
 * actions, apart from them, at the row's end.
 */
export function PageHeader({ crumbs, title, badges, pin, actions, overflow, aside, meta, metaLoading = false, live = false, tabs, compact = false, className }: {
  crumbs?: Crumb[];
  title: ReactNode;
  /** Inline after the title. */
  badges?: ReactNode;
  /** An IconToggle (Pin, Star). */
  pin?: ReactNode;
  /** At most two visible actions. */
  actions?: ReactNode;
  /** An OverflowMenu for the rest. */
  overflow?: ReactNode;
  /** The side panel's toggle: after the actions, never among them. */
  aside?: ReactNode;
  /** Items of the meta line, joined with " · ". */
  meta?: ReactNode[];
  /** The meta line's items are still loading (a list's count): the line is held, empty, so what sits under the
   * header stays put when they land. */
  metaLoading?: boolean;
  /** The meta line is a polite status region (a list's result count): a screen reader hears it change as the
   * filters change. It is in the page from the start, so the first count is announced too. */
  live?: boolean;
  tabs?: ReactNode;
  /** One short action (Export, New project…): on phones it stays on the title's row, above the meta line. */
  compact?: boolean;
  className?: string;
}) {
  const items = (meta ?? []).filter((m) => m !== null && m !== undefined && m !== false && m !== "");
  return (
    <header className={cx("page-head", "page-header", compact && "page-header-compact", className)}>
      <div className="page-header-main">
        {crumbs?.length ? <Crumbs items={crumbs} /> : null}
        <div className="page-header-title">
          <h1>
            {title}
            {badges}
          </h1>
          {items.length || live || metaLoading ? (
            <p className="page-header-meta small muted" role={live ? "status" : undefined}>
              {items.length || !metaLoading
                ? items.map((m, i) => (
                    <Fragment key={i}>
                      {i ? " · " : null}
                      {m}
                    </Fragment>
                  ))
                : "\u00a0"}
            </p>
          ) : null}
          {pin || actions || overflow ? (
            <div className="head-actions">
              {pin}
              {actions}
              {overflow}
            </div>
          ) : null}
          {aside ? <span className="head-aside">{aside}</span> : null}
        </div>
      </div>
      {tabs ? <div className="page-header-tabs">{tabs}</div> : null}
    </header>
  );
}
