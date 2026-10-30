import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDismiss } from "../../hooks";

const GUTTER = 12;

/**
 * A button that opens a panel under it (a `<details>` menu, closed by a click outside, Escape or a link in
 * it). The panel lines up with the button's right edge, moved left or right as far as it takes to stay on
 * screen; its content is drawn only while open, so it loads what it shows on first open.
 */
export function Popover({
  label,
  title,
  ariaLabel,
  className = "",
  panelClassName = "",
  children,
}: {
  label: ReactNode;
  title?: string;
  /** The button's accessible name, when its label is an icon only. */
  ariaLabel?: string;
  className?: string;
  panelClassName?: string;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useDismiss<HTMLDetailsElement>();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    if (ref.current) ref.current.open = false;
  }, [ref]);

  const place = useCallback(() => {
    const details = ref.current;
    const box = panel.current;
    if (!details || !box) return;
    const anchor = details.getBoundingClientRect();
    const width = box.offsetWidth;
    const room = document.documentElement.clientWidth;
    const left = Math.max(GUTTER, Math.min(anchor.right - width, room - GUTTER - width));
    box.style.right = "auto";
    box.style.left = `${Math.round(left - anchor.left)}px`;
  }, [ref]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    // the content loads after opening: keep it on screen as it grows
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, place]);

  return (
    <details ref={ref} className={`popover ${className}`} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="btn btn-small" title={title} aria-label={ariaLabel}>
        {label}
      </summary>
      <div ref={panel} className={`popover-panel ${panelClassName}`}>
        {open ? children(close) : null}
      </div>
    </details>
  );
}
