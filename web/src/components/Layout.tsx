import { useEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, type Me } from "../api";
import { useMe } from "../hooks";
import { GUIDE_PATH } from "../lib/guide";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { knownProject, subscribeScope } from "../lib/scope";
import { adminAttention, attentionText, isFocusedPage, shellScope } from "../lib/shell";
import { applyTheme, loadTheme, nextTheme, type ThemeChoice } from "../lib/theme";
import { CountBadge } from "./Badges";
import { Bell } from "./Bell";
import { FeedbackProvider, useOpenFeedback } from "./Feedback";
import { ProjectAvatar, RoleBadge } from "./Projects";
import { openShortcutHelp, ShortcutsProvider, useShortcuts } from "./Shortcuts";
import { Badge, cx, Icon, Menu, Popover, ToastProvider, usePhone, type IconName, type MenuEntry, type MenuRadios } from "./ui";

const THEME_LABEL: Record<ThemeChoice, string> = { system: "Auto", light: "Light", dark: "Dark" };
const THEME_ICON: Record<ThemeChoice, IconName> = { system: "monitor", light: "sun", dark: "moon" };
const MOCK = import.meta.env.VITE_MOCK === "1";
/** Where the Help menu's "Docs" goes: the project's README, the user guide. */
const DOCS_URL = "https://github.com/Danhelo/cosmos#readme";

/** The cosmos mark and name (the header's home link; plain on a shared page). */
export function Brand() {
  return (
    <>
      <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" className="brand-mark">
        <circle className="brand-ring" cx="8" cy="8" r="5.5" fill="none" strokeWidth="1.6" />
        <circle className="brand-dot" cx="8" cy="8" r="1.8" />
      </svg>
      <span className="brand-name">cosmos</span>
      {MOCK ? (
        <Badge variant="outline" size="sm" className="mock-badge">
          mock
        </Badge>
      ) : null}
    </>
  );
}

/** The theme as one button that cycles Auto, Light and Dark (the focused and shared shells; the app's own
 * header has the same choice in the person's menu). */
export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const cycle = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };
  return (
    <button type="button" className="btn btn-ghost btn-small theme-toggle" onClick={cycle} title="Theme: auto follows your system setting">
      <Icon name={THEME_ICON[theme]} size={14} />
      <span className="theme-label">{THEME_LABEL[theme]}</span>
      <span className="sr-only"> theme, click to change</span>
    </button>
  );
}

/** Auto, Light and Dark side by side, as choices inside the person's menu (menuitemradio, so the arrow keys
 * reach them with the menu's items). */
function useThemeChoices(): MenuRadios {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  return {
    label: "Theme",
    icon: THEME_ICON[theme],
    className: "theme-chooser",
    value: theme,
    onChange: (value) => {
      const next = value as ThemeChoice;
      applyTheme(next);
      setTheme(next);
    },
    radios: [
      { value: "system", label: "Auto", title: "Follow your system setting" },
      { value: "light", label: "Light" },
      { value: "dark", label: "Dark" },
    ],
  };
}

/**
 * The project's message search. On a wide screen a field in the header; up to 1100px a button that opens the
 * field over the header row (Escape, the close button or moving focus out of it puts it away). `/` focuses the
 * field, opening it first where it is a button.
 */
function HeaderSearch({ project }: { project: string }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
  }, [open]);
  useShortcuts({
    search: () => {
      // the page's own search box comes first, as in Shortcuts.tsx's default
      const own = document.querySelector<HTMLInputElement>("main [data-shortcut='search']");
      if (own) {
        own.focus();
        own.select();
      } else if (!open && toggle.current?.getClientRects().length) {
        // the field is put away (shell.css shows the button instead up to 1100px): open it, which focuses it
        setOpen(true);
      } else {
        input.current?.focus();
        input.current?.select();
      }
    },
  });
  const close = () => {
    setOpen(false);
    toggle.current?.focus();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!q.trim()) return;
    navigate(projectPath(project, `/search?q=${encodeURIComponent(q.trim())}`));
    setQ("");
    setOpen(false);
  };
  const onKey = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    }
  };
  // the open field covers the whole row: once focus is elsewhere (Tab past the close button, a click on the
  // page) it goes away, keeping what was typed
  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  };
  return (
    <>
      <button ref={toggle} type="button" className="topbar-icon search-toggle" aria-label="Search messages" aria-expanded={open} title="Search messages" onClick={() => setOpen(true)}>
        <Icon name="search" />
      </button>
      <form className={cx("header-search", open && "header-search-open")} role="search" onSubmit={submit} onKeyDown={onKey} onBlur={onBlur}>
        <Icon name="search" size={14} className="header-search-icon" />
        <label htmlFor="global-search" className="sr-only">
          Search messages
        </label>
        <input ref={input} id="global-search" type="search" placeholder="Search messages…" value={q} onChange={(e) => setQ(e.target.value)} />
        <kbd className="header-search-key" aria-hidden="true">
          /
        </kbd>
        {/* the press keeps focus in the field (a button that takes no focus on click would let it close first) */}
        <button type="button" className="topbar-icon header-search-close" aria-label="Close search" onMouseDown={(e) => e.preventDefault()} onClick={close}>
          <Icon name="x" />
        </button>
      </form>
    </>
  );
}

/** The project switcher next to the mark: the project in view (or "All projects" above any one), every
 * project, and a way to get a new one. */
function ProjectSwitcher({ project, pending }: { project: string | undefined; pending: boolean }) {
  const me = useMe();
  // the page's project is not known yet: no project's name until it is
  if (!me || pending) return <span className="switcher-placeholder" aria-hidden="true" />;
  const current = me.projects.find((p) => p.slug === project);
  const canAsk = me.project_creation !== "admin" || isSiteAdmin(me);
  return (
    <Popover
      className="switcher"
      panelClassName="switcher-menu"
      ariaLabel={current ? `Project: ${current.name}. Switch project` : "All projects. Choose a project"}
      label={
        <>
          {current ? <ProjectAvatar slug={current.slug} name={current.name} size="sm" /> : null}
          <span className={cx("switcher-name", !current && "switcher-all")}>{current ? current.name : "All projects"}</span>
          <Icon name="chevron-down" size={14} className="switcher-chevron" />
        </>
      }
    >
      {() => (
        <>
          <Link to="/" className={cx("switcher-all-link", !current && "current")} aria-current={!current ? "page" : undefined}>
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
          {canAsk ? (
            <>
              <div className="menu-sep" role="separator" />
              <Link to="/projects/new" className="switcher-new">
                <Icon name="plus" size={14} />
                New project…
              </Link>
            </>
          ) : null}
        </>
      )}
    </Popover>
  );
}

const PROJECT_PAGES: { label: string; rest: string; end?: boolean }[] = [
  { label: "Runs", rest: "", end: true },
  { label: "Highlights", rest: "/highlights" },
  { label: "Interventions", rest: "/interventions" },
  { label: "Settings", rest: "/settings" },
];

/** Which ends of a row that scrolls sideways hide something: those ends fade (`fade-start`, `fade-end`). */
function useEdgeFades(ref: RefObject<HTMLElement>): string {
  const [fades, setFades] = useState("");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setFades(cx(start && "fade-start", end && "fade-end"));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [ref]);
  return fades;
}

/** The project's pages: in the header row on a wide screen (scrolling sideways when the row is short), as a
 * strip under it on a phone. */
function ProjectNav({ project, className, label }: { project: string; className: string; label: string }) {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const fades = useEdgeFades(ref);
  useEffect(() => {
    // keep the open page in view when the row scrolls, scrolling the row only (never the page)
    const strip = ref.current;
    const active = strip?.querySelector<HTMLElement>("a.active");
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < s.left + 16) strip.scrollLeft -= s.left + 16 - a.left;
    else if (a.right > s.right - 16) strip.scrollLeft += a.right - (s.right - 16);
  }, [pathname, project]);
  return (
    <nav ref={ref} className={cx(className, fades)} aria-label={label}>
      {PROJECT_PAGES.map((page) => (
        // a run's and a sample's pages are under Runs
        <NavLink key={page.label} to={projectPath(project, page.rest)} end={page.end} className={({ isActive }) => (isActive || (page.rest === "" && /^\/(runs|samples)\//.test(pathname)) ? "active" : "")}>
          {page.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Put focus on a header menu's button before a dialog opens from its menu, so closing the dialog goes back
 * there (the menu's own items are gone by then). */
function focusSummary(selector: string) {
  document.querySelector<HTMLElement>(`${selector} > summary`)?.focus({ preventScroll: true });
}

/** Help "?": Getting started, the keyboard shortcuts, feedback, the docs and the server's version. On a phone
 * (no keyboard, and no room in the bar) its guide, feedback and docs items are in the person's menu instead. */
function HelpMenu({ me }: { me: Me }) {
  const openFeedback = useOpenFeedback();
  return (
    <Popover className="help-menu topbar-menu" panelClassName="topbar-menu-panel" ariaLabel="Help" title="Help, shortcuts and feedback" label={<Icon name="help" />} menu>
      {(close) => (
        <>
          <Menu
            label="Help"
            onClose={close}
            items={[
              { label: "Getting started", icon: "bulb", to: GUIDE_PATH },
              {
                label: "Keyboard shortcuts",
                icon: "terminal",
                kbd: "?",
                onSelect: () => {
                  focusSummary(".help-menu");
                  openShortcutHelp();
                },
              },
              feedbackItem(".help-menu", openFeedback),
              { label: "My feedback", icon: "clock", to: "/settings/feedback" },
              "separator",
              { label: "Docs", icon: "external", href: DOCS_URL },
              { label: "llms.txt, for agents", icon: "external", href: "/llms.txt" },
            ]}
          />
          <Version me={me} />
        </>
      )}
    </Popover>
  );
}

/** Send feedback, from the menu `menu` (focus goes back to its button when the dialog closes). */
function feedbackItem(menu: string, openFeedback: () => void): MenuEntry {
  return {
    label: "Send feedback",
    icon: "comment",
    onSelect: () => {
      focusSummary(menu);
      openFeedback();
    },
  };
}

function Version({ me }: { me: Me }) {
  return me.version ? <div className="menu-foot mono">cosmos {me.version}</div> : null;
}

function UserAvatar({ me, size }: { me: Me; size: 20 | 28 }) {
  return me.avatar_url ? (
    <img className={`avatar avatar-${size}`} src={me.avatar_url} alt="" width={size} height={size} />
  ) : (
    <span className={`avatar-fallback avatar-${size}`} aria-hidden="true">
      {me.login.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The person's menu: who they are, the theme, their settings, site admin (with what waits there) and sign out;
 * on a phone also Getting started, feedback and the docs (Help's items there). `focused` (the focused shell, where a decision
 * such as an app's access is being made): who they are and sign out only.
 */
function UserMenu({ me, phone = false, focused = false }: { me: Me; phone?: boolean; focused?: boolean }) {
  const openFeedback = useOpenFeedback();
  const theme = useThemeChoices();
  const admin = isSiteAdmin(me) && !focused;
  const attention = focused ? { requests: 0, reports: 0, total: 0 } : adminAttention(me);
  const waiting = attentionText(attention);
  const logout = async () => {
    await api.logout().catch(() => undefined);
    // Not /auth/login: with GitHub OAuth an authorized app would sign the user straight back in.
    window.location.assign(MOCK ? "/" : "/auth/signed-out");
  };
  const signOut: MenuEntry = { label: "Sign out", icon: "log-out", onSelect: () => void logout() };
  const items: MenuEntry[] = focused
    ? [signOut]
    : [
        { label: "Settings", icon: "user", to: "/settings/notifications" },
        ...(admin
          ? [
              {
                label: (
                  <span className="menu-label-count">
                    Site admin
                    {attention.total ? <CountBadge count={attention.total} needsAction title={waiting} /> : null}
                  </span>
                ),
                icon: "gear" as const,
                to: "/admin",
              },
            ]
          : []),
        ...(phone
          ? ["separator" as const, { label: "Getting started", icon: "bulb" as const, to: GUIDE_PATH }, feedbackItem(".user-menu", openFeedback), { label: "Docs", icon: "external" as const, href: DOCS_URL }]
          : []),
        "separator",
        theme,
        "separator",
        signOut,
      ];
  return (
    <Popover
      className="user-menu topbar-menu"
      panelClassName="topbar-menu-panel user-menu-panel"
      ariaLabel={`Your account, ${me.login}${waiting ? ` (site admin: ${waiting})` : ""}`}
      title={me.name ?? me.login}
      menu
      label={
        <>
          <UserAvatar me={me} size={20} />
          {attention.total ? <span className="attention-dot" aria-hidden="true" /> : null}
        </>
      }
    >
      {(close) => (
        <>
          <div className="user-menu-who">
            <UserAvatar me={me} size={28} />
            <span className="user-menu-names">
              <strong>{me.name ?? me.login}</strong>
              <span className="mono small muted">{me.login}</span>
            </span>
            {admin ? (
              <Badge variant="outline" size="sm">
                site admin
              </Badge>
            ) : null}
          </div>
          <Menu label="Account" onClose={close} className="user-menu-items" items={items} />
          {phone && !focused ? <Version me={me} /> : null}
        </>
      )}
    </Popover>
  );
}

/** The focused shell: the mark, the theme and who is signed in around one centred column. */
function FocusedChrome({ me }: { me: Me | undefined }) {
  return (
    <div className="app app-focused">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar topbar-focused">
        <Link to="/" className="brand" aria-label="cosmos home">
          <Brand />
        </Link>
        <span className="push" />
        <div className="topbar-end">
          <ThemeToggle />
          {me ? <UserMenu me={me} focused /> : null}
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}

export function Layout() {
  const me = useMe();
  const { pathname } = useLocation();
  // project scope: a project's pages (when the caller is in it) and its runs' and samples' pages once their
  // project is known (lib/shell.ts, lib/scope.ts); never the project opened last
  const known = useSyncExternalStore(subscribeScope, () => knownProject(pathname));
  const { project, pending } = shellScope(pathname, me, known);
  const onSearch = /^\/p\/[^/]+\/search$/.test(pathname);
  const focused = isFocusedPage(pathname, me);
  const phone = usePhone();
  return (
    // toasts ("Saved", "Copied", "Token created", deletes) and the shared confirmation behind useConfirm()
    <ToastProvider>
      <FeedbackProvider>
        <ShortcutsProvider>
          {focused ? (
            <FocusedChrome me={me} />
          ) : (
            <div className="app">
              <a className="skip-link" href="#main">
                Skip to content
              </a>
              <header className={cx("topbar", project && "topbar-project")}>
                <div className="topbar-start">
                  <Link to="/" className="brand" aria-label="cosmos home">
                    <Brand />
                  </Link>
                  <span className="topbar-slash" aria-hidden="true">
                    /
                  </span>
                  <ProjectSwitcher project={project} pending={pending} />
                </div>
                {project ? <ProjectNav project={project} className="nav topbar-nav" label="Project" /> : null}
                <span className="push" />
                {/* the search page has its own box, with the query in it */}
                {project && !onSearch ? <HeaderSearch key={project} project={project} /> : null}
                <div className="topbar-end">
                  {me ? <Bell /> : null}
                  {me && !phone ? <HelpMenu me={me} /> : null}
                  {me ? <UserMenu me={me} phone={phone} /> : <span className="avatar-placeholder" aria-hidden="true" />}
                </div>
              </header>
              {project ? (
                <ProjectNav project={project} className="project-strip" label="Project pages" />
              ) : pending ? (
                // the strip's room, kept while the page's project is not known (nothing moves when it is)
                <div className="project-strip" aria-hidden="true" />
              ) : null}
              <main id="main" className="main" tabIndex={-1}>
                <Outlet />
              </main>
            </div>
          )}
        </ShortcutsProvider>
      </FeedbackProvider>
    </ToastProvider>
  );
}
