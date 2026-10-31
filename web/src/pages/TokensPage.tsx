import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type ApiToken } from "../api";
import { Command } from "../components/Command";
import { CopyButton } from "../components/CopyButton";
import { Async } from "../components/States";
import { Badge, Button, Callout, EmptyState, Field, focusAfterRemoval, Input, PageHeader, Panel, Select, useConfirm, useToast } from "../components/ui";
import { useAsync, useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { hasRole } from "../lib/projects";
import { ACCOUNT_CRUMB } from "../lib/shell";

/** The upload action, the reusable workflow and their inputs (docs/ci-upload.md). */
const CI_UPLOAD_DOCS = "https://github.com/Danhelo/cosmos/blob/main/docs/ci-upload.md";

interface Created {
  name: string;
  token: string;
  project: string | null;
}

/** The token just made, once: the value to copy and how to use it on a laptop and in CI. */
function ShownOnce({ created, onDone }: { created: Created; onDone: () => void }) {
  const origin = window.location.origin;
  // Create token turns off once its name is cleared: focus moves to the value's Copy button
  const value = useRef<HTMLDivElement>(null);
  useEffect(() => value.current?.querySelector("button")?.focus(), [created.token]);
  return (
    <Callout tone="ok" title={`Copy “${created.name}” now. It is not shown again.`} className="token-callout" role="status">
      <div className="token-value" ref={value}>
        <code>{created.token}</code>
        <CopyButton text={created.token} />
      </div>
      <dl className="token-usage">
        <div>
          <dt>On your machine</dt>
          <dd>
            <Command text={`cosmos login --url ${origin} --token <token>`} copy={false} />
          </dd>
        </div>
        <div>
          <dt>In CI</dt>
          <dd>
            Store it as the repository secret <code>COSMOS_TOKEN</code> and set <code>COSMOS_URL</code> to <code>{origin}</code>; <code>cosmos upload</code> reads both. On GitHub, upload with the action <code>Danhelo/cosmos/action@v2</code> or the reusable upload workflow (
            <a href={CI_UPLOAD_DOCS} target="_blank" rel="noreferrer">
              how to upload from CI
            </a>
            ).
          </dd>
        </div>
        <div>
          <dt>Uploads go to</dt>
          <dd>
            {created.project ? (
              <strong>{created.project}</strong>
            ) : (
              <>
                the project you pick with <code>--project</code> when you can upload to several
              </>
            )}
          </dd>
        </div>
      </dl>
      <Button size="sm" onClick={onDone}>
        Done
      </Button>
    </Callout>
  );
}

export function TokensPage() {
  useDocumentTitle("API tokens", [ACCOUNT_CRUMB]);
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const { slug: current } = useCurrentProject();
  const tokens = useAsync(() => api.tokens(), []);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiToken["scope"]>("full");
  const [project, setProject] = useState<string>("");
  const uploadable = (me?.projects ?? []).filter((p) => hasRole(p.role, "uploader"));
  const choices = scope === "upload" ? uploadable : (me?.projects ?? []);
  // An upload token must be bound: default to the current project when it allows uploads.
  const bound = scope === "upload" && !choices.some((p) => p.slug === project) ? (choices.find((p) => p.slug === current) ?? choices[0])?.slug ?? "" : project;
  const [created, setCreated] = useState<Created>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);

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
      toast("Token created");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: ApiToken) => {
    const ok = await confirm({ title: `Revoke “${token.name}”?`, body: "Anything using it stops working at once.", confirmLabel: "Revoke" });
    if (!ok) return;
    try {
      await api.revokeToken(token.id);
      tokens.reload();
      toast(`Revoked “${token.name}”`);
      // its row and the Revoke… that had focus go: the list's heading keeps the keyboard here
      focusAfterRemoval("tokens-heading");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <PageHeader crumbs={[ACCOUNT_CRUMB, { label: "API tokens" }]} title="API tokens" />
      <p className="muted">
        Tokens let the <code>cosmos</code> CLI and CI upload runs. A <strong>full</strong> token can do anything you can; an <strong>upload</strong> token can only upload. A token
        bound to a project sees only that project; upload tokens are always bound to one. To use cosmos from Claude, ChatGPT, Codex or another app, see{" "}
        <Link to="/settings/agents/connect">Connect an app</Link>.
      </p>
      <Panel as="div" className="token-form" title="New token" titleId="new-token">
        <form className="token-fields" onSubmit={create} aria-labelledby="new-token">
          <Field label="Name" className="token-name">
            {(id) => <Input id={id} ref={nameField} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. laptop, ma-auto-evals CI" maxLength={100} required />}
          </Field>
          <Field label="Scope">
            {(id) => (
              <Select id={id} value={scope} onChange={(e) => setScope(e.target.value as ApiToken["scope"])}>
                <option value="full">full</option>
                <option value="upload" disabled={!uploadable.length}>
                  upload
                </option>
              </Select>
            )}
          </Field>
          <Field label="Project">
            {(id) => (
              <Select id={id} value={bound} onChange={(e) => setProject(e.target.value)}>
                {scope === "full" ? <option value="">every project I can open</option> : null}
                {choices.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button type="submit" variant="primary" icon="plus" loading={busy} disabled={!name.trim()} className="token-create">
            {busy ? "Creating…" : "Create token"}
          </Button>
        </form>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {created ? (
          <ShownOnce
            created={created}
            onDone={() => {
              // the callout goes: back to the form, for the next token
              setCreated(undefined);
              nameField.current?.focus();
            }}
          />
        ) : null}
      </Panel>
      <Panel title="Active tokens" titleId="tokens-heading" meta={tokens.data ? tokens.data.items.length : null}>
        <Async state={tokens} rows={3}>
          {({ items }) =>
            items.length ? (
              <div className="table-wrap">
                <table className="table table-stack tokens-table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Token</th>
                      <th scope="col">Scope</th>
                      <th scope="col">Project</th>
                      <th scope="col">Created</th>
                      <th scope="col">Last used</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((t) => (
                      <tr key={t.id}>
                        <td data-label="Name">
                          <strong className="token-name-cell">{t.name}</strong>
                        </td>
                        <td data-label="Token" className="mono small">
                          cos_{t.prefix}_…
                        </td>
                        <td data-label="Scope">
                          <Badge variant="outline" size="sm">
                            {t.scope}
                          </Badge>
                        </td>
                        <td data-label="Project" className="small">
                          {t.project ?? <span className="muted">every project</span>}
                        </td>
                        <td data-label="Created" className="small" title={formatDate(t.created_at)}>
                          {timeAgo(t.created_at)}
                        </td>
                        <td data-label="Last used" className="small">
                          {t.last_used_at ? timeAgo(t.last_used_at) : <span className="muted">never</span>}
                        </td>
                        <td className="row-actions">
                          <Button variant="danger-ghost" size="sm" onClick={() => revoke(t)} aria-label={`Revoke ${t.name}…`}>
                            Revoke…
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState icon="terminal" title="No tokens yet.">
                Make one above for the <code>cosmos</code> CLI on your laptop, or for CI.
              </EmptyState>
            )
          }
        </Async>
      </Panel>
    </>
  );
}
