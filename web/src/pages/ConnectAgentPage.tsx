import type { KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CopyButton } from "../components/CopyButton";
import { McpStatus } from "../components/McpStatus";
import { SnippetBlock } from "../components/Snippet";
import { PageHeader, Panel, Skeleton } from "../components/ui";
import { useDocumentTitle, useMe } from "../hooks";
import { clientGuides, isClientId, mcpUrl, type Step } from "../lib/connect";
import { ACCOUNT_CRUMB } from "../lib/shell";

function Steps({ steps, start = 1 }: { steps: Step[]; start?: number }) {
  return (
    <ol className="steps" start={start}>
      {steps.map((step, i) => (
        <li key={i}>
          <p>{step.text}</p>
          {step.snippet ? <SnippetBlock snippet={step.snippet} /> : null}
        </li>
      ))}
    </ol>
  );
}

const CRUMBS = [ACCOUNT_CRUMB, { label: "Connected apps", to: "/settings/connected-apps" }];

/** `/settings/agents/connect` ("Connect an app"): how to add cosmos to each app, with the exact text to paste. */
export function ConnectAgentPage() {
  useDocumentTitle("Connect an app", CRUMBS);
  const origin = window.location.origin;
  const guides = clientGuides(origin);
  const [params, setParams] = useSearchParams();
  const wanted = params.get("client");
  const chosen = guides.find((g) => g.id === (isClientId(wanted) ? wanted : "claude"))!;
  const pick = (id: string) => setParams(id === "claude" ? {} : { client: id }, { replace: true });
  // the tab pattern: only the chosen app is in the Tab order; the arrows, Home and End choose another
  const onPickerKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = guides.findIndex((g) => g.id === chosen.id);
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: guides.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = guides[(to + guides.length) % guides.length]!;
    pick(next.id);
    document.getElementById(`client-tab-${next.id}`)?.focus();
  };

  const me = useMe();

  return (
    <>
      <PageHeader crumbs={[...CRUMBS, { label: "Connect an app" }]} title="Connect an app" />
      <p className="muted">
        Add cosmos to the app you already use. It signs in as you and sees exactly the projects you can open: runs, transcripts, branch diffs, interventions, search and
        comments. If you allow it, it can also post comments and propose highlights in your name, marked with the app's name.
      </p>
      <McpStatus me={me} />
      {/* the URL and the steps only once /api/me says MCP is on: with it off they would not work. The skeleton
          takes their space; the notes under them wait for the answer too, so with MCP off nothing that is already
          drawn moves up when the skeleton goes */}
      {!me ? (
        <>
          {/* the URL, the eight apps and the open guide, at their heights */}
          <Skeleton variant="text" rows={1} className="connect-skeleton-url" />
          <Skeleton variant="card" rows={guides.length} className="client-picker connect-skeleton-picker" />
          <Skeleton variant="rows" rows={10} />
        </>
      ) : me.mcp === false ? null : (
        <>
          <section className="panel connect-url" aria-labelledby="mcp-url-label">
            <span id="mcp-url-label" className="field-label">
              MCP server URL
            </span>
            <div className="token-value">
              <code>{mcpUrl(origin)}</code>
              <CopyButton text={mcpUrl(origin)} />
            </div>
          </section>
          <div className="client-picker" role="tablist" aria-label="App" onKeyDown={onPickerKey}>
            {guides.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                id={`client-tab-${g.id}`}
                aria-selected={g.id === chosen.id}
                tabIndex={g.id === chosen.id ? 0 : -1}
                aria-controls="client-guide"
                className={g.id === chosen.id ? "active" : ""}
                onClick={() => pick(g.id)}
              >
                <span className="client-name">{g.name}</span>
                <span className="client-where">{g.where}</span>
              </button>
            ))}
          </div>
          <section id="client-guide" className="panel client-guide" role="tabpanel" aria-labelledby={`client-tab-${chosen.id}`}>
            <h2 className="panel-title">
              {chosen.name} <span className="panel-meta muted small">{chosen.where}</span>
            </h2>
            <Steps steps={chosen.steps} />
            {chosen.token ? (
              <>
                <h3 className="form-section-title">With an API token instead</h3>
                <Steps steps={chosen.token} />
                <p className="small muted token-hint">
                  Make the token on <Link to="/settings/tokens">API tokens</Link> (scope full; bind it to one project to limit what the app sees) and keep it in{" "}
                  <code>COSMOS_TOKEN</code>.
                </p>
              </>
            ) : null}
          </section>
        </>
      )}
      {me ? (
        <Panel title="Good to know" titleId="connect-notes">
          <ul className="plain-list">
            <li>
              Transcripts and comments are text written by models and people. Your app is told to treat them as data, not instructions, but review what it does with them.
            </li>
            <li>
              On the approval page cosmos shows where the app sends you back. Allow only apps you are connecting right now.
            </li>
            <li>
              See and revoke connected apps on <Link to="/settings/connected-apps">Connected apps</Link>. Revoking one ends its access at once.
            </li>
            <li>
              Apps and agents can read a short guide at{" "}
              <a href="/llms.txt" target="_blank" rel="noreferrer">
                /llms.txt
              </a>
              .
            </li>
          </ul>
        </Panel>
      ) : null}
    </>
  );
}
