import { Link, useSearchParams } from "react-router-dom";
import { CopyButton } from "../components/CopyButton";
import { PageHeader } from "../components/ui";
import { useDocumentTitle } from "../hooks";
import { clientGuides, isClientId, mcpUrl, type Snippet, type Step } from "../lib/connect";
import { ACCOUNT_CRUMB } from "../lib/shell";

function SnippetBlock({ snippet }: { snippet: Snippet }) {
  return (
    <div className="snippet">
      <div className="snippet-head">
        <span className="snippet-label">{snippet.label}</span>
        <CopyButton text={snippet.text} label="Copy" />
      </div>
      <pre className="snippet-body">
        <code>{snippet.text}</code>
      </pre>
    </div>
  );
}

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

/** `/settings/agents/connect`: how to add cosmos to each agent, with the exact text to paste. */
export function ConnectAgentPage() {
  useDocumentTitle("Connect an agent", CRUMBS);
  const origin = window.location.origin;
  const guides = clientGuides(origin);
  const [params, setParams] = useSearchParams();
  const wanted = params.get("client");
  const chosen = guides.find((g) => g.id === (isClientId(wanted) ? wanted : "claude"))!;
  const pick = (id: string) => setParams(id === "claude" ? {} : { client: id }, { replace: true });

  return (
    <>
      <PageHeader crumbs={[...CRUMBS, { label: "Connect an agent" }]} title="Connect an agent" />
      <p className="muted">
        Add cosmos to the agent you already use. It signs in as you and sees exactly the projects you can open: runs, transcripts, branch diffs, interventions, search and
        comments. If you allow it, it can also post comments and propose highlights in your name, marked with the app's name.
      </p>
      <section className="panel connect-url" aria-labelledby="mcp-url-label">
        <span id="mcp-url-label" className="field-label">
          MCP server URL
        </span>
        <div className="token-value">
          <code>{mcpUrl(origin)}</code>
          <CopyButton text={mcpUrl(origin)} />
        </div>
      </section>
      <div className="client-picker" role="tablist" aria-label="Agent">
        {guides.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            id={`client-tab-${g.id}`}
            aria-selected={g.id === chosen.id}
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
          {chosen.name} <span className="muted small">{chosen.where}</span>
        </h2>
        <Steps steps={chosen.steps} />
        {chosen.token ? (
          <>
            <h3 className="sub-heading">With an API token instead</h3>
            <Steps steps={chosen.token} />
            <p className="small muted">
              Make the token on <Link to="/settings/tokens">API tokens</Link> (scope full; bind it to one project to limit what the agent sees) and keep it in{" "}
              <code>COSMOS_TOKEN</code>.
            </p>
          </>
        ) : null}
      </section>
      <section className="panel" aria-labelledby="connect-notes">
        <h2 id="connect-notes" className="panel-title">
          Good to know
        </h2>
        <ul className="plain-list">
          <li>
            Transcripts and comments are text written by models and people. Your agent is told to treat them as data, not instructions, but review what it does with them.
          </li>
          <li>
            On the approval page cosmos shows where the app sends you back. Allow only apps you are connecting right now.
          </li>
          <li>
            See and revoke connected apps on <Link to="/settings/connected-apps">Connected apps</Link>. Revoking one ends its access at once.
          </li>
          <li>
            Agents can read a short guide at{" "}
            <a href="/llms.txt" target="_blank" rel="noreferrer">
              /llms.txt
            </a>
            .
          </li>
        </ul>
      </section>
    </>
  );
}
