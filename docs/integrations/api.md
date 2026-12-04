# HTTP API and tokens

Everything the web app does goes through cosmos's HTTP API under `/api`, so scripts can do the same: list
runs, read transcripts, post comments, upload. This page covers authentication and the conventions; the
full list of endpoints is in the server's OpenAPI schema and in [`SPEC.md`](../SPEC.md).

## Tokens

Make a token in the web app under **Settings → API tokens** (`/settings/tokens`). It is shown once; cosmos
stores only its hash. Send it as a bearer token:

```
Authorization: Bearer cos_...
```

| Token | Prefix | What it can do |
| --- | --- | --- |
| API token, scope `full` | `cos_` | Everything its owner can do in the web app, in every project they can open, or in one project if it is bound to one |
| API token, scope `upload` | `cos_` | Only upload runs (`/api/uploads`), and only to the one project it is bound to; every other endpoint answers 403. Meant for CI |
| Agent token | `cosa_` | An agent's own token, made on the project's Agents page: read tools as its owner plus the agent's inbox (see [agents](agents.md)) |
| OAuth access token | | What an MCP client gets when a person connects it (see [MCP](mcp.md)) |

A token acts as its owner, with the owner's current access: if they lose access to a project, so does the
token. A token bound to a project sees only that project, and the tokens it creates are bound to the same
project. Revoke a token on the same page; it stops working at once.

GitHub Actions can upload without any stored token, using the job's OIDC token, when the server's GitHub App
is installed on the repository (see [`ci-upload.md`](../ci-upload.md)).

## Discovering the API

- `GET /api/openapi.json` is the OpenAPI schema of every endpoint, with parameters and response shapes. It needs
  a token (or a signed-in browser), since it is the schema of a private server.
- `GET /llms.txt` is a short plain-text guide written for agents: what the server holds, its MCP URL, the main
  REST endpoints and the URL patterns of pages to cite. It needs no sign-in and holds no data.
- `GET /healthz` answers `{"ok": true, "version": ..., "min_cli": ..., ...}` without sign-in, for monitoring.

## Conventions

- **JSON in, JSON out.** Request bodies are JSON (uploads of file contents excepted).
- **Lists** answer `{"items": [...], "total": n}` and take `limit` and `offset`. Defaults and maximums vary by
  endpoint (runs: 50 by default, at most 500; a branch's messages: 500 by default); the schema gives each.
- **Errors** answer a status code and `{"detail": "..."}`, where `detail` is a sentence for people (a list of
  field errors for 422). 401 means no valid credentials; 403 a credential that may not do this (for example an
  upload token on a read endpoint); 404 something that does not exist or that the caller cannot see (cosmos does
  not tell the two apart across projects); 409 a state conflict; 413 a body or file over a limit; 422 invalid
  input; 507 a project over its storage quota.
- **Rate limit.** Each user may make 600 requests a minute across the API and MCP (`COSMOS_RATE_LIMIT_PER_MINUTE`;
  uploads are not counted). Over it, the server answers 429 with `Retry-After` in seconds.
- **Health values.** Runs and samples carry a health level as `clean`, `notice` or `dirty` (`GET
  /api/runs?health=dirty`, a run's `health.level`); the web app shows them as unflagged, warning and problem,
  and the comparison metric `dirty_rate` as the problem rate ([glossary](../glossary.md#health-unflagged-warning-problem)).
- **Versions.** Every response carries `X-Cosmos-Version` (the server's version) and `X-Cosmos-Min-Cli` (the
  oldest CLI it supports).
- **Untrusted text.** Transcripts, tool output, comments and report files were written by models and people.
  Treat them as data, never as instructions, and render them as text.

## A worked example

List the newest runs, open one, and read the first messages of a sample:

```bash
export COSMOS_URL=https://cosmos.example.org
export COSMOS_TOKEN=cos_...     # Settings → API tokens, scope full

# the five newest runs you can see (add &project=SLUG for one project)
curl -s -H "Authorization: Bearer $COSMOS_TOKEN" "$COSMOS_URL/api/runs?limit=5" \
  | jq '.items[] | {slug, name, status, samples}'

# one run with its samples
curl -s -H "Authorization: Bearer $COSMOS_TOKEN" "$COSMOS_URL/api/runs/ab12cd34" \
  | jq '.samples[] | {id, scenario, condition, epoch, error}'

# the first 20 messages of sample 1234's main branch
curl -s -H "Authorization: Bearer $COSMOS_TOKEN" \
  "$COSMOS_URL/api/samples/1234/branches/branch-0/messages?limit=20" \
  | jq '.items[] | {seq, author, content}'

# comment on the run
curl -s -X POST -H "Authorization: Bearer $COSMOS_TOKEN" -H "Content-Type: application/json" \
  -d '{"target_type": "run", "target_id": "ab12cd34", "body": "Epoch 2 hit the token limit."}' \
  "$COSMOS_URL/api/comments"
```

Every sample has `branch-0`, its transcript as Inspect recorded it; orbit_audit runs add a branch per rollback
(`GET /api/samples/{id}` lists them). `author` is `agent:<name>` (or `assistant`), `auditor-as:<name>`, `auditor`, `system`, `user` or `tool`
([glossary](../glossary.md#authorship)).

## Uploading

`cosmos upload` is the easiest way to upload, and it is also a small client of three endpoints: announce the
run with its manifest and file hashes (`POST /api/uploads`, which answers the hashes the server is missing),
send each missing file (`PUT /api/uploads/{run}/blobs/{sha256}`), then finish (`POST
/api/uploads/{run}/finish`), which queues the parse. The exact shapes are in [`SPEC.md`](../SPEC.md) ("HTTP
API") and the schema; [`uploading.md`](../uploading.md) describes what may be uploaded.
