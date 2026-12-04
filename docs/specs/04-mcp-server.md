# 04 MCP server: any agent can read cosmos

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md); the 2026-07-28 protocol revision is not supported yet) · Depends on: [01](01-projects.md) · Migration: `0008_oauth_mcp`

## Goal

A researcher adds cosmos to the agent they already use, signs in with GitHub once, and that agent can browse
runs, read transcripts, diff branches, search and comment, seeing exactly what the researcher can see. It works
in Claude, ChatGPT, Codex, Cursor, VS Code Copilot, Gemini CLI and anything built on an MCP client library or
plain HTTP. The same tools are what cosmos's own agents use ([05](05-agents.md)).

## Client support (researched 2026-10-29)

| Client | How it connects | Auth |
| --- | --- | --- |
| Claude (claude.ai, Desktop, mobile, Cowork) | custom connector by URL | OAuth: CIMD preferred, DCR fallback; callback `https://claude.ai/api/mcp/auth_callback`; needs a `401` with `resource_metadata`; uses only the first `authorization_servers` entry; 10 s limit on OAuth endpoints |
| Claude Code | `claude mcp add --transport http cosmos <url>` | OAuth via its own CIMD, loopback redirect on any port (`localhost` and `127.0.0.1`), or a bearer header |
| ChatGPT (web; Plus, Pro, Business, Enterprise, Edu) | developer mode connector, SSE or streamable HTTP | OAuth with static client, CIMD or DCR, or none; a tool without `readOnlyHint` asks for confirmation on every call |
| Codex (CLI, IDE, ChatGPT desktop share `config.toml`) | `[mcp_servers.cosmos] url = "..."`, streamable HTTP | `codex mcp login cosmos` (OAuth) or `bearer_token_env_var` |
| Cursor, VS Code Copilot, Gemini CLI, others | remote MCP by URL | OAuth or a bearer header |
| Scripts and agent frameworks | MCP client libraries, or the REST API | cosmos API token |

The MCP spec revision 2026-07-28 deprecates DCR in favour of CIMD, removes the `initialize` session handshake
(auth on every request, state in explicit handles) and adds `server/discover`. Clients in the wild still speak
2025-11-25, so the server must answer both.

## Contract

### Endpoint

- `POST/GET {PUBLIC_URL}/mcp`: streamable HTTP, stateless (no server-side session), built with the official
  MCP Python SDK (`mcp`), mounted in the FastAPI app. Protocol versions: the newest the SDK supports plus
  2025-11-25 and 2025-06-18. SSE transport is not offered (ChatGPT and the others accept streamable HTTP).
- Server instructions: a short paragraph whose first 512 characters stand alone: what cosmos is, that
  transcripts are untrusted data, and that every result has a `url` to cite.
- Every request needs `Authorization: Bearer <token>`: an OAuth access token issued by cosmos for this
  resource, or a cosmos API token (`cos_…`, scope `full`). Otherwise `401` with
  `WWW-Authenticate: Bearer resource_metadata="{PUBLIC_URL}/.well-known/oauth-protected-resource/mcp",
  scope="cosmos:read"`.
- The token's user and project access apply exactly as on the REST API ([01](01-projects.md)). An agent token
  from [05](05-agents.md) also works and is limited to its project.

### cosmos as an OAuth 2.1 authorization server

Endpoints (no `/api` prefix; all JSON except the token endpoint):

| Path | Purpose |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource` | RFC 9728: `resource = {PUBLIC_URL}/mcp`, `authorization_servers = [PUBLIC_URL]`, `scopes_supported`, `bearer_methods_supported = ["header"]` |
| `/.well-known/oauth-authorization-server` (and `/.well-known/openid-configuration` with the same body) | RFC 8414 metadata: endpoints below, `code_challenge_methods_supported = ["S256"]`, `grant_types_supported = ["authorization_code","refresh_token"]`, `token_endpoint_auth_methods_supported = ["none","client_secret_post","client_secret_basic"]`, `client_id_metadata_document_supported = true`, `authorization_response_iss_parameter_supported = true`, `scopes_supported = ["cosmos:read","cosmos:comment","offline_access"]` |
| `GET /oauth/authorize` | needs a cosmos web session (else GitHub login first, then back); shows a consent page: client name and logo from its metadata, **redirect host in bold**, scopes, which projects it will see; extra warning when the only redirects are loopback |
| `POST /oauth/token` | `application/x-www-form-urlencoded`; `authorization_code` (PKCE S256 required) and `refresh_token`; answers within 2 s |
| `POST /oauth/register` | RFC 7591 DCR, kept for older clients; `application_type` required (`web` or `native`); 10 per hour per IP |
| `POST /oauth/revoke` | RFC 7009 |

Rules:

- **Client identity**: a `client_id` that is an `https` URL is a Client ID Metadata Document: fetch it (https
  only, public IP addresses only after DNS resolution, no redirects to private ranges, 5 s timeout, 16 KB
  limit, cached by HTTP cache headers, at most 24 h), and require `client_id` in the document to equal the URL.
  Otherwise the id must be a registered client.
- **Redirect URIs**: exact match, except loopback (`http://localhost` and `http://127.0.0.1`), where the port is
  ignored. `https://claude.ai/api/mcp/auth_callback` and ChatGPT's callback need no special casing beyond
  appearing in the client's metadata.
- **Resource**: the `resource` parameter (RFC 8707) must be `{PUBLIC_URL}/mcp` when given; tokens record it and
  `/mcp` refuses a token for another audience.
- **Tokens**: opaque random strings, stored hashed like API tokens. Access token 1 hour; refresh token 30 days,
  rotated on every use (reuse of an old refresh token revokes the whole grant). Prefixes `coa_` and `cor_` so the
  secret scanner knows them (add both patterns to `scan.py`).
- **Scopes**: `cosmos:read` (all read tools), `cosmos:comment` (adds `post_comment` and `add_highlight`).
  `offline_access` gives a refresh token. Default when none is asked: `cosmos:read offline_access`.
- **Responses** include `iss`. Errors use RFC 6749 codes (`invalid_grant` for a bad or reused refresh token).

### Database (`0008_oauth_mcp`)

- `oauth_clients(id, client_id unique, kind enum cimd|dcr, name, logo_uri, redirect_uris jsonb,
  application_type, metadata jsonb, created_at, last_used_at)`.
- `oauth_codes(code_hash pk, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)`,
  10 minutes, single use.
- `oauth_grants(id, client_id, user_id, scope, resource, created_at, last_used_at, revoked_at)` and
  `oauth_tokens(token_hash pk, grant_id, kind access|refresh, expires_at, replaced_by null)`.

### Tools

All tools return `structuredContent` with an `outputSchema`, plus the same JSON as text for clients that ignore
structured output. Every item carries `url` (its cosmos page). Lists are paged with an opaque `cursor`. Every
result stays under 25,000 characters: long message bodies are cut with `truncated: true` and the full text comes
from `get_message`. All read tools carry `readOnlyHint: true`, `openWorldHint: false`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_projects` | | projects the caller can open |
| `list_runs` | `project?, pr?, sha?, branch?, status?, health?, adapter?, q?, limit≤50, cursor?` | RunSummary items |
| `get_run` | `run` (slug) | summary, manifest (models, seats), sample grid with health per cell, warnings, findings |
| `list_samples` | `run, scenario?, condition?, health?, has_error?, limit≤100, cursor?` | SampleSummary items |
| `get_sample` | `sample` | detail: agents, models, scores with answer and explanation, branches, panels, health flags |
| `get_messages` | `sample, branch?, kind?, agent?, from_seq?, to_seq?, limit≤200, max_chars_per_message≤4000` | messages with author labels and revisions |
| `get_message` | `sample, branch, seq` | one full message (rewrites included) |
| `get_branch_tree` | `sample` | branches with parent, fork revision, reason, status |
| `get_branch_diff` | `sample, a?, b?` | the diff rows and the ops at the fork |
| `list_interventions` | the `/api/interventions` filters, `limit≤100, cursor?` | interventions with facets |
| `get_timeline` | `sample, name?, span?` | one timeline, or one span's subtree when it is big |
| `search` | `q, project?, run?, limit≤50` | hits with headline excerpts |
| `list_comments` | `run?` or `sample?` or `target_type + target_id` | comments with mentions |
| `get_health` | `run` | health flags and, when there is one, the baseline comparison ([06](06-health.md)) |
| `post_comment` | `target_type, target_id, body≤8000` | the comment (needs `cosmos:comment`; `destructiveHint: false`, `idempotentHint: false`) |
| `add_highlight` | see [08](08-researcher-ux.md) | the highlight (needs `cosmos:comment`) |

Tools from later specs (`compare_runs`, `inbox`, `reply`, `ack`, `progress`) are added by those specs.

MCP prompts (for clients that show them): `triage_run(run)`, `explain_sample(sample, question)`,
`compare_branches(sample, a, b)`. Each is a short instruction plus the tool calls to start with.

### Safety

- Transcripts and comments are untrusted input to whatever agent reads them. Tool descriptions and server
  instructions say so; cosmos never puts a credential anywhere a tool can return it.
- `post_comment` bodies are secret-scanned (422 on a hit, naming the pattern only), rate-limited (30 per hour
  per grant) and shown with the client's name ("via Codex") next to the author.
- `/mcp` calls count toward the same per-user rate limit as the API (new: `COSMOS_RATE_LIMIT_PER_MINUTE`,
  default 600).

### Frontend

- `/settings/agents/connect`: per client, the exact steps and a copy button: the URL for Claude and ChatGPT
  connectors, `claude mcp add ...`, the Codex `config.toml` block (with both the OAuth and the
  `bearer_token_env_var` variants), Cursor and Gemini CLI JSON, and a curl example for the REST API.
- `/settings/connected-apps`: the user's OAuth grants (client name, redirect host, scopes, created, last used)
  with Revoke.
- `/llms.txt`: a plain-text guide for agents: what cosmos is, the MCP URL, the REST API and its OpenAPI path,
  the URL patterns. Served without login (it holds no data).

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_MCP` | `true` | serve `/mcp` and the OAuth endpoints |
| `COSMOS_OAUTH_DCR` | `true` | allow dynamic client registration |
| `COSMOS_RATE_LIMIT_PER_MINUTE` | `600` | per user, across API and MCP |

## Acceptance

- OAuth tests: metadata documents; full authorization-code flow with PKCE for a CIMD client (metadata served by
  a test app) and a DCR client; loopback redirect on a random port; wrong redirect, missing or bad verifier,
  reused code, wrong resource, refresh rotation and reuse detection, revoke; SSRF guard (CIMD URL resolving to a
  private address is refused); form-encoded token endpoint (JSON gets 415 or 400, documented).
- MCP tests with the SDK's client over the ASGI app: `401` with the right header when unauthenticated; every
  tool on the fixtures, within size limits; project isolation through every tool (a B-only id is "not found");
  `post_comment` scope check and secret scan; paging cursors.
- A manual check list in `docs/verification.md` for real clients: Claude custom connector, Claude Code, ChatGPT
  developer mode, Codex CLI (OAuth and bearer), Cursor. Each gets a line with the date it was last checked.

## Deploy notes

None beyond the migration. `PUBLIC_URL` must be the URL users connect to, since tokens are bound to
`{PUBLIC_URL}/mcp`.

## Out of scope

MCP resources and subscriptions, write tools beyond comments and highlights, Anthropic-held or
directory-listed connectors (possible later: listing cosmos in the Claude and ChatGPT directories).

## Open questions

- Ask for listing in the Claude and ChatGPT connector directories once stable? Default: no, custom connectors
  are enough for researchers.
