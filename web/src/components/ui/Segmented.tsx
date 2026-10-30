import { cx } from "./cx";

export type SegmentedOption<T extends string> = { value: T; label: string; title?: string; disabled?: boolean };

/** Mutually exclusive view modes (not filters, not navigation). */
export function Segmented<T extends string>({ options, value, onChange, label, className }: { options: SegmentedOption<T>[]; value: T; onChange: (value: T) => void; /** The group's accessible name. */ label: string; className?: string }) {
  return (
    <div className={cx("segmented", className)} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? "active" : ""} aria-pressed={o.value === value} title={o.title} disabled={o.disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
