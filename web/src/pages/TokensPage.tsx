import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type ApiToken } from "../api";
import { Command } from "../components/Command";
import { CopyButton } from "../components/CopyButton";
import { Async, Empty } from "../components/States";
import { PageHeader } from "../components/ui";
import { useAsync, useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { hasRole } from "../lib/projects";
import { ACCOUNT_CRUMB } from "../lib/shell";

export function TokensPage() {
  useDocumentTitle("API tokens", [ACCOUNT_CRUMB]);
  const me = useMe();
  const { slug: current } = useCurrentProject();
  const tokens = useAsync(() => api.tokens(), []);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiToken["scope"]>("full");
  const [project, setProject] = useState<string>("");
  const uploadable = (me?.projects ?? []).filter((p) => hasRole(p.role, "uploader"));
  const choices = scope === "upload" ? uploadable : (me?.projects ?? []);
  // An upload token must be bound: default to the current project when it allows uploads.
  const bound = scope === "upload" && !choices.some((p) => p.slug === project) ? (choices.find((p) => p.slug === current) ?? choices[0])?.slug ?? "" : project;
  const [created, setCreated] = useState<{ name: string; token: string; project: string | null }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.createToken(name.trim(), scope, bound || null);
      setCreated({ name: res.name, token: res.token, project: res.project });
      setName("");
      tokens.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: ApiToken) => {
    if (!window.confirm(`Revoke "${token.name}"? Anything using it stops working.`)) return;
    try {
      await api.revokeToken(token.id);
      tokens.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <PageHeader crumbs={[ACCOUNT_CRUMB, { label: "API tokens" }]} title="API tokens" />
      <p className="muted">
        Tokens let the <code>cosmos</code> CLI and CI upload runs. A <strong>full</strong> token can do anything you can; an <strong>upload</strong> token can only upload. A token
        bound to a project sees only that project; upload tokens are always bound to one. To use cosmos from Claude, ChatGPT, Codex or another agent, see{" "}
        <Link to="/settings/agents/connect">Connect an agent</Link>.
      </p>
      <form className="panel token-form" onSubmit={create}>
        <h2 className="panel-title">New token</h2>
        <div className="filters">
          <label className="field grow">
            <span className="field-label">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. laptop, ma-auto-evals CI" maxLength={100} required />
          </label>
          <label className="field">
            <span className="field-label">Scope</span>
            <select value={scope} onChange={(e) => setScope(e.target.value as ApiToken["scope"])}>
              <option value="full">full</option>
              <option value="upload" disabled={!uploadable.length}>
                upload
              </option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Project</span>
            <select value={bound} onChange={(e) => setProject(e.target.value)}>
              {scope === "full" ? <option value="">every project I can open</option> : null}
              {choices.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-primary btn-small field-btn" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create token"}
          </button>
        </div>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {created ? (
          <div className="token-once" role="status">
            <p>
              <strong>{created.name}</strong>: copy this token now. It is not shown again.
            </p>
            <div className="token-value">
              <code>{created.token}</code>
              <CopyButton text={created.token} />
            </div>
            <p className="small muted">
              Use it with <Command text={`cosmos login --url ${window.location.origin} --token …`} copy={false} /> or as <code>COSMOS_TOKEN</code> in CI.{" "}
              {created.project ? (
                <>
                  Uploads with it go to <strong>{created.project}</strong>.
                </>
              ) : (
                <>
                  Pick the project with <code>--project</code> when you can upload to several.
                </>
              )}
            </p>
          </div>
        ) : null}
      </form>
      <section className="panel" aria-labelledby="tokens-heading">
        <h2 id="tokens-heading" className="panel-title">
          Active tokens
        </h2>
        <Async state={tokens} rows={3}>
          {({ items }) =>
            items.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col" className="hide-sm">
                        Token
                      </th>
                      <th scope="col">Scope</th>
                      <th scope="col" className="hide-sm">
                        Project
                      </th>
                      <th scope="col" className="hide-sm">
                        Created
                      </th>
                      <th scope="col">Last used</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((t) => (
                      <tr key={t.id}>
                        <td>{t.name}</td>
                        <td className="mono small hide-sm">cos_{t.prefix}_…</td>
                        <td>
                          <span className="badge">{t.scope}</span>
                        </td>
                        <td className="small hide-sm">{t.project ?? <span className="muted">all</span>}</td>
                        <td className="small hide-sm" title={formatDate(t.created_at)}>
                          {timeAgo(t.created_at)}
                        </td>
                        <td className="small">{t.last_used_at ? timeAgo(t.last_used_at) : <span className="muted">never</span>}</td>
                        <td className="num">
                          <button type="button" className="btn btn-danger btn-small" onClick={() => revoke(t)}>
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No tokens yet." />
            )
          }
        </Async>
      </section>
    </>
  );
}
