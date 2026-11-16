// Home's Agents block (docs/specs/14 §2.8, "Panel on Home"): above the Threads tab's list, up to three of the
// project's agents that are switched on, each with what it is doing now. Words and states are spec 15's
// (lib/agents.ts); the block refetches when an agent's work moves.
import { useCallback } from "react";
import { Link } from "react-router-dom";
import { api, type AgentActivity, type ProjectAgent } from "../../api";
import { useAsync } from "../../hooks";
import { activityLabel, answeredLine, nowLine, satelliteState, seenLine } from "../../lib/agents";
import { projectPath } from "../../lib/projects";
import { AgentsLive } from "../../pages/agents/AgentsPage";
import { activityOf } from "../../pages/agents/lines";
import { Avatar, Satellite, Skeleton } from "../ui";

/** The most agents the block lists. */
export const HOME_AGENTS = 3;

const ORDER: Record<AgentActivity, number> = { working: 0, ready: 1, away: 2, needs_key: 3, off: 4 };

/** The agents the block lists: switched on, in activity order (working, ready, away, needs an API key), then by
 * name; at most three. */
export function homeAgents<T extends ProjectAgent>(agents: readonly T[]): T[] {
  const name = (a: T) => a.display_name || a.handle;
  return agents
    .filter((a) => activityOf(a) !== "off")
    .sort((a, b) => ORDER[activityOf(a)] - ORDER[activityOf(b)] || name(a).localeCompare(name(b)))
    .slice(0, HOME_AGENTS);
}

/** A row's second line: what it is doing while working, else its last answer, else when it was last seen. */
export function agentLine(agent: ProjectAgent, now?: Date): string {
  const activity = activityOf(agent);
  return (activity === "working" ? nowLine({ now: agent.now ?? null }) : null) ?? answeredLine({ last_answer: agent.last_answer ?? null }, now) ?? seenLine(agent, now);
}

function AgentRow({ project, agent }: { project: string; agent: ProjectAgent }) {
  const activity = activityOf(agent);
  const name = agent.display_name || agent.handle;
  const line = agentLine(agent);
  return (
    <li>
      <Link to={projectPath(project, `/agents/${encodeURIComponent(agent.handle)}`)} className="home-agent">
        <Satellite avatarSize={28} state={satelliteState(activity)}>
          <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={28} away={activity === "away"} />
        </Satellite>
        <span className="home-agent-text">
          <span className="home-agent-head">
            <span className="home-agent-name" title={name}>
              {name}
            </span>
            <span className="home-agent-activity" data-tone={activity === "working" ? "aurora" : "muted"}>
              {activityLabel({ activity })}
            </span>
          </span>
          <span className="home-agent-line" title={line}>
            {line}
          </span>
        </span>
      </Link>
    </li>
  );
}

export function AgentsBlock({ project }: { project: string }) {
  const agents = useAsync(() => api.agents(project), [project]);
  const reload = useCallback(() => agents.reload(), [agents.reload]);
  const items = agents.data?.items;
  const shown = items ? homeAgents(items) : [];
  return (
    <>
      <AgentsLive project={project} agents={items} onMoved={reload} />
      {shown.length ? (
        <section className="home-agents" aria-labelledby="home-agents-title">
          <div className="home-agents-head">
            <h3 id="home-agents-title">Agents</h3>
            <Link to={projectPath(project, "/agents")} className="home-agents-all small">
              All
            </Link>
          </div>
          <ul className="home-agent-list">
            {shown.map((agent) => (
              <AgentRow key={agent.handle} project={project} agent={agent} />
            ))}
          </ul>
        </section>
      ) : !items && !agents.error ? (
        // the block's head and its rows, so the threads under it do not move when the agents land
        <section className="home-agents" aria-label="Agents">
          <Skeleton variant="text" rows={1} label="Loading the agents" className="home-agents-skeleton-head" />
          <Skeleton variant="rows" rows={HOME_AGENTS} label="Loading the agents" className="home-agents-skeleton-rows" />
        </section>
      ) : null}
    </>
  );
}
