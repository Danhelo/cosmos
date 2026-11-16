// The bell (docs/specs/08-researcher-ux.md "Notifications", docs/specs/14 §2.1): the sidebar's Inbox row (the
// rail's bell, the phone bar's) with the unread count, and a panel of the latest notifications with a way to the
// inbox and the settings. It asks again every minute, when the window gets focus and when the panel opens.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, type AppNotification, type NotificationPage } from "../api";
import { useDismiss, useMe } from "../hooks";
import { timeAgo } from "../lib/format";
import { countLabel, describe } from "../lib/notifications";
import { adminAttention, attentionParts, type Attention } from "../lib/shell";
import { Badge, Button, cx, Icon } from "./ui";

const POLL_MS = 60_000;
const SHOWN = 8;

export function BellIcon() {
  return <Icon name="bell" className="bell-icon" />;
}

/** What waits in site admin, as links to its sections joined with " · " (the bell's row, the Overview's callout). */
export function AttentionLinks({ attention }: { attention: Attention }) {
  return (
    <>
      {attentionParts(attention).map((part, i) => (
        <Fragment key={part.to}>
          {i ? <span aria-hidden="true"> · </span> : null}
          <Link to={part.to}>{part.text}</Link>
        </Fragment>
      ))}
    </>
  );
}

/** For site admins, the top of the bell: what waits in site admin (from `/api/me`, so nothing is fetched). */
function NeedsAttention() {
  const attention = adminAttention(useMe());
  if (!attention.total) return null;
  return (
    <div className="bell-attention" role="group" aria-label="Needs attention">
      <span className="bell-attention-label">Needs attention</span>
      <span className="bell-attention-links">
        <AttentionLinks attention={attention} />
      </span>
    </div>
  );
}

/** One notification as a row: what happened, the run (and its PR), where, the excerpt someone wrote, when. */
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
        {d.run ? (
          <span className="note-run">
            <span className="note-run-name" title={d.run.name}>
              {d.run.name}
            </span>
            {d.run.pr ? (
              <Badge variant="outline" size="sm" className="note-pr">
                PR #{d.run.pr}
              </Badge>
            ) : null}
          </span>
        ) : null}
        {d.where ? (
          <span className={item.kind === "feedback_status" ? "note-where" : "note-where mono"}>
            {/* lines break between the parts of a place, never inside one (`branch-1 #2`); a report's title is prose */}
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

/**
 * The bell: `row`, the sidebar's Inbox row (the bell, "Inbox" and an unread pill) with its panel opening upward;
 * `rail`, the rail's bell with a dot while anything is unread (the panel opens up and to the right); `phone`, the
 * phone bar's bell with its count (the panel under the bar).
 */
export function Bell({ variant = "row" }: { variant?: "row" | "rail" | "phone" }) {
  const ref = useDismiss<HTMLDetailsElement>();
  const location = useLocation();
  const onInbox = location.pathname === "/inbox";
  const [page, setPage] = useState<NotificationPage>();
  const load = useCallback(() => api.notifications({ limit: SHOWN }).then(setPage, () => undefined), []);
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
  // "Mark all read" goes away once nothing is unread: focus moves to what replaces it, not to the page
  const caughtUp = useRef<HTMLSpanElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (!refocus) return;
    setRefocus(false);
    if (!unread) caughtUp.current?.focus();
  }, [refocus, unread]);
  const markAll = async () => {
    await api.markRead({ all: true }).catch(() => undefined);
    await load();
    setRefocus(true);
  };
  const name = unread ? `Inbox, ${unread} unread` : "Inbox";
  return (
    <details className={cx("bell", `bell-${variant}`)} ref={ref} data-current={onInbox ? "" : undefined} onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && load()}>
      <summary className="bell-button" aria-label={name} title="Inbox">
        <BellIcon />
        {variant === "row" ? (
          <span className="bell-label" aria-hidden="true">
            Inbox
          </span>
        ) : null}
        {!unread ? null : variant === "rail" ? (
          <span className="bell-dot" aria-hidden="true" />
        ) : (
          <span className="count-badge bell-count" aria-hidden="true">
            {countLabel(unread)}
          </span>
        )}
      </summary>
      <div className={cx("menu", "bell-menu", variant !== "phone" && "bell-up")}>
        <NeedsAttention />
        <div className="bell-head">
          <strong>Notifications</strong>
          {unread ? (
            <Button variant="ghost" size="sm" className="push" onClick={markAll}>
              Mark all read
            </Button>
          ) : (
            <span className="muted small push" ref={caughtUp} tabIndex={-1}>
              all caught up
            </span>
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
            <p>Clear sky</p>
          </div>
        )}
        <div className="bell-foot">
          <Link to="/inbox" aria-current={onInbox ? "page" : undefined}>
            {page && page.total > page.items.length ? `See all ${page.total}` : "Open the inbox"}
          </Link>
          <Link to="/settings/notifications" className="bell-settings">
            <Icon name="gear" size={14} />
            Settings
          </Link>
        </div>
      </div>
    </details>
  );
}
