import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";
import type { Tone } from "./Badge";

const ICON: Record<Exclude<Tone, "neutral">, IconName> = { info: "info", ok: "circle-check", notice: "triangle", danger: "octagon-x" };

/** A message in the flow of the page: info, ok, notice or danger, with an icon and an optional title. */
export function Callout({ tone = "info", title, icon, lg = false, role, className, children }: { tone?: Exclude<Tone, "neutral">; title?: ReactNode; /** Another icon than the tone's. */ icon?: IconName; /** The large variant, for verdicts. */ lg?: boolean; role?: "alert" | "status" | "note"; className?: string; children?: ReactNode }) {
  return (
    <div className={cx("callout", `callout-${tone}`, lg && "callout-lg", className)} role={role ?? (tone === "danger" ? "alert" : undefined)}>
      <Icon name={icon ?? ICON[tone]} className="callout-icon" />
      <div className="callout-body">
        {title ? <strong className="callout-title">{title}</strong> : null}
        {children}
      </div>
    </div>
  );
}
