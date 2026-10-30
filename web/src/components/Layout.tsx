import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, type Me } from "../api";
import { useCurrentProject, useMe } from "../hooks";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { adminAttention, attentionText, inProjectScope, isFocusedPage } from "../lib/shell";
import { applyTheme, loadTheme, nextTheme, type ThemeChoice } from "../lib/theme";
import { CountBadge } from "./Badges";
import { Bell } from "./Bell";
import { FeedbackProvider, useOpenFeedback } from "./Feedback";
import { ProjectAvatar, RoleBadge } from "./Projects";
import { ShortcutsProvider } from "./Shortcuts";
import { Badge, cx, Icon, Menu, Popover, Segmented, type IconName } from "./ui";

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

/** Auto, Light and Dark side by side (in the person's menu). */
function ThemeChooser() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const choose = (next: ThemeChoice) => {
    applyTheme(next);
    setTheme(next);
  };
  return (
    <div className="theme-chooser">
      <span className="theme-chooser-label">Theme</span>
      <Segmented<ThemeChoice>
        label="Theme"
        value={theme}
        onChange={choose}
        options={[
          { value: "system", label: "Auto", title: "Follow your system setting" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />
    </div>
  );
}

/**
 * The project's message search. On a wide screen a field in the header; on a phone a button that opens the
 * field over the header row (Escape or the close button puts it away).
 */
function HeaderSearch({ project }: { project: string }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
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
  return (
    <>
      <button ref={toggle} type="button" className="topbar-icon search-toggle" aria-label="Search messages" aria-expanded={open} title="Search messages" onClick={() => setOpen(true)}>
        <Icon name="search" />
      </button>
      <form className={cx("header-search", open && "header-search-open")} role="search" onSubmit={submit} onKeyDown={onKey}>
        <Icon name="search" size={14} className="header-search-icon" />
        <label htmlFor="global-search" className="sr-only">
          Search messages
        </label>
        <input ref={input} id="global-search" type="search" placeholder="Search messages…" value={q} onChange={(e) => setQ(e.target.value)} />
        <kbd className="header-search-key" aria-hidden="true">
          /
        </kbd>
        <button type="button" className="topbar-icon header-search-close" aria-label="Close search" onClick={close}>
          <Icon name="x" />
        </button>
      </form>
    </>
  );
}

/** The project switcher next to the mark: the project in view (or "All projects" above any one), every
 * project, and a way to get a new one. */
function ProjectSwitcher({ project }: { project: string | undefined }) {
  const me = useMe();
  if (!me) return <span className="switcher-placeholder" aria-hidden="true" />;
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

/** The project's pages: in the header row on a wide screen, as a strip under it on a phone. */
function ProjectNav({ project, className, label }: { project: string; className: string; label: string }) {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    // keep the open page in view in the phone strip, scrolling the strip only (never the page)
    const strip = ref.current;
    const active = strip?.querySelector<HTMLElement>("a.active");
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.left < s.left + 16) strip.scrollLeft -= s.left + 16 - a.left;
    else if (a.right > s.right - 16) strip.scrollLeft += a.right - (s.right - 16);
  }, [pathname, project]);
  return (
    <nav ref={ref} className={className} aria-label={label}>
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

/** Open the keyboard help through the `?` key's own handler (lib/keys.ts, Shortcuts.tsx). */
function openKeyboardHelp() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
}

/** Help "?": the keyboard shortcuts, feedback, the docs and the server's version. */
function HelpMenu({ me }: { me: Me }) {
  const openFeedback = useOpenFeedback();
  return (
    <Popover className="help-menu topbar-menu" panelClassName="topbar-menu-panel" ariaLabel="Help" title="Help, shortcuts and feedback" label={<Icon name="help" />}>
      {(close) => (
        <>
          <Menu
            label="Help"
            onClose={close}
            items={[
              {
                label: "Keyboard shortcuts",
                icon: "terminal",
                kbd: "?",
                onSelect: () => {
                  focusSummary(".help-menu");
                  openKeyboardHelp();
                },
              },
              {
                label: "Send feedback",
                icon: "comment",
                onSelect: () => {
                  focusSummary(".help-menu");
                  openFeedback();
                },
              },
              { label: "My feedback", icon: "clock", to: "/settings/feedback" },
              "separator",
              { label: "Docs", icon: "external", href: DOCS_URL },
              { label: "llms.txt, for agents", icon: "external", href: "/llms.txt" },
            ]}
          />
          {me.version ? <div className="menu-foot mono">cosmos {me.version}</div> : null}
        </>
      )}
    </Popover>
  );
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

/** The person's menu: who they are, their settings, site admin (with what waits there), the theme, sign out. */
function UserMenu({ me }: { me: Me }) {
  const admin = isSiteAdmin(me);
  const attention = adminAttention(me);
  const waiting = attentionText(attention);
  const logout = async () => {
    await api.logout().catch(() => undefined);
    // Not /auth/login: with GitHub OAuth an authorized app would sign the user straight back in.
    window.location.assign(MOCK ? "/" : "/auth/signed-out");
  };
  return (
    <Popover
      className="user-menu topbar-menu"
      panelClassName="topbar-menu-panel user-menu-panel"
      ariaLabel={`Your account, ${me.login}${waiting ? ` (site admin: ${waiting})` : ""}`}
      title={me.name ?? me.login}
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
          <Menu
            label="Account"
            onClose={close}
            items={[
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
            ]}
          />
          <div className="menu-sep" role="separator" />
          <ThemeChooser />
          <div className="menu-sep" role="separator" />
          <Menu label="Sign out" onClose={close} items={[{ label: "Sign out", onSelect: () => void logout() }]} />
        </>
      )}
    </Popover>
  );
}

/** The focused shell: the mark, the theme and the person's menu around one centred column. */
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
          {me ? <UserMenu me={me} /> : null}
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
  const { slug } = useCurrentProject();
  // project scope: a project's pages and its runs' and samples' pages (lib/shell.ts)
  const project = inProjectScope(pathname) && me?.projects.some((p) => p.slug === slug) ? slug : undefined;
  const onSearch = /^\/p\/[^/]+\/search$/.test(pathname);
  const focused = isFocusedPage(pathname, me);
  return (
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
                <ProjectSwitcher project={project} />
              </div>
              {project ? <ProjectNav project={project} className="nav topbar-nav" label="Project" /> : null}
              <span className="push" />
              {/* the search page has its own box, with the query in it */}
              {project && !onSearch ? <HeaderSearch key={project} project={project} /> : null}
              <div className="topbar-end">
                {me ? <Bell /> : null}
                {me ? <HelpMenu me={me} /> : null}
                {me ? <UserMenu me={me} /> : <span className="avatar-placeholder" aria-hidden="true" />}
              </div>
            </header>
            {project ? <ProjectNav project={project} className="project-strip" label="Project pages" /> : null}
            <main id="main" className="main" tabIndex={-1}>
              <Outlet />
            </main>
          </div>
        )}
      </ShortcutsProvider>
    </FeedbackProvider>
  );
}
