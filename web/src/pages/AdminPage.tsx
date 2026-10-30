import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type AdminUser, type SiteRole } from "../api";
import { Async } from "../components/States";
import { Callout, EmptyState, PageHeader, Panel } from "../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, formatMonths, plural, timeAgo } from "../lib/format";
import { isSiteAdmin, projectPath } from "../lib/projects";
import { ADMIN_CRUMB, adminAttention } from "../lib/shell";

function DiskBar({ pct, warn, refuse }: { pct: number; warn: number; refuse: number }) {
  const tone = pct >= refuse ? "danger" : pct >= warn ? "warn" : "ok";
  return (
    <div className="disk">
      <div className="disk-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Disk used">
        <div className={`disk-fill disk-${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
        <div className="disk-mark" style={{ left: `${warn}%` }} title={`warn at ${warn}%`} />
        <div className="disk-mark disk-mark-refuse" style={{ left: `${refuse}%` }} title={`uploads refused at ${refuse}%`} />
      </div>
    </div>
  );
}

function UserRow({ user, onSaved }: { user: AdminUser; onSaved: () => void }) {
  const me = useMe();
  const [error, setError] = useState<string>();
  const self = me?.login === user.login;
  const patch = async (body: { role?: SiteRole; disabled?: boolean }) => {
    setError(undefined);
    try {
      await api.patchUser(user.id, body);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <tr className={user.disabled ? "row-disabled" : ""}>
      <td>
        <strong>{user.login}</strong>
        {user.name ? <div className="muted small">{user.name}</div> : null}
        {error ? <div className="error-text small">{error}</div> : null}
      </td>
      <td>
        <select aria-label={`Site role for ${user.login}`} value={user.role} disabled={self} onChange={(e) => patch({ role: e.target.value as SiteRole })}>
          <option value="user">user</option>
          <option value="site_admin">site admin</option>
        </select>
      </td>
      <td className="hide-sm">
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
      <td className="small hide-sm">{user.access_checked_at ? timeAgo(user.access_checked_at) : <span className="muted">never</span>}</td>
      <td className="small hide-sm">{timeAgo(user.created_at)}</td>
      <td className="num">
        <button type="button" className={`btn btn-small${user.disabled ? "" : " btn-danger"}`} disabled={self} onClick={() => patch({ disabled: !user.disabled })}>
          {user.disabled ? "Enable" : "Disable"}
        </button>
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
      <PageHeader crumbs={[ADMIN_CRUMB, { label: "Overview" }]} title="Overview" />
      {attention.total ? (
        <Callout tone="info" title="Needs attention" className="admin-attention">
          {attention.requests ? (
            <Link to="/admin/projects">
              {attention.requests} project request{attention.requests === 1 ? "" : "s"}
            </Link>
          ) : null}
          {attention.requests && attention.reports ? " · " : null}
          {attention.reports ? (
            <Link to="/admin/feedback">
              {attention.reports} new feedback report{attention.reports === 1 ? "" : "s"}
            </Link>
          ) : null}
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
                            <Link to={`/runs/${r.slug}`} className="mono small">
                              {r.slug}
                            </Link>
                            {r.project ? <span className="small muted"> · {r.project}</span> : null}
                          </span>
                          <span className="bytes-bar" aria-hidden="true">
                            <span style={{ width: `${(r.bytes / max) * 100}%` }} />
                          </span>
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
      />
      <Panel flush aria-label="Users" className="admin-users">
        <Async state={users} rows={4}>
          {({ items }) =>
            items.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">User</th>
                      <th scope="col">Site role</th>
                      <th scope="col" className="hide-sm">
                        Projects
                      </th>
                      <th scope="col" className="hide-sm">
                        Access checked
                      </th>
                      <th scope="col" className="hide-sm">
                        Joined
                      </th>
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
              <EmptyState icon="user" title="No users yet.">
                People appear here once they sign in.
              </EmptyState>
            )
          }
        </Async>
      </Panel>
    </>
  );
}
