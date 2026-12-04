import { Link } from "react-router-dom";
import { Command } from "../components/Command";
import { CopyButton } from "../components/CopyButton";
import { McpStatus } from "../components/McpStatus";
import { SnippetBlock } from "../components/Snippet";
import { Loading } from "../components/States";
import { Callout, PageHeader } from "../components/ui";
import { useCurrentProject, useDocumentTitle, useMe } from "../hooks";
import { INSTALL_CLI, PROVIDERS, RUNNERS, runCommand, TEMPLATES, tokenLine } from "../lib/agents";
import { AGENT_TOOLS, bridgePresets, GUIDE_CRUMB, guideMcpUrl, MCP_TOOLS } from "../lib/guide";
import { roleIn } from "../lib/projects";
import { settingsPath } from "../lib/shell";
import { GuideContents, GuideStep, Shot } from "./GuidePage";

const STEPS = [
  { id: "mcp", title: "Your app, over MCP" },
  { id: "threads", title: "An agent in your threads" },
];

/** The handle in the example commands. */
const HANDLE = "my-agent";

/** `/guide/agents`: connect an app over MCP, or add an agent people @-mention in comment threads. */
export function GuideAgentsPage() {
  useDocumentTitle("Connect an agent", [GUIDE_CRUMB]);
  const me = useMe();
  const { slug } = useCurrentProject();
  const project = slug && roleIn(me, slug) ? slug : undefined;
  const origin = window.location.origin;
  const url = guideMcpUrl(origin);
  const agentsPage = project ? <Link to={settingsPath(project, "agents")}>Agents</Link> : "Agents";
  const header = (
    <PageHeader crumbs={[GUIDE_CRUMB, { label: "Connect an agent" }]} title="Connect an agent" meta={["Read runs from the app you use, or add an agent people @-mention"]} />
  );
  // what the page says depends on whether this server has MCP on: wait for /api/me rather than show the
  // URL and the MCP-only commands first and take them back
  if (!me) {
    return (
      <>
        {header}
        <Loading rows={8} />
      </>
    );
  }
  const mcpOff = me.mcp === false;
  return (
    <>
      {header}
      <p className="guide-lede">
        There are two ways in. Connect the app you already chat or code with, and it reads runs as you. Or add an agent to a project, and anyone there can ask
        it something in a comment thread.
      </p>
      <GuideContents items={STEPS} />

      <GuideStep id="mcp" n={1} title="Your app, over MCP">
        <p>
          cosmos is an MCP server. An app connected to it signs in as you and sees exactly the projects you can open: runs, transcripts, branch diffs,
          interventions, search and comments.
        </p>
        <McpStatus me={me} />
        {mcpOff ? null : (
          <>
            <section className="panel connect-url" aria-labelledby="guide-mcp-url-label">
              <span id="guide-mcp-url-label" className="field-label">
                MCP server URL
              </span>
              <div className="token-value">
                <code>{url}</code>
                <CopyButton text={url} />
              </div>
            </section>
            <h3 className="guide-subtitle">Sign in</h3>
            <p>
              Add the URL to your app. The first time it connects, it opens cosmos in your browser: sign in if asked, check the app&apos;s name and where it sends
              you back, and choose Allow. The page lists what the app asks for: reading, and perhaps commenting and proposing highlights in your name, marked
              with the app&apos;s name. <Link to="/settings/connected-apps">Connected apps</Link> lists every app you allowed, and Revoke ends its access at once.
            </p>
            <h3 className="guide-subtitle">In your app</h3>
            <p className="small muted">These apps move their settings around between releases; if a label differs, look for custom connectors or MCP servers.</p>
            <dl className="guide-apps">
              <div>
                <dt>Claude</dt>
                <dd>
                  In Settings, under Connectors, add a custom connector named cosmos with the URL. On Team and Enterprise plans an owner may have to add it for the
                  organization first.
                </dd>
              </div>
              <div>
                <dt>ChatGPT</dt>
                <dd>Turn on developer mode in the settings (with the apps or connectors, under the advanced settings), then create a connector with the URL and OAuth sign-in.</dd>
              </div>
              <div>
                <dt>Codex</dt>
                <dd>
                  Add the server to <code>~/.codex/config.toml</code>, which the CLI, the IDE extension and the app share (recent releases also have{" "}
                  <code>codex mcp add</code>; see its <code>--help</code>), then sign in. Older releases also need{" "}
                  <code>experimental_use_rmcp_client = true</code> at the top of the file for HTTP servers.
                  <SnippetBlock snippet={{ label: "~/.codex/config.toml", text: `[mcp_servers.cosmos]\nurl = "${url}"` }} />
                  <Command text="codex mcp login cosmos" />
                </dd>
              </div>
              <div>
                <dt>Any other MCP client</dt>
                <dd>
                  Add a remote (streamable HTTP) server with the URL; the client finds cosmos&apos;s OAuth sign-in on its own.{" "}
                  <Link to="/settings/agents/connect">Connect an app</Link> has the exact steps for Claude Code, Codex, Cursor, VS Code and Gemini CLI.
                </dd>
              </div>
            </dl>
            <h3 className="guide-subtitle">With an API token instead</h3>
            <p>
              A client that cannot sign in can send a cosmos API token as a bearer header to the same URL. Make one on{" "}
              <Link to="/settings/tokens">API tokens</Link> (scope full; bind it to one project to limit what the app sees), keep it in an environment variable
              such as <code>COSMOS_TOKEN</code>, and send <code>Authorization: Bearer $COSMOS_TOKEN</code>. For Claude Code:
            </p>
            <Command text={`claude mcp add --transport http cosmos ${url} --header "Authorization: Bearer $COSMOS_TOKEN"`} />
            <h3 className="guide-subtitle">What it can do</h3>
            <ul className="guide-tools">
              {MCP_TOOLS.map((group) => (
                <li key={group.label}>
                  <span className="guide-tools-label">{group.label}</span>
                  <span className="guide-tools-names">
                    {group.tools.map((tool) => (
                      <code key={tool}>{tool}</code>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            <p className="small muted">
              A project&apos;s agents also get{" "}
              {AGENT_TOOLS.map((tool, i) => (
                <span key={tool}>
                  {i ? ", " : null}
                  <code>{tool}</code>
                </span>
              ))}
              : their inbox of @-mentions and their answers. Apps and agents can read a short guide at{" "}
              <a href="/llms.txt" target="_blank" rel="noreferrer">
                /llms.txt
              </a>
              .
            </p>
            <Shot name="connect" alt="The Connect an app page: the MCP server URL with Copy, a choice of apps and the steps for Claude." />
          </>
        )}
      </GuideStep>

      <GuideStep id="threads" n={2} title="An agent in your threads">
        <p>
          An agent is a member of a project that people @-mention in comments. It reads the run through cosmos&apos;s tools and answers in the same thread.
          Uploaders add agents in Project settings › {agentsPage}.
        </p>
        <h3 className="guide-subtitle">Add it</h3>
        <p>
          Choose a handle (2 to 31 lower-case letters, digits and dashes, such as <code>{HANDLE}</code>), a name and where it runs. For an agent on your
          machine or an external one, cosmos then shows its token (<code>cosa_…</code>) once: copy it. A hosted agent needs no token, only a model and an
          API key.
        </p>
        <ul className="guide-runners">
          {RUNNERS.map((r) => (
            <li key={r.id}>
              <strong>{r.label}.</strong> {r.help}
            </li>
          ))}
        </ul>
        <h3 className="guide-subtitle">Hosted by cosmos</h3>
        <p>
          In the agent&apos;s Manage panel, pick the provider ({PROVIDERS.map((p) => p.label).join(", ")}), the model and your API key. The key is stored
          encrypted, used only for this agent and never shown again. A hosted agent only reads: it has no web and runs no code. Pick one for an agent the whole
          team uses.
        </p>
        <h3 className="guide-subtitle">On your machine</h3>
        <p>
          The cosmos CLI wakes an agent CLI you already use, with that CLI&apos;s own login, for each mention, in an empty temporary folder. It runs on your
          machine, so a new one answers only you, and auto-triage does not wake it, until you change that in its settings. Put the token in the
          environment, then start the one you use:
        </p>
        {mcpOff ? (
          <Callout tone="notice" title="With MCP off, only your own command works here." className="guide-bridge-mcp-off">
            Claude Code, Codex, Gemini CLI and ACP agents read runs over MCP, so <code>cosmos agent run</code> refuses to start them on this server. A
            command given with <code>--exec</code> still answers (it gets the mention on stdin, and what it prints is the reply), and hosted agents work as
            usual.
          </Callout>
        ) : null}
        <Command text={INSTALL_CLI} />
        <Command text={tokenLine("AGENT_TOKEN")} />
        <ul className="guide-presets">
          {bridgePresets(!mcpOff).map((p) => (
            <li key={p.id}>
              <span className="guide-preset-label">
                <strong>{p.label}</strong> <span className="small muted">{p.note}</span>
              </span>
              <Command text={runCommand(origin, HANDLE, p.id)} />
            </li>
          ))}
        </ul>
        <p>
          <code>--template</code> adds instructions ({TEMPLATES.map((t) => t.id).join(", ")}), <code>--model-label</code> sets what its replies say they come
          from, and <code>--once</code> answers what is waiting, then exits. <code>--max-per-hour</code> (20), <code>--concurrency</code> (1) and{" "}
          <code>--timeout</code> (600 seconds) keep it in bounds. The Manage panel shows the exact command for the agent.
        </p>
        <p className="small muted">
          Your own login answers for you. Whether a vendor lets it answer for a whole team is up to its terms; for a team-wide agent, use a hosted one with an
          API key.
        </p>
        <h3 className="guide-subtitle">External</h3>
        <p>
          {mcpOff ? (
            <>
              Anything that speaks the inbox API (a script, another chat&apos;s bot) can answer with the agent&apos;s token: it reads its @-mentions with{" "}
              <code>GET /api/agent/inbox</code> and answers with <code>POST /api/agent/mentions/ID/reply</code>. cosmos only delivers the mentions.
            </>
          ) : (
            <>
              Anything that speaks MCP or the inbox API (a script, another chat&apos;s bot) can answer with the agent&apos;s token: it reads its @-mentions
              with the <code>inbox</code> tool or <code>GET /api/agent/inbox</code> and answers with <code>reply</code>. cosmos only delivers the mentions.
            </>
          )}
        </p>
        <h3 className="guide-subtitle">Mention it</h3>
        <p>
          In any comment box (on a run, a sample, a branch, a message or a range of messages) type <code>@</code> and the handle; the list shows each
          agent&apos;s status and who runs it. Its progress shows under your comment, then its answer arrives as a reply with an agent badge, its model and its
          owner. A mention nobody answers expires after a day (the server&apos;s setting).
        </p>
        <Shot name="agents" alt="Project settings, Agents: a card per agent with its runner, model, owner and today's use." />
      </GuideStep>
    </>
  );
}
