/** How each agent connects to cosmos's MCP server (`/settings/agents/connect`); pure, so it is tested. */

export type ClientId = "claude" | "chatgpt" | "claude-code" | "codex" | "cursor" | "vscode" | "gemini" | "rest";

export interface Snippet {
  /** What the block is: a file name, "Terminal", "URL". */
  label: string;
  text: string;
}

export interface Step {
  text: string;
  snippet?: Snippet;
}

export interface ClientGuide {
  id: ClientId;
  name: string;
  /** Where it runs, in a few words. */
  where: string;
  steps: Step[];
  /** The same with a cosmos API token instead of signing in, when the client takes one. */
  token?: Step[];
}

/** The MCP endpoint of the cosmos at `origin` (the server's PUBLIC_URL). */
export function mcpUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/mcp`;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function clientGuides(origin: string): ClientGuide[] {
  const url = mcpUrl(origin);
  const base = origin.replace(/\/+$/, "");
  return [
    {
      id: "claude",
      name: "Claude",
      where: "claude.ai, Desktop and mobile",
      steps: [
        { text: "In Claude, open Settings, then Connectors, and choose Add custom connector." },
        { text: "Name it cosmos and paste the server URL:", snippet: { label: "URL", text: url } },
        { text: "Choose Connect. Sign in to cosmos if asked, and allow the access on the cosmos page that opens." },
        { text: "On Team and Enterprise plans an owner may have to add the connector for the organization first." },
      ],
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      where: "chatgpt.com, developer mode",
      steps: [
        { text: "In ChatGPT settings, turn on developer mode (under Apps or Connectors, then Advanced settings)." },
        { text: "Create a connector named cosmos with this MCP server URL and OAuth authentication:", snippet: { label: "URL", text: url } },
        { text: "Sign in to cosmos and allow the access. cosmos marks its reading tools read-only, so ChatGPT does not ask before each call." },
      ],
    },
    {
      id: "claude-code",
      name: "Claude Code",
      where: "terminal and IDE",
      steps: [
        { text: "Add the server:", snippet: { label: "Terminal", text: `claude mcp add --transport http cosmos ${url}` } },
        { text: "In Claude Code, run /mcp, pick cosmos and choose Authenticate. Your browser opens the cosmos page to allow it." },
      ],
      token: [
        {
          text: "Or pass a cosmos API token (kept in Claude Code's settings):",
          snippet: { label: "Terminal", text: `claude mcp add --transport http cosmos ${url} --header "Authorization: Bearer $COSMOS_TOKEN"` },
        },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      where: "CLI, IDE extension and app",
      steps: [
        { text: "Add cosmos to ~/.codex/config.toml (the CLI, the IDE extension and the app share it):", snippet: { label: "~/.codex/config.toml", text: `[mcp_servers.cosmos]\nurl = "${url}"` } },
        { text: "Sign in; your browser opens the cosmos page to allow it:", snippet: { label: "Terminal", text: "codex mcp login cosmos" } },
        { text: "Older Codex releases also need experimental_use_rmcp_client = true at the top of the file for HTTP servers." },
      ],
      token: [
        {
          text: "Or read a cosmos API token from an environment variable instead of signing in:",
          snippet: { label: "~/.codex/config.toml", text: `[mcp_servers.cosmos]\nurl = "${url}"\nbearer_token_env_var = "COSMOS_TOKEN"` },
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      where: "editor",
      steps: [
        { text: "Add cosmos to ~/.cursor/mcp.json (or .cursor/mcp.json in a project):", snippet: { label: "mcp.json", text: json({ mcpServers: { cosmos: { url } } }) } },
        { text: "In Cursor Settings, under MCP, choose Connect (or Needs login) next to cosmos and allow it on the cosmos page." },
      ],
      token: [
        {
          text: "Or send a cosmos API token from an environment variable:",
          snippet: { label: "mcp.json", text: json({ mcpServers: { cosmos: { url, headers: { Authorization: "Bearer ${env:COSMOS_TOKEN}" } } } }) },
        },
      ],
    },
    {
      id: "vscode",
      name: "VS Code",
      where: "GitHub Copilot agent mode",
      steps: [
        { text: "Add cosmos to .vscode/mcp.json, or to your user configuration with the MCP: Add Server command:", snippet: { label: "mcp.json", text: json({ servers: { cosmos: { type: "http", url } } }) } },
        { text: "Start the server (Start above its entry, or MCP: List Servers). VS Code asks to sign in and opens the cosmos page to allow it." },
      ],
      token: [
        {
          text: "Or ask for a cosmos API token once and keep it in VS Code's secret storage:",
          snippet: {
            label: "mcp.json",
            text: json({
              inputs: [{ type: "promptString", id: "cosmos-token", description: "cosmos API token", password: true }],
              servers: { cosmos: { type: "http", url, headers: { Authorization: "Bearer ${input:cosmos-token}" } } },
            }),
          },
        },
      ],
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      where: "terminal",
      steps: [
        { text: "Add cosmos to ~/.gemini/settings.json:", snippet: { label: "settings.json", text: json({ mcpServers: { cosmos: { httpUrl: url } } }) } },
        { text: "In Gemini CLI, sign in; your browser opens the cosmos page to allow it:", snippet: { label: "Gemini CLI", text: "/mcp auth cosmos" } },
      ],
      token: [
        {
          text: "Or send a cosmos API token from an environment variable:",
          snippet: { label: "settings.json", text: json({ mcpServers: { cosmos: { httpUrl: url, headers: { Authorization: "Bearer $COSMOS_TOKEN" } } } }) },
        },
      ],
    },
    {
      id: "rest",
      name: "Scripts",
      where: "REST API and MCP libraries",
      steps: [
        { text: "Make a cosmos API token (scope full) and call the REST API with it:", snippet: { label: "Terminal", text: `curl -H "Authorization: Bearer $COSMOS_TOKEN" "${base}/api/runs?limit=5"` } },
        { text: `The OpenAPI schema is at ${base}/api/openapi.json (with the same token). MCP client libraries take the token as a bearer header for ${url}.` },
        { text: `${base}/llms.txt is a short guide for agents: the URLs, the endpoints and the page links to cite.` },
      ],
    },
  ];
}

export function isClientId(value: string | null): value is ClientId {
  return ["claude", "chatgpt", "claude-code", "codex", "cursor", "vscode", "gemini", "rest"].includes(value ?? "");
}

/** The host of a URL, or null when it is not one. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** The scope names the connected-apps table shows. */
export const SCOPE_LABELS: Record<string, string> = {
  "cosmos:read": "read",
  "cosmos:comment": "comment",
  offline_access: "stay connected",
};

export function scopeLabel(scope: string): string {
  return SCOPE_LABELS[scope] ?? scope;
}
