import type { ReactNode } from "react";
import { Command } from "../Command";
import { cx } from "./cx";
import { EmptyDrawing, type EmptyDrawingName } from "./EmptyDrawing";
import { Icon, type IconName } from "./Icon";

/**
 * Nothing to show: a still drawn constellation (`drawing`, spec 19 §2.5) or an icon in a circle, a title, one
 * muted line and an optional action (a button, or a command to copy). `inline` sits inside a panel; `page` is centred on its own. Dashed borders are for drop targets only.
 * `heading` makes the title a heading of that level (h1 when the empty state is the page's main content, as on
 * a not-found page), with the same look.
 */
export function EmptyState({ icon, drawing, title, children, action, command, variant = "inline", heading, className }: { icon?: IconName; /** A still drawing in the icon's box, in place of the icon. */ drawing?: EmptyDrawingName; title: ReactNode; /** One line of explanation. */ children?: ReactNode; action?: ReactNode; /** A shell command shown with a Copy button. */ command?: string; variant?: "inline" | "page"; heading?: "h1" | "h2" | "h3"; className?: string }) {
  const Title = heading ?? "p";
  return (
    <div className={cx("empty", "empty-state", `empty-state-${variant}`, className)}>
      {drawing ? (
        <span className="empty-state-icon" aria-hidden="true">
          <EmptyDrawing name={drawing} />
        </span>
      ) : icon ? (
        <span className="empty-state-icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
      ) : null}
      <Title className="empty-title">{title}</Title>
      {children ? <div className="empty-body">{children}</div> : null}
      {command ? <Command text={command} /> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
