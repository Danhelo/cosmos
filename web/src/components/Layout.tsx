import { useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useCurrentProject, useDismiss, useMe } from "../hooks";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { applyTheme, loadTheme, nextTheme, type ThemeChoice } from "../lib/theme";
import { FeedbackButton, FeedbackProvider, useOpenFeedback } from "./Feedback";
import { Bell } from "./Bell";
import { ProjectAvatar, RoleBadge } from "./Projects";
import { ShortcutsProvider } from "./Shortcuts";

const THEME_LABEL: Record<ThemeChoice, string> = { system: "Auto", light: "Light", dark: "Dark" };
const MOCK = import.meta.env.VITE_MOCK === "1";

/** The cosmos mark and name (the header's home link; plain on a shared page). */
export function Brand() {
  return (
    <>
      <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="8" cy="8" r="1.8" fill="currentColor" />
      </svg>
      <span className="brand-name">cosmos</span>
      {MOCK ? <span className="badge mock-badge">mock</span> : null}
    </>
  );
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const cycle = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };
  return (
    <button type="button" className="btn btn-ghost btn-small theme-toggle" onClick={cycle} title="Theme: auto follows your system setting">
      <span aria-hidden="true" className={`theme-dot theme-dot-${theme}`} />
      <span className="theme-label">{THEME_LABEL[theme]}</span>
      <span className="sr-only"> theme, click to change</span>
    </button>
  );
}

function HeaderSearch({ project }: { project: string | undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const onSearchPage = location.pathname.endsWith("/search");
  const [q, setQ] = useState(onSearchPage ? (params.get("q") ?? "") : "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!q.trim()) return;
    const query = `/search?q=${encodeURIComponent(q.trim())}`;
    navigate(project ? projectPath(project, query) : query);
  };
  return (
    <form className="header-search" role="search" onSubmit={submit}>
      <label htmlFor="global-search" className="sr-only">
        Search messages
      </label>
      <input id="global-search" type="search" placeholder={project ? "Search messages in this project…" : "Search messages…"} value={q} onChange={(e) => setQ(e.target.value)} />
    </form>
  );
}

/** The project switcher next to the logo: the current project, every other one, and how to get more. */
function ProjectSwitcher() {
  const me = useMe();
  const { slug } = useCurrentProject();
  const ref = useDismiss<HTMLDetailsElement>();
  if (!me) return <span className="switcher-placeholder" aria-hidden="true" />;
  const current = me.projects.find((p) => p.slug === slug);
  const canAsk = me.project_creation !== "admin";
  return (
    <details className="switcher" ref={ref}>
      <summary aria-label={current ? `Project: ${current.name}. Switch project` : "Choose a project"}>
        {current ? (
          <>
            <ProjectAvatar slug={current.slug} name={current.name} size="sm" />
            <span className="switcher-name">{current.name}</span>
          </>
        ) : (
          <span className="switcher-name muted">{me.projects.length ? "Choose a project" : "No project yet"}</span>
        )}
        <svg className="chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="menu switcher-menu">
        <div className="menu-meta">Your projects</div>
        {me.projects.length ? (
          <ul className="switcher-list">
            {me.projects.map((p) => (
              <li key={p.slug}>
                <Link to={projectPath(p.slug)} className={p.slug === slug ? "current" : ""} aria-current={p.slug === slug ? "true" : undefined}>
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
          <p className="small muted pad">You are not in any project yet.</p>
        )}
        <div className="menu-sep" role="separator" />
        <Link to="/">All projects</Link>
        {isSiteAdmin(me) ? <Link to="/admin/projects">Manage projects</Link> : null}
        {canAsk || isSiteAdmin(me) ? <Link to="/projects/new">{isSiteAdmin(me) ? "Requests and new projects" : "Request a project"}</Link> : null}
      </div>
    </details>
  );
}

function UserMenu() {
  const me = useMe();
  const ref = useDismiss<HTMLDetailsElement>();
  const openFeedback = useOpenFeedback();
  if (!me) return null;
  const updates = me.feedback_updates ?? 0;
  const logout = async () => {
    await api.logout().catch(() => undefined);
    // Not /auth/login: with GitHub OAuth an authorized app would sign the user straight back in.
    window.location.assign(MOCK ? "/" : "/auth/signed-out");
  };
  return (
    <details className="user-menu" ref={ref}>
      <summary title={me.name ?? me.login}>
        {me.avatar_url ? <img src={me.avatar_url} alt="" width={20} height={20} /> : <span className="avatar-fallback" aria-hidden="true">{me.login.slice(0, 1).toUpperCase()}</span>}
        <span className="user-login">{me.login}</span>
        {updates ? (
          <span className="dot-badge" title="News on your feedback">
            <span className="sr-only"> (news on your feedback)</span>
          </span>
        ) : null}
      </summary>
      <div className="menu">
        <div className="menu-meta">
          {me.name ?? me.login}
          {isSiteAdmin(me) ? " · site admin" : ""}
          {me.version ? <span className="menu-version">cosmos {me.version}</span> : null}
        </div>
        <Link to="/">Projects</Link>
        <Link to="/inbox">Inbox</Link>
        <Link to="/settings/notifications">Notification settings</Link>
        <Link to="/settings/agents/connect">Connect an agent</Link>
        <Link to="/settings/connected-apps">Connected apps</Link>
        <Link to="/settings/tokens">API tokens</Link>
        <Link to="/settings/feedback" className="menu-count">
          My feedback
          {updates ? (
            <span className="count-badge" title={`${updates} report${updates === 1 ? "" : "s"} changed status`}>
              {updates}
              <span className="sr-only"> updated</span>
            </span>
          ) : null}
        </Link>
        <button
          type="button"
          className="show-sm"
          onClick={() => {
            if (ref.current) ref.current.open = false;
            openFeedback();
          }}
        >
          Send feedback
        </button>
        {isSiteAdmin(me) ? <Link to="/setup">Server setup</Link> : null}
        <button type="button" onClick={logout}>
          Sign out
        </button>
      </div>
    </details>
  );
}

export function Layout() {
  const me = useMe();
  const { slug } = useCurrentProject();
  const project = me?.projects.some((p) => p.slug === slug) ? slug : undefined;
  const pending = me?.pending_requests ?? 0;
  const fresh = me?.new_feedback ?? 0;
  const waiting = [pending ? `${pending} project request${pending === 1 ? "" : "s"}` : "", fresh ? `${fresh} new feedback report${fresh === 1 ? "" : "s"}` : ""].filter(Boolean);
  return (
    <FeedbackProvider>
      <ShortcutsProvider>
        <div className="app">
          <a className="skip-link" href="#main">
            Skip to content
          </a>
          <header className="topbar">
            <div className="topbar-start">
              <Link to="/" className="brand" aria-label="cosmos home">
                <Brand />
              </Link>
              <span className="topbar-slash" aria-hidden="true">
                /
              </span>
              <ProjectSwitcher />
            </div>
            <nav className="nav" aria-label="Main">
              {project ? (
                <>
                  <NavLink to={projectPath(project)} end>
                    Runs
                  </NavLink>
                  <NavLink to={projectPath(project, "/highlights")}>Highlights</NavLink>
                  <NavLink to={projectPath(project, "/interventions")}>Interventions</NavLink>
                  <NavLink to={projectPath(project, "/settings")}>Settings</NavLink>
                </>
              ) : me && !me.projects.length ? (
                <NavLink to="/projects/new">Request a project</NavLink>
              ) : null}
              {isSiteAdmin(me) ? (
                <NavLink to="/admin" className="nav-admin">
                  Admin
                  {pending + fresh ? (
                    <span className="count-badge" title={`${waiting.join(" and ")} waiting`}>
                      {pending + fresh}
                      <span className="sr-only"> waiting: {waiting.join(" and ")}</span>
                    </span>
                  ) : null}
                </NavLink>
              ) : null}
            </nav>
            {project ? <HeaderSearch key={project} project={project} /> : <span className="push" />}
            <div className="topbar-end">
              {me ? <Bell /> : null}
              {me ? <FeedbackButton /> : null}
              <ThemeToggle />
              <UserMenu />
            </div>
          </header>
          <main id="main" className="main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
      </ShortcutsProvider>
    </FeedbackProvider>
  );
}
