// Phones (720px and under, docs/specs/14 §2.3): one 48px bar with the mark, the project switcher, Search or ask,
// the Inbox and "Menu", which opens a sheet with the places, the pinned runs and the account items.
import { useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Me, ShellData } from "../api";
import { openPalette } from "../lib/palette";
import { isSiteAdmin, projectPath, runsPath } from "../lib/projects";
import { places, settingsPath } from "../lib/shell";
import { AccountWho, accountItems, THEME_OPTIONS, useTheme, Version } from "./AccountMenu";
import { Bell } from "./Bell";
import { useOpenFeedback } from "./Feedback";
import { BrandMark } from "./BrandMark";
import { MockBadge, PINNED_SHOWN, ProjectSwitcher, useActivePlace, type SidebarScope } from "./Sidebar";
import { Icon, Segmented, Sheet, type MenuItem } from "./ui";

/** One item of the Menu sheet: a link, a link out (a new tab) or a button; choosing it closes the sheet. */
function SheetItem({ item, current = false, count, onChoose }: { item: MenuItem; current?: boolean; count?: ReactNode; onChoose: () => void }) {
  const body = (
    <>
      {item.icon ? <Icon name={item.icon} size={16} /> : null}
      <span className="menu-sheet-label">{item.label}</span>
      {count}
    </>
  );
  if (item.to)
    return (
      <Link to={item.to} className="menu-sheet-item" aria-current={current ? "page" : undefined} onClick={onChoose}>
        {body}
      </Link>
    );
  if (item.href)
    return (
      <a href={item.href} className="menu-sheet-item" target="_blank" rel="noopener noreferrer" onClick={onChoose}>
        {body}
      </a>
    );
  return (
    <button
      type="button"
      className="menu-sheet-item"
      onClick={() => {
        onChoose();
        item.onSelect?.();
      }}
    >
      {body}
    </button>
  );
}

/** "Menu": the places (or "Projects"), Project settings, the pinned runs, and the account items with the theme. */
function MenuSheet({ me, project, marked, shell, open, onClose }: { me: Me; project: string | undefined; marked: boolean; shell: ShellData | undefined; open: boolean; onClose: () => void }) {
  const { pathname } = useLocation();
  const openFeedback = useOpenFeedback();
  const [theme, setTheme] = useTheme();
  // the feedback dialog opens once the sheet has closed, so focus lands in it
  const items = accountItems(me, () => window.requestAnimationFrame(openFeedback), { phone: true });
  const active = useActivePlace(pathname, !!project && marked);
  return (
    <Sheet open={open} onClose={onClose} title="Menu" className="menu-sheet">
      <ul className="menu-sheet-list">
        {project ? (
          <>
            {places(project, shell?.counts).map((place) => (
              <li key={place.id}>
                <SheetItem item={{ label: place.label, icon: place.icon, to: place.to }} current={place.id === active} count={place.count === undefined ? null : <span className="menu-sheet-count mono">{place.count}</span>} onChoose={onClose} />
              </li>
            ))}
            <li>
              <SheetItem item={{ label: "Project settings", icon: "gear", to: settingsPath(project, "general") }} onChoose={onClose} />
            </li>
          </>
        ) : (
          <li>
            <SheetItem item={{ label: "Projects", icon: "columns", to: "/" }} current={pathname === "/"} onChoose={onClose} />
          </li>
        )}
      </ul>
      {project && shell?.pinned.length ? (
        <section className="menu-sheet-section" aria-label="Pinned runs">
          <h2 className="app-pinned-label" aria-hidden="true">
            Pinned
          </h2>
          <ul className="menu-sheet-list">
            {shell.pinned.slice(0, PINNED_SHOWN).map((run) => (
              <li key={run.slug}>
                <Link to={`/runs/${encodeURIComponent(run.slug)}`} className="menu-sheet-item app-pinned-run" onClick={onClose}>
                  <span className="app-pinned-name mono" title={run.name ?? run.slug}>
                    {run.name ?? run.slug}
                  </span>
                  <span className="row-marks" />
                </Link>
              </li>
            ))}
            {shell.pinned_total > PINNED_SHOWN ? (
              <li>
                <Link to={runsPath(project, "?pinned=true")} className="menu-sheet-item" onClick={onClose}>
                  All pinned ({shell.pinned_total})
                </Link>
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
      <section className="menu-sheet-section" aria-label="Account">
        <AccountWho me={me} admin={isSiteAdmin(me)} />
        <ul className="menu-sheet-list">
          {items.before.map((item, i) => (
            <li key={i}>
              <SheetItem item={item} onChoose={onClose} />
            </li>
          ))}
        </ul>
        <div className="menu-sheet-theme">
          <span className="menu-sheet-label">Theme</span>
          <Segmented label="Theme" options={THEME_OPTIONS} value={theme} onChange={setTheme} />
        </div>
        <ul className="menu-sheet-list">
          {[...items.after, items.signOut].map((item, i) => (
            <li key={i}>
              <SheetItem item={item} onChoose={onClose} />
            </li>
          ))}
        </ul>
        <Version me={me} />
      </section>
    </Sheet>
  );
}

/** The phone bar: the mark (to Home), the switcher, then Search or ask, the Inbox and Menu. */
export function PhoneBar({ me, scope, shell }: { me: Me | undefined; scope: SidebarScope; shell: ShellData | undefined }) {
  const [menu, setMenu] = useState(false);
  const { project, pending, marked } = scope;
  return (
    <header className="topbar topbar-phone">
      <Link to={project ? projectPath(project) : "/"} className="brand" aria-label="cosmos home">
        <BrandMark size={18} />
        <MockBadge />
      </Link>
      {me && !pending ? <ProjectSwitcher project={project} variant="phone" /> : <span className="switcher-placeholder" aria-hidden="true" />}
      <span className="push" />
      <button type="button" className="topbar-icon" aria-label="Search or ask" title="Search or ask" onClick={() => openPalette()}>
        <Icon name="search" />
      </button>
      {me ? <Bell variant="phone" /> : null}
      <button type="button" className="topbar-icon" aria-label="Menu" title="Menu" aria-haspopup="dialog" disabled={!me} onClick={() => setMenu(true)}>
        <Icon name="menu" />
      </button>
      {me ? <MenuSheet me={me} project={pending ? undefined : project} marked={marked} shell={shell} open={menu} onClose={() => setMenu(false)} /> : null}
    </header>
  );
}
