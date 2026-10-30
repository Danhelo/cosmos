import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { cx } from "./cx";

export type TabItem<T extends string = string> = {
  id: T;
  label: ReactNode;
  /** A count after the label (a neutral small badge). */
  count?: number;
  /** As links: where the tab goes (NavLink; active when the route matches, or when `end` matches exactly). */
  to?: string;
  end?: boolean;
};

/**
 * Underline tabs, as links (items with `to`) or as buttons (a tablist: `value` and `onChange`, arrow keys move
 * between tabs). On overflow they scroll sideways and keep the active tab in view.
 */
export function Tabs<T extends string>({ items, value, onChange, label, panelId, className }: { items: TabItem<T>[]; value?: T; onChange?: (id: T) => void; /** The list's accessible name. */ label: string; /** Button tabs: the id prefix of their panels (`${panelId}-${id}`). */ panelId?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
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
  const asLinks = items.every((t) => t.to !== undefined);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (asLinks || !onChange || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    const i = items.findIndex((t) => t.id === value);
    const next = items[(i + (event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    if (!next) return;
    event.preventDefault();
    onChange(next.id);
    ref.current?.querySelector<HTMLElement>(`#tab-${next.id}`)?.focus();
  };
  const count = (n?: number) => (n !== undefined ? <span className="tab-count num">{n}</span> : null);
  if (asLinks) {
    return (
      <nav ref={ref} className={cx("tabs", className)} aria-label={label}>
        {items.map((t) => (
          <NavLink key={t.id} to={t.to!} end={t.end} className={({ isActive }) => (isActive || t.id === value ? "active" : "")}>
            {t.label}
            {count(t.count)}
          </NavLink>
        ))}
      </nav>
    );
  }
  return (
    <div ref={ref} className={cx("tabs", className)} role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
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
    </div>
  );
}
