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
 * row is too narrow for both); a muted meta line under it; an optional tabs row below. On phones the meta line
 * comes right under the title and the actions after it.
 */
export function PageHeader({ crumbs, title, badges, pin, actions, overflow, meta, tabs, className }: {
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
  /** Items of the meta line, joined with " · ". */
  meta?: ReactNode[];
  tabs?: ReactNode;
  className?: string;
}) {
  const items = (meta ?? []).filter((m) => m !== null && m !== undefined && m !== false && m !== "");
  return (
    <header className={cx("page-head", "page-header", className)}>
      <div className="page-header-main">
        {crumbs?.length ? <Crumbs items={crumbs} /> : null}
        <div className="page-header-title">
          <h1>
            {title}
            {badges}
          </h1>
          {pin || actions || overflow ? (
            <div className="head-actions">
              {pin}
              {actions}
              {overflow}
            </div>
          ) : null}
          {items.length ? (
            <p className="page-header-meta small muted">
              {items.map((m, i) => (
                <Fragment key={i}>
                  {i ? " · " : null}
                  {m}
                </Fragment>
              ))}
            </p>
          ) : null}
        </div>
      </div>
      {tabs ? <div className="page-header-tabs">{tabs}</div> : null}
    </header>
  );
}
