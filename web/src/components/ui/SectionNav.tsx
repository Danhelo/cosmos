import { Link, useLocation, useNavigate } from "react-router-dom";
import { cx } from "./cx";

export type SectionNavItem = {
  /** Where the item goes. */
  to: string;
  label: string;
  count?: number;
  /** Marks the count as one that needs someone's action (requests, new reports): a solid accent count, as in
   * FacetList and CountBadge `needsAction`. */
  alert?: boolean;
  /** The group label it sits under (items of a group stay together, in order). */
  group?: string;
  /** Active only on an exact match of `to`. */
  end?: boolean;
  /** Also active on these paths (for example a sub-page that keeps its parent item active). */
  also?: string[];
};

/** Whether `path` is `to` or a page under it (a whole path segment: /admin matches /admin/users, not /admins). */
const under = (path: string, to: string) => path === to || path.startsWith(to.endsWith("/") ? to : `${to}/`);

/**
 * The item a path selects, in the links (class `active`, `aria-current="page"`) and the phone select alike: an
 * exact match first, then an item's `also` paths, then the item whose `to` is the longest prefix of the path,
 * leaving out the `end` items (those match exactly only). "" when none does.
 */
export function sectionNavSelected(items: SectionNavItem[], current: string | undefined): string {
  if (!current) return "";
  const exact = items.find((i) => current === i.to || i.also?.some((p) => under(current, p)));
  if (exact) return exact.to;
  const prefix = items.filter((i) => !i.end && under(current, i.to)).sort((a, b) => b.to.length - a.to.length)[0];
  return prefix?.to ?? "";
}

/**
 * A vertical section nav for settings-like pages: optional group labels, the one current item marked (for
 * assistive technology too). Under 720px the same items are a native select (both are rendered; CSS shows
 * one), each option with its count.
 */
export function SectionNav({ items, label, current, className }: { items: SectionNavItem[]; /** The nav's accessible name. */ label: string; /** The current path, which picks the current item (sectionNavSelected); default the location's. */ current?: string; className?: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const groups: { name?: string; items: SectionNavItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  const selected = sectionNavSelected(items, current ?? pathname);
  const option = (item: SectionNavItem) => (item.count !== undefined ? `${item.label} (${item.count})` : item.label);
  return (
    <nav className={cx("section-nav", className)} aria-label={label}>
      {groups.map((g, gi) => (
        <div key={g.name ?? `g${gi}`} className="section-nav-group">
          {g.name ? <div className="section-nav-label side-heading">{g.name}</div> : null}
          <ul className="section-nav-list">
            {g.items.map((item) => (
              <li key={item.to}>
                <Link to={item.to} className={item.to === selected ? "active" : undefined} aria-current={item.to === selected ? "page" : undefined}>
                  <span>{item.label}</span>
                  {item.count !== undefined ? <span className={cx("facet-count", "num", item.alert && "facet-count-action")}>{item.count}</span> : null}
                </Link>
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
                  {option(item)}
                </option>
              ))}
            </optgroup>
          ) : (
            g.items.map((item) => (
              <option key={`${gi}-${item.to}`} value={item.to}>
                {option(item)}
              </option>
            ))
          ),
        )}
      </select>
    </nav>
  );
}
