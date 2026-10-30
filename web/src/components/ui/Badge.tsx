import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

export type Tone = "neutral" | "info" | "ok" | "notice" | "danger";

export type BadgeProps = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  /** neutral (default), info, ok, notice or danger. */
  tone?: Tone;
  /** soft (default: a status), outline (metadata and kinds; neutral only) or solid (counts that need action). */
  variant?: "soft" | "outline" | "solid";
  /** sm 18px or md 20px (default). */
  size?: "sm" | "md";
  /** A leading glyph. */
  glyph?: IconName;
  children?: ReactNode;
};

// Until A1 restyles .badge-<tone>, each tone borrows the look of today's badge with that meaning.
const TODAY: Record<Tone, string | null> = {
  neutral: null,
  info: "badge-new",
  ok: "outcome-applied",
  notice: "badge-warn",
  danger: "outcome-rejected",
};

/** A pill for status and metadata. It has no outer margin: its parent sets the gap. */
export function Badge({ tone = "neutral", variant = "soft", size = "md", glyph, className, children, ...rest }: BadgeProps) {
  return (
    <span className={cx("badge", `badge-${tone}`, `badge-${variant}`, `badge-${size}`, TODAY[tone], "num", className)} {...rest}>
      {glyph ? <Icon name={glyph} size={14} /> : null}
      {children}
    </span>
  );
}
