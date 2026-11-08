import { forwardRef, useCallback, useId, useLayoutEffect, useRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cx } from "./cx";
import { Icon } from "./Icon";

export type ControlSize = "sm" | "md" | "lg";
const sizeClass = (size: ControlSize | undefined) => (size && size !== "md" ? `control-${size}` : undefined);

/**
 * A labelled control: the label (12/500), the control, a hint and an error. The control is `children(id,
 * describedBy)` so it gets the label's id and the hint and error as its description.
 */
export function Field({ label, hint, error, className, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; className?: string; children: (id: string, describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("ui-field", error ? "field-invalid" : null, className)}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children(id, describedBy)}
      {hint ? (
        <p className="field-help" id={hintId}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field-error" id={errorId} role="alert">
          <Icon name="octagon-x" size={14} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & { size?: ControlSize }>(function Input({ size, className, ...rest }, ref) {
  return <input ref={ref} className={cx(sizeClass(size), className)} {...rest} />;
});

/** A select. Without a `title`, its title is the chosen option's text, so a value a narrow select cuts with an
 * ellipsis (the filter bar's, under a long L2 scenario) can still be read in full. */
export const Select = forwardRef<HTMLSelectElement, Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & { size?: ControlSize }>(function Select({ size, className, title, onChange, ...rest }, ref) {
  const own = useRef<HTMLSelectElement | null>(null);
  const retitle = (el: HTMLSelectElement | null) => {
    if (el && title === undefined) el.title = el.selectedOptions[0]?.text ?? "";
  };
  useLayoutEffect(() => retitle(own.current));
  const setRef = useCallback(
    (el: HTMLSelectElement | null) => {
      own.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref],
  );
  return (
    <select
      ref={setRef}
      className={cx(sizeClass(size), className)}
      title={title}
      onChange={(e) => {
        retitle(e.currentTarget);
        onChange?.(e);
      }}
      {...rest}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(props, ref) {
  return <textarea ref={ref} {...props} />;
});

/** A checkbox with its label. */
export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode }>(function Checkbox({ label, className, ...rest }, ref) {
  return (
    <label className={cx("check", className)}>
      <input ref={ref} type="checkbox" {...rest} />
      {label}
    </label>
  );
});
