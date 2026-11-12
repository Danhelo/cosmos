import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { useDismiss } from "../../hooks";

const GUTTER = 12;

/** Where the panel opens: under the button lined up with its right edge (the default) or its left edge, or above
 * it lined up with its left edge (`up-start`, for a button at the bottom of the screen). */
export type PopoverPlacement = "down-end" | "down-start" | "up-start";

/**
 * The panel's left edge on screen: lined up with the anchor's right edge (`down-end`) or its left edge (the
 * `-start` placements), then moved as far as it takes to keep the 12px gutter on both sides of a `room`-wide
 * screen (the left gutter wins when the panel is wider than the screen allows).
 */
export function placeLeft(
  anchor: { left: number; right: number },
  width: number,
  room: number,
  placement: PopoverPlacement = "down-end",
): number {
  const start = placement === "down-end" ? anchor.right - width : anchor.left;
  return Math.max(GUTTER, Math.min(start, room - GUTTER - width));
}
const MENU_ITEMS = "[role=menu] :is([role=menuitem], [role=menuitemradio]):not([aria-disabled=true]):not(:disabled)";

/**
 * A button that opens a panel under it (a `<details>` menu, closed by a click outside, Escape or a link in
 * it; focus goes back to the button when what had it closes with the panel). The panel lines up with the
 * button's right edge (or, by `placement`, its left edge, under or above it), moved left or right as far as
 * it takes to stay on screen; its content is drawn only while open, so it loads what it shows on first open.
 * When the panel holds a menu (`role="menu"`), opening it moves focus to the menu's first item; with `menu`,
 * ArrowDown and ArrowUp on the button open it at the first and the last item too.
 */
export function Popover({
  label,
  title,
  ariaLabel,
  className = "",
  panelClassName = "",
  menu = false,
  placement = "down-end",
  children,
}: {
  label: ReactNode;
  title?: string;
  /** The button's accessible name, when its label is an icon only. */
  ariaLabel?: string;
  className?: string;
  panelClassName?: string;
  /** The panel is a Menu: the button says so (aria-haspopup) and the arrow keys open it. */
  menu?: boolean;
  /** `down-end` (default), `down-start`, or `up-start` (opens above the button). */
  placement?: PopoverPlacement;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useDismiss<HTMLDetailsElement>();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // bumps on every opening, so focus moves in even when a quick close and reopen leave `open` unchanged
  const [opened, setOpened] = useState(0);
  // which menu item takes focus once the panel is drawn: ArrowUp opens at the last one
  const focusOnOpen = useRef<"first" | "last">("first");
  // Closing takes the panel's content away: when focus was in it (an item was chosen), it goes back to the
  // button instead of falling to <body>; an item that moved focus elsewhere (a dialog, a field) keeps it there.
  const close = useCallback(() => {
    const details = ref.current;
    if (!details) return;
    const active = document.activeElement;
    const back = !active || active === document.body || details.contains(active);
    details.open = false;
    if (back) details.querySelector<HTMLElement>(":scope > summary")?.focus({ preventScroll: true });
  }, [ref]);
  const onToggle = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const isOpen = event.currentTarget.open;
    setOpen(isOpen);
    if (isOpen) setOpened((n) => n + 1);
  };
  const menuItems = () => [...(panel.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])];
  const onSummaryKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const details = ref.current;
    if (!details) return;
    const last = event.key === "ArrowUp";
    if (details.open) {
      const items = menuItems();
      if (!items.length) return;
      event.preventDefault();
      items[last ? items.length - 1 : 0]?.focus();
    } else if (menu) {
      event.preventDefault();
      focusOnOpen.current = last ? "last" : "first";
      details.open = true;
    }
  };

  // a menu: focus goes into it when it opens (the summary keeps it for any other panel)
  useLayoutEffect(() => {
    if (!open) return;
    const items = menuItems();
    const target = focusOnOpen.current === "last" ? items[items.length - 1] : items[0];
    focusOnOpen.current = "first";
    target?.focus({ preventScroll: true });
  }, [open, opened]);

  const place = useCallback(() => {
    const details = ref.current;
    const box = panel.current;
    if (!details || !box) return;
    const anchor = details.getBoundingClientRect();
    const width = box.offsetWidth;
    const room = document.documentElement.clientWidth;
    const left = placeLeft(anchor, width, room, placement);
    box.style.right = "auto";
    box.style.left = `${Math.round(left - anchor.left)}px`;
  }, [ref, placement]);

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
    <details ref={ref} className={`popover ${className}`} onToggle={onToggle}>
      <summary className="btn btn-small" title={title} aria-label={ariaLabel} aria-haspopup={menu ? "menu" : undefined} onKeyDown={onSummaryKey}>
        {label}
      </summary>
      <div ref={panel} className={`popover-panel ${placement === "up-start" ? "popover-up " : ""}${panelClassName}`}>
        {open ? children(close) : null}
      </div>
    </details>
  );
}
