// Written for this site. The 21st.dev "Interfaces Button" (https://21st.dev/@jshguo/components/interfaces-button)
// was the reference for the variant structure; its code could not be fetched, so nothing is copied from it.
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

export type ButtonVariant = "primary" | "secondary";

const base =
  "inline-flex h-12 shrink-0 items-center justify-center rounded-full px-7 font-sans text-[16px] font-medium " +
  "leading-none tracking-[-0.005em] whitespace-nowrap select-none " +
  "transition-[background-color,border-color,color,transform] duration-200 ease-out-soft " +
  "active:scale-[0.97] active:duration-75 motion-reduce:transition-none motion-reduce:active:scale-100";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-ink text-bg hover:bg-fg active:bg-fg-2",
  secondary:
    "border border-line-strong bg-bg/60 text-fg hover:border-muted hover:bg-fg/[0.06] active:bg-fg/[0.1]",
};

/** The pill button's classes, for an element that is not a Button (a router link, a summary). */
export function buttonClass(variant: ButtonVariant = "primary", className?: string) {
  return cn(base, variants[variant], className);
}

type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
type NativeButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { href?: undefined };

export type ButtonProps = { variant?: ButtonVariant } & (AnchorProps | NativeButtonProps);

/** A 48px pill. With `href` it is a link, otherwise a button. */
export function Button({ variant = "primary", className, ...props }: ButtonProps) {
  if (props.href !== undefined) {
    return <a {...props} className={buttonClass(variant, className)} />;
  }
  return <button type="button" {...props} className={buttonClass(variant, className)} />;
}
