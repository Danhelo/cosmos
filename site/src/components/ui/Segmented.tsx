// Written for this site after the 21st.dev "Segmented Control" by ddoemonn (https://21st.dev/@ddoemonn/components/segmented-control): its code could not be fetched, so nothing is copied from it.
import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { cn } from "@/lib/utils";

const EASE = [0.2, 0.8, 0.2, 1] as const;

export type SegmentedOption<T extends string> = {
  id: T;
  label: ReactNode;
  /** The accessible name, when the visible label is not enough. */
  name?: string;
};

type SegmentedProps<T extends string> = {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Names the group for assistive technology. */
  label: string;
  mono?: boolean;
  /** Names the element the choice changes. */
  controls?: string;
  className?: string;
};

/**
 * One row of text choices on a hairline at every width; a one-pixel rule slides to the chosen one.
 * It is a radio group: one tab stop, and the arrow keys move the choice. A row too long for its
 * column scrolls sideways and fades at the edge that has more.
 */
export function Segmented<T extends string>({ options, value, onChange, label, mono, controls, className }: SegmentedProps<T>) {
  const reduced = useReducedMotion() ?? false;
  const rule = useId();
  const row = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const read = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, []);

  const choose = (index: number) => {
    onChange(options[index].id);
    const el = row.current;
    const button = buttons.current[index];
    if (!el || !button || el.scrollWidth <= el.clientWidth) return;
    // Only the row moves: the page must not scroll because a choice was made.
    const left = button.offsetLeft - (el.clientWidth - button.offsetWidth) / 2;
    el.scrollTo({ left, behavior: reduced ? "auto" : "smooth" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = options.length - 1;
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next < 0) return;
    event.preventDefault();
    choose(next);
    buttons.current[next]?.focus({ preventScroll: true });
  };

  const mask =
    more.left || more.right
      ? `linear-gradient(to right, ${more.left ? "transparent" : "black"}, black 36px, black calc(100% - 36px), ${more.right ? "transparent" : "black"})`
      : undefined;

  return (
    <div className={cn("relative w-full", className)}>
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-line" />
      {/* The row reaches 12px past the column on both sides, so a focus ring at either end is not cut. */}
      <div
        ref={row}
        role="radiogroup"
        aria-label={label}
        className={cn(
          "relative -mx-3 flex gap-x-5 overflow-x-auto overscroll-x-contain px-3 min-[480px]:gap-x-7",
          "snap-x snap-proximity scroll-px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      >
        {options.map((option, index) => {
          const checked = option.id === value;
          return (
            <button
              key={option.id}
              ref={(el) => {
                buttons.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={option.name}
              aria-controls={controls}
              tabIndex={checked ? 0 : -1}
              onClick={() => choose(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={cn(
                "relative flex h-11 min-w-11 shrink-0 cursor-pointer snap-start items-center text-left text-[14px] leading-none whitespace-nowrap",
                "transition-colors duration-200 ease-out-soft motion-reduce:transition-none",
                // The target reaches into the gaps on either side of the words, and the focus ring is drawn on it.
                "before:absolute before:inset-y-1.5 before:-inset-x-3 before:rounded-lg before:content-['']",
                "focus-visible:outline-none focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-accent",
                mono ? "font-mono text-[13px] tabular-nums" : "font-sans font-medium tracking-[-0.005em]",
                checked ? "text-fg" : "text-muted hover:text-fg-2",
              )}
            >
              {checked && (
                <motion.span
                  layoutId={rule}
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-px bg-fg"
                  transition={reduced ? { duration: 0 } : { duration: 0.35, ease: EASE }}
                />
              )}
              <span className="relative">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
