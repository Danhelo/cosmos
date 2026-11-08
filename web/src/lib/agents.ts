import type { AgentHighlightTotals, AgentProvider, AgentRunner, AgentSettings, AgentTemplate, ProjectAgent } from "../api";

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
  { id: "claude", label: "Claude Code", tail: "-- claude", note: "Claude Code answers with your Claude login, on your machine." },
  { id: "codex", label: "Codex", tail: "-- codex", note: "Codex answers with your ChatGPT login, in a read-only sandbox." },
  { id: "gemini", label: "Gemini CLI", tail: "-- gemini", note: "Gemini CLI answers with your Google login." },
  { id: "acp", label: "ACP agent", tail: "--acp -- my-acp-agent", note: "Any Agent Client Protocol agent over stdio (Goose, OpenCode, an ACP adapter…)." },
  { id: "exec", label: "Your command", tail: "--exec -- ./answer.sh", note: "Gets the mention as JSON on stdin; what it prints is the reply." },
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

/** The path of a cosmos URL the API gave (a thread's page), for an in-app link. */
export function localPath(url: string): string {
  try {
    const parsed = new URL(url, "http://cosmos.invalid");
    return parsed.pathname + parsed.search + parsed.hash;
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
