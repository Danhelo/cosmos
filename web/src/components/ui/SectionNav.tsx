import { NavLink, useNavigate } from "react-router-dom";
import { cx } from "./cx";

export type SectionNavItem = {
  /** Where the item goes. */
  to: string;
  label: string;
  count?: number;
  /** The group label it sits under (items of a group stay together, in order). */
  group?: string;
  /** Active only on an exact match of `to`. */
  end?: boolean;
  /** Also active on these paths (for example a sub-page that keeps its parent item active). */
  also?: string[];
};

/**
 * A vertical section nav for settings-like pages: optional group labels, the active item marked. Under 720px
 * the same items are a native select (both are rendered; CSS shows one).
 */
export function SectionNav({ items, label, current, className }: { items: SectionNavItem[]; /** The nav's accessible name. */ label: string; /** The current path, for `also` and the phone select. */ current?: string; className?: string }) {
  const navigate = useNavigate();
  const groups: { name?: string; items: SectionNavItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  const isAlso = (item: SectionNavItem) => !!current && !!item.also?.some((p) => current === p || current.startsWith(`${p}/`));
  const selected = items.find((i) => current === i.to || isAlso(i))?.to ?? items.find((i) => current?.startsWith(i.to))?.to ?? "";
  return (
    <nav className={cx("section-nav", className)} aria-label={label}>
      {groups.map((g, gi) => (
        <div key={g.name ?? `g${gi}`} className="section-nav-group">
          {g.name ? <div className="section-nav-label side-heading">{g.name}</div> : null}
          <ul className="section-nav-list">
            {g.items.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to} end={item.end} className={({ isActive }) => (isActive || isAlso(item) ? "active" : "")}>
                  <span>{item.label}</span>
                  {item.count !== undefined ? <span className="facet-count num">{item.count}</span> : null}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <select className="section-nav-select" aria-label={label} value={selected} onChange={(e) => navigate(e.target.value)}>
        {groups.map((g, gi) =>
          g.name ? (
            <optgroup key={g.name} label={g.name}>
              {g.items.map((item) => (
                <option key={item.to} value={item.to}>
                  {item.label}
                </option>
              ))}
            </optgroup>
          ) : (
            g.items.map((item) => (
              <option key={`${gi}-${item.to}`} value={item.to}>
                {item.label}
              </option>
            ))
          ),
        )}
      </select>
    </nav>
  );
}
