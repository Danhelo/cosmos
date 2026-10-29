import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type OAuthGrant } from "../api";
import { ProjectAvatar } from "../components/Projects";
import { Async, Empty } from "../components/States";
import { useAsync, useDocumentTitle } from "../hooks";
import { hostOf, scopeLabel } from "../lib/connect";
import { formatDate, timeAgo } from "../lib/format";

/** `/settings/connected-apps`: the apps the user allowed to use cosmos over MCP, and revoking them. */
export function ConnectedAppsPage() {
  useDocumentTitle("Connected apps");
  const grants = useAsync(() => api.grants(), []);
  const [error, setError] = useState<string>();

  const revoke = async (grant: OAuthGrant) => {
    if (!window.confirm(`Revoke ${grant.client.name}? It stops working at once; connect it again to use it.`)) return;
    setError(undefined);
    try {
      await api.revokeGrant(grant.id);
      grants.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <h1>Connected apps</h1>
        <div className="head-actions">
          <Link to="/settings/agents/connect" className="btn btn-small">
            Connect an agent
          </Link>
        </div>
      </div>
      <p className="muted">
        Apps you allowed to use cosmos as you, over MCP. Each sees the projects you can open. API tokens are listed on <Link to="/settings/tokens">API tokens</Link>.
      </p>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <section className="panel" aria-labelledby="apps-heading">
        <h2 id="apps-heading" className="panel-title">
          Apps
        </h2>
        <Async state={grants} rows={3}>
          {({ items }) =>
            items.length ? (
              <div className="table-wrap">
                <table className="table apps-table">
                  <thead>
                    <tr>
                      <th scope="col">App</th>
                      <th scope="col" className="hide-sm">
                        Sends you back to
                      </th>
                      <th scope="col">Access</th>
                      <th scope="col" className="hide-sm">
                        Connected
                      </th>
                      <th scope="col">Last used</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((g) => (
                      <tr key={g.id}>
                        <td>
                          <span className="app-cell">
                            <ProjectAvatar slug={g.client.client_id} name={g.client.name} size="sm" />
                            <span className="app-cell-text">
                              <span className="app-name">{g.client.name}</span>
                              <span className="small muted">{g.client.kind === "cimd" ? (hostOf(g.client.client_id) ?? g.client.client_id) : "registered app"}</span>
                            </span>
                          </span>
                        </td>
                        <td className="small hide-sm">
                          {g.redirect_hosts.map((host) => (
                            <span key={host} className="mono app-host">
                              {host}
                            </span>
                          ))}
                        </td>
                        <td>
                          <span className="chip-list">
                            {g.scopes.map((s) => (
                              <span key={s} className="badge" title={s}>
                                {scopeLabel(s)}
                              </span>
                            ))}
                          </span>
                        </td>
                        <td className="small hide-sm" title={formatDate(g.created_at)}>
                          {timeAgo(g.created_at)}
                        </td>
                        <td className="small">{g.last_used_at ? timeAgo(g.last_used_at) : <span className="muted">never</span>}</td>
                        <td className="num">
                          <button type="button" className="btn btn-danger btn-small" onClick={() => revoke(g)} aria-label={`Revoke ${g.client.name}`}>
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No connected apps.">
                <p>
                  <Link to="/settings/agents/connect">Connect an agent</Link> such as Claude, ChatGPT, Codex or Cursor.
                </p>
              </Empty>
            )
          }
        </Async>
      </section>
    </div>
  );
}
