// The sidebar (docs/specs/14 §2.1, §2.2): the brand, the project switcher, Search or ask, the project's six
// places, its pinned runs, and at the bottom the Inbox, the account menu and the toggle between the wide
// sidebar and the 56px rail. Between 721 and 1100px the rail's toggle opens the wide sidebar over the page.
import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Me, ShellData } from "../api";
import { useMe } from "../hooks";
import { chord, openPalette } from "../lib/palette";
import { isSiteAdmin, projectPath, runsPath } from "../lib/projects";
import { subscribeScope } from "../lib/scope";
import { activePlace, places, settingsPath, type Place } from "../lib/shell";
import { AccountMenu } from "./AccountMenu";
import { Bell } from "./Bell";
import { BrandMark } from "./BrandMark";
import { ProjectAvatar, RoleBadge } from "./Projects";
import { LevelStar, StarMark } from "./Stars";
import { Badge, cx, Icon, Kbd, Popover, Skeleton, useSlidingMarker } from "./ui";

const MOCK = import.meta.env.VITE_MOCK === "1";
/** Pinned runs listed before "All pinned ({n})". */
export const PINNED_SHOWN = 5;

/** The `mock` badge after the brand, in mock builds only (the sidebar, the rail and the phone bar). */
export function MockBadge() {
  return MOCK ? (
    <Badge variant="outline" size="sm" className="mock-badge">
      mock
    </Badge>
  ) : null;
}

/** The cosmos mark and name (the sidebar's home link, under the mark in the rail; plain on a shared page). `word`:
 * the name. In mock builds the `mock` badge follows, at every width. */
export function Brand({ size = 22, word = true }: { size?: number; word?: boolean }) {
  return (
    <>
      <BrandMark size={size} />
      {word ? <span className="brand-name">cosmos</span> : null}
      <MockBadge />
    </>
  );
}

/** The sidebar's project, as `Layout` works it out: the project whose places show (`project`, also the sticky
 * one of the inbox and settings, with none marked: `marked` false), or none yet (`pending`). */
export interface SidebarScope {
  project?: string;
  pending: boolean;
  marked: boolean;
}

/** The project switcher: the project in view (or "Projects"), every project, its settings and a way to get a new
 * one. In the rail the button is the project's avatar and the panel opens to its right; on the phone bar the
 * panel is the bar's width, under it. */
export function ProjectSwitcher({ project, variant = "wide" }: { project: string | undefined; variant?: "wide" | "rail" | "phone" }) {
  const rail = variant === "rail";
  const me = useMe()!;
  const current = me.projects.find((p) => p.slug === project);
  const canAsk = me.project_creation !== "admin" || isSiteAdmin(me);
  return (
    <Popover
      className={cx("switcher", `switcher-${variant}`)}
      panelClassName="switcher-menu"
      placement="down-start"
      ariaLabel={current ? `Project: ${current.name}. Switch project` : "Projects. Choose a project"}
      title={current?.name ?? "Projects"}
      label={
        <>
          {current ? (
            <ProjectAvatar slug={current.slug} name={current.name} size="sm" />
          ) : (
            <span className="switcher-all-icon" aria-hidden="true">
              <Icon name="columns" size={14} />
            </span>
          )}
          {rail ? null : (
            <>
              <span className={cx("switcher-name", !current && "switcher-all")}>{current ? current.name : "Projects"}</span>
              <Icon name="chevron-down" size={14} className="switcher-chevron" />
            </>
          )}
        </>
      }
    >
      {() => (
        <>
          <Link to="/" className="switcher-all-link">
            <span className="switcher-all-icon" aria-hidden="true">
              <Icon name="columns" size={14} />
            </span>
            <span className="switcher-item-name">All projects</span>
          </Link>
          <div className="menu-sep" role="separator" />
          <div className="menu-meta switcher-heading">Your projects</div>
          {me.projects.length ? (
            <ul className="switcher-list">
              {me.projects.map((p) => (
                <li key={p.slug}>
                  <Link to={projectPath(p.slug)} className={p.slug === project ? "current" : ""} aria-current={p.slug === project ? "true" : undefined}>
                    <ProjectAvatar slug={p.slug} name={p.name} size="sm" />
                    <span className="switcher-item-text">
                      <span className="switcher-item-name">{p.name}</span>
                      <span className="mono small muted">{p.slug}</span>
                    </span>
                    <RoleBadge role={p.role} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted switcher-none">You are not in any project yet.</p>
          )}
          {current || canAsk ? <div className="menu-sep" role="separator" /> : null}
          {current ? (
            <Link to={settingsPath(current.slug, "general")} className="switcher-new">
              <Icon name="gear" size={14} />
              Project settings
            </Link>
          ) : null}
          {canAsk ? (
            <Link to="/projects/new" className="switcher-new">
              <Icon name="plus" size={14} />
              New project…
            </Link>
          ) : null}
        </>
      )}
    </Popover>
  );
}

/** "Search or ask", with its chord: opens the palette. */
function SearchOrAsk({ rail }: { rail: boolean }) {
  return (
    <button type="button" className={cx("app-search", rail && "app-search-rail")} aria-label={rail ? "Search or ask" : undefined} title={rail ? "Search or ask" : undefined} onClick={() => openPalette()}>
      <Icon name="search" size={16} />
      {rail ? null : (
        <>
          <span className="app-search-label">Search or ask</span>
          <Kbd>{chord("K")}</Kbd>
        </>
      )}
    </button>
  );
}

function PlaceLink({ place, current, rail, onNavigate }: { place: Place | { id: "projects"; label: string; icon: "columns"; to: string; count?: undefined }; current: boolean; rail: boolean; onNavigate?: () => void }) {
  return (
    <li>
      <Link to={place.to} className="app-nav-item" aria-current={current ? "page" : undefined} aria-label={rail ? place.label : undefined} title={rail ? place.label : undefined} onClick={onNavigate}>
        <Icon name={place.icon} size={16} />
        {rail ? null : <span className="app-nav-label">{place.label}</span>}
        {rail || place.count === undefined ? null : <span className="app-nav-count mono">{place.count}</span>}
      </Link>
    </li>
  );
}

/** The place marked in a project: read again when a report view or a page learns its run or study (lib/scope.ts). */
export function useActivePlace(pathname: string, on: boolean) {
  return useSyncExternalStore(subscribeScope, () => (on ? activePlace(pathname) : undefined));
}

/** The project's six places (or "Projects" outside any project), the active one marked with a sliding marker. */
export function NavPlaces({ project, marked, shell, rail, onNavigate }: { project: string | undefined; marked: boolean; shell: ShellData | undefined; rail: boolean; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const list = useRef<HTMLUListElement>(null);
  useSlidingMarker(list, "y");
  const active = useActivePlace(pathname, !!project && marked);
  return (
    <ul ref={list} className="app-nav-list">
      {project ? (
        places(project, shell?.counts).map((place) => <PlaceLink key={place.id} place={place} current={place.id === active} rail={rail} onNavigate={onNavigate} />)
      ) : (
        <PlaceLink place={{ id: "projects", label: "Projects", icon: "columns", to: "/" }} current={pathname === "/"} rail={rail} onNavigate={onNavigate} />
      )}
      <span className="nav-marker" aria-hidden="true" />
    </ul>
  );
}

/** The project's pinned runs, newest first (at most five, then "All pinned ({n})"); nothing when none is. */
export function PinnedRuns({ project, shell, onNavigate }: { project: string; shell: ShellData | undefined; onNavigate?: () => void }) {
  if (!shell?.pinned.length) return null;
  return (
    <section className="app-pinned" aria-label="Pinned runs">
      {/* a label, not a heading: the sidebar comes before the page's h1 */}
      <p className="app-pinned-label" aria-hidden="true">
        Pinned
      </p>
      <ul className="app-pinned-list">
        {shell.pinned.slice(0, PINNED_SHOWN).map((run) => (
          <li key={run.slug}>
            <Link to={`/runs/${encodeURIComponent(run.slug)}`} className="app-pinned-run" onClick={onNavigate}>
              {run.level ? <LevelStar level={run.level} /> : <StarMark mark="none" size="level" />}
              <span className="sr-only">{run.level ?? run.status}</span>
              <span className="app-pinned-name mono" title={run.name ?? run.slug}>
                {run.name ?? run.slug}
              </span>
              <span className="row-marks" />
            </Link>
          </li>
        ))}
        {shell.pinned_total > PINNED_SHOWN ? (
          <li>
            <Link to={runsPath(project, "?pinned=true")} className="app-pinned-run app-pinned-all" onClick={onNavigate}>
              All pinned ({shell.pinned_total})
            </Link>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** Between the wide sidebar and the rail (above 1100px), or opening the wide sidebar over the page (721 to
 * 1100px). */
export function SidebarToggle({ expand, onToggle, toggleRef }: { expand: boolean; onToggle: () => void; toggleRef?: RefObject<HTMLButtonElement> }) {
  const label = expand ? "Expand the sidebar" : "Collapse the sidebar";
  return (
    <button ref={toggleRef} type="button" className="app-nav-toggle" aria-label={label} title={label} onClick={onToggle}>
      <Icon name="sidebar" size={16} />
    </button>
  );
}

/** A still shape in place of the switcher, the search, the places or the bell, while `/api/me` or the page's
 * project loads; each takes the height of what replaces it, so nothing below moves when it lands. */
function SidebarPlaceholder({ part, rail }: { part: "switcher" | "search" | "places" | "bell"; rail: boolean }) {
  return part === "switcher" || part === "search" || part === "bell" ? (
    <Skeleton variant="text" rows={1} label={part === "switcher" ? "Loading the project" : "Loading"} className={cx(`app-nav-skeleton-${part}`, rail && "app-nav-skeleton-rail")} />
  ) : (
    <Skeleton variant="rows" rows={6} label="Loading the places" className={cx("app-nav-skeleton-places", rail && "app-nav-skeleton-rail")} />
  );
}

/**
 * The sidebar, wide (216px) or the rail (56px). `overlay`: the wide sidebar over the page between 721 and 1100px
 * (its links close it). `onToggle` switches modes (or closes the overlay); `expand` names what the toggle does.
 */
export function Sidebar({
  me,
  rail,
  scope,
  shell,
  onToggle,
  expand,
  toggleRef,
  overlay = false,
  onNavigate,
  navRef,
}: {
  me: Me | undefined;
  rail: boolean;
  scope: SidebarScope;
  shell: ShellData | undefined;
  onToggle: () => void;
  expand: boolean;
  toggleRef?: RefObject<HTMLButtonElement>;
  overlay?: boolean;
  onNavigate?: () => void;
  navRef?: RefObject<HTMLElement>;
}) {
  const { project, pending, marked } = scope;
  const loading = !me || pending;
  return (
    <nav ref={navRef} className={cx("app-nav", rail && "app-nav-rail", overlay && "app-nav-overlay")} aria-label="Main">
      <div className="app-nav-top">
        <Link to={project ? projectPath(project) : "/"} className="brand" aria-label="cosmos home" onClick={onNavigate}>
          <Brand size={22} word={!rail} />
        </Link>
        {loading ? <SidebarPlaceholder part="switcher" rail={rail} /> : <ProjectSwitcher project={project} variant={rail ? "rail" : "wide"} />}
        {loading ? <SidebarPlaceholder part="search" rail={rail} /> : <SearchOrAsk rail={rail} />}
      </div>
      {/* the places and the pinned runs scroll when the window is short; the top and the bottom stay */}
      <div className="app-nav-middle">
        {loading ? (
          <SidebarPlaceholder part="places" rail={rail} />
        ) : (
          <>
            <NavPlaces project={project} marked={marked} shell={shell} rail={rail} onNavigate={onNavigate} />
            {project && !rail ? <PinnedRuns project={project} shell={shell} onNavigate={onNavigate} /> : null}
          </>
        )}
      </div>
      <div className="app-nav-bottom">
        {me ? <Bell variant={rail ? "rail" : "row"} /> : <SidebarPlaceholder part="bell" rail={rail} />}
        <div className="app-nav-foot">
          {me ? <AccountMenu me={me} rail={rail} /> : <span className="avatar-placeholder" aria-hidden="true" />}
          <SidebarToggle expand={expand} onToggle={onToggle} toggleRef={toggleRef} />
        </div>
      </div>
    </nav>
  );
}

/**
 * The wide sidebar over the page (721 to 1100px): it comes in from the left over a scrim; Esc, a click on the
 * scrim or any navigation closes it at once, and focus goes back to the toggle that opened it.
 */
export function SidebarOverlay({ open, onClose, children }: { open: boolean; onClose: () => void; children: (navRef: RefObject<HTMLElement>) => ReactNode }) {
  const navRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const openRef = useRef(open);
  openRef.current = open;
  // any navigation closes it
  useEffect(() => {
    if (openRef.current) closeRef.current();
  }, [pathname]);
  useEffect(() => {
    if (!open) return;
    navRef.current?.querySelector<HTMLElement>("a, button, summary")?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // an open menu inside it takes Esc first (read before the menu's own listener closes it)
      if (navRef.current?.querySelector("details[open]")) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);
  if (!open) return null;
  return (
    <>
      <div className="app-nav-scrim" aria-hidden="true" onClick={onClose} />
      {children(navRef)}
    </>
  );
}
