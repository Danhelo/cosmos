import type { AgentActivity, AgentHighlightTotals, AgentProvider, AgentRunner, AgentSettings, AgentTemplate, CommentAuthor, Mentionable, MentionStatus, ProjectAgent, WhoCanMention } from "../api";
import type { SatelliteState } from "../components/ui/Satellite";
import { timeAgo } from "./format";

// The project's Agents page (docs/SPEC.md "v2: Agents in threads"): what each runner is, and the exact
// commands and config an agent's owner copies.

export const RUNNERS: { id: AgentRunner; label: string; help: string }[] = [
  {
    id: "bridge",
    label: "On your machine",
    help: "The cosmos CLI on your machine wakes Claude Code, Codex, Gemini CLI or any ACP agent there; it answers with that CLI's own login.",
  },
  {
    id: "hosted",
    label: "Hosted by cosmos",
    help: "cosmos's worker answers with your API key (Anthropic, OpenAI, OpenRouter or an OpenAI-compatible URL). Only read tools, no web, no code.",
  },
  {
    id: "external",
    label: "External",
    help: "Anything that speaks the inbox API or MCP (a Buzz agent, a script): cosmos only delivers the mentions.",
  },
];

export function runnerLabel(runner: AgentRunner): string {
  return RUNNERS.find((r) => r.id === runner)?.label ?? runner;
}

export const PROVIDERS: { id: AgentProvider; label: string; model: string }[] = [
  { id: "anthropic", label: "Anthropic", model: "claude-sonnet-4-5" },
  { id: "openai", label: "OpenAI", model: "gpt-5" },
  { id: "openrouter", label: "OpenRouter", model: "anthropic/claude-sonnet-4.5" },
  { id: "openai_compatible", label: "OpenAI-compatible URL", model: "the server's model name" },
];

export const TEMPLATES: { id: AgentTemplate; label: string }[] = [
  { id: "explain", label: "explain: answer questions with evidence" },
  { id: "triage", label: "triage: digest a run (dirty samples, limits, rejected ops)" },
  { id: "diff", label: "diff: what changed between branches" },
  { id: "judge", label: "judge: a second opinion on a sample's score" },
];

export interface Preset {
  id: "claude" | "codex" | "gemini" | "acp" | "exec";
  label: string;
  /** What follows `--agent … --url …` in the command. */
  tail: string;
  note: string;
}

export const PRESETS: Preset[] = [
  { id: "claude", label: "Claude Code", tail: "-- claude", note: "Claude Code answers with your Claude login and cosmos's tools only: its own file, shell and web tools are off, and your Claude settings files are not read." },
  { id: "codex", label: "Codex", tail: "-- codex", note: "Codex answers with your ChatGPT login. Its shell, image viewer and web search are switched off and its sandbox is read-only; these are Codex's own settings, so a tool a newer Codex adds may not be covered." },
  { id: "gemini", label: "Gemini CLI", tail: "-- gemini", note: "Gemini CLI answers with your Google login; its shell, file and web tools are switched off." },
  { id: "acp", label: "ACP agent", tail: "--acp -- my-acp-agent", note: "Any Agent Client Protocol agent over stdio (Goose, OpenCode, an ACP adapter…). Its requests to read files, run commands or fetch are refused, but a tool it uses without asking is not: pick an agent that asks first." },
  { id: "exec", label: "Your command", tail: "--exec -- ./answer.sh", note: "Gets the mention as JSON on stdin; what it prints is the reply. It runs with your permissions and can do whatever your command does." },
];

export const TOKEN_ENV = "COSMOS_AGENT_TOKEN";

/** How to get the cosmos CLI without a checkout (as the README says). */
export const INSTALL_CLI = 'uv tool install "cosmos-evals @ git+https://github.com/Danhelo/cosmos"';

/** The line that puts the agent token where `cosmos agent run` reads it (`<token>` when it is not shown). */
export function tokenLine(token?: string): string {
  return `export ${TOKEN_ENV}=${token ?? "<agent token>"}`;
}

export function runCommand(origin: string, handle: string, preset: Preset["id"], template?: AgentTemplate | null): string {
  const found = PRESETS.find((p) => p.id === preset) ?? PRESETS[0]!;
  const extra = template ? ` --template ${template}` : "";
  return `cosmos agent run --agent ${handle} --url ${origin}${extra} ${found.tail}`;
}

/** The cosmos MCP server for an external agent: `mcpServers` JSON with the token as its bearer header. */
export function mcpConfig(origin: string, token?: string): string {
  const config = {
    mcpServers: {
      cosmos: { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token ?? "<agent token>"}` } },
    },
  };
  return JSON.stringify(config, null, 2);
}

/** A long poll of the inbox over REST. */
export function inboxCurl(origin: string): string {
  return `curl -H "Authorization: Bearer $${TOKEN_ENV}" "${origin}/api/agent/inbox?wait=30"`;
}

/** 950, 12.3k, 2.1M. */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, "")}M`;
}

/** A wait in words, to the second under a minute: "6 s", "4 m 12 s", "2 h 5 m", "3 d 4 h". */
export function waitLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const [m, h, d] = [Math.floor(s / 60), Math.floor(s / 3600), Math.floor(s / 86400)];
  if (s < 3600) return s % 60 ? `${m} m ${s % 60} s` : `${m} m`;
  if (s < 86400) return m % 60 ? `${h} h ${m % 60} m` : `${h} h`;
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** What became of an agent's highlight proposals, totals only (docs/specs/12-l2-review.md §12.4):
 * "confirmed 81 · not right 9 · median time to confirm 6 s". */
export function highlightTotalsLine(totals: AgentHighlightTotals): string {
  const median = totals.median_ms_to_confirm;
  return [`confirmed ${totals.confirmed}`, `not right ${totals.not_right}`, ...(median === null ? [] : [`median time to confirm ${waitLabel(median)}`])].join(" · ");
}

export function statusText(agent: Pick<ProjectAgent, "status" | "runner" | "key">): string {
  if (agent.status === "disabled") return "disabled";
  if (agent.runner === "hosted") return agent.key ? "ready" : "needs an API key";
  return agent.status;
}

/** The settings fields a form edits, with their limits (as the server checks them). */
export const LIMITS: { key: keyof AgentSettings; label: string; min: number; max: number; hosted: boolean }[] = [
  { key: "max_pending", label: "Open mentions at a time", min: 1, max: 50, hosted: false },
  { key: "max_steps", label: "Model calls per answer", min: 1, max: 50, hosted: true },
  { key: "max_output_tokens", label: "Output tokens per call", min: 100, max: 32000, hosted: true },
  { key: "daily_replies", label: "Replies a day", min: 1, max: 10000, hosted: true },
  { key: "daily_tokens", label: "Tokens a day", min: 1000, max: 1_000_000_000, hosted: true },
];

/** The choices of `settings.who_can_mention`, narrowest first, worded for the agent's owner (`mine`) or for
 * someone else. */
export const WHO_CAN_MENTION: { id: WhoCanMention; label: (owner: string, mine: boolean) => string }[] = [
  { id: "owner", label: (owner, mine) => (mine ? "Only me" : `Only ${owner}`) },
  { id: "listed", label: (owner, mine) => (mine ? "Me and the people I list" : `${owner} and the people listed`) },
  { id: "project", label: () => "Anyone in the project" },
];

/** The GitHub logins of a "wlanderson0, @octocat" field, as the server stores them: lower-cased, without
 * `@`, each once, sorted. */
export function splitLogins(text: string): string[] {
  const logins = text
    .split(/[\s,]+/)
    .map((login) => login.replace(/^@/, "").toLowerCase())
    .filter(Boolean);
  return [...new Set(logins)].sort();
}

/** What the comment box says of an agent that answers only chosen people, or null when anyone wakes it:
 * "answers only danhelo" when the caller is not among them, "answers chosen people" when they are. */
export function mentionLimitText(item: Extract<Mentionable, { kind: "agent" }>): string | null {
  if (item.who_can_mention === "project") return null;
  if (!item.can_mention) return item.who_can_mention === "owner" ? `answers only ${item.owner}` : `answers only people ${item.owner} chose`;
  return item.who_can_mention === "owner" ? "answers only you" : "answers chosen people";
}

/** The path of a cosmos URL the API gave (a thread's page), for an in-app link. Always one `/` first: a
 * router link takes "<scheme>:" and "//" as another site's address, and a URL's path can start with either. */
export function localPath(url: string): string {
  try {
    const parsed = new URL(url, "http://cosmos.invalid");
    return `/${parsed.pathname.replace(/^[/\\]+/, "")}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

/** A handle the server takes: 2 to 31 lower-case letters, digits and dashes, starting with a letter or digit. */
export function handleProblem(handle: string): string | null {
  if (!handle) return null;
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(handle)) return "2 to 31 lower-case letters, digits and dashes";
  return null;
}

// ------------------------------------------------------------------ agents at work (docs/specs/15 §2.3, §2.6)

/** An agent's activity in words: "working", "ready", "away", "needs an API key", "switched off". */
export function activityLabel(agent: Pick<ProjectAgent, "activity">): string {
  switch (agent.activity) {
    case "working":
      return "working";
    case "ready":
      return "ready";
    case "needs_key":
      return "needs an API key";
    case "off":
      return "switched off";
    default:
      return "away";
  }
}

/** Spec 19 §2.2.6: an agent's satellite by its activity. */
export function satelliteState(activity: AgentActivity | null | undefined): SatelliteState {
  if (activity === "working") return "working";
  if (activity === "ready") return "idle";
  return "away";
}

/** Spec 19 §2.2.6: a turn's satellite by its mention's status. */
export function turnSatellite(status: MentionStatus): SatelliteState {
  if (status === "delivered" || status === "working") return "working";
  if (status === "answered") return "done";
  return "idle";
}

type Agentish = Extract<CommentAuthor, { kind: "agent" }>;

/** Where a turn's agent runs (§2.6 `<where>`): "Claude Code on danhelo's machine" ("on your machine" for its
 * owner), "claude-sonnet-4-5 · hosted", "Buzz · run by wlanderson0". `via` is the runner that answered. An
 * agent deleted since runs nowhere: what answered, then "deleted". */
export function turnWhere(agent: Pick<Agentish, "runner" | "owner" | "model_label" | "deleted">, via: string | null | undefined, me: string | undefined): string {
  const how = (via && via !== "cosmos" ? via : "") || agent.model_label;
  if (agent.deleted) return [how, "deleted"].filter(Boolean).join(" · ");
  const owner = agent.owner ?? "a former member";
  if (agent.runner === "hosted") return [agent.model_label, "hosted"].filter(Boolean).join(" · ");
  if (agent.runner === "bridge") {
    const place = me && agent.owner === me ? "on your machine" : `on ${owner}'s machine`;
    return how ? `${how} ${place}` : place;
  }
  return [how, `run by ${owner}`].filter(Boolean).join(" · ");
}

/** Who runs an agent, for the Ask tab (§2.10): "Runs on danhelo's machine", "Hosted here with your key". */
export function runnerPhrase(runner: AgentRunner, owner: string | null, me: string | undefined): string {
  const mine = !!me && owner === me;
  const whose = mine ? "your" : `${owner ?? "a former member"}'s`;
  if (runner === "bridge") return `Runs on ${whose} machine`;
  if (runner === "hosted") return `Hosted here with ${whose} key`;
  return `Run by ${mine ? "you" : (owner ?? "a former member")}`;
}

/** What an agent is doing now (§2.3): its step line ("Read messages · branch-2"), never a tool's raw name or
 * arguments; "working" alone for a private ask or a thread the viewer may not see; null when it is idle. */
export function nowLine(agent: Pick<ProjectAgent, "now">): string | null {
  const now = agent.now;
  if (!now) return null;
  const step = now.step;
  if (!now.thread || !step) return "working";
  return step.kind === "read" && step.target ? `${step.label} · ${step.target.label}` : step.label;
}

/** "answered on <anchor label> · <time>", or null before its first answer. */
export function answeredLine(agent: Pick<ProjectAgent, "last_answer">, now?: Date): string | null {
  const last = agent.last_answer;
  if (!last) return null;
  return `answered on ${last.thread.label} · ${timeAgo(last.at, now)}`;
}

/** "seen <time>", or "never connected". */
export function seenLine(agent: Pick<ProjectAgent, "last_seen_at">, now?: Date): string {
  return agent.last_seen_at ? `seen ${timeAgo(agent.last_seen_at, now)}` : "never connected";
}

const askKey = (project: string) => `cosmos.ask.agent.${project}`;

/** Switched on: not disabled, not off. */
function switchedOn(agent: Pick<ProjectAgent, "status" | "activity">): boolean {
  return agent.status !== "disabled" && agent.activity !== "off";
}

/** The Ask tab's agent (§2.3, §2.10): the last one the viewer asked in this project, else the first ready or
 * working, else the first switched on by display name; null when none is on. */
export function defaultAskAgent<T extends Pick<ProjectAgent, "handle" | "display_name" | "status" | "activity">>(project: string, agents: readonly T[]): T | null {
  const on = agents.filter(switchedOn);
  let last: string | null = null;
  try {
    last = window.localStorage.getItem(askKey(project));
  } catch {
    // storage blocked: no memory of the last agent asked
  }
  const byName = [...on].sort((a, b) => (a.display_name || a.handle).localeCompare(b.display_name || b.handle));
  return on.find((a) => a.handle === last) ?? byName.find((a) => a.activity === "ready" || a.activity === "working") ?? byName[0] ?? null;
}

/** Remembers the agent the viewer asked in this project. */
export function rememberAskAgent(project: string, handle: string): void {
  try {
    window.localStorage.setItem(askKey(project), handle);
  } catch {
    // storage blocked: the default stays the rule's
  }
}
