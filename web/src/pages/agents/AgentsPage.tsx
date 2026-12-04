// The Agents place (`/p/:project/agents`, docs/specs/15 §2.12): each project agent as a teammate, auto-triage,
// the project's recent mentions, and in the aside the ways to add one, the viewer's connected apps and the policy.
import { useCallback, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type ProjectAgent } from "../../api";
import { PanelToggle } from "../../components/SidePanel";
import { Button, ButtonLink, Callout, DisclosureIcon, EmptyState, Kbd, PageHeader, Skeleton, useArrival } from "../../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../../hooks";
import { plural } from "../../lib/format";
import { useLiveStream, useStream } from "../../lib/liveStream";
import { chord } from "../../lib/palette";
import { hasRole, projectName, projectPath, roleIn } from "../../lib/projects";
import { usePanel } from "../../lib/sidePanel";
import { AgentCard } from "./AgentCard";
import { activityOf, grantLine, sortAgents } from "./lines";
import { AutoTriage, MentionList } from "./parts";

/** Reloads the agents when one of the working agents' mentions moves (and on every reload of the live feed). */
function MentionStream({ id, onMoved }: { id: number; onMoved: () => void }) {
  useStream(`mention:${id}`, onMoved, 1000);
  return null;
}

/** Follows what the page shows: each working agent's mention, and the live feed's reloads (after `hello`, and
 * each poll while it polls). The server names a project's own stream by the project's id, which no response
 * gives the web app, so a new mention of an idle agent shows at the next reload. */
export function AgentsLive({ project, agents, onMoved }: { project: string; agents: ProjectAgent[] | undefined; onMoved: () => void }) {
  useLiveStream({ project });
  useStream(`project:${project}`, onMoved, 1000);
  const working = (agents ?? []).map((a) => a.now?.mention_id).filter((id): id is number => typeof id === "number");
  return (
    <>
      {working.map((id) => (
        <MentionStream key={id} id={id} onMoved={onMoved} />
      ))}
    </>
  );
}

function AddAnAgent({ project, uploader, example }: { project: string; uploader: boolean; example: string }) {
  return (
    <section className="agents-aside-section" aria-labelledby="add-agent-heading">
      <h2 id="add-agent-heading" className="agents-aside-title">
        Add an agent
      </h2>
      {uploader ? (
        <>
          <Link to="/settings/agents/connect" className="agent-path">
            <span className="agent-path-title">Use the app you already have</span>
            <span className="agent-path-text">Claude, ChatGPT, Codex, Cursor and others connect over MCP and sign in as you.</span>
          </Link>
          <Link to={projectPath(project, "/agents/new?runner=bridge")} className="agent-path">
            <span className="agent-path-title">Run one on your machine</span>
            <span className="agent-path-text">One command wakes Claude Code, Codex or Gemini with your own login.</span>
            <code className="agent-path-command">cosmos agent run --agent {example} -- claude</code>
          </Link>
          <Link to={projectPath(project, "/agents/new?runner=hosted")} className="agent-path">
            <span className="agent-path-title">Host one here</span>
            <span className="agent-path-text">cosmos answers for the whole team with an API key you provide.</span>
          </Link>
          <Link to={projectPath(project, "/agents/new?runner=external")} className="agent-path-more">
            Or connect your own program (inbox API, webhook)
          </Link>
        </>
      ) : (
        <p className="small muted agent-path-none">Uploaders and admins add agents.</p>
      )}
    </section>
  );
}

function ConnectedApps() {
  const grants = useAsync(() => api.grants(), []);
  const items = grants.data?.items;
  return (
    <section className="agents-aside-section" aria-labelledby="connected-apps-heading">
      <div className="agents-aside-head">
        <h2 id="connected-apps-heading" className="agents-aside-title">
          Your connected apps
        </h2>
        <Link to="/settings/connected-apps" className="small">
          Manage
        </Link>
      </div>
      {items === undefined ? (
        grants.error ? null : (
          <Skeleton variant="text" rows={2} label="Loading your connected apps" />
        )
      ) : items.length ? (
        <ul className="agent-apps">
          {items.map((g) => (
            <li key={g.id}>
              <span className="agent-app-name">{g.client.name}</span>
              <span className="small muted">{grantLine(g)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted agent-apps-none">None yet</p>
      )}
    </section>
  );
}

function RecentMentions({ project }: { project: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="agents-recent" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <DisclosureIcon /> Recent mentions
      </summary>
      {open ? <RecentList project={project} /> : null}
    </details>
  );
}

function RecentList({ project }: { project: string }) {
  const history = useAsync(() => api.mentions(project, { limit: 10 }), [project]);
  if (history.data) return <MentionList items={history.data.items} empty="No mentions yet" />;
  if (history.error && !history.loading)
    return (
      <Callout tone="danger" role="alert" title="Couldn't load the mentions.">
        <Button size="sm" onClick={history.reload}>
          Try again
        </Button>
      </Callout>
    );
  return <Skeleton variant="rows" rows={3} label="Loading the mentions" />;
}

export function AgentsPage() {
  const { project = "" } = useParams();
  // keyed by project, so switching projects never shows the last one's agents while the next one's load
  return <AgentsOf key={project} project={project} />;
}

function AgentsOf({ project }: { project: string }) {
  const me = useMe();
  useDocumentTitle("Agents", [projectName(me, project)]);
  const role = roleIn(me, project);
  const uploader = hasRole(role, "uploader");
  const admin = hasRole(role, "admin");
  const agents = useAsync(() => api.agents(project), [project]);
  const detail = useAsync(() => api.project(project), [project]);
  const reload = useCallback(() => agents.reload(), [agents.reload]);
  const arrive = useArrival(agents.data !== undefined, project);
  usePanel({ kind: "list", scope: { project }, context: { type: "project", id: project, url: projectPath(project, "/agents"), label: "this project" } });

  const items = agents.data?.items;
  const { on, off } = sortAgents(items ?? []);
  const working = on.filter((a) => activityOf(a) === "working").length;
  const mine = (items ?? []).find((a) => a.is_owner && a.runner === "bridge");
  const example = mine?.handle ?? "<handle>";

  let main;
  if (!items) {
    main =
      agents.error && !agents.loading ? (
        <Callout tone="danger" role="alert" title="Couldn't load the agents.">
          <Button size="sm" onClick={agents.reload}>
            Try again
          </Button>
        </Callout>
      ) : (
        <Skeleton variant="card" rows={3} label="Loading the agents" />
      );
  } else if (!items.length) {
    main = (
      <EmptyState
        drawing="first"
        title="No agents yet"
        variant="page"
        heading="h2"
        className={arrive}
        action={
          uploader ? (
            <ButtonLink to={projectPath(project, "/agents/new")} size="sm">
              Add an agent
            </ButtonLink>
          ) : undefined
        }
      >
        Add one, then @ it in any thread.
      </EmptyState>
    );
  } else {
    main = (
      <div className={arrive || undefined}>
        <section className="agent-list" aria-label="Agents">
          <ul className="agent-cards">
            {[...on, ...off].map((a) => (
              <AgentCard key={a.handle} project={project} agent={a} />
            ))}
          </ul>
        </section>
        {detail.data ? <AutoTriage project={detail.data} agents={items} admin={admin} onSaved={detail.reload} /> : null}
        <RecentMentions project={project} />
      </div>
    );
  }

  return (
    <div className="page agents-page">
      <PageHeader
        title="Agents"
        meta={items?.length ? [plural(on.length, "agent"), working ? `${working} working` : null] : undefined}
        metaLoading={!items && !agents.error}
        aside={<PanelToggle />}
      />
      <p className="agents-lead muted">Mention an agent with @ in any thread, or ask one in the side panel (<Kbd>{chord("J")}</Kbd>).</p>
      <AgentsLive project={project} agents={items} onMoved={reload} />
      <div className="agents-layout">
        <div className="agents-main">{main}</div>
        <aside className="agents-aside">
          <AddAnAgent project={project} uploader={uploader} example={example} />
          <ConnectedApps />
          <p className="agents-policy">
            You bring the agent and its credentials. cosmos never stores or proxies a Claude or ChatGPT plan login. <Link to="/guide/agents">More</Link>
          </p>
        </aside>
      </div>
    </div>
  );
}
