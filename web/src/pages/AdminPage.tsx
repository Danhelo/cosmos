import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type AdminUser, type SiteRole } from "../api";
import { Async } from "../components/States";
import { AttentionLinks } from "../components/Bell";
import { Avatar, Badge, Button, Callout, cx, EmptyState, PageHeader, Panel, Select, useConfirm, useToast } from "../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, formatMonths, plural, queueLine, timeAgo } from "../lib/format";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { ADMIN_CRUMB, adminAttention } from "../lib/shell";

/** The disk in use, with marks where uploads warn and where they are refused. Drawn in SVG, whose widths and
 * positions are attributes (no inline styles). */
/** The disk's use as a bar, with marks where uploads warn and where they are refused (also on Server). */
export function DiskBar({ pct, warn, refuse, className }: { pct: number; warn: number; refuse: number; className?: string }) {
  const tone = pct >= refuse ? "danger" : pct >= warn ? "notice" : "ok";
  return (
    <div className={cx("disk", className)}>
      <svg className="disk-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Disk used">
        <rect className={`disk-fill disk-${tone}`} x="0" y="0" height="100%" width={`${Math.min(100, Math.max(0, pct))}%`} />
        <line className="disk-mark" x1={`${warn}%`} x2={`${warn}%`} y1="0" y2="100%">
          <title>{`warn at ${warn}%`}</title>
        </line>
        <line className="disk-mark disk-mark-refuse" x1={`${refuse}%`} x2={`${refuse}%`} y1="0" y2="100%">
          <title>{`uploads refused at ${refuse}%`}</title>
        </line>
      </svg>
    </div>
  );
}

function UserRow({ user, onSaved }: { user: AdminUser; onSaved: () => void }) {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const [error, setError] = useState<string>();
  const self = me?.login === user.login;
  const patch = async (body: { role?: SiteRole; disabled?: boolean }, done: string) => {
    setError(undefined);
    try {
      await api.patchUser(user.id, body);
      toast(done);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const disable = async () => {
    const ok = await confirm({
      title: `Disable ${user.login}?`,
      body: "They are signed out at once and cannot sign in again until you enable them. Their runs and comments stay.",
      confirmLabel: "Disable",
    });
    if (ok) await patch({ disabled: true }, `Disabled ${user.login}`);
  };
  return (
    <tr className={user.disabled ? "row-disabled" : ""}>
      <td data-label="User">
        <span className="person">
          <Avatar kind="user" login={user.login} src={user.avatar_url} />
          <span>
            <strong>{user.login}</strong>
            {user.disabled ? (
              <Badge variant="outline" size="sm" className="user-disabled">
                disabled
              </Badge>
            ) : null}
            {user.name ? <span className="muted small block">{user.name}</span> : null}
          </span>
        </span>
        {error ? <div className="error-text small">{error}</div> : null}
      </td>
      <td data-label="Site role">
        <Select size="sm" aria-label={`Site role for ${user.login}`} value={user.role} disabled={self} onChange={(e) => void patch({ role: e.target.value as SiteRole }, `${user.login} is now ${e.target.value === "site_admin" ? "a site admin" : "a user"}`)}>
          <option value="user">user</option>
          <option value="site_admin">site admin</option>
        </Select>
      </td>
      <td data-label="Projects">
        {user.projects?.length ? (
          <ul className="chip-list">
            {user.projects.map((p) => (
              <li key={p.slug}>
                <Link to={projectPath(p.slug, "/settings/members")} className="chip" title={p.source === "repo" ? "through a linked repository" : "invited"}>
                  <span className="mono">{p.slug}</span> <span className="muted">{p.role}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <span className="muted small">{user.role === "site_admin" ? "all (site admin)" : "none"}</span>
        )}
      </td>
      <td className="small" data-label="Access checked">
        {user.access_checked_at ? timeAgo(user.access_checked_at) : <span className="muted">never</span>}
      </td>
      <td className="small" data-label="Joined">
        {timeAgo(user.created_at)}
      </td>
      <td className="row-actions">
        {self ? null : user.disabled ? (
          <Button size="sm" variant="ghost" onClick={() => void patch({ disabled: false }, `Enabled ${user.login}`)}>
            Enable
          </Button>
        ) : (
          <Button size="sm" variant="danger-ghost" onClick={() => void disable()} aria-label={`Disable ${user.login}…`}>
            Disable…
          </Button>
        )}
      </td>
    </tr>
  );
}

/** `/admin`: what waits, and the server's storage. */
export function AdminPage() {
  useDocumentTitle("Overview", [ADMIN_CRUMB]);
  const me = useMe();
  const admin = isSiteAdmin(me);
  const attention = adminAttention(me);
  // Nothing is fetched until we know the viewer is a site admin (others would only collect 403s).
  const stats = useAsync(() => (admin ? api.adminStats() : new Promise<never>(() => undefined)), [admin]);
  return (
    <>
      {/* Overview is where "Site admin" leads: that crumb is no link here */}
      <PageHeader crumbs={[{ label: ADMIN_CRUMB.label }, { label: "Overview" }]} title="Overview" />
      {attention.total ? (
        <Callout tone="info" icon="bell" title="Needs attention" className="admin-attention">
          <AttentionLinks attention={attention} />
        </Callout>
      ) : null}
      <Panel title="Storage" titleId="storage-heading">
        <Async state={stats} rows={4}>
          {(s) => {
            const warn = s.warn_pct ?? 70;
            const refuse = s.refuse_pct ?? 90;
            return (
              <>
                {s.disk.pct >= warn ? (
                  <Callout tone={s.disk.pct >= refuse ? "danger" : "notice"} role="alert">
                    Disk is {s.disk.pct.toFixed(0)}% full. {s.disk.pct >= refuse ? "Uploads are being refused." : `Uploads stop at ${refuse}%.`}
                  </Callout>
                ) : null}
                <div className="stat-row">
                  <div className="stat">
                    <div className="stat-value num">{s.runs}</div>
                    <div className="stat-label">runs</div>
                  </div>
                  <div className="stat">
                    <div className="stat-value num">{formatBytes(s.blobs_bytes)}</div>
                    <div className="stat-label">blobs</div>
                  </div>
                  <div className="stat">
                    <div className="stat-value num">{s.disk.pct.toFixed(1)}%</div>
                    <div className="stat-label">
                      disk ({formatBytes(s.disk.used)} of {formatBytes(s.disk.total)})
                    </div>
                  </div>
                  <div className="stat">
                    <div className="stat-value num">{formatMonths(s.projected_months_to_warn)}</div>
                    <div className="stat-label">until {warn}% disk at current growth</div>
                  </div>
                  {s.queue ? (
                    <div className="stat">
                      <div className="stat-value num">{s.queue.queued}</div>
                      <div className="stat-label">{queueLine(s.queue)}</div>
                    </div>
                  ) : null}
                </div>
                <DiskBar pct={s.disk.pct} warn={warn} refuse={refuse} />
                <h3 className="sub-heading">Largest runs</h3>
                {s.per_run.length ? (
                  <ul className="bytes-list">
                    {s.per_run.slice(0, 12).map((r) => {
                      const max = s.per_run[0]?.bytes || 1;
                      return (
                        <li key={r.slug}>
                          <span className="bytes-name">
                            {/* the run by its name, its slug muted (a run without a name: the slug alone) */}
                            <Link to={`/runs/${r.slug}`} className={r.name ? "small" : "mono small"}>
                              {r.name ?? r.slug}
                            </Link>
                            <span className="small muted">
                              {r.name ? (
                                <>
                                  {" · "}
                                  <span className="mono">{r.slug}</span>
                                </>
                              ) : null}
                              {r.project ? ` · ${r.project}` : null}
                            </span>
                          </span>
                          <svg className="bytes-bar" aria-hidden="true">
                            <rect x="0" y="0" height="100%" width={`${(r.bytes / max) * 100}%`} />
                          </svg>
                          <span className="small muted num">{formatBytes(r.bytes)}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="muted small">No runs stored.</p>
                )}
              </>
            );
          }}
        </Async>
      </Panel>
    </>
  );
}

/** `/admin/users`: everyone who has signed in, their site role, projects and access checks. */
export function AdminUsersPage() {
  useDocumentTitle("Users", [ADMIN_CRUMB]);
  const me = useMe();
  const admin = isSiteAdmin(me);
  const users = useAsync(() => (admin ? api.adminUsers() : new Promise<never>(() => undefined)), [admin]);
  return (
    <>
      <PageHeader
        crumbs={[ADMIN_CRUMB, { label: "Users" }]}
        title="Users"
        meta={users.data ? [plural(users.data.items.length, "person", "people") + " signed in so far"] : undefined}
        metaLoading={!users.data && !users.error}
      />
      <Panel flush aria-label="Users" className="admin-users">
        <Async state={users} rows={4}>
          {({ items }) =>
            items.length ? (
              <div className="table-wrap">
                <table className="table table-stack users-table">
                  <thead>
                    <tr>
                      <th scope="col">User</th>
                      <th scope="col">Site role</th>
                      <th scope="col">Projects</th>
                      <th scope="col">Access checked</th>
                      <th scope="col">Joined</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((u) => (
                      <UserRow key={u.id} user={u} onSaved={users.reload} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState drawing="first" title="No users yet">
                People appear here once they sign in.
              </EmptyState>
            )
          }
        </Async>
      </Panel>
    </>
  );
}
