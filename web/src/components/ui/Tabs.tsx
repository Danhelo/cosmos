import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { cx } from "./cx";
import { useSlidingMarker } from "./marker";

export type TabItem<T extends string = string> = {
  id: T;
  label: ReactNode;
  /** A count after the label (a neutral small badge). */
  count?: number;
  /** As links: where the tab goes (NavLink; active when the route matches, or when `end` matches exactly). */
  to?: string;
  end?: boolean;
};

/** The id of a button tab, for its panel's `aria-labelledby`: `${panelId}-tab-${id}`. */
export function tabId(panelId: string, id: string): string {
  return `${panelId}-tab-${id}`;
}

/**
 * Underline tabs, as links (items with `to`) or as buttons (a tablist: `value` and `onChange`, arrow keys move
 * between tabs). On overflow they scroll sideways behind an edge fade and keep the active tab in view. A button tab's id is
 * `tabId(panelId, id)` (with no panelId, a prefix unique to this list), so two lists never share an id. A marker
 * under the active tab slides to the new one (M9).
 */
export function Tabs<T extends string>({ items, value, onChange, label, panelId, className }: { items: TabItem<T>[]; value?: T; onChange?: (id: T) => void; /** The list's accessible name. */ label: string; /** Button tabs: the id prefix of their panels (`${panelId}-${id}`) and of the tabs themselves (`tabId`). */ panelId?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const ownId = useId();
  const idOf = (id: T) => tabId(panelId ?? ownId, id);
  useSlidingMarker(ref, "x");
  useEffect(() => {
    // scroll the strip only, never the page (scrollIntoView would move every scrolling ancestor)
    const strip = ref.current;
    const active = strip?.querySelector<HTMLElement>(".active");
    if (!strip || !active) return;
    const s = strip.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < s.left) strip.scrollLeft -= s.left - a.left;
    else if (a.right > s.right) strip.scrollLeft += a.right - s.right;
  }, [value]);
  useEffect(() => {
    // an edge fade on the side that is cut off (CSS reads data-overflow: start, end or both)
    const strip = ref.current;
    if (!strip) return;
    const update = () => {
      const max = strip.scrollWidth - strip.clientWidth;
      const start = strip.scrollLeft > 1;
      const end = strip.scrollLeft < max - 1;
      const side = start && end ? "both" : start ? "start" : end ? "end" : "";
      if (side) strip.dataset.overflow = side;
      else delete strip.dataset.overflow;
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [items.length]);
  const asLinks = items.every((t) => t.to !== undefined);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (asLinks || !onChange || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    const i = items.findIndex((t) => t.id === value);
    const next = items[(i + (event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    if (!next) return;
    event.preventDefault();
    onChange(next.id);
    document.getElementById(idOf(next.id))?.focus();
  };
  const count = (n?: number) => (n !== undefined ? <span className="tab-count num">{n}</span> : null);
  if (asLinks) {
    return (
      <nav ref={ref} className={cx("tabs", "ui-tabs", className)} aria-label={label}>
        {items.map((t) => (
          <NavLink key={t.id} to={t.to!} end={t.end} className={({ isActive }) => (isActive || t.id === value ? "active" : "")}>
            {t.label}
            {count(t.count)}
          </NavLink>
        ))}
        <span className="tabs-marker" aria-hidden="true" />
      </nav>
    );
  }
  return (
    <div ref={ref} className={cx("tabs", "ui-tabs", className)} role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={idOf(t.id)}
          aria-selected={t.id === value}
          aria-controls={panelId ? `${panelId}-${t.id}` : undefined}
          tabIndex={t.id === value ? 0 : -1}
          className={t.id === value ? "active" : ""}
          onClick={() => onChange?.(t.id)}
        >
          {t.label}
          {count(t.count)}
        </button>
      ))}
      <span className="tabs-marker" aria-hidden="true" />
    </div>
  );
}
