import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";
import { Popover } from "./Popover";

export type MenuItem = {
  label: ReactNode;
  icon?: IconName;
  /** A key hint at the right (for example "?"). */
  kbd?: string;
  /** A destructive item (red label). */
  danger?: boolean;
  disabled?: boolean;
  /** One of: an action, an in-app route or an external URL (opens in a new tab). */
  onSelect?: () => void;
  to?: string;
  href?: string;
};
export type MenuEntry = MenuItem | "separator";

/**
 * A list of actions: items with an icon, a label, a key hint and a danger flag, and separators. Arrow keys,
 * Home and End move between items; choosing one calls `onClose`.
 */
export function Menu({ items, onClose, label, className }: { items: MenuEntry[]; onClose?: () => void; /** The menu's accessible name. */ label?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? [])];
    if (!all.length) return;
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      event.preventDefault();
      all[(n + all.length) % all.length]?.focus();
    };
    if (event.key === "ArrowDown") go(i + 1);
    else if (event.key === "ArrowUp") go(i < 0 ? all.length - 1 : i - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(all.length - 1);
  };
  return (
    <div ref={ref} className={cx("menu", "ui-menu", className)} role="menu" aria-label={label} onKeyDown={onKey}>
      {items.map((item, i) => {
        if (item === "separator") return <div key={`sep${i}`} className="menu-sep" role="separator" />;
        const body = (
          <>
            {item.icon ? <Icon name={item.icon} size={14} /> : null}
            <span className="menu-label">{item.label}</span>
            {item.kbd ? <kbd className="menu-kbd">{item.kbd}</kbd> : null}
          </>
        );
        const cls = cx("menu-item", item.danger && "menu-item-danger");
        const choose = () => {
          item.onSelect?.();
          onClose?.();
        };
        if (item.to && !item.disabled)
          return (
            <Link key={i} to={item.to} role="menuitem" className={cls} onClick={choose}>
              {body}
            </Link>
          );
        if (item.href && !item.disabled)
          return (
            <a key={i} href={item.href} role="menuitem" className={cls} target="_blank" rel="noopener noreferrer" onClick={choose}>
              {body}
            </a>
          );
        return (
          <button key={i} type="button" role="menuitem" className={cls} disabled={item.disabled} aria-disabled={item.disabled || undefined} onClick={choose}>
            {body}
          </button>
        );
      })}
    </div>
  );
}

/** The "⋯" button of a header or a row: an icon-only button that opens a Menu (focus moves to its first item;
 * ArrowDown or ArrowUp on the button opens it at the first or the last item; Escape returns to the button). */
export function OverflowMenu({ items, label = "More actions", className }: { items: MenuEntry[]; /** The button's and the menu's accessible name. */ label?: string; className?: string }) {
  return (
    <Popover label={<Icon name="more" />} ariaLabel={label} title={label} className={cx("overflow-menu", className)} panelClassName="overflow-menu-panel" menu>
      {(close) => <Menu items={items} onClose={close} label={label} />}
    </Popover>
  );
}
