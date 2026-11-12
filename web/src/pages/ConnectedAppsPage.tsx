import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type OAuthGrant } from "../api";
import { ProjectAvatar } from "../components/Projects";
import { Async } from "../components/States";
import { Badge, Button, ButtonLink, EmptyState, focusAfterRemoval, PageHeader, Panel, useConfirm, useToast } from "../components/ui";
import { useAsync, useDocumentTitle } from "../hooks";
import { hostOf, scopeLabel } from "../lib/connect";
import { formatDate, timeAgo } from "../lib/format";
import { ACCOUNT_CRUMB } from "../lib/shell";

/** `/settings/connected-apps`: the apps the user allowed to use cosmos over MCP, and revoking them. */
export function ConnectedAppsPage() {
  useDocumentTitle("Connected apps", [ACCOUNT_CRUMB]);
  const grants = useAsync(() => api.grants(), []);
  const [error, setError] = useState<string>();
  const toast = useToast();
  const confirm = useConfirm();

  const revoke = async (grant: OAuthGrant) => {
    const ok = await confirm({ title: `Revoke ${grant.client.name}?`, body: "It stops working at once; connect it again to use it.", confirmLabel: "Revoke" });
    if (!ok) return;
    setError(undefined);
    try {
      await api.revokeGrant(grant.id);
      grants.reload();
      toast(`Revoked ${grant.client.name}`);
      // its row and the Revoke… that had focus go: the list's heading keeps the keyboard here
      focusAfterRemoval("apps-heading");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <PageHeader
        crumbs={[ACCOUNT_CRUMB, { label: "Connected apps" }]}
        title="Connected apps"
        actions={
          <ButtonLink to="/settings/agents/connect" variant="primary" size="sm" icon="plus">
            Connect an app
          </ButtonLink>
        }
      />
      <p className="muted">
        Apps you allowed to use cosmos as you, over MCP. Each sees the projects you can open. API tokens are listed on <Link to="/settings/tokens">API tokens</Link>.
      </p>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <Panel title="Apps" titleId="apps-heading" meta={grants.data ? grants.data.items.length : null}>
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
                      <th scope="col" className="hide-sm">
                        Last used
                      </th>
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
                              {/* on phones, where those columns are hidden: where it sends you, since when, last use */}
                              <span className="small show-sm app-where">
                                Sends you back to <RedirectHosts hosts={g.redirect_hosts} />
                              </span>
                              <span className="small muted show-sm">
                                <span className="app-connected" title={formatDate(g.created_at)}>
                                  Connected {timeAgo(g.created_at)}
                                </span>
                                {" · "}
                                <span className="app-used">{g.last_used_at ? `used ${timeAgo(g.last_used_at)}` : "never used"}</span>
                              </span>
                            </span>
                          </span>
                        </td>
                        <td className="small hide-sm">
                          <RedirectHosts hosts={g.redirect_hosts} />
                        </td>
                        <td>
                          <span className="chip-list">
                            {g.scopes.map((s) => (
                              <Badge key={s} size="sm" title={s}>
                                {scopeLabel(s)}
                              </Badge>
                            ))}
                          </span>
                        </td>
                        <td className="small hide-sm app-connected" title={formatDate(g.created_at)}>
                          {timeAgo(g.created_at)}
                        </td>
                        <td className="small hide-sm app-used">{g.last_used_at ? timeAgo(g.last_used_at) : <span className="muted">never</span>}</td>
                        <td className="row-actions">
                          <Button variant="danger-ghost" size="sm" onClick={() => revoke(g)} aria-label={`Revoke ${g.client.name}`}>
                            Revoke…
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                drawing="first"
                title="No connected apps"
                action={
                  <ButtonLink to="/settings/agents/connect" size="sm" icon="plus">
                    Connect an app
                  </ButtonLink>
                }
              >
                Claude, ChatGPT, Codex, Cursor and other apps can read your runs over MCP once you allow them.
              </EmptyState>
            )
          }
        </Async>
      </Panel>
    </>
  );
}

/** The hosts an app's redirect URIs go to: where the browser lands after you approve it. */
function RedirectHosts({ hosts }: { hosts: string[] }) {
  return (
    <>
      {hosts.map((host) => (
        <span key={host} className="mono app-host">
          {host}
        </span>
      ))}
    </>
  );
}
