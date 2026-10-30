import type { HTMLAttributes, ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "./cx";

export type PanelProps = Omit<HTMLAttributes<HTMLElement>, "title"> & {
  /** The header's title (13/600). */
  title?: ReactNode;
  /** The title's id, for aria-labelledby. */
  titleId?: string;
  /** Muted meta after the title. */
  meta?: ReactNode;
  /** Actions at the header's right. */
  actions?: ReactNode;
  /** No body padding (tables). */
  flush?: boolean;
  /** The element: section (default) or div. */
  as?: "section" | "div";
  children?: ReactNode;
};

/** A flat surface with an optional header (title, meta, actions). */
export function Panel({ title, titleId, meta, actions, flush = false, as = "section", className, children, ...rest }: PanelProps) {
  const Tag = as;
  return (
    <Tag className={cx("panel", flush && "panel-flush", className)} aria-labelledby={title && titleId ? titleId : undefined} {...rest}>
      {title || actions ? (
        <div className="panel-title-row">
          {title ? (
            <h2 className="panel-title" id={titleId}>
              {title}
              {meta ? <span className="panel-meta muted small">{meta}</span> : null}
            </h2>
          ) : null}
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </Tag>
  );
}

/** A panel that is one link as a whole (project cards, highlight cards, report rows). */
export function Card({ to, className, children, ...rest }: { to: string; className?: string; children: ReactNode } & Omit<HTMLAttributes<HTMLAnchorElement>, "children">) {
  return (
    <Link to={to} className={cx("panel", "card", className)} {...rest}>
      {children}
    </Link>
  );
}
