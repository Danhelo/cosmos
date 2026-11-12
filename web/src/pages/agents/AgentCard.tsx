// One agent on the Agents page (docs/specs/15 §2.12 item 2): a teammate card while it is switched on, a compact
// dashed row once it is switched off.
import { Link } from "react-router-dom";
import type { ProjectAgent } from "../../api";
import { Avatar, Satellite } from "../../components/ui";
import { localPath, nowLine, satelliteState } from "../../lib/agents";
import { formatDate, timeAgo } from "../../lib/format";
import { projectPath } from "../../lib/projects";
import { anchorLabel } from "../../lib/threads";
import { activityOf, statusWords, switchedOffLine, todayLine, whereLine } from "./lines";

/** An agent's page. */
export function agentPath(project: string, handle: string): string {
  return projectPath(project, `/agents/${encodeURIComponent(handle)}`);
}

/** Line 2 (`.agent-now`): what it is doing now, or the last thing it answered, or "Nothing waiting". */
export function AgentNow({ agent }: { agent: ProjectAgent }) {
  const now = agent.now;
  if (activityOf(agent) === "working") {
    const line = now ? nowLine(agent) : null;
    const thread = now?.thread;
    return (
      <p className="agent-now">
        {line ? line.charAt(0).toUpperCase() + line.slice(1) : "Working"}
        {now ? " · " : null}
        {now ? thread && !now.private ? <Link to={localPath(thread.url)}>{anchorLabel(thread)}</Link> : "Private question" : null}
      </p>
    );
  }
  const last = agent.last_answer;
  if (!last) return <p className="agent-now muted">Nothing waiting</p>;
  return (
    <p className="agent-now">
      Answered on <Link to={localPath(last.thread.url)}>{anchorLabel(last.thread)}</Link> ·{" "}
      <time dateTime={last.at} title={formatDate(last.at)}>
        {timeAgo(last.at)}
      </time>
    </p>
  );
}

export function AgentCard({ project, agent }: { project: string; agent: ProjectAgent }) {
  const activity = activityOf(agent);
  const to = agentPath(project, agent.handle);
  const name = agent.display_name || agent.handle;
  if (activity === "off") {
    return (
      <li className="agent-card agent-card-disabled">
        <Link to={to} className="agent-card-row">
          <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={28} away />
          <span className="agent-card-name">{name}</span>
          <span className="agent-handle">@{agent.handle}</span>
          <span className="agent-status" data-tone="muted">
            {switchedOffLine(agent)}
          </span>
        </Link>
      </li>
    );
  }
  const status = statusWords(agent, activity);
  const where = whereLine(agent);
  return (
    <li className="agent-card">
      <Satellite avatarSize={40} state={satelliteState(activity)}>
        <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={40} away={activity === "away"} />
      </Satellite>
      <div className="agent-card-body">
        <div className="agent-card-head">
          <Link to={to} className="agent-card-name" title={name}>
            {name}
          </Link>
          <span className="agent-handle">@{agent.handle}</span>
          <span className="agent-status" data-tone={status.tone}>
            {status.text}
          </span>
        </div>
        <AgentNow agent={agent} />
        <p className="agent-where" title={where}>
          {where}
        </p>
        <div className="agent-card-foot">
          <span className="num">{todayLine(agent)}</span>
          <Link to={to} className="agent-card-mentions">
            Its mentions
          </Link>
        </div>
      </div>
    </li>
  );
}
