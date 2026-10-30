import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonSize = "sm" | "md" | "lg";

type Common = {
  /** secondary (default), primary, ghost, danger (solid; only inside a confirmation) or danger-ghost (row actions). */
  variant?: ButtonVariant;
  /** sm 26px, md 30px (default), lg 36px. */
  size?: ButtonSize;
  /** An icon before the label. */
  icon?: IconName;
  /** Shows the icon alone; the label then goes to aria-label, which is required. */
  iconOnly?: boolean;
  children?: ReactNode;
};

// iconOnly needs a name for assistive technology
type Named = { iconOnly: true; "aria-label": string } | { iconOnly?: false };

export type ButtonProps = Common & Named & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Busy: disabled, with a spinner, announced as busy. */
  loading?: boolean;
};
export type ButtonLinkProps = Common & Named & Omit<LinkProps, "children">;

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  ghost: "btn-ghost",
  danger: "btn-danger btn-danger-solid",
  "danger-ghost": "btn-ghost btn-danger btn-danger-ghost",
};

/** The class names of a button (also for elements that only look like one, such as a `<summary>`). */
export function buttonClass({ variant = "secondary", size = "md", iconOnly = false }: { variant?: ButtonVariant; size?: ButtonSize; iconOnly?: boolean } = {}): string {
  return cx("btn", VARIANT_CLASS[variant], size === "sm" ? "btn-small btn-sm" : size === "lg" ? "btn-lg" : null, iconOnly && "btn-icon-only");
}

function content(icon: IconName | undefined, iconOnly: boolean | undefined, size: ButtonSize, children: ReactNode) {
  return (
    <>
      {icon ? <Icon name={icon} size={size === "sm" ? 14 : 16} /> : null}
      {iconOnly ? null : children}
    </>
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size = "md", icon, iconOnly, loading = false, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} className={cx(buttonClass({ variant, size, iconOnly }), loading && "btn-loading", className)} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      {content(icon, iconOnly, size, children)}
    </button>
  );
});

/** A link that looks like a button (react-router `Link`). */
export function ButtonLink({ variant, size = "md", icon, iconOnly, className, children, ...rest }: ButtonLinkProps) {
  return (
    <Link className={cx(buttonClass({ variant, size, iconOnly }), className)} {...rest}>
      {content(icon, iconOnly, size, children)}
    </Link>
  );
}
