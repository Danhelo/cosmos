import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

/** A key, as the keyboard help shows it. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={className}>{children}</kbd>;
}

/** A toggle shown as an icon (Pin, Star): aria-pressed, the label visible or only for assistive technology. */
export function IconToggle({ icon, label, pressed, onToggle, showLabel = true, pressedLabel, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "onClick"> & {
  icon: IconName;
  /** Its name, for example "Pin". */
  label: string;
  /** The label while pressed, for example "Pinned" (default: the label). */
  pressedLabel?: string;
  pressed: boolean;
  onToggle: (next: boolean) => void;
  showLabel?: boolean;
}) {
  const text = pressed ? (pressedLabel ?? label) : label;
  return (
    <button type="button" className={cx("btn", "btn-small", "icon-toggle", pressed && "btn-active", className)} aria-pressed={pressed} aria-label={showLabel ? undefined : label} title={showLabel ? undefined : text} onClick={() => onToggle(!pressed)} {...rest}>
      <Icon name={icon} size={14} />
      {showLabel ? <span>{text}</span> : null}
    </button>
  );
}
