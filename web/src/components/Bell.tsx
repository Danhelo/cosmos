// The header's bell (docs/specs/08-researcher-ux.md "Notifications"): the unread count, and a drop-down of
// the latest notifications with a way to the inbox and the settings. It asks again every minute, when the
// window gets focus and when the menu opens.
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, type AppNotification, type NotificationPage } from "../api";
import { useDismiss } from "../hooks";
import { timeAgo } from "../lib/format";
import { countLabel, describe } from "../lib/notifications";

const POLL_MS = 60_000;
const SHOWN = 8;

export function BellIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="bell-icon">
      <path d="M8 2.2a3.8 3.8 0 0 0-3.8 3.8v2.4L3 10.6v.9h10v-.9l-1.2-2.2V6A3.8 3.8 0 0 0 8 2.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M6.5 13.2a1.6 1.6 0 0 0 3 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** One notification as a row: what happened, where, the excerpt someone wrote, when. */
export function NotificationRow({ item, onOpen, project = false }: { item: AppNotification; onOpen: (n: AppNotification) => void; project?: boolean }) {
  const d = describe(item);
  return (
    <a
      href={item.url}
      className={`note-row note-${d.tone}${item.read_at ? "" : " note-unread"}`}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen(item);
      }}
    >
      <span className="note-icon" aria-hidden="true" />
      <span className="note-text">
        <span className="note-title">{d.title}</span>
        {d.where ? (
          <span className="note-where mono">
            {/* lines break between the parts of a place, never inside one (`branch-1 #2`) */}
            {d.where.split(/( · | \/ )/).map((part, i) => (i % 2 ? part : <span key={i}>{part}</span>))}
          </span>
        ) : null}
        {d.excerpt ? <span className="note-excerpt">{d.excerpt}</span> : null}
      </span>
      <span className="note-meta">
        {project && item.project ? <span className="note-project mono">{item.project}</span> : null}
        <time dateTime={item.created_at}>{timeAgo(item.created_at)}</time>
        {item.read_at ? null : <span className="sr-only">, unread</span>}
      </span>
    </a>
  );
}

/** Opening a notification marks it read and goes to its page. */
export function useOpenNotification(onRead?: () => void) {
  const navigate = useNavigate();
  return useCallback(
    (item: AppNotification) => {
      if (!item.read_at) void api.markRead({ ids: [item.id] }).then(onRead, () => undefined);
      navigate(item.url);
    },
    [navigate, onRead],
  );
}

export function Bell() {
  const ref = useDismiss<HTMLDetailsElement>();
  const location = useLocation();
  const [page, setPage] = useState<NotificationPage>();
  const load = useCallback(() => {
    api.notifications({ limit: SHOWN }).then(setPage, () => undefined);
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    window.addEventListener("focus", load);
    window.addEventListener("cosmos:notifications-read", load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener("cosmos:notifications-read", load);
    };
  }, [load]);
  // close after following a notification to another page
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [location.pathname, ref]);
  const open = useOpenNotification(load);
  const unread = page?.unread ?? 0;
  const markAll = async () => {
    await api.markRead({ all: true }).catch(() => undefined);
    load();
  };
  return (
    <details className="bell" ref={ref} onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && load()}>
      <summary className="bell-button" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} title="Notifications">
        <BellIcon />
        {unread ? (
          <span className="count-badge bell-count" aria-hidden="true">
            {countLabel(unread)}
          </span>
        ) : null}
      </summary>
      <div className="menu bell-menu">
        <div className="bell-head">
          <strong>Notifications</strong>
          {unread ? (
            <button type="button" className="btn btn-ghost btn-small push" onClick={markAll}>
              Mark all read
            </button>
          ) : (
            <span className="muted small push">all caught up</span>
          )}
        </div>
        {page === undefined ? (
          <p className="muted small pad">Loading…</p>
        ) : page.items.length ? (
          <ul className="note-list">
            {page.items.map((item) => (
              <li key={item.id}>
                <NotificationRow item={item} onOpen={open} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="bell-empty">
            <BellIcon />
            <p>Nothing yet.</p>
            <p className="muted small">Mentions, replies to your threads and your runs finishing show up here.</p>
          </div>
        )}
        <div className="bell-foot">
          <Link to="/inbox">
            {page && page.total > page.items.length ? `See all ${page.total}` : "Open the inbox"}
          </Link>
          <Link to="/settings/notifications" className="muted">
            Settings
          </Link>
        </div>
      </div>
    </details>
  );
}
