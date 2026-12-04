# MCP server

Every cosmos server is also a remote [MCP](https://modelcontextprotocol.io/) server, so an AI app or agent
can read runs, transcripts, studies and comments as the person who connects it, and answer with links to the
exact messages. It is on by default (`COSMOS_MCP=true`) and needs no setup by the operator.

- **URL:** `<your server>/mcp`, for example `https://cosmos.example.org/mcp` (streamable HTTP, stateless).
- **Sign-in:** OAuth 2.1 with cosmos as its own authorization server: the app opens a cosmos consent page, the
  person signs in with their cosmos account and allows it. Apps that cannot do OAuth send a cosmos API token as
  a bearer header instead ([HTTP API and tokens](api.md)).
- **Access:** the app sees exactly what its person can see, in every project they can open, and nothing more.
  Each person finds these steps for their own server on **Settings → Connect an agent**
  (`/settings/agents/connect`), with the URL filled in.

## Connecting a client

Replace `https://cosmos.example.org` with your server's URL.

**Claude** (claude.ai, Desktop and mobile): Settings → Connectors → **Add custom connector**, name it cosmos, paste
`https://cosmos.example.org/mcp`, choose **Connect** and allow access on the cosmos page that opens. On Team and
Enterprise plans an owner may have to add the connector for the organization first.

**ChatGPT** (developer mode): in ChatGPT's settings turn on developer mode (under Apps or Connectors, then
Advanced settings), create a connector named cosmos with the MCP server URL and OAuth authentication, then sign
in to cosmos and allow it. cosmos marks its reading tools read-only, so ChatGPT does not ask before each call.

**Claude Code:**

```bash
claude mcp add --transport http cosmos https://cosmos.example.org/mcp
# then in Claude Code: /mcp, pick cosmos, Authenticate
# or with an API token instead of signing in:
claude mcp add --transport http cosmos https://cosmos.example.org/mcp --header "Authorization: Bearer $COSMOS_TOKEN"
```

**Codex** (CLI, IDE extension and app share `~/.codex/config.toml`):

```toml
[mcp_servers.cosmos]
url = "https://cosmos.example.org/mcp"
# bearer_token_env_var = "COSMOS_TOKEN"   # to use an API token instead of signing in
```

then `codex mcp login cosmos`. Older Codex releases also need `experimental_use_rmcp_client = true` at the top
of the file for HTTP servers.

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`): `{"mcpServers": {"cosmos": {"url":
"https://cosmos.example.org/mcp"}}}`, then **Connect** next to cosmos under Settings → MCP.

**VS Code** (GitHub Copilot agent mode, `.vscode/mcp.json`): `{"servers": {"cosmos": {"type": "http", "url":
"https://cosmos.example.org/mcp"}}}`, then start the server; VS Code asks you to sign in.

**Gemini CLI** (`~/.gemini/settings.json`): `{"mcpServers": {"cosmos": {"httpUrl":
"https://cosmos.example.org/mcp"}}}`, then `/mcp auth cosmos`.

**Any other MCP client** that speaks streamable HTTP: point it at the URL. A client that does OAuth discovers
everything from the server's `401` answer; one that does not can send `Authorization: Bearer <API token>`.

## How sign-in works

For client authors and operators:

- A request without a token gets `401` with a `WWW-Authenticate` header pointing at the protected-resource
  metadata (`/.well-known/oauth-protected-resource`), which names cosmos as the authorization server
  (`/.well-known/oauth-authorization-server`, also served as `/.well-known/openid-configuration`).
- Clients identify themselves with a client ID metadata document (an `https` URL as `client_id`), or register
  with dynamic client registration (`POST /oauth/register`, 10 an hour per address; `COSMOS_OAUTH_DCR=false`
  turns it off).
- The authorization code flow uses PKCE. The consent page (`/oauth/authorize`) names the app and the host it
  will send the person back to, and warns about loopback redirects.
- Scopes: `cosmos:read` (always granted), `cosmos:comment` (the writing tools below) and `offline_access` (a
  refresh token). Access tokens last an hour and refresh tokens 30 days. Tokens are bound to
  `<COSMOS_PUBLIC_URL>/mcp`, so changing the public URL disconnects every app.
- People see and revoke their connected apps on **Settings → Connected apps** (`/settings/connected-apps`);
  revoking ends the app's tokens at once.
- A full-scope API token gets the reading and writing tools; an upload token is refused (403).

## Tools

Reading tools are marked read-only, so clients can run them without asking each time. Writing tools need the
`cosmos:comment` scope and post in the person's name, marked with the app that wrote them.

| Tool | What it does |
| --- | --- |
| `list_projects` | The projects you can open, with your role and run counts |
| `list_runs` | Runs, newest first, with commit, PR, scenarios, conditions, sample counts and health |
| `get_run` | One run: summary, health, manifest and the sample grid |
| `list_samples` | The samples of a run, with errors, limits and scores |
| `get_sample` | One sample: agents and models, scores, branches and the framework panels |
| `get_messages` | A branch's messages in order, with author labels |
| `get_message` | One message in full, with any per-recipient rewrites |
| `get_branch_tree` | A sample's branches (orbit_audit rollbacks) |
| `get_branch_diff` | Two branches of a sample side by side |
| `compare_samples` | Any two transcripts side by side |
| `list_interventions` | The auditor's operations across runs |
| `get_timeline` | One of a sample's Inspect timelines |
| `search` | Full-text search over transcript messages |
| `list_comments` | Comments on a run, sample, study or claim |
| `get_health` | A run's health level (`clean`, `notice` or `dirty`: the app's unflagged, warning and problem) and what raised it |
| `compare_runs` | A run against a baseline run, cell by cell |
| `get_results` | A run's results per target agent for one measure |
| `compare_cells` | Fisher's exact test between two cells of a run's results |
| `get_judge_audit` | A judge audit: people's labels against an LLM judge's |
| `list_highlights` | Saved quotes from transcripts, with tags |
| `list_studies` | A project's L2 studies |
| `get_study` | One study: its brief, its experiments and its conclusions |
| `list_claims`, `get_claim` | A study's claims with L2's verdicts and cosmos's recount |
| `list_tags` | Tags on a target or across a run |
| `list_reports`, `get_report` | A run's or study's write-up, Markdown files, images, HTML reports and pages |
| `get_writeup` | A study's write-up |
| `post_comment` | Writes: a comment on a run, sample, branch, message, range, study or claim |
| `add_highlight` | Writes: proposes a highlight, which a person confirms |
| `tag`, `untag` | Writes: puts or removes your tags on a run, sample, branch or message |
| `add_page`, `update_page` | Writes: a Markdown page on a run or study |

The server also offers three prompts that clients show as commands: `triage_run`, `explain_sample` and
`compare_branches`. An agent token (see [agents](agents.md)) additionally gets `inbox`, `progress`, `step`,
`reply`, `ack`, `fail` and `whoami`.

The authoritative list, with each tool's arguments and output schema, is what the server returns to
`tools/list`; `/llms.txt` names the tools too.

## Limits and known gaps

- Requests count against the same per-user rate limit as the API (600 a minute by default).
- MCP calls see the study conclusions that blind review hides in the web app: an agent is never "blind".
- The server speaks MCP protocol revisions up to 2025-11-25; clients that speak only the 2026-07-28 revision
  cannot connect yet. See [known limitations](../known-limitations.md).
- Behind a reverse proxy, forward `X-Forwarded-For` so the registration limit counts real client addresses.
