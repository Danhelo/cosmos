import { describe, expect, it } from "vitest";
import { clientGuides, hostOf, isClientId, mcpUrl, scopeLabel } from "./connect";

describe("connect guides", () => {
  const guides = clientGuides("https://cosmos.example.org/");
  const byId = Object.fromEntries(guides.map((g) => [g.id, g]));
  const snippets = (id: string, token = false) => (token ? byId[id]!.token : byId[id]!.steps)!.flatMap((s) => (s.snippet ? [s.snippet.text] : []));

  it("builds the MCP URL from the origin", () => {
    expect(mcpUrl("https://cosmos.example.org")).toBe("https://cosmos.example.org/mcp");
    expect(mcpUrl("http://localhost:8000//")).toBe("http://localhost:8000/mcp");
  });

  it("covers every client the spec names, each with a snippet", () => {
    expect(guides.map((g) => g.id)).toEqual(["claude", "chatgpt", "claude-code", "codex", "cursor", "vscode", "gemini", "rest"]);
    for (const guide of guides) {
      expect(guide.steps.some((s) => s.snippet), guide.id).toBe(true);
      expect(isClientId(guide.id)).toBe(true);
    }
    expect(isClientId("nope")).toBe(false);
    expect(isClientId(null)).toBe(false);
  });

  it("gives connectors the URL and Claude Code its command", () => {
    expect(snippets("claude")).toEqual(["https://cosmos.example.org/mcp"]);
    expect(snippets("chatgpt")).toEqual(["https://cosmos.example.org/mcp"]);
    expect(snippets("claude-code")).toEqual(["claude mcp add --transport http cosmos https://cosmos.example.org/mcp"]);
    expect(snippets("claude-code", true)[0]).toContain('--header "Authorization: Bearer $COSMOS_TOKEN"');
  });

  it("writes Codex config.toml with OAuth and with bearer_token_env_var", () => {
    expect(snippets("codex")[0]).toBe('[mcp_servers.cosmos]\nurl = "https://cosmos.example.org/mcp"');
    expect(snippets("codex")).toContain("codex mcp login cosmos");
    expect(snippets("codex", true)[0]).toContain('bearer_token_env_var = "COSMOS_TOKEN"');
  });

  it("writes valid JSON for Cursor, VS Code and Gemini CLI", () => {
    const cursor = JSON.parse(snippets("cursor")[0]!);
    expect(cursor).toEqual({ mcpServers: { cosmos: { url: "https://cosmos.example.org/mcp" } } });
    expect(JSON.parse(snippets("cursor", true)[0]!).mcpServers.cosmos.headers.Authorization).toBe("Bearer ${env:COSMOS_TOKEN}");
    expect(JSON.parse(snippets("vscode")[0]!)).toEqual({ servers: { cosmos: { type: "http", url: "https://cosmos.example.org/mcp" } } });
    const vscodeToken = JSON.parse(snippets("vscode", true)[0]!);
    expect(vscodeToken.servers.cosmos.headers.Authorization).toBe("Bearer ${input:cosmos-token}");
    expect(vscodeToken.inputs[0].id).toBe("cosmos-token");
    expect(JSON.parse(snippets("gemini")[0]!)).toEqual({ mcpServers: { cosmos: { httpUrl: "https://cosmos.example.org/mcp" } } });
  });

  it("shows a curl example for the REST API", () => {
    expect(snippets("rest")[0]).toBe('curl -H "Authorization: Bearer $COSMOS_TOKEN" "https://cosmos.example.org/api/runs?limit=5"');
  });

  it("reads the host of a client id", () => {
    expect(hostOf("https://claude.ai/oauth/claude-code-client-metadata")).toBe("claude.ai");
    expect(hostOf("dcr_abc")).toBeNull();
  });

  it("labels scopes", () => {
    expect(scopeLabel("cosmos:read")).toBe("read");
    expect(scopeLabel("offline_access")).toBe("stay connected");
    expect(scopeLabel("other")).toBe("other");
  });
});
