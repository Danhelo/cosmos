import { Link } from "react-router-dom";
import { api, type NotificationKind } from "../api";
import { NotificationRow, useOpenNotification } from "../components/Bell";
import { useAction } from "../components/Forms";
import { Pager } from "../components/Pager";
import { Async } from "../components/States";
import { Badge, Button, ButtonLink, EmptyState, PageHeader, Segmented, Select, useToast } from "../components/ui";
import { useUrlFilters } from "../components/useUrlFilters";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { plural } from "../lib/format";
import { byGroup, GROUPS, KINDS } from "../lib/notifications";
import { adminAttention, attentionParts } from "../lib/shell";

const KEYS = ["unread", "kind", "offset"] as const;
const LIMIT = 50;

/** Tell the header's bell that read states changed. */
function bellChanged() {
  window.dispatchEvent(new Event("cosmos:notifications-read"));
}

/** The Kind select's options, under the inbox's sections. */
function KindOptions() {
  return (
    <>
      {GROUPS.map((g) => (
        <optgroup key={g.key} label={g.label}>
          {KINDS.filter((k) => g.kinds.includes(k.kind)).map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/** For site admins, the inbox's last section: what waits in site admin (from `/api/me`, as in the bell). */
function AdminSection() {
  const parts = attentionParts(adminAttention(useMe()));
  if (!parts.length) return null;
  return (
    <section className="inbox-group" aria-labelledby="inbox-admin">
      <h2 className="inbox-group-title" id="inbox-admin">
        Admin
      </h2>
      <ul className="note-list note-list-page">
        {parts.map((part) => (
          <li key={part.to}>
            <Link to={part.to} className="note-row note-warn note-unread">
              <span className="note-icon" aria-hidden="true" />
              <span className="note-text">
                <span className="note-title">{part.text}</span>
                <span className="note-where">waiting in site admin</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** `/inbox`: every notification, in sections by kind (Mentions & replies, Runs & regressions, Feedback, and
 * Admin for site admins), with the unread ones marked. */
export function InboxPage() {
  useDocumentTitle("Inbox");
  const [filters, set] = useUrlFilters(KEYS);
  const offset = Number(filters.offset ?? 0);
  const kind = KINDS.some((k) => k.kind === filters.kind) ? (filters.kind as NotificationKind) : undefined;
  const unreadOnly = filters.unread === "1";
  const list = useAsync(() => api.notifications({ unread: unreadOnly || undefined, kind, limit: LIMIT, offset }), [unreadOnly, kind, offset], { keepPrevious: true });
  const markAll = useAction();
  const toast = useToast();
  const open = useOpenNotification(bellChanged);
  const readAll = async () => {
    if (await markAll.run(() => api.markRead({ all: true }))) {
      list.reload();
      bellChanged();
      toast("All notifications marked read");
    }
  };
  const unread = list.data?.unread ?? 0;
  const filtered = unreadOnly || Boolean(kind);
  return (
    <div className="page page-reading">
      <PageHeader
        title="Inbox"
        badges={
          unread ? (
            <Badge tone="info" title="unread">
              {unread} unread
            </Badge>
          ) : null
        }
        meta={[list.data ? plural(list.data.total, "notification") : null]}
        // held while the list loads: on phones the actions sit under the meta line, not beside the title
        metaLoading={!list.data && !list.error}
        actions={
          <>
            <Button size="sm" icon="check" onClick={readAll} disabled={!unread || markAll.busy} keepFocus>
              Mark all read
            </Button>
            <ButtonLink to="/settings/notifications" variant="ghost" size="sm" icon="gear">
              Settings
            </ButtonLink>
          </>
        }
      />
      <div className="inbox-filters" role="group" aria-label="Filter notifications">
        <Segmented
          label="Show"
          value={unreadOnly ? "unread" : "all"}
          onChange={(v) => set({ unread: v === "unread" ? "1" : undefined })}
          options={[
            { value: "all", label: "All" },
            { value: "unread", label: "Unread" },
          ]}
        />
        <Select aria-label="Kind" value={kind ?? ""} onChange={(e) => set({ kind: e.target.value || undefined })}>
          <option value="">Every kind</option>
          <KindOptions />
        </Select>
      </div>
      {markAll.error ? <p className="error-text">{markAll.error}</p> : null}
      <Async state={list} rows={6}>
        {(page) => (
          <>
            {page.items.length ? (
              <>
                {byGroup(page.items).map((group) => {
                  const unreadHere = group.items.filter((i) => !i.read_at).length;
                  return (
                    <section key={group.key} className="inbox-group" aria-labelledby={`inbox-${group.key}`}>
                      <h2 className="inbox-group-title" id={`inbox-${group.key}`}>
                        {group.label}
                        <span className="inbox-group-count muted">{group.items.length}</span>
                        {unreadHere ? (
                          <Badge tone="info" size="sm">
                            {unreadHere} unread
                          </Badge>
                        ) : null}
                      </h2>
                      <ul className="note-list note-list-page">
                        {group.items.map((item) => (
                          <li key={item.id}>
                            <NotificationRow item={item} onOpen={open} project />
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
                <Pager offset={offset} limit={LIMIT} total={page.total} onChange={(o) => set({ offset: String(o) })} />
              </>
            ) : filtered ? (
              <EmptyState
                drawing={unreadOnly && !kind ? "clear" : "nomatch"}
                title={unreadOnly && !kind ? "Nothing unread" : "Nothing here"}
                action={
                  <Button size="sm" onClick={() => set({ unread: undefined, kind: undefined, offset: undefined })}>
                    Show everything
                  </Button>
                }
              />
            ) : (
              <EmptyState drawing="clear" title="Clear sky" />
            )}
            {kind || offset ? null : <AdminSection />}
          </>
        )}
      </Async>
    </div>
  );
}
