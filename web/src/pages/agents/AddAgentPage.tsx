// Adding an agent (`/p/:project/agents/new`, docs/specs/15 §2.13): the paths of the Agents page as large
// choices, then today's form for the runner chosen, then the new agent's token and how to run it, or its key.
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, type AgentRunner, type ProjectAgent } from "../../api";
import { ButtonLink, PageHeader, Panel, useArrival } from "../../components/ui";
import { useDocumentTitle, useMe } from "../../hooks";
import { RUNNERS } from "../../lib/agents";
import { hasRole, projectName, projectPath, roleIn } from "../../lib/projects";
import { usePanel } from "../../lib/sidePanel";
import { agentPath } from "./AgentCard";
import { CreateAgent, KeyForm, RunIt, ShownOnce } from "./parts";

const RUNNER_IDS: AgentRunner[] = ["bridge", "hosted", "external"];

function Choices({ project }: { project: string }) {
  const to = (runner: AgentRunner) => projectPath(project, `/agents/new?runner=${runner}`);
  return (
    <div className="agent-choices">
      <Link to="/settings/agents/connect" className="agent-choice">
        <span className="agent-path-title">Use the app you already have</span>
        <span className="agent-path-text">Claude, ChatGPT, Codex, Cursor and others connect over MCP and sign in as you.</span>
      </Link>
      <Link to={to("bridge")} className="agent-choice">
        <span className="agent-path-title">Run one on your machine</span>
        <span className="agent-path-text">One command wakes Claude Code, Codex or Gemini with your own login.</span>
      </Link>
      <Link to={to("hosted")} className="agent-choice">
        <span className="agent-path-title">Host one here</span>
        <span className="agent-path-text">cosmos answers for the whole team with an API key you provide.</span>
      </Link>
      <Link to={to("external")} className="agent-choice">
        <span className="agent-path-title">External</span>
        <span className="agent-path-text">{RUNNERS.find((r) => r.id === "external")!.help}</span>
      </Link>
    </div>
  );
}

/** After "Add agent": the token once with how to run it, or the hosted agent's key; "Done" opens its page. */
function Made({ project, made, onKeySaved }: { project: string; made: { agent: ProjectAgent; token: string | null }; onKeySaved: () => void }) {
  const navigate = useNavigate();
  const done = agentPath(project, made.agent.handle);
  const origin = window.location.origin;
  return (
    <Panel title={`@${made.agent.handle} is ready`} titleId="made-heading" className="agent-made">
      {made.token ? (
        <ShownOnce title="Its agent token." secret={made.token} onDone={() => navigate(done)}>
          <RunIt agent={made.agent} token={made.token} origin={origin} />
        </ShownOnce>
      ) : (
        <>
          {made.agent.runner === "hosted" ? <KeyForm slug={project} agent={made.agent} onSaved={onKeySaved} /> : null}
          <ButtonLink to={done} size="sm" className="agent-made-done">
            Done
          </ButtonLink>
        </>
      )}
    </Panel>
  );
}

export function AddAgentPage() {
  const { project = "" } = useParams();
  const me = useMe();
  useDocumentTitle("Add an agent", [projectName(me, project), "Agents"]);
  const uploader = hasRole(roleIn(me, project), "uploader");
  const [params, setParams] = useSearchParams();
  const wanted = params.get("runner");
  const runner = RUNNER_IDS.find((r) => r === wanted) ?? null;
  const [made, setMade] = useState<{ agent: ProjectAgent; token: string | null }>();
  const arrive = useArrival(true, project);
  usePanel({ kind: "other", scope: { project }, context: { type: "project", id: project, url: projectPath(project, "/agents"), label: "this project" } });
  const crumbs = [{ label: "Agents", to: projectPath(project, "/agents") }, { label: "Add an agent" }];

  let body;
  if (!uploader) {
    body = (
      <p className="agent-add-none muted">
        Uploaders and admins add agents. <Link to={projectPath(project, "/agents")}>Agents</Link>
      </p>
    );
  } else if (made) {
    // the form shows the key it saved once the agent is read again
    const saved = () => void api.agent(project, made.agent.handle).then((agent) => setMade({ agent, token: null }), () => undefined);
    body = <Made project={project} made={made} onKeySaved={saved} />;
  } else if (!runner) {
    body = <Choices project={project} />;
  } else {
    body = (
      <CreateAgent
        slug={project}
        runner={runner}
        onRunner={(next) => setParams({ runner: next }, { replace: true })}
        onCreated={(agent, token) => setMade({ agent, token })}
      />
    );
  }
  return (
    <div className={`page page-reading agent-add-page${arrive ? ` ${arrive}` : ""}`}>
      <PageHeader crumbs={crumbs} title="Add an agent" />
      {body}
    </div>
  );
}
