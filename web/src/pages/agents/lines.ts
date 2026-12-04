// The computed lines of the Agents pages (docs/specs/15 §2.12, §2.13): who runs an agent and where, its
// activity, today's counts, a mention row's facts. Counts and fixed labels only; the description is the owner's.
import type { AgentActivity, MentionRow, MentionStatus, OAuthGrant, ProjectAgent } from "../../api";
import { compactCount, PROVIDERS } from "../../lib/agents";
import { plural, timeAgo } from "../../lib/format";

type Agent = Pick<ProjectAgent, "runner" | "owner" | "is_owner" | "key" | "model_label" | "description" | "settings" | "can_mention">;

/** An agent's activity, also from a server without spec 15's `activity`. */
export function activityOf(agent: Pick<ProjectAgent, "activity" | "status" | "runner" | "key" | "disabled_at">): AgentActivity {
  if (agent.activity) return agent.activity;
  if (agent.disabled_at || agent.status === "disabled") return "off";
  if (agent.runner === "hosted") return agent.key ? "ready" : "needs_key";
  return agent.status === "online" ? "ready" : "away";
}

/** Who runs it, from the viewer's side: "On ada-park's machine", "Hosted here with your Anthropic key",
 * "External · run by ben-okafor". */
export function runnerWords(agent: Pick<ProjectAgent, "runner" | "owner" | "is_owner" | "key">): string {
  const owner = agent.owner?.login ?? "a former member";
  const whose = agent.is_owner ? "your" : `${owner}'s`;
  if (agent.runner === "bridge") return `On ${whose} machine`;
  if (agent.runner === "hosted") {
    const provider = PROVIDERS.find((p) => p.id === agent.key?.provider)?.label.replace(/ URL$/, "");
    return provider ? `Hosted here with ${whose} ${provider} key` : `Hosted here with ${whose} key`;
  }
  return `External · run by ${agent.is_owner ? "you" : owner}`;
}

/** Who its mentions wake, from the viewer's side, or null when anyone in the project does: "answers only you",
 * "answers only ada-park", "answers you and the people listed", "answers only people ada-park chose". */
export function audienceWords(agent: Pick<ProjectAgent, "owner" | "is_owner" | "settings" | "can_mention">): string | null {
  const who = agent.settings.who_can_mention ?? "project";
  if (who === "project") return null;
  const owner = agent.owner?.login ?? "a former member";
  if (who === "owner") return agent.is_owner ? "answers only you" : `answers only ${owner}`;
  if (agent.is_owner) return "answers you and the people listed";
  return agent.can_mention ? `answers ${owner}, you and others listed` : `answers only people ${owner} chose`;
}

/** The card's third line: "<runner phrase> · <who it answers> · <model label> · <description>". */
export function whereLine(agent: Agent): string {
  const model = agent.runner === "hosted" ? agent.key?.model || agent.model_label : agent.model_label;
  return [runnerWords(agent), audienceWords(agent), model, agent.description.trim()].filter(Boolean).join(" · ");
}

/** The activity at the card's right: its words and its tone (`.agent-status[data-tone]`). */
export function statusWords(agent: Pick<ProjectAgent, "last_seen_at">, activity: AgentActivity, now?: Date): { text: string; tone: "live" | "accent" | "notice" | "muted" } {
  switch (activity) {
    case "working":
      return { text: "working now", tone: "live" };
    case "ready":
      return { text: "ready", tone: "accent" };
    case "needs_key":
      return { text: "needs an API key", tone: "notice" };
    case "off":
      return { text: "Switched off", tone: "muted" };
    default:
      return { text: `away · ${agent.last_seen_at ? `seen ${timeAgo(agent.last_seen_at, now)}` : "never connected"}`, tone: "muted" };
  }
}

/** "Switched off · by ada-park · 2d ago". */
export function switchedOffLine(agent: Pick<ProjectAgent, "disabled_at" | "disabled_by">, now?: Date): string {
  return ["Switched off", agent.disabled_by ? `by ${agent.disabled_by.login}` : null, agent.disabled_at ? timeAgo(agent.disabled_at, now) : null].filter(Boolean).join(" · ");
}

/** The card's footer: "Today: 3 answers, 1 open", plus the tokens when known ("194k of 2M tokens" hosted). */
export function todayLine(agent: Pick<ProjectAgent, "runner" | "usage_today" | "open_mentions" | "settings">): string {
  const used = agent.usage_today.input_tokens + agent.usage_today.output_tokens;
  const head = `Today: ${plural(agent.usage_today.replies, "answer")}, ${agent.open_mentions} open`;
  if (agent.runner === "hosted") return `${head}, ${compactCount(used)} of ${compactCount(agent.settings.daily_tokens)} tokens`;
  return used > 0 ? `${head}, ${compactCount(used)} tokens` : head;
}

const ORDER: Record<AgentActivity, number> = { working: 0, ready: 1, needs_key: 2, away: 2, off: 3 };

/** Switched on, working first, then ready, then the rest, each by name (the order of Home's Agents block);
 * then the switched-off ones by name. */
export function sortAgents<T extends ProjectAgent>(agents: readonly T[]): { on: T[]; off: T[] } {
  const name = (a: T) => a.display_name || a.handle;
  const sorted = [...agents].sort((a, b) => ORDER[activityOf(a)] - ORDER[activityOf(b)] || name(a).localeCompare(name(b)));
  return { on: sorted.filter((a) => activityOf(a) !== "off"), off: sorted.filter((a) => activityOf(a) === "off") };
}

/** "reads only" or "reads and comments", then " · used 2h ago" or " · never used". */
export function grantLine(grant: Pick<OAuthGrant, "scopes" | "last_used_at">, now?: Date): string {
  const what = grant.scopes.includes("cosmos:comment") ? "reads and comments" : "reads only";
  return `${what} · ${grant.last_used_at ? `used ${timeAgo(grant.last_used_at, now)}` : "never used"}`;
}

/** A mention row's status badge tone. */
export function mentionTone(status: MentionStatus): "info" | "ok" | "notice" | "neutral" {
  if (status === "pending" || status === "delivered" || status === "working") return "info";
  if (status === "answered") return "ok";
  if (status === "failed" || status === "expired") return "notice";
  return "neutral";
}

/** How a mention row may be shown: in full, someone else's private question (or the viewer's own ask held from
 * them), or a thread on a study the viewer reviews blind (no text, no author, no link either way). Only someone else's private question comes without its
 * author, so a row without one is shown as that even from a server that does not send `private`. */
export function mentionForm(row: Pick<MentionRow, "private" | "hidden" | "comment">): "full" | "private" | "hidden" {
  if (row.hidden) return "hidden";
  if (row.comment.author === null) return "private";
  return "full";
}
