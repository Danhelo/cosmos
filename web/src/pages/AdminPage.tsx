import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type AdminUser, type Role } from "../api";
import { Async, Empty } from "../components/States";
import { useAsync, useDocumentTitle, useMe } from "../hooks";
import { formatBytes, formatMonths, timeAgo } from "../lib/format";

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
  const patch = async (body: { role?: Role; disabled?: boolean }) => {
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
        <select aria-label={`Role for ${user.login}`} value={user.role} disabled={self} onChange={(e) => patch({ role: e.target.value as Role })}>
          <option value="viewer">viewer</option>
          <option value="uploader">uploader</option>
          <option value="admin">admin</option>
        </select>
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

export function AdminPage() {
  useDocumentTitle("Admin");
  const me = useMe();
  const admin = me?.role === "admin";
  // Nothing is fetched until we know the viewer is an admin (others would only collect 403s).
  const stats = useAsync(() => (admin ? api.adminStats() : new Promise<never>(() => undefined)), [admin]);
  const users = useAsync(() => (admin ? api.adminUsers() : new Promise<never>(() => undefined)), [admin]);
  if (me && !admin) return <div className="page"><Empty title="Admins only." /></div>;
  return (
    <div className="page">
      <div className="page-head">
        <h1>Admin</h1>
      </div>
      <div className="admin-grid">
        <section className="panel" aria-labelledby="storage-heading">
          <h2 id="storage-heading" className="panel-title">
            Storage
          </h2>
          <Async state={stats} rows={4}>
            {(s) => {
              const warn = s.warn_pct ?? 70;
              const refuse = s.refuse_pct ?? 90;
              return (
                <>
                  {s.disk.pct >= warn ? (
                    <div className={s.disk.pct >= refuse ? "error-box" : "notice notice-warn"} role="alert">
                      Disk is {s.disk.pct.toFixed(0)}% full. {s.disk.pct >= refuse ? "Uploads are being refused." : `Uploads stop at ${refuse}%.`}
                    </div>
                  ) : null}
                  <div className="stat-row">
                    <div className="stat">
                      <div className="stat-value">{s.runs}</div>
                      <div className="stat-label">runs</div>
                    </div>
                    <div className="stat">
                      <div className="stat-value">{formatBytes(s.blobs_bytes)}</div>
                      <div className="stat-label">blobs</div>
                    </div>
                    <div className="stat">
                      <div className="stat-value">{s.disk.pct.toFixed(1)}%</div>
                      <div className="stat-label">
                        disk ({formatBytes(s.disk.used)} of {formatBytes(s.disk.total)})
                      </div>
                    </div>
                    <div className="stat">
                      <div className="stat-value">{formatMonths(s.projected_months_to_warn)}</div>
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
                            <Link to={`/runs/${r.slug}`} className="mono small">
                              {r.slug}
                            </Link>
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
        </section>
        <section className="panel" aria-labelledby="users-heading">
          <h2 id="users-heading" className="panel-title">
            Users
          </h2>
          <Async state={users} rows={4}>
            {({ items }) =>
              items.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">User</th>
                        <th scope="col">Role</th>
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
                <Empty title="No users yet." />
              )
            }
          </Async>
        </section>
      </div>
    </div>
  );
}
