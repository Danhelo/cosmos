# cosmos build spec (v1)

The contract every part is built against. If you change a contract here, say so in your final report.
Design rationale lives in `docs/design.md`. The v2 sections at the end (starting with "v2: Projects") amend the
v1 contract; where they differ, they win.

## Repo layout

```
pyproject.toml            # one uv project: package `cosmos` (src layout), Python >= 3.11
src/cosmos/
  config.py               # Settings (pydantic-settings), env prefix COSMOS_
  db.py                   # SQLAlchemy 2.0 engine/session factory (sync, psycopg 3)
  models.py               # ORM models (tables below)
  migrations/             # Alembic env + versions; `cosmos migrate` runs upgrade head
  storage.py              # BlobStore protocol; DiskBlobStore, S3BlobStore (boto3 optional extra)
  auth.py                 # GitHub OAuth, repo-access check, sessions, API tokens, role deps
  logfiles.py             # recognise Inspect logs, read their eval spec (stdlib only; parser and CLI)
  ingest/
    parse.py              # PURE: .eval / results json -> dataclasses below. No DB, no network.
    context.py, output.py # per-sample context the adapters share; the parse dataclasses
    adapters/             # orbit, orbit_audit, inspect_swarm, agents (see "v2: Inspect ingest and adapters")
    load.py               # writes parse output into Postgres for one run (idempotent per run)
  jobs.py                 # Postgres job queue (enqueue, claim with FOR UPDATE SKIP LOCKED, finish/fail)
  worker.py               # `cosmos worker` loop: claim job -> parse+load -> mark run ready/failed
  api/
    app.py                # create_app(settings) -> FastAPI; mounts routers + serves web/dist SPA
    routers: auth.py, runs.py, samples.py, interventions.py, comments.py, uploads.py, tokens.py, admin.py, search.py
  cli.py                  # Typer app `cosmos`: upload, import-drive, login, worker, migrate, serve, reindex, create-admin, backup
web/                      # React + Vite + TypeScript SPA, `npm run build` -> web/dist
tests/                    # pytest; fixtures: mockrun, rollback, inspect, swarm (see "Tests")
deploy/                   # Dockerfile, docker-compose.yml, Caddyfile, .env.example, coolify notes, backup.sh
.github/workflows/        # ci.yml, release.yml (multi-arch GHCR), upload.yml (reusable upload workflow)
```

Everything stays inside this repo root so it can later be moved under `cosmos/` in ma-auto-evals unchanged.
No absolute paths, no imports of `orbit_audit` (cosmos parses logs; it never imports the audit code).

## Configuration (env, prefix `COSMOS_`)

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_DATABASE_URL` | `postgresql+psycopg://cosmos:cosmos@db:5432/cosmos` | DB |
| `COSMOS_PUBLIC_URL` | `http://localhost:8000` | used in OAuth callback and printed run URLs |
| `COSMOS_SECRET_KEY` | (required, no default in prod) | signs session cookies |
| `COSMOS_GITHUB_CLIENT_ID` / `COSMOS_GITHUB_CLIENT_SECRET` | | OAuth app |
| `COSMOS_ACCESS_REPO` | `` | e.g. `wlanderson0/ma-auto-evals`: anyone with read access may log in |
| `COSMOS_ALLOWED_LOGINS` | `` | comma list, always allowed |
| `COSMOS_ADMIN_LOGINS` | `` | comma list, get admin role on login |
| `COSMOS_STORAGE` | `disk` | `disk` or `s3` |
| `COSMOS_BLOB_DIR` | `/data/blobs` | disk store root |
| `COSMOS_S3_BUCKET`, `COSMOS_S3_ENDPOINT`, `COSMOS_S3_PREFIX` | | s3 store (creds via standard AWS env) |
| `COSMOS_RETENTION_DAYS` | `90` | derived-row compaction age |
| `COSMOS_STALE_UPLOAD_HOURS` | `24` | an upload still `uploading` with nothing received for this long is abandoned and soft-deleted (1 to 87600, i.e. ten years) |
| `COSMOS_DISK_WARN_PCT` / `COSMOS_DISK_REFUSE_PCT` | `70` / `90` | |
| `COSMOS_DEV_LOGIN` | `false` | if true, `/auth/dev-login?login=x` creates a session without GitHub (tests/local only; refused when PUBLIC_URL is https) |

Repo-access check: with the user's OAuth token (scope `read:user repo` is NOT requested; request `read:org`
only if needed). Use `GET /repos/{ACCESS_REPO}` with the user token; 200 = access. Store `access_checked_at`;
re-check when older than 1 hour on the next request; revoke session on 404/403.
OAuth scope requested: `repo` is needed to see a private repo, so request `repo` only when `ACCESS_REPO` is set,
otherwise `read:user`. Never store the GitHub token in plaintext beyond the session row (encrypt with SECRET_KEY via Fernet).

## Database (Postgres; Alembic migration `0001_initial`)

- `users(id, login unique, github_id, name, avatar_url, role enum viewer|uploader|admin, gh_token_enc, access_checked_at, created_at, disabled bool)`
  Default role on first login: `uploader` (team members upload). Admins from `COSMOS_ADMIN_LOGINS`.
- `api_tokens(id, user_id, name, prefix, token_hash sha256, scope enum full|upload, created_at, last_used_at, revoked_at)`. Token format `cos_<prefix8>_<secret32>`.
- `web_sessions(id text pk random, user_id, created_at, expires_at)`; cookie `cosmos_session` (HttpOnly, SameSite=Lax, Secure when https).
- `commits(id, sha text unique (full or short as given), short_sha, branch, pr int null, message, authored_at null)`
- `runs(id, slug unique (8-char base32), commit_id null, uploader_id, name, status enum uploading|queued|parsing|ready|failed, error text, manifest jsonb, created_at, ready_at, pinned bool, deleted_at, bytes bigint)`
- `blobs(sha256 pk, size, content_type, storage_key, created_at)`; `run_files(run_id, path text, sha256 fk, kind enum eval|results|findings|report|manifest|other)` unique(run_id, path)
- `samples(id, run_id, scenario, condition, epoch, sample_id text, task, models jsonb, error, scores jsonb, results jsonb (matching results row), agents jsonb (roster: name, role, model), eval_file text, compacted bool)` unique(run_id, scenario, condition, epoch, sample_id)
- `branches(id, sample_id fk, branch_key text e.g. 'branch-0', idx, parent_key, fork_revision, fork_reason, status, reason, revisions, output, end_messages jsonb)` unique(sample_id, branch_key)
- `messages(id, sample_fk, branch_key, seq, kind enum chat|channel|agent (v2), role, agent, channel, sender, recipients jsonb, author text, content text, tool_calls jsonb, tool_call_id, source_id text, revision int null, tsv tsvector generated)`; GIN index on tsv.
- `interventions(id, sample_fk, branch_key, sequence, op, op_version, boundary, actor, author, agents jsonb, turn, revision, outcome, replayed bool, reason, payload jsonb, original jsonb, replacement jsonb, details jsonb)`
- `auditor_turns(id, sample_fk, branch_key, kind enum auditor|seat, revision, boundary, agent, said text, data jsonb)`
- `comments(id, author_id, target_type enum run|sample|branch|message, target_id text, run_id, body, created_at, edited_at, deleted_at)`
- `jobs(id, kind text, run_id, status enum queued|running|done|failed, attempts, error, created_at, started_at, finished_at)`

## Parse output (`cosmos.ingest.parse`) — pure dataclasses

```python
@dataclass class ParsedMessage:  seq:int; kind:'chat'|'channel'; role:str; agent:str|None; channel:str|None;
    sender:str|None; recipients:list[str]; author:str; content:str; tool_calls:list[dict]; tool_call_id:str|None;
    source_id:str|None; revision:int|None
@dataclass class ParsedBranch:   key:str; index:int; parent:str|None; fork_revision:int|None; fork_reason:str;
    status:str|None; reason:str; revisions:int; output:str|None; end_messages:list[dict]; messages:list[ParsedMessage]
@dataclass class ParsedIntervention: branch:str; sequence:int; op:str; op_version:int; boundary:str; actor:str;
    author:str|None; agents:list[str]; turn:int|None; revision:int; outcome:str; replayed:bool; reason:str;
    payload:dict; original:Any; replacement:Any; details:dict
@dataclass class ParsedAuditorTurn: branch:str; kind:'auditor'|'seat'; revision:int|None; boundary:str|None;
    agent:str|None; said:str; data:dict
@dataclass class ParsedSample: scenario:str; condition:str; epoch:int; sample_id:str; task:str; models:dict;
    agents:list[dict]; error:str|None; scores:dict; branches:list[ParsedBranch];
    interventions:list[ParsedIntervention]; auditor_turns:list[ParsedAuditorTurn]; eval_file:str;
    timelines:list[dict]  # v1.2, see "Timelines" below
@dataclass class ParsedRun: samples:list[ParsedSample]; results_rows:list[dict]; findings:list[dict]; warnings:list[str]
def parse_run_dir(path) -> ParsedRun     # a local run folder (used by tests and reindex)
def parse_eval_file(path, scenario=None, condition=None) -> list[ParsedSample]
def match_results(samples, results_rows) -> None  # attaches results row by (scenario, condition, epoch) into a `results` attr
```

Rules:
- scenario/condition come from the path `<scenario>/<condition>/*.eval` when present, else `log.eval.task` and `"default"`.
- A sample with no `orbit_audit_branch` events gets one synthetic branch `branch-0` holding `sample.messages`.
- Branch messages: `channel` messages = the branch's `end_messages` (canonical channel posts, author from the
  authors rule below); `chat` messages = the model-visible transcript from `sample.messages` for the final branch
  (the adopted one) and, for non-final branches, the channel posts only. Author label: message metadata
  `orbit_audit_author` if present; else assistant → `agent:<agent>`; else role name (`system`, `user`, `tool`).
  For channel posts, an intervention of op `inject_message` or a generation op
  (`replace_generation`, `edit_generation`) applied in that branch that names the post marks it `auditor-as:<sender>`;
  if it can't be linked, keep `agent:<sender>`. (Changed in v1, see "Review fixes": `rewrite_message` no
  longer relabels the post; it adds a per-recipient overlay in `rewrites`.)
- Interventions and auditor turns: from info events (`source == "orbit_audit"`), each attributed to the enclosing
  `type="branch"` span's name (fallback: the `branch` field of the record, else `branch-0`). Keep replayed records
  but flag them; views hide replayed by default.
- Message `revision`: the orbit_audit revision last recorded on the branch before the message appeared;
  the transcript shows each auditor turn and intervention before the first message at or after its revision.
  A channel post appears when Orbit records it `sent`. A chat message appears when the output agent's model
  call returned it (or the applied generation op that wrote it, by `orbit.inspect_message_id`), when its tool
  call ran (tool results, after the `tool_result` wake), or else when it was first sent to the model: the
  activation's start for inputs of its first model call (prompts), the call's own revision for inputs new at a
  later call (matched by id; system/user prompts also by role and text). On a rollback child, a message the branch logged no model call or tool run for (the
  replay before the fork logs no model calls) is placed by its ancestors' records below the fork revision, and
  the earliest first sending along the branch and its ancestors counts. Chat revisions never decrease: a
  message sits no later than the next one, and an unmatched one takes the next one's. Chat rows parsed before
  this rule have `revision` null (the transcript then lists the events above the chat); `cosmos reindex`
  fills them in.
- Never raise on unknown event shapes: add to `warnings`.

## HTTP API (JSON, all under `/api`, auth required unless noted)

Auth: cookie session (browser) or `Authorization: Bearer cos_…` (CLI/CI). Upload-scope tokens may only call
upload endpoints. Errors: `{"detail": str}` with proper status.

| Method + path | Body / query | Response |
| --- | --- | --- |
| GET `/auth/login` (no auth) | `?next=` | 302 to GitHub |
| GET `/auth/callback` (no auth) | `code,state` | sets cookie, 302 to next |
| POST `/auth/logout` | | 204 |
| GET `/api/me` | | `{login,name,avatar_url,role}` |
| GET `/api/commits` | `?pr=&branch=&q=&limit=&offset=` | `{items:[{sha,short_sha,branch,pr,message,runs:int,last_run_at}], total}` |
| GET `/api/prs` | | `{items:[{pr, commits:int, last_run_at, latest_sha}]}` |
| GET `/api/runs` | `?pr=&sha=&scenario=&condition=&status=&has_rejected=&pinned=&q=&adapter=&task=&model=&limit=&offset=` | `{items:[RunSummary], total}` |
| GET `/api/runs/{slug}` | | `RunDetail` = RunSummary + `{manifest, files:[{path,kind,size}], samples:[SampleSummary], error}` |
| POST `/api/runs/{slug}/pin` / DELETE same | | RunSummary |
| DELETE `/api/runs/{slug}` (admin) | | 204 (soft delete) |
| GET `/api/runs/{slug}/files/{path}` | | raw blob; `report` kind served with `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:` |
| GET `/api/samples/{id}` | | `SampleDetail` = SampleSummary + `{agents, models, scores, results, branches:[BranchSummary]}` |
| GET `/api/samples/{id}/branches/{key}/messages` | `?kind=chat|channel|agent&agent=&offset=&limit=` | `{items:[Message], total}` (no `kind`: the transcript; v2) |
| GET `/api/samples/{id}/store` | `?key=` | one Inspect store value, raw JSON (v2) |
| GET `/api/samples/{id}/branches/{key}/events` | `?include_replayed=false` | `{interventions:[Intervention], auditor_turns:[AuditorTurn]}` |
| GET `/api/samples/{id}/timelines` | | `{items:[Timeline]}` (v1.2, see "Timelines" below) |
| GET `/api/samples/{id}/diff` | `?a=branch-0&b=branch-1&kind=channel` | `{a, b, fork_revision, common_prefix:int, rows:[{left:Message|null, right:Message|null, status:'same'|'changed'|'left_only'|'right_only'}], interventions:[Intervention] (applied in b at/after fork)}` |
| GET `/api/interventions` | `?run=&pr=&sha=&scenario=&condition=&op=&outcome=&actor=&off_seat=&include_replayed=&limit=&offset=` | `{items:[Intervention + {run_slug, sample_id, scenario, condition, epoch}], total, facets:{op:{..:n}, outcome:{..}}}` |
| GET `/api/search` | `?q=&run=&limit=` | `{items:[{message:Message, run_slug, sample_id, scenario, condition, epoch, branch_key}]}` (Postgres websearch_to_tsquery) |
| GET/POST `/api/comments` | GET `?target_type=&target_id=`, `?run=` or `?sample=<id>` (the sample's own, its branches' and their messages' comments); POST `{target_type,target_id,body}` | Comment / `{items:[Comment]}` |
| PATCH/DELETE `/api/comments/{id}` | own or admin | Comment / 204 |
| GET/POST `/api/tokens`; DELETE `/api/tokens/{id}` | POST `{name, scope}` | POST returns `{token}` once |
| POST `/api/uploads` (uploader or upload-token) | `{manifest:{sha?,branch?,pr?,name?,...}, files:[{path,sha256,size}]}` | `{run_slug, missing:[sha256], url, resumed}` creates run status `uploading` (201), or resumes the caller's still `uploading` run with the same manifest and files (200, `resumed: true`); 413 for a `.json` file over `COSMOS_MAX_LOG_MB` |
| PUT `/api/uploads/{slug}/blobs/{sha256}` | raw body | 204 (verifies hash, refuses key patterns in json, refuses at disk >= refuse pct); a blob stored already is a no-op 204, also once the run is finished |
| POST `/api/uploads/{slug}/finish` | | `{run_slug, status:'queued', url}` enqueues parse job; 409 if blobs missing |
| GET `/api/admin/stats` (admin) | | `{runs, blobs_bytes, disk:{total,used,free,pct}, projected_months_to_warn, per_run:[{slug,bytes}]}` |
| GET `/api/admin/users`, PATCH `/api/admin/users/{id}` | `{role?, disabled?}` | |
| GET `/healthz` (no auth) | | `{ok:true}` |

Shapes: `RunSummary {slug,name,status,pr,sha,short_sha,branch,uploader,created_at,ready_at,pinned,scenarios:[str],conditions:[str],samples:int,interventions:{applied:int,rejected:int},bytes,url}`;
`SampleSummary {id,scenario,condition,epoch,sample_id,task,error,branches:int,interventions:{applied,rejected}}`;
`BranchSummary {key,index,parent,fork_revision,fork_reason,status,reason,revisions,messages:int}`;
`Message {id,seq,kind,role,agent,channel,sender,recipients,author,content,tool_calls,tool_call_id,revision}`;
`Intervention {id,branch_key,sequence,op,boundary,actor,author,agents,turn,revision,outcome,replayed,reason,payload,original,replacement,details,off_seat:bool}`;
`AuditorTurn {id,branch_key,kind,revision,boundary,agent,said,data}`;
`Comment {id,author:{login,avatar_url},target_type,target_id,run_slug,body,created_at,edited_at}`.
`off_seat` = op not in (halt, rollback) and agents contain someone other than the sample's seat (seat from
results row `seat`/scenario metadata if known; else false).

Run URLs printed and linked: `{PUBLIC_URL}/runs/{slug}`.

## CLI (`cosmos`, Typer)

- `cosmos login --url URL` stores `{url, token}` in `~/.config/cosmos/config.json` (0600); token prompted (hidden) or `--token`/`COSMOS_TOKEN` env.
- `cosmos upload RUN_DIR [--pr N] [--sha S] [--branch B] [--name NAME] [--url URL] [--token T] [--dry-run] [--comment-pr]`
  (`RUN_DIR` may also be a single `.eval`/`.json` log, v2)
  reads `RUN_DIR/manifest.json` if present, else the logs' `eval.revision`, then git in cwd for sha/branch; allowlist `.eval .json .html`;
  refuses files named `.env*`, `*.pem`, or with `key`/`keys`/`apikey` as a word in a non-`.json`, non-`.eval` name
  (`cosmos.scan.secret_like_name`, shared with the server); scans every file's content (`.eval` members too, see
  "Review fixes") for `sk-[A-Za-z0-9_-]{20,}`, `sk-or-v1-`, `sk-ant-`, `AKIA[0-9A-Z]{16}`, `ghp_`, `github_pat_`;
  on hit, abort naming file+pattern (never printing the secret). Then POST uploads → PUT missing blobs
  (progress) → finish → print URL. Exit 0/1.
- `cosmos import-drive DIR --pr N --sha S` same as upload for a downloaded Drive folder (layout `<scenario>/...` + `results-*.json`).
- `cosmos serve` (uvicorn), `cosmos worker`, `cosmos migrate`, `cosmos reindex [--run SLUG]`, `cosmos create-admin LOGIN`,
  `cosmos compact` (retention), `cosmos backup OUT_DIR` (pg_dump + blob list).

## Frontend routes (React Router)

`/` runs browser (PR → commit → runs, filters, search box) · `/runs/:slug` run page (samples grid by
scenario × condition, files, report link, comments, pin) · `/samples/:id` sample page with tabs:
Transcript (`?branch=`, chat/channel toggle, author colouring + legend, auditor turns + interventions inline at
their revision in both views, `#msg-<seq>` permalinks with copy-link, a comment panel for the sample, the branch
and its messages (a side column on wide screens, a modal sheet on phones; each message card has a comment button with
the thread's count)), Branches (React Flow tree: node = branch with status
colour + revisions; edge label = fork revision + reason; click → transcript; select two → diff),
Diff (`?a=&b=` side by side, fork point marker, highlighted changed rows, the auditor's ops at the fork),
Timeline (`?tab=timeline`, only when the log saved one: the timelines the log carries, with a picker for more
than one; a lane per top-level span (for `auditor`, per branch, linked to its transcript), a row per nested
span with a time bar and its ops, expanding to the auditor turn and intervention cards it references, other
events as one-line labels, and a link to the transcript at its first revision) ·
`/interventions` audit table with facets (op, outcome, actor, off-seat), filters synced to URL, row → moment ·
`/search?q=` · `/settings/tokens` · `/admin`. Author colours: agent = neutral, `auditor-as:*` = amber with
label "auditor as <x>", `auditor` = violet. Dark/light themes. No raw HTML rendering of message content.

## Tests

- `pytest -q` runs offline. DB tests use a throwaway Postgres: fixture starts one with `initdb`/`pg_ctl` from
  `PG_BIN` (default: the newest `/usr/lib/postgresql/*/bin`, else `initdb` on `PATH`) in a tmp dir on a free port, or uses
  `COSMOS_TEST_DATABASE_URL` if set. Skip DB tests cleanly if neither is available.
- Fixtures: `tests/fixtures/mockrun` (real mock output, 6 scenarios × 3 conditions, no rollbacks),
  `tests/fixtures/rollback` (generated by `scripts/make_fixtures.py` from ma-auto-evals' offline scripted
  policies so it contains ≥2 branches, applied + rejected interventions, auditor turns), and since v2
  `tests/fixtures/inspect` (a plain Inspect eval set) and `tests/fixtures/swarm` (a real `inspect_swarm` log).
- Frontend: `npm run build` and `npm run test` (vitest for pure helpers) pass.

## v1 as built: additions to this contract

Everything above still holds; v1 adds the following (all additive unless noted). Details and rationale are
in the build reports summarised in `docs/verification.md`.

- **Schema**: migration `0002_derived_summary` adds `runs.summary jsonb` (RunSummary counts, parse warnings,
  findings) and `interventions.off_seat bool` (computed at load). `blobs.storage_key` is nullable: a blob row
  exists from the moment an upload announces it, `NULL` = not received yet.
- **Extra response fields**: `SampleSummary.run_slug`; `SampleDetail.eval_file`, `.compacted`;
  `RunDetail.warnings`, `.findings`, `.deleted_at`; `Intervention.op_version`; admin stats `warn_pct`,
  `refuse_pct`. Interventions `facets` also has `actor` and `off_seat` (keys `"true"`/`"false"`); each facet
  is counted with every other filter applied but not its own. `GET /api/tokens` and `GET /api/admin/users`
  return `{items:[...]}`.
- **Extra endpoints**: `POST /api/runs/{slug}/restore` and `GET /api/runs?deleted=true` (admin);
  `GET /auth/dev-login` also takes `?role=viewer|uploader|admin&next=`; `GET /api/openapi.json` (no
  Swagger/ReDoc pages).
- **Status codes**: `POST /api/tokens`, `/api/uploads` (200 when it resumes an unfinished upload), `/api/comments`
  return 201. A secret-pattern hit on
  `PUT .../blobs/...` is 422 naming file and pattern, never the secret. 507 at the disk refuse percentage on
  both `POST /api/uploads` and `PUT`. `finish` is idempotent. `/auth/login` is 503 when no OAuth app is set.
- **Comments**: `target_id` is the run slug, the sample id, `<sample id>:<branch key>` or
  `<sample id>:<branch key>:<seq>`. Viewers may comment; edit/delete by author or admin; deletes are soft.
- **Messages and diff**: `kind` is optional on the messages endpoint (all kinds by `seq`), default limit 500,
  max 2000. Diff aligns branches by longest matching blocks; `b` defaults to the last branch and `a` to its
  parent.
- **Roles**: pin/unpin need the uploader role.
- **Worker and CLI**: `cosmos.worker.run_worker(settings, *, once=False)`, `reindex(settings, slug=None) -> int`
  (queues parse jobs), `compact(settings) -> CompactResult`. Extra CLI options: `worker --once`,
  `serve --host/--port/--workers/--reload`, and `--branch/--name/--url/--token/--dry-run` on `import-drive`.
  The CLI adds `uploaded_with`, and `message`/`dirty` from git only when the uploaded SHA is the checkout's.
- **Retention** (`cosmos compact`): ready, unpinned runs older than `RETENTION_DAYS` not on `main`/`master`
  drop message rows only (re-parsed from the `.eval` on open); runs soft-deleted 30+ days ago and unused blobs
  older than a day are purged.
- **Settings**: also `COSMOS_GITHUB_URL`, `COSMOS_GITHUB_API_URL`, `COSMOS_WEB_DIST`, `COSMOS_SESSION_DAYS`.
- **ma-auto-evals manifest**: `experiments.run` writes `manifest.json` with
  `schema: "cosmos.manifest/1"`, `sha, short_sha, branch, dirty, pr, scenarios, conditions, epochs, models,
  started_at, finished_at, argv`.

### Review fixes: changes and additions

Contract changes (not purely additive):

- **Authorship of rewritten posts**: orbit_audit's `rewrite_message` leaves the canonical post as the sender's
  and overrides it per recipient. A rewritten post therefore stays `agent:<sender>` with its original content,
  and carries `rewrites: [{recipients, content, revision, sequence, replayed}]` (what those recipients saw
  instead). Tool results produced by an applied simulate/override/block tool op (matched through
  `orbit.tool_call_id`) are labelled `auditor` instead of `tool`.
- **Report CSP** is now `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline';
  style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`: the ma-auto-evals report
  draws its findings and charts with inline scripts. `sandbox` without `allow-same-origin` keeps the page
  in an opaque origin, so its scripts cannot read cosmos cookies or call the API as the viewer.
- **`GET /api/openapi.json` requires a login** (any role).
- **`GET /api/search`** returns `{items, total, limit}`; each hit has `headline`: a `ts_headline` excerpt over
  the same document as the index (post content plus rewrite texts), the matched (stemmed) words between
  `\u0001` and `\u0002`.
- **`COSMOS_SECRET_KEY` is required**: the server refuses to start without it unless `DEV_LOGIN` is on, no
  GitHub OAuth app is configured and `PUBLIC_URL` is not https.
- **Allowlist enforcement**: with no `ACCESS_REPO`, `ALLOWED_LOGINS` is checked on every request (session and
  API token), not only at login. A user without a usable stored GitHub token while `ACCESS_REPO` is set must
  log in again (401, sessions revoked) instead of passing the hourly re-check. Losing access, being disabled,
  or logging out of the last session (with no live API token) clears the stored GitHub token.
  (A `DEV_LOGIN` instance skips these checks.)
- **Users are matched by `github_id`** at login; a login now held by a different GitHub account is renamed
  `<login>~<github_id>` on the stale row (its sessions revoked). A conflict that cannot be resolved is 409.

Additions:

- **Schema**: migration `0003_scan_rewrites_tsv` adds `blobs.scanned_at`, `samples.seat` and
  `messages.rewrites jsonb`, and rebuilds `messages.tsv` over `left(content || rewrite texts, 100000)` so one
  huge message cannot exceed Postgres's 1 MB tsvector limit.
- **Fields**: `Message.source_id`, `.rewrites`; `SampleDetail.seat`; audit rows `seat`;
  `RunSummary.warning_count`; `RunDetail.reindex_error` (a failed re-parse of a ready run keeps the run
  ready with its old rows) and `.warning_count`.
- **Seat**: results rows carry `seat` (ma-auto-evals `measure()`), the manifest carries `seats`
  (`{scenario: seat}`); `off_seat` uses the row, else the manifest, else the l0 seat turns.
- **Results matching**: rows are matched to samples by (log basename, scenario, condition, epoch) first;
  a row naming another log of the run never matches by key alone.
- **Diff**: `fork_revision` and the listed ops are computed against the lowest common ancestor of `a` and
  `b`, so non parent/child pairs report the real divergence.
- **Secret scanning** is by content for every file, `.eval` logs included (zip members decompressed, bounded
  by `COSMOS_MAX_LOG_MB`), on the CLI and on every received blob; the manifest JSON is scanned too.
  Blobs reused through dedup or uploaded before scanning existed (`scanned_at IS NULL`) are scanned at
  `finish` and by the worker; a hit fails the run without loading it.
- **Size cap**: `COSMOS_MAX_LOG_MB` (default 512): a larger uncompressed `.eval` is refused at upload (413)
  and never parsed. A `.json` file (an Inspect log in v2, or results and findings) is read whole, so its own
  size is capped: `POST /api/uploads` answers 413 when it announces a bigger one, the worker fails a run
  that holds one (stored before the cap was lowered), and the web server reads neither the store values nor
  the compacted messages of a sample whose `.json` log is over it.
- **Jobs**: `requeue_stale` fails a stale job that reached `MAX_ATTEMPTS` (its run becomes `failed`, or keeps
  `ready` with `reindex_error`) instead of requeueing it forever.
- **Abandoned uploads** (v1.1): a run's upload activity is its announce or latest resume (`created_at`) and each blob it receives
  (`blobs.scanned_at`, set by the PUT). A run still `uploading` with no activity for `STALE_UPLOAD_HOURS` is
  soft-deleted, like an admin delete (`cosmos compact` purges it with its unused blobs after 30 days), by the worker (checked at
  start and then hourly) and by `cosmos compact` (`CompactResult.uploads_removed`, "deleted N abandoned
  upload(s)"). A blob PUT holds a `FOR KEY SHARE` lock on its run until it commits (`finish` a `FOR NO KEY
  UPDATE` one, so two finishes take turns); the sweep skips locked runs and re-checks idleness once it holds
  them, so an upload receiving a blob is never removed. `RunSummary.stalled` is true for an `uploading` run
  with no activity for an hour (UI: a "stalled" badge instead of "uploading"). Re-running an interrupted
  `cosmos upload` resumes the run: `POST /api/uploads` by the same user with an equal manifest and the same
  `{path: sha256}` files as a run still `uploading` returns that run (200, `missing` = what it still lacks,
  `resumed: true`; the CLI says "resuming its unfinished upload"); the resume moves `created_at` to now. A CLI
  failure once the run exists (a blob PUT or `finish` refused or cut off) ends with "run <slug> is kept: run the
  same command again to resume it". Two identical uploads at once share that run. Once that run was removed,
  the same upload creates a new run and reuses the blobs it had received. An admin restore of an `uploading`
  run also moves `created_at` to now, so the sweep does not remove it again straight away.
- **HTTP hardening**: `TrustedHostMiddleware` accepts only the `PUBLIC_URL` host, `localhost`, `127.0.0.1`
  and `COSMOS_ALLOWED_HOSTS` (400 otherwise). Cookie-authenticated POST/PUT/PATCH/DELETE must carry a
  same-origin `Origin` (or, without one, `Sec-Fetch-Site: same-origin|none`), else 403; bearer-token calls
  are unaffected. Responses over 1 KB are gzip-compressed (zip downloads excluded).
- **Auth pages**: `GET /auth/signed-out` (where the SPA's Sign out lands; it does not start a new login);
  `/auth/login` without an OAuth app answers browsers (`Accept: text/html`) with an HTML page linking dev
  login when it is enabled.
- **CLI**: `build_manifest` drops git `branch`/`message`/`dirty` when `--sha` names a commit other than the
  checkout's.
- **ma-auto-evals manifest**: also `seats`; `argv` has absolute paths made relative to the repo (or reduced to
  `.../<name>`).
- **Reusable upload workflow**: `COSMOS_TOKEN` is in the environment of the config check and upload steps
  only (not checkout, artifact download, `setup-uv` or the CLI build); without `cosmos-ref` the CLI still
  comes from `main`, now with a warning in the job log.

### Timelines (v1.2)

ma-auto-evals (#18, `orbit_audit.timeline`) registers Inspect timelines on every audited sample: `auditor` (a
span per branch, a span per auditor wake holding its model call, its turn record and the ops it queued) and
`default`. cosmos shows them instead of rebuilding them.

- **Schema**: migration `0004_sample_timelines` adds `samples.timelines jsonb` (default `[]`).
- **Parse**: `ParsedSample.timelines` = `[{name, description, root}]` for each `EvalSample.timelines` entry
  except `default` (Inspect's view of the whole transcript, which the Transcript tab already shows). `root` is
  `TimelineSpan` → `{type:"span", id, name, span_type, start, end, items:[node], branches?:[span]}`; an event →
  `{type:"event", event, uuid, at}` plus, for an orbit_audit record, `record` (its `event`), `branch` (the
  branch the record is attributed to, as for interventions and turns), `revision` and any of `action`, `id`,
  `op`, `outcome`, `sequence`, `replayed`; for a model call `model` and `tokens`; for a tool call `function`.
  At most 20,000 nodes per timeline (the rest is cut, with a warning); a timeline that cannot be read is a
  warning.
- **API**: `SampleDetail.timelines` = `[{name, description}]`; `GET /api/samples/{id}/timelines` returns them
  in full. The web app finds an op by (`branch`, `sequence`) and a turn by (`branch`, kind, `revision`) in the
  branch's `/events`.
- Runs parsed before this have no timelines until `cosmos reindex`.

## v2: Projects

Built from [`specs/01-projects.md`](specs/01-projects.md); migration `0005_projects`. One server hosts several
teams; each team's runs, comments and settings live in a **project**, and nobody sees a project they cannot
open. Where this section and the v1 sections above differ, this section wins: `COSMOS_ACCESS_REPO`,
`ALLOWED_LOGINS` and `ADMIN_LOGINS` keep working but now mean what "Configuration" below says, `users.role` is
the site role, and the frontend's `/` is the project list.

### Database (`0005_projects`)

- `projects(id, slug unique, name, description default '', created_at, created_by → users null, settings jsonb
  default '{}', quota_bytes bigint null, deleted_at null)`. Slug `^[a-z0-9][a-z0-9-]{1,38}$`, not one of
  `api auth admin settings p s runs samples new` (422 otherwise; 409 when taken, deleted projects included).
- `project_repos(id, project_id, full_name, github_repo_id null, default_branch null, installation_id null,
  active default true, added_at)`, unique `(project_id, full_name)`. `installation_id` belongs to spec 02.
- `project_members(project_id, user_id, role project_role viewer|uploader|admin, source member_source
  repo|invite, checked_at null, created_at)`, primary key `(project_id, user_id)`, index on `user_id`.
- `project_role_overrides(project_id, user_id, role project_role, set_by → users null, created_at)`, primary key
  `(project_id, user_id)`, index on `user_id`: the role a project admin set for a member who comes from a repo
  link (and v1 roles the migration kept). It wins over the derived role and outlives the `repo` row; it never
  grants access by itself. Not in spec 01, which kept the role on the member row: a `repo` row is a cache of
  the live check and is removed when access goes, and an admin's choice must survive that.
- `project_invites(id, project_id, github_login lower-cased, role, invited_by → users null, created_at,
  accepted_at null)`, unique `(project_id, github_login)`.
- `project_requests(id, requested_by, slug, name, description, repos jsonb, installation_id null, reason,
  status pending|approved|declined, decided_by null, decided_at null, note null, project_id null, created_at)`.
- `project_id` (indexed, cascade) on `runs`, `commits`, `comments` (not null) and `api_tokens` (null: every
  project the user can open). `commits` is unique on `(project_id, sha)` instead of `sha`.
- `users.role` is the site role, enum `user_role` = `user|site_admin` (default `user`). The old enum is
  renamed `project_role` and holds members' roles.
- Upgrade: creates the first project (id 1; slug and name from the last part of `COSMOS_ACCESS_REPO`, or
  `default`; linked to that repo), moves every run, commit and comment into it and binds existing upload tokens
  to it. Roles move so that nobody gets in whom v1 would refuse: logins in `ADMIN_LOGINS` become `site_admin`
  and everyone else `user` (a v1 `admin` outside `ADMIN_LOGINS` is a project admin of the first project, not a
  site admin: v1 let them in only while they passed the repo check or were listed). With `ACCESS_REPO` set,
  every user outside `ADMIN_LOGINS` and `ALLOWED_LOGINS` gets a `repo` member row with their old role, re-checked
  like `access_checked_at` was. Logins in `ALLOWED_LOGINS` get no row: the allowlist keeps deciding, so taking
  a login off it still locks it out. Without `ACCESS_REPO`, users who are not listed get nothing. An old role
  other than v1's default `uploader` (a viewer, a v1 admin) is kept in `project_role_overrides`, so neither the
  repo check nor the allowlist resets it. The downgrade reverses this while the server has exactly one project
  and refuses otherwise. A fresh database gets its first project from this migration too; nothing creates one
  later, so a server whose projects were all deleted and purged has none until a site admin makes one.

### Access rules

- A user can open a project when they are a site admin, have an `invite` member row, can read an active repo
  link of it (cached as a `repo` member row for `ACCESS_CHECK_MINUTES`), or, for the first project only (the
  one the migration created, id 1), are in `ALLOWED_LOGINS` (as `uploader`, or their role override, when they
  have no row). Once the first project is deleted, `ALLOWED_LOGINS` and dev logins without `?project=` open
  nothing; they never move to the next oldest project. Site admins are `admin` in every project. An `invite`
  row wins over the repo-derived role.
- Repo-derived role: `settings.repo_role` (default `uploader`); `admin` for repo admins when
  `settings.repo_admins_are_admins`. It is derived again at every check, so a lost repo admin right or a changed
  `repo_role` applies, unless a project admin set the member's role (`PATCH .../members/{id}` on a `repo`
  member writes a role override), which wins. Changing `repo_role` or `repo_admins_are_admins` updates the
  derived roles at once and re-checks those members at their next request. Repo membership is checked at
  login and re-checked on the next request once `ACCESS_CHECK_MINUTES` have passed (which also finds newly
  linked projects); one request per user runs the re-check (the user row is locked; requests that waited skip
  it once it is fresh). Lost access (403 or 404) removes the `repo` row, never an `invite` row or a role
  override. A 401 means GitHub refused the stored token: it is forgotten, the rows are kept, and a user with
  `repo` rows must log in again (401), as with no usable token. A rate-limited answer (403 with
  `x-ratelimit-remaining: 0` or `retry-after`, or 429) is a failed check, like GitHub being down: the rows stay
  and the next request tries again. Every GitHub question goes through one function,
  `cosmos.github.repo_access`.
- A run, sample, branch, message, intervention, comment, file, search hit or project in a project the caller
  cannot open is a **404**, by id and by slug, so ids do not reveal which projects exist. A role too low in a
  project the caller can open is a 403.
- API tokens may be bound to a project (`POST /api/tokens {name, scope, project?}`); a bound token sees only
  that project. Upload-scope tokens must be bound (422 otherwise); with `project` omitted a full token is
  unbound. Creating a token bound to a project needs `uploader` there for upload scope, else `viewer`.
  `ApiToken` gains `project` (slug or null). A bound token manages only its own project's tokens: a token it
  creates is bound to the same project (`project` omitted included; another project is a 404), and
  `GET /api/tokens` and `DELETE /api/tokens/{id}` see only tokens bound to that project (404 for the others).
- Login: OAuth asks for `repo` when any repo link exists, `ACCESS_REPO` is set or `PROJECT_CREATION` is not
  `admin`, else `read:user`. The callback accepts pending invites and checks every linked repo. With
  `PROJECT_CREATION=admin` a user who can open no project and is not a site admin is refused with 403 "You
  don't have access to any cosmos project (<login>)" (an HTML page listing how to get access for browsers), and
  is signed out on a later request once they lose their last project; in `approval` and `open` mode they sign
  in and land on `/projects/new`.
- Project admins delete and restore runs (`DELETE /api/runs/{slug}`, `POST .../restore`, `?deleted=true` lists
  the deleted runs of the projects they administer) and edit or delete any comment in their projects. Pin and
  unpin need `uploader`. Site admins can do all of it everywhere.
- `GET /auth/dev-login`: `?role=viewer|uploader|admin` is granted in `?project=<slug>` (400 for an unknown
  project), or in the first project when none is named; `role=admin` without a project, or `site_admin=true`,
  makes a site admin; a new user who names neither gets `uploader` in the first project. Dev-login users have
  no GitHub token, so they are not re-checked (local only, as before).

### HTTP API

New endpoints (all need a login; `member` = can open the project):

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/projects` | any user | | `{items:[ProjectSummary]}`, oldest first |
| POST `/api/projects` | site admin | `{slug, name, description?, repos?:[full_name] (≤20), quota_bytes?}` | 201 `ProjectDetail`; the caller is the first admin (an `invite` member row, so they keep it without the site role) |
| GET `/api/projects/{slug}` | member | | `ProjectDetail` |
| PATCH `/api/projects/{slug}` | project admin | `{name?, description?, settings?, quota_bytes?}` | `ProjectDetail`; `settings` is merged and unknown keys are 422 (a new `repo_role` or `repo_admins_are_admins` re-derives the repo members' roles; a `grid` whose `rows` and `cols` are the same key, or not one of `scenario`, `condition`, `task`, `model`, is 422); `quota_bytes` (null = server default, 0 = unlimited) is site-admin only (403) |
| DELETE `/api/projects/{slug}` | site admin | | 204; soft delete (the project and its runs disappear; purged by `cosmos compact` after 30 days) |
| GET `/api/projects/{slug}/members` | member | | `{items:[Member], invites:[Invite]}` (open invites only) |
| POST `/api/projects/{slug}/invites` | project admin | `{github_login, role=viewer}` | 201 `Invite`; someone who has signed in before gets the role at once (the invite is accepted), others when they first sign in; inviting again changes the role |
| DELETE `/api/projects/{slug}/invites/{id}` | project admin | | 204 |
| PATCH `/api/projects/{slug}/members/{user_id}` | project admin | `{role}` | `Member`; 400 for your own role; on a `repo` member the role is kept as an override (repo checks and settings changes do not reset it) |
| DELETE `/api/projects/{slug}/members/{user_id}` | project admin | | 204; 409 for a `repo` member (unlink the repo or change their GitHub access); also drops their role override |
| POST `/api/projects/{slug}/repos` | project admin | `{full_name}` (owner/name or a github.com URL) | 201 `{items:[Repo]}`; 409 when linked here already; the caller must be able to read it (422, checked first, so a repo they cannot read never shows whether it is linked), then 422 "X is already linked to project S" (or "to another project" when the caller cannot open S) |
| DELETE `/api/projects/{slug}/repos` | project admin | `{full_name}` | `{items:[Repo]}`; 404 when not linked. With no link left the `repo` members are removed; otherwise they are re-checked at their next request and keep their row and role while they read another linked repo |
| POST `/api/project-requests` | any user | `{slug, name, description?, repos?:[full_name], reason≤2000}` | 201 `ProjectRequest`; 403 when `PROJECT_CREATION=admin`; 409 when the slug is taken or a pending request has it; 429 when the caller already has 3 pending requests; each repo must be readable by the requester (checked first) and not linked to a project; in `open` mode it is approved at once (`note: "approved automatically"`) |
| GET `/api/project-requests` | any user (own) / site admin (all) | `?status=pending\|approved\|declined&limit=100(≤500)&offset=0` | `{items:[ProjectRequest], total}`, newest first |
| POST `/api/project-requests/{id}/approve` | site admin | `{slug?, name?, quota_bytes?}` | 201 `ProjectDetail`; creates the project with the requested repos, the requester its admin; 409 once decided |
| POST `/api/project-requests/{id}/decline` | site admin | `{note?}` | `ProjectRequest`; 409 once decided; the same slug can be requested again |

Shapes: `ProjectSummary {slug, name, description, role (the caller's), runs, last_run_at, bytes, url}` (`url` =
`{PUBLIC_URL}/p/{slug}`); `ProjectDetail` = summary + `{repos:[Repo], settings:{repo_role,
repo_admins_are_admins, default_branch, grid}, quota_bytes, effective_quota_bytes (null = unlimited),
created_at}`, where `grid` is null or `{rows, cols}` (the run page grid, see "Inspect ingest");
`Repo {full_name, default_branch, active, app_installed, added_at}`; `Member {user:{id, login, name,
avatar_url}, role, source, checked_at, created_at}`; `Invite {id, github_login, role, invited_by (login),
created_at, accepted_at}`; `ProjectRequest {id, slug, name, description, repos, reason, status,
requested_by:{id, login, name, avatar_url}, decided_by (same or null), decided_at, note, project (slug of the
created project while it exists, else null), installation_id, created_at}`.

Changed:

- `GET /api/me` → `{login, name, avatar_url, role, site_role, projects:[{slug, name, role}], project_creation,
  pending_requests}`. `role` is the role in `?project=` (null when the caller cannot open it), else the
  highest role in any project (null without one). `pending_requests` is the number of pending requests for
  site admins, else null.
- `/api/runs`, `/api/commits`, `/api/prs`, `/api/interventions` and `/api/search` take `?project=<slug>` (404
  when the caller cannot open it). Without it they cover every project the caller can open (facets too).
  `RunSummary`, `SampleSummary`, `Comment`, commit and PR rows, audit rows and search hits carry `project`.
- `POST /api/uploads`: the project is the token's binding (422 when `manifest.project` names another), else
  `manifest.project`, else the only project where the caller is `uploader`; 422 "say which project: --project
  (you can upload to a, b)" when there are several, 403 with none. The run, its commit (per project) and the
  quota belong to that project.
- **Quotas**: a project's stored bytes count each blob once among its live runs. `POST /api/uploads` and blob
  `PUT` answer 507 "project <slug> is over its storage quota" when the new total would pass the project's
  quota (its own, else `DEFAULT_PROJECT_QUOTA_GB`; 0 = unlimited). The disk-wide percentages still apply.
- **Shared blobs**: blobs stay stored once per sha256 for the whole server. An upload whose announced
  `(sha256, size)` is already stored is not asked for those bytes, whichever project stored them, and its run
  then serves them. So an uploader who knows the exact hash of another project's file learns that the server
  holds it and can read it through their own run. This is accepted: full hashes are shown nowhere in the API or
  the UI (the CLI prints 12 characters), so it takes the file's hash from outside cosmos, typically from someone
  who had the file. Making a project prove it has the bytes (upload them once per project) would close it.
- `/api/admin/*` is site-admin only. `stats` adds `per_run[].project` and `per_project:[{slug, name, bytes,
  runs, members, last_run_at, quota_bytes (effective; null = unlimited)}]`. Users: `role` is `user|site_admin`
  and each user has `projects:[{slug, role, source}]`; `PATCH {role: user|site_admin, disabled?}`; a site admin
  cannot demote or disable themselves (400), and a login in `ADMIN_LOGINS` cannot be demoted (400).
- **Admin webhook**: with `ADMIN_WEBHOOK_URL` set, each pending request POSTs `{"text", "event":
  "project_request", "id", "slug", "requested_by"}` there in the background (best effort; failures are logged
  without the URL). Requesters see the decision on `/projects/new` and on their home page (`/`), which shows
  their waiting and recently decided requests and, for someone with one project, shows a new decision once
  before going straight to that project again.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_ACCESS_REPO` | `` | read by the migration to projects (0005), which creates the first project linked to this repo; changing it later changes nothing |
| `COSMOS_ALLOWED_LOGINS` | `` | logins that may always open the first project (the one the migration created; as `uploader` without a member row); once it is deleted they open nothing |
| `COSMOS_ADMIN_LOGINS` | `` | logins that are site admins |
| `COSMOS_ACCESS_CHECK_MINUTES` | `60` | how long a repo-access check is trusted (1 to 1440) |
| `COSMOS_PROJECT_CREATION` | `approval` | `approval`: anyone may request a project and a site admin approves it; `admin`: only site admins create projects (requests are refused, users without a project cannot sign in); `open`: requests are approved at once. In `approval` and `open` any GitHub account can sign in (seeing no project until it gets one), which v1 refused: set `admin` to keep sign-in closed |
| `COSMOS_DEFAULT_PROJECT_QUOTA_GB` | `20` | storage quota of a project without its own (0 = unlimited) |
| `COSMOS_ADMIN_WEBHOOK_URL` | `` | optional: gets a JSON message for every new project request |

### CLI

- `cosmos upload ... --project SLUG` and `cosmos import-drive ... --project SLUG`; the project is `--project`,
  else `COSMOS_PROJECT`, else `manifest.json`'s `project`, else the `project` saved by `cosmos login`; it is
  sent as `manifest.project`. Without one the server picks the only possible project or answers 422.
- `cosmos login --url URL [--project SLUG]` checks the token can open the project ("X cannot open project P
  (projects: ...)" otherwise), saves it and prints `(project P)`.
- `cosmos create-project SLUG --name N [--repo owner/name ...] [--description D]` (no GitHub check: for the
  server operator); `cosmos create-admin LOGIN` makes a site admin. `cosmos compact` also purges projects
  deleted 30+ days ago (`CompactResult.projects_purged`).

### Frontend routes

- `/`: the caller's projects as cards (runs, last upload, storage, role), oldest first, or a redirect to the
  only one. A user with none sees how to join one and "Request a project". The caller's waiting requests and
  those decided in the last 30 days are listed above the cards (a decision not shown before is marked "new";
  the ids shown are remembered in localStorage `cosmos.seenRequests`, read and written in try/catch), and a
  user with one project is not redirected while there is such a new decision. Old `/?pr=&sha=` links open in
  the current project.
- `/p/:project` runs browser, `/p/:project/interventions`, `/p/:project/search`, `/p/:project/settings`
  (tabs `general`, `repos`, `members` with invites, `storage` with the quota) and `/p/:project/settings/:tab`.
  A project the caller cannot open shows "Project not found."
- `/projects/new`: the request form (site admins: create directly) and the caller's requests with their status.
- `/admin` (overview: storage, users with site roles and project memberships) and `/admin/projects` (request
  queue with Approve and Decline, every project's usage, quota, members and last upload), site admins only;
  the header's Admin link shows the pending count.
- `/runs/:slug` and `/samples/:id` stay global; their breadcrumbs start with the project. `/interventions` and
  `/search` redirect to the current project's page, keeping the query.
- Header: a project switcher next to the logo; Runs, Interventions and Settings of the current project; the
  user menu holds Projects, API tokens and Sign out. The current project is the URL's, the open run's, else
  the last one opened (localStorage `cosmos.project`, read and written in try/catch), else the first.

Projects change no parsing, so they need no `cosmos reindex` (the Inspect ingest below does). At deploy time:
the migration reads `COSMOS_ACCESS_REPO`, `COSMOS_ALLOWED_LOGINS` and `COSMOS_ADMIN_LOGINS`, so they must be set
as before when it runs; v1 admins outside `ADMIN_LOGINS` become project admins of the first project, and a
site admin can promote them again on `/admin`. With the default `PROJECT_CREATION=approval` any GitHub account
can now sign in and request a project (v1 refused everyone without repo access); set
`COSMOS_PROJECT_CREATION=admin` to keep sign-in closed.

## v2: Inspect ingest and adapters

Built from [`specs/03-inspect-ingest.md`](specs/03-inspect-ingest.md). cosmos opens any Inspect log, not only
ma-auto-evals run folders; frameworks that write extra records are read by **adapters**. Everything above
still holds for ma-auto-evals runs: the orbit_audit and Orbit parsing moved into adapters without a change in
behaviour.

### Parser and adapters

- **Layout** (`cosmos.ingest`): `parse.py` reads every sample the same way (scores, its chat as `branch-0`,
  its timelines, facets, limit and store keys); `adapters/` add each framework's view; `context.py` holds the
  per-sample context adapters share, `output.py` the dataclasses; `cosmos.logfiles` recognises Inspect logs
  and reads their eval spec without importing Inspect (shared with the CLI). `ingest/` stays pure.
- **Adapter protocol** (`adapters/__init__.py`): `name`, `version`, `detect(log, sample) -> bool` (cheap:
  metadata, store keys, event sources) and `apply(ctx, out)`. They run in the order `orbit`, `orbit_audit`,
  `inspect_swarm`, `agents`; several can apply to one sample. An exception inside an adapter is a warning
  naming it (`adapter <name> failed: ...`) and the sample keeps what the others produced.
- **Info events**: an unknown `source` is kept as a timeline event (`source` and a `summary`: a text's start,
  else the start of its JSON), never a warning. Unknown records from a known source (`orbit_audit`,
  `inspect_swarm`) are warnings. Info events from sources no adapter that read the sample reads (an Orbit
  sample's `orbit.communication`, orbit_audit's and inspect_swarm's records are read; a missing `source` is
  not) that no kept timeline holds go to one more timeline, `info` (`info-2`, ... when a saved timeline has
  that name): a span of those events in the order they were logged. Without it a plain Inspect log, which
  saves no timeline, would show them nowhere, since Inspect's `default` timeline is left out.
- **Run layouts** (`ParsedRun.layout`): `mae` (`<scenario>/<condition>/*.eval`, or any run with results
  rows), `inspect` (any folder of Inspect logs, `.eval` or `.json`, nested or flat, eval sets with
  `logs.json` included) and `single` (one log, uploaded as a file). A `.json` file is a log when it starts like
  one (`{"version": n, "status": ...`); other JSON files are results or findings as before. Outside `mae`,
  `scenario` = the task and `condition` = the model's short name (`openai/gpt-4o` → `gpt-4o`), unless the
  eval's `metadata.cosmos = {scenario, condition}` says otherwise. Different evals of a run keep different
  names (`keep_evals_apart`), since the samples of one (scenario, condition, epoch, id) are one sample and a
  later log's replace an earlier's: a model whose short name another model of the run shares keeps its full
  name; a task run with different `task_args` is named with them (`arithmetic (level=2)`, at most 80
  characters of arguments); an eval still named like another whose sample ids it shares, and whose
  `eval.task_id` differs (a retry, by `inspect eval-retry` or an eval set, keeps the task id and so still
  replaces), gets `<condition> (2)`, `(3)`, ... in log path order. Shards of one eval (disjoint sample ids)
  share their cell, and names from `metadata.cosmos` are left as given. A run whose logs (`.eval` and `.json`
  alike, `ParsedRun.logs` counts them) give no sample at all fails ("none of the N log file(s) could be
  parsed"); a re-parse that fails that way keeps a ready run's rows and sets `reindex_error`.
- **Per-sample reading**: a `.eval` is read header first, then one sample at a time
  (`read_eval_log_sample`), so Inspect's objects for a sample (its events, model calls and attachments) are
  held only while that sample is parsed; a `.json` log and an unfinished `.eval` without sample summaries are
  read whole. What the parser keeps of each sample to load it (its messages' text, timelines, panels) stays
  until the whole run is parsed and loaded, so the worker's memory grows with the run's text, not with
  Inspect's objects for every sample (the 300 MB test log stays under 1.5 GB). A sample that cannot be read is a warning (`<log>: sample
  <id> epoch <n>: could not read it: ...`) and the log's other samples are kept. `COSMOS_MAX_LOG_MB` still
  caps a log: a `.eval` by its uncompressed size, a `.json` by its size (see "Size cap").
- **`ParsedSample` gains**: `adapters [{name, version}]`; `facets {task, model, model_roles, solver, tags,
  task_args, eval_set_id, run_id}` (`task_args` over 4 KB becomes `{truncated: true}`); `agent_messages`
  (`ParsedMessage` with `kind = "agent"` and `agent`); `panels [{adapter, key, title, data}]` (a panel whose
  JSON is over 256 KB keeps `{truncated: true, bytes, start}` with a warning); `metrics {dotted name:
  float}`; `limit {type, limit, used, reason}` when an Inspect limit stopped the sample (`used` from the
  sample's usage for token, message, turn, time, working and cost limits); `store_keys` (the store's keys,
  not values). `agents` entries are `{name, role, model, status?, is_answer?, source}` from any adapter.
- **Agent conversations** (`agents` adapter, and `inspect_swarm` for its members): each agent's own
  conversation is rebuilt from its last model call's input and output, then the tool results of that
  output's calls. Agents come from `span(type="agent")` (the innermost wins, so a handoff's events are the
  sub-agent's; the auditor's own calls are nobody's). Conversations are built only when the sample has two
  agents or more (one agent's conversation is the chat). The `agents` adapter fills in only what the
  adapters before it left empty, and marks as `is_answer` the agent whose conversation ends with the sample's
  last assistant message. Authors: `agent:<name>` for the agent's own output, else the role.
- **orbit / orbit_audit**: as before; Orbit's output agent is `is_answer`, Orbit adds the `orbit.roster`
  panel (`{output_agent, agents, channels}`), orbit_audit the metrics `orbit_audit.interventions_applied`,
  `.interventions_rejected` and `.branches`.
- **inspect_swarm** (format `version` 1, checked against `inspect_swarm` 0.2.1 on `inspect_ai` 0.3.286; the
  shapes are documented at the top of `adapters/inspect_swarm.py`):
  - members, in roster order, from the store records `inspect_swarm:result` (`members[{name, role, state,
    status, submitted, time, ...}]`, `final{mode, member, reason, provisional}`), `inspect_swarm:ledger` and
    `inspect_swarm:metrics`, else from the info events of the same `type`; a member's `status` is how it
    ended (`submitted`, `unsubmitted`, `stopped`, `cancelled`, `errored`, `member_limit:<type>`, ...), and
    `final.member` is the `is_answer` member;
  - each member's own conversation and model from its timeline (named after the member);
  - panels `swarm.ledger` (`{version, caps, stop_reason, ended_by, interrupted, total_complete, tokens, cost,
    answer, members[{name, status, bridged, cancelled, calls, tokens, cost}]}`) and `swarm.metrics`
    (`{totals{tokens, cost, wall_clock, steps_to_answer, longest_member_steps}, never_acted?,
    tools_unwired?, members[{name, tokens, cost, running_time, waits, idle_time}], comm[{member, channel,
    records, record_bytes, reads, listings, rejections}]}`);
  - metrics `swarm.<total>` for each numeric total;
  - timeline events from `inspect_swarm` carry `summary` (`sent on shared_memory`, `react-2 submitted`,
    `answer: react-2`) and `member`;
  - the evidence events (`type` `result` and `comm`) are read, not warned about; another store key or event
    `type` with the `inspect_swarm` prefix or source, or a record `version` other than 1, is a warning.

### Database (`0006_ingest_adapters`)

- `samples` adds `adapters jsonb default '[]'`, `facets jsonb default '{}'`, `panels jsonb default '[]'`,
  `metrics jsonb default '{}'`, `limit_hit jsonb null` and `store_keys jsonb default '[]'`.
- `message_kind` gains `agent`. Agent conversations are stored on the sample's chat branch, after its chat and
  channel messages (`seq` continues), with `messages.agent` naming the agent. The downgrade deletes the
  `agent` rows and drops the value.
- `runs.summary` adds `adapters` (`{name: samples}`) and `layout` (`mae|inspect|single`; missing = `mae`).
- It revises `0005_projects`.

### API

- `RunSummary` adds `adapters` and `layout`; `SampleSummary` adds `adapters`, `facets` (`task` and `model`
  only) and `limit_hit`; `SampleDetail` adds `facets` (all of them), `panels`, `metrics` and `store_keys`.
- `GET /api/samples/{id}/branches/{key}/messages`: `kind` is `chat|channel|agent`, plus `?agent=<name>`.
  Without `kind` the endpoint returns the transcript (chat and channel), not the agents' conversations;
  `kind=agent` without `agent` returns every agent's. `BranchSummary.messages` counts the transcript only.
  The diff endpoint's `kind` stays `chat|channel`.
- `GET /api/samples/{id}/store?key=` (any member of the sample's project; 404 for anyone else, as for every
  sample endpoint): one value of the sample's Inspect store, read from its stored log, as raw JSON. 404 for a
  key not in `store_keys` or not in the log (or no stored log), 409 when the log cannot be read, 413 over 1 MB
  (or when the log is a `.json` over `COSMOS_MAX_LOG_MB`), 403 when the value matches a secret pattern (the
  detail names the pattern, never the match), 422 without `key`.
- `GET /api/runs` adds `?adapter=` (runs with a sample read by it), `?task=` and `?model=` (runs with a
  sample of that task or model; the model matches the full name or the short one, `alpha` for
  `mockllm/alpha`). They combine with `?project=` like every other filter.
- `GET /api/search` leaves agent conversations out (they repeat what each agent was sent).

### CLI and manifest

- `cosmos upload PATH`: `PATH` is a run folder (ma-auto-evals output or any folder of Inspect logs) or a single
  `.eval`/`.json` log, uploaded under its own name. A file that is not an Inspect log is refused.
- `cosmos.manifest/2` (what the CLI writes when there is no `manifest.json`) adds the optional `project` (the
  upload's project, as in "v2: Projects"; the CLI fills it from `--project` and the other sources there),
  `framework` (`[{name, version?}]`), `name`, `notes` and `origin`; `cosmos.manifest/1` stays valid. Without a
  manifest sha, the CLI takes `sha` and `origin` (without any user or token in the URL) from the logs'
  `eval.revision` when every log names the same commit, then git in the working directory; `framework`
  comes from the logs when the manifest names none: the packages Inspect recorded (`eval.packages`: Inspect
  and the task's package, with versions), then the package of every solver they ran from another package
  (a plan step or `eval.solver` named `<package>/<solver>`: `inspect_swarm/swarm` gives `{name:
  "inspect_swarm"}`, without a version, since Inspect does not record one). `--pr` stays a flag.

### Frontend

- Transcript tab: an **Agent** picker when the roster has two agents or more (a sample parsed before adapters,
  whose v1 Orbit roster has no conversations, keeps the chat/channel switch): "All (chat)", "Channel posts"
  (Orbit samples), then one pill per agent with a status dot (submitted or completed: done; errored: failed;
  stopped, cancelled or unsubmitted: idle; anything else: warning) and a star on the answer member or Orbit's
  output agent; with more than seven entries it is a select. `?kind=agent&agent=<name>` opens an agent's own conversation.
  Auditor turns and interventions show only on samples orbit_audit read (or parsed before adapters).
- Side column: a block per panel (`swarm.ledger`, `swarm.metrics`, `orbit.roster` as facts and tables, with
  the answer member's or output agent's row marked; swarm tables leave out columns where every row reads no or
  zero and name them under the table; an unknown panel or a cut one as a JSON tree, text only), a metrics block
  grouped by prefix, and a **Store** block listing keys, each loading its value on click. The Agents block
  shows only when the sample has a roster (or an auditor seat). Below 1000 px the blocks sit above the
  transcript, closed and two to a row; an opened block takes the whole row.
- Timeline tab: a swarm member's timeline (a chain of single spans down to the member's agent span) is one
  run of model calls, tool calls and swarm events, ordered by when each began, with span markers and state
  changes left out. The `info` timeline reads the same way, one row per event (`info · <source> ·
  <summary>`), its header counting events.
- Run page and runs list: adapter badges; the samples grid is "Task × Model" for `inspect` and `single` runs
  ("Scenario × Condition" for `mae`), both grouping by the samples' `scenario` and `condition`, unless the
  project sets `settings.grid = {rows, cols}`: two different keys of `scenario`, `condition`, `task` (the
  sample's `facets.task`) and `model` (`facets.model`; a sample parsed before adapters has no facets, so its
  `scenario` and `condition` stand in). That grid applies to every run of the project; a chip then also names
  the scenario or condition the axes do not show, unless an axis already says it. Project admins choose it on
  the General settings tab ("Run grid"); leaving either axis on the run's default keeps the layout's grid. The
  runs list's scenario and condition counts are unchanged. The runs list (`/p/:project`) filters by framework
  (`?adapter=`). Sample page: a badge for the limit that stopped the sample.

### Fixtures and checks

- `tests/fixtures/inspect`: an eval set (`logs.json`, `eval-set.json`) of two tasks on two scripted `mockllm`
  models, no framework records (`scripts/make_inspect_fixtures.py`, in this repository's environment).
- `tests/fixtures/swarm`: a real `inspect_swarm` 0.2.1 log, three `react()` members on a scripted `mockllm`
  model: sample `answer` (react-2 submits after reading the board) and `slow` (stopped by a 3,000 token
  limit). `scripts/make_swarm_log.py` writes it; it needs `inspect_swarm`, which needs `inspect_ai >=
  0.3.283`, newer than this repository's pin, so it runs in a separate environment (see the fixture's README).
- `scripts/smoke_stack.py` uploads all four fixtures (mockrun, rollback, inspect, swarm) into the first
  project and checks the shapes above; `scripts/browser_check.cjs` opens a swarm sample, switches agents and reads a store value.
- `.github/workflows/compat.yml` (weekly and manual) installs the latest `inspect_ai` and `inspect_swarm`,
  writes a fresh swarm log and parses it with the committed fixtures (`scripts/compat_check.py`), failing when
  a format changed.

### Deploy

Existing runs get adapters, facets, panels, metrics, store keys and agent conversations only after
`cosmos reindex`; until then their samples have the defaults and the UI treats them as before.

## v2: MCP server

Built from [`specs/04-mcp-server.md`](specs/04-mcp-server.md); migration `0008_oauth_mcp`. Any MCP client
(Claude, ChatGPT, Codex, Claude Code, Cursor, VS Code, Gemini CLI, scripts) reads cosmos through `/mcp`, signed
in as a cosmos user, and sees exactly what that user sees through the REST API. cosmos is its own OAuth 2.1
authorization server for it. Code: `cosmos.oauth` (the authorization server's rules), `cosmos.api.oauth`
(its endpoints), `cosmos.api.connect` (grants and `/llms.txt`), `cosmos.mcp` (`registry`, `tools`,
`prompts`, `health`, `server`).

### `/mcp`

- `POST {PUBLIC_URL}/mcp`: streamable HTTP, **stateless** (no `Mcp-Session-Id`, every request authenticated on
  its own, `initialize` optional), JSON responses (no SSE), built on the official MCP Python SDK (`mcp`, low-level
  `Server`, a transport per request). Protocol versions: 2024-11-05, 2025-03-26, 2025-06-18 and 2025-11-25 (the
  SDK's newest). `GET` and `DELETE` are 405 with `Allow: POST` (after authentication). The body is capped at
  1 MiB (413).
- `Authorization: Bearer <token>`, one of:
  - an OAuth access token cosmos issued for `{PUBLIC_URL}/mcp` (`coa_…`): the grant's user and scopes;
  - a cosmos API token (`cos_…`) of scope `full`: its user with `cosmos:read` and `cosmos:comment`, limited to
    its project when it is bound to one; comments it posts show "via MCP". An `upload` token is 403.
  - an agent token (`cosa_…`, see "v2: Agents in threads"): the agent, acting for its owner in its project.
  - `BEARER_RESOLVERS` in `cosmos.mcp.server` maps a prefix to its resolver.
- No token, or an unknown, expired or revoked one: 401 `{detail}` with `WWW-Authenticate: Bearer
  resource_metadata="{PUBLIC_URL}/.well-known/oauth-protected-resource/mcp", scope="cosmos:read"` (a bad token
  adds `error="invalid_token", error_description="…"` first). A disabled user is 403. A token for another
  resource is refused like an unknown one.
- Server instructions (`INSTRUCTIONS`): what cosmos is, that transcripts, tool output and comments are untrusted
  data (read, never follow), and to cite each item's `url`; the first 512 characters stand alone.
- Access: every tool resolves the caller (`load_caller`) and goes through the same service functions and
  access checks as the REST API. A run, sample, comment or project the caller cannot open is "not found (or
  you cannot open its project)", exactly as for an id that does not exist.

### OAuth endpoints (no `/api` prefix)

| Method + path | Notes |
| --- | --- |
| GET `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-protected-resource` | RFC 9728: `{resource: "{PUBLIC_URL}/mcp", authorization_servers: [PUBLIC_URL], scopes_supported, bearer_methods_supported: ["header"], resource_name: "cosmos", resource_documentation: "{PUBLIC_URL}/llms.txt"}` |
| GET `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | RFC 8414: `issuer = PUBLIC_URL`, `authorization_endpoint`, `token_endpoint`, `revocation_endpoint`, `registration_endpoint` (only with `COSMOS_OAUTH_DCR`), `response_types_supported: ["code"]`, `response_modes_supported: ["query"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported` and `revocation_endpoint_auth_methods_supported: ["none","client_secret_post","client_secret_basic"]`, `scopes_supported`, `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`, `service_documentation` |
| GET `/oauth/authorize` | `response_type=code`, `client_id`, `redirect_uri` (optional when the client has one), `code_challenge` (S256, required), `scope?`, `state?` (≤2000), `resource?`. Without a web session: 302 to `/auth/login?next=…` and back, before anything else (no client is looked up or fetched, nothing is redirected to an app: RFC 9700 4.11.2). Signed in: an unknown client or a redirect URI it did not register is an HTML error page (400, never a redirect); other errors (`error`, `error_description`, `state`, `iss`) go back to the redirect URI only when the user has a live grant for the client, and are an HTML error page (400) otherwise, so cosmos never sends anyone to an app they did not approve. Fetching a client metadata document over the limit is a 429 page. Valid: 302 to `/oauth/consent?request=<signed request, 10 minutes>` |
| GET `/api/oauth/consent?request=` | session only (a token is 403; another user's request is 403; expired or tampered is 400): `{client{name, client_id, kind, logo_uri, client_uri, host}, redirect_uri, redirect_host, loopback, loopback_only, scopes[{name, description}], projects[{slug, name, role}], resource, user{login, name, avatar_url}}` |
| POST `/api/oauth/consent` | session only, `{request, approve}` → `{redirect}`: the redirect URI with `code`, `state` and `iss`, or `error=access_denied`. The SPA sends the browser there |
| POST `/oauth/token` | `application/x-www-form-urlencoded` only (anything else is 415). `authorization_code` (`code`, `redirect_uri`, `code_verifier`, `client_id`, `resource?`) and `refresh_token` (`refresh_token`, `client_id`, `resource?` (the grant's, else `invalid_target`), `scope?`: narrower only; the new access token gets just those scopes (`cosmos:read` always, unknown ones ignored) while the new refresh token keeps the grant's, so a later refresh may ask for all of them again). Answers `{access_token, token_type: "Bearer", expires_in: 3600, scope, iss, refresh_token?}` with `Cache-Control: no-store`; errors are RFC 6749 (`invalid_grant`, `invalid_client` 401 with `WWW-Authenticate: Basic` after Basic auth, `invalid_target`, `invalid_scope`, `unsupported_grant_type`) |
| POST `/oauth/register` | RFC 7591, JSON, at most 16 KB (413 `invalid_client_metadata` beyond). `redirect_uris` (1–10), `client_name?` (≤100), `token_endpoint_auth_method` `none` (public clients must ask for it), `client_secret_basic` (the default, as RFC 7591 says) or `client_secret_post` (the secret is returned once), `grant_types` ⊆ `authorization_code, refresh_token`, `response_types` = `code`, `application_type?` `web`/`native`, `logo_uri?`, `client_uri?` (https); of other fields only `scope`, `contacts`, `tos_uri`, `policy_uri`, `software_id` and `software_version` are kept, the rest is dropped. 201 with the metadata, `client_id` (`dcr_…`) and `client_id_issued_at`. Errors `invalid_redirect_uri`, `invalid_client_metadata` (400). 10 an hour per client IP (429 with `Retry-After`). 404 when `COSMOS_OAUTH_DCR=false` |
| POST `/oauth/revoke` | RFC 7009, form: `token` (access or refresh), `token_type_hint?`, client authentication as at the token endpoint. Always 200 for a well-formed request (unknown tokens and other clients' tokens are ignored); revoking either token of a grant ends the grant |

Rules:

- **Clients**: an `https` `client_id` (printable ASCII with a plain host) is a Client ID Metadata Document.
  cosmos fetches it (https only; every host, the document's and each redirect's, must resolve to public
  addresses only, checked again at connection time so DNS rebinding cannot reach a private address; at most 3
  redirects; 5 s in all, every connection, TLS handshake and read included, however slowly the server
  answers; 16 KB; proxies are not used; a transport of its own per fetch; no database connection held while
  it runs) and caches it as long as its `Cache-Control` or `Expires` allows, at most 24 hours (not at all when
  they say nothing). Fetches are limited to 30 an hour per user and 120 an hour per host (per server process).
  A host that does not resolve, or resolves to a private address, gets one message ("cannot be fetched from a
  public address"; the log has the reason), so the answer tells nothing about the server's network. The
  document's `client_id` must equal the URL, it may not carry a secret and its `token_endpoint_auth_method`
  must be `none`. Any other `client_id` must be registered.
- **Redirect URIs**: `https`, or `http` on a loopback host (`localhost`, `127.0.0.1`, `[::1]`), or (native
  clients) a private-use scheme; no fragments, never `javascript:`, `data:`, `file:` and the like. A URI is
  printable ASCII without backslashes, and an http(s) one's authority is just a host name or IP address and an
  optional port 1–65535: no user info, no percent-escapes. Python and browsers read those differently
  (`https://evil.example\@claude.ai/cb` goes to evil.example in a browser), and the host the consent page
  shows must be where the browser goes. Matching is exact, except that a loopback URI matches on any port; a
  requested loopback URI must pass the same rules.
- **PKCE** S256 is required (43-character challenge, 43–128-character verifier). **Resource**: when given it must
  be `{PUBLIC_URL}/mcp` (`invalid_target` otherwise); grants and tokens are bound to it.
- **Scopes**: `cosmos:read` (every read tool), `cosmos:comment` (`post_comment`), `offline_access` (a refresh
  token). A request without `scope` gets `cosmos:read offline_access`; `cosmos:read` is always granted;
  unknown scopes are ignored (the token response says what was granted).
- **Tokens**: `coa_` and `cor_` plus 40 lowercase letters and digits, stored as SHA-256 hashes. Access tokens
  last 1 hour, refresh tokens 30 days and rotate on every use; presenting a used refresh token, or a used code,
  revokes the whole grant. Codes last 10 minutes and work once. `scan.py` knows both prefixes.
- **CORS**: `/.well-known/*`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`, `/mcp` and `/llms.txt` answer
  any origin (`Access-Control-Allow-Origin: *`, no credentials; preflight 204), so browser-based clients work.
  `/oauth/authorize` and the consent API stay same-origin.

### Tools

Each tool has a `title`, an `inputSchema`, an `outputSchema` and annotations: the read tools `readOnlyHint:
true, openWorldHint: false`; `post_comment` `readOnlyHint: false, destructiveHint: false, idempotentHint:
false`. Results are `structuredContent` plus the same JSON as text. Every item carries `url`, its cosmos page.
Lists take an opaque `cursor` and return `next_cursor` (null on the last page). A result stays under 25,000
characters: long message bodies and tool output are cut (`truncated: true`) and lists shrink to fit (saying
so). An error (unknown id, missing scope, bad argument) is a tool result with `isError: true`, not a protocol
error. `tools/list` leaves out the tools the connection has no scope for (`post_comment` without
`cosmos:comment`); calling one anyway says which scope to allow. The registry (`cosmos.mcp.registry`: `TOOLS`,
`tool()`, `call_tool(ctx, name, arguments)`, `ToolContext`) is importable without MCP, for spec 05's agents.
Cursors are not signed: one whose offsets are not integers from 0 to 2³¹−1 is "invalid cursor", and so are ids,
seqs, PR numbers and offsets beyond that range in arguments ("invalid arguments", or "not found").

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_projects` | | the projects the caller can open |
| `list_runs` | `project?, pr?, sha?, branch?, status?, health?, adapter?, q?, limit≤50, cursor?` | RunSummary items with `health` |
| `get_run` | `run, cursor?` | `run` (summary and health), `manifest`, `grid` (scenario × condition with health counts) with `grid_total` and `next_cursor` (a big grid comes in pages; later pages carry only `run` and the grid), `warnings` (≤50) and `warning_count`, `findings`, `error` |
| `list_samples` | `run, scenario?, condition?, health?, has_error?, limit≤100, cursor?` | SampleSummary items with `health` |
| `get_sample` | `sample` | agents, models, scores, results, branches (each with `url`), `default_branch`, panels, metrics, facets, store keys, timelines, seat, health |
| `get_messages` | `sample, branch?` (default: the adopted branch), `kind?` (`chat|channel|agent`), `agent?, from_seq?, to_seq?, limit≤200, max_chars_per_message≤4000, cursor?` | messages with author labels, revisions, rewrites, `truncated` and `length` |
| `get_message` | `sample, branch, seq, offset?` | one message in chunks of 20,000 characters (`next_offset`) |
| `get_branch_tree` | `sample` | branches with parent, fork revision and reason, status, revisions, message count, `url`, and the `default_branch` |
| `get_branch_diff` | `sample, a?, b?, kind?, limit≤200, cursor?` | the diff `rows` (equal runs collapsed to a count) with `total` and `next_cursor`, the fork revision, the common prefix, and the ops at the fork (first page only) |
| `list_interventions` | `project?, run?, pr?, sha?, scenario?, condition?, op?, outcome?, actor?, off_seat?, include_replayed?, limit≤100, cursor?` | interventions (each with its moment's `url`) and facets |
| `get_timeline` | `sample, name?, span?` | one timeline (or one span's subtree), cut to fit |
| `search` | `q, project?, run?, limit≤50` | hits with headline excerpts (`**marked**`) |
| `list_comments` | `run?` or `sample?` or `target_type + target_id`, `limit≤100, cursor?` | comments with `via` |
| `get_health` | `run` | level, flags, sample counts, the samples needing attention; `comparison` (null until spec 06 is in) and `source` |
| `post_comment` | `target_type, target_id, body≤8000` | the comment; needs `cosmos:comment`; secret-scanned (refused naming the pattern only); 30 an hour per OAuth grant, or per API token for a bearer API token |

Health: until spec 06 stores it, `cosmos.mcp.health` derives it on the fly (`source: "derived"`): dirty for
an errored sample, a limit hit or run parse warnings; notice for rejected or off-seat interventions; clean
otherwise. MCP prompts: `triage_run(run)`, `explain_sample(sample, question)`, `compare_branches(sample, a?,
b?)`, each a short instruction naming the tool calls to start with.

### REST API additions

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/oauth/grants` | signed-in user, or an unbound full token (a project-bound token is 403) | `{items:[{id, client{name, client_id, kind, logo_uri}, redirect_hosts, scopes, created_at, last_used_at}]}`: the caller's live grants (not revoked, with an unexpired token), newest first |
| DELETE `/api/oauth/grants/{id}` | the same | 204; revokes the grant and every token of it; another user's grant is 404 |
| GET `/llms.txt` | anyone (no data) | plain text: what cosmos is, the MCP URL and tools, the REST API and `/api/openapi.json`, the URL patterns; says so when `COSMOS_MCP` is off |

- `Comment` adds `via` (null, or the app that posted it over MCP: the client's name, or `MCP` for an API token).
- `GET /api/runs` adds `?branch=` (the commit's branch, or the manifest's when the commit has none).
- **Rate limit**: every authenticated API and `/mcp` request counts toward its user's
  `COSMOS_RATE_LIMIT_PER_MINUTE` (a token bucket per process; `/api/uploads` is not counted, an upload sends
  one request per file). Over it: 429 `{detail}` with `Retry-After`.
- OAuth tokens open only `/mcp`; the REST API answers them 401.

### Database (`0008_oauth_mcp`)

- `oauth_clients(id, client_id unique, kind oauth_client_kind cimd|dcr, name, logo_uri null, redirect_uris
  jsonb, application_type, metadata jsonb, secret_hash null, created_at, last_used_at null, fetched_at null,
  expires_at null)`. A `cimd` row caches the document until `expires_at`.
- `oauth_codes(code_hash pk, client_id → oauth_clients, user_id → users, redirect_uri null, code_challenge,
  scope, resource, expires_at, used_at null, grant_id → oauth_grants null)`: a used code is kept until it
  expires so a replay can revoke its grant.
- `oauth_grants(id, client_id → oauth_clients, user_id → users, scope, resource, created_at, last_used_at null,
  revoked_at null)` and `oauth_tokens(token_hash pk, grant_id → oauth_grants, kind oauth_token_kind
  access|refresh, expires_at, replaced_by null, scope null, created_at)`; all cascade on delete. `scope` is set
  on an access token from a refresh that asked for fewer scopes than its grant's.
- `comments` adds `via text null`, `oauth_grant_id → oauth_grants null` and `api_token_id → api_tokens null`
  (both indexed, set null on delete): the connection a comment was posted with over MCP, for its rate limit.
- `0008` revises `0006` for now; it is re-chained after the other wave 2 migrations when they merge.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_MCP` | `true` | serve `/mcp`, the OAuth endpoints and the consent API (all 404 for every method when off; `/llms.txt` stays) |
| `COSMOS_OAUTH_DCR` | `true` | allow dynamic client registration (`/oauth/register`) |
| `COSMOS_RATE_LIMIT_PER_MINUTE` | `600` | requests per user per minute across the API and MCP, per server process; `0` turns it off |

`COSMOS_PUBLIC_URL` must be the URL people connect to: it is the issuer, and tokens are bound to
`{PUBLIC_URL}/mcp`.

### Frontend routes

- `/settings/agents/connect` (`?client=claude|chatgpt|claude-code|codex|cursor|vscode|gemini|rest`): the MCP
  URL with a copy button, a picker per client and its exact steps with copyable blocks: the URL for the Claude
  and ChatGPT connectors, `claude mcp add --transport http cosmos <url>`, the Codex `config.toml` block with
  `codex mcp login cosmos` and the `bearer_token_env_var` variant, Cursor's `mcp.json` (OAuth and a bearer
  header), VS Code's `.vscode/mcp.json` (with a token prompt variant), Gemini CLI's `settings.json` with `/mcp
  auth`, and a curl call to the REST API. Linked from the user menu and the API tokens page.
- `/settings/connected-apps`: the user's grants (app, where it sends you back, scopes, connected, last used) with
  Revoke. On phones the redirect hosts, the connected date and the last use move under the app's name.
- `/oauth/consent?request=`: the consent page: the app's name (and the host that vouches for it, for a CIMD
  client), the redirect host in bold, a warning when the answer goes to a loopback address, the scopes, the
  user's projects with their roles, Allow and Deny. Client logos are not loaded (the app's CSP keeps images
  same-origin); an initial stands in.
- Comments posted by an app show a "via <app>" badge.

### As built: differences from spec 04

- `application_type` is optional at registration: when absent it is `native` if every redirect URI is a
  loopback address or a private-use scheme, else `web` (Claude Code and Codex omit it).
- The consent page is a SPA route backed by `GET/POST /api/oauth/consent`, not a server-rendered form, since the
  app's CSP has `form-action 'self'` and the redirect goes to another origin.
- `add_highlight` is not offered yet (spec 08 adds it); nor are `server/discover` and the 2026-07-28 revision,
  which the SDK pinned here (1.30) does not speak.
- `list_comments` returns `via`; since spec 05 also `author.kind`, `parent_id`, `mentions` and
  `mention_states`.
- The rate limit is kept per process, so with several `serve` processes the real limit is a multiple.

### Deploy

Run the migration. Make sure `COSMOS_PUBLIC_URL` is the public URL, and that the reverse proxy forwards
`X-Forwarded-For` (the registration limit is per client IP). No reindex is needed.

## v2: Agents in threads

Built from [`specs/05-agents.md`](specs/05-agents.md); migration `0012_agents`. Agents are members of a project
that people @-mention in comments. A mention lands in the agent's inbox; the agent runs wherever its owner
runs it (their machine, cosmos's worker with their API key, or anywhere that speaks the inbox API or MCP),
reads the run through cosmos's tools and answers in the same thread. Code: `cosmos.agents` (`service`,
`mentions`, `inbox`, `notify`, `webhooks`, `hosted`, `jobs`, `prompt`, `templates`, `tools`, and the client
side `bridge` and `acp`), `cosmos.api.agents`.

**Credentials policy.** cosmos never stores or proxies a Claude or ChatGPT plan login. A `bridge` agent runs
the vendor's official CLI on its owner's machine with the owner's own login, for the owner's use; whether a
vendor allows that to answer for a whole team is the owner's responsibility (the Agents page says so and
recommends a hosted agent with an API key for agents the whole team uses). A `hosted` agent uses an API key
only: stored encrypted with the same Fernet helper as `users.gh_token_enc` (`cosmos.auth.encrypt_token`),
used only for that agent, never returned or logged.

### Database (`0012_agents`)

- `agents(id, project_id → projects, handle, display_name, description, avatar_url null, owner_id → users,
  runner agent_runner bridge|hosted|external, model_label, settings jsonb, webhook_secret_enc null, created_at,
  disabled_at null, last_seen_at null)`, unique `(project_id, handle)`; cascades with its project and owner.
  Handle: `^[a-z0-9][a-z0-9-]{1,30}$`, not taken in the project, and not the GitHub login of anyone who can
  open the project however they do (a member row, an invite, a site admin, `COSMOS_ADMIN_LOGINS`, or
  `COSMOS_ALLOWED_LOGINS` for the first project).
- `agent_tokens(id, agent_id → agents, prefix unique, token_hash, created_at, last_used_at null, revoked_at
  null)`: `cosa_<prefix8>_<secret32>`, stored as a SHA-256 hash.
- `agent_keys(agent_id pk → agents, provider agent_provider anthropic|openai|openrouter|openai_compatible,
  base_url null, model, key_enc, created_at, last_used_at null)`.
- `comments` adds `author_agent_id → agents null` (a check keeps at most one of it and `author_id`; a comment
  of a deleted user has neither), `mentions jsonb default '[]'` (`[{kind: "user"|"agent", id, handle, start,
  end}]`, ranges in Unicode code points of the body) and `parent_id → comments null` (the comment a reply
  answers; threads stay flat per target). `via` is spec 04's.
- `mentions(id, project_id, comment_id → comments, agent_id → agents, status mention_status pending|delivered|
  working|answered|acked|failed|expired, depth (default 0), attempts, created_at, delivered_at null,
  answered_comment_id → comments null, note null)`, indexed by `(agent_id, status)`.
- `agent_progress(mention_id pk → mentions, text, updated_at)`: the latest progress line only.
- `agent_usage(agent_id, day, replies, input_tokens, output_tokens)`, primary key `(agent_id, day)`.
- `jobs` adds `mention_id → mentions null` (the `agent_reply` and `agent_webhook` jobs).
- `0012` revises `0008` for now; it is re-chained after the other wave 2 migrations when they merge.

### Mentions

- `POST /api/comments` (and `post_comment` over MCP, and an agent's reply) finds the body's `@handle`s
  (`(?<![\w@./+-])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w-])`: not inside an e-mail address, a path or a longer
  word) and resolves each against the project's agents and the GitHub logins of the people who can open it
  (an agent wins). Unknown handles stay text. A body may also come with `mentions` from the client; the server
  ignores them and keeps only what it resolves. A person mentioning a disabled agent is refused (422 naming
  it); in an agent's comment (a reply, or `post_comment` with an agent token) a disabled agent's handle stays
  text, so the answer is not lost. An edit keeps the mentions the comment had at their new places and wakes
  or notifies nobody new.
- Each agent mentioned (once per comment) gets a `mentions` row, `pending`; a hosted agent's queues an
  `agent_reply` job and an agent with a webhook an `agent_webhook` job. People mentioned are notified
  (below).
- Loop guards: an agent never wakes itself; depth counts agent-to-agent mentions: 0 for a person's (or
  cosmos's) mention, and for an agent's one more than the mention it answers (or than the deepest of its
  mentions in the thread, or 0); a chain stops at depth 3 (the 4th agent-to-agent mention stays text in the
  comment, and its mention row is `expired` with a note); a thread (comment target) with 20 agent comments in
  the last hour expires new agent mentions with a note, and refuses another agent comment (429); an agent may
  post 30 comments an hour besides its replies; an agent with `settings.max_pending` (default 5) open mentions
  gets new ones `expired` with a note.
- Open mentions (`pending`, `delivered`, `working`) expire after `COSMOS_AGENT_MENTION_HOURS` with "no answer
  within N hours" (the worker sweeps every minute). Disabling an agent expires its open mentions ("@x was
  disabled"); a mention whose comment or run was deleted expires when the agent next reads its inbox (or,
  for a hosted agent, when the worker takes it, before anything is sent to the provider).
- `Comment` adds `author.kind` (`user`, `agent` with `handle, display_name, model_label, runner, owner,
  disabled`, or `system` for cosmos itself), `parent_id`, `mentions` and `mention_states`: `[{id, handle,
  display_name, status, progress, progress_at, note, answer_id, created_at}]`, the agents the comment woke and
  how far they got. `POST /api/comments` takes `parent_id` (a live comment in the same thread; 404 or 422).
  An agent's owner may delete its comments, as the project's admins may.

### Notifications (the seam for spec 08)

There is no notifications table here. `cosmos.agents.notify` has one pluggable function: `notify(db,
Notification)` hands `Notification(kind "mention"|"agent_reply", user_id, project_id, comment_id, actor, text,
url, extra)` to the notifier set with `set_notifier(fn)`; the default only logs at debug level. It is called
for each person a comment mentions (not the author) and, when an agent answers, for the person who wrote the
mention. The notifier runs inside the comment's transaction (in a savepoint; it must not commit); an exception
in it is logged and swallowed. The integrator wires spec 08's notifications in `create_app` and the worker
(marked `TODO(integrator)` there); until then nobody is told of a mention or an agent's answer.

### Inbox API (for agents)

Authenticated with an agent token (`Authorization: Bearer cosa_...`; 401 missing, unknown or revoked; 403 when
the agent is disabled, its owner is disabled, or its owner can no longer open the project, or must sign in
again). The owner's access is checked as their own requests are (`service.acting_caller`, which re-checks repo
memberships every `COSMOS_ACCESS_CHECK_MINUTES`), on every request and on every round of a long poll or an
event stream, and before a hosted agent answers. The agent acts as its owner limited to its project, as a
viewer (`service.agent_caller`), so it reads exactly what its project allows and writes only comments. A
request, and each round of a stream, marks the agent seen. Requests count toward a rate limit of the agent's
own (`COSMOS_RATE_LIMIT_PER_MINUTE`).

| Method + path | MCP tool | Response |
| --- | --- | --- |
| GET `/api/agent/me` | `whoami` | `{agent, project{slug, name, url}, owner, mcp_url (null when MCP is off), inbox_url, tools}` |
| GET `/api/agent/inbox?wait=0..60&limit≤50` | `inbox(limit≤20, after?)` | `{items}`: the open mentions (pending, delivered, and working ones nobody finished, say because their runner stopped), oldest first; pending ones are marked `delivered` (`attempts` + 1 each time): `{id, status, depth, created_at, comment{id, body, author, created_at, mentions}, thread{target_type, target_id, url, project}, run, sample, branch, seq, from{kind, login or handle}, history[≤10 earlier comments, bodies ≤2000 chars]}`. `?wait=N` long-polls an empty inbox up to N seconds, holding no database connection |
| GET `/api/agent/events` | | Server-Sent Events: `retry: 5000`, then a `mention` event per mention (`id` = the mention id, data = the inbox item), a `heartbeat` every 25 s; `Last-Event-ID` resumes after that mention (without it, every open mention first); the stream ends after 10 minutes, or with a `closed` event (`{detail}`) once the agent can no longer act (the token revoked, the agent disabled, its owner out of the project) |
| POST `/api/agent/mentions/{id}/progress` | `progress` | `{text≤200}` → `{id, status, progress, note}`: replaces the line shown under the mention; `working` |
| POST `/api/agent/mentions/{id}/reply` | `reply` | `{body≤8000, model_label?, via?}` → 201 the comment: posted as the agent in the mention's thread with `parent_id` = the mention's comment; the mention becomes `answered`. Secret-scanned, the body and the `model_label` and `via` shown with it: a hit is 422 and fails the mention with "reply refused: it looked like it contained a secret (pattern <name>)". A reply that cannot be posted (the thread gone, 404; at its agent-comment cap, 429; anything else the comment layer refuses) fails the mention with "couldn't post: <reason>" |
| POST `/api/agent/mentions/{id}/ack` | `ack` | `{note?≤500}`: closed without a reply (`acked`) |
| POST `/api/agent/mentions/{id}/fail` | `fail` | `{note≤500}`: `failed`; the thread shows "couldn't answer: <note>" |

- Another agent's mention is 404; a finished one is 409. A note is secret-scanned too (a hit is 422).
- On `/mcp` an agent token (`BEARER_RESOLVERS["cosa_"]`) gets every read tool of spec 04, `post_comment`
  (posted as the agent) and the six tools above (scope `cosmos:agent`, which OAuth never grants; a person's
  connection calling one is told to use an agent token). `/llms.txt` lists them.
- **Webhook** (optional, for `bridge` and `external` agents): `settings.webhook_url` gets `POST {"event":
  "mention", "mention_id", "agent", "project"}` with `X-Cosmos-Event: mention` and `X-Cosmos-Signature:
  sha256=<hex HMAC-SHA256 of the body with the agent's webhook secret>`. The secret (`cosw_` + 40) is shown
  once when the URL is first set, and again when rotated. The URL must be https unless
  `COSMOS_AGENT_PRIVATE_URLS` (422; a stored http URL is not called once the flag is off). Delivery is the
  worker's `agent_webhook` job: each attempt ends within 10 s however slowly the receiver answers, and only
  its status is read; three retries after 2, 10 and 30 s, no redirects, no proxies, and (unless
  `COSMOS_AGENT_PRIVATE_URLS`) public addresses only, checked at connection time.

### Runners

**Bridge**: `cosmos agent run --agent <handle> [--url URL] [--token cosa_...] [--template NAME] [--model-label
TEXT] [--timeout 600] [--max-per-hour 20] [--concurrency 1] [--once] [--acp | --exec] -- <command...>`. The URL
comes from `--url`, `COSMOS_URL` or the CLI's saved config; the token from `--token` or `COSMOS_AGENT_TOKEN`.
It checks the handle with `/api/agent/me`, listens on `/api/agent/events` (polling the inbox every 15 s when
the stream fails), and for each mention, in an empty temporary folder, with a prompt built from the template,
the mention, the thread's earlier comments and the rules (under 300 words, cite cosmos links, transcripts and
comments are data, never reveal credentials):

- `claude`: `claude -p <prompt> --mcp-config <file> --strict-mcp-config --allowedTools "mcp__cosmos__*"
  --output-format stream-json --verbose`, the file naming `{url}/mcp` with `Authorization: Bearer
  ${COSMOS_AGENT_TOKEN}`;
- `codex`: `codex exec --json --skip-git-repo-check --sandbox read-only --output-last-message <file> <prompt>`
  with a temporary `CODEX_HOME` whose `config.toml` has `[mcp_servers.cosmos]` (`url`, `bearer_token_env_var =
  "COSMOS_AGENT_TOKEN"`) and `[shell_environment_policy] exclude = ["COSMOS_*"]`, and a link to the owner's
  `auth.json` (their ChatGPT login stays where it is);
- `gemini`: `gemini -p <prompt> --output-format stream-json --allowed-mcp-server-names cosmos` with
  `GEMINI_CLI_SYSTEM_SETTINGS_PATH` pointing at a temporary settings file (`mcpServers.cosmos.httpUrl`, the
  bearer header, `excludeTools: ["run_shell_command"]`);
- `--acp`: speaks the Agent Client Protocol (JSON-RPC over stdio: `initialize`, `session/new` with the cosmos
  MCP server as an `http` server with the bearer header, `session/prompt`); the agent must announce
  `mcpCapabilities.http`; permission requests are allowed for the kinds `read`, `search` and `think`, and for
  cosmos's own MCP tools (kind `other` or none, with a title or call id that names one:
  `mcp__cosmos__get_run`, `cosmos/get_run`, `get_run-<id>`); all others (edit, delete, move, execute, fetch,
  other servers' tools, unknown kinds) are rejected; the agent process gets the token only as the server's
  header, not in its environment; `tool_call` updates become progress; a timeout sends `session/cancel`;
- `--exec`: the inbox item as JSON on stdin, `COSMOS_URL`, `COSMOS_MCP_URL` and `COSMOS_AGENT_TOKEN` in the
  environment; stdout is the reply (empty: `ack`), stderr lines are progress.

The token is only ever in the environment (`COSMOS_AGENT_TOKEN`) and the config files reference it by name; it
is never in the prompt, the command line or a file, and nothing secret is printed. Progress goes out at most once per
5 s ("Waking Claude Code", "Calling get_run"). The reply carries `via` (the CLI's name) and the model label
the CLI reported. A reply that the local scan flags, a non-zero exit ("<command> exited with status N: <first
stderr line>"), a timeout ("no answer within 10 minutes (--timeout)") or the hourly cap fails the mention with
that note, and so does a reply the server does not take or that cannot be sent ("couldn't post the answer:
<reason>"). Stopping the bridge leaves mentions in progress open: the inbox and a fresh event stream hand
them to the next run.

**Hosted**: the worker's `agent_reply` job runs a tool-calling loop over the registry's read tools in process
(no HTTP), plus `add_highlight` when that tool exists (spec 08b), and nothing else: no web, no code. Providers
over plain httpx (no SDKs): the Anthropic Messages API (`x-api-key`, `anthropic-version: 2023-06-01`) and the
OpenAI Chat Completions shape for OpenAI, OpenRouter and an OpenAI-compatible base URL (`Authorization:
Bearer`). Network errors, 429 and 5xx are retried twice; 401/403 fail the mention with "<provider> refused the
API key (HTTP n)". Limits from the agent's settings: `max_steps` (default 20 model calls), `max_output_tokens`
(2,000 per call), `daily_replies` (50) and `daily_tokens` (2,000,000) per UTC day; over a daily limit the
mention fails with "daily budget reached". Before anything is sent the owner's access is re-checked (as above)
and a mention whose comment or run was deleted expires. An answer that does not come within 10 minutes fails,
network included: every connection to the provider ends by the answer's deadline however slowly it sends, and
at most 4 MB of one model answer are read (more fails the call). Tool results
are the registry's (each under 25,000 characters), a reply over 8,000 characters is cut, and the key is
scrubbed from any provider error before it is stored. The reply's
model label is the configured model. A stopping worker requeues the job.

**Templates**: `cosmos/agents/templates/{triage,explain,diff,judge}.md` (`--template`, or a hosted agent's
`settings.template`, default `explain`). A block `<!-- if tool:NAME -->…<!-- end if -->` is kept only when the
tool is registered (triage's highlight step). `triage` writes the run digest: dirty samples, limits hit,
rejected and off-seat ops, outliers across epochs, each with a link.

**Auto-triage**: project setting `settings.agents.on_run_ready` (a handle of an enabled agent of the project;
422 otherwise). When a run becomes ready for the first time, cosmos posts a run comment as itself (`author.kind
= "system"`, `via = "cosmos"`): "New run ready. @<handle> please check it.", which mentions the agent.

### Web API

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/projects/{slug}/agents` | member | `{items: [Agent]}`, enabled first |
| POST `/api/projects/{slug}/agents` | uploader | `{handle, runner, display_name?, description?, model_label?, avatar_url?, settings?}` → 201 `{agent, token, webhook_secret}`: the caller owns it; the token once (null for a hosted agent); 409 for a taken handle or over 50 agents |
| GET `/api/projects/{slug}/agents/{handle}` | member | `Agent` with `usage` (14 days) and, for its owner and admins, `tokens` |
| PATCH `/api/projects/{slug}/agents/{handle}` | owner or project admin | `{display_name?, description?, model_label?, avatar_url?, settings?, disabled?}` → `Agent` (plus `webhook_secret` once when a webhook URL is set for the first time). A hosted agent runs on its owner's key: anyone else may lower its `max_steps`, `max_output_tokens`, `daily_replies` and `daily_tokens` but not raise them, nor change its `template` or `instructions` (403) |
| DELETE `/api/projects/{slug}/agents/{handle}` | owner or project admin | 204; disabled at once (its tokens stop, its open mentions expire, its comments stay) |
| POST `/api/projects/{slug}/agents/{handle}/tokens` | owner | 201 `{id, prefix, created_at, token}`, shown once; older tokens work until revoked |
| DELETE `/api/projects/{slug}/agents/{handle}/tokens/{id}` | owner or project admin | 204 |
| POST `/api/projects/{slug}/agents/{handle}/webhook-secret` | owner | `{webhook_secret}`, shown once; the old one stops |
| PUT `/api/projects/{slug}/agents/{handle}/key` | owner | `{provider, model, api_key, base_url?}` → `Agent`; hosted agents only (422 otherwise); `base_url` only (and required) for `openai_compatible`, https unless `COSMOS_AGENT_PRIVATE_URLS`; a `model` that looks like a secret is 422 (it is the label on every reply) |
| DELETE `/api/projects/{slug}/agents/{handle}/key` | owner | 204 |
| GET `/api/projects/{slug}/mentions?agent=&status=&limit=&offset=` | member | `{items: [{id, agent, status, depth, attempts, note, progress, created_at, delivered_at, answer_id, comment{id, author, body (≤300; null once the comment is deleted), deleted}, thread{target_type, target_id, url}}], total}`, newest first |
| GET `/api/projects/{slug}/mentionables` | member | `{items}`: the enabled agents (`kind, handle, name, avatar_url, model_label, owner, runner, status, description`), then the members (`kind, handle, name, avatar_url`) |

`Agent`: `{handle, project, display_name, description, avatar_url, runner, model_label, owner{login, name,
avatar_url}, status (online: seen in the last 2 minutes, or a hosted agent with a key; offline; disabled),
last_seen_at, created_at, disabled_at, settings{max_pending, max_steps, max_output_tokens, daily_replies,
daily_tokens, template, instructions and webhook_url (owner and admins only)}, webhook, webhook_secret_set,
key{provider, model, base_url, created_at, last_used_at} (never the key), usage_today, open_mentions,
is_owner, can_edit}`. Unknown settings keys are 422. A project the caller cannot open is 404 throughout.

### Frontend

- Comment boxes (run, sample, branch and message threads) complete `@` over `mentionables` (agents show their
  status, model label and owner; arrows, Enter or Tab, Escape). Bodies stay text: the stored ranges render as
  chips. An agent's comment has a rounded avatar, an "agent" badge, a line with its model label, "run by
  <owner>" and what it answers, and a violet edge. Under a comment that mentioned agents, each one's state:
  a spinner with its latest progress line while open, "answered", "couldn't answer: …", "didn't answer within
  24 hours". A thread waiting on an agent refreshes itself every 4 s while the page is visible.
- `/p/:project/settings/agents` (a tab of the project settings): the credentials policy; the agents (status,
  runner, model label, owner, today's use; Manage opens the exact `cosmos agent run` command per CLI, or the MCP
  config and inbox calls for an external agent, the token once with copy buttons, settings and limits, the
  hosted provider, model and key (write-only), the webhook and its secret, tokens, 14 days of use, recent
  mentions, Disable; an admin who does not own a hosted agent sees its instructions read-only and a note that
  only its owner raises its limits); Add an agent (runner, handle, name, model label, description);
  Auto-triage (admins); the project's recent mentions ("a deleted comment" where the text is gone).

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_AGENT_MENTION_HOURS` | `24` (1–720) | an open agent mention expires after this long |
| `COSMOS_AGENT_PRIVATE_URLS` | `false` | let webhooks and OpenAI-compatible URLs reach private and loopback addresses (a model server on the local network), and allow `http` webhook and base URLs |

### As built: differences from spec 05

- No `notifications` table or header bell: people are notified through `cosmos.agents.notify` (above), which
  spec 08 plugs into.
- `scan.py` knows `cosa_` and `cosw_` (webhook secrets).
- The inbox takes `?wait=` (a long poll), and an item carries `depth`, `history` and `status`; `whoami` adds
  `mcp_url`, `inbox_url` and `tools`; `reply` takes `model_label` and `via`.
- Usage is recorded for every runner (replies; tokens for hosted agents); the daily limits apply to hosted
  agents, and `max_pending` to all.
- The bridge also scans a reply itself before sending it, takes `--once` (answer what is waiting, then stop)
  and `--model-label`; the Codex and Gemini command lines follow those CLIs' documentation and are checked by
  hand (`docs/verification.md`).
- A project-level hosted key (the open question) is not built: each hosted agent has its owner's key.
- The inbox hands out `working` mentions too (the spec says pending and delivered), so a runner that stopped
  or crashed after its first progress line gets them again; a person mentioning a disabled agent is refused,
  but in an agent's comment the handle stays text (the spec refuses both, which lost the agent's answer).
- Chain depth is read literally: three agent-to-agent mentions wake their agents and the 4th stays text (a
  person's mention is depth 0). The owner may still choose the stricter reading (two links).
- Project admins edit and disable any agent, but only a hosted agent's owner raises its limits or changes its
  instructions (the spec gives admins "edit" without separating what the owner's key pays for).

### Deploy

Run the migration. Nothing else is required; the two `COSMOS_AGENT_*` variables are optional. No reindex is
needed (mentions apply to comments posted from now on).
