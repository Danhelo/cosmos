import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, ApiError, type ConsentDetails } from "../api";
import { ProjectAvatar, RoleBadge } from "../components/Projects";
import { Async } from "../components/States";
import { Avatar, Button, ButtonLink, Callout, EmptyState } from "../components/ui";
import { useAsync, useDocumentTitle } from "../hooks";

function Consent({ details, requestToken }: { details: ConsentDetails; requestToken: string }) {
  const [busy, setBusy] = useState<"allow" | "deny">();
  const [error, setError] = useState<string>();
  const { client } = details;

  const answer = async (approve: boolean) => {
    setBusy(approve ? "allow" : "deny");
    setError(undefined);
    try {
      const { redirect } = await api.answerConsent(requestToken, approve);
      window.location.assign(redirect);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(undefined);
    }
  };

  return (
    <section className="panel consent" aria-labelledby="consent-title">
      <div className="consent-head">
        <ProjectAvatar slug={client.client_id} name={client.name} size="lg" />
        <div>
          <h1 id="consent-title" className="consent-title">
            Allow <strong>{client.name}</strong> to use cosmos as {details.user.login}?
          </h1>
          <p className="small muted consent-identity">
            {client.kind === "cimd" && client.host ? (
              <>
                Identified by <span className="mono">{client.host}</span>
              </>
            ) : (
              <>This app registered itself, so cosmos cannot confirm its name.</>
            )}
          </p>
        </div>
      </div>

      <p className="consent-who small">
        <Avatar kind="user" login={details.user.login} src={details.user.avatar_url} size={20} />
        <span>
          Signed in as <strong>{details.user.name ?? details.user.login}</strong>
          {details.user.name ? <span className="mono muted"> {details.user.login}</span> : null}
        </span>
      </p>
      <p className="consent-redirect">
        After you answer, your browser goes to <strong className="mono">{details.redirect_host}</strong>.
      </p>
      {details.loopback ? (
        <Callout tone="notice" role="note" className="consent-loopback">
          {details.loopback_only
            ? "This app only answers to a program on this computer. "
            : "This answer goes to a program on this computer. "}
          Allow it only if you just started connecting an app here, for example from a terminal or your editor.
        </Callout>
      ) : null}

      <h2 className="consent-heading">It will be able to</h2>
      <ul className="consent-scopes">
        {details.scopes.map((s) => (
          <li key={s.name}>
            <span>{s.description}</span> <code className="small muted">{s.name}</code>
          </li>
        ))}
      </ul>

      <h2 className="consent-heading">In these projects</h2>
      {details.projects.length ? (
        <ul className="consent-projects">
          {details.projects.map((p) => (
            <li key={p.slug}>
              <ProjectAvatar slug={p.slug} name={p.name} size="sm" />
              <span className="grow">{p.name}</span>
              <RoleBadge role={p.role} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">You are not in any project yet.</p>
      )}
      <p className="small muted">It follows your access: projects you join later are included, and ones you leave are not.</p>

      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="consent-actions">
        <Button variant="primary" size="lg" onClick={() => answer(true)} loading={busy === "allow"} disabled={busy !== undefined}>
          {busy === "allow" ? `Sending you to ${details.redirect_host}…` : "Allow"}
        </Button>
        <Button size="lg" onClick={() => answer(false)} loading={busy === "deny"} disabled={busy !== undefined}>
          {busy === "deny" ? "Sending you back…" : "Deny"}
        </Button>
      </div>
      <p className="small muted">
        You can revoke it any time on <Link to="/settings/connected-apps">Connected apps</Link>.
      </p>
    </section>
  );
}

/** `/oauth/consent?request=`: where `/oauth/authorize` sends a signed-in user to allow or deny an app. */
export function ConsentPage() {
  const [params] = useSearchParams();
  const requestToken = params.get("request") ?? "";
  const details = useAsync(() => (requestToken ? api.consent(requestToken) : Promise.resolve(undefined)), [requestToken]);
  // the server refuses a request that expired or was tampered with (400): a page that says so and what to do
  const refused = details.error instanceof ApiError && details.error.status === 400 ? (/expired/i.test(details.error.message) ? "expired" : "invalid") : null;
  useDocumentTitle(refused === "expired" ? "Request expired" : refused ? "Request not valid" : "Allow an app");
  return (
    <div className="page page-form consent-page">
      {refused ? (
        <EmptyState
          variant="page"
          heading="h1"
          icon="link"
          title={refused === "expired" ? "This request expired." : "This request is not valid."}
          action={
            <ButtonLink to="/settings/agents/connect" size="sm">
              How to connect an app
            </ButtonLink>
          }
        >
          {refused === "expired" ? "An app's request to connect stays open for ten minutes. " : ""}Go back to the app and connect again: it brings you back to this page with a new
          request.
        </EmptyState>
      ) : requestToken ? (
        <Async state={details} rows={6}>
          {(data) => (data ? <Consent details={data} requestToken={requestToken} /> : null)}
        </Async>
      ) : (
        <EmptyState
          variant="page"
          heading="h1"
          icon="link"
          title="Nothing to approve here."
          action={
            <ButtonLink to="/settings/agents/connect" size="sm">
              How to connect an app
            </ButtonLink>
          }
        >
          Start connecting from the app you want to use with cosmos. It brings you back to this page.
        </EmptyState>
      )}
    </div>
  );
}
