import { useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useMe } from "../hooks";
import { applyTheme, loadTheme, nextTheme, type ThemeChoice } from "../lib/theme";

const THEME_LABEL: Record<ThemeChoice, string> = { system: "Auto", light: "Light", dark: "Dark" };
const MOCK = import.meta.env.VITE_MOCK === "1";

function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const cycle = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };
  return (
    <button type="button" className="btn btn-ghost btn-small theme-toggle" onClick={cycle} title="Theme: auto follows your system setting">
      <span aria-hidden="true" className={`theme-dot theme-dot-${theme}`} />
      <span>{THEME_LABEL[theme]}</span>
      <span className="sr-only"> theme, click to change</span>
    </button>
  );
}

function HeaderSearch() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [q, setQ] = useState(location.pathname === "/search" ? (params.get("q") ?? "") : "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  return (
    <form className="header-search" role="search" onSubmit={submit}>
      <label htmlFor="global-search" className="sr-only">
        Search messages
      </label>
      <input id="global-search" type="search" placeholder="Search messages…" value={q} onChange={(e) => setQ(e.target.value)} />
    </form>
  );
}

export function Layout() {
  const me = useMe();
  const logout = async () => {
    await api.logout().catch(() => undefined);
    // Not /auth/login: with GitHub OAuth an authorized app would sign the user straight back in.
    window.location.assign(MOCK ? "/" : "/auth/signed-out");
  };
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="cosmos home">
          <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="8" cy="8" r="1.8" fill="currentColor" />
          </svg>
          cosmos
          {MOCK ? <span className="badge mock-badge">mock</span> : null}
        </Link>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>
            Runs
          </NavLink>
          <NavLink to="/interventions">Interventions</NavLink>
          <NavLink to="/settings/tokens">Tokens</NavLink>
          {me?.role === "admin" ? <NavLink to="/admin">Admin</NavLink> : null}
        </nav>
        <HeaderSearch />
        <div className="topbar-end">
          <ThemeToggle />
          {me ? (
            <details className="user-menu">
              <summary title={me.name ?? me.login}>
                {me.avatar_url ? <img src={me.avatar_url} alt="" width={20} height={20} /> : <span className="avatar-fallback" aria-hidden="true">{me.login.slice(0, 1).toUpperCase()}</span>}
                <span className="user-login">{me.login}</span>
              </summary>
              <div className="menu">
                <div className="menu-meta">
                  {me.name ?? me.login} · {me.role}
                </div>
                <Link to="/settings/tokens">API tokens</Link>
                <button type="button" onClick={logout}>
                  Sign out
                </button>
              </div>
            </details>
          ) : null}
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
