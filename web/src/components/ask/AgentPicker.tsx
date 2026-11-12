import type { AgentRunner, ProjectAgent } from "../../api";
import { useMe } from "../../hooks";
import { activityLabel, runnerPhrase, seenLine } from "../../lib/agents";
import { keepEscape } from "../threads/CommentItem";
import { Avatar, Menu, Popover } from "../ui";

/** The agent a conversation is with, as the head shows it. */
export interface AskAgent {
  handle: string;
  runner: AgentRunner;
  owner: string | null;
}

/** An agent's status in the picker: "working", "ready", "away · seen <time>", "needs an API key". */
function pickerStatus(agent: ProjectAgent): string {
  const label = activityLabel(agent);
  return label === "away" ? `away · ${seenLine(agent)}` : label;
}

/**
 * The Ask tab's head (docs/specs/15 §2.10 item 1): the agent chip, "@<handle> answers · private to you", which
 * opens a menu of the project's agents that are switched on (choosing another starts a new conversation), and
 * under it who runs the agent, which is who else can read the question.
 */
export function AgentPicker({ agent, agents, onPick }: { agent: AskAgent; agents: ProjectAgent[]; onPick: (handle: string) => void }) {
  const me = useMe();
  return (
    <div className="ask-head">
      <span onKeyDown={keepEscape}>
        <Popover label={`@${agent.handle} answers · private to you`} className="ask-agent-chip" panelClassName="ask-agent-menu" placement="down-start" menu>
          {(close) => (
            <Menu
              label="Agents"
              onClose={close}
              items={agents.map((a) => ({
                label: (
                  <span className="ask-agent-option">
                    <Avatar kind="agent" handle={a.handle} name={a.display_name} src={a.avatar_url} away={a.activity !== "ready" && a.activity !== "working"} />
                    <span className="ask-agent-handle">@{a.handle}</span>
                    <span className="ask-agent-status">{pickerStatus(a)}</span>
                  </span>
                ),
                onSelect: () => onPick(a.handle),
              }))}
            />
          )}
        </Popover>
      </span>
      <p className="ask-runs">{runnerPhrase(agent.runner, agent.owner, me?.login)}</p>
    </div>
  );
}
