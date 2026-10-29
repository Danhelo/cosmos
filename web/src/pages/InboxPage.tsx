import { Link } from "react-router-dom";
import { api, type NotificationKind } from "../api";
import { BellIcon, NotificationRow, useOpenNotification } from "../components/Bell";
import { useAction } from "../components/Forms";
import { Pager } from "../components/Pager";
import { Async, Empty } from "../components/States";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle } from "../hooks";
import { plural } from "../lib/format";
import { byDay, KINDS } from "../lib/notifications";

const KEYS = ["unread", "kind", "offset"] as const;
const LIMIT = 50;

/** Tell the header's bell that read states changed. */
function bellChanged() {
  window.dispatchEvent(new Event("cosmos:notifications-read"));
}

/** `/inbox`: every notification, by day, with the unread ones marked. */
export function InboxPage() {
  useDocumentTitle("Inbox");
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const kind = KINDS.some((k) => k.kind === filters.kind) ? (filters.kind as NotificationKind) : undefined;
  const unreadOnly = filters.unread === "1";
  const list = useAsync(() => api.notifications({ unread: unreadOnly || undefined, kind, limit: LIMIT, offset }), [unreadOnly, kind, offset]);
  const markAll = useAction();
  const open = useOpenNotification(bellChanged);
  const readAll = async () => {
    if (await markAll.run(() => api.markRead({ all: true }))) {
      list.reload();
      bellChanged();
    }
  };
  const unread = list.data?.unread ?? 0;
  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>
            Inbox{" "}
            {unread ? (
              <span className="badge badge-new" title="unread">
                {unread} unread
              </span>
            ) : null}
          </h1>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-small" onClick={readAll} disabled={!unread || markAll.busy}>
            Mark all read
          </button>
          <Link to="/settings/notifications" className="btn btn-small btn-ghost">
            Settings
          </Link>
        </div>
      </div>
      <div className="filters inbox-filters" role="group" aria-label="Filter notifications">
        <div className="segmented" role="radiogroup" aria-label="Show">
          <button type="button" role="radio" aria-checked={!unreadOnly} className={!unreadOnly ? "active" : ""} onClick={() => set({ unread: undefined })}>
            All
          </button>
          <button type="button" role="radio" aria-checked={unreadOnly} className={unreadOnly ? "active" : ""} onClick={() => set({ unread: "1" })}>
            Unread
          </button>
        </div>
        <label className="field">
          <span className="field-label">Kind</span>
          <select value={kind ?? ""} onChange={(e) => set({ kind: e.target.value || undefined })}>
            <option value="">everything</option>
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {list.data ? <span className="muted small push">{plural(list.data.total, "notification")}</span> : null}
      </div>
      {markAll.error ? <p className="error-text">{markAll.error}</p> : null}
      <Async state={list} rows={6}>
        {(page) =>
          page.items.length ? (
            <>
              {byDay(page.items).map((group) => (
                <section key={group.day} className="inbox-day" aria-label={group.day}>
                  <h2 className="side-heading">{group.day}</h2>
                  <ul className="note-list note-list-page">
                    {group.items.map((item) => (
                      <li key={item.id}>
                        <NotificationRow item={item} onOpen={open} project />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <Pager offset={offset} limit={LIMIT} total={page.total} onChange={(o) => set({ offset: String(o) })} />
            </>
          ) : (
            <Empty title={unreadOnly || kind ? "Nothing here." : "Your inbox is empty."}>
              <div className="inbox-empty-icon" aria-hidden="true">
                <BellIcon />
              </div>
              <p>Mentions (@you in a comment), replies to threads you wrote in, your runs finishing and confirmed highlights land here.</p>
            </Empty>
          )
        }
      </Async>
    </div>
  );
}
