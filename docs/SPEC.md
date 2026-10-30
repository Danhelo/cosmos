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
  task_args, eval_set_id, run_id}` (`task_args` over 4 KB becomes `{truncated: true}`; `model_roles`, like
  `models.roles`, maps each role to its model, or to the list of models of a role bound to several);
  `agent_messages` (`ParsedMessage` with `kind = "agent"` and `agent`); `panels [{adapter, key, title,
  data}]` (a panel whose JSON is over 256 KB keeps `{truncated: true, bytes, start}` with a warning);
  `metrics {dotted name: float}`; `limit {type, limit, used, reason}` when an Inspect limit stopped the
  sample (`used` from the sample's usage for token, message, turn, time, working and cost limits, else
  null); `store_keys` (the store's keys, not values). `agents` entries are `{name, role, model, status?,
  is_answer?, source}` from any adapter.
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
`cosmos reindex`; until then their samples have the defaults and the UI treats them as before. The reindex
also reads the samples of an eval that binds a model role to several models, which v1 (and wave 1 before
this was fixed) dropped with a warning each.

## v2: Researcher experience: highlights, notifications, saved searches

Built from parts 8.3, 8.7 and 8.8 of [`specs/08-researcher-ux.md`](specs/08-researcher-ux.md); migration
`0013_researcher_ux`. Every endpoint below goes through the project access layer: a highlight, notification or
saved search of a project the caller cannot open is a 404 (by id too), and a token bound to a project sees
only that project's.

### Database (`0013_researcher_ux`)

- `highlights(id, project_id → projects cascade, run_id → runs cascade, sample_id → samples cascade,
  branch_key, seq_from, seq_to, message_kind message_kind default 'chat', agent null, quote text default ''
  (≤2000), quote_start null, quote_end null, tags text[] default '{}', note text default '' (≤4000), author_id
  → users set null, author_agent_id null, via null, confirmed_by → users set null, created_at, updated_at,
  deleted_at null)`; indexes on `project_id`, `run_id`, `(sample_id, branch_key)` and a GIN index on `tags`.
  `message_kind` and `agent` say which view of the transcript the messages are in (an agent's own
  conversation for `agent`); `via` names the MCP client that proposed it. `author_agent_id` has no foreign key
  yet: the `agents` table arrives with spec 05, which adds it.
- `project_tags(project_id → projects cascade, tag, color default 'gray', description default '')`, primary
  key `(project_id, tag)`: the project's tag vocabulary. Colours are names (`gray blue green amber red violet
  teal pink`); the web app maps each to a light and a dark colour.
- `notifications(id bigint, user_id → users cascade, project_id → projects cascade null, kind
  notification_kind, payload jsonb default '{}', url text default '', created_at, read_at null, emailed_at
  null)`, indexes on `project_id` and `(user_id, created_at)`. `notification_kind` = `mention reply run_ready
  regression feedback_status highlight_confirmed saved_search` (spec 08 plus `saved_search`, which 8.8 sends).
  `emailed_at` marks what an email already carried.
- `notification_prefs(user_id → users cascade, kind notification_kind, channel notification_channel
  web|email, enabled)`, primary key `(user_id, kind, channel)`. A missing row means the default: every kind on
  the web; by email `mention`, `reply`, `regression`, `feedback_status` and `saved_search`, not `run_ready` or
  `highlight_confirmed`.
- `users.email text null`: where notification emails go. Login fills it from the GitHub account's public email
  when it is empty; the user can change or clear it, which sets `users.email_chosen bool default false`, after
  which logins leave it alone (a cleared address stays cleared).
- `saved_searches(id, project_id → projects cascade, user_id → users cascade, name, query jsonb default '{}',
  notify bool default false, last_run_at null, created_at)`, indexes on `project_id` and `user_id`.
- It revises `0006_ingest_adapters` for now (`TODO(integrator)`: re-chain after the other wave 2 migrations).
  The downgrade drops all of it, the two enums included. Nothing is parsed differently: no reindex.

### Highlights

- A highlight quotes messages `seq_from`..`seq_to` of one branch of a sample (both 0 to 2^31-1, and both
  messages on the branch: a compacted sample's messages are restored from its log first). `quote` is the selected text
  (without one, the start of message `seq_from`, cut at 2000 characters); `quote_start`/`quote_end` are its
  offsets in message `seq_from` when the given offsets hold the quote, else where it first occurs there, else
  null. Tags are lower-cased (`#` dropped), `^[a-z0-9][a-z0-9._:-]{0,39}$`, at most 12, without duplicates; the
  note is at most 4000 characters. A quote, note or tag description matching a secret pattern is a 422 naming
  the pattern, never the match.
- **Who**: any member (viewer included) highlights a sample they can open. The author or a project admin
  edits (tags, note) and deletes (soft) it. A person's highlight is confirmed at once (`confirmed_by` = its
  author). One proposed through an MCP client (`via`) or by an agent (`author_agent_id`) waits:
  `confirmed: false`, shown as "by @<agent>" (or "via <client>") until any member confirms it, which notifies
  its author (`highlight_confirmed`) when that is someone else. The board and the exports list only confirmed
  highlights unless asked (`confirmed=false|any`).
- **Service functions** (`cosmos.highlights`, shared with the MCP tools of spec 04): `create_highlight(db,
  caller, *, sample_id, branch_key, seq_from, seq_to=None, quote=None, quote_start=None, quote_end=None,
  tags=(), note="", via=None, agent_id=None, store=None, max_log_bytes=None) -> Highlight` (`store` restores a
  compacted sample; without it such a sample is a 409), `list_highlights(db, caller, filters:
  HighlightFilters | None, limit=100, offset=0) -> (rows, total)`, `update_highlight`, `delete_highlight`,
  `confirm_highlight`, `facets`, `highlight_json` and `export`. They raise `HTTPException` (404 outside the
  caller's projects, 403, 422) like the API.
- **Export** (the board's filters, at most 5000): `md` has one section per tag (the project's vocabulary
  first, A to Z, then other tags A to Z, then "Untagged"; a highlight with several tags is under each, and with
  `tag=` only that section is written), each highlight a quote block followed by its place, link, author and
  note, ordered by run and place; `csv` has the columns `id, project, run, run_name, scenario, condition, epoch,
  sample_id, branch, seq_from, seq_to, tags (joined by ;), quote, note, author, via, confirmed, created_at,
  url` (a cell a spreadsheet would read as a formula starts with `'`); in `md` every text but the links (quotes,
  notes, places, tag descriptions, the project's name, who proposed it) is escaped with backslashes
  (`highlights.md_text`), so transcript text never becomes HTML, a link, an image or a heading in the
  write-up; `jsonl` is one `Highlight` per line,
  newest first. Downloads are named `highlights-<project slug, or cosmos>.<md|csv|jsonl>`.

### Notifications

- **One entry point**: `cosmos.notifications.notify(db, user_id, project_id, kind, payload, url) ->
  Notification | None` records a notification (flushed; the caller commits) unless the user turned the kind
  off on both channels. `url` is a path in the web app. The caller makes sure the user can open the project;
  listing checks access again, so a notification about a project the user has since lost stays hidden.
- **Sources wired here**: `mention` (`@login` in a new comment, not inside an email address or a path;
  payload `{comment_id, author, target_type, target_id, run_slug, run_name, where, body}`, body cut at 2000
  characters with its lines kept); `reply` (a new comment on a target where you commented before; `excerpt`
  of 280 characters instead of `body`); `run_ready` (a run you uploaded became ready, or failed, for the first
  time: not on a reindex or a retry that succeeds later, and also when the worker's stale-job check fails it
  after its job killed MAX_ATTEMPTS workers; `{run_slug, run_name, status, samples, error}`);
  `highlight_confirmed` (`{highlight_id, confirmed_by, sample_id, where, tags}`); `saved_search`
  (`{search_id, name, run_slug, run_name, hits, mode}`). Never the author of the comment or the confirmation,
  and only people who can open the project. `regression` (spec 06) and `feedback_status` (spec 07) are kinds,
  preferences and email lines already; their senders call `notify` (and `post_webhook` for a regression).
- **Project chat webhook**: `settings.notify_webhook_url` (https, `^https://[^\s/@]+/\S*$`, ≤500), set and
  seen by project admins only (others read `null`). When a run is first ready or failed the worker POSTs
  `{"text": ...}` (`{"content": ...}` to Discord) with `cosmos: run <name> is ready (<n> samples): <url>` or
  `... failed: <url>`; user text is escaped (no `<...>` links, no `@` pings). Best effort, 10 s timeout, no
  redirects, and only when every address the host resolves to is public (no loopback, private or link-local
  addresses); failures are logged without the URL. `cosmos.notifications.run_webhook_text(settings, run,
  health)` adds the health when spec 06 passes it.
- **Email** (optional, `COSMOS_SMTP_URL` and `COSMOS_MAIL_FROM`): the worker runs `send_due_mail` every minute.
  Unread mentions from the last hour go out at once, one email per user per pass; everything else the user
  wants by email (mentions older than an hour included) waits for one digest a day, sent after
  `COSMOS_MAIL_DIGEST_HOUR` (UTC) with what arrived before that hour. Only unread notifications of the last 7
  days, only projects the user can still open, only users with an address; a failed send is retried on the
  next pass. A membership that comes from a linked GitHub repo counts only while its access check is younger
  than `COSMOS_ACCESS_CHECK_MINUTES`: an older one is checked again with the user's stored GitHub token, as
  their next request would, and while it cannot be (no token, refused, GitHub down) that project's emails wait.
  Each user's emails are sent and marked in a transaction of their own (their notifications locked, so a second
  worker skips them): an error with one user's mail neither stops nor repeats anyone else's. The subject is
  one line (line breaks and control characters in a run or scenario name become spaces). Plain text with links to each page, `/inbox` and `/settings/notifications`; no transcript text,
  only the comment that mentions you. `smtps://` is implicit TLS (default port 465), `smtp://` uses STARTTLS
  when the server offers it (default 587) and refuses to send a password without it; the password is never
  logged.

### HTTP API

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/highlights` | member | `?project=&run=&sample=&branch=&tag=&author=<login>&scenario=&condition=&q=&confirmed=true\|false\|any (true)&facets=1&limit=100(≤500)&offset=0` | `{items:[Highlight], total, facets?}`, newest first; `facets` = `{tags:{tag: n}, runs:[{slug, name, count}], scenarios:{name: n}, authors:{login: n}, unconfirmed}` over the project scope and the `confirmed` filter only |
| POST `/api/highlights` | member | `{sample_id, branch_key, seq_from, seq_to?, quote?, quote_start?, quote_end?, tags?, note?}` | 201 `Highlight`; 404 for a sample outside the caller's projects or an unknown branch; 422 for a message not on the branch (a compacted sample is restored first), `seq_to < seq_from`, a seq over 2^31-1, a bad tag, a long quote or note, or a secret; 409 for a compacted sample whose log cannot be read |
| PATCH `/api/highlights/{id}` | author or project admin | `{tags?, note?}` | `Highlight`; 403 for others |
| DELETE `/api/highlights/{id}` | author or project admin | | 204 (soft delete) |
| POST `/api/highlights/{id}/confirm` | member | | `Highlight` with `confirmed: true`; confirming again changes nothing |
| GET `/api/highlights/export` | member | the list's filters + `format=md\|csv\|jsonl` (md) | the file as an attachment |
| GET `/api/projects/{slug}/tags` | member | | `{items:[ProjectTag], colors:[name]}`: the vocabulary A to Z, then the other tags highlights use (`defined: false`, `gray`) |
| PUT `/api/projects/{slug}/tags` | uploader | `{items:[{tag, color=gray, description≤300}] (≤100)}` | the same shape; replaces the vocabulary (highlights keep their tags); 422 for a bad tag, a duplicate, an unknown colour or a secret |
| GET `/api/notifications` | any user | `?unread=1&kind=&limit=30(≤200)&offset=0` | `{items:[Notification], total, unread}`; only kinds the user wants on the web, about projects they can open now (and none, for a bound token: only its project) |
| POST `/api/notifications/read` | any user | `{ids:[id]}` (≤500) or `{all: true}` | `{unread}`; 400 with neither; ids that are not the caller's (or not visible: another project, or a kind kept off the web, whose email must still go out) are ignored, and `all` marks only the visible ones |
| GET `/api/notifications/prefs` | any user | | `NotificationPrefs` |
| PUT `/api/notifications/prefs` | any user, not a bound token (403) | `{email?: "" clears, items?:[{kind, web?, email?}]}` | `NotificationPrefs`; what is left out stays; 422 for an address that is not one |
| GET `/api/saved-searches` | any user | `?project=` | `{items:[SavedSearch]}`: the caller's own, by name |
| POST `/api/saved-searches` | member | `{project, name≤100, query: SearchQuery, notify=false}` | 201 `SavedSearch`; 409 for a name the caller already uses in the project (case-insensitive) or a 51st search there; 422 for an empty query |
| PATCH `/api/saved-searches/{id}` | its owner | `{name?, query?, notify?}` | `SavedSearch` (not in spec 08: turns `notify` on and off) |
| DELETE `/api/saved-searches/{id}` | its owner | | 204; another user's search is a 404 |

Shapes: `Highlight {id, project, run_slug, run_name, sample_id, scenario, condition, epoch, branch_key,
seq_from, seq_to, kind, agent, quote, quote_start, quote_end, tags, note, author:{kind: user|agent, login,
avatar_url}, via, confirmed, confirmed_by (login or null), created_at, updated_at, url}` (`url` =
`{PUBLIC_URL}/samples/<id>?branch=&kind=[&agent=]#msg-<seq_from>`; a deleted author reads "deleted user", an
agent without a handle `agent-<id>`); `ProjectTag {tag, color, description, count (confirmed highlights),
defined}`; `Notification {id, kind, project (slug or null), payload, url, created_at, read_at}`;
`NotificationPrefs {email, email_available (false without COSMOS_SMTP_URL and COSMOS_MAIL_FROM),
items:[{kind, web, email}]}`; `SearchQuery {mode: messages|events, q, run?, scenario?, condition?, author?:
agent|auditor-as|auditor, agent?, kind?: chat|channel, op?, outcome?, actor?, off_seat?}` (a message search
needs `q`; an event search `q`, `op`, `outcome` or `actor`); `SavedSearch {id, project, name, query (the
fields set), notify, last_run_at, created_at, url}` (`url` = the search page with the query).

Changed:

- `GET /api/search` adds `scenario`, `condition`, `author=agent|auditor-as|auditor` (the agents' own words:
  `agent:<id>`, and `assistant` for a model's reply in a log without agents; the auditor writing as an agent;
  the auditor), `agent` (who wrote or posted it) and `kind=chat|channel`.
- `GET /api/interventions` adds `q`: words in an op's reason, payload, original or replacement.
- `POST /api/comments` notifies the people a comment mentions and those who wrote in its thread.
- `ProjectDetail.settings` adds `notify_webhook_url` (null for anyone but a project admin);
  `PATCH /api/projects/{slug}` takes it (`null` removes it; anything but an https URL without a user name is
  a 422).
- **Saved search notifications**: when a run first becomes ready, the worker runs each of the project's saved
  searches with `notify` (skipping one fixed to another run) against that run and sends its owner, if they
  can still open the project, a `saved_search` notification with the hit count when there are hits; its link
  opens the search narrowed to the run. `last_run_at` records the check.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_SMTP_URL` | `` | optional: `smtps://user:password@host:465` (TLS) or `smtp://user:password@host:587` (STARTTLS) for notification emails; the password is never logged |
| `COSMOS_MAIL_FROM` | `` | the From address, e.g. `cosmos <cosmos@example.org>`; without it or `SMTP_URL` there is no email and the settings page hides the email column |
| `COSMOS_MAIL_DIGEST_HOUR` | `7` | the hour (UTC, 0 to 23) after which each day's digest email goes out |

### Frontend routes

- **Transcript** (`/samples/:id`): selecting text inside one message, or across several, shows a floating
  "Highlight" button above the selection (below it on touch screens); the `h` key does the same: spec 08a's
  key handler dispatches the window event `cosmos:highlight` (`HIGHLIGHT_EVENT` in its `lib/keys.ts`) with
  `{sampleId, branch, kind, agent, seqFrom, seqTo, quote}`, and the transcript highlights the selection, or
  without one the message(s) `seqFrom`..`seqTo` of this sample and branch. Each message card also has a
  highlight button (the selection inside it, else the whole message). Both open the Highlight dialog: the
  quote, tags (typed with suggestions from the vocabulary and the tags in use) and a note; Ctrl/Cmd+Enter
  saves, with a tag still being typed in the tag box (one that is not a tag stops the save and says why). A
  highlighted message shows its quotes marked in the tag's colour and a margin mark: a bar on its edge with
  one segment per tag colour of its highlights (each one's first tag, gray untagged; at most four), top to
  bottom in the order the text marks them. The side column's **Highlights** block lists the
  sample's highlights (proposals marked, with Confirm) and links to the board.
- `/p/:project/highlights` (also `/highlights`, which opens the current project's): the **board**. A side
  panel filters by status (on the board, waiting for confirmation, both), tag, run, scenario and author with
  counts; a search box filters the quote and note; cards are grouped by tag (the vocabulary first), by run, or
  not at all (newest first). A card shows the quote, tags, note, author, place and a link to the exact
  message, with Edit and Delete for its author or an admin and Confirm on proposals. "Export" downloads
  Markdown, CSV or JSON lines with the filters applied. Filters, grouping and the page live in the URL.
- **Project settings**: a **Tags** tab (uploaders and admins edit: tag, colour swatch, description; tags in use
  but not defined can be added with one click) and, for admins, "Chat notifications" (the webhook URL) on the
  General tab.
- **Header**: a bell with the unread count (polled every minute, on focus and when the menu opens; "9+" over
  nine) and a drop-down of the latest eight with "Mark all read", the inbox and the settings. Opening a
  notification marks it read and goes to its page. The user menu adds Inbox and Notification settings.
- `/inbox`: every notification by day, all or unread, filtered by kind, paged by 50, with "Mark all read".
- `/settings/notifications`: the email address and, per kind, a web and an email switch (the email column
  only when `email_available`).
- `/p/:project/search`: a Messages / Interventions switch. Messages: the words plus run, scenario, condition,
  author, agent and kind filters. Interventions: words plus op, outcome, actor and off-seat, listed with the
  audit table of `/interventions`. "Save search" names the current query (optionally "Notify me about new
  runs"); the saved searches are chips above the results (open, toggle notify, delete). Everything is in the
  URL (`?mode=events&op=...`).

### Seams for the other wave 2 specs

- Spec 04 (MCP): `add_highlight` calls `create_highlight(..., via=<client name>)` (or `agent_id=` for an
  agent's own token, and `store=`, `max_log_bytes=` so a compacted sample is restored rather than a 409) with
  scope `cosmos:comment`; `list_highlights` calls `list_highlights` and `highlight_json`.
- Spec 08a (reading tools): a comment on a range (`target_type` `range`, `<sample>:<branch>:<from>-<to>`)
  notifies like a message comment: `where` is `<cell> · <branch> #<from>–<to>` and the link
  `...#msg-<from>-<to>` (`links.message_path(..., seq_to=)`); any target shape `comment_place` does not know
  names its branch, sample or run instead of failing the comment. The transcript's `h` listener uses 08a's
  event name and detail; the integrator imports `HIGHLIGHT_EVENT` and `HighlightRequest` from 08a's
  `lib/keys.ts` in `pages/sample/Highlights.tsx` (`TODO(integrator)`).
- Spec 05 (agents): `highlights.agent_handles(db, ids)` returns `{}` until the `agents` table exists; it should
  read `agents.handle` there, and add the foreign key on `highlights.author_agent_id`. Mentions of an agent
  (`@triage`) extend `notifications.comment_posted`.
- Spec 06 (health): a regression calls `notify(db, uploader_id, project_id, "regression", {run_slug,
  run_name, summary}, run_path(slug))` and `post_webhook(project, run_webhook_text(settings, run, health))`.
- Spec 07 (feedback): a status change calls `notify(db, user_id, project_id or None, "feedback_status",
  {status, title}, <feedback page>)`.

Deploy: run the migration; nothing needs a reindex. Email is optional (`COSMOS_SMTP_URL` and
`COSMOS_MAIL_FROM`; without them the email preferences are hidden and nothing is sent).
