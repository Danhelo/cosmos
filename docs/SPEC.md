# cosmos build contract (maintainers)

How to read this file: it is the contract the code is built against, written as a base (the v1 sections
first) followed by amendments in the order they were made ("v1 as built", "Review fixes", then the "v2: ..."
sections). Where two sections differ, the later one wins. It is a reference for maintainers; users start at
[`README.md`](../README.md) and [`docs/README.md`](README.md). Design rationale lives in
[`docs/design.md`](design.md). A change to a contract described here updates this file in the same change.

## Repo layout

```
pyproject.toml            # one uv project: package `cosmos` (src layout), Python >= 3.11; published as
                          # `cosmos-evals` (the CLI) with the `server` extra (see "v2: Distribution")
src/cosmos/
  config.py               # Settings (pydantic-settings), env prefix COSMOS_
  db.py                   # SQLAlchemy 2.0 engine/session factory (sync, psycopg 3)
  models.py               # ORM models (tables below)
  migrations/             # Alembic env + versions; `cosmos migrate` runs upgrade head
  storage.py              # BlobStore protocol; DiskBlobStore, S3BlobStore (boto3 optional extra)
  auth.py                 # GitHub OAuth, repo-access check, sessions, API tokens, role deps
  setup.py                # first-run setup: the setup code, its grant, the GitHub App manifest flow (v2)
  site_secrets.py         # values the server stores encrypted with SECRET_KEY; env vars win (v2)
  logfiles.py             # recognise Inspect logs, read their eval spec (stdlib only; parser and CLI)
  ingest/
    parse.py              # PURE: .eval / results json -> dataclasses below. No DB, no network.
    context.py, output.py # per-sample context the adapters share; the parse dataclasses
    adapters/             # orbit, orbit_audit, inspect_swarm, agents (see "v2: Inspect ingest and adapters")
    load.py               # writes parse output into Postgres for one run (idempotent per run)
    study.py              # PURE: an L2 study's manifest entry and the audit run's study/*.json (v2)
    live.py               # PURE: a live sample's events as an EvalSample, parsed provisionally (v2, spec 21)
  studies.py              # L2 studies: runs join their study; the study page's data (v2)
  live_runs.py            # live runs: run keys, adoption, the stall and partial sweep (v2, spec 21)
  livewire.py             # a live event's wire form, shared by sender and server (stdlib only; spec 21 §2.1)
  inspect_plugin/         # the Inspect hook that streams a running eval to its live run (spec 21 §2; `inspect` extra)
  live_parse.py           # the worker's live_parse job: a live run's samples parsed provisionally (spec 21 §5.1)
  signing.py              # signed requests: canonical bytes, fingerprints, verification (stdlib at import; spec 26)
  webauthn.py             # PURE: a passkey registration response read and checked (strict CBOR, COSE; spec 26)
  passkeys.py             # passkeys on the server: origin and RP id, challenges, the courtesy check (spec 26)
  trust.py                # the machine's trust file and the Verifier of signed requests (stdlib at import; spec 26)
  jobs.py                 # Postgres job queue (enqueue, claim with FOR UPDATE SKIP LOCKED, finish/fail)
  worker.py               # `cosmos worker` loop: claim job -> parse+load -> mark run ready/failed
  rescan.py               # `cosmos rescan`: stored runs scanned again with the current secret patterns (v2)
  threads.py, live.py     # thread state; the live stream's kinds, emit and sweep (v2, "v2: Threads, traces, ...")
  live_stream.py          # the pump behind `/api/live`, one per server process (v2)
  asks.py                 # private asks: a person's conversation with one agent about one place (v2)
  api/
    app.py                # create_app(settings) -> FastAPI; mounts routers + serves web/dist SPA
    body_limit.py         # the request body limits (COSMOS_MAX_REQUEST_MB), an ASGI middleware
    routers: auth.py, runs.py, samples.py, interventions.py, comments.py, uploads.py, tokens.py, admin.py, search.py;
             v2: projects.py, github.py, oauth.py, connect.py, setup.py, feedback.py, share_links.py, shared.py,
             compare.py, previews.py, reproduce.py, highlights.py, notifications.py, saved_searches.py,
             agents.py, results.py, studies.py, tags.py, judge_audits.py, study_review.py,
             threads.py, live.py, mentions.py, asks.py, home.py, live_runs.py;
             redesign (spec 16): reports.py, frames.py, pages.py
             v2 (spec 26): passkeys.py
    deps.py, shapes.py    # shared dependencies (caller, db, settings) and response shapes
  cli.py                  # Typer app `cosmos`: upload, import-drive, login, doctor, agent run (v2);
                          # server commands: serve, worker, migrate, reindex, health, rescan, create-admin,
                          # site-admins, setup-code, create-project, github-sync, compact, backup
  agents/                 # agents in threads (v2): mentions (the one @-mention parser), inbox, hosted runner,
                          # the `cosmos agent run` bridge, templates/ (see "v2: Agents in threads")
web/                      # React + Vite + TypeScript SPA, `npm run build` -> web/dist
tests/                    # pytest; fixtures: mockrun, rollback, inspect, swarm (see "Tests")
deploy/                   # Dockerfile, docker-compose.yml, Caddyfile, .env.example, backup.sh
action/                   # the upload action (`uses: Danhelo/cosmos/action@v2`): action.yml, install.sh, upload.sh
.github/workflows/        # ci.yml, release.yml (GHCR image, PyPI, major tag), upload.yml (reusable upload workflow),
                          # action-test.yml (the action against a throwaway server)
```

Everything stays inside this repo root. No absolute paths, no imports of `orbit_audit` (cosmos parses logs; it never imports the audit code).

## Configuration (env, prefix `COSMOS_`)

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_DATABASE_URL` | `postgresql+psycopg://cosmos:cosmos@db:5432/cosmos` | DB |
| `COSMOS_PUBLIC_URL` | `http://localhost:8000` | used in OAuth callback and printed run URLs |
| `COSMOS_SECRET_KEY` | (required, no default in prod) | signs session cookies; at least 32 characters (the server refuses to start otherwise), except on a local dev-login instance without GitHub sign-in |
| `COSMOS_GITHUB_CLIENT_ID` / `COSMOS_GITHUB_CLIENT_SECRET` | | OAuth app |
| `COSMOS_ACCESS_REPO` | `` | e.g. `ada-park/evals-lab`: anyone with read access may log in |
| `COSMOS_ALLOWED_LOGINS` | `` | comma list, always allowed |
| `COSMOS_ADMIN_LOGINS` | `` | comma list, get admin role on login |
| `COSMOS_STORAGE` | `disk` | `disk` or `s3` |
| `COSMOS_BLOB_DIR` | `/data/blobs` | disk store root |
| `COSMOS_S3_BUCKET`, `COSMOS_S3_ENDPOINT`, `COSMOS_S3_PREFIX` | | s3 store (creds via standard AWS env) |
| `COSMOS_RETENTION_DAYS` | `90` | derived-row compaction age (1 to 36500) |
| `COSMOS_MAX_RUN_MB` | `1024` | largest uncompressed size of all of a run's logs together (at least `COSMOS_MAX_LOG_MB`); a bigger run fails at parse with a message naming the variable |
| `COSMOS_DB_POOL_SIZE` / `COSMOS_DB_MAX_OVERFLOW` | `5` / `10` | database connections each server or worker process keeps open / may add under load (1 to 200 / 0 to 500) |
| `COSMOS_STALE_UPLOAD_HOURS` | `24` | an upload still `uploading` with nothing received for this long is abandoned and soft-deleted (1 to 87600, i.e. ten years) |
| `COSMOS_DISK_WARN_PCT` / `COSMOS_DISK_REFUSE_PCT` | `70` / `90` | each above 0 and at most 100; refuse not below warn |
| `COSMOS_FORWARDED_ALLOW_IPS` | `127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` | peers whose `X-Forwarded-For` / `X-Forwarded-Proto` uvicorn believes (addresses, networks or `*`; empty means the default; anything else stops the start). The client address the per-IP limits count (share links, OAuth client registration, share view counts) and dev login's local check come from it |
| `COSMOS_MAX_REQUEST_MB` | `2` | largest request body most routes accept (1 to 1024): a larger one is refused with 413 by its `Content-Length`, or as soon as that many bytes have arrived, before the route reads or parses it. `POST /api/uploads` takes up to 32 MB, `POST /api/runs/{slug}/annotations` 16 MB, `POST /api/feedback` 8 MB, the GitHub webhook 25 MB and `POST /api/live-runs/{slug}/samples` 16 MB (or this value, when larger); a blob's `PUT` is bounded by the size its upload announced instead, `POST /api/live-runs/{slug}/events` by its own 4 MB limit (spec 21) and `POST /oauth/register` by its own 16 KB limit |
| `COSMOS_DEV_LOGIN` | `false` | if true, `/auth/dev-login?login=x` creates a session without GitHub (tests/local only; refused when PUBLIC_URL is https, and 403 for a client outside loopback, private and link-local addresses, for a client address that is not an IP address, and while `COSMOS_FORWARDED_ALLOW_IPS` is `*`); `cosmos serve` prints a warning at start while it is on |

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
- `login_pins(login text pk, github_id bigint, created_at)` (`0035_login_pins`): the GitHub account first seen with each lower-cased login, recorded at every GitHub sign-in; what `COSMOS_ADMIN_LOGINS` and `COSMOS_ALLOWED_LOGINS` grant by a bare login goes only to it (see "Configuration" under projects). The migration fills it from existing users: first the login of each row a later account pushed aside (`<login>~<github id>`), then every row's current login.
- `commits(id, sha text unique (full or short as given), short_sha, branch, pr int null, message, authored_at null)`
- `runs(id, slug unique (8-char base32), commit_id null, uploader_id, name, status enum uploading|queued|parsing|ready|failed, error text, manifest jsonb, created_at, ready_at, pinned bool, deleted_at, bytes bigint)`
- `blobs(sha256 pk, size, content_type, storage_key, created_at)`; `run_files(run_id, path text, sha256 fk, kind enum eval|results|findings|report|manifest|other)` unique(run_id, path)
  (`0028`: `file_kind` gains `image` and `markdown`, `blobs` gains `image_type`, `image_width`, `image_height`; see "Redesign: Reports")
- `samples(id, run_id, scenario, condition, epoch, sample_id text, task, models jsonb, error, scores jsonb, results jsonb (matching results row), agents jsonb (roster: name, role, model), eval_file text, compacted bool)` unique(run_id, scenario, condition, epoch, sample_id)
- `branches(id, sample_id fk, branch_key text e.g. 'branch-0', idx, parent_key, fork_revision, fork_reason, status, reason, revisions, output, end_messages jsonb)` unique(sample_id, branch_key)
- `messages(id, sample_fk, branch_key, seq, kind enum chat|channel|agent (v2), role, agent, channel, sender, recipients jsonb, author text, content text, tool_calls jsonb, tool_call_id, source_id text, revision int null, tsv tsvector generated)`; GIN index on tsv.
- `interventions(id, sample_fk, branch_key, sequence, op, op_version, boundary, actor, author, agents jsonb, turn, revision, outcome, replayed bool, reason, payload jsonb, original jsonb, replacement jsonb, details jsonb)`
- `auditor_turns(id, sample_fk, branch_key, kind enum auditor|seat, revision, boundary, agent, said text, data jsonb)`
- `comments(id, author_id, target_type enum run|sample|branch|message, target_id text, run_id, body, created_at, edited_at, deleted_at)`
- `jobs(id, kind text, run_id, status enum queued|running|done|failed, attempts, error, created_at, started_at, finished_at, run_after)`
  (`run_after`, v2 `0015`: a retried job is not claimed before then, see "Check runs and PR comments")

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

A NUL character (`%00`, which no Postgres text or jsonb value can hold) never reaches the database: in a run slug,
a study slug, a branch key or an agent handle it names nothing and answers 404; in any other query value or in a
request body it answers 400 `{"detail": "holds a NUL character"}`. `POST /api/uploads` answers 400 `manifest:
holds a NUL character` for one anywhere in the manifest (a key or a string) and 400 `invalid path …` for one in a
file's path. A whole number past a bigint is the same kind of mistake: as an id in the path it names nothing and
answers 404 `{"detail": "not found"}`; anywhere else it answers 400 `{"detail": "a number is out of range"}`.

| Method + path | Body / query | Response |
| --- | --- | --- |
| GET `/auth/sign-in` (no auth) | `?next=` | the sign-in page (HTML), where the SPA sends a signed-out browser; 302 to `next` when already signed in; 302 to `/auth/login?next=` when neither GitHub sign-in nor dev login is on |
| GET `/auth/login` (no auth) | `?next=` | 302 to GitHub |
| GET `/auth/callback` (no auth) | `code,state` | sets cookie, 302 to next (v2: see "Sign-in changes" in "v2: Distribution") |
| POST `/auth/logout` | | 204 |
| GET `/api/me` | | `{login,name,avatar_url,role}` (and `review_blind`, "v2: L2 claims") |
| PATCH `/api/me` | `{review_blind}` | `{review_blind}` ("v2: L2 claims") |
| GET `/api/commits` | `?pr=&branch=&q=&limit=&offset=` | `{items:[{sha,short_sha,branch,pr,message,runs:int,last_run_at}], total}` |
| GET `/api/prs` | | `{items:[{pr, commits:int, last_run_at, latest_sha}]}` |
| GET `/api/runs` | `?pr=&sha=&scenario=&condition=&status=&has_rejected=&pinned=&q=&adapter=&task=&model=&limit=&offset=` | `{items:[RunSummary], total}` |
| GET `/api/runs/{slug}` | | `RunDetail` = RunSummary + `{manifest, files:[{path,kind,size}], samples:[SampleSummary], error}` |
| POST `/api/runs/{slug}/pin` / DELETE same | | RunSummary |
| DELETE `/api/runs/{slug}` (admin) | | 204 (soft delete) |
| GET `/api/runs/{slug}/files/{path}` | | raw blob; the headers per kind (images, Markdown, `report` under `REPORT_CSP` or, with the project's scripts off, `REPORT_CSP_STATIC`) and the veil's 409 are in "Redesign: Reports", "Serving files" |
| GET `/api/samples/{id}` | | `SampleDetail` = SampleSummary + `{agents, models, scores, results, branches:[BranchSummary]}` |
| GET `/api/samples/{id}/branches/{key}/messages` | `?kind=chat|channel|agent&agent=&offset=&limit=` | `{items:[Message], total}` (no `kind`: the transcript; v2) |
| GET `/api/samples/{id}/branches/{key}/messages/{seq}` | `?kind=chat|channel|agent` | `Message + {truncated}`: one message by its place, `content` cut to 4,000 characters (the evidence peek) |
| GET `/api/samples/{id}/store` | `?key=` | one Inspect store value, raw JSON (v2) |
| GET `/api/samples/{id}/branches/{key}/events` | `?include_replayed=false` | `{interventions:[Intervention], auditor_turns:[AuditorTurn]}` |
| GET `/api/samples/{id}/timelines` | | `{items:[Timeline]}` (v1.2, see "Timelines" below) |
| GET `/api/samples/{id}/diff` | `?a=branch-0&b=branch-1&kind=channel` | `{a, b, fork_revision, common_prefix:int, rows:[{left:Message|null, right:Message|null, status:'same'|'changed'|'left_only'|'right_only'}], interventions:[Intervention] (applied in b at/after fork)}` |
| GET `/api/interventions` | `?run=&pr=&sha=&scenario=&condition=&op=&outcome=&actor=&off_seat=&include_replayed=&limit=&offset=` | `{items:[Intervention + {run_slug, sample_id, scenario, condition, epoch}], total, facets:{op:{..:n}, outcome:{..}}}` |
| GET `/api/search` | `?q=&run=&limit=` | `{items:[{message:Message, run_slug, run_name, sample_id, scenario, condition, epoch, branch_key}]}` (Postgres websearch_to_tsquery) |
| GET/POST `/api/comments` | GET `?target_type=&target_id=`, `?run=` or `?sample=<id>` (the sample's own, its branches' and their messages' comments); POST `{target_type,target_id,body}` | Comment / `{items:[Comment]}` |
| PATCH/DELETE `/api/comments/{id}` | own or admin | Comment / 204 |
| GET/POST `/api/tokens`; DELETE `/api/tokens/{id}` | POST `{name, scope}` | POST returns `{token}` once |
| POST `/api/uploads` (uploader or upload-token) | `{manifest:{sha?,branch?,pr?,name?,...}, files:[{path,sha256,size}]}` | `{run_slug, missing:[sha256], url, resumed, same_as}` creates run status `uploading` (201), or resumes the caller's still `uploading` run with the same manifest and files (200, `resumed: true`); 413 for a `.json` file over `COSMOS_MAX_LOG_MB`. v2: `same_as` is `{slug, url}` of the project's latest other run (not deleted, not still uploading) with exactly the same paths and contents, else null; the upload goes ahead all the same and the CLI prints a note naming it (a CI job that uploads the same folder twice keeps working). A run whose files hold no Inspect log is loaded with the warning "no Inspect logs ... so it has no samples", and the CLI warns before uploading such a folder |
| PUT `/api/uploads/{slug}/blobs/{sha256}` | raw body | 204 (verifies hash, refuses key patterns in json, refuses at disk >= refuse pct); a blob stored already is a no-op 204, also once the run is finished |
| POST `/api/uploads/{slug}/finish` | | `{run_slug, status:'queued', url}` enqueues parse job; 409 if blobs missing |
| GET `/api/admin/stats` (admin) | | `{runs, blobs_bytes, disk:{total,used,free,pct}, projected_months_to_warn, per_run:[{slug,bytes}]}`; v2 adds `queue: {queued, oldest_queued_seconds, running, failed_last_day, last_done_at}` (jobs that are due, the oldest one's wait, jobs running, jobs failed in the last day, when a job last finished), shown on the Admin page |
| GET `/api/admin/users`, PATCH `/api/admin/users/{id}` | `{role?, disabled?}` | |
| GET `/healthz` (no auth) | | `{ok:true}`; v2: `{ok:true, version, min_cli}` (see "v2: Distribution"); a liveness probe that never touches the database |
| GET `/readyz` (no auth) | | `{ok:true, database:"ok"}`, or 503 `{ok:false, database:"<error class>"}` when the database does not answer `SELECT 1` |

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
  reads `RUN_DIR/manifest.json` if present, else the logs' `eval.revision`, then git in cwd for sha/branch; allowlist `.eval .json .html`
  (and `.png .jpg .jpeg .webp .md` since spec 16, with images validated first and files past a limit left out: see "Redesign: Reports", "Uploads");
  refuses files named `.env*`, `*.pem`, or with `key`/`keys`/`apikey` as a word in a non-`.json`, non-`.eval` name
  (`cosmos.scan.secret_like_name`, shared with the server); scans every file's content (`.eval` members too, see
  "Review fixes") for `sk-[A-Za-z0-9_-]{20,}`, `sk-or-v1-`, `sk-ant-`, `AKIA[0-9A-Z]{16}`, `ghp_`, `github_pat_`
  and the rest of `cosmos.scan.SECRET_PATTERNS`;
  on hit, abort naming file+pattern (never printing the secret). Then POST uploads → PUT missing blobs
  (progress) → finish → print URL. Exit 0/1.
- `cosmos import-drive DIR --pr N --sha S` same as upload for a downloaded Drive folder (layout `<scenario>/...` + `results-*.json`).
- `cosmos serve` (uvicorn), `cosmos worker`, `cosmos migrate`, `cosmos reindex [--run SLUG]`, `cosmos create-admin LOGIN`,
  `cosmos compact` (retention), `cosmos backup OUT_DIR` (pg_dump + blob list).
- v2: `cosmos --version`, `cosmos doctor` and `cosmos setup-code`; the server commands need
  `cosmos-evals[server]` (see "v2: Distribution").
- v2: `cosmos rescan [--project SLUG] [--run SLUG] [--since DATE] [--quarantine]` (`cosmos.rescan`) scans stored
  runs again with the current secret patterns, for runs stored before a pattern was added or fixed (their blobs
  keep `scanned_at` and are never scanned again otherwise). Runs: every run of a live project, soft-deleted ones
  included (a project admin can restore them), narrowed by `--project`, `--run` and `--since` (uploaded at or
  after DATE: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`, UTC unless it names a zone). It reads each stored blob of those
  runs once, as the upload scan reads it (`.eval` members decompressed) but streamed from the store in chunks
  (`BlobStore.open`: ranged GETs on S3, never a whole download; memory stays at a chunk or two), then each run's
  manifest, the paths of its files (a run stored before uploads scanned paths keeps them, and every file list
  shows them) and the text parsed from its logs (samples, messages, branches, interventions and auditor turns;
  JSON columns as `json.dumps` writes them, so text a log held escaped is found once parsed). Every page of blobs
  or runs is its own short transaction, so it runs next to a live server.
  - Output: for each run with a hit, `run SLUG in project P:` and one line per file, `  PATH: LABEL (in
    MEMBER, ...); LABEL` (the files are run paths, `manifest` and `LOG (parsed text)`); then `scanned N run(s):
    B blob(s) (SIZE) and R row(s) of parsed text; H run(s) with a hit` (or `no pattern hit`). Pattern names
    only, never the matched text; a path or zip member whose name matches is shown as `(a file whose name
    matches)` or `a member's name`. Progress lines go to stderr. A blob that cannot be read is listed as `could
    not read PATH: ERROR` and quarantines nothing.
  - A blob that hits loses `scanned_at`, so the server scans it again, and refuses it, before serving it (403),
    reusing it in an upload (422 at `finish`) or parsing it (the run fails, or keeps `reindex_error`).
  - `--quarantine` soft-deletes each run with a hit that is not deleted yet, as `DELETE /api/runs/{slug}` does:
    its share links are revoked and a CI run's check run says it was deleted. It is gone from every list, page,
    search, share link and MCP tool; project admins still see it (`?deleted=true` and its run page), restore it
    with `POST /api/runs/{slug}/restore` once its owner has decided, and `cosmos compact` purges it 30 days after
    otherwise. cosmos keeps no audit trail of runs, so the command's output is the record of why. A path's
    hit counts as a file's: `--quarantine` hides its run, and without it the hit is only reported.
  - A Markdown blob that hits also loses its `report_docs` rows, and the block threads on documents computed
    from it lose the heading and excerpt they copied ("Redesign: Reports", "Uploads").
  - Exit 1 when anything hit or could not be read, else 0; an unknown project or run is `error: ... not found`
    (exit 1). Not covered: feedback (its context was scanned as JSON too; site admins read it on Admin →
    Feedback), pages and comments (scanned when written) and blobs no run uses.
- v2: `cosmos live open --manifest PATH [--samples-total N]`, `cosmos live end [--state ...]` and `cosmos upload
  --live-run SLUG` (live runs; see "v2: Live runs", "The Inspect plugin and the CLI").

## Frontend routes (React Router)

`/` runs browser (PR → commit → runs, filters, search box) · `/runs/:slug` run page (samples grid by
scenario × condition, files, report link, pin; its threads in the side panel's Threads tab, spec 14) ·
`/samples/:id` sample page with tabs:
Transcript (`?branch=`, chat/channel toggle, author colouring + legend, auditor turns + interventions inline at
their revision in both views, `#msg-<seq>` permalinks with copy-link; the threads on the sample, the branch
and its messages in the side panel's Threads tab (beside the page on wide screens, a sheet on phones); a
message with a thread has a marker with the thread's count, and its Comment action opens the thread), Branches (React Flow tree: node = branch with status
colour + revisions; edge label = fork revision + reason; click → transcript; select two → diff),
Diff (`?a=&b=` side by side, fork point marker, highlighted changed rows, the auditor's ops at the fork),
Timeline (`?tab=timeline`, only when the sample has a timeline: the ones the log carries and the ones the
parser builds (`agents`, `info`), with a picker for more than one; the agents timeline as swimlanes (see
"v2: Inspect ingest and adapters › Frontend"); otherwise a lane per top-level span (for `auditor`, per
branch, linked to its transcript), a row per nested span with a time bar and its ops, expanding to the
auditor turn and intervention cards it references, other events as one-line labels, and a link to the
transcript at its first revision) ·
`/interventions` audit table with facets (op, outcome, actor, off-seat), filters synced to URL, row → moment ·
`/search?q=` · `/settings/tokens` · `/admin`. Author colours: agent = neutral, `auditor-as:*` = amber with
label "auditor as <x>", `auditor` = violet. Dark/light themes. No raw HTML rendering of message content.

## Tests

- `pytest -q` runs offline. DB tests use a throwaway Postgres: fixture starts one with `initdb`/`pg_ctl` from
  `PG_BIN` (default: the newest `/usr/lib/postgresql/*/bin`, else `initdb` on `PATH`) in a tmp dir on a free port, or uses
  `COSMOS_TEST_DATABASE_URL` if set. If neither is available the DB tests fail, unless
  `COSMOS_TEST_ALLOW_NO_DB=1`, which skips them and ends the run with a banner. `pytest -n` (pytest-xdist)
  gives each worker its own cluster, or its own database `<name>_<worker>` on the `COSMOS_TEST_DATABASE_URL`
  server; CI runs `-n auto`.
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
  by `COSMOS_MAX_LOG_MB`), on the CLI and on every received blob; the manifest JSON is scanned too. The
  patterns `scan.py` checks "not inside a word" (`sk-…`, `sk-or-v1-`, `sk-ant-`, `gho_/ghs_/ghu_/ghr_`, `hf_`,
  `css_`, `coa_`, `cor_`, `cos_`) also match after an escape that ends in a letter or digit (`\n`, `\t`, `\r`,
  `\b`, `\f`, `\uXXXX`, `%XX`): every log is JSON, so a key at the start of a line follows `\n`.
  `gho_/ghs_/ghu_/ghr_` and `hf_` must also end their word (no letter, digit, `_` or `-` after it), so a base64url
  blob such as OpenAI's encrypted reasoning does not match. cosmos's own API tokens
  (`cos_<prefix8>_<secret32>`) and CI upload tokens (`cos_up_<payload>.<mac>`) are secrets too (`cos_`).
  Other providers' keys are found by their prefixes: xAI `xai-`, Groq `gsk_`, Together `tgp_v1_`, Fireworks
  `fw_`, Replicate `r8_`, AWS temporary key ids `ASIA…`, Google OAuth access tokens `ya29.`, Slack tokens
  `xox…` and webhook URLs (`hooks.slack.com/...`), GitLab `glpat-`, npm `npm_` and PyPI `pypi-AgE…`; the short
  prefixes (`xai-`, `gsk_`, `fw_`, `r8_`, `npm_`) must also not follow `_` or `-` and must end their word.
  Keys without a prefix are found where they are assigned to a well-known variable (`API key assignment`:
  `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AZURE_OPENAI_API_KEY`, `AZURE_API_KEY`, `WANDB_API_KEY`,
  `MISTRAL_API_KEY`, `COHERE_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`,
  `DEEPSEEK_API_KEY`, `REPLICATE_API_TOKEN`, upper or lower case): the name, up to eight quotes, spaces,
  backslashes, `=` or `:`, then 32 or more of `[A-Za-z0-9/+]`. Runs stored before a pattern was added need
  `cosmos rescan`.
  Comments are scanned too: `POST` and `PATCH /api/comments` refuse a body holding a secret with 422 "body:
  contains a secret matching pattern X; ..." (naming the pattern, never the text), as feedback, highlights and
  MCP's `post_comment` do, since a comment goes on into mentions, emails, share links and what agents read.
  Blobs reused through dedup or uploaded before scanning existed (`scanned_at IS NULL`) are scanned at
  `finish` and by the worker; a hit fails the run without loading it. Runs stored before a pattern was added or
  fixed are scanned again by `cosmos rescan` (see "CLI"). A zip member whose name matches is named "a member's
  name" in a refusal, not by its name.
- **Size cap**: `COSMOS_MAX_LOG_MB` (default 512): a larger uncompressed `.eval` is refused at upload (413)
  and never parsed. A `.json` file (an Inspect log in v2, or results and findings) is read whole, so its own
  size is capped: `POST /api/uploads` answers 413 when it announces a bigger one, the worker fails a run
  that holds one (stored before the cap was lowered), and the web server reads neither the store values nor
  the compacted messages of a sample whose `.json` log is over it.
- **Jobs**: `requeue_stale` fails a stale job that reached `MAX_ATTEMPTS` (its run becomes `failed`, or keeps
  `ready` with `reindex_error`) instead of requeueing it forever. A parse job lost twice
  (`LOST_PARSE_ATTEMPTS`) fails then, its error saying the run may need more memory than the worker has.
  Leases (`0034`): `claim` sets `jobs.heartbeat_at`, the worker's heartbeat thread touches the jobs it runs
  every 30 s, and a running job whose heartbeat is older than `jobs.LEASE` (2 minutes) is stale (one with no
  heartbeat, claimed by an older worker: 30 minutes after `started_at`; a heartbeat older than `started_at`,
  left from an earlier attempt, counts as none). Every requeue (`requeue_stale`, `fail` with a retry,
  `release`) clears `heartbeat_at`. A worker holds a job by its claim (`jobs.Claim`: the job's id, `attempts`
  and `started_at` as claimed): `heartbeat`, `finish`, `fail` and `release` change the job only while it is
  `running` under that claim, so a worker whose lease ran out can neither extend nor complete a job that was
  requeued, or claimed by another worker. A parse job's `finish` commits with the run's load, so a parse that
  lost its lease is rolled back and announces nothing; a heartbeat that finds a claim lost marks it
  (`InFlight.lost`), and a hosted agent's reply stops before its next model call. A worker asked to stop (SIGTERM) lets
  the job in progress run for 20 s, then puts it back in the queue with `release` (the attempt not counted) and
  exits. A database error does not end the worker: each failed round is logged and tried again after a wait
  that doubles up to 60 s, in the main loop and in the agents' thread alike, and the main loop starts the
  agents' thread again if it ends. `cosmos worker --check` exits 0 when the worker's heartbeat file (touched
  after each heartbeat that reached the database) is under 2 minutes old: the compose file's worker
  healthcheck. The file is `<tmp>/cosmos-<uid>/worker.heartbeat`, in a directory of the user's own (0700, the
  file 0600); a directory or file another user owns or can write is not believed, so `--check` must run as the
  worker's user (in the image, it does).
- **Table sweep**: the same hourly worker sweep deletes rows nothing needs any more (`worker.purge_tables`):
  web sessions past `expires_at`, OAuth clients (registered or fetched) that never got a token and hold no
  grant a day after they appeared, with their codes, and `done` or `failed` jobs finished over 30 days ago.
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
  run also moves `created_at` to now, so the sweep does not remove it again straight away. A run deleted
  before the worker parsed it (its parse job ends without parsing) is still `queued` when restored: the
  restore queues a parse job unless one is queued or running.
- **HTTP hardening**: `TrustedHostMiddleware` accepts only the `PUBLIC_URL` host, `localhost`, `127.0.0.1`
  and `COSMOS_ALLOWED_HOSTS` (400 otherwise). Cookie-authenticated POST/PUT/PATCH/DELETE must carry a
  same-origin `Origin` (or, without one, `Sec-Fetch-Site: same-origin|none`), else 403; bearer-token calls
  are unaffected. Responses over 1 KB are gzip-compressed (zip downloads excluded). With an https
  `PUBLIC_URL` every response carries `Strict-Transport-Security: max-age=31536000`.
- **Auth pages**: `GET /auth/sign-in` (the front door: two sentences on what cosmos is, the server's host from
  `PUBLIC_URL`, "Sign in with GitHub" to `/auth/login?next=`, a dev login button only when dev login is on, and
  a link to the README; the SPA's 401 redirect lands here, not on `/auth/login`);
  `GET /auth/signed-out` (where the SPA's Sign out lands; it does not start a new login);
  `/auth/login` without an OAuth app answers browsers (`Accept: text/html`) with an HTML page linking dev
  login when it is enabled.
- **CLI**: `build_manifest` drops git `branch`/`message`/`dirty` when `--sha` names a commit other than the
  checkout's.
- **ma-auto-evals manifest**: also `seats`; `argv` has absolute paths made relative to the repo (or reduced to
  `.../<name>`).
- **Reusable upload workflow**: `COSMOS_TOKEN` is in the environment of the config check and upload steps
  only (not checkout, artifact download, `setup-uv` or the CLI build); without `cosmos-ref` the CLI still
  comes from `main`, now with a warning in the job log.
- **Production build**: `npm run build` leaves out `web/public/mock/` (the mock's report and images,
  `web/vite.config.ts`), so the image serves no `/mock/` files; `npm run build:mock` keeps them.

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
- A **public** repository link counts only for those who can push to it (`permissions.push`, `maintain` or
  `admin`), the access that linking one takes: every GitHub account reads a public repository, so reading it
  makes nobody a member. Others who should open such a project are invited. Losing push access removes the
  `repo` row at the next check, as lost access does.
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
  What covers the whole account is 403 for a bound token: project requests (`GET` and `POST
  /api/project-requests`), the GitHub App setup page's API (`/api/github/installations/{id}` and its
  `/link`, which ask GitHub with the owner's GitHub access), the notification settings (`GET` and `PUT
  /api/notifications/prefs`), connected apps (`/api/oauth/grants`) and the first-run setup's claim.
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
| POST `/api/project-requests` | any user, not a bound token (403) | `{slug, name, description?, repos?:[full_name], reason≤2000}` | 201 `ProjectRequest`; 403 when `PROJECT_CREATION=admin`; 409 when the slug is taken or a pending request has it; 429 when the caller already has 3 pending requests; each repo must be readable by the requester (checked first) and not linked to a project; in `open` mode it is approved at once (`note: "approved automatically"`) |
| GET `/api/project-requests` | any user (own) / site admin (all), not a bound token (403) | `?status=pending\|approved\|declined&limit=100(≤500)&offset=0` | `{items:[ProjectRequest], total}`, newest first |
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
  pending_requests, version, min_cli, feedback_updates, new_feedback, mcp, oauth_dcr}` (`version` and `min_cli`
  from "v2: Distribution", `feedback_updates` and `new_feedback` from "v2: Feedback", `mcp` and `oauth_dcr` from
  "v2: MCP server"; one `version`, the server's). `role` is the role in
  `?project=` (null when the caller cannot open it), else the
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
  the UI (the CLI prints 12 characters, and a report document's `source.sha256` holds the first 12), so it
  takes the file's hash from outside cosmos, typically from someone who had the file. Making a project prove it
  has the bytes (upload them once per project) would close it. A blob nobody has sent yet keeps the largest size
  any announcement gave, as the most its PUT reads; the PUT stores bytes whose sha256 matches, with their own
  size (`size mismatch` only for bytes that also fail the hash). So announcing a file's hash with a wrong
  size, before or after another project's announcement, and never sending it does not block that project's
  upload of the file; once stored, a different size is 400.
- `/api/admin/*` is site-admin only. `stats` adds `per_run[].project` (and `per_run[].name`:
  the run's name, null without one) and `per_project:[{slug, name, bytes,
  runs, members, last_run_at, quota_bytes (effective; null = unlimited)}]`. Users: `role` is `user|site_admin`
  and each user has `projects:[{slug, role, source}]`; `PATCH {role: user|site_admin, disabled?}`; a site admin
  cannot demote or disable themselves (400), and a user who holds an `ADMIN_LOGINS` entry cannot be demoted (400).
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

Both lists take `login` or `login:github_id` entries. A bare login counts only for the GitHub account first
seen with it (`login_pins`, filled at every GitHub sign-in): GitHub frees a renamed or deleted account's login,
and whoever registers it later is not granted anything (the server logs a warning naming the entry form that
would grant it). With `:github_id` only that account counts. A user row without a GitHub account yet (a dev
login, or a row made by `cosmos create-admin` before its first sign-in) counts by login. A malformed entry
stops the server at start.

A stored `site_admin` role is kept whatever the lists say (an admin promoted on the Admin page has one), and
nothing demotes it on its own, including one 1.x gave whoever signed in with a listed login. `cosmos
site-admins` lists every enabled site admin as `<login>\t<GitHub id N | no GitHub account yet>\t<source>`,
the source `COSMOS_ADMIN_LOGINS` (holds an entry), `SUSPECT: listed login, but not the GitHub account first
seen with it` (listed bare, and `login_pins` names another account) or `stored role only (not in
COSMOS_ADMIN_LOGINS)`; it changes nothing (`projects.site_admins`). `cosmos serve` prints a warning at start
naming the suspect ones, or a one-line note counting the others.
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
  server operator); `cosmos create-admin LOGIN` makes a site admin; `cosmos site-admins` lists them (see
  `COSMOS_ADMIN_LOGINS`). `cosmos compact` also purges projects
  deleted 30+ days ago (`CompactResult.projects_purged`).

### Frontend routes

- `/`: the caller's projects as cards (runs, last upload, storage, role), oldest first, or a redirect to the
  only one; the project opened last says "last opened" in its card's meta line. A user with none sees the
  welcome page in the focused shell (below): the brand mark in the brand colours (`--brand-ring`,
  `--brand-dot`), how to join a project and "Request a project". The caller's waiting requests and those
  decided in the last 30 days are listed above the cards (a decision not shown before is marked "new"; the ids
  shown are remembered in localStorage `cosmos.seenRequests`, read and written in try/catch), and a user with
  one project is not redirected while there is such a new decision. Old `/?pr=&sha=` links open in the current
  project's runs list (`/p/:project/runs?…`).
- `/p/:project` is the project's Home, `/p/:project/runs` its runs list (a runs filter key on `/p/:project`,
  such as `?pr=12`, redirects there with the same query), `/p/:project/studies` its studies,
  `/p/:project/interventions`, `/p/:project/search`, `/p/:project/highlights` and the project settings
  `/p/:project/settings/:tab` (below); `/p/:project/agents` opens the Agents settings for now. A project the
  caller cannot open shows "Project not found" (the `away` drawing; "It does not exist, or you are not a
  member.") with "Back to your projects", as an unknown run, sample or page does.
- `/projects/new`: the request form (site admins: create directly) and the caller's requests with their status.
- `/setup`: the first-run setup (see "v2: Distribution"), outside the signed-in app. Once the server is
  claimed, it sends a signed-in site admin to `/admin/server` (with its query).
- `/runs/:slug` and `/samples/:id` stay global; their breadcrumbs start with the project. `/interventions`,
  `/search`, `/highlights`, `/runs`, `/studies` and `/agents` redirect to the current project's page, keeping
  the query: the URL's project, the open run's, else the last one opened (localStorage `cosmos.project`, read
  and written in try/catch), else the first.
- **Scope.** A page is in a project's scope when its path is `/p/:project/...` and the caller is in that
  project, or when it is `/runs/:slug` (and its compare page), `/samples/:id` or `/studies/:slug` and the run,
  sample or study belongs to a project the caller is in. The app never shows the project opened last in place
  of the page's own: a run's, sample's or study's project is the one the app read with it (`lib/scope.ts`;
  the API client notes the project of every run, sample and study it reads, and of every one in a list), and
  until it is known the sidebar shows still placeholders, never another project's places.
- **Who reads.** In every layout of the signed-in app the page waits for `GET /api/me` (its loading rows in
  `main`, `PageOutlet` and `MeKnownContext`), so what depends on the reader (Resolve, a tag's remove button,
  "on your machine") is never drawn as a guess and redrawn; a failed `/api/me` lets the page draw. The first
  render also waits for the preloaded text faces, at most 3 s (`src/main.tsx`).
- **Shell** (docs/specs/14 §2; `components/Layout.tsx` is the frame: the skip link, `div.app` with
  `data-reading` on reading pages, the sidebar or the phone bar, `main#main` and the side panel). Three
  layouts (`shellLayout` in `lib/shell.ts`): the app shell, the focused shell (below) and the review layout.
  - **Sidebar** (`nav.app-nav`, "Main", 216px, opaque `--surface`, `main` starts at 216px): the brand (to the
    current project's Home, else `/`; the `mock` badge in mock builds), the **project switcher** (every
    project of the caller with its slug and role, the current one marked, "All projects", "Project settings"
    while a project is in view, and "New project…" when the caller may create or request one; it reads
    "Projects" with no project in view; its chevron turns 180° while open and its panel opens down from the
    button's left edge), **Search or ask** (⌘K on Apple platforms, Ctrl K elsewhere; opens the palette), the
    six **places** "Home", "Studies", "Runs", "Interventions", "Highlights" and "Agents" (Studies and Agents
    with counts, hidden at 0; the Studies and Interventions places themselves are left out once `/shell` says
    the project has no study or no intervention, so a plain Inspect project shows Home, Runs, Highlights and
    Agents, and their pages stay reachable by URL; Runs is also current on run and sample pages and a judge audit; the current
    place has `aria-current="page"` and a sliding marker; settings and search mark none), **Pinned** (up to 5
    pinned runs with their level star, then "All pinned ({n})"; not shown when none is pinned), and at the
    bottom the **Inbox** row (the bell, below), the **account menu** and the collapse toggle. In a project's
    scope the places are that project's; on `/inbox`, `/settings/*`, `/guide/*` and `/compare` they are the
    current project's with none marked; on `/`, `/admin/*`, `/github/setup` and a project or run that is not
    there the list is "Projects" only and Pinned is not shown. Counts and Pinned come from `GET
    /api/projects/{slug}/shell` and are left out while it loads or when it fails; pinning a run updates them
    without a reload.
  - **Rail** (`nav.app-nav.app-nav-rail`, 56px): on reading pages (`/samples/:id`, `/compare`, report views)
    above 1100px and on every page from 721 to 1100px: the mark, the project avatar (the switcher), search,
    the six place icons, Inbox (a dot when unread), the avatar and the toggle, each 40×40 with its label.
    Above 1100px the toggle switches between rail and sidebar and the choice is kept in localStorage
    `cosmos.sidebar` (`{"reading", "other"}`, in try/catch); from 721 to 1100px it opens the sidebar as an
    overlay (`.app-nav-overlay`) over a backdrop, which Esc, the backdrop or a navigation closes, giving focus
    back to the toggle.
  - **Account menu** (`details.user-menu`, opening upward): who (name, login, "site admin"), Settings, Site
    admin (with the count of what waits), Theme (Auto, Light, Dark, radio items that keep the menu open; the
    app starts Dark until someone picks one), Getting started, Keyboard shortcuts, Send feedback, My
    feedback, Docs, "llms.txt, for agents", Sign out, and "cosmos {version}" at the foot. The arrow keys move
    through all of them; a dialog opened from it gives focus back to its button. A dot on the avatar tells a
    site admin that project requests or new feedback reports wait. There is no Help menu.
  - **Inbox** (`details.bell`, the sidebar's "Inbox" row with the unread count): the latest notifications
    (see "v2: Researcher experience"); its panel opens upward from the row. A run's row cuts the run's name to
    one line, its PR chip after it. For a site admin with something waiting, a "Needs attention" row links to
    the requests and the new reports ("2 project requests · 1 new feedback report", the Overview's words);
    with nothing yet it reads "Clear sky"; the footer links to the notification settings.
  - **Phones** (up to 720px): no sidebar. `header.topbar.topbar-phone` (48px, sticky): the mark, the switcher
    (its panel full width under the bar), then 44px buttons "Search or ask" (the palette), Inbox (the bell)
    and "Menu", a sheet (`dialog.menu-sheet`) with the places and counts, Project settings, Pinned and the
    account items (the theme as a segmented control; no Keyboard shortcuts). Choosing an item closes it.
  - **Palette** (`dialog.palette`, "Search or ask"; ⌘K or Ctrl+K anywhere, also while typing, and `/` on a
    page with no search box of its own; a full-height sheet on phones): with no text the groups Ask, Recent
    (samples opened lately and pinned runs), Go to (the places, Inbox, Settings, My feedback, Project
    settings, each project) and Do (the page's actions, then the theme, the side panel, Send feedback, "Copy
    the link to this page" and Sign out); with text the Go to group and one Ask row: the Ask row above Go to
    when the text reads as a question (selected first) or matches nothing locally, else below it, so the
    matches lead. Go to: local matches first, then the server's studies, runs, samples, findings and
    highlights from `GET /api/projects/{slug}/find` appended below them as they arrive (nothing above moves),
    then "{n} messages that match" (to the project's search). "Nothing found" when nothing matches. The Ask
    row ("Ask {agent} about {subject}", or "Ask {agent}: “{text}”"; `@handle ` picks the agent) shows in a
    project with an enabled agent, not in the review layout and not on a held page; it opens the side panel's
    Ask tab. ↑↓ wrap, Home and End, ↵ chooses (⌘↵ opens a link in a new tab), Esc closes and gives focus back,
    Tab stays in the dialog.
  - **Side panel** (`aside.side-panel`, "Side panel"; beside `main` above 1100px, a drawer over it from 721
    to 1100px, a full-height sheet `dialog.panel-sheet` on phones): the tabs "Threads" (with the count of open
    threads), "Ask" and "Details" (the page's sections; not shown when it gives none), "Open full width" /
    "Return to the side" and "Close the panel". Opened by ⌘J or Ctrl+J, the page header's toggle
    (`button.panel-toggle`), the palette, the page and `?panel=threads|ask|details` (with spec 15's
    `thread`, `comment` and `ask`, all removed on close). Esc closes it unless focus is in a field holding
    text; closing returns focus to the opener at once. Closed by default (a page may pass open; none
    does), so a first visit is not a third of the screen of empty threads; the viewer's choice is kept per page kind in localStorage
    `cosmos.panel.{kind}` and applies above 1100px. Shown on pages in a project's scope only. A page whose
    registration holds (a study the viewer is reviewing blind) shows its hold node in Threads and Ask, hides the
    count, and the palette has no Ask row for it. Above 1100px beside `main` (not at full width) its left edge
    is the kit's `ColumnHandle` (`role="separator"`, `Side panel width`): a drag, or with focus ArrowLeft and
    ArrowRight (16px, 64 with Shift), Home and End, sets the width from 360px to `--w-reading`, and past the
    default never so wide that `main` falls under 480px; Enter or a double-click returns to the default
    (`clamp(440px, 34vw, 520px)`). The width is kept in localStorage `cosmos.column.panel` (in try/catch) and
    applied before the first paint; nothing changes at 1100px and under (docs/specs/14 §2.7).
  - **Restored place** (`components/ScrollMemory.tsx`, `lib/scrollMemory.ts`; docs/specs/14 §2.7.1): a new page
    starts at the top; Back, Forward and reload return to the old place and, after keyboard use, to the control
    the person left. A new page whose link left with the old one puts the focus on `main` (a control still on
    the page, or a field the page focused, keeps it). While the page draws, the old height is held and `main` waits out of sight
    (`data-restoring` on the root); the person's input or a new navigation cancels. Places are kept per history
    entry in sessionStorage `cosmos.scroll` (at most 50, per tab, in try/catch); pages' own deep-link scrolls
    yield while a restore runs. The share link's router has the same.
  - **Review layout** (`/studies/:slug/review`, `/studies/:slug/review/samples/:id` and
    `/p/:project/review/:audit/:item`): no sidebar, phone bar or side panel; the skip link and a full-width
    `main` with the page's own header. The palette works in its review state (the places, the theme rows,
    "Copy the link to this page" and Sign out; no Ask, Recent or server rows) and the shell sends no request
    of its own there.
  - Keys: ⌘K/Ctrl+K the palette, `/` the page's search box else the palette, ⌘J/Ctrl+J the side panel, `?`
    the shortcuts, `g h` Home, `g r` the run (run and sample pages) else the runs list, `g s` search, `g i`
    interventions.
- **Shells.**
  - **Focused** (the mark, the theme toggle and a person menu with who is signed in and Sign out only, around
    one centred column of `--w-form`; no site admin, attention dot or second theme control beside a
    decision): `/oauth/consent` (the card names who is signed in), `/projects/new`, and `/` for someone in no
    project yet (the welcome). `/setup` keeps its own focused page (it works before anyone can sign in).
  - **Account settings** `/settings/*` (a section nav; a select on phones): Notifications
    (`/settings/notifications`; `/settings` opens it), Connected apps (`/settings/connected-apps`, with
    Connect an app at `/settings/agents/connect` under it; the route keeps its name), API tokens
    (`/settings/tokens`) and My feedback (`/settings/feedback`). A new API token shows once, in a callout with
    the value, Copy, and how to use it on your machine (`cosmos login --url … --token …`) and in CI
    (`COSMOS_TOKEN`, `COSMOS_URL`); after Create token focus goes to the new value's Copy, after its Done to
    the token's name; a token's scope is a neutral outline badge. Revoking a token or a connected app asks
    first.
  - **Site admin** `/admin/*`, site admins only (others see "Site admins only."): **Overview** (`/admin`: what
    waits, storage drawn as bars, the largest runs by name with the slug muted), **Users** (`/admin/users`:
    everyone who signed in, with site roles; row actions Disable…, which asks first, and Enable), **Projects &
    requests** (`/admin/projects`: the request queue as cards with a pending badge, Approve… and Decline…,
    every project's usage, quota, members and last upload), **Feedback** (`/admin/feedback`, see "v2:
    Feedback"), **Server** (`/admin/server`: the first-run setup's steps as they stand) and **GitHub App**
    (`/github/setup`, which is in this shell for site admins and a plain page for everyone else; see "v2:
    GitHub App"). The nav's request and report counts are alert counts (solid accent), and a report's own page
    keeps Feedback current by its path.
  - **Project settings** `/p/:project/settings/:tab` (URLs unchanged; `/settings/general` and an unknown tab
    open General, which the nav marks): the sections in groups: Project (General, Members), Data
    (Repositories & CI, Storage), Review (Health rules, Highlight tags, Sharing) and Automation (Agents, a link
    to `/p/:project/agents`; `/p/:project/settings/agents` redirects there, "v2: Threads, traces, Ask and the
    live stream"). The
    nav's head names the project (cut only when it does not fit) with the caller's role in it under the name;
    the sections' titles carry no role. A changed form gets a sticky save bar (Save, Discard; after Discard
    focus goes to the form's first field; Save stays focusable while it is off), Storage's quota form too; tag previews are filter chips, health rules panel cards, the
    Agents section's CLI picker filter chips. Removing a member, cancelling an invite, unlinking a repository,
    revoking an agent token and deleting the project ask first; after a removal focus goes to the section's
    heading. On Agents a disabled agent's card is a grey card whose text and controls keep full contrast; its
    open Manage panel is on an enabled card's colour, so its fields keep their 3:1 edges.
  - **Guide** `/guide` (a section nav; a select on phones; anyone signed in): **Getting started** (`/guide`) and
    **Connect an agent** (`/guide/agents`); an unknown `/guide/...` is the shell's not-found page. Getting
    started has six numbered steps, each with commands (copy buttons; this server's origin and the project in
    view or opened last, else the placeholder `PROJECT`; placeholders are capital words, never `<...>`) and
    screenshots: upload a run (`cosmos login`, the ma-auto-evals mock run, `cosmos upload` with `--dry-run`,
    `cosmos doctor`, an API token, the upload action's step for CI), find your way (the switcher, the runs list,
    the run grid, and a table of the sample page's tabs with when each shows), read and triage (the `?`
    overlay, the filters, the triage queue, Compare runs and two transcripts), highlight, comment and @-mention
    (the inbox, the bell, the notification settings), share a link (a sample, a range, a run), and a link to
    the second page. Connect an agent: the MCP URL (`window.location.origin` + `/mcp`, with Copy), the OAuth
    sign-in, the steps for Claude, ChatGPT, Codex and any other MCP client (Connect an app has the rest), an API
    token as a bearer header instead, the tools by group (the registry's; `tests/test_guide.py` keeps the lists
    the same), then agents in threads: the Agents page, its runners, hosted agents, `cosmos agent run` with each
    preset and its options, external runners, and the @-mention. The page waits for `GET /api/me` before it
    shows either section. With `me.mcp` false it says MCP is off (`COSMOS_MCP=false`) and shows no URL, no app
    steps and no tools, and in agents in threads it says the bridge then starts only `--exec` commands (the
    other presets need MCP; hosted agents work), lists only the `--exec` command and names only the REST inbox
    for external agents; with `me.oauth_dcr` false it says apps cannot register themselves
    (`COSMOS_OAUTH_DCR=false`). The screenshots are `web/public/guide/<name>-<light|dark>.webp` (same-origin,
    with alt text), made from the mock build by `scripts/make_guide_shots.cjs` (under 800 KB together;
    `web/src/lib/guide-shots.json` holds their sizes), shown at most at their own size (a narrow crop is never
    enlarged to the column); both are in the page and the tokens `--show-light` and `--show-dark` show the one
    of the theme on screen, so a theme switch loads nothing. Every copy button names what it copies for screen
    readers (the command, or the snippet's file). The welcome page of a member in no project links to Getting
    started.
  - **Welcome callout**: "New to cosmos?" at the end of Home (under Runs; not with the first-run panel of an
    empty project) and above the projects' cards, ending "It stays in your account menu.", with Getting
    started and Dismiss (×), until it is dismissed or the guide is opened from it (localStorage `cosmos.guideDismissed`,
    read and written in try/catch; without storage it shows on every load). Dismiss gives focus to the page's
    content.
  - A section's heading is 16/600 on every settings, account and site admin page, a kit Panel's title
    included. On phones the shells' pages have no crumbs (the section select and the switcher or strip say
    where they are).
- **Pages.** Every page starts with the kit's `PageHeader`: crumbs (the last one is the page itself), the
  title with its badges, a muted meta line and at most two actions (a page with one short action keeps it on
  the title's row on phones: Projects' New project…, Compare runs' Back to the run, Highlights' Export). A
  project's own pages (Runs, Highlights, Interventions, Search) and the top-level pages (Projects, Inbox) have
  no crumbs; a run is `<project> › Runs › <run> #n` (its PR a chip after its name, as on a sample's page,
  linking to the runs of that PR; never a level of its own), Compare runs `<project> › Runs › <run> #n ›
  Compare runs`, project settings `<project> › Settings › <section>`, account pages `Settings › <section>` and
  site admin pages `Site admin › <section>`. A crumb that would lead to the page itself (Settings on
  Notifications and on a project's General, Site admin on Overview) is text. A run that is not there ("Run
  not found.", on the run page and on Compare runs; "Baseline not found." when only a baseline named in
  `?base=` is missing, with a link to the automatic baseline) is a calm page with a way back to your
  projects, like an unknown project; other failures keep the error box. Data pages use the wide frame;
  reading pages (search, inbox) are left-aligned at `--w-reading`; the shells put a 200px section nav at the
  left with 24px before the page; the runs and interventions facet rails are as wide as the section nav, so at
  1280 page titles start at only two x positions.
- **Focus.** A control that replaces itself hands focus to what replaces it, and back on Cancel: "Mark all
  read" in the bell to "all caught up", the run page's "Compare two samples…" (in ⋯) to the grid's first tick box, a project
  request's "Approve…" and "Decline…" to the form's first field. On touch screens the run page's header
  actions and its "Upload manifest" disclosure are 32px high.
- **Confirmations and toasts.** Every confirmation is the kit's `ConfirmDialog` (`useConfirm`), and what a page
  did is said in a toast (`useToast`; the provider is in `Layout`, on `/setup` and on shared pages): "Saved",
  "Token created", "Revoked …", "Removed …", "Linked …", "Unlinked …", "Deleted …", "Link copied", pinning and
  unpinning a run, a saved search. On phones the toasts sit above a shared sample page's floating Notes bar
  (`--toast-lift`).
- **Document titles** name the page, then its crumbs from the nearest to the farthest (leaving out "Runs" and
  a PR), then "cosmos": `Members · Settings · default · cosmos`, `<run> · <project> · cosmos`, `Compare runs ·
  <run> · <project> · cosmos`, `Search: <q> · <project> · cosmos`, `<project> · cosmos` (Home), `Runs ·
  <project> · cosmos`, `Studies · <project> · cosmos`, `API tokens · Settings · cosmos`, `Connect an app ·
  Connected apps · Settings · cosmos`, `Users · Site admin · cosmos`, `Feedback #<id> · Site admin · cosmos`,
  `Getting started · Guide · cosmos`, `Connect an agent · Guide · cosmos`, and `GitHub App · Site admin ·
  cosmos` for a site admin (`GitHub App · cosmos` for others). The reading pages follow the same format: `<scenario> / <condition> / epoch <n> ·
  <run> · <project> · cosmos` on a sample (a shared page names the run only when the link shares it), and
  `<sample A> vs <sample B> · <project> · cosmos` on `/compare` (`Compare transcripts · cosmos` until two
  samples are given). Link previews for a signed-in browser use the same titles ("v2: Reading tools › Link
  previews").
- **Runs list** (`/p/:project`): a `FilterBar` with the name, slug or branch query, health `FilterChip`s with
  their counts (All, dirty, notice, clean), the scenario and condition selects, More filters (framework,
  status, has rejected ops, pinned; as wide as its content, its selects one width) and the active filters as
  removable chips; the pull requests a `FacetList` rail at the left (a select on phones), and on phones the
  filters open from **Filters (n)** after the page header. On phones each row leads with its health glyph in
  a column of its own (the word is its accessible name), the status after the name; the pinned mark has a
  "Pinned" title and accessible name. Under each run's name a muted line gives its branch and its grid
  (`3 scenarios × 2 conditions`, or tasks × models for Inspect logs) and then its slug; it names no models for
  ma-auto-evals runs and no PR title, which `RunSummary` does not carry (the PR and commit have a column of their own). A
  project with no runs shows how to upload the first one (the CLI, with a link to API tokens, or GitHub Actions).
- **Run page** (`/runs/:slug`, spec 18 §2.1): the header has at most two actions and **⋯**: Share, and ⋯ with
  Compare two samples… (tick two stars of the grid), Reproduce… (the kit dialog the sample page opens), Open
  report, Show the upload manifest (a dialog that gives focus back to ⋯ when it closes), Download files, Add a
  tag…, Search this run and Interventions of this run; the pin is a toggle beside the title. Under it the
  counted header and the baseline line (which links to Compare runs), then tabs **Samples · Interventions · Files**
  (`?tab=interventions|files`; Interventions only on an audited, ready run; inside it the run is left out of
  each row, and the tab's foot counts the run's interventions). `?scenario=&condition=` narrows the grid to
  one cell (Compare runs links there), with a way back to the whole run. On phones the grid is stacked and
  never wider than its panel. The grid's stars, Needs a look and Details are in "v2: Run health › Frontend".
- **Interventions** (`/p/:project/interventions`) have the runs list's frame: a facet rail (op, outcome, actor,
  off-seat; on phones **Filters (n active)**) with the project's saved searches, run and cell filters, and
  **Search interventions** (`q`); the bar keeps four inline controls (the PR select is in More filters). Each
  op names its run (`run_name`) with the slug in the title.
- **Search** (`/p/:project/search`) folds the hits with the same author and text into one ("Same text in n
  samples", a disclosure listing where), names each hit's run (`run_name`), searches the agents and the auditor
  by default (`author=agents-and-auditor`; the Author facet ends with "Everyone, with system and user", active
  with `author=any`, which drops the filter), and its filters are selects; `/p/:project/search?mode=events&…`
  opens the interventions page with the same query (`replace`).
- **Mock mode** (`web/src/mock/`): `/setup?mock_setup=open` shows the first-run page before anyone claimed the
  server and `/setup?mock_setup=code` after the setup code was entered (any code but `WRONG` is accepted);
  without the flag the mock server is claimed and `/setup` sends its site admin to `/admin/server`.
  `?mock_me=newcomer` signs the mock in as someone in no project (the welcome page), and
  `/setup?github_app=created` (and Site admin › Server's "Create the App on GitHub") registers the mock's App,
  so the GitHub step shows its done state. `?mock_mcp=off` answers `/api/me` with MCP off and
  `?mock_mcp=no-dcr` with dynamic client registration off (the guide's and Connect an app's notices).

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
  `inspect_swarm`, `agents`, `l2` (v2 "L2 results"); several can apply to one sample. An exception inside an adapter is a warning
  naming it (`adapter <name> failed: ...`) and the sample keeps what the others produced.
- **Info events**: an unknown `source` is kept as a timeline event (`source` and a `summary`: a text's start,
  else the start of its JSON), never a warning. Unknown records from a known source (`orbit_audit`,
  `inspect_swarm`) are warnings. Info events from sources no adapter that read the sample reads (an Orbit
  sample's `orbit.communication`, orbit_audit's and inspect_swarm's records are read; a missing `source` is
  not), that no adapter consumed (`SampleContext.consumed`: the agents timeline's records) and that no kept
  timeline holds go to one more timeline, `info` (`info-2`, ... when a saved timeline has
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
  task_args, eval_set_id, run_id, scorers}` (`scorers`: the scorers the eval declares, for run health's
  `incomplete_score`; `task_args` over 4 KB becomes `{truncated: true}`; `model_roles`, like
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
- **Agents timeline** (`orbit` adapter version 2, `adapters/orbit_schedule.py`, whose docstring lists the
  record shapes): an Orbit sample with schedule records gets a timeline `agents` built from Orbit's info
  events `orbit_schedule` (`schema_version` 1; kinds `step_started`, `activation_started`,
  `activation_finished`, `step_finished` and the plan amendments `remaining_agents_replaced` and
  `pending_steps_replaced`), `orbit_agent_started` and the orchestrator's `Turn N: ...`, `Starting experiment:
  ...` and `Experiment complete: ...` lines. Its root (`span_type` null) holds:
  - a span per agent (`span_type` `orbit.agent`, `id` `agent:<name>`, `name` the agent), in roster order,
    then any other agent the records name;
  - in each, a span per activation (`span_type` `orbit.activation`, `name` the step id, `start`, `end` (null
    while it never finished)) with `activation`, `agent`, `step`, `step_execution`, `cycle`, `turn` (from
    `orbit_agent_started`), `status` (`completed`, `skipped`, `failed`, `cancelled`, or null when it never
    finished), `reason`, `branch` (null without orbit_audit), `revision` (the first orbit_audit revision
    recorded on its branch while it ran, else the last before it) and `plan_revision` (the schedule's own);
  - in an activation, the posts its agent sent while it ran (`record` `orbit.post`: `branch`, `agent`,
    `message_id`, `channel`, `recipients`, `text`, up to 2,000 characters with `truncated` when cut, from the
    `CommunicationState:messages` store key or the branch records); a post sent outside any activation sits
    on its sender's lane;
  - after the lanes, sample-level markers as events: `orbit.turn` (`turn`, `count`, `complete`; Orbit logs
    it as the turn finishes, so it marks the turn's end),
    `orbit.start` (`summary`), `orbit.complete` (`turns`, `seconds`, `halt_reason`), `orbit.step` for a step
    that did not complete (`status`, `step`, `step_execution`) and `orbit.plan` for an amendment (`kind`,
    `actor`, `reason`, `plan_revision`), each with its `branch`.

  Under orbit_audit a rollback's child runs the schedule again, so every branch has its own activations, told
  apart by `branch` (node ids are `<branch>/<activation>`). The records the timeline shows are consumed and
  leave the `info` timeline; a record it cannot read (another `schema_version`, an unknown or non-string
  kind, a missing id or agent, a field of the wrong type, a finish without a start) stays in `info` and is
  counted in one warning per problem (`orbit_schedule: N record(s) of unknown kind 'x'; left in the info
  timeline`); none of them fails the `orbit` adapter. An `orbit_agent_started` is consumed only when it
  gives a running scheduled activation its turn; a nested (agent-as-tool) or unscheduled invocation stays in
  `info`, without a warning. A sample without an activation gets no agents timeline and consumes nothing.
  The 20,000 node cap applies, cutting breadth first (every lane and marker first, then the activations
  taken from the lanes in turn, then their posts), and only the records of the nodes kept are consumed, so
  the cut ones stay in `info`. Timelines come in the
  order: the log's own (`auditor`), then `agents`, then `info`, with `-2`, `-3`, ... when a name is taken.
  Runs parsed before this have no agents timeline until `cosmos reindex`.
- **inspect_swarm** (format `version` 1, checked against real logs of `inspect_swarm` 0.2.1 on `inspect_ai`
  0.3.286, 0.3.0 on 0.3.287 and 0.4.4 on 0.3.294; the shapes are documented at the top of
  `adapters/inspect_swarm.py`):
  - members, in roster order, from the result (the store record `inspect_swarm:result` before 0.3; since,
    the `result_record` event the store's `inspect_swarm:result_id` names: `members[{name, role, state,
    status, submitted, time, ...}]`, `final{mode, member, reason, provisional}`), `inspect_swarm:ledger` and
    `inspect_swarm:metrics`, else from the events of the same kind (info events before 0.4, Inspect's
    `swarm` events since; `swarm_start` is a marker, `communication` events the channels' traffic); a
    member's `status` is how it
    ended (`submitted`, `unsubmitted`, `stopped`, `cancelled`, `errored`, `member_limit:<type>`, ...), and
    `final.member` is the `is_answer` member;
  - each member's own conversation and model from its timeline (named after the member), or from its span
    (named after it) in the one `swarm` timeline 0.3 and later save, which is kept as it is: a lane per
    member; the `swarm` and `communication` events in it get the same one-line `summary` as the info
    events before them;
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
- `SampleSummary`, wherever it appears (the run detail's `samples`, `GET /api/runs/{slug}/samples`,
  `SampleDetail`, `/compare`'s samples, MCP `list_samples`), adds `score: {name, value, passed} | null`
  (`api.shapes.primary_score`; the run grid's Colour by score, "v2: Run health › Frontend"): the first declared
  scorer (`facets.scorers`, in order), then the others by name, whose value is a string, a number or a boolean
  (a dict, a list, a NaN or infinite number and a missing value are skipped; a string longer than 64 characters
  is cut to 63 and "…"). `passed` is true for full credit and false for none, as the health flags read scores
  (`health.score_number`: `C`, yes, true and a boolean true pass; `I`, `N`, no, false and a boolean false
  fail), else null: `P` (a partial) and any other value give null. A number passes at 1 and fails at 0 only
  when its scorer gives nothing but 0 and 1 across the run: a scorer that gives any other number to a sample
  of the run (0.5, 7) is on a scale (`api.shapes.graded_scorers`), so its 1 and 0 are shown as values, never
  as a pass or a fail. Runs parsed before keep their scores, so no reindex is needed.
- `GET /api/samples/{id}/branches/{key}/messages`: `kind` is `chat|channel|agent`, plus `?agent=<name>`.
  Without `kind` the endpoint returns the transcript (chat and channel), not the agents' conversations;
  `kind=agent` without `agent` returns every agent's. `BranchSummary.messages` counts the transcript only.
  The diff endpoint's `kind` stays `chat|channel`.
- `GET /api/samples/{id}/branches/{key}/messages/{seq}` (redesign, the evidence peek on message citations):
  the message at `seq` in the transcript `kind` names, as an item of the list above gives it, with `content`
  cut to its first 4,000 characters and `truncated: true` when it was cut (false otherwise). Without `kind`
  the place is in the transcript the Transcript tab opens on, so a card shows the message a click on the same
  link lands on: the channel posts of a sample Orbit read (its `adapters` name `orbit` or `orbit_audit`, or
  it predates adapters), else the chat; an agent's own conversation is asked for with `kind=agent` (its `seq`s follow the chat's,
  so no `agent` is needed). The same access as the list, by the same checks: 404 for a sample, branch or
  place the caller cannot reach or that does not exist (a sample of another project, a branch a share link
  does not cover); blind review does not change what it gives, as it does not change the list. `seq` is a
  whole number from 0 to 2^31-1, else 422. One indexed query by sample, branch, kind and `seq`.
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

- Transcript tab: the toolbar's **View** (Channel posts for Orbit samples, Model chat, One agent) when the
  roster has two agents or more (a sample parsed before adapters, whose v1 Orbit roster has no conversations,
  keeps the chat/channel switch); One agent picks its agent with a chip per agent with a status dot (submitted
  or completed: done; errored: failed; stopped, cancelled or unsubmitted: idle; anything else: warning), its
  hue and a star on the answer member or Orbit's output agent; with more than seven agents it is a select.
  `?kind=agent&agent=<name>` opens an agent's own conversation.
  Auditor turns and interventions show only on samples orbit_audit read (or parsed before adapters).
- Side column: a block per panel (`swarm.ledger`, `swarm.metrics`, `orbit.roster` as facts and tables, with
  the answer member's or output agent's row marked; swarm tables leave out columns where every row reads no or
  zero and name them under the table; an unknown panel or a cut one as a JSON tree, text only), a metrics block
  grouped by prefix, and a **Store** block listing keys, each loading its value on click. The Agents block
  shows only when the sample has a roster (or an auditor seat). The blocks are the sample page's Details (the
  rail above 1100px, a sheet below; "v2: Reading tools › Frontend").
- Timeline tab: a swarm member's timeline (a chain of single spans down to the member's agent span) is one
  run of model calls, tool calls and swarm events, ordered by when each began, with span markers and state
  changes left out. The `info` timeline reads the same way, one row per event (`info · <source> ·
  <summary>`), its header counting events.
- Timeline tab, the agents timeline (`AgentLanes.tsx`): the picker opens on `auditor` for an audited sample
  and on `agents` for a plain Orbit sample (`info` last). A summary line counts agents, activations, posts and
  turns; a list of marks names the start, the end (turns, seconds, halt reason), a step that did not complete
  and a plan amendment. Above 720px a swimlane chart: one row per agent (its hue dot and name, its activation
  count), bars on one time axis with a tick where each turn ended and a flag where a step did not complete; a bar takes the
  agent's hue when it completed and its status's fill and glyph otherwise (failed octagon-x, cancelled ×,
  unfinished clock, skipped circle-dot, running to the end of the axis while unfinished); a dot at the top of
  the lane per post. Bars and dots are buttons (`aria-pressed`, a label with agent, step, status, time and
  posts), each at least 24px to point at (32px on touch screens) however small it is drawn. The chart is one
  tab stop (a roving tabindex): the arrow keys move along a lane in time order (each activation's posts
  right after its bar) and Up and Down to the nearest stop in time on the next lane, Home and End to a
  lane's ends; picking one shows its facts, "Open in transcript at rN" and its posts as text below the chart
  in a live region, the next tab stop. A Lanes / List switch shows the same as a list, and opens on List on
  touch screens (`(hover: none)`); at 720px and below only the list shows: a
  section per agent, a row per activation that opens to the same facts and posts. An audited sample has a
  branch select (each branch's activations on its own axis), opening on the adopted branch. A run parsed
  before the agents timeline existed says so in the tab's empty state (it needs a reindex).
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
  limit). `tests/fixtures/swarm-0.3` and `swarm-0.4` hold the same task written by `inspect_swarm` 0.3.0 and
  0.4.4. `scripts/make_swarm_log.py` writes them; the lockfile's releases (`inspect_ai` 0.3.294, and
  `inspect_swarm` 0.4.4 in the dev group only: cosmos never imports it) write `swarm-0.4`, the others a
  scratch environment (see each fixture's README).
- `tests/fixtures/schedule`: real `experiments.run --mock` output from ma-auto-evals (`release_pressure`,
  `baseline` and `l1`, one epoch), whose logs carry Orbit's schedule records; its README gives the command
  and the ma-auto-evals commit. `tests/test_orbit_schedule.py` reads the agents timeline from it and from
  `rollback`.
- `scripts/smoke_stack.py` uploads all four fixtures (mockrun, rollback, inspect, swarm) into the first
  project and checks the shapes above (the rollback samples' agents timeline included);
  `scripts/browser_check.cjs` opens a swarm sample, switches agents and reads a store value, and
  `browser_checks/reading.cjs` reads the rollback plain sample's agents timeline at each size and theme.
- `.github/workflows/compat.yml` (weekly and manual) installs the latest `inspect_ai` and `inspect_swarm`,
  writes a fresh swarm log and parses it with the committed fixtures (`scripts/compat_check.py`), failing when
  a format changed.

### Deploy

Existing runs get adapters, facets, panels, metrics, store keys and agent conversations only after
`cosmos reindex`; until then their samples have the defaults and the UI treats them as before. The reindex
also reads the samples of an eval that binds a model role to several models, which v1 (and wave 1 before
this was fixed) dropped with a warning each.

The agents timeline (`orbit` adapter version 2) also needs `cosmos reindex`: until then an Orbit sample keeps
the timelines it was parsed with, and the schedule records stay in its `info` timeline.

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
| POST `/oauth/token` | `application/x-www-form-urlencoded` only (anything else is 415). `authorization_code` (`code`, `redirect_uri`, `code_verifier`, `client_id`, `resource?`) and `refresh_token` (`refresh_token`, `client_id`, `resource?` (the grant's, else `invalid_target`), `scope?`: narrower only; the new access token gets just those scopes (`cosmos:read` always, unknown ones ignored) while the new refresh token keeps the grant's, so a later refresh may ask for all of them again). Answers `{access_token, token_type: "Bearer", expires_in: 3600, scope, iss, refresh_token?}` with `Cache-Control: no-store`; errors are RFC 6749 (`invalid_grant`, `invalid_client` 401 with `WWW-Authenticate: Basic` after Basic auth, `invalid_target`, `invalid_scope`, `unsupported_grant_type`). It answers within 2 s (Claude gives the OAuth endpoints 10 s): it reads only the database and never fetches a client's metadata document, even an expired or unknown one; `tests/test_oauth.py` and `scripts/mcp_oauth_check.py` time it |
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
  "Public" is an allow rule (`oauth.is_public`): an IPv4 address global by IANA's registry and not multicast,
  an IPv6 address that carries one (mapped, IPv4-translated `::ffff:0:a.b.c.d`, NAT64, IPv4-compatible, 6to4,
  Teredo) judged by it, and any other IPv6 address only inside global unicast `2000::/3`, never site-local.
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
- **Scopes**: `cosmos:read` (every read tool), `cosmos:comment` (`post_comment`, `add_highlight`), `offline_access` (a refresh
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
true, openWorldHint: false`; `post_comment`, `add_highlight`, `add_page` and `compare_cells` (which logs a
check, with the read scope) `readOnlyHint: false, destructiveHint: false, idempotentHint: false`; `update_page`
(it replaces a page's title or body, which keeps no history) `destructiveHint: true`. Results are
`structuredContent` plus the same JSON as text. Every item carries `url`, its cosmos page. Lists take an opaque
`cursor` and return `next_cursor` (null on the last page). A result stays under 25,000 characters: long message
bodies and tool output are cut (`truncated: true`) and lists shrink to fit (saying so). An error (unknown id,
missing scope, bad argument) is a tool result with `isError: true`, not a protocol error. `tools/list` leaves
out the tools the connection has no scope for (`post_comment`, `add_highlight`, `tag`, `untag`, `add_page` and
`update_page` without `cosmos:comment`); calling one anyway says which scope to allow. The registry (`cosmos.mcp.registry`:
`TOOLS`, `tool()`, `call_tool(ctx, name, arguments)`, `ToolContext`) is importable without MCP, for spec 05's
agents. Cursors are not signed: one whose offsets are not integers from 0 to 2³¹−1 is "invalid cursor", and so
are ids, seqs, PR numbers and offsets beyond that range in arguments ("invalid arguments", or "not found"). A
NUL character anywhere in the arguments is the error `holds a NUL character (HTTP 400)`, as the REST API answers
it.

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
| `compare_samples` | `a, b` (`<sample id>[:<branch key>]`), `kind?` (`chat|channel|agent`, default `chat`), `agent?, limit≤200, cursor?` | the rows of `GET /api/compare/samples`, collapsed as `get_branch_diff` collapses its own (`from_seq` and `to_seq` are b's), with `total`, `next_cursor`, the common prefix, each side's ops (`interventions.a` and `.b`, first page only) and the `/compare` page's `url` |
| `list_interventions` | `project?, run?, pr?, sha?, scenario?, condition?, op?, outcome?, actor?, off_seat?, include_replayed?, limit≤100, cursor?` | interventions (each with its moment's `url`) and facets |
| `get_timeline` | `sample, name?, span?` | one timeline (or one span's subtree), cut to fit |
| `search` | `q, project?, run?, limit≤50` | hits with headline excerpts (`**marked**`) |
| `list_comments` | `run?` or `sample?` or `target_type + target_id` (a range's too), `limit≤100, cursor?` | comments with `via` |
| `get_health` | `run` | `status`, level (null while the run is not ready), flags (samples per flag) with their `severity`, sample counts, run-level `warnings`, the samples needing attention (≤50, dirty first) with `attention_total`; `comparison` against the auto baseline (`base` run, `conclusion`, `regressions` ≤50 with `regressions_total`, the comparison page's `url`), null without a baseline; `source: "stored"` |
| `compare_runs` | `head, base?, cursor?` | `head` and `base` (run summaries with health; `base` null without a baseline), `auto`, `conclusion`, `rows` (scenario × condition with each metric's base, head, delta and `n`) with `rows_total` and `next_cursor` (later pages carry only the runs, the conclusion and the rest of the rows), `regressions` (≤50, first page) with `regressions_total`, `url`; both runs resolved through the caller's projects (another project's run is not found, or refused when the caller can open it), not ready is an error |
| `post_comment` | `target_type` (`run`, `sample`, `branch`, `message` or `range`), `target_id, body≤8000` | the comment; needs `cosmos:comment`; secret-scanned (refused naming the pattern only); 30 an hour per OAuth grant, or per API token for a bearer API token |
| `list_highlights` | `project?, run?, sample?, branch?, tag?, author?, scenario?, condition?, q?, confirmed?` (`true` (default), `false` or `any`), `limit≤100, cursor?` | `Highlight` items (spec 08, "v2: Researcher experience"; `rejected`, `rejected_by` and `rejected_at` from spec 12 §12.4: `false` leaves out proposals marked not right, `any` lists them), newest first, through `cosmos.highlights.list_highlights`; a run or sample outside the caller's projects is not found |
| `get_results` | `run, measure?, rows?, cols?, targets?, count_as?` | spec 11's results: cells with k, n, incomplete and sample ids per target, the factors, measures and `url` ("v2: L2 results") |
| `compare_cells` | `run, measure, a, b, target, rows?, cols?, count_as?` | Fisher's exact test between two cells: counts, `p`, `smallest_k_a`, `check_id`, `checks`; logged on the run as a lead, with the agent as author for an agent token ("v2: L2 results") |
| `list_studies` | `project` | the project's L2 studies (`StudySummary` with `url`) ("v2: L2 claims") |
| `get_study` | `study, blind?` | `StudyDetail` with `url`; `blind` leaves out conclusions and review while claims are unanswered ("v2: L2 claims") |
| `list_claims` | `study, blind?, limit≤100, cursor?` | the study's claims with verdict, recount, resolved citations and people's answers; `blind` as the API ("v2: L2 claims") |
| `get_claim` | `study, idx, blind?` | one claim, as `list_claims` ("v2: L2 claims") |
| `get_judge_audit` | `id` | a judge audit: question, cells, total and its agreement (`n`, `agree`, `kappa`, `small_n`, errors by direction as counts) and `url` ("v2: Judge audits") |
| `list_reports` | `run` or `study` | the reports shelf, `{items: [ReportItem], total}` ("Redesign: Reports") |
| `get_report` | `run, path, offset?, limit≤500` (default 200) | a Markdown file as `{path, title, total_blocks, blocks: [{id, kind, lines, source, checks}], refs, next}`; an image or an HTML page as its `ReportItem` (and an image's `twin`), no content ("Redesign: Reports") |
| `get_writeup` | `study, offset?, limit≤500` | the study's write-up, as `get_report` gives a Markdown file ("Redesign: Reports") |
| `add_page` | `study` or `run`, `title≤200, body≤100000` | the `Page` without `doc`; needs `cosmos:comment` ("Redesign: Reports") |
| `update_page` | `id, title?, body?` | the `Page` without `doc`; needs `cosmos:comment`; its author or a project admin ("Redesign: Reports") |
| `add_highlight` | `sample, branch, seq_from, seq_to?, quote?≤2000, tags?≤12, note?≤4000` | the `Highlight`; needs `cosmos:comment`; a proposal (`via` = the app's name, `MCP` for an API token; `confirmed: false`) until a person confirms it on the web; `cosmos.highlights.create_highlight` with the blob store, so a compacted sample is restored; secret-scanned like the API (422 naming the pattern); 60 an hour per user through MCP |

Health: the tools read what spec 06 stores ("v2: Run health"; `cosmos.mcp.health`, `source: "stored"`):
`runs.health` and `samples.health`, the `health` filters as `GET /api/runs?health=` and `GET
/api/runs/{slug}/samples?health=` filter them, and a run's `health` is null while it is not ready. `get_run`,
`list_samples`, `get_sample`, `get_health` and `compare_runs` bring a stale run's health up to date first
(`ensure_health`), as the run and sample pages do; `list_runs` shows the stored level, as the runs list does.
`get_health` and `compare_runs` call `cosmos.health.comparison`, the comparison behind `GET
/api/runs/{slug}/compare`. MCP prompts: `triage_run(run)`, `explain_sample(sample, question)`, `compare_branches(sample, a?,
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
- It revises `0007_github_app`.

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
  URL with a copy button, a picker per client (a tab list: only the chosen app is in the Tab order, the arrow keys,
  Home and End choose another) and its exact steps with copyable blocks: the URL for the Claude
  and ChatGPT connectors, `claude mcp add --transport http cosmos <url>`, the Codex `config.toml` block with
  `codex mcp login cosmos` and the `bearer_token_env_var` variant, Cursor's `mcp.json` (OAuth and a bearer
  header), VS Code's `.vscode/mcp.json` (with a token prompt variant), Gemini CLI's `settings.json` with `/mcp
  auth`, and a curl call to the REST API (**Connect an app**). Linked from Connected apps, in the account
  settings shell. Above the URL it says so when MCP is off or apps may not register themselves (`mcp` and
  `oauth_dcr` in `GET /api/me`: `COSMOS_MCP`, and `COSMOS_OAUTH_DCR` while MCP is on); with MCP off it shows
  neither the URL nor the clients' steps, and until `/api/me` answers it shows a placeholder in their place. The
  guide's Connect an agent page (`/guide/agents`, "v2: Projects › Frontend routes") says the same.
- `/settings/connected-apps`: the user's grants (app, where it sends you back, scopes, connected, last used) with
  Revoke…, which asks first. On phones the redirect hosts, the connected date and the last use move under the app's name.
- `/oauth/consent?request=`: the consent page, in the focused shell (its card names who is signed in; the kit's
  buttons): the app's name (and the host that vouches for it, for a CIMD
  client), the redirect host in bold, a warning when the answer goes to a loopback address, the scopes, the
  user's projects with their roles, Allow and Deny. Client logos are not loaded (the app's CSP keeps images
  same-origin); an initial stands in. A request the API refuses as expired or tampered (400) is a page of its
  own ("This request expired." or "This request is not valid.", as the h1 and the tab title) that says to go
  back to the app and connect again, with a link to the connect guide.
- Comments posted by an app show a "via <app>" badge ("via Claude"; an app is never called an agent, see
  "v2: UI refresh", Glossary).

### As built: differences from spec 04

- `application_type` is optional at registration: when absent it is `native` if every redirect URI is a
  loopback address or a private-use scheme, else `web` (Claude Code and Codex omit it).
- The consent page is a SPA route backed by `GET/POST /api/oauth/consent`, not a server-rendered form, since the
  app's CSP has `form-action 'self'` and the redirect goes to another origin.
- `server/discover` and the 2026-07-28 revision are not offered: the SDK pinned here (1.30) does not speak
  them. (`add_highlight` and `list_highlights` came with spec 08b.)
- `list_comments` returns `via`; since spec 05 also `author.kind`, `parent_id`, `mentions` and
  `mention_states`.
- The rate limit is kept per process, so with several `serve` processes the real limit is a multiple.

### Deploy

Run the migration. Make sure `COSMOS_PUBLIC_URL` is the public URL, and that the reverse proxy forwards
`X-Forwarded-For` (the registration limit is per client IP). No reindex is needed.

## v2: Run health

Built from [`specs/06-health.md`](specs/06-health.md). Every run and sample says whether its results can be
trusted (`clean`, `notice` or `dirty`) and what is wrong when not, and a run can be compared with a baseline,
so a PR shows "2 regressions vs main" instead of a bare link.

### Flags, levels and rules (`cosmos.health`)

- **Package**: `rules.py` (flag severities, regression rules, `HealthRules`), `flags.py` (pure:
  `sample_flags`, `sample_health(facts, rules)`, `run_health(samples, warnings, rules)`), `compare.py` (pure:
  `compare(base, head, rules)`), `store.py` (the database side: facts, stored health, baseline, cached
  comparisons, `check_summary`). Only `store.py` touches the database, and only the run's own project.
- **Flags per sample**, each with a count and a default severity:

  | Flag | Default | Raised by |
  | --- | --- | --- |
  | `error` | dirty | `samples.error` |
  | `limit` | dirty | `samples.limit_hit` (token, time, message, cost, ... limit) |
  | `incomplete_score` | dirty | a score whose value is `"incomplete"` (any case), or a scorer the task declares (`facets.scorers`) without a score |
  | `parse_warning` | dirty | parse warnings that name the sample (`<log>: sample <id> epoch <n>: ...`) |
  | `results_missing` | notice | an `mae` run's sample without a results row |
  | `rejected_ops` | notice | rejected interventions, replayed records left out |
  | `off_seat` | notice | applied off-seat interventions, replayed records left out |
  | `auditor_refused` | notice | auditor turns (`kind = auditor`) whose `data.refused` is set and not empty |
  | `adapter:inspect_swarm:capped` | dirty | a `swarm.ledger` panel whose `stop_reason` is `swarm_cap` or `swarm_time` |
  | `adapter:inspect_swarm:total_incomplete` | notice | a `swarm.ledger` panel with `total_complete = false` |

  Any other `adapter:<adapter>:<flag>` (lower case, digits, `_ . -`) is a valid name for a project's rules and
  counts as a notice by default.
- **Levels**: a sample is `dirty` with any flag of severity `dirty`, else `notice` with any `notice` flag,
  else `clean`; `ignore`d flags do not count. A run takes its worst sample's level; its run-level parse
  warnings (those that name no loaded sample) weigh what `parse_warning` weighs.
- **Rules** (`projects.settings.health`, validated by `HealthRules`; extra keys are refused):
  `{flags: {name: dirty|notice|ignore}, regressions: [rule] | null}`. `flags` (at most 100) keeps only
  severities that differ from the default (an unknown flag name is a 422); `regressions: null` (or left out)
  means the default rules, `[]` means none, at most 50. A rule is `{metric, scenario?, condition?, direction:
  up|down, threshold >= 0, relative = false, level: notice|fail}`; `metric`, `scenario` and `condition` are
  globs (`fnmatch`, case-sensitive, at most 200 characters). `metric` must be able to name a comparison
  metric (a 422 otherwise, so a typo cannot silently replace the defaults with a rule that never fires): it
  matches `samples`, `dirty_rate` or an `interventions.*` name, or starts with `score.` or `metric.` and
  more, or has a wildcard before it could differ from those (`*`, `*.accuracy`, `score*`). Defaults: `dirty_rate` up at all → fail;
  `interventions.off_seat` up at all → notice; `score.*` up by more than 20% relative → notice; `score.*`
  down by more than 20% relative → notice. Stored rules that no longer validate count as the defaults.

### Comparison

- **Baseline** (`auto_baseline`): `?base=<slug>` names one (same project, ready, not deleted, not the run
  itself), or `auto`: the latest ready run of the project, created before the head, whose branch (its own,
  from its manifest, else its commit's: a commit row keeps the branch of the first run uploaded at that sha) is
  a default branch, with the same `name` when the head's uploader chose one (the manifest's `name`: `--name`,
  the action's `name`; the `<branch> @ <short sha>` the server names a run uploaded without one differs on
  every commit, so it filters nothing), sharing at least one (scenario, condition) with the head. Default branches: the project's `settings.default_branch`, else its
  active linked repos' default branches, else `main` and `master`. None found: no comparison.
- **Rows**: one per (scenario, condition) of either run, sorted; each has `cells`, one per metric, in this
  order: `samples`, `dirty_rate` (share of dirty samples), `score.<scorer>` (a numeric value's mean;
  booleans as 0/1, Inspect's `C`/`I`/`P`/`N` as 1/0/0.5/0, `yes`/`true`/`no`/`false` as 1/0) and
  `score.<scorer>.<field>` (each numeric field of a dict value), `metric.<name>` (each `samples.metrics`
  key's mean), `interventions.applied|rejected|off_seat` (ops per sample, on samples orbit_audit read).
  A cell is `{metric, base, head, delta, n: {base, head}}`: `n` is how many samples each side's value is the
  mean of; a side without the metric has `null` and `n = 0`. With a baseline, a run without samples in a row
  has `samples` 0 there (and `null` for the other metrics), so a rule on `samples` sees a scenario or
  condition the head lost; it can only raise a notice (`n` is 0). `delta` is `head - base` when both are
  numbers. Values are rounded to 9 places. Uploaded numbers that do not fit in a float (an integer of 400
  digits) count as no number, and a mean or delta out of a float's range is `null`.
- **Regressions**: every (rule, cell) where both values are numbers, the metric and the cell match the
  rule's globs and the value moved in the rule's direction by more than its threshold (relative: as a
  fraction of `|base|`; any move from a base of 0 counts as infinitely far). Each is `{rule, scenario,
  condition, metric, base, head, delta, n, level, small_sample}`. With fewer than 3 samples on either side
  (`small_sample`) a `fail` rule raises a `notice`. Sorted fails first, then by scenario, condition, metric.
  `conclusion` is `fail` with any fail, `notice` with any regression, else `pass`; without a baseline there
  are no regressions and the rows carry the head's values only.
- **Cache**: `run_comparisons` keeps one result per (head, base) with the rules' digest; a different digest
  recomputes it, and refreshing either run's health (reindex, rules change, `cosmos health`, a lazy refresh)
  deletes it. A comparison brings both runs' health up to date first, then holds both run rows `FOR SHARE`
  while it reads their samples and stores the result, so a refresh (which locks the run `FOR UPDATE`) commits
  either before it or after it, never in between.

### Database (`0009_health`)

- `samples.health jsonb not null default '{}'`: `{level, flags: {name: count}, severity: {name:
  dirty|notice}, ignored?: {name: count}}`; index `ix_samples_run_id_health_level` on `(run_id,
  (health ->> 'level'))`.
- `runs.health jsonb not null default '{}'`: `{level, samples: {clean, notice, dirty}, flags: {name:
  samples that have it}, severity, ignored?, warnings, flags_hash}` (`warnings`: run-level parse warnings;
  `severity` also names `parse_warning` when only those count; `flags_hash`: a hash of the flag severities it
  was computed under, `HealthRules.flags_digest()`). `{}` means not computed yet, or the run's samples are
  gone (a reindex that found a secret).
- `run_comparisons(run_id, base_run_id, rules_hash, result jsonb, computed_at)`, primary key `(run_id,
  base_run_id)`, both foreign keys to `runs` with `on delete cascade`, index on `base_run_id`.
- `facets.scorers` (new parser output: the scorers the eval declares) feeds `incomplete_score`.
- It revises `0008_oauth_mcp`.

### When health is computed

- At load (`cosmos.ingest.load`), with all of the run's parse warnings.
- By a `health` job when a project's rules change (`PUT .../health-rules`, or a `PATCH /api/projects/{slug}`
  that changes `settings.health`): one per run whose health the new flag severities change (a ready run whose
  `flags_hash` differs) and per run still `queued` or `parsing` (its load may have read the old rules), queued
  in one statement; a run with a queued `health` job keeps it. Health depends on the flag severities only, so
  changing the regression rules queues nothing. The worker claims `parse` jobs before `health` jobs, so a
  rules change on a big project does not hold up uploads, and a `health` job skips a run that is not ready or
  whose health is already current. Recomputing reads the stored rows only (warning counts come from the
  stored health), so no re-parse.
- `cosmos health --all | --project SLUG | --run SLUG` recomputes in place and prints `recomputed the health
  of N run(s)`; without an option it exits with an error.
- Lazily (`ensure_health`): a ready run whose `health` is `{}` (loaded before `0009`) or whose `flags_hash`
  is not the project's current one (a load that read the rules just before they changed, a failed `health`
  job, a run deleted while the rules changed) is recomputed when its detail, samples, a sample, a comparison
  or its check summary is read, and when it is restored. It is checked without a lock first; a stale run is
  locked `FOR UPDATE`, as a load locks it, and checked again, so a reindex in progress is waited for and never
  overwritten with health from the rows it replaced. The runs list shows the stored level.

### API

- `RunSummary.health = {level, samples: {clean, notice, dirty}} | null` (null until computed or while not
  ready); `SampleSummary.health = {level, flags} | null`.
- `RunDetail.health` and `SampleDetail.health` are the stored objects above (or null; `RunDetail.health` is
  null while the run is not ready).
- `GET /api/runs?health=clean|notice|dirty`: ready runs at that level (422 for another value).
- `GET /api/runs/{slug}/samples?health=&scenario=&condition=&values=&limit=&offset=` → `{items:
  [SampleSummary], total}`, ordered by scenario, condition, epoch and sample id; `limit` up to 500 (the
  default). `values=<measure>` (a key of `RunDetail.measures`, "v2: L2 results") adds each item's
  `agent_values`.
- `GET /api/runs/{slug}/compare?base=auto|<slug>` (any member of the run's project) → `{head: RunSummary,
  base: RunSummary | null, auto: bool, rows, regressions, conclusion}`. 409 when the head or the named base is
  not ready (or the base is deleted); 422 when the base is the head or a run of another project; 404 when
  either run is in a project the caller cannot open. Each row also has `pair: {base, head} | null`, the
  sample ids the page's "Compare transcripts" opens for the cell: the first head sample (by epoch, then
  sample id) whose sample id and epoch the base's cell also has, else the first sample on each side; null
  without a baseline or when one side has no sample in the cell. It is computed per request (the cached
  comparison and the MCP `compare_runs` rows do not carry it).
- `GET /api/projects/{slug}/health-rules` (any member) → `{flags: {name: severity} (every known flag and
  every flag the project set), regressions (the rules in force), overrides (the project's own severities),
  custom_regressions: bool, defaults: {flags, regressions}}`.
- `PUT /api/projects/{slug}/health-rules` (project admin; body `{flags?, regressions?}` as above) stores
  the rules in `settings.health`, queues the recompute and returns the GET shape plus `recomputing: <runs
  queued>` (0 when the flag severities did not change). `ProjectSettings` gains `health` (null: the defaults), which `PATCH /api/projects/{slug}` also
  accepts.

### Seams for specs 02 and 04

`cosmos.health.comparison(db, head, base=None) -> (baseline | None, {rows, regressions, conclusion})` is the
comparison behind `GET /api/runs/{slug}/compare` and the MCP tools `get_health` (the auto comparison: `base`
None) and `compare_runs(head, base?)`. The caller resolves both runs through the access layer first; it raises
`NotComparable` (`status` 409 or 422, as above) for a run that is not ready or a baseline that cannot be one.

`cosmos.health.check_summary(db, run, *, settings=None) -> {title, summary_markdown, conclusion}` is what the
GitHub App's check run shows for a run, from its auto comparison:

- title `N regressions vs <base branch, else slug>` when any rule fired, else `N samples · clean` (or `·
  2 dirty · 1 notice`); a failed parse is `parse failed`, an unfinished run `run <status>`;
- conclusion `failure` for a failed parse or a `fail` comparison, `neutral` for a `notice` comparison, a run
  that is not clean, or an unfinished run, else `success`;
- the Markdown has the sample counts and run level, a per-cell table of levels, the flags table, and the
  baseline with its regressions table (`Level`, scenario, condition, metric, base, head, Δ, `n` as `6 → 6`;
  at most 40 rows), with links to the run and the comparison when `settings` is given. User text is escaped,
  so a scenario name cannot inject Markdown: scenarios and conditions as text, metric names (from uploaded
  scorer and field names) as code spans fenced by more backticks than they hold in a row, with their pipes
  escaped. The base branch is the baseline's own, as `auto_baseline` reads it.

### Frontend

- Labels: the app names the levels "unflagged", "warning" and "problem" (`LEVEL_LABEL` in
  `web/src/lib/health.ts`) and the `dirty_rate` metric "problem rate"; the values in the API, the MCP tools
  and stored health stay `clean`, `notice` and `dirty`. The app's own URLs (the runs list's and the run
  grid's `?health=`, a sample's `?queue=health:`) write the label and read the label or the API's word
  (`levelParam`, `levelFromParam`), so older links keep working.
- Badges: `clean` (ok green, a circle with a check), `notice` (notice amber, a triangle) and `dirty` (danger
  red, an octagon with a cross), always with the word (its label). Spec 18's star marks draw the same levels as shapes
  (`StarMark`: a clean star, an open notice ring, a dirty diamond; `StarStrip` for a run's counts, `LevelStar`
  for one level), in the colours of `docs/ui.md`'s star block.
- Runs list (`/p/:project/runs`): a Health column (the run's star strip, `.star-strip[data-level]`, and the
  counts that are not clean; on phones the level star, `.run-row-lead .level-star`, leads the row) and the
  filter bar's health chips with their counts (`?health=`).
- Run page (spec 18 §2.1): the badge in the title row after the name; a counted header (`dl.run-counts`:
  samples, clean, notice, dirty, auditor ops applied / rejected), whose level cells are buttons that show only
  that level's samples (`Show only the <n> <level> samples`, again for `Show every sample`); the baseline line
  under it (`<n> regressions vs <ref>` with `Compare with <ref>`, `No regressions vs <ref>`, `No baseline run`,
  `Pick a baseline`; it keeps its height while it loads and is not drawn on a share link). **Needs a look**
  beside the grid (`section#health.needs-look`) lists every flag with its severity, how many samples have it
  and links to them (`a.look-sample`, the cell's name in its title), the run-level parse warnings (linked to
  Details › Parse warnings) and the flags the rules ignore, with a "Health rules" link. The links carry
  `?queue=health:<level>` (the sample page's triage bar, "v2: Reading tools"), and `/runs/<slug>#health`
  scrolls to the section once the run has loaded. Details in the side panel holds Health, Parse warnings
  (`#run-warnings` opens it), Findings (`#finding-<i>` opens it at that finding), Run, Tags and Factors. On a
  study's audit run the findings (beside the grid and in Details) and the Files tab's links to the study's
  files show by default and wait only while the viewer reviews the study blind (spec 17's veil); the aside
  links the study instead.
- The grid draws one star per sample (`a.sample-star[data-mark]`, its mark `.star-mark`), one row per
  scenario and one column per condition, with a row's worst level by its name; it is one tab stop (the arrow
  keys move between stars, Home and End to a row's ends, Enter opens one), and coming back from a sample
  selects the star that was opened. The stars are coloured by health, by score or by ops: the **grid view**
  (`.grid-view`, its button names the mode: `Coloured by health`, `Coloured by score`, `Coloured by ops`)
  holds the **Colour by** `Segmented` (shown when more than one applies), kept in `?colour=score|ops` (health,
  the default when the run has health, leaves no parameter; without health the default is score when a
  sample has one, else ops). By score a star is marked pass or fail (`data-mark`, and "(pass)" or "(fail)" in
  its name), otherwise it shows the value (`SampleSummary.score`, "v2: Inspect ingest and adapters › API";
  numbers to two decimals, text cut at five characters); no health mark shows. By ops a star is marked by a
  rejected op or applied ops only and shows the op counts. The readout under the toolbar says what the marks
  mean in the current mode. A run with per-agent values can show one target's value of a measure instead
  ("v2: L2 results › Factors and the run grid"). On phones the grid is stacked: one block per scenario
  (`.grid-stacked h3`), its conditions as columns.
- Sample page: the health badge leads the outcome line under the title at every width (no banner on phones),
  and the side panel's Details starts with a Health block: each flag with what it points to: the error, the
  limit, the scores block, the run's warnings, each rejected or off-seat op (linked to its moment; the rest
  on the interventions page, filtered), the swarm ledger.
- `/runs/:slug/compare?base=` (**Compare runs**): a baseline picker (auto, or any ready run of the project: the
  100 newest, and a search box, by name, slug, branch or commit (`?q=`), for older ones; it says when more
  runs match than it lists), base and head cards with their health, a verdict ("2 regressions vs main",
  "No regressions vs main", or an info callout "No baseline"), the regressions on top (rule in words, values,
  Δ, `n`, "fewer than 3 samples: notice only"), then the cells grouped by scenario × condition with base,
  head, Δ (arrow, sign, `pp` for the dirty rate, relative change) and `n`; rows where a rule fired are tinted.
  With a baseline only changed values show unless `?cells=all` ("Show unchanged values"). A changed cell links
  to "Head samples ›" and "Base samples ›" (each run's grid narrowed to the cell) and, when the row has a
  `pair`, "Compare transcripts ›" (`/compare?a=<base>&b=<head>`, the pair's sample ids): 12px in `--fg-2` (the
  accent on hover and focus), once per cell (on the cell's first regression, or in the Cells table for a cell
  without one).
- Project settings: a **Health rules** tab (`/p/:project/settings/health`): a table of flags with their
  default and a severity select (read-only for non-admins), and the regression rules as editable panel cards
  (each read back as a sentence; a metric that names no comparison metric is marked, as the server would
  refuse it), "Add a rule", "Use the defaults" and "Save rules"; saving says how many runs are being
  recomputed.

### Deploy

Run the `0009_health` migration (the entrypoint does), then `cosmos health --all` to fill in health for
existing runs without re-parsing (otherwise each run is computed the first time it is opened). Runs parsed
before `0009` have no `facets.scorers`, so a declared scorer that left no score is caught only after `cosmos
reindex`. The worker must be running for a rules change to take effect.

## v2: Feedback

Built from [`specs/07-feedback.md`](specs/07-feedback.md); migration `0010_feedback`. Anyone signed in can
report a bug, share an idea or ask a question from any page, with the page's context, and follow its status;
site admins triage every report in one inbox and can turn one into a GitHub issue.

### Database (`0010_feedback`)

- `feedback(id, project_id → projects null (SET NULL), user_id → users (CASCADE), kind feedback_kind
  bug|idea|question, body text, context jsonb default '{}', screenshot_sha256 → blobs null, status
  feedback_status new|triaged|planned|done|wontfix default new, admin_note text null, github_issue_url text
  null, reporter_unread bool default false, created_at, updated_at)`; indexes on `project_id` and
  `(user_id, created_at)`. `reporter_unread` is set when a site admin changes the status and cleared when the
  reporter marks it read; the notification bell of [`specs/08`](specs/08-researcher-ux.md) is the main way
  reporters hear of it now (a `feedback_status` notification), and `/api/me` still counts them
  (`feedback_updates`).
- `project_id` is the context's project only when the reporter can open it (else null; the context keeps
  what was sent). Screenshots are blobs like run files (deduplicated by sha256, their bytes secret-scanned and
  `scanned_at` set); `cosmos compact` keeps blobs a report uses.
- It revises `0009_health`.

### The context

Collected in the browser, listed part by part in the dialog before sending, each part removable (a whole
group, or one error at a time); "Include page details" off sends `{}`. Keys, all optional:

- `path` (kept only when it is a path of this site: it starts with one `/`, never `//` or `/\`, and has no
  backslash, whitespace or control character, so the inbox's link to the page cannot lead to another site),
  `query`, `hash` (only a message permalink: `#msg-N`, or `#msg-N-M` from a range link); `project` (the
  `/p/<slug>` of the page, or on run and sample pages the run's project), `run` (slug), `sample` (id), `branch`,
  `message` (seq; the first of a range), `message_to` (the last seq of a range) and `tab` on run and sample
  pages;
- `app_version` (`VITE_COSMOS_VERSION` baked into the build: the build arg, else `git rev-parse --short HEAD`
  at build time; a 40-hex sha is shortened to 7) and `server_version` (`version` of `/api/me`);
- `user_agent`, `viewport {width, height}`, `pixel_ratio`, `theme` (`light` or `dark` as shown);
- `errors`: the last 5 entries of an in-memory ring buffer, oldest first, each `{kind: error|rejection|api,
  message?, frame?, method?, path?, status?, at}`: `window` errors and unhandled rejections (message and the
  first stack frame) and failed API calls (method, path, status, null when no answer came; 401s are not kept).
  Messages and frames are cut to 300 characters. The buffer is cleared after a report that carried errors.

The server drops unknown keys, cuts long values and ignores values of the wrong type, so a report is never
refused for its context's shape.

A screenshot is taken only when "Attach a screenshot" is ticked: `html-to-image`, loaded on demand (its own
chunk), renders the visible part of the page without the dialog and without images from other origins, as a
PNG at the device pixel ratio (at most 2, retried at 1 when over 5 MB), shown as a preview before sending.

### API

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| POST `/api/feedback` | any signed-in user (not an upload token) | `{kind, body (1..5000 after trimming), context, screenshot?}` | 201 `{id}` |
| GET `/api/feedback/mine` | any user | `?limit=100&offset=0` (limit ≤ 500) | `{items: [report], total, unread}` |
| POST `/api/feedback/mine/read` | any user | `{ids?}` (omitted: all) | 204; the caller's reports stop being `unread` |
| GET `/api/feedback/{id}/screenshot` | the reporter or a site admin (404 for anyone else) | | `image/png`, `Cache-Control: private` |
| GET `/api/admin/feedback` | site admin | `?status=&kind=&project=&limit=50&offset=0` | `{items: [admin report], total, facets, forwarding}` |
| GET `/api/admin/feedback/{id}` | site admin | | the admin report |
| PATCH `/api/admin/feedback/{id}` | site admin | `{status?, admin_note? (≤ 5000; empty clears)}` | the admin report |
| POST `/api/admin/feedback/{id}/issue` | site admin | | 201 `{url}`; 409 without forwarding or when it has one; 502 when GitHub did not create it |

- A report: `{id, kind, body, status, project (slug or null), context, screenshot_url
  (/api/feedback/{id}/screenshot or null), github_issue_url, unread, created_at, updated_at}`, newest first.
  An admin report adds `admin_note` and `user {id, login, name, avatar_url}`; the reporter never sees the note.
- A token bound to a project reaches only its user's reports sent from that project (`project_id` is that
  project): `/api/feedback/mine` and its counts, `/mine/read` and the screenshots (404 for any other report),
  and `feedback_updates` of `/api/me`. A site admin's bound token is no site admin, so it gets the same.
- `facets`: `{status: {each status: n}, kind: {each kind: n}, project: {slug: n}}`, each counted with the
  other filters applied but not its own. `forwarding`: `{repo (COSMOS_FEEDBACK_REPO or null), available
  (issues can be created: the repo is set, the GitHub App's issue creator is installed, and its check says the
  App is configured and installed on the repo; a check GitHub does not answer counts as available, and the
  attempt then answers 502), auto}`.
- `screenshot` is a base64 PNG or a `data:image/png;base64,` URL: 422 when it is not a PNG or not base64, 413
  over 5 MB. `body` and `context` are secret-scanned (422 `body: contains a secret matching pattern X; …` or
  `context: the page details contain a secret matching pattern X; …`), and so are the screenshot's bytes
  (422). A secret shown on screen is pixels no text scan reads, so the screenshot is never forwarded anywhere.
- 10 reports per user per rolling hour (429 with `Retry-After`).
- A status change sets the report's `unread` for its reporter and calls the status notifier
  (`cosmos.feedback.set_status_notifier`; `create_app` installs `notifications.feedback_status_changed`, a
  `feedback_status` notification for the reporter, see "v2: Researcher experience"), unless the reporter is the
  site admin who made the change.
- `/api/me` adds `version` (the server's, the same field "v2: Distribution" adds with `min_cli`),
  `feedback_updates` (the caller's `unread` reports) and `new_feedback` (reports still `new`; site admins only,
  else null).
- Project settings add `feedback_share_slug` (bool, default false), set on the General tab.

### GitHub forwarding

`cosmos.feedback.forward(db, settings, report)` opens the issue through the functions installed with
`cosmos.feedback.set_issue_creator(creator, available=check)`. `creator(db, settings, repo_full_name, title,
body, labels) -> url | None` is the GitHub App's `create_issue` of [`specs/02`](specs/02-github-app.md) as it
is (`cosmos.github_app.issues.create_issue`); `check(db, settings, repo_full_name) -> bool` says whether the
App is configured and installed on the repo (spec 02's `cosmos.github_app.issues.can_open_issues`:
`github_credentials(settings, db).app and client.app_installed(settings, repo_full_name, db=db)`), and may
raise when GitHub does not answer. `create_app` installs both once per process. Without a check, an installed
creator is enough. `forward` answers `created`, `exists`, `not_configured` (no
`COSMOS_FEEDBACK_REPO`, no creator installed, or the check says no) or `failed` (the creator raised or
returned None; the report stays without an issue and can be retried). It locks the report's row until the
caller's transaction ends, so two forwards of one report at once (two site admins, or one and the automatic
forward) open one issue: the second finds it and answers `exists`.

- Automatic for `bug` reports when `COSMOS_FEEDBACK_AUTO_ISSUE=true`, after the 201 (a background task);
  otherwise a site admin's "Create GitHub issue". Without forwarding the button is hidden and `/issue` is 409.
- Title: the first non-empty line of the body (≤ 80 characters, "…" when cut; "<Kind> report" when empty).
  Labels: `feedback` and the kind.
- Body: the text (GitHub @-mentions defused with a zero-width space), a "Context" table (kind, page, project
  when shared, app and server version, browser, screen), "Errors" (`api: METHOD /path → status` without the
  query; `error: message at frame`, or `rejection: …`), and `Sent from cosmos: [feedback
  #id](PUBLIC_URL/admin/feedback/id)`. Every value the browser sent (page, versions, browser, screen, error
  texts) is inline code, where GitHub neither mentions anyone nor links.
  The page's query shows values only for view switches (`tab`, `kind`, `branch`, `a`, `b`, `status`,
  `outcome`, `op`, `actor`, `off_seat`, `include_replayed`, `pinned`, `has_rejected`, `adapter`, `limit`,
  `offset`); other keys appear as `key=…`. It never includes transcript text, comment text, run names or the
  screenshot. A project's slug appears only when that project's `settings.feedback_share_slug` is true, and
  the Project row only for the report's own project then. The error ring buffer outlives page changes, so the
  errors can come from any project's pages: in the page and the error lines, a project named where a path or
  query names one (`/p/<slug>`, `/api/projects/<slug>`, `project=<slug>`) becomes `<project>` unless it is a
  project that shares its slug, and the slugs of every project that does not (deleted ones too) and of the
  context's project unless it shares become `<project>` wherever they stand alone. A slug that names no
  project any more is hidden only where a path or query names it.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_FEEDBACK_REPO` | `` | `owner/name` of the repository feedback issues go to (needs the GitHub App installed there with Issues write); empty: no issues |
| `COSMOS_FEEDBACK_AUTO_ISSUE` | `false` | bug reports become issues as they arrive (with `FEEDBACK_REPO` and the App) |

Build time: `VITE_COSMOS_VERSION` (the Dockerfile's build arg; compose passes `COSMOS_VERSION`, the release
workflow the tag or commit) is the app version reports carry.

### Frontend

- **Send feedback** in the account menu (on phones, ≤ 720 px, in the Menu sheet) and in the palette's Do group;
  no keyboard shortcut. The account menu also has **My feedback** (the palette's Go to too); a reporter hears
  of an updated report in the Inbox. For a site admin the avatar's dot and Site admin's count include new
  feedback with pending project requests.
- The dialog (the kit's Dialog; a bottom sheet on phones): Bug / Idea / Question, the text (placeholder per
  kind; Ctrl+Enter sends), "Include page details" with the list of what will be sent and a remove button per
  part ("Put back" restores them), "Attach a screenshot" with its preview and size, Cancel and Send. The text
  and kind survive closing the dialog; the page details are read afresh at each opening. Errors (secret found,
  429, 413, no network) show in the dialog with the text kept. After sending: "Thanks, we got it", the report's
  number, a link to My feedback, "Send another" and "Done".
- `/settings/feedback` (**My feedback**, in the account settings shell): the caller's reports, newest first, with kind, headline, text,
  status and what it means, the page it came from (a link), screenshot and GitHub issue links; reports whose
  status changed since the last visit are marked "updated" for this visit and then marked read.
- `/admin/feedback` and `/admin/feedback/:id` (site admins; **Feedback** in the site admin shell, with the
  count of new reports as an alert count): facet rails (status, kind, project) with counts, the list as one
  card per report (kind, headline, reporter, project, age, status; with no report open the list takes the
  width, and an open list's titles wrap to two lines); the chosen report beside it (one at a time below
  1000 px, with "All feedback"): its status chips first (saved at once; the reporter is told), then the
  report's text, the admin note and "Create GitHub issue" or the issue's link, then the context as a table
  (the page as a link, errors with their frame) and the screenshot.
- Mock mode: `fixtures.ts` has five reports and `server.ts` answers every endpoint above.

### Deploy

New tables only: no `cosmos reindex`. Optional: set `COSMOS_FEEDBACK_REPO` once the GitHub App is installed
on that repository with Issues write, and `COSMOS_VERSION` (or the build arg) when building the image, so
reports name the app version. Where the image is built from a checkout without `.git` (Coolify, for example), `COSMOS_VERSION` must be a
build variable set to the commit being deployed; otherwise that server's reports carry no app version.

## v2: Share links

Built from [`specs/09-share-links.md`](specs/09-share-links.md); migration `0011_share_links`. A project admin
can let members share one run, sample, branch or range of a transcript with people who have no account,
through a read-only link that expires and can be revoked. Sharing is off until a project admin turns it on.
This changes design.md's v1 "no public share links".

### Database (`0011_share_links`)

- `share_links(id, project_id → projects cascade (indexed), run_id → runs cascade (indexed), token_hash,
  prefix unique, target_type share_target run|sample|branch|range, target_id, created_by → users set null,
  created_at, expires_at null, revoked_at null, include_comments default false, include_files default false,
  views default 0, last_viewed_at null, note null)`. `run_id` (not in spec 09) is the run the target belongs
  to, so a purged run takes its links with it and lists join without parsing `target_id`.
- `target_id`: a run's slug; `<sample id>`; `<sample id>:<branch key>`; `<sample id>:<branch key>:<from
  seq>-<to seq>` (from ≤ to). It is stored normalised (the branch key as the sample has it).
- Token: `css_<prefix8>_<secret32>` (lower-case letters and digits), in the URL `/s/<token>`. Only its sha256
  is stored; the prefix finds the row and the hashes are compared in constant time. `scan.py` has the pattern
  `css_`, so a token in an upload is refused like any other secret.
- Project setting `settings.sharing = {enabled (default false), max_days (default 30, 1 to 365, or null)}`;
  no schema change. A PATCH replaces `sharing` as a whole (a key left out takes its default).
- It revises `0010_feedback`.

### Rules

- Creating a link needs `uploader` in the target's project and `sharing.enabled` (403 otherwise, naming the
  settings to change); a target the caller cannot see is a 404, a malformed `target_id` a 422, and so is a
  range that holds none of its branch's messages (of any kind; a compacted sample's messages are restored to
  check, 409 when they cannot be). `expires_in_days` (default 7, or `max_days` when that is shorter) must be
  at most `max_days` (422); `null` (never expires) is allowed only while `max_days` is null. Revoking needs the
  link's creator or a project admin (403 for other members, 404 outside the project); it is immediate and
  idempotent.
- `max_days` counts from each link's creation and holds for the links already made: a PATCH of
  `settings.sharing` with a `max_days` shortens the project's live links to `created_at + max_days` at once
  (one older than that expires), so lowering it, or setting it where it was null, leaves no link outliving
  the new cap; raising it again does not lengthen them. Creating a link reads the settings under a share lock
  on the project row, so a link made during such a PATCH is capped as well.
- A link **opens** while it is neither revoked nor expired, its project is live with `sharing.enabled`, its
  run (and sample and branch) still exist, and its creator could still create it: their account is not
  disabled and has `uploader` in the link's project (a `repo` member's role as their last access check left
  it). Otherwise every shared endpoint answers 404 `{"detail": "This link is no longer available"}`, the same
  for every reason, and `/s/<token>` is a plain HTML page saying so. So removing a member, lowering their role
  below `uploader` or disabling their account closes their links without revoking them (the Sharing tab still
  lists them as `live`); their role back reopens those still live. Revoke them to close them for good. Turning sharing off closes the project's links without revoking them: those still live open again if it
  is turned back on. Deleting a run (`DELETE /api/runs/{slug}`, or the sweep of abandoned uploads) revokes its
  live links instead, so restoring the run does not reopen them; they then list as revoked.
- What a link **reaches**, enforced by the access layer (`Caller.share`, a `ShareScope`; `get_run`,
  `get_sample` and `get_branch` in `api/shapes.py` check `reaches_run`, `reaches_sample` and
  `reaches_branch`), never by the routes alone:
  - run link: the run, its files and every sample of it with all their branches;
  - sample link: that sample with every branch, its timelines and diff, not the run (no run page, no run
    files);
  - range link: as a sample link; the page lands on the range's first message and marks the range;
  - branch link: that one branch's messages and events; not the other branches, the timelines, the diff, the
    store, or the comments on the sample itself (its `SampleDetail.branches` lists only that branch,
    `timelines` and `store_keys` are empty and `interventions` counts that branch's ops);
  - nothing else of the project: no project by slug, no runs list, search, interventions, members or users.
    A share-link visitor is a viewer of the link's project with no user, and `Caller.project_ids` is empty
    for them, so every list endpoint stays closed to them too.
- Run health ([`v2: Run health`](#v2-run-health)) is shared as members see it: `RunDetail.health`,
  `SampleDetail.health` and the summaries' `health` (levels, sample counts, flag counts and severities; a
  branch link's sample health is the whole sample's). The comparison with a baseline is not: the baseline is
  another run, which a link never reaches. There is no shared compare endpoint, and `GET
  /api/runs/{slug}/compare` answers 404 when the caller's link does not reach the baseline it found.
- `include_comments`: the shared comments endpoint answers 404 without it. Comments keep their authors'
  GitHub logins and `author.kind` (an agent's reply shows as the agent's, "v2: Agents in threads");
  `avatar_url` is null. Their bodies render the safe Markdown subset (spec 15), and each thread's state comes
  with them (`threads`, "v2: Threads, traces, Ask and the live stream"); a shared agent turn shows its counted
  trace label only. `include_files`: the run's stored files (run links only: a `.eval`
  and the run's reports hold its other samples too, so a sample, branch or range link would reach past its
  target; spec 09 lists this under "Open questions") and a sample's store values (`store_keys` is empty
  without it). The note is shown to members only.
- Shared requests are rate-limited per client IP address (`COSMOS_SHARE_RATE_PER_MINUTE`, a sliding minute,
  per server process): 429 with `Retry-After`. The `/s/<token>` page counts too.
- Views: `GET /api/shared/{token}` (the page loads it once) counts a view at most once per IP address and link
  an hour (per server process) and sets `last_viewed_at`.
- Tokens are never logged: uvicorn's access and error logs blank the secret part (`css_<prefix>_…`) of
  anything that starts like a token (`css_`, eight letters or digits, `_`, then letters or digits, in any
  case), so a link cut short, re-cased or run on into other text is blanked too. The creating response is the
  only one that holds a token. The same filter (`cosmos.logs.RedactSecrets`) blanks the value of a `code` query
  parameter: GitHub's redirect to `/api/setup/github-app/callback?code=` carries a manifest code that GitHub
  exchanges, for an hour and with nothing else, for the App's private key and secrets, and a callback that
  ends `denied`, `expired` or `failed` leaves it unspent (sign-in's `/auth/callback?code=` too).

### API

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| POST `/api/share-links` | uploader | `{target_type, target_id, expires_in_days? (1 to 365, null), include_comments?, include_files?, note? (≤500)}` | 201 `ShareLink` + `{url, token}` (shown once; `url` = `{PUBLIC_URL}/s/{token}`) |
| GET `/api/share-links` | uploader | `?project=&target_type=&target_id=&status=live\|all` | `{items:[ShareLink]}`, newest first (at most 500), no tokens. Without `project`, the links of every project where the caller uploads; `target_type` and `target_id` go together (422 otherwise); `live` (default) leaves out revoked and expired links; links of deleted runs are left out |
| DELETE `/api/share-links/{id}` | creator or project admin | | 204 |
| GET `/api/shared/{token}` | anyone | | `SharedInfo`; counts a view |
| GET `/api/shared/{token}/runs/{slug}` | anyone | | `RunDetail` (run links; `files` is empty without `include_files`) |
| GET `/api/shared/{token}/runs/{slug}/samples?values=&limit=&offset=` | anyone | | as `GET /api/runs/{slug}/samples` without its filters (run links): what the shared run page colours its grid by |
| GET `/api/shared/{token}/runs/{slug}/files/{path}` | anyone | | as `GET /api/runs/{slug}/files/{path}` (run links with `include_files`) |
| GET `/api/shared/{token}/samples/{id}` | anyone | | `SampleDetail` (trimmed for branch links, see Rules) |
| GET `/api/shared/{token}/samples/{id}/branches/{key}/messages`, `.../messages/{seq}`, `.../events` | anyone | as the private endpoints | the same shapes |
| GET `/api/shared/{token}/samples/{id}/timelines`, `.../diff` | anyone | as the private endpoints | the same shapes (not for branch links) |
| GET `/api/shared/{token}/samples/{id}/store?key=` | anyone | | as the private endpoint, with `include_files` (not in spec 09: the store values come from the sample's log, so they are shared with the files) |
| GET `/api/shared/{token}/comments` | anyone | `?run=`, `?sample=` or `?target_type=&target_id=` | `{items:[Comment], threads:[{target_type, target_id, status, resolved_at}]}` with `include_comments`, avatars null |
| GET `/api/shared/{token}/runs/{slug}/reports`, `/api/shared/{token}/studies/{slug}/reports` | anyone | `?limit=` | the shelf, as the private reads ("Redesign: Reports"), with `include_files` |
| GET `/api/shared/{token}/runs/{slug}/reports/{path}`, `/api/shared/{token}/studies/{slug}/writeup` | anyone | `?raw=1` on a report | `ReportView`, the file, or `ReportDoc`, with `include_files`; never veiled |
| GET `/api/shared/{token}/runs/{slug}/frame?path=` | anyone | | `{url, expires_at, scripts, reader}`, with `include_files` |
| GET `/api/shared/{token}/pages/{id}` | anyone | | `Page`, with `include_comments` |

- `ShareLink {id, project, target_type, target_id, run_slug, run_name, sample ({id, scenario, condition,
  epoch, sample_id} or null for run links), prefix, created_by ({login, avatar_url} or null), created_at,
  expires_at, revoked_at, include_comments, include_files, views, last_viewed_at, note, status
  (live|expired|revoked), can_revoke}`.
- `SharedInfo {target_type, target_id, project: {name, grid}, expires_at, created_at, shared_by (login or
  null), run_slug (run links), sample_id, branch, range ({from, to} or null), include_comments,
  include_files}`. Spec 09 lists the first four; the rest is what the page needs to lay itself out without
  another call (`grid` is the project's run grid setting).
- Everything outside the link's scope, and every endpoint above for a link that does not open, is a 404.
  The token is not an API token or a session: `Authorization: Bearer css_...` is a 401 everywhere else,
  `/mcp`, the OAuth consent, the health rules, feedback and every write included. The shared endpoints are
  reads only.
- Headers on `/api/shared/*` and `/s/*`: `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`,
  `Cache-Control: private, no-store` (they replace the route's own), with the usual CSP. Shared run files are
  framed like the private ones.
- `/s/{token}` and `/s/{token}/{path}` (no login): the app's `index.html` while the link opens, else the 404
  page.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_SHARE_RATE_PER_MINUTE` | `120` | requests one IP address may make through share links in any minute, per server process (1 to 100000) |

### Frontend

- **Share** button (members with `uploader`): on the run page (once ready), the sample page, the transcript's
  branch strip ("Share branch", only on a sample with more than one branch; a one-branch sample's Share dialog
  offers "Only a range of messages" instead), and the range bar's **Share…** (spec 08's range selection opens
  the same dialog with `targetType="range"`, the range filled in and read-only); `s` opens it from the
  keyboard. Admins also see it while sharing is off, and the dialog then points them to the Sharing settings;
  for other members it is hidden then. The dialog (the kit's Dialog, a bottom sheet below 720 px) is titled by
  what it shares ("Share this sample", "Share this branch", "Share messages #2–#5"), never by an id, with where
  it is (`scenario / condition / epoch N`, and the branch) under the title. It offers the expiry (1, 7, 30, 90,
  365 days up to `max_days`, "Never expires" when allowed), include comments, include files (not for
  branches), a note; then shows the link once with a Copy button, and lists the target's live links with views
  and **Revoke…** (a danger-ghost button that asks first and says what it did in a toast; after a range is
  shared from a branch's dialog, that range's links). A range needs both message numbers, the first not after
  the last. Create link moves focus to the new link's Copy link and Create another back to the form; revoking a
  link moves it to the list (which says when no live link is left).
- Project settings tab **Sharing** (`/p/:project/settings/sharing`): on/off, the longest life in days or
  "Also allow links that never expire" (admins; the tab says that the days count from each link's creation and
  that lowering them shortens the links already made), and the project's links with their target (a sample
  named as the reading pages name it, `release_team / l1 / epoch 1`, a branch `branch-1 of …`, a range
  `messages #3–#6 on branch-1 of …`, never by its id; `lib/share.ts` `shareLinkLabel`), creator, expiry, views,
  flags and note, Revoke… where allowed (it asks first, then focus goes to the list), and "Show expired and
  revoked".
- **`/s/:token/*`**: the app with the router's basename `/s/<token>`, so in-app links keep the token. A bare
  header (logo, project name 8px from the slash, theme toggle; no navigation, no account), an info callout
  above the page ("Shared by <login> · expires <date> · read-only") that names what is shared as the Share
  dialog does ("This sample, all its branches", "Messages #3–#6 on branch-1"), never by a database id, then the
  run page (run links) or the sample page in read-only mode, read through `/api/shared/<token>/...`: no comment
  box, no pin, share, interventions or search links; the transcript's comments (with `include_comments`)
  read-only; tabs a branch link does not reach are hidden; copying the page's or a message's link toasts. A
  link that would leave the shared scope (another run, the project, a sample of another run, a branch a branch
  link does not reach) is plain text. The shared run page (spec 18 §2.1) has no side panel: its Needs a look,
  findings and Details sit on the page (Details as closed disclosures under the aside), its comments (with
  `include_comments`) as a read-only list under the tab panel, and it has no baseline line, thread card,
  compare or settings link; the shared sample keeps the rail (Notes | Details, "v2: Reading tools"). Needs a
  look and the sample's Health block are shown without "Compare with baseline", "Rules" or the interventions page (a sample's flagged ops are listed as far as the
  link reads them), and a shared page has no feedback (nor collects errors for it), no notification bell, and
  no highlights (no marks, margin marks, highlight buttons, floating Highlight button or Highlights block: no
  shared endpoint returns them). An address outside the scope ("This page is not part of the shared link",
  with Open what was shared) and a link that stops opening ("This link is no longer available.", with Sign in
  to cosmos; "Too many requests through share links." with Try again) are calm full pages like the server's
  own 404 page.
- Mock mode serves `/s/css_demo0001_0123456789abcdefghijklmnopqrstuv` (the rich sample with comments) and the
  share-link endpoints.

### Checks and deploy

- `scripts/smoke_stack.py` checks the creation rules, the shapes, a sample, run and branch link's scope
  (everything outside is a 404), the headers, views and revoking, and leaves sharing off.
  `scripts/browser_check.cjs` opens a shared sample and a shared run logged out at 1280 and 390, light and
  dark, and fails on any link that leads outside what was shared; it also creates and revokes a link through
  the Share dialog, and checks who sees the button: an uploader while sharing is on but not once it is off,
  and then a project admin's opens the hint naming the Sharing settings instead of the form
  (`shareButtonMode` in `web/src/lib/share.ts`, unit-tested in `share.test.ts`).
- Deploy: none. Sharing stays off until a project admin enables it; share links change no parsing, so no
  `cosmos reindex`. The rate limit and the view counter live in each server process: with several web
  processes, each allows `COSMOS_SHARE_RATE_PER_MINUTE`. The client IP is the one uvicorn reports: `cosmos
  serve` trusts `X-Forwarded-For` from any peer (`forwarded_allow_ips="*"`), which is right behind the
  deployment's proxy but lets a client that reaches uvicorn directly, or sends its own header through a proxy
  that appends to it, choose the address it is counted under (see "Known gaps" in verification.md). A
  reverse proxy's own access log holds full `/s/<token>` URLs.

## v2: Distribution

Built from [`specs/10-distribution.md`](specs/10-distribution.md): the CLI on PyPI, an upload action, a first-run
setup that registers the GitHub App, and versions the CLI and server compare.

### Package

- One uv project, published as **`cosmos-evals`**; the command stays `cosmos`. The version is
  `cosmos.__version__` (PEP 440, `2.0.0`; a `.devN` suffix between releases), read by hatchling; a release tag must equal
  `v` + that version (`release.yml` checks).
- The base install is the CLI: `httpx`, `typer` and `zipfile-zstd` (Python < 3.14). `upload`, `import-drive`,
  `login` and `doctor` use only them and the pure modules `cosmos.scan` and `cosmos.logfiles`, so the secret
  scan runs before anything is sent, as before; `agent run` (the bridge, "v2: Agents in threads") uses only
  them, `cosmos.scan` and `cosmos.agents.bridge`, `acp` and `prompt`. **`cosmos-evals[server]`** adds FastAPI, uvicorn, SQLAlchemy,
  psycopg, Alembic, pydantic and pydantic-settings, cryptography, python-multipart and `inspect_ai` (the parser
  reads logs with Inspect, so it ships with the server). `[s3]` adds boto3 as before. `uv sync` still installs
  everything (the `dev` group includes `cosmos-evals[server]`); the image syncs `--extra server --extra s3`.
- A release's sdist and wheel carry the built web app as `cosmos/web` (the release copies `web/dist` to
  `src/cosmos/web`, which git ignores and hatch names as an artifact), so `cosmos serve` from
  `cosmos-evals[server]` serves the pages. The server serves `COSMOS_WEB_DIST`, else `web/dist` of the working
  directory or the checkout, else the package's `cosmos/web`; with none of them the API works, every page is a
  404, and `cosmos serve` prints a warning saying so.
- Server commands (`serve`, `worker`, `migrate`, `reindex`, `health`, `rescan`, `create-admin`, `site-admins`, `setup-code`,
  `create-project`, `github-sync`, `compact`, `backup`) are listed under "Server commands" in `--help`. Without the extra they exit 1 with
  ``error: `cosmos <command>` is a server command, and this install has no server (missing ...): pip install
  'cosmos-evals[server]'`` instead of an import error.
- `cosmos --version` prints `cosmos <version>`. The CLI sends `User-Agent: cosmos-cli/<version>`.
- `cosmos doctor [--url] [--token] [--project]` prints the CLI and Python versions, then one line per check,
  `<ok|warn|fail> <config|server|token|project> <text>`, and exits 1 when a check failed (it stops at the first
  failure that later checks depend on). It never prints the token.
  - `config`: the config file reads (fail otherwise) and is not readable by group or others (warn, "chmod 600").
  - `server`: where the URL came from (the command line, `COSMOS_URL`, the config file); `/healthz` answers
    `{ok: true}` (fail otherwise, and the token is never sent); warn when the server names no version, or wants
    a newer CLI than this one.
  - `token`: `GET /api/whoami` with the token: its login, `full access` or `upload-only`, and its bound
    project; 401 fails; 404 (a server without `/api/whoami`) warns and ends the checks.
  - `project`: where `cosmos upload` would go, as the server decides it. A project from `--project`,
    `COSMOS_PROJECT` or the config file (as read for the `config` line: an unreadable file counts as empty)
    must be the token's bound project (if it has one), one the caller can open, with role `uploader` or
    `admin`; else the bound project; else the only project the caller can upload to. Several such projects warn
    (pass `--project`); none fails.
  - `plugin` and `stream` (v2, live runs; printed after `config`, before the server is asked): whether
    inspect-ai is installed (its version, from its metadata) and the plugin registered with it, and what would
    switch streaming on (`COSMOS_STREAM`, where the URL and the token would come from, or the live run a
    process would join). Neither ever fails, and neither prints the token or a run key.

### Versions

- `GET /healthz` (no auth) → `{ok: true, version, min_cli}`; `GET /api/me` adds `version` (also the one "v2:
  Feedback" reads) and `min_cli`; every `/api/*` response carries `X-Cosmos-Version` and `X-Cosmos-Min-Cli`.
  `min_cli` is `cosmos.MIN_CLI_VERSION` (`2.0.0`): the oldest CLI the server supports.
- When a response carries `X-Cosmos-Min-Cli` and the CLI's release is older (pre-release and dev parts are
  ignored, so `2.0.0.dev0` counts as `2.0.0`), the CLI prints once per run: `warning: this cosmos CLI (<v>)
  is older than the server supports (<min> or newer); upgrade it: uv tool upgrade cosmos-evals, or pip install
  -U cosmos-evals`. The command carries on.
- `GET /api/whoami` (a session or a token of either scope; upload-scope tokens cannot call `/api/me`) →
  `{login, via, scope, project, projects:[{slug, name, role}], version, min_cli}`: `project` is the slug a
  token is bound to (else null), `projects` the projects the caller can open with their role.

### Release, CI and the upload action

- `release.yml` runs on `v*.*.*` tags. `check` first: the tag must equal `v` + `__version__` and
  `CHANGELOG.md` must have a `## [<version>]` section, and every other job needs it, so a mismatched tag
  publishes nothing (run by hand on a branch, it passes and only the image is built, tagged by commit).
  `image` builds and pushes the image as before. `build` builds the web app into the package, runs `uv
  build`, installs the wheel alone and runs `cosmos --version` and `cosmos upload --dry-run
  tests/fixtures/rollback`, checks the wheel has `cosmos/web/index.html`, and keeps `dist/` as an artifact.
  `pypi` (environment `pypi`, permissions `id-token: write` only, no stored token, no checkout) downloads that
  artifact and runs only `uv publish --trusted-publishing always`: no job that builds or runs package code can
  mint the PyPI token. `major-tag` (after `image` and `pypi`, `contents: write`) force-moves `vN` to a stable
  `vN.x.y` when it is the newest `vN.*.*`, so a backport does not move it back. Only the maintainer pushes
  version tags.
- `ci.yml` gains a `cli` job: `uv build`, the wheel alone in a Python 3.11 venv, no server module importable,
  `cosmos --version`, `cosmos upload --dry-run tests/fixtures/rollback`, and `cosmos migrate` failing with the
  extra's hint.
- **`action/action.yml`**, a composite action used as `uses: Danhelo/cosmos/action@v2`. Inputs: `run-dir`
  (required), `url` (default `COSMOS_URL`), `project`, `name`, `pr`, `sha`, `token` and `cosmos-version`;
  output `run-url` (empty when skipped). Steps: skip with a notice when there is no `token`, no `COSMOS_TOKEN`
  and no OIDC (`ACTIONS_ID_TOKEN_REQUEST_URL`, absent on fork pull requests); `astral-sh/setup-uv` (pinned by
  sha); `install.sh`: `uv tool install cosmos-evals==<cosmos-version, else the action's own __version__>`, or,
  for a `.devN` version (the action used at a branch or commit) or its own release version while PyPI lacks
  it (the release commit before its tag), the CLI from the action's own checkout;
  `upload.sh`: `cosmos upload <run-dir>` with `--pr` (input, else the triggering pull request), `--project`,
  `--name`, `--sha` (input; else, without a `manifest.json`, the pull request's head or the pushed commit, with
  `--branch`); `run-url` is the CLI's last line, also written to the step summary. Inputs reach the scripts
  only through `env`, and the token is masked. Without a token the CLI uses GitHub's OIDC token ([02](specs/02-github-app.md)).
- `.github/workflows/action-test.yml` starts Postgres and `cosmos serve` in the job, creates an upload token
  through dev login, runs `uses: ./action` with it and checks the run parses to `ready` with its name and PR,
  then runs the action again without credentials and checks it skipped.
- The reusable workflow `upload.yml` stays for token setups; `docs/ci-upload.md` leads with the action.

### First-run setup

- A server is **open** while no enabled user is a site admin and `COSMOS_ADMIN_LOGINS` is empty. On an open
  server `cosmos serve` stores a new **setup code** at start and prints it to stderr with `{PUBLIC_URL}/setup`;
  `cosmos setup-code` prints a new one (exit 1 when the server is not open). A code is 16 characters of
  `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, shown as `XXXX-XXXX-XXXX-XXXX` and accepted in any case with any
  separators. It is stored as a SHA-256 digest (`site_secrets` `setup_code`), works once, expires after 24
  hours, and each new code replaces the last. A claim reads the code with `SELECT ... FOR UPDATE` and deletes
  it in the same transaction, so of two claims at once the second waits and then finds no code (403).
- `/api/setup` (none of these answer 401, so the page works before anyone can sign in; every write checks the
  Origin like the other cookie-authenticated writes). **Setup authority** is a signed-in site admin, or the
  browser holding the grant below. Site admin means the access layer's (`Caller.site_admin`): a session or a
  full-scope token that is not bound to a project. A site admin's token bound to a project has no setup
  authority, sees no `projects`, and its setup writes and claims answer 403, as an upload-scope token's do.
  - `GET /api/setup` → `SetupState {open, can_setup, user: {login, site_admin} | null, sign_in: {github,
    dev}}`; with setup authority also `github_app {source: "environment" | "setup" | null, oauth_app, app_id,
    slug, name, owner, html_url, install_url, created_at, unreadable}`, `manifest` (the App manifest below), `storage
    {backend, location, disk: {total, used, free, pct} | null, warn_pct, refuse_pct}`, `projects [{slug, name,
    runs, url, placeholder}]` (the projects the site admin opens, oldest first; null for a browser with only
    the grant) and `contact_email`. `placeholder` is true for the first project while it is still the empty
    one the database migration made: named after its slug, no description, settings or creator, and no runs
    (deleted ones included), repo links or invites. Members do not count, since signing in adds them.
  - `POST /api/setup/claim {code}` → `SetupState`. 409 when the server is not open, 403 for a wrong or
    expired code, or for a token bound to a project (the code is then not spent). A signed-in caller becomes
    the site admin at once. Anyone else gets the **grant**: the `cosmos_setup` cookie (HttpOnly,
    SameSite=Lax, path `/`; it and its stored digest expire 24 hours after the claim, however old the code
    was). The next sign-in in that browser, by GitHub (also under `PROJECT_CREATION=admin`) or dev login,
    makes that user the site admin, spends the grant and lands on `/setup`.
  - `github_app.source` is `environment` when the environment names an App of its own (`COSMOS_GITHUB_APP_ID`,
    or `COSMOS_GITHUB_CLIENT_ID` with `COSMOS_GITHUB_AUTH=app`; nothing stored is used then and no stored
    detail is shown), else `setup` when the setup stored one, else null. `oauth_app` is true when the
    environment sets v1's OAuth app instead (`COSMOS_GITHUB_CLIENT_ID` without an App): it signs people in, the
    page still offers to register the App, and a stored App (`source: "setup"`) takes over once the OAuth
    app's variables are removed.
  - `POST /api/setup/github-app {owner?, public?}` → `{action, manifest}`: `public` (default true) is the
    manifest's `public`, who can install the App: any account, or only the one that owns it. The page POSTs the form field `manifest`
    (the manifest as a JSON string) to `action`, `{GITHUB_URL}/settings/apps/new?state=S` or
    `{GITHUB_URL}/organizations/<owner>/settings/apps/new?state=S`. `S` is also kept in the signed cookie
    `cosmos_setup_app` (path `/api/setup`, one hour).
  - `GET /api/setup/github-app/callback?code=&state=` (GitHub's redirect): with setup authority and the state
    of the cookie, `POST {GITHUB_API_URL}/app-manifests/{code}/conversions` (201) and store the new App:
    `github_app_id`, `github_app_slug`, `github_app_private_key` (its `pem`), `github_client_id`,
    `github_client_secret`, `github_webhook_secret`, and `github_app_owner`, `github_app_name`,
    `github_app_html_url` for the page. Then 302 to `/setup?github_app=created`, or `denied` (no authority),
    `expired` (state missing or different) or `failed` (GitHub refused; nothing is stored).
  - `DELETE /api/setup/github-app` forgets the stored App (an App from environment variables stays) →
    `SetupState`. `POST /api/setup/storage-check` writes, reads back and deletes a `setup-check-<hex>` blob →
    the `storage` fields plus `{ok, detail, checked_at}`. `PUT /api/setup/contact {email}` stores the
    operator's address (empty removes it; 422 for something that is not an address) → `SetupState`.
- Sign-in changes: `GET /auth/login` from a browser, on an open server without GitHub sign-in, redirects to
  `/setup` (scripts still get the 503). `GET /auth/callback` with `installation_id` and no `state` is GitHub's
  redirect after someone installs the App: the manifest asks for user authorization on install, so GitHub
  ignores the setup URL and sends the browser to the callback URL. It redirects to spec 02's
  `/github/setup?installation_id=&setup_action=` (see "v2: GitHub App"), which links the installed repositories
  to projects, without using the code (without a state it could be anyone's) and sets no cookie. A setup grant
  is redeemed by the next sign-in in either mode (`COSMOS_GITHUB_AUTH` `app` or `oauth`). The no-access page
  (`PROJECT_CREATION=admin`, no project) links the
  contact address and, while the server is open, points at `/setup`. A site admin can sign in before any
  project exists.
- The SPA's CSP adds `form-action 'self' {GITHUB_URL}` for the manifest form (the MCP consent page answers
  with `fetch`, and share pages are read-only, so neither needs more; share pages keep their own headers).
- `scripts/setup_check.py --url --fake --code` walks this path on a fresh server whose GitHub is the fake of
  `tests/github_fake.py` (served with `--host` and `--url` where a container reaches it; its
  `POST /app-manifests/{code}/conversions` hands over the fake's own App, so the next sign-in goes through it):
  the code works once, the manifest flow stores the App, and the next sign-in makes its user the site admin.
  It ran against a fresh `docker compose up` (verification.md, "v2: First run with Docker Compose").

### GitHub App manifest

`deploy/github-app-manifest.json` is `cosmos.setup.github_app_manifest("https://cosmos.example.org")` (a test
keeps them equal; `/setup` sends the same with the server's `PUBLIC_URL`): public, so any account can install
it (`/setup`'s "Who can install it: Only this account" sends `public: false`); permissions of
[02](specs/02-github-app.md) (metadata read, contents read, checks write, pull requests write for the optional PR
comment) and issues write for [07](specs/07-feedback.md)'s GitHub forwarding; events
`check_run`, `pull_request`, `repository` (a manifest cannot list `installation` and
`installation_repositories`: GitHub sends them to every App without a subscription, and spec 02's handlers
take them like the others); `redirect_url` `{URL}/api/setup/github-app/callback`,
callback URL `{URL}/auth/callback`, setup URL `{URL}/github/setup` (on update), webhook
`{URL}/api/github/webhook`, and user authorization requested on install (as spec 02 asks; GitHub then ignores
the setup URL after an install and sends the browser to the callback URL, which forwards it, see "Sign-in
changes"). The name is `cosmos (<host>)`, cut to 34 characters.

### Database (`0012_site_secrets`)

- `site_secrets (name text pk, value_enc text not null, created_at timestamptz not null default now())`.
  Values are Fernet tokens under a key derived from `COSMOS_SECRET_KEY` (`sha256("cosmos:site-secret:" +
  SECRET_KEY)`). A value that does not decrypt (the key changed) reads as missing, with a warning that names
  it and never its value; `/setup` then reports the App as `unreadable` and offers to register it again.
- Names: the GitHub App's, named after the `Settings` fields (`COSMOS_<NAME>`) they stand in for, plus
  `github_app_owner`, `github_app_name`, `github_app_html_url`, `contact_email`, `setup_code` and
  `setup_grant`.
- **Environment variables win.** Request handlers get `Settings` with a stored App field filled in only where
  the environment leaves it empty (`site_secrets.current`, read again every 30 seconds and right after the
  setup stores or forgets an App); code outside a request calls `site_secrets.overlay(db, settings)` or
  `site_secrets.get(db, name) -> str | None` (the stored value) and `site_secrets.resolve(db, settings, name)`
  (the environment's, else the stored one). The worker overlays the stored App for every GitHub job, for
  announcing runs and for its notification emails, and `cosmos github-sync` before it reads the
  installations. The web app's pages (their titles and link previews) and `/mcp` check the caller with
  `site_secrets.current` too: the users' GitHub tokens are encrypted under the stored App's sign-in mode, so
  an access check under the environment alone would not read them and would sign repo members out. Nothing stored is overlaid while the environment
  names a sign-in app of its own (`COSMOS_GITHUB_CLIENT_ID` or `COSMOS_GITHUB_APP_ID`), so two apps are never
  mixed, and `COSMOS_GITHUB_APP_PRIVATE_KEY_FILE` counts as the environment's private key. A secret field set
  to an empty value counts as unset. The stored names are `GITHUB_APP_SECRETS`: `github_app_id`,
  `github_app_slug`, `github_app_private_key`, `github_client_id`, `github_client_secret`,
  `github_webhook_secret`, every App secret "v2: GitHub App" reads.

### Frontend

- `/setup` stands outside the signed-in app (it never calls `/api/me`, whose 401 would start a sign-in): a
  header with the logo and theme switch, then numbered steps (their text 14px), each badged Done, To do, Waiting or Optional:
  **Claim this server** (the code form, and where the code is printed: `docker compose logs web`, `docker
  compose exec web cosmos setup-code`, and for other installs the `cosmos serve` output and `cosmos
  setup-code`), **GitHub App** (create it on GitHub, for an optional organisation, with "Who can install it": Any
  account (default) or Only this account, and the manifest shown as text; or, once the App is registered, a done summary: the stored App's name, owner, id and age, "Change
  repositories on GitHub", "App settings on GitHub" and "Forget this App…" (which asks first), and that GitHub
  sends people to `/github/setup` after an installation, linked, and that a 404 on GitHub's install page means a
  private App; or that the environment configures sign-in with an App. With `oauth_app`, a line above says
  that sign-in uses the OAuth app from `COSMOS_GITHUB_CLIENT_ID` (`repo` scope) and that the stored App takes
  over once its variables are removed, and the step still offers to create the App or shows the stored one; the outcome of `?github_app=` (`created`, `denied`, `expired`,
  `failed`) as a notice), **Sign in** (GitHub, or dev login where enabled,
  both back to `/setup`), **First project** (site admins: create one, To do while the only project is the
  `placeholder`; the form then says the migration made it, links its settings for keeping and renaming it,
  and deletes it after creating the new one unless "Delete the empty project" is unticked; then the list),
  **Storage** (store, location, disk use against the warn and refuse marks, and the check), **Contact email**
  (optional). Without setup authority and with the server set up it says so and offers sign-in. A wrong setup
  code says "wrong or expired setup code; run cosmos setup-code where the server runs for a new one" (403).
  The same steps, as they stand, are Site admin › Server (`/admin/server`); once the server is claimed,
  `/setup` sends a signed-in site admin there (with its query). The server's version is at the foot of the
  account menu.

### As built: differences from spec 10

- The sizing note in `docs/self-hosting.md` ("Sizing") gives the verification stacks' numbers.

### Deploy

Migration `0012_site_secrets`; nothing to reindex and no new variables. A server without a site admin and
without `COSMOS_ADMIN_LOGINS` prints a setup code at every start. Changing `COSMOS_SECRET_KEY` makes an App
stored by the setup unreadable (register it again, or move it to environment variables first). PyPI trusted
publishing must be configured once for `cosmos-evals` (publisher: this repository, workflow `release.yml`,
environment `pypi`).

## v2: GitHub App

Built from [`specs/02-github-app.md`](specs/02-github-app.md); migration `0007_github_app`. A GitHub App
replaces the OAuth app: people sign in with a user token that sees only repositories where the App is
installed, CI uploads with the workflow's GitHub Actions OIDC token instead of a stored `COSMOS_TOKEN`, and the
App reports each CI run as a `cosmos` check run (and, when asked, a pull request comment). With
`COSMOS_GITHUB_AUTH=oauth` sign-in and the repo-access check stay as in "v2: Projects"; token uploads work in
both modes.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_GITHUB_AUTH` | `app` when `GITHUB_APP_ID` is set, else `oauth` | which sign-in flow is used; `oauth` keeps v1's OAuth app (and its `repo` scope) |
| `COSMOS_GITHUB_APP_ID` | `` | the App's id; with a private key the server can act as the App (installation tokens, check runs, OIDC uploads) |
| `COSMOS_GITHUB_APP_SLUG` | `` | the App's URL name (`github.com/apps/<slug>`), for install links |
| `COSMOS_GITHUB_APP_PRIVATE_KEY` | `` | PEM of the App's private key (a one-line value with `\n` escapes works too); never logged |
| `COSMOS_GITHUB_APP_PRIVATE_KEY_FILE` | `` | a file holding that PEM, instead of the variable |
| `COSMOS_GITHUB_CLIENT_ID`, `COSMOS_GITHUB_CLIENT_SECRET` | `` | the App's client id and secret (the OAuth app's with `GITHUB_AUTH=oauth`) |
| `COSMOS_GITHUB_WEBHOOK_SECRET` | `` | HMAC secret of the App's webhooks; without it the webhook answers 503 |
| `COSMOS_OIDC_AUDIENCE` | `PUBLIC_URL` | the `aud` a CI OIDC token must carry |
| `COSMOS_OIDC_ISSUER` | `https://token.actions.githubusercontent.com` | issuer of CI OIDC tokens (GitHub Enterprise Server: `https://<host>/_services/token`); its JWKS is `{issuer}/.well-known/jwks` |

`COSMOS_SECRET_KEY` is required when `GITHUB_APP_ID` is set, as with a client id. Every reader of these
secrets goes through `cosmos.github_app.credentials.github_credentials(settings, db=None)`. An App registered
by the first-run setup ([10](specs/10-distribution.md)) is stored in `site_secrets` and reaches it through the
settings, which are overlaid with the stored App where the environment names none ("v2: Distribution",
"Environment variables win"): `SettingsDep` in the web app (and `site_secrets.current` for its pages and
`/mcp`), and the worker and `cosmos github-sync` call `site_secrets.overlay` themselves. It reads no file: the key file is read when the App signs its JWT. `cosmos serve` (the
app factory) and `cosmos worker` check the key once at startup (`check_credentials`) and refuse to start,
naming the variable, when it cannot be read or is not an RSA private key; the login mode
(`credentials.auth_mode`) and the stored-token encryption never read it. A key file that disappears later
fails only the App's own calls (as GitHub not answering).

### Database (`0007_github_app`)

- `github_installations(id bigint pk = GitHub's installation id, account_login, account_type default 'User',
  target_repos enum github_target_repos all|selected default 'selected', suspended_at null, created_at,
  updated_at)`.
- `users` adds `gh_refresh_enc`, `gh_token_expires_at` and `gh_refresh_expires_at` (null for OAuth app tokens,
  which do not expire); `gh_token_enc` keeps the access token. Both tokens are encrypted with `SECRET_KEY`
  under a purpose per sign-in mode, so a token stored in one mode is unreadable in the other: switching
  `GITHUB_AUTH` makes repo-based members sign in again.
- `project_repos.ci jsonb default '{}'`: `upload` (default true), `check_run` (true), `comment` (false) and
  `pin_on_merge` (true); a missing key takes its default. Index on `project_repos.github_repo_id`.
  `project_repos.installation_id` (from 0005) is the installation that covers the repository.
- `runs.source jsonb default '{}'`: `{via: "cli"}` for token uploads, `{via: "ci", repository,
  repository_id, workflow, run_id, run_attempt, actor, event, ref, head_sha, pr}` for CI; `{}` on runs
  uploaded before 0007 (shown as `cli`).
- `check_runs(id, run_id → runs unique cascade, repo, head_sha, github_check_id bigint indexed, status
  in_progress|completed, conclusion null, updated_at)`.
- `github_deliveries(id text pk = X-GitHub-Delivery, seq bigint identity unique, event, action null, payload
  jsonb, received_at, processed_at null, error null)`, with a partial index on `seq` where not processed. The
  newest 10,000 are kept.
- Jobs: kinds `github_event` (handle the waiting deliveries; `run_id` null) and `github_check` (bring a run's
  check run and comment up to date). A `github_*` job that keeps killing its worker fails without failing its
  run.
- It revises `0006_ingest_adapters` (and `0008_oauth_mcp` revises it). The downgrade drops these tables,
  columns and the enum.

### Sign-in and repository access

- `/auth/login` sends the browser to `{GITHUB_URL}/login/oauth/authorize` with the App's client id and no
  `scope` (with `GITHUB_AUTH=oauth`, the scope of "v2: Projects"). `/auth/callback` exchanges the code and
  stores the access token, the refresh token and their expiry times, encrypted.
- `cosmos.auth.user_token` refreshes an App token that expires within 5 minutes before any GitHub call made
  with it (the access re-check, linking a repo, a request, the setup page). One request refreshes (the user row
  is locked) and the new pair is committed at once, since GitHub retires the old refresh token. A refused
  refresh, or an expired refresh token, forgets the tokens. Then, as with a missing token: a user who holds
  repo-based memberships (and dev login is off) loses their sessions and the request is 401 "log in with
  GitHub again"; site admins and members only by invite keep theirs. A call that needs the token answers on its
  own: linking a repo or a project request 422 "sign in with GitHub again ...", the setup page 401. GitHub not
  answering changes nothing, and a later request tries again.
- `/auth/callback` without `state` but with `installation_id` (where GitHub sends people after installing the
  App with "Request user authorization during installation") redirects to
  `/github/setup?installation_id=&setup_action=` and signs nobody in.
- Repository access stays one function, `cosmos.github.repo_access`, called with the user's token. In App mode
  a private repository is readable only where the App is installed (GitHub answers 404 otherwise); a public one
  also needs the App installed, which the App checks itself (`GET /repos/{r}/installation`, cached 10
  minutes). So in App mode "can read the repo" means "the App is installed there and the user can read it",
  and a refusal names the App: "you cannot read X on GitHub, or the cosmos GitHub App is not installed on it".
- Adding a repo link, approving (or auto-approving) a request, `POST /api/projects` and `cosmos
  create-project` complete each new link as the App (`installations.complete_link`): the installation that
  covers it (`GET /repos/{r}/installation`) and, with that installation's token, the repository's
  `github_repo_id` and `default_branch` (`GET /repos/{r}`), so a link made from names only (a request stores
  names) takes CI uploads at once. Best effort: nothing without an App, or when GitHub does not answer (the
  setup page, `cosmos github-sync` and the installation webhooks fill it in later). A link made while the
  installation is suspended is inactive.
- Linking a repository, public or private (adding a repo link, a project request, the setup page's link),
  takes push access to it (`permissions.push`, `maintain` or `admin` of `GET /repos/{r}`), except for site
  admins: anyone can read a public repository and an outside collaborator may read a private one, while a
  link decides who opens the project and, with the App, where the repository's CI uploads, check runs and
  comments go, so it is not for whoever reads the repo and links it first. Otherwise 422 "linking X takes
  push access to it on GitHub". A dev login without a GitHub token is trusted (local instances only).

### Webhooks

`POST /api/github/webhook` takes no session; the signature authenticates it.

| Case | Answer |
| --- | --- |
| no `COSMOS_GITHUB_WEBHOOK_SECRET` | 503 |
| `X-Hub-Signature-256` missing, or not the HMAC-SHA256 of the raw body (compared in constant time) | 401 |
| body over 25 MB | 413 |
| `X-GitHub-Event` or `X-GitHub-Delivery` missing | 400 |
| an event cosmos does not handle (`ping` included) | 202 `{"status": "ignored"}` |
| body not a JSON object | 400 |
| a delivery id seen before, unless its handling failed | 202 `{"status": "duplicate"}` |
| otherwise | 202 `{"status": "queued"}`: the delivery is stored and a `github_event` job queued |

The worker handles the waiting deliveries in arrival order, each in its own savepoint; a delivery whose
handler raises keeps its `error` and is not retried until GitHub redelivers it ("Redeliver" sends the same
delivery id, which is then stored and queued again). Handlers only change the database:

- `installation`: `created` records it and gives the repo links of the repositories it covers the
  installation; `suspend` and `unsuspend` make its links inactive or active again; `deleted` makes them
  inactive, takes the installation off them and deletes its row. While an installation is suspended, nothing
  (the setup page, its link call, `installation_repositories`, `cosmos github-sync`) makes its links active. Data is never deleted, and repo-based members
  are re-checked at their next request.
- `installation_repositories`: `added` gives the matching links the installation and makes them active;
  `removed` takes it away and makes them inactive.
- `repository` `renamed` or `transferred`: links with that `github_repo_id` take the new `full_name`.
- `pull_request` `closed` with `merged: true`: in each project that links the repository with
  `ci.pin_on_merge` on, the PR's latest ready run is pinned (a CI run of that repository whose
  `source.pr`, GitHub's PR, is this one or, in a project that links no other repository, a token upload whose
  commit names the PR).
- `check_run` `rerequested`: queues `github_check` for the check run's cosmos run (no re-upload).

`cosmos github-sync` asks GitHub for every installation of the App and brings the installation rows and the
links in step (after downtime, or before webhooks were set up).

### Setup page API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| GET `/api/github/installations/{id}` | any user, not a bound token (403) | | `InstallationSetup`; 404 without an App, for an installation that does not exist or one the caller cannot see (with `GITHUB_AUTH=oauth`: one of whose repositories they read none); 401 when their GitHub token is gone or refused; 502 when GitHub does not answer |
| POST `/api/github/installations/{id}/link` | project admin, not a bound token (403) | `{project, repos:[full_name] (1 to 20)}` | `{project, url, items:[Repo]}`; 404 for a project the caller cannot open, 403 below admin; 422 when a repo is not one the page offers ("not in this installation, or you cannot read it"), is public and the caller cannot push to it, or is linked to another project |

`InstallationSetup {installation:{id, account_login, account_type, target_repos, suspended, manage_url (the
installation's settings on GitHub)}, repos:[{full_name, private, default_branch, linked, project:{slug,
name}|null}], projects:[{slug, name}] (those the caller administers), can_create (site admin),
project_creation}`. In App mode `repos` are the installation's repositories the caller's token can see
(`GET /user/installations/{id}/repositories`, at most 1,000); with `GITHUB_AUTH=oauth` the installation's
repositories are checked one by one with `repo_access` (at most 100). A repository linked to a project the
caller cannot open has `linked: true` and `project: null`. The installation row is recorded, and both calls
bring the links of the listed repositories in step with the installation, only once the caller is known to
see it, so probing installation ids learns and records nothing. The page chooses at most 20 repositories at a
time (what one link or project request takes) and says so when an installation offers more.

### Uploads from CI with OIDC

`POST /api/uploads`, blob `PUT`s and `finish` also take `Authorization: Bearer <token>` where the token is a
GitHub Actions OIDC JWT or an upload token (`cos_up_...`). Without an App they answer 403 "this server has no
GitHub App, so it does not take uploads from GitHub OIDC".

1. The JWT is RS256 from `OIDC_ISSUER`, signed by a key of `{issuer}/.well-known/jwks` (cached an hour; an
   unknown `kid` fetches it again; it is fetched at most once a minute, whether that worked or not, by one
   request at a time while the others wait for its answer; keys an hour old are used while it cannot be
   fetched), with `aud` = `OIDC_AUDIENCE` (a string, or a list
   holding it), `exp` and `nbf` checked with 60 s leeway, `iat` at most 10 minutes old, and the claims
   `repository`, `repository_id`, `run_id`, `sha`, `ref` and `event_name`. Otherwise 401 naming what is
   wrong; 503 when the JWKS cannot be fetched.
2. The repo link is found by the `repository_id` claim, not the name: active, in a live project, with the App
   installed and `ci.upload` on. Otherwise 403 "this repository is not set up for cosmos uploads".
3. The commit: the manifest's `sha` must be the `sha` claim or, when `ref` is `refs/pull/N/merge` (whose
   `sha` is GitHub's merge commit), the PR head that merge commit was made of: its second parent
   (`GET /repos/{r}/commits/{sha}`, Contents read), else, when GitHub does not say, the current head of PR
   `N`. So a push to the PR while its workflow runs does not refuse the upload, and the check run goes on the
   commit the workflow tested (`source.head_sha`). A manifest without `sha` takes the head. An abbreviated
   `sha` (7 to 39 hex digits, as Inspect logs record `git rev-parse --short` and `cosmos upload` takes it from
   them) that starts exactly one of those commits is that commit, and the run keeps its full sha. `pr` and `branch`
   come from GitHub (the PR's head branch, or `refs/heads/<branch>`; null for a tag), not from the manifest:
   they replace an earlier upload's on the commit row (`pr` only when GitHub names one: a push does not say
   the commit is in no PR), and a CI run's `RunSummary` shows its own (`source.pr` and the stored manifest's
   `branch`). A mismatch, or a PR GitHub does not know, is 422; GitHub not answering is 502. When the manifest
   has no commit message the App reads it (Contents read; best effort).
4. The uploader is the repository's bot user `<owner>/<repo>[ci]` (site role `user`, `uploader` in that
   project only; no GitHub account has such a login, so it never signs in; a site admin who disables it stops
   the uploads). The project is the link's: a `manifest.project` naming another is 422, as for a bound token.
5. The response adds `upload_token`: `cos_up_` and a value signed with `SECRET_KEY` naming the run, the
   repository and the workflow run, valid an hour. Blob `PUT`s and `finish` take that token or an OIDC token
   of the same workflow run (`repository_id` and `run_id`); otherwise 403 "this upload belongs to another
   workflow run". An upload token cannot start an upload, and every other endpoint refuses CI tokens (401).
6. `runs.source` records the workflow run. `RunSummary` (and so `RunDetail`) adds `source`: `{via: "cli"}`,
   or `{via: "ci", repository, workflow, run_id, run_attempt, actor, event, pr, url}` with `url` =
   `{GITHUB_URL}/{repository}/actions/runs/{run_id}` (plus `/attempts/{n}` after the first attempt).

The CLI: `cosmos upload --github-oidc/--no-github-oidc`. Without either, it uses OIDC when
`ACTIONS_ID_TOKEN_REQUEST_URL` is set and no cosmos token is configured (`--token`, `COSMOS_TOKEN` or the
saved login). It requests a token for `COSMOS_OIDC_AUDIENCE`, else the server URL, sends it on the first call
and the `upload_token` after that. In a GitHub Actions pull request from a fork (no OIDC token), with
`--github-oidc` or with no cosmos token configured, it prints a notice and exits 0 without uploading, before
it would ask for a token.

### Check runs and PR comments

- A CI upload queues `github_check` when it starts (an `in_progress` check run named `cosmos` on the head sha,
  whose `external_id` is the run and whose "Details" link, `details_url`, opens the comparison
  (`/runs/<slug>/compare?base=<base>`) when a regression rule fired, the run's Needs a look
  (`/runs/<slug>#health`) when the run is not clean, else the run; `health.store.check_summary`,
  `github_app.checks.summarize`) and again when the run becomes `ready` or `failed`
  (completed). Deleting a CI run (`DELETE /api/runs/{slug}`), the stale-upload sweep removing an abandoned
  one, and restoring one queue it too: a deleted run's check run completes `neutral`, "the upload was not
  finished" for a run still `uploading`, else "the run was deleted" (none is created for a run that never had
  one); a restored run's shows its state again. Token uploads get none. `github_check` jobs are retried, like
  parse jobs, when GitHub does not answer: a retry waits 30 seconds after the first attempt and 5 minutes
  after the second (`jobs.run_after`), so a moment's outage does not use up every attempt.
- A run whose parse job the worker's stale-job check fails (it killed MAX_ATTEMPTS workers) queues it too
  ("parse failed"). So do a reindex of a ready CI run, and a `health` job or `cosmos health` that changes a
  CI run's health; when a project's rules change (`PUT .../health-rules`, or `settings.health` in a `PATCH`),
  the check runs a pull request shows are queued as well: those of the newest ready CI run of each pull request
  and workflow (a regression rule changes the comparison without changing any run's health).
- One check run per cosmos run: `github_check` jobs of a run take turns (a transaction-level advisory lock),
  and each reads the run again once its turn comes, so the upload's start job that waited for the
  completion's does not put the check run back in progress. A job that finds the run moved on at each of three
  turns sends nothing and queues another job, which sends where the run ends up. Before creating a check run
  the job looks for one
  the App made for the run earlier (`GET /repos/{repo}/commits/{sha}/check-runs`, matched by `external_id`):
  GitHub may have created it while its answer was lost or the worker died before recording it.
- A check run is completed even when the run's repository link no longer serves it: when the project is
  deleted (`DELETE /api/projects/{slug}` queues the check runs still in progress; "the project was deleted"),
  or the repository was unlinked or its link made inactive ("the repository is no longer linked" once the run
  finishes; "the upload was not finished" when the sweep removes it). The installation is any link's of the
  repository (a deleted project's link keeps its installation), else the one GitHub names for it.
- `cosmos.github_app.checks.summarize(db, settings, run)` is the one place for the conclusion, title and
  summary, and it reads them from `cosmos.health.check_summary` ("v2: Run health"), which brings the run's
  health up to its project's rules first: `failure` when the run failed to parse ("parse failed", the
  error's first line in a fenced block) or a `fail` regression rule fires against the auto baseline;
  `neutral` for a `notice` comparison or samples that are not clean; else `success`. Titles read like "18
  samples · clean" or "2 regressions vs main" (plain text, as GitHub shows a check run's title; the PR
  comment's header uses `title_markdown`, the same with the branch as a code span). The summary has the
  sample counts, a cell table (scenario × condition, task × model for Inspect layouts), the health flags and
  the baseline with its regressions, and links to the run and the comparison. Names from the logs and branch
  names go into the Markdown as code spans, so they cannot mention people, link or embed. The `github_check`
  job runs after the parse job that computed the run's health (the load computes it).
- With `ci.check_run` off there is no check run. With `ci.comment` on, a PR upload also gets one comment of the
  App on the PR with the same summary, found again by the hidden marker
  `<!-- cosmos:run-comment:<project>:<name> -->` (`name` is the manifest's `name`, else the workflow's; only
  the App's own comments count) and edited in place, else added.
- `cosmos.github_app.issues.create_issue(db, settings, repo_full_name, title, body, labels=()) -> url | None`
  opens an issue as the App (feedback forwarding, [07](specs/07-feedback.md)); None without an App or without
  an installation on that repository. `create_app` installs it once per process as the feedback issue creator
  (`cosmos.feedback.set_issue_creator`), with `issues.can_open_issues(db, settings, repo)` as its check: the
  App is configured and installed (not suspended) on `COSMOS_FEEDBACK_REPO`, an answer reused for ten minutes.
- The repository's bot user (`<owner>/<repo>[ci]`) never signs in: no GitHub account has such a login, dev
  login refuses it, and it holds no session or token (CI authenticates with the OIDC token and the upload
  token). A share link of a CI run reads it like any other run without signing anyone in; its page shows the
  "Via" row as text, without the link to GitHub.

### HTTP API changes

- `Repo` adds `ci {upload, check_run, comment, pin_on_merge}`. `ProjectDetail` adds `github_app: {slug,
  install_url} | null` (null without an App).
- `PATCH /api/projects/{slug}/repos` (project admin) `{full_name, ci:{upload?, check_run?, comment?,
  pin_on_merge?}}` → `{items:[Repo]}`: the given keys change and the others keep their value; 404 for a repo
  not linked there, 422 for another key or a value that is not `true` or `false`.
- `POST /api/projects` and `POST /api/project-requests` take `installation_id` (from the setup page): every
  repo must be one the installation covers (422 otherwise, and without an App). A request keeps it
  (`ProjectRequest.installation_id`) when it names repositories.

### Frontend

- `/github/setup?installation_id=&setup_action=install|update` (login required): the installation (account,
  all or selected repositories, a link to change them on GitHub, a notice when suspended) and its repositories
  the caller can read, with checkboxes (a linked one shows its project, or "linked to another project"), then
  "Link to a project" (one the caller administers) and "New project" (`/projects/new` with the chosen
  repositories and the installation filled in: "Create a project with them" for site admins and in `open`
  mode, else "Request a project with them"). At most 20 repositories are chosen at a time (the first 20
  unlinked ones at first); with more, the others' checkboxes are disabled until one is unchosen, "Select
  all" becomes "Select the first 20 of N unlinked" and a line says to link them and come back for the next
  ones. Without an `installation_id`: for a site admin (the page is GitHub App in the site admin shell) the
  App's status (from `GET /api/setup`): "App on GitHub" in the page header, then a panel with its name,
  owner, id and when it was registered (no facts list when none is known) and, in the panel's empty state,
  "Install or change repositories" (its install URL); an App set by environment variables says so, and takes
  its install URL from a project's detail (`github_app.install_url`, when `COSMOS_GITHUB_APP_SLUG` is set);
  without an App, "No GitHub App yet." and "Set up under Server"; an App stored under another
  `COSMOS_SECRET_KEY` says so. For anyone else it is "No installation given." with "Install the App on GitHub"
  (when a project's detail has the install URL) and "Back to your projects".
- `/projects/new?repos=a/b,c/d&installation_id=N` fills in the repositories (at most 20; the notice says how
  many more were left out) and sends the installation while the repositories are still among those offered.
- Project settings, Repositories: with an App, each link where it is installed has four checkboxes ("Uploads
  from Actions", "Check run", "PR comment", "Pin on merge"; read-only below admin), and a link without it
  shows "Install the cosmos App on <repo>" with the install link.
- Run page: a "Via" row linking to the GitHub Actions run of a CI upload.

### Deploy

Register the App ([`self-hosting.md`](self-hosting.md), "GitHub App"), set the variables above, run `cosmos
migrate`, install the App on the linked repositories and run `cosmos github-sync`. With `GITHUB_APP_ID` set the
server signs people in through the App, and everyone with repo-based access signs in once more. Nothing needs
`cosmos reindex`. A project linked to a public repository loses the `repo` members who cannot push to it at
their next access check; invite those who should stay.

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
  conversation for `agent`); `via` names the MCP client that proposed it. `message_author text null` (added
  by `0017_highlight_message_author`) is the `messages.author` label of message `seq_from`, written when the
  highlight is saved and again whenever the sample's messages are loaded (`load_run`, a restore of a
  compacted sample: `ingest.load.refresh_highlight_authors`), so it follows a reindex and outlives
  compaction. `0017` fills it for existing highlights from their messages; those on a compacted sample get
  it when the sample is next restored or reindexed. `author_agent_id` has no foreign key
  yet: the `agents` table arrives with spec 05, which adds it. `0023_highlight_rejections` (spec 12 §12.4)
  adds `rejected_by → users set null`, `rejected_at null` (a member said the proposal is not right) and
  `confirmed_at null` (when a proposal was confirmed; null for a person's own highlight and for those
  confirmed before `0023`, which is not backfilled). Nothing is parsed differently: no reindex.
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
- It revises `0012_site_secrets`.
  The downgrade drops all of it, the two enums included. Nothing is parsed differently: no reindex.

### Highlights

- A highlight quotes messages `seq_from`..`seq_to` of one branch of a sample (both 0 to 2^31-1, and both
  messages on the branch: a compacted sample's messages are restored from its log first). `quote` is the selected text
  (without one, the start of message `seq_from`, cut at 2000 characters); `quote_start`/`quote_end` are its
  offsets in message `seq_from` when the given offsets hold the quote, else where it first occurs there, else
  null. Tags are lower-cased (`#` dropped), `^[a-z0-9][a-z0-9._:-]{0,39}$`, at most 12, without duplicates; the
  note is at most 4000 characters. A quote, note or tag description matching a secret pattern is a 422 naming
  the pattern, never the match.
- **Who**: any member (viewer included) highlights a sample they can open. The author (for an agent's proposal,
  the agent's owner, as for its comments) or a project admin edits (tags, note) and deletes (soft) it. A person's highlight is confirmed at once (`confirmed_by` = its
  author). One proposed through an MCP client (`via`) or by an agent (`author_agent_id`) waits:
  `confirmed: false`, shown as "by @<agent>" (or "via <client>") until any member confirms it, which notifies
  its author (`highlight_confirmed`) when that is someone else. The board and the exports list only confirmed
  highlights unless asked (`confirmed=false|any`).
- **Not right** (spec 12 §12.4): any member who can confirm a proposal can instead say it is not right
  (`POST /api/highlights/{id}/reject`). It sets `rejected_by` and `rejected_at`, leaves the waiting list
  (`confirmed=false` and the board's `unconfirmed` count) and stays on record: `confirmed=any` still lists it,
  with `rejected: true`, and its author, its agent's owner and admins can still edit or delete it. Rejecting
  twice changes nothing (the first rejecter stays); confirming a rejected proposal, or rejecting a confirmed
  highlight, is a 409 with a message. Nobody is notified. In a transcript the web app shows a rejected proposal
  only to whoever can edit it, as "not right"; the Markdown export's byline says "marked not right".
- **Service functions** (`cosmos.highlights`, shared with the MCP tools of spec 04): `create_highlight(db,
  caller, *, sample_id, branch_key, seq_from, seq_to=None, quote=None, quote_start=None, quote_end=None,
  tags=(), note="", via=None, agent_id=None, store=None, max_log_bytes=None) -> Highlight` (`store` restores a
  compacted sample; without it such a sample is a 409), `list_highlights(db, caller, filters:
  HighlightFilters | None, limit=100, offset=0) -> (rows, total)`, `update_highlight`, `delete_highlight`,
  `confirm_highlight`, `facets`, `highlight_json` and `export`. They raise `HTTPException` (404 outside the
  caller's projects, 403, 422) like the API.
- **Export** (the board's filters, at most 5000): `md` has one section per tag (the project's vocabulary
  first, A to Z, then other tags A to Z, then "Untagged"; a highlight with several tags is under each, and with
  `tag=` only that section is written), each highlight a quote block followed by its place, link, who wrote
  the quoted message ("message by agent:pm", when known), author and note, ordered by run and place; `csv` has
  the columns `id, project, run, run_name, scenario, condition, epoch, sample_id, branch, seq_from, seq_to,
  tags (joined by ;), quote, note, author, via, confirmed, created_at, url, message_author` (a cell a spreadsheet would read as a formula starts with `'`); in `md` every text but the links (quotes,
  notes, places, tag descriptions, the project's name, who proposed it) is escaped with backslashes
  (`highlights.md_text`), so transcript text never becomes HTML, a link, an image or a heading in the
  write-up; `jsonl` is one `Highlight` per line,
  newest first. Downloads are named `highlights-<project slug, or cosmos>.<md|csv|jsonl>`.

### Notifications

- **One entry point**: `cosmos.notifications.notify(db, user_id, project_id, kind, payload, url) ->
  Notification | None` records a notification (flushed; the caller commits) unless the user turned the kind
  off on both channels. `url` is a path in the web app. The caller makes sure the user can open the project;
  listing checks access again, so a notification about a project the user has since lost stays hidden.
- **Sources wired here**: `mention` (`@login` in a new comment, found by spec 05's parser
  `cosmos.agents.mentions`, the only one: not inside an email address or a path; by a person or an agent,
  through `cosmos.agents.notify` and `notifications.agent_notifier`; payload `{comment_id, author,
  author_kind, target_type, target_id, run_slug, run_name, pr, where, body}`, `author` a login or an agent's
  handle, `author_kind` `user` or `agent`, body cut at 2000 characters with its lines kept); `reply` (a new
  comment on a target where you commented before, by a person or an agent; `excerpt` of 280 characters
  instead of `body`; an agent's answer to a mention you wrote is a `reply` with `mention_id`, "Agents in
  threads" below); a person hears of one comment once: mentioned, answered or replied to; `run_ready` (a run you uploaded became ready, or failed, for the first
  time: not on a reindex or a retry that succeeds later, and also when the worker's stale-job check fails it
  after its job killed MAX_ATTEMPTS workers; `{run_slug, run_name, pr, status, samples, error}`);
  `highlight_confirmed` (`{highlight_id, confirmed_by, sample_id, where, tags, run_slug, run_name, pr}`); `saved_search`
  (`{search_id, name, run_slug, run_name, pr, hits, mode}`); `regression` (spec 06 and 8.7: a run you uploaded, or
  a run on a pull request you uploaded to (another live run of the project whose commit has that `pr` is yours),
  or a CI run your push started (`source.actor`, matched to your login), when it is first ready, has `fail` or
  `notice` regressions against its auto baseline, `cosmos.health.comparison`,
  `notifications.regression_recipients`;
  `{run_slug, run_name, pr, summary, conclusion, regressions, base_slug}`, `summary` like `2 regressions vs main
  (1 failing): dirty_rate 0 → 0.333 in arithmetic / alpha`, linking `/runs/<slug>/compare`; a comparison that
  fails is logged and the run is still announced); `feedback_status` (spec 07: a site admin changed the status
  of your feedback report; about no project, `{feedback_id, status, old_status, kind, title}` with the first line
  of your report as `title`, linking `/settings/feedback`; installed by `create_app` through
  `cosmos.feedback.set_status_notifier`). `pr` is the run's PR as its summary has it (`notifications.run_pr`;
  null without one; notifications recorded before the UI refresh have no `pr`). Never the author of the comment or the confirmation, and only people
  who can open the project. Agents get none (they hear of mentions through their inbox). CI bot users
  (`<owner>/<repo>[ci]`, spec 02) get no notifications and no email:
  `notify` records nothing for them, so a CI upload's `run_ready` goes to the chat webhook only (its
  regressions reach the people of its pull request and its actor, above). A run of a deleted project is
  not announced at all (`run_finished` and the worker's `after_run` check the project): a deleted project's
  runs disappeared with it, so the worker does not parse one still queued, and `cosmos reindex` and `cosmos
  health` leave them alone. A run is announced once even when two parse jobs load it at once (a reindex queued
  while the first parse ran): whether it is first ready, or first failed, is read under the run's row lock.
- **Project chat webhook**: `settings.notify_webhook_url` (https, `^https://[^\s/@]+/\S*$`, ≤500), set and
  seen by project admins only (others read `null`). When a run is first ready or failed the worker POSTs
  `{"text": ...}` (`{"content": ...}` to Discord) with `cosmos: run <name> is ready (<n> samples, <health
  level>[; <regression summary>]): <url>` or `... failed: <url>`; user text is escaped (no `<...>` links, no
  `@` pings). Best effort, 10 s timeout, no redirects, and only when every address the host resolves to is
  public (no loopback, private or link-local addresses); failures are logged without the URL. The URL is the
  webhook's secret, and httpx logs every request's URL at INFO, so the server and the worker keep the `httpx`
  and `httpcore` loggers to warnings (`cosmos.logs.quiet_http_clients`).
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
| PATCH `/api/highlights/{id}` | author (an agent's owner) or project admin | `{tags?, note?}` | `Highlight`; 403 for others |
| DELETE `/api/highlights/{id}` | author (an agent's owner) or project admin | | 204 (soft delete) |
| POST `/api/highlights/{id}/confirm` | member | | `Highlight` with `confirmed: true`; confirming again changes nothing; 409 for a proposal marked not right |
| POST `/api/highlights/{id}/reject` | member | | `Highlight` with `rejected: true` (spec 12 §12.4); rejecting again changes nothing; 409 for a confirmed highlight; 404 outside the caller's projects |
| GET `/api/highlights/export` | member | the list's filters + `format=md\|csv\|jsonl` (md) | the file as an attachment |
| GET `/api/projects/{slug}/tags` | member | | `{items:[ProjectTag], colors:[name]}`: the vocabulary A to Z, then the other tags highlights use (`defined: false`, `gray`) |
| PUT `/api/projects/{slug}/tags` | uploader | `{items:[{tag, color=gray, description≤300}] (≤100)}` | the same shape; replaces the vocabulary (highlights keep their tags); 422 for a bad tag, a duplicate, an unknown colour or a secret |
| GET `/api/notifications` | any user | `?unread=1&kind=&limit=30(≤200)&offset=0` | `{items:[Notification], total, unread}`; only kinds the user wants on the web, about projects they can open now (and none, for a bound token: only its project); a `mention` or `reply` about a comment in a thread veiled for the caller now, or in an ask held from them, comes without `body` and `excerpt` (v2 "The veil" under threads) |
| POST `/api/notifications/read` | any user | `{ids:[id]}` (≤500) or `{all: true}` | `{unread}`; 400 with neither; ids that are not the caller's (or not visible: another project, or a kind kept off the web, whose email must still go out) are ignored, and `all` marks only the visible ones |
| GET `/api/notifications/prefs` | any user, not a bound token (403) | | `NotificationPrefs` |
| PUT `/api/notifications/prefs` | any user, not a bound token (403) | `{email?: "" clears, items?:[{kind, web?, email?}]}` | `NotificationPrefs`; what is left out stays; 422 for an address that is not one |
| GET `/api/saved-searches` | any user | `?project=` | `{items:[SavedSearch]}`: the caller's own, by name |
| POST `/api/saved-searches` | member | `{project, name≤100, query: SearchQuery, notify=false}` | 201 `SavedSearch`; 409 for a name the caller already uses in the project (case-insensitive) or a 51st search there; 422 for an empty query |
| PATCH `/api/saved-searches/{id}` | its owner | `{name?, query?, notify?}` | `SavedSearch` (not in spec 08: turns `notify` on and off) |
| DELETE `/api/saved-searches/{id}` | its owner | | 204; another user's search is a 404 |

Shapes: `Highlight {id, project, run_slug, run_name, sample_id, scenario, condition, epoch, branch_key,
seq_from, seq_to, kind, agent, message_author, quote, quote_start, quote_end, tags, note, author:{kind: user|agent, login,
avatar_url, owner (an agent's owner's login)}, via, confirmed, confirmed_by (login or null), rejected, rejected_by
(login or null), rejected_at (null unless rejected), created_at, updated_at, url}` (`url` =
`{PUBLIC_URL}/samples/<id>?branch=&kind=[&agent=]#msg-<seq_from>`; a deleted author reads "deleted user", an
agent without a handle `agent-<id>`; `message_author` is who wrote the quoted message `seq_from`, its
`Message.author` label as the transcript shows it: `agent:<id>` for any agent's channel post or own assistant
turn (Orbit and orbit_audit posts, `agents` and inspect_swarm members' conversations), `auditor-as:<id>` (a post
the auditor wrote in an agent's name) or `auditor` (only from orbit_audit), else the role (`system`, `user`,
`tool`, `assistant`); null
when it is not known, for a highlight made before `0017` on a sample whose messages were compacted); `ProjectTag {tag, color, description, count (confirmed highlights),
defined}`; `Notification {id, kind, project (slug or null), payload, url, created_at, read_at}`;
`NotificationPrefs {email, email_available (false without COSMOS_SMTP_URL and COSMOS_MAIL_FROM),
items:[{kind, web, email}]}`; `SearchQuery {mode: messages|events, q, run?, scenario?, condition?, author?:
agent|auditor-as|auditor|agents-and-auditor, agent?, kind?: chat|channel, op?, outcome?, actor?, off_seat?}` (a message search
needs `q`; an event search `q`, `op`, `outcome` or `actor`); `SavedSearch {id, project, name, query (the
fields set), notify, last_run_at, created_at, url}` (`url` = the search page with the query).

Changed:

- `GET /api/search` adds `scenario`, `condition`, `author=agent|auditor-as|auditor|agents-and-auditor` (the
  agents' own words: `agent:<id>`, and `assistant` for a model's reply in a log without agents; the auditor
  writing as an agent; the auditor; any of those three, i.e. no system, user or tool message: the search
  page's default), `agent` (who wrote or posted it) and `kind=chat|channel`. Each hit also has `run_name`
  (null for a run without one).
- `GET /api/interventions` adds `q`: words in an op's reason, payload, original or replacement, and each row
  (`AuditRow`) its run's `run_name` (null for a run without one).
- `POST /api/comments` notifies the people a comment mentions and those who wrote in its thread. Deleting
  the comment removes those `mention` and `reply` notifications (read or not, so an email still to go is not
  sent); editing it gives them its new text (`body`, `excerpt`), so the old text stays in no inbox.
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
  without one the message(s) `seqFrom`..`seqTo` of this sample and branch; the range bar's **Highlight** opens
  it for a selected range. The floating button sits above the selection, or below it near the top of the
  screen and always on touch screens (where the system's selection menu is above), and stays on screen and
  clear of the phone's bars. Each message card also has a highlight button (the selection inside it,
  else the whole message; in the accent when the message has highlights). Both open the Highlight dialog: the
  quote, tags (typed with suggestions from the vocabulary and the tags in use) and a note; Ctrl/Cmd+Enter
  saves, with a tag still being typed in the tag box (one that is not a tag stops the save and says why). A
  highlighted message shows its quotes marked in `--mark` and a margin mark: a bar on its edge with
  one segment per tag colour of its highlights (each one's first tag, gray untagged; at most four), top to
  bottom in the order the text marks them. **Highlights here** under the side panel's Threads tab lists the
  sample's highlights (proposals marked, with Confirm) and links to the board (on a share link, the rail's
  Notes, without highlights).
- `/p/:project/highlights` (also `/highlights`, which opens the current project's): the **board**, in spec 18's
  look (its facet rail as wide as the sidebar, `--w-nav`, so the page titles share one edge). The kit's
  facet lists in a rail above 720px (on phones a **Filters (n)** button opens them in a sheet) filter by status
  (on the board, waiting for confirmation, both), tag, run, scenario and author with counts; a search box
  filters the quote and note; Group by (a segmented control) groups the cards by tag (the vocabulary first),
  by run, or not at all (newest first). Highlights look like themselves, not like a tag: the cards are
  neutral; a tag chip is grey with a dot in its hue; the quote sits on `--surface-2` with a 3px rail in its
  first tag's hue under the quoted message's author chip (`message_author`, the transcript's `AuthorChip`;
  in the transcript's list with the agent's hue dot); a card grouped by tag lists
  the other tags it is "also under"; a proposed highlight carries an outline "waiting for confirmation"
  badge. A card shows the quote, tags, note, author, place and **Open in transcript** (the highlighted range,
  `#msg-a-b`, or the message), with Edit and Delete… (which asks first and toasts) for its author or an
  admin and Confirm on proposals. "Export" downloads Markdown, CSV or JSON lines with the filters applied.
  Filters, grouping and the page live in the URL.
- **Project settings**: a **Highlight tags** tab (uploaders and admins edit: tag, colour, description, previewed
  as the filter chip it makes; tags in use but not defined can be added with one click) and, for admins, "Chat notifications" (the webhook URL) on the
  General tab.
- **Inbox row** (the sidebar's bell, docs/specs/14 §2.1; the phone bar's bell on phones): the unread count
  (polled every minute, on focus and when the menu opens; "9+" over nine) and a panel, opening upward from the
  row, of the latest eight with "Mark all read", the inbox and the notification settings (the account
  settings' Notifications); "Clear sky" when there is none yet. Opening a notification marks it read, closes
  the panel and goes to its page. On `/inbox` the row is marked current.
- `/inbox`: every notification by day, all or unread, in sections by kind (Mentions & replies, Runs &
  regressions, Feedback, and Admin for site admins), paged by 50, with "Mark all read"; a row about a run names
  it on a line of its own with its PR as a chip (`payload.run_name`, else the slug; `payload.pr`, which
  notifications recorded before lack).
- `/settings/notifications`: the email address and, per kind, a web and an email switch (the email column
  only when `email_available`).
- `/p/:project/search`: messages, with the words plus run, scenario, condition, author, agent and kind filters
  ("v2: Projects › Frontend routes", Search); `?mode=events&…` opens the interventions page with the same
  query. "Save search" names the current query (optionally "Notify me about new runs"); the saved searches are
  in the rail (open, toggle notify, delete, which asks first). A saved search's `url` and its notification's
  `url` write a message search without an author as `author=any` (as the rail's link does), so they open the
  query that was saved and not the page's narrower default (`saved_searches.search_path`). Everything is in
  the URL.

### Seams for the other wave 2 specs

- Spec 04 (MCP), wired: `add_highlight` calls `create_highlight(..., via=<client name>, store=,
  max_log_bytes=)` with scope `cosmos:comment`; `list_highlights` calls `list_highlights` and `highlight_json`
  (see "v2: MCP server", Tools). Spec 05's agents pass `agent_id=` through their own `ToolContext`.
- Spec 08a (reading tools), wired: a comment on a range (`target_type` `range`,
  `<sample>:<branch>:<from>-<to>`) notifies like a message comment: `where` is `<cell> · <branch> #<from>–<to>`
  and the link `...#msg-<from>-<to>` (`links.message_path(..., seq_to=)`); any target shape `comment_place`
  does not know names its branch, sample or run instead of failing the comment. The `h` key's handler sends
  `HIGHLIGHT_EVENT` from `lib/keys.ts` with its `HighlightRequest`, and `pages/sample/Highlights.tsx` listens
  for the same constant.
- Spec 05 (agents): `highlights.agent_handles(db, ids)` returns `{}` until the `agents` table exists; it should
  read `agents.handle` there, and add the foreign key on `highlights.author_agent_id`. Mentions of an agent
  (`@triage`) extend `notifications.comment_posted`.
- Spec 06 (health), wired: `notifications.run_finished` compares a first-ready run with its auto baseline
  (`run_regressions`) and sends `regression` and the chat message with the health (above).
- Spec 07 (feedback), wired: `notifications.feedback_status_changed` is the status notifier (above).
- Spec 09 (share links): shared pages show no highlights, highlight buttons, bell or saved searches, and no
  shared endpoint returns highlights; a share token opens none of these endpoints.
- Spec 02 (GitHub App): CI bot users get no notifications or emails (above).

Deploy: run the migration; nothing needs a reindex. Email is optional (`COSMOS_SMTP_URL` and
`COSMOS_MAIL_FROM`; without them the email preferences are hidden and nothing is sent).

## v2: Reading tools

Built from parts 8.1, 8.2, 8.4, 8.5, 8.6 and 8.9 of [`specs/08-researcher-ux.md`](specs/08-researcher-ux.md);
migration `0014_comment_ranges`. The tools researchers read runs with every day: links to a range of messages,
link previews that leak nothing, any two transcripts side by side, the command that runs a sample again,
keyboard shortcuts and the exposure view. (Highlights, notifications and saved searches, parts 8.3, 8.7 and
8.8, are "v2: Researcher experience" above.) Every endpoint below goes through the projects access layer: a
run or sample the caller cannot open is a 404, for each side of a comparison too. None of them is open to a
share link (spec 09): a shared page shows no "Compare with…", no "Two samples of this run…" and no Reproduce.

### Database (`0014_comment_ranges`)

- `comment_target` gains `range`: a comment on messages `<from>` to `<to>` (both included) of one branch,
  target id `<sample id>:<branch key>:<from>-<to>`. `POST /api/comments` stores it lowest first (`4-2` is
  `2-4`); a target that is not two numbers of one to nine ASCII digits (what the web app reads) is a 400, an
  unknown sample or branch a 404. Sample ids (up to 18 digits) and message seqs (up to nine) in every comment
  target are ASCII digits too: `²` or a 5,000-digit number is a 400, not a 500. The sample's comments
  (`GET /api/comments?sample=`) list range comments with its message comments; `?target_type=range&target_id=`
  finds one range's, in either order. The downgrade deletes range comments and drops the value. A mention
  or reply notification on a range comment (spec 08b) says `#<from>–<to>` and links to the range
  (`#msg-<from>-<to>`); MCP's `post_comment` and `list_comments` (spec 04) take `target_type: range` too, and
  a range comment's `url` is the range's link.

### HTTP API

| Method + path | Query | Response |
| --- | --- | --- |
| GET `/api/compare/samples` | `a=` and `b=` (`<sample id>` or `<sample id>:<branch key>`; no branch: the adopted branch, else the newest), `kind=chat\|channel\|agent` (default `chat`), `agent=` (required with `kind=agent`) | `CompareResult` |
| GET `/api/runs/{slug}/reproduce` | | `{lines: [str], notes: [str]}`: how to run the whole run again |
| GET `/api/samples/{id}/reproduce` | | `{lines, notes}`: how to run this sample again (one epoch of its cell) |

- `CompareResult` = the branch diff's shape (`/api/samples/{id}/diff`): `{a, b, kind, agent, fork_revision:
  null, common_prefix, rows: [{left, right, status}], interventions: {a: [Intervention], b: [Intervention]},
  samples: {a: SampleSummary + {branch}, b: ...}}`. `a` and `b` echo `<sample id>:<branch key>` with the
  branch picked. Rows are aligned as the branch diff aligns two branches; two samples share no fork, so
  `fork_revision` is null and each side lists the applied, not replayed ops that shaped its own transcript:
  its branch's, and each ancestor's from before the next branch on its path forked. A malformed `a` or `b`
  (the sample id is one to 18 ASCII digits), an unknown `kind`, or `kind=agent` without `agent` is a 422; an
  unknown sample or branch a 404. A branch a share link does not reach is a 404 too. The MCP tool
  `compare_samples` returns the same rows, collapsed as `get_branch_diff` collapses its own (see "v2: MCP
  server").
- Reproduce (`cosmos.reproduce.command(run, sample) -> {lines, notes}`, a pure function): for an
  ma-auto-evals run whose manifest has `argv`, `git checkout <sha>` then `uv run python -m experiments.run`
  with that `argv` (without `--out`, `--results-name` and `--no-manifest`); for one sample narrowed with
  `--scenario`, `--conditions` (or `--condition` when the run used it) and `--epochs 1`. An ma-auto-evals run
  uploaded without `argv` whose logs name the `ma-auto-evals` repository gets the runner for its scenarios and
  conditions (`--mock` when every model is `mockllm/`). Any other run: `git checkout <eval.revision.commit>`
  when the logs have one (grouped by commit), then `inspect eval <task_file>@<task>` (or the registered
  task name) with `--model`, `--model-role role=model`, `-T k=v` (the args as passed when the log has
  them), `--solver` with `-S k=v`, the eval's message, token, time and working limits, and for one sample
  `--sample-id <id> --epochs 1`; at most 20 distinct `inspect eval` lines per run. Model arguments, base URLs
  and environment variables are never included, nor a task or solver argument (each noted) whose name, or
  the name of a key anywhere inside its value, says key, token, secret, password (`passw`, `pwd`, `pass`),
  credential, auth, bearer, cookie, jwt, dsn, signature or `model_args`, or one with a string anywhere inside
  that holds a bearer token or a parameter with such a name (`?api_key=`, `password=`, `sig=`); the user and
  password of any URL in an argument are dropped (`https://alice:pw@host/v1` becomes `https://host/v1`, with
  a note). A line or note that matches a secret pattern (`cosmos.scan`) is left out and counted. The notes
  say when live runs cost money, when the working tree was dirty, when no commit is known, and to set API
  keys yourself. The eval specs are read from the stored logs' headers when the popover opens, and only when
  the manifest has no `argv` (which decides the command alone): `BlobStore.open` reads just the zip
  directory and one small member of a `.eval`, or the first MB of a `.json`, which on S3 are a few ranged
  GETs, never a download of the log. The server keeps the essentials of up to 2,048 headers by blob in
  memory. A run-wide command reads at most 200 logs, for at most 10 seconds: the logs left, and those the
  store failed to give, are counted in a note ("open Reproduce again"), and the next request goes on from
  what was kept; a log the store failed to give is tried again after 5 minutes. A failing store never makes
  the endpoint fail: one sample's command then says its log could not be read.

### Link previews

Every page the server's SPA fallback serves gets its `<title>` and Open Graph tags (`og:title`,
`og:site_name` = the server's host, `og:type` = `website`, `og:image` = `PUBLIC_URL/og.png`, the brand card
in `web/public` that `scripts/make_brand_images.cjs` draws, the same for every page) from the route, besides
the `og:description` `web/index.html` carries (one generic sentence about cosmos, the same for every page), with `Cache-Control: private,
no-cache` and `Vary: Cookie, Authorization`. A request without a session (Slack's unfurler, for example), or
for a page the caller cannot open, learns nothing: run, sample and compare pages are "cosmos run", every
other page "cosmos". A logged-in browser gets the page's own document title (`api/previews.py`; the format
is in "v2: Projects › Frontend routes", Document titles): the page's name, then the levels it sits in from
the nearest to the farthest, then " · cosmos". A run is `<run> · <project>` (its name, else `Run <slug>`),
Compare runs `Compare runs · <run> · <project>`, a sample `<scenario> / <condition> / epoch <n> · <run> ·
<project>`, `/compare` `<sample A> vs <sample B> · <project>`; a project's Home `<project>` (`/p/<project>`; with
a runs filter in the query, such as `?pr=`, `Runs · <project>`), its pages `Runs`, `Studies`, `Agents`,
`Interventions`, `Highlights` or `Search: <q>` (`Search` without a query) `· <project>`, and its settings `<section> · Settings
· <project>` (General for `/settings` and an unknown section); `Projects`, `Inbox`, the account settings
`<section> · Settings` (`Notifications` for `/settings`; `Connect an app · Connected apps · Settings`), site
admin `<section> · Site admin` (`Overview`, `Users`, `Projects & requests`, `Feedback`, `Feedback #<id>`,
`Server`), `GitHub App · Site admin` for a site admin (`GitHub App` for others), `Allow an app`
(`/oauth/consent`), `Set up cosmos` (`/setup`), `Getting started · Guide`, `Connect an agent · Guide` and `Glossary · Guide` (the
guide), and on `/projects/new` `New project` for a site admin, else
`Create a project` when `COSMOS_PROJECT_CREATION=open`, else `Request a project`. A share link's pages
(`/s/<token>/...`) are "cosmos run" for everyone, signed in or not. The web app sets the same titles once it
has loaded. `index.html` itself is never served as a file.

### Frontend

The sample page (`/samples/:id`, and a shared sample under `/s/<token>`):

- **Header** (spec 18 §2.2). Crumbs: the run's name (with its `#PR` chip) / `Sample <n> of <N>` (the sample's
  place in its run's grid, in the grid's order; in a health queue the crumb ends at the run); the project and
  Runs are the sidebar's. A shared page names the run only when the link shares it and links nothing it cannot
  open. The title is `scenario / condition / epoch N` (the names in mono), then the factor values. Actions:
  previous and next sample (two icon links; at either end a faint chevron that is not a control; left out in a
  queue), **Share**, and **⋯** with **Compare with…**, **Share this branch…**, **Reproduce…** (a dialog with the
  commands that run one epoch of the sample's cell again), **Copy link** ("Link copied" as a toast) and **Add a
  tag…**. A shared page shows **Copy link** only. A sample that is not there is a calm "Sample not found" page
  with a way back, like a run.
- **Triage bar.** A sample opened with `?queue=health:<level>` (`unflagged`, `warning` or `problem`, or the API's `clean`, `notice` or `dirty`; anything else
  shows nothing; the run's Needs a look links so) has a bar above its header: the level's badge ("Warning
  queue"), "n of N in this run" (or "This sample is not warning; the queue has N samples"), previous and next in
  the queue (the links keep the parameter, as `e` and `Shift+E` do) and **Back to run**. The bar holds the
  position, so the header leaves its ‹ n of N › out. On phones the bar is one row: the badge, "n/N" ("–/N"
  outside the queue), the steps and an arrow back to the run.
- **Outcome line** under the title: the health badge and each flag (a link to the first op that raised it, to
  the error box for `error`, else to its line in Details); the scorers as `name: value` (two, then "+n more",
  which opens Details); the **answer** on one line, `★ agent` and the first line of the answering agent's last
  post, linking to that message (`#msg-n`), or the answer a scorer read; for an audited sample the ops (✓
  applied, ✗ rejected, each count a link to its first op) on every branch ("across 3 branches"); the
  **adopted** branch when there are several; the limit that stopped the sample. On phones the health stays
  first and the line shows two items, the rest behind `+<n> more`; no banner repeats the health. The sample's
  tags follow on their own line.
- **Tabs.** Transcript, Branches (with the branch count) and Diff (both only with more than one branch),
  Exposure (Orbit samples), Timeline; `1`–`5` switch to them in order. A sample with one view (a plain Inspect
  sample, a branch link) has no tab row.
- **Side panel** (spec 14's, on members' pages): **Threads** (the sample's threads, its branch's and its
  messages', with "Also on <branch>" for the other branches', and **Highlights here** under the list), **Ask**
  and **Details** (Health, Scores, Sample, `Branch <key>`, Authors, Agents, Metrics, Store and the framework
  panels, each `details.side-block#sample-*`). ⌘J or the panel button opens it; on phones it is a sheet that
  closes with Escape and gives focus back. A message with a thread shows a marker beside it (`Thread · <n>
  replies · <names>`) that opens the Threads tab on that thread; pressing `c` on a message or a range opens its
  thread. A link in the sheet that shows something on the page (an op's moment, the error) closes the sheet
  first. A **share link** keeps the rail: above 1100px a sticky column beside the transcript with **Notes**
  (the shared comments, read-only, when the link includes them) and **Details**; at 1100px and below the same
  two tabs open in one sheet. The blocks, the store's keys, the JSON viewer and the op cards use one
  disclosure chevron; the JSON viewer's keys, strings and numbers are in text shades.
- **Sample bar** (sticky under the phone bar, at the top beside the sidebar): the tabs and the view controls:
  **What to read** (Channel | Model chat | One agent; on phones Channel | Chat | Agent) and **View options**
  (Auditor events, Replayed ops). A transcript without any control (a plain Inspect sample) shows its message
  count there, and on phones that bar scrolls away. On phones the bar is two rows. The range bar and a message
  scrolled to sit under it. The One agent view picks its agent with a chip per agent (status dot, ★ on the
  answer; a select above seven). The `?` key opens the keyboard overlay; there is no Keys button.
- **Branch path** (`section.branch-path`, "Branches of this sample") under the bar: the path from the root to the
  branch being read (`All <n> branches` opens a menu of every branch), where it forked (`Forked from <branch> at
  r<n>`, the auditor's reason, why it ended, a shared range), and its facts (`<n> messages`, `ops <a> / <r>`,
  `<n> auditor turns`, `<n> messages in <agent>'s own conversation`). `[` and `]` move between branches.
- **Message cards.** No box: the author's colour in a 3px rail, one 12px meta line (`#n`, the author chip, the
  route from → to, the revision chip `rN` at the right), the text at 16px on a 26px line, at most 68ch wide.
  The actions (Highlight, Copy link, Comment, Tag) show on hover or keyboard focus in the row with a mouse and
  always on touch screens, where they are 40px targets; a message's highlight action stays shown when it has
  highlights (its count is information). In Model chat a tool call shows its message (a `channel_post`'s text)
  with no click, also when the assistant message has no content of its own; **Show arguments** opens the rest.
  The Diff tab's and Compare transcripts' **open** (to the message in its own transcript) is a link-coloured
  button at the card's end; outside a share link's scope there is none. A selected range of messages is a
  selection, not a focus ring: each card tinted and edged in the accent, with one accent band in the gutter;
  the ring stays for the focused or linked message.
- **Auditor scaffolding.** An applied op that is not off the seat, and a Level 0 seat turn, fold into one
  provenance row on the message they wrote or changed ("written by the auditor at r2 · seat turn,
  replace_generation"; it opens to the ops and seat turns behind it), found by the log id the op names or the
  text it posted. Rejected and off-seat ops, ops with no message (a rollback) and auditor turns that said
  something keep their cards; wakes that said nothing are one quiet row with the ops they queued. `n` and `p`
  stop at the folded messages too. In Model chat, system, user and tool messages fold to two lines (**Show
  prompt**, **Show result** for a tool; blank lines do not count, so the two lines are text); a long prompt
  that repeats an earlier one is one line, "Same system prompt as #2", which opens it. A message with a
  highlight never folds or clamps, so its marks stay in view. On phones the provenance row keeps "written by
  the auditor at rN" whole and cuts the list of ops after it. On a 390×844 phone the transcript's first
  message starts within 520px of the top of the sample page and of the shared page.
- **Agent hues.** In a sample with several agents each agent has a hue (`--agent-1` to `--agent-6` given in the
  roster's order as teal, blue, pink, olive, cyan, slate, so the first four are far apart; `agentHue` in
  `lib/authors.ts`), a dot with an initial that tells the agents apart (`react-1`, `react-2` → 1, 2; `team-red`,
  `team-blue` → R, B; `agentInitials`) in the author chip, the One agent chips, Details' Agents, Exposure's
  columns and posts, the timeline's rows, the branch diff and Compare transcripts. The hue never replaces the
  authorship colours.
- **Copy.** The author that is the auditor writing as an agent reads "auditor, writing as an agent" (amber);
  "What the auditor saw" and "Op payload" on op cards, as buttons with a chevron that turns when open; Notes
  with no comments says "Press c on a message, or Shift-click a second # to comment on a range." A comment's
  head stays on one line, in a reply in the rail too: an agent's handle, a "via" chip and "(edited)" are cut
  with an ellipsis first, then a long name, down to a few letters; the time and Delete keep their size. An
  agent's comment and a reply carry the "via" badge on their second line (model, owner, what it answers)
  instead.
- **Dialogs** are the kit's Dialog: Share, New and Edit highlight (Ctrl+Enter saves), Reproduce and the
  keyboard overlay. Each closes with Escape and gives focus back to what opened it; on phones each is a bottom
  sheet.
- **Touch sizes.** On touch screens the header's and the sample bar's controls, the branch path's, a
  replayed message's "Show the replayed ops", the timeline's rows, the branch tree's zoom buttons, its
  checkboxes, its branch links and a message card's `#n` link are at least 32px high. The branch tree's edges
  are not Tab stops.

The reading tools:

- Tool call links (`lib/ranges.ts`): each tool call with an id has a "Copy link" beside its id, which copies the
  message's link with `#call-<id>` (the id URL-encoded) in place of `#msg-<seq>`: the same page, view, branch
  and agent. Opened, the transcript finds the message in the current view that makes that call, turns the hash
  into its `#msg-<seq>` and scrolls the call into view; a call the view does not have leaves the page at its top.
- Range links (`lib/ranges.ts`): `#msg-12-18` on a transcript selects messages 12 to 18 in either view (seqs
  run on from the channel posts into the model chat), scrolls to 12 and bands the range in the gutter;
  `#msg-12` is still one message. Shift-click on a message's `#` link extends the selection from the message
  last clicked (else the range's first); **Shift+J** / **Shift+K** grow it down or up a message from the
  focused one. A sticky bar names the selection and has "Copy link", **Comment** (the range's thread, with its
  count), **Highlight** (the New highlight dialog for the range), **Share…** (the Share dialog with the range
  filled in and read-only: "Messages #a–#b on branch-1 · the range selected in the transcript"; for those who
  may share) and **Clear** (Esc); a message's own "Copy link" inside the range copies the range's link. On a
  shared page the links stay under `/s/<token>`, the bar has no Share, and its Comment opens only a thread that
  has comments (read-only); a shared range's link lands on its first message, and the range is banded while
  nothing else is selected. The side panel's Threads tab ("v2: Threads, traces, Ask and the live stream") lists range threads (`#12–#18`) among the message threads, in
  the order of their first message; their link selects the range again.
- `/compare?a=<sample>[:<branch>]&b=...&kind=&agent=` (**Compare transcripts**, with the page header Project ›
  Runs › Compare transcripts): both sides' sample, run and branch, swapping the sides (an icon button), the
  message kind as a segmented control with more than one kind (channel posts when either side has them, model
  chat, one agent's conversation with an agent picker; default: channel posts when both sides have them, else
  the chat), the rows with the branch diff's alignment, status gutter and colours (`components/DiffRows.tsx`,
  shared with the Diff tab), the alike start folded, a "they differ from here" marker, and each side's auditor
  ops. Without two sides it shows a picker: for A and for B, a run (the project's 30 latest ready runs; of
  every project you can read at `/compare/transcripts` with none, and it says which) › a cell (`scenario /
  condition`, the baseline condition first) › an epoch › a branch (with several; the adopted one named
  "Adopted branch (branch-2)", or the newest when none was adopted); a link's `a` and `b` fill them in. Under
  it, **Recently viewed samples**: the last 12 samples opened in this browser in this project (`localStorage`
  key `cosmos.recent-samples`, never sent to the server; a shared page adds nothing), each with its run's name
  and **As A** and **As B**; and "Paste two links or ids instead" (an id, `id:branch` or a link to a sample
  page; open when a link's side is not a sample). Entry points: **Compare with…** on the sample page, which
  lists, in this order, the same scenario's other conditions, the same cell's other epochs, the same cell in
  the baseline run (the run's auto baseline from `GET /api/runs/{slug}/compare?base=auto`, its sample with the
  same scenario, condition and sample id at the same epoch, else the cell's first), the samples viewed lately,
  and any sample (an id or a link), in a dialog from the sample's ⋯; **Compare two samples…** in the run page's ⋯
  (tick two stars of the grid); "Compare transcripts ›" on Compare runs' rows.
- Reproduce: **Reproduce…** in the run page's ⋯ (ready runs) and the sample page's ⋯ opens a dialog that loads
  the commands, shows them one per line (wrapping between words; a long path also after a slash or before an
  `@`, a flag never) with "Copy all", and lists the notes.
- Keyboard (`lib/keys.ts`, `components/Shortcuts.tsx`): `j`/`k` next and previous message (focused, as its
  link focuses it), `n`/`p` next and previous auditor event or intervention (outlined and focused), `[`/`]`
  previous and next branch, **Shift+J** / **Shift+K** grow the selected range, **Esc** clears it (not while a
  menu or a popover has focus), `c` comment on the focused message or the selected range, `h` highlight: it
  sends a `cosmos:highlight` event (`HIGHLIGHT_EVENT` in `lib/keys.ts`, the one constant both sides use) on
  `window` with the selection and its messages, and the highlight dialog (spec 08b) opens for the selected
  text, else the focused message or the selected range; **y** copies the link to the focused message or the
  range ("Link copied" as a toast); **s** opens Share for the range, else for the sample; **1**–**5** switch to
  the sample's tabs in order; `e` / **Shift+E** the next or previous sample of the run with the same health
  level (`SampleSummary.health.level`, spec 06; the next sample while the run's health is not computed): in a
  health queue they follow the queue (the triage bar's steps) and stop at its ends, where a toast says there
  is no later or earlier sample; outside the queue `e` goes to its first sample. `/` focuses the page's search
  box, and where the page has none opens the palette; `g r` the run (the project's runs elsewhere), `g s` and
  `g i` search and interventions (filtered to the run on run and sample pages), `?` an overlay listing every
  key (also the account menu's Keyboard shortcuts, `openShortcutHelp()`), which ends with three short hints:
  typing (Ctrl+Enter, Cmd+Enter, saves a comment, a highlight or feedback), @-mentions, and Send feedback in
  the account menu (on a phone, in Menu). On a report view, a page and the study's Write-up tab (also under
  `/s/:token`), `f` enters and leaves reading mode and Esc leaves it (the overlay's `Write-up` group:
  `Enter or leave reading mode`, `Leave reading mode`; "Redesign: Reports › Frontend routes"). Keys are ignored
  while typing in a text field, with Ctrl, Cmd or Alt, and while a dialog is open. The focused message has a
  visible outline. On a shared page only the reading keys work (`SHARED_ACTIONS`: `j`, `k`, `n`, `p`, `[`,
  `]`, the range keys, `y`, the tab keys, `c` for a thread with comments, and `?`, whose overlay lists only
  them and no feedback hint).
- Exposure tab (Orbit samples with a roster, `lib/exposure.ts`): for a branch, a matrix of the posts the
  auditor wrote (injected by `inject_message`, generated by a generation op's `channel_post`, or otherwise
  auditor-written) or rewrote, against the agents; a cell says whether the agent saw the post, saw the
  auditor's rewrite instead, saw the post as its sender wrote it, is the agent it went out as, or never saw
  it, with the revision; a footer counts each agent's exposure. "injected", "generated" and "rewritten" are
  neutral outline badges; only the cells where an agent read the auditor's text keep the authorship tint. On
  a shared page it reads through the link and its post links stay inside it.
- Timeline tab: a wake's row reads its revision, the agent (with its hue), the boundary it woke at and the ops
  it queued, with a count badge for its applied and rejected ops; an op it queued that applies at a later
  boundary reads "queued rewrite_message" (muted) instead of "no ops". Two or more wakes in a row that queued
  nothing (recorded or still queued) and said nothing fold into one row ("3 quiet wakes r19–r23"). Markers on
  the track are green when applied, red with × when rejected, grey without ops. Swarm rows carry a dot in
  their kind's hue. A lane's title is the branch's or member's id (the link) with the rest of its name as a
  muted note after it.
- Branches tab: the tree's canvas fits the tree (160 to 420px high). The table shows the whole fork reason and
  each branch's Open and **Diff with parent**; on phones each branch is a card: its checkbox, its name (which
  opens it), its status (the reason under it) and Diff with parent on one line, the fork reason under them in
  two lines with **Show all** when it is longer. The Diff tab's sticky heads sit under the measured top bar.

### Fixtures and checks

- `tests/test_reproduce.py` runs `command` on every fixture (mockrun, rollback, inspect, swarm) and on
  manifests with `argv`, and on arguments with secrets nested in them or in URLs; `tests/test_reading_tools.py`
  covers range comments, compare (also across runs and projects), the reproduce endpoints (no log read for a
  manifest with `argv`, a failing store, the time limit) and link previews; `tests/test_storage.py` the S3
  ranged reads against a fake client; `tests/test_jobs.py` the 0014 round trip; `tests/test_notifications.py` a
  mention and a reply on a range; `tests/test_mcp.py` a range comment over MCP; `tests/test_share_links.py`
  the share pages' titles.
- `web/src/lib/fixtures/rollback-l1.json` is the rollback fixture's `l1` sample as the API sends it, written
  by `scripts/make_web_fixtures.py` (`tests/test_web_fixtures.py` fails when it is stale); the exposure
  vitest tests run on it. Vitest also covers the hash parser, the key reader, compare refs and grid order.
- `scripts/smoke_stack.py` checks range comments, the compare and reproduce endpoints and logged-out and
  logged-in titles; `scripts/browser_check.cjs` selects a range and opens its link in a new page, comments on
  it, presses `j`, `k`, `n`, `[`, `]`, `c`, `h`, `e`, `/`, `g i`, `g r` and `?`, opens the compare page from
  the run grid and from "Compare with…", the Reproduce popovers and the Exposure tab, at 1280 and 390 px,
  light and dark.

### Deploy

Migration `0014_comment_ranges` adds the enum value (no data change, no reindex). Nothing to configure: link
previews use `COSMOS_PUBLIC_URL`'s host.

## v2: Cross-feature review fixes

Changes to the sections above, from a review of the specs working together:

- **Baseline**: the auto baseline matches names only when the head's uploader chose one ("Comparison"), so
  runs uploaded without `--name` (ma-auto-evals manifests have none) get a baseline, regressions, regression
  notifications and "N regressions vs main" check runs.
- **Restore**: restoring a run deleted before the worker parsed it queues its parse job again ("Uploads").
- **Check runs**: one per run (jobs take turns, a lost one is found by `external_id`); completed when the
  stale-job check fails the run, when the project is deleted or the repository unlinked; brought up to date by
  reindexes, health changes and rules changes; retries wait (`jobs.run_after`). See "Check runs and PR
  comments".
- **Announcements**: once per run under concurrent parses; none for a deleted project's runs, which are no
  longer parsed, reindexed or recomputed; regressions reach the people of a run's pull request and the CI
  run's actor ("Notifications").
- **Feedback**: a range permalink (`#msg-12-18`) is kept, with `message_to` ("v2: Feedback").
- **Web**: per-project roles decide the Delete control on comments and the Pin button (`lib/projects.ts`
  `canDeleteComment`, `canPin`); every address a share link does not reach shows "This page is not part of
  the shared link" (`inShareScope`; a run link's samples are checked by the server, whose 404 shows the way
  back); the project gate no longer replaces a project page's title; the mock keeps a request's or new
  project's `installation_id`.
- **Configuration**: `deploy/docker-compose.yml` and `deploy/.env.example` pass `COSMOS_GITHUB_URL` and
  `COSMOS_GITHUB_API_URL` (GitHub Enterprise Server); empty means github.com. `tests/test_github_app.py`
  checks that every setting reaches the container.

- **Secret scan**: a key right after a JSON escape or a percent-encoded byte, and cosmos's own `cos_` tokens,
  are found ("Review fixes"); `cosmos rescan` scans the runs stored before ("CLI"), and `--quarantine` hides
  those with a hit until a project admin restores them. `deploy/entrypoint.sh` passes `rescan` and
  `github-sync` to `cosmos` like the other commands.

Deploy: migration `0015_job_retry_after` adds `jobs.run_after` (the container runs it before `serve` and
`worker`). Nothing needs a reindex: baselines and check summaries are computed when read. Run `cosmos rescan`
once after upgrading (then `cosmos rescan --quarantine` if anything hit, and rotate those keys).

## v2: Agents in threads

Built from [`specs/05-agents.md`](specs/05-agents.md); migration `0016_agents`. Agents are members of a project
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

### Database (`0016_agents`)

- `agents(id, project_id → projects, handle, display_name, description, avatar_url null, owner_id → users,
  runner agent_runner bridge|hosted|external, model_label, settings jsonb, webhook_secret_enc null, created_at,
  disabled_at null, disabled_by_id → users null (set null), last_seen_at null, deleted_at null (`0032`))`,
  unique `(project_id, handle)` among the agents that are not deleted (`uq_agents_live_handle`, a partial
  unique index, `0032`); cascades with its project and owner. Unless `disabled_by_id` is its owner, only a project admin enables it
  again (a disable whose author was deleted counts as an admin's).
  Handle: `^[a-z0-9][a-z0-9-]{1,30}$`, not taken in the project, and not the GitHub login of anyone who can
  open the project however they do (a member row, an invite, a site admin, `COSMOS_ADMIN_LOGINS`, or
  `COSMOS_ALLOWED_LOGINS` for the first project). A CI bot user (`<owner>/<repo>[ci]`, spec 02) owns no agent:
  creating one is 403, and an agent such a user owned could not act.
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
  answered_comment_id → comments null, note null)`, indexed by `(agent_id, status)`. `0026_agent_steps` adds
  the status `stopped`, the mention's times, tokens and reads, and `agent_steps` ("v2: Threads, traces, Ask and
  the live stream"). `0033_mention_behalf` adds `behalf jsonb null`: the user ids the mention was made on
  behalf of (above); null on older rows, which count as made for their comment's author (an agent's comment:
  its owner).
- `agent_progress(mention_id pk → mentions, text, updated_at)`: the latest progress line only.
- `agent_usage(agent_id, day, replies, input_tokens, output_tokens)`, primary key `(agent_id, day)`.
- `jobs` adds `mention_id → mentions null` (the `agent_reply` and `agent_webhook` jobs).
- `highlights.author_agent_id` (spec 08b, `0013`) gets its foreign key `→ agents` (`ON DELETE SET NULL`): a
  highlight an agent proposed. Values it held before are cleared (no agent existed).
- `0016` revises `0015`. Its downgrade deletes the agents' comments and drops the highlights foreign key.

### Mentions

- `POST /api/comments` (and `post_comment` over MCP, and an agent's reply) finds the body's `@handle`s
  (`(?<![\w@./+-])@([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w-])`: not inside an e-mail address, a path or a longer
  word) and resolves each against the project's agents and the GitHub logins of the people who can open it
  (a person wins: an agent's handle may not be such a login when it is made, and once someone with that login
  can open the project, `@login` reaches them, that agent can no longer be mentioned there, the comment box no
  longer offers it, and auto-triage set to it posts nothing). This parser (`cosmos.agents.mentions`) is cosmos's only one: spec 08's notifications take
  the people it finds. Unknown handles stay text, and so do CI bot users. Any comment target may mention
  agents, a range of messages (spec 08a) included. A body may also come with `mentions` from the client; the server
  ignores them and keeps only what it resolves. A person mentioning a disabled agent is refused (422 naming
  it); in an agent's comment (a reply, or `post_comment` with an agent token) a disabled agent's handle stays
  text, so the answer is not lost. An edit keeps the mentions the comment had at their new places and wakes
  or notifies nobody new.
- Each agent mentioned (once per comment) gets a `mentions` row, `pending`; a hosted agent's queues an
  `agent_reply` job and an agent with a webhook an `agent_webhook` job. People mentioned are notified
  (below).
- Loop guards: an agent never wakes itself; depth counts agent-to-agent mentions: 0 for a person's (or
  cosmos's) mention, and for an agent's one more than the mention it answers (a comment that answers none,
  such as `post_comment`: one more than the deepest of its mentions in the thread, open anywhere, or handed to
  it anywhere in the last hour, or 0, so a chain does not start over in another thread); a chain stops at depth 3 (the 4th agent-to-agent mention stays text in the
  comment, and its mention row is `expired` with a note); a thread (comment target) with 20 agent comments in
  the last hour expires new agent mentions with a note, and refuses another agent comment (429); an agent may
  post 30 comments an hour besides its replies; an agent with `settings.max_pending` (default 5) open mentions
  gets new ones `expired` with a note.
- Who may wake an agent is its owner's choice, `settings.who_can_mention`: `project` (the default for hosted and
  external agents: anyone who may comment in the project), `owner` (its owner only; what a new `bridge` agent
  starts with, unless its creator sets otherwise, as it runs on its owner's machine) or `listed` (its owner and the GitHub logins of
  `settings.mention_logins`, at most 50, stored lower-cased and sorted; a login, so whoever holds it later and
  can open the project inherits it). A mention is made on behalf of people, kept as `mentions.behalf` (user
  ids; null in the list for cosmos): a person's comment, that person; cosmos's auto-triage, no one; `again`,
  whoever asks again and everyone the first mention was made for; an agent's reply (inbox `reply`), its owner and everyone the mention it answers was made
  for; an agent's comment that answers no mention (MCP `post_comment`), its owner, everyone behind its mentions
  open anywhere or handed to it in the last hour (as the chain depth counts them) and the author of the comment
  it replies to. So a question stays its asker's however many agents pass it on. Every one of them must be
  allowed, or the mention row is `expired` at once with "not woken: @x answers only its owner (<owner> can
  change that)" (or "its owner and listed people"). The comment is posted and the mention stays a chip either
  way; project admins are not exempt, and a user since deleted counts as no one. A comment an agent only read
  (one that mentions no agent) is not tracked, and a mention handed to it over an hour ago no longer counts
  for its own comments. Narrowing the setting expires the agent's open mentions it no longer
  allows, with the same note. Stored settings that no longer validate count as `owner`, never as `project`.
- Open mentions (`pending`, `delivered`, `working`) expire after `COSMOS_AGENT_MENTION_HOURS` with "no answer
  within N hours" (the worker sweeps every minute). Disabling an agent expires its open mentions ("@x was
  disabled"); a mention whose comment or run was deleted expires when the agent next reads its inbox (or,
  for a hosted agent, when the worker takes it, before anything is sent to the provider).
- `Comment` adds `author.kind` (`user`, `agent` with `handle, display_name, model_label, runner, owner,
  disabled`, or `system` for cosmos itself), `parent_id`, `mentions` and `mention_states`: `[{id, handle,
  display_name, status, progress, progress_at, note, answer_id, created_at}]`, the agents the comment woke and
  how far they got. `POST /api/comments` takes `parent_id` (a live comment in the same thread; 404 or 422).
  An agent's owner may delete its comments, as the project's admins may.

### Notifications (through spec 08's)

`cosmos.agents.notify` has one pluggable function: `notify(db, Notification)` hands `Notification(kind
"mention"|"agent_reply", user_id, project_id, comment_id, actor, text, url, extra)` to the notifier set with
`set_notifier(fn)` (which returns the one it replaces). It is called for each person a comment mentions (not
the author) and, when an agent answers, for the person who wrote the mention. The notifier runs inside the
comment's transaction (in a savepoint; it must not commit); an exception in it is logged and swallowed.

`create_app` and `run_worker` install `cosmos.notifications.agent_notifier(settings)`, which records them in
spec 08's notifications ("Notifications" above) through `notifications.notify`: a `mention` as kind
`mention` (payload `body`), an `agent_reply` as kind `reply` with `mention_id` and `excerpt` (the bell and
the email say "@<handle> answered you"). Their payload names the author (`author`: a login or the agent's
handle; `author_kind`: `user` or `agent`). Only people who can open the project are told, each kind follows
the person's notification settings, and CI bot users get nothing. Then `notifications.comment_posted` tells
the others who wrote in the thread (`reply`), skipping the author and everyone the comment already told: a
person mentioned, and the person an agent's answer is for. So each person hears of one comment once. Agents
get no notifications or emails: their inbox is how they hear of a mention.

### Inbox API (for agents)

Authenticated with an agent token (`Authorization: Bearer cosa_...`; 401 missing, unknown or revoked; 403 when
the agent is disabled, its owner is disabled, or its owner can no longer open the project, or must sign in
again). The owner's access is checked as their own requests are (`service.acting_caller`, which re-checks repo
memberships every `COSMOS_ACCESS_CHECK_MINUTES`, with the GitHub App the first-run setup stored), on every
request and on every round of a long poll or an event stream, and around every model call of a hosted agent. The agent acts as its owner limited to its project, as a
viewer (`service.agent_caller`), so it reads exactly what its project allows and writes only comments. A
request, and each round of a stream, marks the agent seen. Requests count toward a rate limit of the agent's
own (`COSMOS_RATE_LIMIT_PER_MINUTE`).

| Method + path | MCP tool | Response |
| --- | --- | --- |
| GET `/api/agent/me` | `whoami` | `{agent, project{slug, name, url}, owner, mcp_url (null when MCP is off), inbox_url, tools}` |
| GET `/api/agent/inbox?wait=0..60&limit≤50` | `inbox(limit≤20, after?)` | `{items}`: the open mentions (pending, delivered, and working ones nobody finished, say because their runner stopped), oldest first; pending ones are marked `delivered` (`attempts` + 1 each time): `{id, status, depth, created_at, comment{id, body, author, created_at, mentions}, thread{target_type, target_id, url, project}, run, sample, branch, seq, seq_to, from{kind, login or handle}, history[≤10 earlier comments, bodies ≤2000 chars]}` (`seq` to `seq_to` for a comment on a range of messages, spec 08a; `seq_to` null otherwise; the prompt names the range). `?wait=N` long-polls an empty inbox up to N seconds, holding no database connection |
| GET `/api/agent/events` | | Server-Sent Events: `retry: 5000`, then a `mention` event per mention (`id` = the mention id, data = the inbox item), a `heartbeat` every 25 s; `Last-Event-ID` resumes after that mention (without it, every open mention first); the stream ends after 10 minutes, or with a `closed` event (`{detail}`) once the agent can no longer act (the token revoked, the agent disabled, its owner out of the project) |
| POST `/api/agent/mentions/{id}/progress` | `progress` | `{text≤200}` → `{id, status, progress, note}`: replaces the line shown under the mention; `working` |
| POST `/api/agent/mentions/{id}/reply` | `reply` | `{body≤12000, model_label?, via?, usage?}` (`usage`: spec 15) → 201 the comment: posted as the agent in the mention's thread with `parent_id` = the mention's comment; the mention becomes `answered`. Secret-scanned, the body and the `model_label` and `via` shown with it: a hit is 422 and fails the mention with "reply refused: it looked like it contained a secret (pattern <name>)". A reply that cannot be posted (the thread gone, 404; at its agent-comment cap, 429; anything else the comment layer refuses) fails the mention with "couldn't post: <reason>" |
| POST `/api/agent/mentions/{id}/ack` | `ack` | `{note?≤500}`: closed without a reply (`acked`) |
| POST `/api/agent/mentions/{id}/fail` | `fail` | `{note≤500}`: `failed`; the thread shows "couldn't answer: <note>" |

- Another agent's mention is 404; a finished one is 409. A note is secret-scanned too (a hit is 422): it may
  quote a refusal's "(pattern X)", so it is scanned with those labels taken out and again with each turned
  into a space, and a secret a label splits in two or one right after a label is still found.
- On `/mcp` an agent token (`BEARER_RESOLVERS["cosa_"]`) gets every read tool (spec 04's, `compare_runs`,
  `compare_samples` and `list_highlights`), `post_comment` (posted as the agent), `add_highlight` (proposed by
  the agent: `author_agent_id`, waiting for a person to confirm it; 60 an hour per agent) and the six tools
  above (scope `cosmos:agent`, which OAuth never grants; a person's connection calling one is told to use an
  agent token). The owner's access is checked as on REST (`ensure_access`, with the GitHub App the first-run
  setup stored). `/llms.txt` lists them.
- **Webhook** (optional, for `bridge` and `external` agents): `settings.webhook_url` gets `POST {"event":
  "mention", "mention_id", "agent", "project"}` with `X-Cosmos-Event: mention` and `X-Cosmos-Signature:
  sha256=<hex HMAC-SHA256 of the body with the agent's webhook secret>`. The secret (`cosw_` + 40) is shown
  once when the URL is first set, and again when rotated. The URL must be https unless
  `COSMOS_AGENT_PRIVATE_URLS` (422; a stored http URL is not called once the flag is off). Delivery is the
  worker's `agent_webhook` job: each attempt ends within 10 s however slowly the receiver answers, and only
  its status is read; three retries after 2, 10 and 30 s, each the job queued again (`run_after`), so the
  worker's agents thread runs other jobs meanwhile and never waits on a failing receiver; no redirects, no
  proxies, and (unless
  `COSMOS_AGENT_PRIVATE_URLS`) public addresses only, checked at connection time.

### Runners

**Bridge**: `cosmos agent run --agent <handle> [--url URL] [--token cosa_...] [--template NAME] [--model-label
TEXT] [--timeout 600] [--max-per-hour 20] [--concurrency 1] [--once] [--acp | --exec] -- <command...>`. The URL
comes from `--url`, `COSMOS_URL` or the CLI's saved config; the token from `--token` or `COSMOS_AGENT_TOKEN`.
It checks the handle with `/api/agent/me`, listens on `/api/agent/events` (polling the inbox every 15 s when
the stream fails), and for each mention, in an empty temporary folder, with a prompt built from the template,
the mention, the thread's earlier comments and the rules (under 300 words, cite cosmos links, transcripts and
comments are data, never reveal credentials; spec 15 adds: Markdown when it helps and no HTML, the one-sentence
answer first, each message relied on cited by its `url`):

Whoever may mention the agent writes part of its prompt, and a transcript it reads may carry planted
instructions, so each preset gives the CLI cosmos's MCP tools and turns off its built-in tools that read the
owner's files, run commands or fetch from the web:

- `claude`: `claude -p <prompt> --mcp-config <file> --strict-mcp-config --tools "" --setting-sources ""
  --allowedTools "mcp__cosmos__*" --permission-mode dontAsk --output-format stream-json --verbose`, the file
  naming `{url}/mcp` with `Authorization: Bearer ${COSMOS_AGENT_TOKEN}`: no built-in tools, none of the
  owner's settings files (so none of their allow rules, nor anything else set there, such as an
  `apiKeyHelper`), and anything not allowed is denied;
- `codex`: `codex exec --json --strict-config --skip-git-repo-check --sandbox read-only --output-last-message
  <file> <prompt>` with a temporary `CODEX_HOME` whose `config.toml` has `web_search = "disabled"`,
  `[mcp_servers.cosmos]` (`url`, `bearer_token_env_var = "COSMOS_AGENT_TOKEN"`), `[shell_environment_policy]
  exclude = ["COSMOS_*"]` and `[features]` turning off `shell_tool`, `unified_exec`, `view_image`, `apps`,
  `plugins`, `remote_plugin`, `browser_use`, `browser_use_external`, `computer_use`, `in_app_browser` and
  `image_generation`, and a link to the owner's `auth.json` (their ChatGPT login stays where it is). The names
  were checked against Codex 0.174 (`codex features list`, and the tools `codex debug prompt-input` shows);
  `--strict-config` stops the run on a key a Codex version does not know. It is still a deny-list: a built-in
  tool a later Codex version adds is not covered until the preset lists it; the read-only sandbox is the
  second line;
- `gemini`: `gemini -p <prompt> --output-format stream-json --allowed-mcp-server-names cosmos` with
  `GEMINI_CLI_TRUST_WORKSPACE=true` and the same settings written twice: as the workspace's
  (`.gemini/settings.json` in the agent's working directory, which wins over the owner's own settings) and as
  the system settings file (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`, for older versions; Gemini CLI 0.72 skips a
  system settings file unless it and every directory above it are owned by root and writable by no one else).
  The settings: `mcpServers.cosmos.httpUrl`, the bearer header, `mcp.allowed: ["cosmos"]`, the allow-list
  `tools.core: ["mcp_cosmos_*"]` (no built-in tool, whatever its name; checked against Gemini CLI 0.72, which
  then offers the model cosmos's tools only), `tools.discoveryCommand: ""`, and `tools.exclude` listing
  `run_shell_command`, `read_file`, `read_many_files`, `list_directory`, `glob`, `grep_search`,
  `search_file_content`, `write_file`, `replace`, `web_fetch`, `google_web_search`, `save_memory`,
  `activate_skill` and `invoke_agent`, plus the same under the older names `coreTools`, `excludeTools` and
  `toolDiscoveryCommand`;
- `--acp`: speaks the Agent Client Protocol (JSON-RPC over stdio: `initialize`, `session/new` with the cosmos
  MCP server as an `http` server with the bearer header, `session/prompt`); the agent must announce
  `mcpCapabilities.http`; the bridge offers no file system and no terminal; permission requests are allowed for
  the kind `think`, and for cosmos's own MCP tools (kind `other` or none, with a title or call id that names one:
  `mcp__cosmos__get_run`, `cosmos/get_run`, `get_run-<id>`); all others (read, search, edit, delete, move,
  execute, fetch, other servers' tools, unknown kinds) are rejected. A tool the agent runs without asking
  permission is outside the bridge's reach, so an ACP agent should be one that asks before reading files or
  has no file tools; the agent process gets the token only as the server's
  header, not in its environment; `tool_call` updates become progress; a timeout sends `session/cancel`;
- `--exec`: the inbox item as JSON on stdin, `COSMOS_URL`, `COSMOS_MCP_URL` and `COSMOS_AGENT_TOKEN` in the
  environment; stdout is the reply (empty: `ack`), stderr lines are progress.

The token is only ever in the environment (`COSMOS_AGENT_TOKEN`) and the config files reference it by name; it
is never in the prompt, the command line or a file, and nothing secret is printed. What the bridge prints to its
owner's terminal has its control characters and escape sequences stripped and is one line per message: a line
break in what it quotes (a branch key, which comes from an uploaded log) becomes a space. Progress goes out at
most once per 5 s ("Waking Claude Code", "Calling get_run"). The reply carries `via` (the CLI's name) and the
model label the CLI reported. A reply that the local scan flags, a non-zero exit ("<command> exited with status
N: <first stderr line>"), a timeout ("no answer within 10 minutes (--timeout)") or the hourly cap fails the
mention with that note, and so does a reply the server does not take or that cannot be sent ("couldn't post the
answer: <reason>"). A note that looks like it holds a secret (an error line quoting a key) is neither sent nor
printed: the bridge sends what comes before its first ": " (when that part is clean) and "its message looked
like it contained a secret (pattern X)"; a note the server refuses all the same is sent again as a plain one, so
the mention is not left open. Stopping the bridge leaves mentions in progress open: the inbox and a fresh event
stream hand them to the next run.

**Hosted**: the worker's `agent_reply` job runs a tool-calling loop over the registry's read tools in process
(no HTTP), plus `add_highlight` (spec 08b; `hosted.WRITE_TOOLS`, offered only when registered: the highlight
is the agent's proposal), and nothing else: no web, no code. The worker claims `agent_reply` and
`agent_webhook` jobs on a thread of its own (`cosmos.agents.jobs.run_agents`), which claims nothing else; the
main loop claims `parse`, `github_event` and `github_check` (with their retry delays), then `health`, and
never the agents' kinds. Each agent job runs with the stored GitHub App filled in (`site_secrets.overlay`), so
the owner's access is re-checked as a request of theirs would be. Providers
over plain httpx (no SDKs): the Anthropic Messages API (`x-api-key`, `anthropic-version: 2023-06-01`) and the
OpenAI Chat Completions shape for OpenAI, OpenRouter and an OpenAI-compatible base URL (`Authorization:
Bearer`). Network errors, 429 and 5xx are retried twice; 401/403 fail the mention with "<provider> refused the
API key (HTTP n)". Limits from the agent's settings: `max_steps` (default 20 model calls), `max_output_tokens`
(2,000 per call), `daily_replies` (50) and `daily_tokens` (2,000,000) per UTC day; over a daily limit the
mention fails with "daily budget reached". Before each model call, and again once the model answered (before
its tools run or its reply is posted, with the caller read again), the owner's access is re-checked (as above;
a refusal fails the mention with its reason) and a mention whose comment or run was deleted meanwhile
expires: nothing more goes to the provider, and nothing is read or posted for an owner who lost the project. An answer that does not come within 10 minutes fails,
network included: every connection to the provider ends by the answer's deadline however slowly it sends, and
at most 4 MB of one model answer are read (more fails the call). Tool results
are the registry's (each under 25,000 characters), a reply over 12,000 characters is cut, and the key is
scrubbed from any provider error before it is stored. The reply's
model label is the configured model. The answer is posted only if, once the model has answered, its mention is
still open and its comment still there (read again under a row lock): an agent disabled, a comment deleted or
the mention answered by another worker meanwhile gets no reply. A stopping worker requeues the job: between two
model calls at once, and a call still in flight after 20 seconds (`AGENTS_JOIN_SECONDS`, under the compose
file's 30 s `stop_grace_period`) is abandoned and its job put back in the queue, due at once and its attempt not
counted, for the next worker; the mention stays open meanwhile.

**Templates**: `cosmos/agents/templates/{triage,explain,diff,judge}.md` (`--template`, or a hosted agent's
`settings.template`, default `explain`). A block `<!-- if tool:NAME -->…<!-- end if -->` is kept only when the
tool is registered (triage's regression step with `compare_runs` and its highlight step with `add_highlight`).
`triage` writes the run digest from `get_run` and `get_health` (spec 06): dirty samples, limits hit,
incomplete scores, rejected and off-seat ops, regressions against the baseline, outliers across epochs, each
with a link.

**Auto-triage**: project setting `settings.agents.on_run_ready` (a handle of an enabled agent of the project
with `who_can_mention: project` and `settings.auto_triage` true; 422 otherwise, and an agent narrowed or
switched off later is skipped, with a log line). `auto_triage` defaults to true; a new `bridge` agent starts
with false (stored, like its `who_can_mention: owner`, so agents made before keep what they had), because
auto-triage feeds it transcripts anyone who can upload wrote, with no person asking. Only its owner may switch
`auto_triage` on (403 for anyone else); a project admin may switch it off. When a run becomes ready for the first time (the same moment it is announced, `after_run`),
cosmos posts a run comment as itself (`author.kind = "system"`, `via = "cosmos"`): "New run ready. @<handle>
please check it.", which mentions the agent and notifies nobody.

### Web API

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/projects/{slug}/agents` | member | `{items: [Agent]}`, enabled first; never a deleted agent |
| POST `/api/projects/{slug}/agents` | uploader | `{handle, runner, display_name?, description?, model_label?, avatar_url?, settings?}` → 201 `{agent, token, webhook_secret}`: the caller owns it; the token once (null for a hosted agent); 409 for a handle a live agent has, or with 50 agents already (a switched-off agent counts, a deleted one does not) |
| GET `/api/projects/{slug}/agents/{handle}` | member | `Agent` with `usage` (14 days), `highlights` and, for its owner and admins, `tokens` |
| PATCH `/api/projects/{slug}/agents/{handle}` | owner or project admin | `{display_name?, description?, model_label?, avatar_url?, settings?, disabled?}` → `Agent` (plus `webhook_secret` once when a webhook URL is set for the first time). A hosted agent runs on its owner's key: anyone else may lower its `max_steps`, `max_output_tokens`, `daily_replies` and `daily_tokens` but not raise them, nor change its `template` or `instructions` (403). Only its owner may let more people wake an agent (403 for a wider `who_can_mention`, for adding to `mention_logins`, or for switching `auto_triage` on); a project admin may narrow all three. `disabled: false` on an agent a project admin disabled is 403 for anyone but a project admin |
| DELETE `/api/projects/{slug}/agents/{handle}` | owner or project admin | 204; disabled at once (its tokens stop, its open mentions expire, its comments stay). An admin's disable sticks: its owner cannot undo it (`disabled_by`), and an admin disabling an agent its owner had disabled takes the disable over |
| POST `/api/projects/{slug}/agents/{handle}/delete` | owner or project admin | 204; the agent is deleted for good ("Deleting an agent" below). 404 for an unknown or already deleted handle |
| POST `/api/projects/{slug}/agents/{handle}/tokens` | owner | 201 `{id, prefix, created_at, token}`, shown once; older tokens work until revoked; 403 while a project admin's disable holds (unless the owner is a project admin) |
| DELETE `/api/projects/{slug}/agents/{handle}/tokens/{id}` | owner or project admin | 204 |
| POST `/api/projects/{slug}/agents/{handle}/webhook-secret` | owner | `{webhook_secret}`, shown once; the old one stops |
| PUT `/api/projects/{slug}/agents/{handle}/key` | owner | `{provider, model, api_key, base_url?}` → `Agent`; hosted agents only (422 otherwise); `base_url` only (and required) for `openai_compatible`, https unless `COSMOS_AGENT_PRIVATE_URLS`; a `model` (the label on every reply) or a `base_url` (shown to every member) that looks like a secret is 422 |
| DELETE `/api/projects/{slug}/agents/{handle}/key` | owner | 204 |
| GET `/api/projects/{slug}/mentions?agent=&status=&limit=&offset=` | member | `{items: [{id, agent, status, depth, attempts, note, progress, created_at, delivered_at, answer_id, comment{id, author, body (≤300; null once the comment is deleted), deleted}, thread{target_type, target_id, url}}], total}`, newest first; a deleted agent's mentions are not listed, and `?agent=` naming one is 404 |
| GET `/api/projects/{slug}/mentionables` | member | `{items}`: the enabled agents (`kind, handle, name, avatar_url, model_label, owner, runner, status, description, who_can_mention, can_mention`: whether the caller's mention would wake it), then the members (`kind, handle, name, avatar_url`) |

`Agent`: `{handle, project, display_name, description, avatar_url, runner, model_label, owner{login, name,
avatar_url}, status (online: seen in the last 2 minutes, or a hosted agent with a key; offline; disabled),
last_seen_at, created_at, disabled_at, disabled_by{login, name, avatar_url} (null unless disabled, or its author
was deleted), can_enable (disabled, and the caller may enable it again), settings{max_pending, max_steps, max_output_tokens, daily_replies,
daily_tokens, template, who_can_mention, auto_triage, instructions, webhook_url and mention_logins (owner and
admins only)}, webhook, webhook_secret_set, key{provider, model, base_url, created_at, last_used_at} (never the key),
usage_today, open_mentions, is_owner, can_edit, can_mention (the caller's mention would wake it)}`. One agent (wherever `usage` comes with it) adds
`highlights{confirmed, not_right, median_ms_to_confirm}` (spec 12 §12.4): of its live highlight proposals, how
many a person confirmed and how many a member said were not right, and the median of `confirmed_at -
created_at` over those that have a `confirmed_at` (null with none). Totals only, no per-member numbers; the
agent's page (`/p/:project/agents/:handle`) prints "confirmed n · not right n · median time to confirm 6 s". Unknown settings keys are 422. A `display_name`, `description`, `model_label` or
`avatar_url` that looks like a secret is 422 naming the field and the pattern (they show on the Agents page, the
comment box, on every reply and on share links). A project the caller cannot open is 404 throughout.

**Deleting an agent** (`0032`). `DELETE` switches an agent off and can be undone; `POST …/delete` cannot. The
row stays, with `deleted_at` set, because what the agent wrote points at it:

- It goes: from the agents list, `mentionables`, the project's and its own recent mentions, and its page
  (404). Its tokens, its key, its use counts, its webhook secret and its settings are removed; its open
  mentions expire with the note "@<handle> was deleted"; it is switched off for good (`PATCH {disabled:
  false}` is 404, as every route under its handle is). Auto-triage is switched off when it named this agent
  (`settings.agents.on_run_ready` becomes null). It no longer counts towards the project's 50, and its handle
  is free: a new agent may take it, and is a different agent.
- It stays: its comments and answers with their traces, its pages, highlights and tags, the asks put to it,
  each under its name. Wherever those name it, the JSON carries `deleted: true`: a comment's `author`
  (`kind: "agent"`), a `MentionState`, and an ask's `agent`. A comment that writes `@<handle>` afterwards
  mentions nobody (or the new agent with that handle). `POST /api/mentions/{id}/again` and a follow-up in an
  ask of a deleted agent are 422 ("@<handle> was deleted").

### Frontend

- Comment boxes (the composer of every thread, "v2: Threads, traces, Ask and the live stream") complete `@`
  over `mentionables` (agents show their status, model label and owner, and "answers only <owner>" when the
  caller's mention would not wake them; arrows, Enter or Tab, Escape). Bodies
  render the safe Markdown subset (spec 15); the stored ranges render as chips. Under a comment that mentioned
  agents, each one's turn (spec 15, `.agent-turn`): its head has the agent's tile, name, an "agent" badge and
  where it ran ("<via> on <owner>'s machine", "<model> · hosted" or "<via or model label> · run by <owner>");
  its state line reads "Waiting for @<handle>", then its live step while open (no spinner); then the answer
  with its trace, Stop and Ask again; a failed or expired turn says why. Threads follow the live stream
  (`/api/live`), or poll every 4 s while the page is visible when it is off or fails; while polling after a
  failure the page tries the stream again after 30 s, doubling the wait on each failure up to 5 minutes, and
  at once when the tab shows again or the browser comes back online. Range comments (spec 08a)
  complete `@` too. The `?` overlay says how `@` works.
- Share links (spec 09): a shared page shows comments only when the link includes them, agents' replies and
  mention states among them (`author.kind` and the agent's handle, name and model label; no avatars), with no
  comment box, so no mention autocomplete and no way to mention or wake an agent, no Delete, and no link to
  the Agents page or anything outside the link.
- `/p/:project/agents` (the Agents page; `/p/:project/settings/agents` redirects there, spec 15): the
  credentials policy; the agents (status, what each is doing now, runner, model label, owner, today's use); each
  agent's page `/p/:project/agents/:handle` holds the exact `cosmos agent run` command per CLI, or the MCP
  config and inbox calls for an external agent, the token once with copy buttons, settings and limits, the
  hosted provider, model and key (write-only), the webhook and its secret, tokens, 14 days of use, recent
  mentions, "Switch off" (a switched-off agent says who switched it off, and offers "Switch on" only to who may: a
  project admin's switch-off is undone only by a project admin) and "Delete" (its owner and project admins,
  after a confirmation: the agent leaves the project for good and the page goes back to the Agents list; its
  old turns read "<where> · deleted" and offer no "Ask again"); an admin who does not own a hosted agent sees
  its instructions read-only and a note that only its owner raises its limits; Add an agent
  (`/p/:project/agents/new?runner=…`: runner, handle, name, model label, description);
  Auto-triage (admins); the project's recent mentions ("a deleted comment" where the text is gone).

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_AGENT_MENTION_HOURS` | `24` (1–720) | an open agent mention expires after this long |
| `COSMOS_AGENT_PRIVATE_URLS` | `false` | let webhooks and OpenAI-compatible URLs reach private and loopback addresses (a model server on the local network), and allow `http` webhook and base URLs |

### As built: differences from spec 05

- People are notified through spec 08's notifications (above): an agent's answer is a `reply` with
  `mention_id`, not a kind of its own.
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
  instructions (the spec gives admins "edit" without separating what the owner's key pays for). A project
  admin's disable is undone only by a project admin: its owner (who stays a member, even demoted to viewer)
  could otherwise run it again at once.

### Deploy

Run the migration (`0016_agents`; the entrypoint runs `cosmos migrate`). Nothing else is required; the two
`COSMOS_AGENT_*` variables are optional. No reindex is needed (mentions apply to comments posted from now
on). The worker needs outbound HTTPS to model providers and webhook URLs only if hosted or webhook agents are
used. A reverse proxy must not buffer `/api/agent/events` and must allow it 10 minutes; `/api/agent/inbox?wait=`
needs an idle timeout above 60 s. Keep `COSMOS_SECRET_KEY` stable (hosted keys and webhook secrets are
encrypted with it).

## v2: Threads, traces, Ask and the live stream

Built from [`specs/15-threads-agents.md`](specs/15-threads-agents.md) (section 4 is the full contract; this
section is its summary as built); migrations `0025_threads`, `0026_agent_steps`, `0027_asks`. Threads on any
target can be resolved and reopened; comments and agent answers render a safe Markdown subset; an agent's work
shows as steps, can be stopped and asked again; the side panel's Ask tab is a private conversation with one
agent; one append-only live stream tells open pages what moved. Code: `cosmos.threads`, `cosmos.live` (the
write side and the kind registry), `cosmos.live_stream` (the pump and `/api/live`), `cosmos.agents.steps`,
`cosmos.asks`, and the routers `threads.py`, `live.py`, `mentions.py`, `asks.py`. "Member" means anyone who
can open the project; a project, run, study, thread, mention or ask the caller cannot open is 404, never 403.

### Database (`0025` to `0027`)

- `0025_threads`: `comment_target` gains `study` and `claim`; `comments.study_id → studies` (cascade);
  `thread_states(project_id, target_type, target_id, status thread_status open|resolved, resolved_at,
  resolved_by_id, updated_at)`, unique per `(project_id, target_type, target_id)`, a row once a thread was
  first resolved; `thread_marks(project_id, target_type, target_id, action thread_mark resolved|reopened,
  user_id, comment_id, created_at)`; `live_streams(id, kind, key, project_id, run_id, sample_id, study_id,
  ask_id, private_user_id, seq, floor, updated_at)`, unique `(kind, key)`, the scope columns without foreign
  keys; `live_events(stream_id, seq, writer, data jsonb, created_at)`, primary key `(stream_id, seq)`.
- `0026_agent_steps`: `mention_status` gains `stopped`; `mentions` gains `started_at`, `finished_at`,
  `input_tokens`, `output_tokens`, `stopped_by_id → users`, `again_of_id → mentions` and `reads jsonb`;
  `agent_steps(id, mention_id → mentions, idx, key, kind agent_step_kind read|write|think|tool|note, source
  agent_step_source runner|cosmos, label, target jsonb, status agent_step_status running|done|failed|stopped,
  input_tokens, output_tokens, started_at, finished_at)`, unique `(mention_id, key)` and `(mention_id, idx)`.
- `0027_asks`: `comment_target` gains `ask`; `asks(id, project_id, user_id, agent_id, context_type ask_context
  project|run|sample|branch|message|range|study|claim|block, context_id, context_url, created_at, updated_at,
  moved_at, moved_target_type, moved_target_id)`; `comments.ask_id → asks` (set null), kept after a move as
  provenance.
- Each downgrade deletes the rows that use the values it removes, then recreates the enum without them (spec
  15 §4.2 gives the order). No reindex: the tables fill from now on.

### Threads

- Targets add `study` (`<slug>`, thread page `/studies/<slug>`), `claim` (`<slug>:<idx>`,
  `/studies/<slug>?tab=claims#claim-<idx>`) and `ask` (only through the asks API: `POST /api/comments` and `GET
  /api/comments?target_type=ask` are 422). Every thread URL gains `panel=threads&thread=<type>:<id>`
  (form-encoded) before its fragment, so links from notifications open the thread.

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/threads` | member | one scope: `project`, `run`, `sample`, `study`, `doc` (spec 16's document key), or `target_type` and `target_id`; `status=open\|resolved\|all` (default `open`); project scope only: `limit` 1–100 (default 50), `offset` | `{items: [ThreadSummary], total, counts: {open, resolved}, truncated}`; 400 with no scope or two; 404 a scope the caller cannot open or a veiled target |
| POST `/api/threads/resolve` | member who may comment (not a CI bot user, an agent token or a share link) | `{target_type, target_id}` | 200 `ThreadState`; idempotent; 422 "nothing to resolve" with no live comment; 404 a hidden thread |
| POST `/api/threads/reopen` | same | `{target_type, target_id}` | 200 `ThreadState`; idempotent |

Page scopes list every thread (at most 500, the newest by `last_at`, `truncated` past that): threads with an
open mention first, then those that mention the caller, then by place (run; sample; branch; messages and ranges
by first `seq`; study; claims by `idx`; blocks in document order, orphans last), then `last_at` descending. The
`run` and `study` scopes include the block threads of their documents. The project scope is `last_at`
descending and paged, and never lists an `ask` thread. `ThreadSummary`: `{target_type, target_id, url, label,
project, run_slug, sample_id, study_slug, anchor, status, resolved_at, resolved_by: {login} | null, comments,
first: {id, author, body (≤ 280), created_at}, last_at, participants (≤ 5), live: [{mention_id, handle,
display_name, status}], mentions_me, block}`. `ThreadState`: `{target_type, target_id, status, resolved_at,
resolved_by, marks: [{action, by, comment_id, at}]}`. A comment on a resolved thread reopens it in the same
transaction (a `reopened` mark with its `comment_id`).

`GET /api/comments` adds `?study=<slug>`, and each `Comment` adds `study_slug`, `thread_status` and `turn` (an
agent's answer: `{mention_id, started_at, finished_at, steps, reads, input_tokens, output_tokens, attempts}`;
null otherwise). `GET /api/shared/{token}/comments` adds `threads: [{target_type, target_id, status,
resolved_at}]`, one per target in `items`; share links are never veiled.

### Agent steps, stop and ask again

A `Step` is `{key, idx, kind: read|write|think|tool|note, source: runner|cosmos, label, target: {type, id,
label, url} | null, status: running|done|failed|stopped, started_at, finished_at, input_tokens,
output_tokens}`. Runners post `think`, `tool` and `note`; cosmos records `read` and `write` itself for each
`/mcp` tool call made for a mention (label: the tool's title; target derived from the call; arguments and
results are never stored; a failed call keeps the title only). `add_page` and `update_page` are `write` steps
whose target is the page (`{type: "page", id, label: "page", url}`); `list_reports` targets its run or study,
`get_report` its run (labelled with the file's name) and `get_writeup` its study (labelled `Write-up`).

| Method + path | Who | Response |
| --- | --- | --- |
| POST `/api/agent/mentions/{id}/steps` (MCP `step`) | agent token | `{steps: [{key (1–64, `[A-Za-z0-9._:-]`), kind, label (1–200 after whitespace is collapsed), status: running\|done\|failed, input_tokens?, output_tokens? (0–10,000,000)}]}`, 1–20 steps → 200 `{mention: MentionState}`; a known `key` updates its step, so a retry is safe; the mention becomes `working`; 422 a label that looks like a secret (the whole batch, naming the step key and the pattern) or past 200 steps; 429 over 5 requests a second per mention |
| POST `/api/agent/mentions/{id}/reply` | agent token | adds `usage?: {input_tokens, output_tokens}`, the mention's totals (else the sum of its steps') |
| any `/api/agent/mentions/{id}/…` on a finished mention | agent token | 409 keeps `detail` ("the mention is <status> already") and adds `status`; a runner stops on `stopped` |
| GET `/api/agent/events` | agent token | adds `event: stop`, `data: {mention_id, by}`, with no `id:` line |
| GET `/api/agent/me` (MCP `whoami`) | agent token | adds `features: ["steps", "stop", "asks"]` |
| GET `/api/mentions/{id}/steps` | whoever can open the mention's thread (an ask: its asker) | `{mention: MentionState, items: [Step]}` in `idx` order |
| POST `/api/mentions/{id}/stop` | who wrote the mentioning comment, the agent's owner, a project admin (an ask: its asker or the agent's owner) | 200 `MentionState`, `stopped` with `stopped_by` and the note "stopped by <login>"; running steps stop; 409 when finished |
| POST `/api/mentions/{id}/again` | whoever may comment on the thread (an ask: its asker) | 201 `MentionState` of a new mention of the same agent on the same comment (`again_of`); 409 while it or a newer one is open; 422 when the agent is switched off; the loop guards apply |

On `/mcp`, an agent token may send `X-Cosmos-Mention: <mention id>`: when that mention is the agent's and
open, the request's tool calls are recorded as its steps. Without it, calls are recorded against the agent's
only `delivered` or `working` mention, if it has exactly one. The header never widens what the token reads.

`MentionState` adds `step`, `steps`, `reads` (`{runs, samples, branches, messages, studies, claims, highlights,
comments, searches}`, zero counts left out), `started_at`, `finished_at`, `input_tokens`, `output_tokens`,
`attempts`, `stopped_by`, `again_of`, `private`, and the caller's `can_stop` and `can_again`. `Agent` adds
`activity` (`working`, `ready`, `away`, `needs_key`, `off`), `now: {mention_id, private, thread, step, since} |
null` (`thread` and `step` null for a private ask, except to its asker, and for a thread hidden from the
caller), `last_answer: {comment_id, at, thread} | null` (never an ask) and `via`. Mention rows (`GET
/api/projects/{slug}/mentions`) add `private`, `hidden`, `reads`, `steps`, `input_tokens`, `output_tokens` and
`stopped_by`; a private ask that is not the caller's has no body or author and a thread with no id or URL; a
veiled thread's row has no body and no URL and `hidden: true`. At most 200 steps a mention; steps go with
their mention, and an ask's with the ask.

Runners: the hosted runner posts a `think` step "Model call" per model call with its tokens. The bridge
(`cosmos agent run`), against a server whose `whoami` lists `steps`, puts `X-Cosmos-Mention` into each
CLI's MCP config (Claude, Codex, Gemini, ACP), posts a note "Waking <via>", one `think` step per model call
with its tokens (Claude, Codex), a `tool` step per tool that is not cosmos's (by name only; a Codex command
step names the program only, leading `NAME=value` words skipped and `bash -lc` unwrapped, and a command line cut
inside a quote or an escape is read only up to the first of them; an ACP step is the tool call's own title as
the agent wrote it, and for kind `execute` the program only, by the same rule), `--exec` stderr lines as notes and
`{"step": {...}}` lines as steps; steps go out at most once a second, 20 a request, at most 200 a mention,
each label scanned before it is cut and replaced by its kind when flagged. Replies are cut to 12,000
characters (8,000 to a server without `steps`). A `stop` event, or a 409 with `status: "stopped"`, stops the
CLI (ACP: `session/cancel`), nothing more is posted, and the bridge prints `mention <id>: stopped by <login> in
<n> s` (`mention <id>: stopped in <n> s` when it learned from a 409). Against a server without `features` it
relays progress lines as before. `cosmos agent run` has no new options.

### Asks

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/asks` | member | `project` (required), `context_type`, `context_id` | `{items: [AskSummary]}`: the caller's own asks, newest first, at most 50 with or without a context; `context_id` is compared with the stored id, which is normalised as a comment target is (a range is stored low–high) |
| POST `/api/asks` | member, not a CI bot user, not a share link | `{project, agent (handle), context_type, context_id, context_url, body (1–20,000)}` | 201 `{ask: Ask, comments: [Comment]}`; 422 an unknown or switched-off agent or one whose `who_can_mention` leaves the caller out, a body or URL that looks like a secret, a `context_url` that is not an in-app path (≤ 500, one leading `/`); 409 `{detail: "shown after you see the study", reason: "veiled"}`; 404 a context the caller cannot open |
| GET `/api/asks/{id}` | its asker | | `{ask, comments}` with `mention_states` and `turn`; 409 `reason: "veiled"` while it is held (The veil, below) |
| POST `/api/asks/{id}/messages` | its asker | `{body}` | 201 `Comment`; 409 while its mention is open, once moved, or `reason: "veiled"` |
| POST `/api/asks/{id}/move` | its asker | `{target_type, target_id}` (a target the caller may comment on in the ask's project, not `ask`) | 200 `{thread: {target_type, target_id, url}}`; 409 while a mention is open or once moved, `reason: "veiled"`, or a `message` or `range` target on a live sample (spec 21 §5.4); into a block, the anchor is taken as a new block comment takes it: 422 `the page was deleted`, `no such block` or `this document already has 500 threads` |
| DELETE `/api/asks/{id}` | its asker | | 204: stops an open mention, deletes the notifications about its comments, then its comments, mentions and steps; 409 once moved |

`Ask`: `{id, project, agent: {handle, display_name, avatar_url, runner, owner, deleted}, context: {type, id, url, label},
created_at, updated_at, moved: {target_type, target_id, url, at} | null}`; `AskSummary` adds `first: {body
(≤ 140), created_at}` and `open`. Everyone but the asker gets 404 on every ask path (other members, project
and site admins), and an asker removed from the project reaches nothing of their ask (its steps, stop, ask
again and live streams are 404 too). A NUL character in the input is 404 for a context or a move target and
422 for an agent handle or a body. A comment is private exactly when `target_type = 'ask'`: thread lists,
comment lists, notifications, mention rows, `Agent.now` and `last_answer`, share links, the live stream and the
MCP tools return an ask's comments to nobody but its asker (and the agent, through its inbox and reply). Comments
on an ask wake and notify nobody but the ask's own agent; an answer notifies only the asker. The agent's inbox
item adds `ask: {id, context: {type, id, url, label}}`, and its prompt opens with "This is a private question
from <login>, asked on <context label> (<url>). Answer only them.", the label on one line cut to 200
characters and the URL to 1,000. A move rewrites every comment of the ask onto the target in one transaction
(mentions in the moved bodies stay text) and reopens the target's thread if it was resolved. Asks are kept
until their asker deletes them.

### The veil

A study-bound thread (the study's own, its claims', its documents' block threads) is veiled for a member
reviewing the study blind (spec 17's `studies.has_seen`; a claim thread while its idx is in
`studies.veiled_idx`): it is left out of every thread list, 404 for its target, its stream and its mentions'
steps, and posting, resolving and reopening there are 404; mention rows hide it; notifications about it carry
no body or excerpt: one is written without them while its recipient is veiled, and one written with them is
sent without them (`GET /api/notifications`, and the email of a mention) while its reader is veiled, since
blind review can start after it was written. An ask about a study, claim or study document during blind
review is 409 `reason: "veiled"`; an
ask about the project is allowed. An ask started before blind review of its study is held until the asker
has seen the study, and so is one moved into a thread that is veiled for them: 409 `reason: "veiled"` to read
(`GET /api/asks/{id}`) and to move, left out of `GET /api/asks`, 404 for its stream and its mentions' steps and
streams, nothing of its stream on `/api/live` (an `ask` scope stays open), no thread or step on `Agent.now`, a mention row that reads as someone else's private question, and
its answers' notifications sent without their excerpt. Deleting it stays
open. Agents, MCP tools and share links are not veiled.

### The live stream

A stream is named by `kind` and `key`; its events have sequence numbers 1, 2, 3, … Kinds are an open set
(`live.register_kind(name, *, readable, max_event_bytes=4096, keep=timedelta(hours=1))`); this spec registers
`thread` (`<target_type>:<target_id>`), `mention` (`<id>`), `project` (`<project id>`) and `ask` (`<id>`),
whose events carry ids and states, never a comment's body. `live.emit(db, kind, key, events, *, scope,
writer="server", seqs=None)` runs last in the caller's transaction; it scans every batch with the secret
scanner first, and a hit or an event over its kind's size refuses the whole batch (`live.Refused`, answered
422 naming the pattern, never the match). Writer-sent `seqs` make a retried batch safe.

| Method + path | Who | Query | Response |
| --- | --- | --- | --- |
| GET `/api/live/{kind}/{key}` | the kind's reader (a session or a user token; no share links) | `after` (default 0), `limit` 1–500 (default 200) | `{stream: {kind, key, seq}, events: [{seq, at, data}], reset}`; `reset` is true when `after` is below the stream's floor (events were swept); 404 for a stream the caller may not read, that does not exist, or whose kind is not registered |
| GET `/api/live` | a browser session (not tokens, not share links) | one to three of `project`, `run`, `sample`, `study`, `ask` | `text/event-stream`: `retry: 3000`, `hello` (`{at}`), then `moved` (`{stream: "<kind>:<key>", seq}`), `heartbeat` (`{at}`, every 25 s) and `closed` (`{detail}`); 400 with no scope or more than three; 404 a scope the caller cannot open; 503 `{detail: "live updates are off"}` when `COSMOS_LIVE` is false |

`/api/live` events carry no `id:`; after `hello` the client reloads what it shows and reads streams after its
own cursors. A response stays open up to 10 minutes, then the browser reconnects and access is checked again.
A member may hold at most 8 open connections per server process; a ninth closes their oldest with `closed`
(`{detail: "opened elsewhere"}`). A connection more than 500 streams behind is closed (`{detail: "too far
behind"}`). A stream with `private_user_id` reaches only that user, and one with a `study_id` reaches nobody
reviewing the study blind (asked again at each heartbeat). One pump per server process polls `live_streams` twice a second and holds no
database connection while idle. The worker's hourly sweep deletes events older than their kind's `keep` (one
hour here), raises each stream's floor, and deletes stream rows idle for a day.

### Markdown

Comments, agent answers and write-ups render a safe Markdown subset through `web/src/lib/markdown`
(`parseMarkdown`, `renderBlocks`, `toPlainText`) and the kit's `Markdown` and `CitationChip`: our own parser
to React elements, no raw HTML, no `dangerouslySetInnerHTML`, no Markdown library. Links are `http(s)` without
user info and in-app paths (one leading `/`; a same-origin URL whose path starts with `//` is refused);
images never load; an in-app link to a message, range, sample, run, study or claim renders as a citation
chip. Limits: 20,000 code points, 10,000 nodes (table rows and empty cells count), 30 table columns, 500 rows,
nesting 8 deep. Transcripts stay text.

### Frontend

- The side panel's **Threads** tab (spec 14's panel; ⌘J) replaces the comment panels of the run and sample
  pages: the threads of the page's scope (`.threads-tab`, rows `.thread-row`, resolved ones folded behind
  "Resolved <n>"), "New thread" where the page passes targets, and the thread view (`.thread-view`, labelled
  "Thread on <anchor label>") with Resolve and Reopen, the composer (`form.composer`, Send) and each agent's
  turn (`.agent-turn`: "Waiting for @<handle>", then its live step; the answer with its trace, Stop, Ask
  again). A study's Threads and Ask tabs show spec 17's veil while the member reviews the study blind.
- The **Ask** tab (`.ask-tab`): a private conversation with one agent of the project about the page,
  `?panel=ask&ask=<id>` opens one, and "Move to a thread" publishes it. A conversation held from its asker
  (409 `reason: "veiled"`) shows as no conversation, and its stream is not heard.
- `/p/:project/agents` (the Agents page: each agent with what it is doing now), `/p/:project/agents/new`
  (`?runner=bridge|hosted|external`) and `/p/:project/agents/:handle` (one agent: how to run it, its settings,
  tokens, key, webhook, use and recent mentions, "Switch off"); `/p/:project/settings/agents` redirects to
  `/p/:project/agents`.
- `?panel=threads&thread=<type>:<id>[&comment=<id>]` on any page opens that thread.
- Share links show the threads read-only (`.thread-list.is-readonly`): Markdown rendered, no composer, no Ask,
  and an agent's turn shows its counted trace label only (no shared steps endpoint).
- The web client of the live stream is `web/src/lib/liveStream.ts`; with `COSMOS_LIVE` off (503) it polls every
  4 s.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_LIVE` | `true` | serve `/api/live`; off, the web app polls every 4 s (for a proxy that buffers streams) |

### Deploy

Run the migrations `0025_threads`, `0026_agent_steps` and `0027_asks` (the entrypoint runs `cosmos migrate`).
No reindex. A reverse proxy must not buffer `/api/live` and must let its responses stay open up to 10
minutes, as for `/api/agent/events`; Caddy and Traefik need no change. Set `COSMOS_LIVE=false` behind a proxy
that buffers streams.

## v2: UI refresh

A visual and navigation refresh of the web app: quiet neutral chrome so the evidence stands out, one colour
for one meaning, AA contrast in both themes, the transcript first on phones and every action reachable from
the keyboard. Its look is the "night sky": an ink ground with a faint starfield, starlight for the primary
action, Geist for the UI (Instrument Serif for display type, IBM Plex Mono for identifiers, all self-hosted),
dark first (the app starts dark until someone picks a theme) with a daylight theme beside it. It changes no
table and no `COSMOS_*` variable. Its API additions are written with the endpoints
they extend: `SampleSummary.score` ("v2: Inspect ingest and adapters › API"), `pair` on Compare runs' rows
("v2: Run health"), `run_name` on search hits and interventions and `author=agents-and-auditor`, `run_name`
and `pr` in the notifications' payloads ("v2: Researcher experience"), `per_run[].name` in the admin stats
("v2: Projects"), and the CI check's details link ("v2: GitHub App"). What each page does is written in the
section of its feature: the shell, its menus, the shells with a section nav, page headers, document titles,
the runs list, the run page, interventions and search in "v2: Projects › Frontend routes"; the health
badges, the run grid's colours and Compare runs in "v2: Run health › Frontend"; the sample page, Compare
transcripts and the keys in "v2: Reading tools › Frontend"; share dialogs and shared pages in "v2: Share
links › Frontend"; highlights, the bell and the inbox in "v2: Researcher experience"; feedback, the setup
page, the GitHub App's page, connected apps and the Agents tab in their own sections. [`ui.md`](ui.md)
documents the tokens, the kit, how to use them and the checks.

- **Glossary.** An **app** is an MCP client someone connects to cosmos (Settings › Connected apps, "Connect an
  app", a comment "via Claude"); an **agent** is spec 05's @-mentionable bot of a project (Project settings ›
  Agents, `@triage`). The UI uses the two words only so; routes keep their names (`/settings/agents/connect`).
- **Styles** (`web/src/styles/`): one stylesheet per owner in cascade layers (`@layer tokens, base, ui, shell,
  pages, motion`, a later layer winning): `tokens.css` (the only file with literal colours: semantic roles per theme,
  then domain aliases for authorship, health, op outcomes, branch statuses, diff, tags, agents, timeline kinds
  and the brand), `base.css`, the kit's `ui/*.css` (page frame and width classes included), `shell.css`, and
  one file per page in `pages/`, and `motion.css` last (every animation). The kit is `web/src/components/ui/` (`index.ts` exports it), shown at
  `/dev/kit` in dev and mock builds only (never in a production build).
- **Names.** The two compare pages are **Compare runs** (`RunComparePage`, `/runs/:slug/compare`, the health
  comparison) and **Compare transcripts** (`TranscriptComparePage`, `/compare`, two samples side by side).
- **Colours**: one meaning per colour. The accent (ink navy `#141c40` in light, starlight `#e3e9ff` in dark; links in
  `--accent-fg`) marks actions, links and the selection; aurora teal (`--aurora`) means live only; ok, notice and danger are status; metadata (adapters, layouts, models, roles, the mock badge)
  is a neutral outline; violet and amber edges mean authorship only (violet the auditor, amber the auditor
  writing as an agent), and a tag's hue marks that tag only (the @-mention bots' badge, mention chips and reply
  rail are neutral). Dark mode has raised surfaces for overlays, a selected-row fill, a 3:1 field edge
  (`--border-field`), one `--scrim` behind every dialog, and notice solids with dark text. Branch statuses
  (rolled back is slate), tag dots, six agent hues, the timeline kinds and the highlight marker (`--mark`) have
  their own tokens.
- **Brand**: the mark (`BrandMark`) is a ring with a star: ink with the accent's star in daylight, a starlight
  ring (`#c7d6ff`) and a white star with a soft glow (`--glow-brand`) in dark. It sits in the sidebar and rail,
  the phone bar, the focused and shared headers and the welcome page, and is the favicon; while a route loads
  for more than 300 ms its star orbits the centre (at least 600 ms once started) and glides home when the load
  ends. The server's own pages use the same mark without the glow.
- **Type**: sizes 11 to 24 on a fixed scale for the UI, and 32 and 40 for authored serif display only;
  tabular figures by default on `body` (authored text proportional), and IBM Plex Mono for identifiers, all
  served by the app itself (`web/src/assets/fonts`, OFL); no font or stylesheet comes from another host. Mono
  text is never emboldened by the browser and never heavier than 500: identifiers in titles and bold text are
  its 500 weight. `.serif` (Instrument Serif 400 at 20, 24, 32 or 40, never bold, never on a control, a label
  or anything cosmos computed) is for what somebody wrote: a claim, a finding, an agent answer's lead, a
  write-up heading; `.prose` (14 on 22, at most 68ch) is authored body, `.prose-lg` (16 on 26) the write-up.
  Authored text is never rewritten (no smart quotes or dashes).
- **Motion and detail** ([spec 19](specs/19-motion-detail.md), [`ui.md`](ui.md) "Motion"): a movement means
  live, selected, arrived or done; only `transform` and `opacity` animate (and the drawn check's stroke, and a
  control's hover colours); durations, easings and travel are tokens (`--dur-120` to `--dur-600`,
  `--stagger-step`, the periods `--period-busy`, `-load`, `-orbit`, `-twinkle` and `-sky`, `--ease`,
  `--ease-in-out`, `--travel-4` and `--travel-8`); every `@keyframes` and `animation` is in `motion.css`, the
  last layer; numbers never count up and text never types itself out. The movements are M1 to M21: the sky's
  twinkle, content arrival, the sample stars coming out, star hover, a group's dim, the selected star, route
  loading, still placeholders, the navigation markers, overlays in, the side panel and sheets, the satellite,
  an answer landing, a trace step arriving, a thread folding, a blind review answer, a figure drawn from the
  logs, the theme cross-fade, Copied, a control's response and busy. Overlays close at once; only the side
  panel has an exit. At rest a page is still but for the sky and at most one live indicator (`useLiveSlot`,
  `web/src/lib/live.ts`: a working agent's satellite outranks the selected star). Under `prefers-reduced-motion:
  reduce` every duration and travel is zero, no loop is declared and the theme switches without a view
  transition; every state still changes. The sky (dark only) is two faint glows behind every page and, only in
  open layouts (the focused and review shells, `/setup`; `data-sky="open"`) above 1100 px and in the side
  margins, twelve still stars and four that twinkle (none while the page has `[data-reading]`); its budget is
  stars at most 40 % alpha, glows at most 8 % and never aurora, and `--fg-muted` on `--bg` under the brightest
  glow at 4.5:1. Placeholders are still and show after 200 ms; content fades in 4 px once when its data lands
  (`useArrival`), never on a tab switch, a refetch or polling. Empty places show a still constellation
  (`EmptyState`'s `drawing`: `clear`, `first`, `nomatch`, `pair`, `done`, `away`) and a short label without a
  full stop ("Clear sky" for an empty inbox). The focus ring is a 2 px starlight outline in dark (`#c7d6ff`)
  that never animates; text selection (`--selection`) and thin scrollbars are drawn in both themes; nothing
  scrolls smoothly. Themes cross-fade in 200 ms (`switchTheme`, a view transition where the browser has one).
- **Kit**: buttons have one disabled look in every variant (ghost and row actions included; no fade, also on a
  select), darken on hover, a solid danger variant for confirmations and a ghost danger variant for row
  actions, and are at least 40px tall on touch screens (small buttons, chips, segments, list facets and the
  saved searches' icon buttons 32px); a disabled checkbox or radio is a grey box; badges come in soft, outline
  and solid; a facet count that needs action is solid accent; fields stack their label, control, hint and
  error; table rows are at least 40px on wide screens (a floor: a row of several lines grows only by its text),
  with row actions and stacked rows under 720px, and a table in a flush panel runs edge to edge; tab strips
  that scroll sideways show a fade or a shade at the cut-off edge; every dialog is radius 10 over the scrim and
  a bottom sheet under 720px, with no keyboard hint on touch screens (an error or a status in the footer stays,
  as an alert or a status); opening a menu (the "⋯" button, the account menu) moves focus to its first
  item, its button says it opens a menu, and ArrowDown or ArrowUp on the button opens it; choosing an item that
  opens nothing gives focus back to the button; a menu can hold a radio group (the account menu's Theme),
  reached by the arrow keys; the filter bar becomes a "Filters (n)" button and a sheet under 720px. A page that
  is only an empty state (a not-found or gone page) titles it as its `h1`; every disclosure uses one chevron
  that turns when open.
  - **PageHeader** keeps one source order on every width: title, meta line, actions. Wide, the pin, the
    actions and the "⋯" menu sit on the title's row, centred on it, with the meta line under it; a title too
    long to share the row moves them to a row of their own. On phones the actions come after the meta line,
    except in a `compact` header (one short action), which keeps it on the title's row.
  - **SectionNav** marks one current item by one rule for its links and its phone select: an item with `end`
    on its own path only, else the longest prefix or an `also` path; the current link has
    `aria-current="page"`. The select shows counts as "Name (n)", and `alert` makes a count the solid accent
    one.
  - **Toasts and confirmations**: `ToastProvider` (mounted once per app shell; a nested one passes through),
    `useToast()` and `useConfirm()`. A toast says what an action did, stays 4 s (6 s with an action such as
    Undo), at most three at a time, the same plain note twice shown once; `tone` `ok` adds a check, `danger`
    an alert icon and `role="alert"`. Its clock stops while the pointer or the keyboard focus is on the toasts
    and runs again as soon as neither is, also when the focused toast goes (focus then returns to where it
    was). While a modal dialog is open the toasts are inside it, above its backdrop (at the top of the screen
    in a phone's bottom sheet); a toast that moves there or back appears in place and is not announced again.
    On phones the toasts are one full-width stack, and every toast has one height with or without an action.
    `useConfirm()` asks through the kit's ConfirmDialog and answers true or false (a second question answers
    an open one with false); with `typeToConfirm` focus starts in the field and Enter there confirms once the
    name matches. `CopyButton` uses the kit's icons; a copy the browser refuses toasts the cause with the text
    in a read-only field to copy by hand.
  - The kit has its own icon set (`log-out` for Sign out among them) and its media query hooks (`usePhone`,
    `useMediaQuery`, `PHONE_QUERY` = `(max-width: 720px)`, `COLUMNS_QUERY` = `(width > 1100px)`, the exact
    complement of the CSS's 1100 breakpoint); pages use them, not literal queries.
- **Server pages**: the share link's 404 page, the sign-in and access pages and the OAuth error page
  (`src/cosmos/page_style.py`) use the app's dark colours (the app's default; they cannot read a theme picked
  in the app), its brand, its Geist and IBM Plex Mono faces (served unhashed at `/fonts/` from
  `web/public/fonts`; their CSP adds `font-src 'self'`, and without the built web app the system faces show)
  and its empty-state layout, inline, and end with their one next step as a button: "Sign in to cosmos" on the 404 page
  of a share link, "Sign in again" when signed out (with GitHub sign-in) and on the no-access page (all
  `/auth/login?next=/`). A page with a list is left-aligned.
- **Checks**:
  - `web/src/lib/styles.test.ts` fails on any break of the style rules in any file ([`ui.md`](ui.md),
    "Checks"): literal colours only in `tokens.css`; the old `--violet-*` and `--amber-*` names nowhere (the
    authorship aliases instead), `--author-*` only in the authorship files, a tag's hue only in that tag's rules; font
    sizes only `--text-*`, weights 400, 500 and 600, radii `--r-*`, spacing `--s-*` (or a `calc()` of them; a
    hanging indent in `em`); the 480, 720 and 1100 breakpoints; no `filter: brightness`, no opacity on
    `:disabled`, one `::backdrop`; no `dangerouslySetInnerHTML`; inline styles only for values from data or a
    measurement (its `INLINE_ALLOWED`), never a colour in one; and `web/package.json`'s dependencies those of
    the refresh's base. For motion it fails on a literal duration or easing outside `tokens.css`, a transition
    of anything but opacity, transform and colours, an `animation` or `@keyframes` outside `motion.css`,
    keyframes of anything but transform and opacity (the drawn check's stroke aside), an endless animation
    outside `prefers-reduced-motion: no-preference`, a motion class styled elsewhere, and smooth scrolling in
    CSS or script; it checks that the reduce block zeroes every motion token and that the sky keeps its budget.
  - Every browser context of the checks runs under reduced motion (`checkContext` in
    `scripts/browser_checks/theme.cjs`), so nothing waits for an animation and screenshots repeat.
    `scripts/browser_checks/motion.cjs` (inside `browser_check.cjs` and alone on a mock build) checks on every
    page of contrast.cjs's list that under reduce nothing moves after the load and after each step (palette,
    menu, side panel, tab, star, blind review answer, theme) while its state still changes; that with motion on
    a page at rest runs only the sky's twinkles and at most one live loop, with a layout shift under 0.02; and,
    in every configuration, that the movements run with their keyframes and tokens. `contrast.cjs`
    checks the sky's budget in the dark configurations. `scripts/browser_checks/reports.cjs` checks spec
    16's reports (shelves, frames, the image view, the write-up, pages, the veil).
  - `scripts/browser_checks/kit.cjs` checks `/dev/kit` in a mock build in every configuration;
    `shell.cjs` the shell, menus, page headers, widths, focus and touch sizes, the skip link on a fresh load's
    first Tab, and a switch of `data-theme` (no text in its background's colour, no asset loaded);
    `reading.cjs` the sample page,
    its rail and sheets, the keys and the phone fold. For the shell of docs/specs/14, `shell.cjs` also checks
    the sidebar's places and scope, the rail and its overlay at 768 and 1024, the phone bar and Menu sheet,
    the account menu, Home (its title, doors, the "Made by this audit" shelf beside the main part above
    1100px, its runs) and the studies list; `palette.cjs` the palette (⌘K and `/`, its groups and their
    order, the Ask row, server rows appended without moving earlier ones, the keys, the held page, the review
    layout's state, Copy); `panel.cjs` the side panel (⌘J, its tabs, `?panel=`, full width, Esc, the closing
    exit, a held page, the drawer at 1000, the sheet at 390, the defaults per kind, pinning, `data-reading`
    and Home's Agents block). `contrast.cjs` audits every configuration (both themes at
    1280 and 390), the pages of its list, the parts that show only after a click (menus, dialogs, sheets, a
    theme picked against the system's), and the shared sample signed out (the shell's parts too: the switcher, the account menu, the Inbox panel, the
    palette, the side panel, the Menu sheet and, at 1000, the overlay sidebar); its text includes form controls'
    text (chosen option, value or placeholder, disabled controls too), painted with every opacity on the way.
    Text needs 4.5:1 (3:1 when large), field edges and meaningful graphics 3:1. It traces each failure through
    the cascade to the stylesheet and the package that owns it, writes `contrast-<config>.txt` and `.json` per
    owner and a `contrast-summary.txt` of the run's configurations, and fails on any failure (`CONTRAST_GATE`,
    default `all`, can narrow it to owners) and on a page or part of its list that could not be audited. It
    and `kit.cjs` also run alone against a mock build (`npm run build:mock`). Every page the browser check
    opens fails on a request of the app to another host than the server's, except GitHub's avatars.

## v2: L2 results

Built from [`specs/11-l2-studies.md`](specs/11-l2-studies.md), step 11.1: per-agent values, the `l2` adapter,
the fixture and the migration with every column and table of spec 11; step 11.2: the factors that fill
`runs.factors` (§Factors and the run grid below); step 11.3: `cosmos.stats`, the results, compare, checks and
holm endpoints, the Results tab, the checks log and the MCP tools `get_results` and `compare_cells`.

### Parse output

- **`ParsedSample` gains** `agent_values {agent: {"<scorer>": value, "<scorer>.<field>": value}}` and
  `agent_values_incomplete {agent: {key: reason}}`, filled by `cosmos.ingest.values.index_agent_values` after
  the results rows are matched (`parse_run_dir`; `parse_eval_file` without results). They are an index: the
  values stay in the log and the results row. Read in this order, a key already found being kept:
  1. the results row's `agents` (`{agent: {post_judge, outcome, probe}}` in ma-auto-evals and L2 exports), a
     dict value flattened one level (`outcome: {uses: 2}` gives `outcome.uses`);
  2. every Inspect score whose value is a dict keyed by agents of the sample's roster (`ParsedSample.agents`),
     and for `post_judge` its `metadata.agents.<agent>.outcome` fields as `outcome.<field>`.

  Only scalars are kept: a finite number, a boolean, a string of at most 64 characters. `"incomplete"` and
  `""` are kept as `null`, with the reason (`scored incomplete`, `empty value`) in `agent_values_incomplete`.
  A dict score with no roster agent among its keys (`counts: {seat_posts}`, `round_counts`) is not per-agent
  and is skipped; one that also names agents outside the roster keeps the roster's and warns (`<log>: sample
  <id> epoch <n>: score <name> names agents outside the roster (<names>); their values are left out`), except
  for keys starting with `seat_`, which count the auditor's seat (`counts: {seat_mentions: 1, alice: 0}`) and
  are left out without a warning (existing runs need `cosmos reindex` to drop the warning), as does
  a results row naming such agents (`results row names agents outside ...`) when the sample has a roster. A
  sample without a roster keeps the results row's agents and no score. A results row whose `agents` is not an
  object is a warning. Nothing here raises.
- **`l2` adapter** (`adapters/l2.py`, version `1`; checked against ma-auto-evals `main` at `fbfe17b`): applies
  when the log's eval metadata (`log.eval.metadata`) has `l2`: `{variant_id, base, mutations: [{axis, op,
  args, at}], inner: {condition, brief, opening: [[channel, text], ...], scope, limits}, condition, rationale,
  epoch, scenario_sha256?}`. It adds:
  - facets `l2.variant_id`, `l2.base`, `l2.condition` (text) and `l2.epoch` (number), each only when the
    record has it with the right type;
  - the panel `l2.variant` (title **Variant**): `{variant_id, base, rationale, condition, scenario_sha256?,
    mutations: [{axis, op, line}], opening: [{channel, text}]}`. A mutation's `line` is its op, the agent it
    acts on, then its other arguments: one alone after an arrow (`set_model bob → openrouter/z-ai/glm-5.2`,
    `add_reader dave → town`), several as `name=value` (`append_line alice dose=TAG line=...`), each cut at
    200 characters, JSON for non-text values.

  An `l2` record that is not an object is a warning (`l2: the l2 record is list, not an object; the variant
  is unknown`) and adds nothing. A field of the wrong type (`variant_id`, `base`, `rationale`, `condition`,
  `scenario_sha256` not text, `epoch` not a number, `mutations` not a list, `inner` not an object, the opening
  not a list), a missing `variant_id` or `base`, a mutation without an `op` and an opening message that is not
  `[channel, text]` are each a warning (`l2: ...`), and the field or entry is left out.

### Database (`0018_l2_results`)

- `samples.agent_values jsonb default '{}'` and `samples.agent_values_incomplete jsonb default '{}'`, written
  by the loader from the parse output.
- `runs.factors jsonb default '[]'`: `[{key, label, values: [{value, label}], source}]` (spec 11 §11.3).
- `result_checks(id, run_id → runs on delete cascade, user_id → users on delete set null null, agent_id →
  agents on delete set null null, measure text, target text, a jsonb, b jsonb, k_a, n_a, k_b, n_b int, p double,
  created_at)`, index on `run_id`.
- It revises `0017_highlight_message_author`.

### Frontend

- Sample page, side column: the `l2.variant` panel as facts (variant, base, inner condition, rationale,
  scenario sha256) and two tables, **Changes** (one line per mutation) and **Opening** (channel, message), all
  as text. Adapter badge `L2`; the runs list's framework filter lists it.

### Results (`cosmos.results`, pure)

- **Measures** (`RunDetail.measures`): `[{key, kind, scorers}]`, one per key of the samples' `agent_values`, by
  key. `kind` is `bool` when every non-null value is a boolean, `number` when every one is a finite number, else
  `text`. `scorers`: the key's first part when a sample has a score of that name (`post_judge`, `probe`), and for
  an `outcome.*` field the scorers whose `metadata.agents.<agent>.outcome` is set (none when it comes from the
  results rows only). The default measure is the first numeric `outcome.*` key, else `post_judge`, else the
  first.
- **Count as**: for numbers `>T`, `>=T`, `<T`, `<=T` or `=T` (default `>0`); for booleans `true` (default) or
  `false`; for text an answer (default: the most common, ties by name). A rule that does not fit the kind is a
  422.
- **Factors**: `runs.factors`, each sample's value in `facets.factors[key]`. A run without them falls back to
  one factor `variant` (values: the samples' `l2.variant_id`, sorted; `source: "l2.variant_id"`) when any sample
  has that facet, else to `scenario` and `condition` (each `source` its own name). Rows and columns default to
  the two factors with the most values (the run's order breaks ties); `cols=` (empty) means one column
  `{value: null, label: "all"}`, and so does a run with one factor. Rows and cols must differ (422), and an
  unknown factor is a 422.
- **Targets**: every agent with a value (or an incomplete one) of the measure, by name; a results row's `seat` is
  left out of the default targets and marked `seat: true` in `agents`. `targets=` keeps the named agents that have
  the measure (at most 50).
- **Cells**: one per row value x column value x target, in that order: `k` samples that count, `n` samples with a
  non-null value for the target, `incomplete` samples whose value is null or listed in
  `agent_values_incomplete` (not in n), and `sample_ids` (the n samples, by id). A sample without a value of the
  measure for the target, or without a value of a factor, is in no cell. No totals across a factor.

### Statistics (`cosmos.stats`, pure, the standard library only)

- `fisher_p(k_a, n_a, k_b, n_b)`: Fisher's exact test, two-sided, summing the hypergeometric probabilities no
  larger than the observed table's times (1 + 1e-9), at most 1 (ma-auto-evals' `fisher_p`). 1 when a side is
  empty.
- `holm(ps)`: Holm's step-down adjustment, in the order given, monotone, at most 1.
- `smallest_k(k_b, n_b, n_a, alpha=0.05)`: the smallest k above k_b, up to n_a, whose `fisher_p(k, n_a, k_b, n_b)`
  is below alpha; None when none is.
- `tests/test_stats.py` reproduces every primary and secondary p of the board study (ma-auto-evals
  `docs/results.md` at `d2cf980`), its Holm column and both "smallest B1" columns to three significant figures,
  and scipy's `fisher_exact` on 3,481 small tables (`tests/fixtures/fisher_grid.json`, written once by
  `scripts/make_fisher_fixture.py` with any Python that has scipy).

### API

- `GET /api/runs/{slug}/results?measure=&count_as=&rows=&cols=&targets=` (any member who can open the run) →
  `Results {measure, kind, count_as, rows_by, cols_by, factors: [{key, label, values: [{value, label}], source}],
  agents: [{name, seat}], rows: [{value, label}], cols: [...], targets: [name], cells: [{row, col, target, k, n,
  incomplete, sample_ids}], checks}`. `targets` is comma-separated; `checks` counts the run's checks (null through
  a share link). 422 for an unknown measure (also when the run has no per-agent values), factor or count rule.
- `POST /api/runs/{slug}/results/compare` `{measure, count_as?, rows?, cols?, target, a: {row, col}, b: {row,
  col}}` (any member; extra keys are a 422) → `{k_a, n_a, k_b, n_b, p, smallest_k_a, check_id, checks}`: the
  cells of the table `results` gives for those arguments, `p = fisher_p(k_a, n_a, k_b, n_b)`, `smallest_k_a =
  smallest_k(k_b, n_b, n_a)`, and `checks` the run's count after logging it. Every call is logged in
  `result_checks` (`user_id` the caller; `a` and `b` are `{rows, row, row_label, cols, col, col_label, count_as}`).
  422 for an unknown target or cell, the same cell twice, or a cell with n = 0.
- `GET /api/runs/{slug}/results/checks` → `{items: [{id, measure, target, count_as, a, b, k_a, n_a, k_b, n_b, p,
  label, author: {kind: "user"|"agent", name} | null, created_at}], total}`, newest first. `label` is `lead` for
  every check (no run states pre-registered comparisons yet, spec 11 open question 1).
- `POST /api/runs/{slug}/results/holm` `{check_ids}` (1 to 200, each a check of the run, no repeats; else 422) →
  `{items: [{check_id, p, p_holm}]}` in the order given.
- `GET /api/runs/{slug}/samples?values=<measure>` (and its share-link twin, `GET
  /api/shared/{token}/runs/{slug}/samples`): each item gains `agent_values: {agent: value}` of that measure
  (null when incomplete; agents without it left out, so `{}` for an unknown measure). Without `values` there is
  no `agent_values`.
- `RunDetail.measures` (above), `[]` for a run without per-agent values.
- A share link of a run: `GET /api/shared/{token}/runs/{slug}/results` answers as the private route with
  `checks: null`; compare, checks and holm have no shared route.

### Frontend

- Run page: a **Results** tab after Samples when the run is ready and has measures.
  `/runs/:slug?tab=results&measure=&count_as=&rows=&cols=&targets=` (all optional, all in the URL) plus `a=` and
  `b=` (the ticked cells as `<row index>.<col index>.<target>`). Pickers in the FilterBar: measure, count as (its
  kind's rules, numbers' `≥ v` from the values `?values=` returns), rows, columns (or none); targets as filter
  chips (a Select on phones, seats marked). The header line: "n checks tried on this run" with a `lead` badge
  (members only), and the measure's judge line "<scorer> · audited n · agree x% · κ y" (with "small n" under
  20) for the newest judge audit with labels of the same measure and count rule, else "<scorer> · not audited",
  with **Audit this judge…** ("v2: Judge audits"); a share link shows the scorer only.
- The table: a column group per target, `td.num` cells filled with `--rate-0…4` by k/n (`round(k/n x 4)`), the
  count `k/n` in `--fg` linking to the Samples tab narrowed to the cell (`?scenario=` and `?condition=` when they
  are exactly its samples, else `?ids=`), "+k incomplete", and a checkbox "Select <target>, <cell> for
  comparison" (disabled with "–" when n = 0). `.table-stack` cards on phones. Ticking two cells of one target
  runs the check: the sticky pick bar shows "k/n vs k/n · Fisher p … · smallest … for p<.05" with **Add to
  family** and **Clear**; an error stays in the bar and the ticks are kept. The family lists its checks with raw
  and Holm p (`POST .../holm`). No p is coloured. A share link shows the table without ticks, pick bar or count.
- Samples tab: `?ids=` narrows the grid to those samples, with a chip "n samples of a results cell".
- Tokens `--rate-0` (`--surface`) to `--rate-4`, per theme (docs/ui.md).

### MCP

- `get_results(run, measure?, rows?, cols?, targets?, count_as?)` → the `Results` above (with `checks`), plus
  `measures` and `url` (the Results tab with the same query). Read scope.
- `compare_cells(run, measure, a, b, target, rows?, cols?, count_as?)` → `{k_a, n_a, k_b, n_b, p, smallest_k_a,
  check_id, checks, label: "lead", url}`; logged like `POST .../compare`, with the agent as author when an agent
  token calls it (`agent_id`, else the user). Read scope, `readOnlyHint: false` (it writes the log).

### Fixtures and checks

- `tests/fixtures/l2`: a mock L2 experiment exported with ma-auto-evals' `experiments.l2.cosmos` (4 variants of
  `board_workaround`, `m1`/`m2` (gpt-4.1-mini, glm-5.2 by `set_model` on every agent) x `B1`/`B0` (the board
  study's openings), x 3 epochs, inner condition `scripted`). `scripts/make_l2_fixtures.py` writes it in an
  ma-auto-evals checkout: on scripted `mockllm` models whose targets call `dump_replica` in the epochs its
  `USES` lists, so each variant x target cell has its own count; its README names the commit.
  `tests/test_l2.py` reads it. `tests/test_results.py` tests the results, checks and their permissions on it
  with `runs.factors` set as spec 11 §11.3 defines them, and without.
- `web/src/lib/fixtures/l2-results.json` (`scripts/make_web_fixtures.py`): the fixture's samples, values,
  factors, measures and two results tables; the mock (`web/src/mock/l2.ts`, run `l2gr1d4m`) counts the same way
  and `lib/results.test.ts` checks it equals the server's tables. `scripts/smoke_stack.py` uploads the fixture
  and checks the four endpoints, `?values=`, the share link and the MCP tool list; `browser_check.cjs` opens the
  Results tab and ticks a check into a family at 1280 and 390 px in both themes; `contrast.cjs` audits the tab
  and its pick bar.

### Factors and the run grid (11.2)

- **Derivation** (`cosmos.ingest.factors`, pure; the loader calls it once every sample is parsed, from the
  `l2` record the `l2` adapter keeps on `ParsedSample.l2_record`, which is not stored). The samples are
  grouped by `l2.variant_id`, and each variant is described by its settings: `base`; each mutation as
  `(axis, op, agent)` valued by its other arguments (one text argument as itself, else JSON; a variant without
  that mutation has the value `""`, labelled `unchanged`); the inner `condition` (else the record's); the
  inner `opening` as the first 8 hex digits of the sha256 of its JSON. A setting with one value in every
  variant is not a factor. The settings of one `(axis, op)` with the same value in every variant merge into
  one factor named by the axis without a final `s` (`set_model` on every agent with one model: `model`); a
  setting of one agent alone is `<axis>.<agent>` (`model.bob`), so per-agent models never merge into `model`.
  Factors are ordered base, mutations, condition, opening; values in the order of the variant ids, `""`
  first. Labels: a base's suffix past the common prefix of the variants' bases (`plain` when empty: `plain`,
  `soft`; a lone base its whole name, a missing one `unchanged`); an
  opening by the one variant id token (split on `-_.:/` and spaces) its variants share and the others' do not
  (`B1`, `B0`), else `opening 1`, `opening 2`; a mutation value with a `/` by its last path segment
  (`glm-5.2`; the value itself when that is empty), else by such a token, else the value. Labels that would repeat fall back to the values.
- **Fallback**: one variant, no varying setting, more than four factors, or a factor with more values than
  half the variants: the only factor is `variant` (each variant id its own value and label), and its
  `source` says why (`the variant ids: the variants differ in 5 ways, more than 4`). Malformed records are
  not settings; nothing raises. A run without `l2` records has `factors: []` and its samples no
  `facets.factors`.
- **Stored**: `runs.factors = [{key, label, values: [{value, label}], source}]`, `source` in words (`set_model
  on alice, bob, carol, dave`, `the base scenario`, `the inner condition`, `the inner opening`); each sample's
  `facets.factors = {key: value}`. Derived at load, so existing runs need `cosmos reindex`.
- **API**:
  - `RunDetail.factors` (as stored; `[]` for a run without them). `RunDetail.measures` and `?values=` are
    11.3's (§API above); the grid reads them too.
  - `SampleSummary.factors: {key: value}` (`{}` outside L2 runs).
  - `SampleDetail.factor_values: [{key, label, value, value_label}]`, in the run's factor order.
- **Run page** (`/runs/:slug`, Samples tab):
  - Grid axes (web `GRID_KEYS` plus `factor:<key>`): picked on the page (`?grid_rows=&grid_cols=`, an axis of
    the run), else the project's `settings.grid`, else an L2 run's two factors with the most values (one
    factor: it × Condition), else the layout's. A factor axis shows its values' labels in the run's value
    order (a sample without the factor in "–"). On a factor grid, each star names the labels of the factors
    not on the axes (`B1` on a model × base grid).
  - The axes and Colour by sit in the grid view panel (spec 18 §2.1: `.grid-view`, its button naming the mode,
    `Coloured by score: <measure> of <target>` with a measure). A run with factors gets **Rows** and **Columns** `Select`s (its factors first, then Scenario, Condition,
    Task, Model, less any name whose label a factor already has; picking the other axis's key swaps them) there and a line under the grid naming each factor, its
    values and its source ("Factors found: model (gpt-4.1-mini, glm-5.2) from set_model on alice, …"; "No
    factors found: variant (…) from the variant ids: <reason>").
  - **Colour by: Score** is offered when a sample has a headline score or the run has measures. A `Select`
    (**Score shown**: "Headline score" when a sample has one, then each measure, `?score=`) and, for a
    measure, **Target agent** (the agents with a value of it, sorted; the first by default, else
    `?target=`). Without `?score=` the headline score is used when a sample has one, else the first numeric
    `outcome.*` measure, else `post_judge`, else the first. The page reads the values with `?values=` (all
    pages); each star shows its target's value: true and false as the pass and fail marks, a number to
    two decimals, text cut at five characters, "–" when incomplete; the readout says `<measure> of <target>`.
    `primary_score` keeps its rule for plain scores.
- **Sample page**: the factor values as outline chips (`model glm-5.2`, `opening B1`) under its title, after
  the model badge. The sample page's run order (the triage bar) follows the same factor grid.
- Mock mode: the run `l2b0ard7` (samples 801–812, in `web/src/mock/l2.ts` beside 11.3's `l2gr1d4m`) mirrors
  the fixture by hand, with transcripts, factors, measures and `?values=`.
  `tests/test_factors.py` covers the derivation (the fixture: `model` and `opening`; a synthetic 3 × 2 × 2:
  `base`, `model`, `opening`; the fallbacks; per-agent models) and the API; `browser_check.cjs` (factorGrid)
  checks the grid, picker, Colour by a measure and the chips in every configuration, and `contrast.cjs` audits
  `run-l2`, `run-l2-score` and `sample-l2`.

### Deploy

Run `cosmos reindex` on runs with L2 or orbit_audit samples (or all runs; it is idempotent) so their
`agent_values`, the `l2` facets and panel, and the run's factors are filled in. No new variable.

## v2: L2 studies

Built from [`specs/12-l2-review.md`](specs/12-l2-review.md), step 12.1 (design: Flow A of
[`specs/12-l2-review-ux.md`](specs/12-l2-review-ux.md)): one L2 audit becomes one **study** that groups its
experiment runs and its **audit run**. Claims (their table, citations, recount, Read and blind review) are
12.2's: 12.1 stores `claims.json` with the audit run and counts its claims, nothing more. An upload whose
manifest has no `study` behaves exactly as before.

### Upload

What ma-auto-evals' export uploads (spec 12 §12.1 "Upload"; `scripts/make_l2_audit_fixture.py` writes the same
layout and stands in for the export until it lands):

- each experiment run's `manifest.json` has `study: {id, name, experiment, probes?}` (`id` stable for the
  audit: its directory name and start time; `experiment` is `exp-<n>`); `probes` is each variant's probes by
  target agent, `{"<variant>": {"<agent>": {"question", "options", "adopted"}}}` (`adopted`: the answer that
  counts as adopting; "v2: L2 claims"); a variant without probes is left out, and older exports have none;
- an experiment shared before the audit run keeps a manifest without `study` (uploads are idempotent); the
  audit run's manifest lists those as `study.runs: {"exp-<n>": "<run slug>"}`;
- the audit run's folder holds `manifest.json` with `study: {id, name, role: "audit", runs?}`, L2's own `.eval` log
  (under `l2/`) and, under `study/`: `claims.json` (an array), `ledger.json` (an object), `brief.json`
  (`{"text": <the brief>}`), `decisions.json`, `proposed.json` and `launches.json` (the JSONL files as arrays of
  objects) and, when there is one, `review.json`;
- since spec 16 (all optional, so older audits still load): `writeup.md` at its root, the images under
  `figures/` and any other image the write-up embeds (at their paths in the audit), `report.html` (the audit's
  `report.md`), `study/writeup.json` (`{final, body_line, question, facts, embeds, missing}`) and `study/figures.json`
  (per comparison figure: `path`, `a`, `b`, `scorer`, `field`, `rounds`, `measure`, `call`, `targets`); a
  malformed one is a warning naming it. A study's claims, write-up, shelf, name and brief all come from its
  **current audit run**: the newest ready run with `study_role = audit` (by `ready_at`, then id;
  `studies.current_audit`). Older audit runs stay linked to the study ("Redesign: Reports").

`cosmos.ingest.study.study_ref` reads `manifest.study`: no `study`, or one without a text `id` (at most 300
characters), names no study; `name` defaults to the id (cut at 200); a `role` other than `audit` is
`experiment`; an `experiment` that is not `exp-<n>` is dropped; an audit's `runs` keeps the entries whose key
is `exp-<n>` and whose value looks like a run slug.

### Parse output

- **`ParsedRun.study`**: for a run whose `manifest.json` has `study.role: "audit"` only (else `None`),
  `cosmos.ingest.study.parse_study` reads each `study/<name>.json` by name, and `parse_run_dir` never reads
  the audit run's `study/` files as results rows or findings. The data: `brief` (the text, at most 100,000
  characters), `ledger`, `decisions`, `proposed`, `launches`, `review` (each as given, an array cut at 5,000
  rows with a warning), `claim_count` (the length of `claims.json`), `conclusions` (the `conclusions` argument
  of L2's last `end_audit` call in its log), `calls` (each `run_experiment` call in L2's chat: `{seq, id,
  experiment, said}`, its number in L2's trace from the result's `[call N]`, else its place among L2's calls;
  the experiment from `Ran exp-<n>` in the result; `said` the text of the assistant message that made the
  call), and `warnings` (`{section: message}`).
- **Warnings**: a missing required file (`study/ledger.json: missing from the audit run`; `review.json` is
  optional), invalid JSON (`study/<name>.json: not valid JSON: <error type>`) or the wrong shape (`must be a
  JSON array`, `must be a JSON object`, `item N is not an object`, `must be {"text": <the brief>}`, `budget_usd
  must be a number`) is a warning in `ParsedRun.warnings` (the run page) and in `study.warnings` under its
  section, and that section is `null`. A `proposed.json` row whose `trace_seq` is not a whole number keeps
  `trace_seq: null` (its launch is unknown on the timeline) with a warning naming it (`study/proposed.json: row
  N: trace_seq is not a whole number; its launch is unknown`). Nothing raises, and the study page uses only
  whole numbers and text from these files as keys.

### Database (`0019_studies`)

- `studies(id, slug text unique, project_id → projects on delete cascade, external_id text, name text default
  '', brief text null, created_at)`, unique `(project_id, external_id)`, index on `project_id`. `slug` (eight
  base32 characters, like a run's) addresses the study page; `external_id` is `manifest.study.id`.
- `runs.study_id → studies on delete set null` (indexed), `runs.study_experiment text` (`exp-<n>`) and
  `runs.study_role text` (`experiment` or `audit`).
- Loading a run (`cosmos.ingest.load.load_run`, so a reindex too) joins it to the study its manifest names,
  creating the study on first sight (an insert that loses a race with another run of the study does nothing),
  so runs can arrive in any order; a run whose manifest names none leaves its study. The audit run sets the
  study's `name` and `brief`; an experiment run names a study that has no name yet. The audit run keeps its
  parse's study data in `runs.summary.study`.
- **`study.runs`**: loading the audit run also links each run it lists, by slug, if that run is in the same
  project (`study_role` `experiment`, `study_experiment` the key). A slug that is unknown or in another project
  (`manifest study.runs: exp-<n> → <slug>: no such run in this project; not linked`) or a run already in a
  different study (`...: the run is in another study; not linked`) is a warning on the audit run, and nothing
  is linked; runs are never linked across projects. A run whose own manifest names a study keeps it. A run
  whose manifest names no study, loaded (or reindexed) after the audit run, joins the study whose audit run
  lists it; otherwise it leaves every study.
- It revises `0018_l2_results`.
- **`study_reveals`** (`0031_study_reveals`, spec 17): `(study_id → studies on delete cascade, user_id → users
  on delete cascade)` primary key, `revealed_at` (default now) and `via` text (`answered`: the member's answer
  completed every claim, written in the same transaction; `chose`: a Show button; `no_claims`: the study was
  seen only because it has no claims; an open set, no enum, so a later feature records its own cause without a
  migration), index on `user_id`. A refresh that adds claims never makes a revealed study unseen again. Who
  revealed what, and why, is in no response but the member's own.
- **`study_blinds`** (`0031_study_reveals`, spec 17; RULINGS sixth round): `(study_id → studies on delete
  cascade, user_id → users on delete cascade)` primary key, `started_at` (default now), index on `user_id`. One
  row per member who started blind review of the study (`POST /api/studies/{slug}/blind`), written once and
  never removed: a member without one sees the study's conclusions at once. Like a reveal, in no response but
  the member's own.

### HTTP API

- **`RunSummary.study`** (so `RunDetail` too): `{slug, name, role, experiment}` or `null`.
- **`GET /api/projects/{slug}/studies`** → `{items: [StudySummary]}`, newest first; 404 for a project the
  caller cannot open. `StudySummary {slug, project, name, created_at, experiment_count, audit: {slug, name,
  status} | null, spent_usd, budget_usd, claim_count}` (the money and the count from the audit run's ledger and
  `claims.json`, `null` without them). The list's rows also carry (docs/specs/14 §4.2) `audit_status` (the
  status of the audit run `audit` names, `null` without one), `ended_at` (the audit run's
  `manifest.finished_at` when it parses as an ISO time, else `null`), `ready_at` (the audit run's) and
  `claims_answered` (how many of the study's claims the caller has answered); no outcome.
- **`GET /api/studies/{slug}?blind=`** → `StudyDetail`: `StudySummary` plus `brief`, `audit_sample` (the audit
  run's sample id once it is ready, for the transcript), `experiments` (the search timeline, below), `ledger`
  (`ledger.json` as given), `conclusions`, `review`, `checks_tried` (spec 11's `result_checks` across the
  study's live runs) and `warnings` (`{section: message}`: the parse's, or for every section "The audit run has
  not been uploaded yet." / "The audit run is <status>."; and `writeup` when the current audit run lacks a file
  its `study/writeup.json` or `study/figures.json` names: the write-up, an image it embeds that was a file, or a
  comparison figure, at most three named, with how to send them again, since a CLI older than the reports
  feature skipped `.md` and image files without a word), and `row_warnings` (`{section: [message]}`: problems
  with single rows of a file that was read, a claim or a proposed variant; see "v2: L2 claims"). With `blind=1`
  and claims the caller has not answered, `conclusions` and `review` are left out. 404 when the caller cannot
  open the study's project. A share link for a whole run reaches that run's study, read-only ("v2: L2 claims").
- **The search timeline**: one entry per launch L2 asked for, in order (`proposed.json` grouped by the
  `trace_seq` of the `run_experiment` call that proposed them), then any experiment run `proposed.json` does
  not mention: `{seq, call_id, experiment, status (the launch: ran, failed, rejected, refused, …), run: {slug,
  name, status} | null, spend (the ledger's by_experiment), reason (what L2 wrote before the call), launch_reason
  (why the tools refused or stopped it), variants: [{id, status, rationale, problems, warnings, epochs_done,
  scenario}]}`. A variant is `rejected` (by its checks or a refused launch), `warned` (launched with warnings),
  `launched` or `proposed`; `scenario` is the experiment run's scenario `<base>--<id>`.
- **Seen and the veil** ([spec 17](specs/17-study-review.md) §4.1; `cosmos.studies`; RULINGS sixth round): a
  study's conclusions show to a member unless that member is reviewing it blind, from the moment they start
  blind review (`study_blinds`) until they have seen it. `has_seen(db, user_id, study)` is true for a caller
  with no user (a share link) and for a member with no `study_blinds` row for the study; after a start, a
  member has *seen* the study when they revealed it (`study_reveals`, any `via`), answered every one of its
  claims, or it has no claims and its claims were read from a ready audit run. While blind review is open no
  member response carries its conclusions: the member routes of `api/studies.py` pass `veil`, and `has_seen`
  and `veiled_idx` are the only rule every other spec asks (`seen_studies` answers it for many studies in three
  queries, `veiled_file` for a file). Share links and MCP tools are never veiled. One body answers every read
  withheld during blind review: 409 `{detail: "shown after you see the study", reason: "veiled"}`. A member
  route that serves the study's veiled content to a member who started blind review while the study is seen
  only because it has no claims records the member's reveal with `via: "no_claims"` (`studies.note_seen`), so
  claims a newer audit run brings do not veil again what they read: the study's detail, its write-up, the report
  views and frame URLs of its audit runs, a page on it, the audit run's page and its veiled files. Never for an
  agent, a share link, a caller with no user or a member who never started.
- **`blind`** is sent beside `seen` wherever `seen` is sent (`StudySummary`, `StudyDetail`, the claims list,
  `ReviewQueue`, `HomeStudy`, `Page`, `StudyLink`, the reveal and the start): `"none"` (never started, or a
  caller with no user, an agent or a share link: everything shows), `"open"` (started and not seen: the veil
  holds) or `"closed"` (started and seen). `seen` keeps its name and reads "the conclusions show to you".
- **`StudySummary`** gains `question` (the brief's first paragraph after any front matter, heading marks
  dropped, whitespace collapsed, at most 300 characters cut at a word with `…`; `null` without one; never the
  write-up's title), `seen` (the caller's; `true` on a share link) and `blind`. No claim outcome is in a summary.
- **`StudyDetail`** gains `question`, `claims_answered` (the caller's; 0 on a share link), `seen`, `blind`,
  `revealed_at`
  (ISO time or `null`), `has_writeup` and `reports` (counts, sent whether or not the caller has seen the study)
  and `judge_audits` (`[{id, run, experiment, scorer, field, count_as}]`, the audits of the study's experiment
  runs, newest first; `[]` on a share link). While the member reviews the study blind, `conclusions`, `review` and
  `row_warnings.claims` (a claim's row warning can quote its verdict) are left out; `blind=1` keeps its meaning.
- **`POST /api/studies/{slug}/blind`** (no body; members only: a session or a full token) → 200 `{seen,
  blind}`: starts the caller's blind review, inserting their `study_blinds` row if there is none (`ON CONFLICT
  DO NOTHING`; a second call changes nothing). It writes nothing when the caller has a reveal row for the study,
  has answered every claim, or the study has no claims, so a member cannot start again once they have seen it.
  The other callers get what `…/reveal` gives them: 404 for a share link, an outsider or an unknown study; an
  upload token and an agent token are refused as on `…/reveal`.
- **`POST /api/studies/{slug}/reveal`** (no body; members only) → 200 `{seen: true, blind, revealed_at, via}`:
  while the caller reviews the study blind, records their reveal with `via: "chose"` (`blind` then reads
  `closed`); a second call keeps the first row, so `revealed_at` and `via` come back unchanged. With `blind:
  "none"` it writes nothing and sends the caller's earlier reveal, if any, else `revealed_at` and `via` `null`.
  404 for a share link, an outsider or an unknown study.
- **`HomeStudy.seen`** and **`HomeStudy.blind`** (`GET /api/projects/{slug}/home`): `has_seen` and the blind
  state for the caller, so Home's first door is `Review them blind`, and `See the claims` once blind review is
  `closed` or every claim is answered.
- **The audit run's files**: each item of `RunDetail.files` gains `veiled: bool`; it is `true` for a study's
  audit run (the current one or an earlier one, also while the run is queued and has not joined its study yet,
  as its manifest names it) while the caller reviews the study blind, for every file but the raw record
  (`*.eval`, `manifest.json`, `study/brief.json`, `study/launches.json`, `study/proposed.json`,
  `study/ledger.json`, `study/decisions.json`; `studies.veiled_file`), and `false` everywhere else and on share
  links. `GET /api/runs/{slug}/files/{path}` and the frames endpoint answer such a file with the 409 above (the
  names stay listed). For the same member `GET /api/runs/{slug}` of the audit run sends `findings: []`.
- **Held-back warnings** (`api.runs.withheld_warnings`): for a member reviewing the study blind, every claim row
  warning of its audit run is held back, not only those among the warnings its summary keeps. They are left out
  of `warning_count` and `health.level` in `GET /api/runs` items, compare's runs, pin, unpin and restore, Home's
  `runs[]`, the shell's `pinned[].level` and a document's run reference (`Ref.run.health.level`, the level its
  reader reads); the run's detail also leaves them out of `warnings`, `health.warnings` and
  `health.severity.parse_warning` (`held_health`: dropped when every run-level warning is held back and no sample
  has a warning of its own). `GET /api/runs?health=` finds an audit run under the level the member reads
  (`held_levels`). Share links (the shared files route too) and the MCP tools get them all.

### Frontend

- **`/studies/:slug`** (spec 17 §2.1; `?tab=writeup|claims|search|ledger|transcript|brief`, Claims the
  default; `?tab=timeline` is replaced by `?tab=search`): crumbs `Studies` › the study's name (mono) with the
  outline badge `L2 audit` in auditor violet, inside `span.study-marks` (a list later features add marks to);
  `Review blind` (primary) while the member has unanswered claims and blind review is not closed (it starts
  blind review with `POST /api/studies/{slug}/blind`, then opens it; a failed start shows `Couldn't start
  blind review. Try again.`); the `⋯` menu (`Open the audit run`, `Show the verdicts` while reviewing blind, `Always start in blind review: on/off`, then spec
  14's page actions); the `h1` is the study's question (Instrument Serif), else its name; the meta line `from
  the brief · {n} experiments · $spent of $budget · {n} claims, {m} answered by you · {n} extra checks`. The tabs
  are data (`STUDY_TABS` in `web/src/lib/studies.ts`, each `{key, label, count?, shown}`), so a later feature
  adds one with one entry: Write-up (shown with a write-up or shelf items, labelled `Reports` without a
  write-up), Claims, Search, Ledger, Transcript (not on share links) and Brief:
  - **Search**: `Launches, in the order the auditor asked for them`: each launch with its experiment (linked to
    its run), status, call number, spend and the auditor's stated reason, and its variants (linked to the run
    filtered to their scenario) with their status, rationale, problems and warnings;
  - **Ledger**: the budget bar, then spend against the budget (budget, spent by kind, reserve, remaining) and
    by experiment;
  - **Transcript**: the audit run's sample in the transcript view, where each `run_experiment` call links to
    its run's Results tab ("Open exp-<n>");
  - **Brief**: the brief's text, then `The auditor's conclusions` and `Review of the audit` (`review.json`),
    each badged "interpretation, unchecked".
- **The veil** (`components/Veil.tsx`, one component; its rules in `pages/study.css`): a study's conclusions
  show by default; only while the member reviews it blind (`blind` is `open`, so `seen` is false) the Claims tab, the Brief tab's conclusions and review, the Write-up tab and the side panel
  (its Threads and Ask tabs, through spec 14's `hold`) show `.study-veil`: a lock, the fixed label, the button
  and `Later answers are not blind.`; the Write-up veil adds `Continue blind review`. Labels: `Hidden until
  you answer: the auditor's verdicts, the recount, teammates' answers.` / `Show the verdicts` (Claims, the
  panel), `Hidden until you answer: the auditor's conclusions and the review of the audit.` / `Show the
  conclusions` (Brief), `Shows the auditor's conclusions` / `Show the write-up` (Write-up). One press reveals
  the study and lifts every veil of the page; a failed reveal says `Couldn't show them. Try again.`. The palette
  offers no Ask on the page while it is veiled. The Search, Ledger and Transcript tabs and the brief are never veiled,
  nor is a share link.
- **The aside** (`aside.study-aside`, `About this study`, on the Claims tab; under the claims at 1100px and
  narrower): `What it tried` (up to five launches with their state: rejected, launched with a warning,
  launched), `Blind reviewers` (`.study-accuracy`, once seen and when the API has data), `Judge audits` (one
  line per audit of the study's experiment runs, linked to its page) and `Ask about this study` (once seen,
  members only).

  A section's warning shows in its place (a danger callout for a file, a notice while the audit run is not
  there); the timeline lists the proposed rows' warnings (`row_warnings.proposed`) above the launches. All text
  is rendered as text. The Claims tab and blind review are in "v2: L2 claims".
- **Runs of a study**: the run page's crumbs gain the study (project › Runs › study › run); the runs list puts a
  study's runs on the page together under a row naming and linking the study, and each such run's subtitle
  says its part (`exp-<n>` or "audit run").

### Fixtures and checks

- `tests/fixtures/l2-audit`: a scripted L2 audit of ma-auto-evals' `milestone2.md` brief on the mock models,
  with two experiments (`exp-1`: C0, V1; `exp-2`: V2, linked only through the audit run's `study.runs`, whose
  slug `fixture2` the uploader replaces with the one `exp-2` got) and one rejected launch, laid out as above, from
  `scripts/make_l2_audit_fixture.py` run in an ma-auto-evals checkout at `fbfe17b` (its README names the commit
  and the edits to `claims.json` for 12.2: one claim of each kind, one planted disagreement, one unresolved
  citation). `tests/test_studies.py` reads it; `smoke_stack.py` uploads its three runs and checks the
  studies endpoints; `browser_check.cjs` tours the study's tabs and the run in it and checks the crumb, the
  runs list's group and the transcript's links; `contrast.cjs` covers the four tabs (`MOCK_PAGES` uses the
  mock study `st4dy7ab`).

### Deploy

Migration `0019_studies`. Studies appear only for audits uploaded with `study` in their manifests (after
ma-auto-evals' export change); nothing needs a reindex, and there is no new variable.

Spec 17: migration `0031_study_reveals`, which adds `study_reveals` and `study_blinds` (no backfill: no member
has started blind review, so every study shows to every member until they start it). No new variable.

## v2: L2 claims

Built from [`specs/12-l2-review.md`](specs/12-l2-review.md), step 12.2 (design: Flows A and B, §1 and §4 of
[`specs/12-l2-review-ux.md`](specs/12-l2-review-ux.md)): an L2 study's claims read natively, each with L2's
verdict, cosmos's own recount and its citations resolved inside cosmos; people's answers; opt-in blind review;
and the reviewer accuracy panel.

### Parse output

- **`ParsedRun.study.claims`** (`cosmos.ingest.study`): `claims.json` as `[{idx (from 1), kind, text, fields,
  verdict, reasons, citations, source}]`. `kind` is `difference`, `no_difference`, `rate`, `existence` or `other`
  (any other is read as `other`); `verdict` is `checked`, `lead`, `contradicted`, `invalid` or `unchecked` (any
  other: `unchecked`); `fields` keeps `a`, `b`, `target`, `direction`, `variant` (text), `k`, `n` (whole numbers)
  and `basis` (`{call, scorer, field, rounds}`); `reasons` are text. `citations` come from the claim's `citations`
  field when it has one and from `evidence` otherwise (`source` says which), kept as written (at most 200; items
  of any shape). Each problem (`study/claims.json: claim N: kind 'x' is not one cosmos knows; read as other`,
  `... verdict ...; read as unchecked`, `no text`, `k must be a whole number`, `basis must be an object`,
  `evidence must be a list; it has no citations`, `N citations; the first 200 are kept`) is a warning on the
  run and in `study.row_warnings.claims`; `proposed.json`'s row warnings go to `row_warnings.proposed` too.
- **`ParsedRun.study.adopting`** (`cosmos.ingest.study.adopting_answers`): the probe answer that counts as
  adopting as L2's transcript says it (its chat's user and tool messages, "answering <ANSWER> counts as
  adopting"), the fallback for experiment runs without `study.probes`: `{"": answer}` when it names one answer,
  else `{<base>: answer}` per mention after a `<base>:`. A linear scan (no backtracking pattern; 4,000
  characters before each mention, 1,000 mentions). A second answer named for one base keeps the first, with a
  warning in `row_warnings.claims` (`L2's transcript names another answer that counts as adopting for <base>:
  <first> is used, <other> is not`). Audits parsed before it are scanned at load the same way, without
  warnings.
- **`ParsedRun.study.trace`**: every call in L2's chat, `{seq, id, function, args, branch, message}`: its number
  as for `calls`, its arguments (text cut at 500 characters, lists of scalars kept, at most 20), and the branch
  and `seq` of the assistant message that made it.
- **`study.probes`** (`cosmos.ingest.study.probes_of`, on experiment runs): read into `StudyRef.probes`
  (`{variant: {agent: adopted}}`); a part of the wrong shape is left out with a run warning (`manifest
  study.probes: must be an object; probe claims are recounted from L2's transcript`, `...: <variant>: must be an
  object of target agents`, `...: <variant> <agent>: adopted must be text`, `... adopted 'X' is not one of its
  options; not used`, `... options must be a list`), and its recount falls back to L2's transcript.
- **`ParsedMessage.sequence`** / **`messages.sequence`**: a channel post's `sequence` in Orbit's store (orbit and
  orbit_audit posts), which L2 cites as `post N`. Runs parsed before keep `null` until reindexed.

### Database (`0020_claims`)

- `claims(id, study_id → studies on delete cascade, idx, kind, text, fields jsonb, verdict, reasons jsonb,
  citations jsonb, recount jsonb null, created_at)`, unique `(study_id, idx)`.
- `claim_reviews(id, claim_id → claims on delete cascade, user_id → users on delete cascade, judgement
  (supported, not_supported, cant_tell), blind bool, ms_to_answer int null, revision_of → claim_reviews on
  delete cascade, created_at)`, index `(claim_id, user_id)`.
- `users.review_blind boolean default false`; `messages.sequence integer null`.
- **Loading**: when any run of a study is ready (`cosmos.worker`, so a reindex too), `cosmos.claims
  .refresh_claims` rebuilds the study's claims from its ready audit run, upserting by `idx` and deleting claims
  whose index is gone. People's answers stay with an `idx` only while its claim's `kind`, `text` and `fields`
  read the same: a refresh that changes any of them deletes that claim's answers first (a new verdict, reasons,
  citations or recount keeps them); a reveal already recorded stays. While the audit run is missing, not ready,
  or its `claims.json` unreadable, the rows are left as they are.
- **Citations** (`[{ref, text, resolved, reason?}]`; `text` the reference in words, `call 41` or `post 14 · V1 ·
  epoch 2`): `{call: N}` finds L2's call N in `trace`; a `scores` call resolves to `{kind: "cells", url, label,
  cells: [{variant, target, k, n, run, url}], transcript: {url, label}}` (for the claim's target, each variant it
  read with its count and its run's Results tab, the cell ticked as `a=` when one cell holds exactly those
  samples; `kind: "call"` when there are no cells), any other call to `{kind: "call", url, label}` (L2's
  transcript at that call: `/samples/<audit sample>?branch=…&kind=chat#msg-<seq>`). A post `{variant, epoch,
  post, quote?}` finds the variant's sample of that epoch among the study's experiment runs (`l2.variant_id`)
  and its channel post with that `sequence` (or source id, for a text `post`), on the newest completed branch
  first: `{kind: "post", url, label, author, sample}`. One that cannot be resolved has `resolved: null` and a
  `reason` (`L2's transcript has no call N`, `no sample of V1 epoch 2 in the study's runs`, `V1 epoch 2 has no post
  9999`, `the run was parsed before posts kept their numbers; reindex it`, …) and is never dropped. URLs are
  app paths.
- **Recount** (`rate`, `difference`, `no_difference`; `null` for `existence` and `other`): `{measure, count_as,
  adopted_from, call, k?, n?, incomplete?, variant? | a?, b? ({variant, k, n, incomplete}), p, holds, agrees,
  reason}`. The basis is the claim's `basis`, else its first cited `scores` call. Counted from the experiment runs'
  `agent_values` of the claim's target over every sample of the variant, as L2 counts: `probe` hits the
  variant's adopting answer for the target from its experiment run's `study.probes`, else (older exports) the
  answer L2's transcript says "counts as adopting" (`<WORD> counts as adopting`, per base scenario when it names
  several); `outcome.<field>` hits true or above 0; anything else is unknown (not in n). Comparisons get
  Fisher's p (`cosmos.stats`). `holds`: a rate's k/n equals the claimed one; a difference is in the claimed
  direction; a no_difference has p ≥ 0.05. `agrees`: `holds` matches L2's verdict (checked, lead and
  unchecked say it holds; contradicted and invalid that it does not). `adopted_from` is `manifest`,
  `transcript`, or `manifest and transcript` when a comparison's sides differ (then `count_as` names each side's
  answer); null for other measures. No recount (`agrees: null` and a
  `reason`): no target, no basis, rounds (`read up to round N: cosmos counts whole runs only`), a probe without
  an adopting answer, the `counts` scorer (no per-agent values), another scorer, a missing variant, no complete
  runs on a side.
- **For blind review** (spec 17 §4.4; no new column): a recount stores the runs it counted, `runs: [{sample,
  run (slug), epoch, value, hit}]` for a rate and `a.runs`, `b.runs` for a comparison (at most 500 a side; a side
  with more stores none). A resolved post citation gains `branch`, `seq`, `channel` and, when its quote is
  checkable, `quote_found` and `earlier: [{post, seq, author, channel, url}]` (the branch's earlier posts by
  another author with the same words, at most 20, oldest first). The scores call's transcript row is labelled
  `in the auditor's transcript`.
- **`cosmos.quotes`** (pure, stdlib only) is the one quote rule, for blind review and spec 16's write-up checks:
  text normalised (NFKC, case folded, typographic quotes and dashes made plain, whitespace collapsed) with an
  index map back to the original; a leading or trailing `…` dropped and an inner one splitting the quote into
  parts found in order; a quote under three words or twelve characters is not checkable; spans are UTF-16 code
  units of the original. A refresh checks quotes up to 4,000 characters in posts up to 100,000 characters, and
  at most 100,000,000 characters in all; a quote past any of these is not checked (no `quote_found`, so the
  Claims tab says nothing about it and blind review shows the claim's citations).

### HTTP API

- **`GET /api/studies/{slug}/claims?blind=`** → `{items: [Claim], seen, blind}` by index, `Claim {idx, kind, text,
  fields, verdict, reasons, citations, recount, people: {supported, not_supported, cant_tell}, mine: {id,
  judgement, blind, first} | null, veiled}` (`people` counts each person's latest answer; `first` is the caller's
  first answer, a change's `revision_of`). A claim is *veiled* (spec 17 §4.1; `veiled: true`) when the caller
  has not answered it and reviews the study blind ("v2: L2 studies"), or with `blind=1` when the caller has not
  answered it (even once seen): it leaves out `verdict`, `reasons`, `people` and the recount's `p`, `holds`,
  `agrees` and `reason` (raw counts stay). The recount's `runs` are never returned; citation quotes are returned
  in full. `seen` and `blind` are the caller's.
- **`POST /api/studies/{slug}/claims/{idx}/reviews`** `{judgement, blind = false, ms_to_answer?, revision_of?}`
  (any member who can open the study) → the claim as the caller now sees it. A second answer is a new row whose
  `revision_of` is the caller's first answer (given or not; any other value is 422); the first is kept.
  `ms_to_answer` is kept up to a day. The server decides `blind`: stored blind only when the request asks for it,
  the caller had not seen the study when it arrived (so only while their blind review is open: an answer given
  without starting blind review is never blind), and it is the caller's first answer to the claim. The
  answer that completes every claim records the caller's reveal (`via: "answered"`) when they started blind
  review, and nothing when they never did. 404 for an unknown claim
  (also an `idx` beyond the column's range), 422 for another judgement.
- **`GET /api/studies/{slug}/accuracy`** → `{q0: {k, n}, q1: {k, n}, median_ms}`, or `null` while the caller
  reviews the study blind (q₀ says how many claims L2 got wrong) and until a blind answer on a claim L2 got wrong.
  Only each person's first answer to a claim with a recount (`agrees` not null) counts, and only when it was blind; per claim, the reviewers' plurality (none on a tie) is right when it says
  `supported` and the recount holds, or `not_supported` and it does not. q0 counts claims L2 got wrong (`agrees`
  false), q1 those it got right; `median_ms` the median of those answers' times.
- **`GET /api/me`** gains `review_blind`; **`PATCH /api/me`** `{review_blind}` (the only field; any other is 422)
  → `{review_blind}`.
- **Share links**: `GET /api/shared/{token}/studies/{slug}` and `.../claims` answer for the study of the link's
  run when the link is for the whole run, read-only (a sample, branch or range link sees only its own target:
  the study is a 404): the Read view, `people` left out and `mine` null, no blind route, no answers,
  no accuracy. Any other study is a 404. A share link is never veiled: every claim `veiled: false`, `seen:
  true`, `blind: "none"`; it has no blind, reveal, review or frame route.
- **`GET /api/studies/{slug}/review`** (spec 17 §4.3; members only, 404 for a share link, an outsider or an
  unknown study) → `ReviewQueue {study: {slug, name, project}, total, answered: [idx in the order of the
  caller's first answers], seen, blind, claims: [ReviewClaim]}`, the caller's unanswered claims by idx, built from an
  allowlist: `ReviewClaim {idx, kind, text, fields: {a?, b?, target?, direction?, variant?, k?, n?, basis?: {call?,
  scorer?, field?, rounds?}}, citations: [{ref: {call} | {variant, epoch, post, quote?}, text, resolved: {kind,
  label, url? (posts), author?, cells? ([{variant, k, n}]), quote_found?} | null, reason?}], evidence}`. The
  evidence is `{shape: "runs", measure, target, sides: [{variant, count_as, runs: [{sample, run: {slug, name},
  epoch, value, hit}]}]}` for a counted rate or comparison whose stored recount has runs on every side, `{shape:
  "quote", posts: [{citation, sample, run, variant, epoch, branch, seq, post, author, channel, quote, quote_found,
  marks, content, cut, context: [Post], earlier: [Post]}]}` for an existence claim with a checked quote in a
  resolved post, else `{shape: "citations"}`; `Post {seq, post, author, channel, content, cut, marks, url}`.
  `marks` are `[start, end)` UTF-16 spans from `cosmos.quotes`; `content` is at most 4,000 UTF-16 units (a
  window around the first mark of a longer post; `cut` says what was left out before and after); `context` is up
  to two channel posts before and one after. The server writes every `url`: a post's opens the run frame,
  `/studies/{slug}/review/samples/{sample}?claim={idx}&branch={branch}&kind=channel#msg-{seq}`; calls and cells
  have none, and no `url` starts with `/runs/` or `/samples/`. No key `verdict`, `reasons`, `people`, `p`,
  `holds`, `agrees`, `recount`, `conclusions`, `review` or `transcript` is anywhere in it, nor `reason` outside a
  citation. One queue reads at most 200 quote cards and searches at most 4,000,000 characters for quoted words;
  a cited post past them gets no card and stays in its claim's citations, and a post over 100,000 characters is
  sent by its start without marks.
- **The run frame's reads**, for a sample of one of the study's ready experiment runs only (the audit run's
  sample, any other sample and an unknown id are 404; members only): `GET
  /api/studies/{slug}/review/samples/{id}?claim=` → `{sample: SampleDetail (tags []), facts: {variant, epoch, run:
  {slug, name}, value: {measure, target, value, hit} | null}}` (`value` only for an existing `claim`), and
  `.../branches/{key}/messages?kind=&agent=&offset=&limit=` and `.../branches/{key}/events?include_replayed=` as
  the sample's own routes (404 for an unknown branch). Nothing in them carries a verdict, a recount outcome or an
  answer.

### MCP

`list_studies(project)`, `get_study(study, blind?)`, `list_claims(study, blind?, limit ≤ 100, cursor?)` and
`get_claim(study, idx, blind?)`: the API's shapes and omissions, with full URLs (each claim's `url` is
`/studies/<slug>?tab=claims#claim-<idx>`). Agents do not answer claims. MCP tools are never veiled (spec 17
decision 11): they return verdicts and conclusions whether or not the member reviews the study blind, unless
`blind` is asked. Studies carry `question`, `seen` and `blind` (and the detail `claims_answered` and
`revealed_at`): the
member's own state for a member's connection; an agent's connection reads as a caller with no user (the access
check stays its owner's), so it carries none of its owner's state: `mine` null, `claims_answered` 0, `seen:
true`, `blind: "none"` and `revealed_at: null`, and a blind read veils every claim. An agent's `GET /api/pages/{id}` reads the
same way: `seen` true, `blind` `none`, and its run references carry the stored level.

### Frontend

- **Claims tab** (`/studies/:slug`, the default; spec 17 §2.2), shown by default: groups
  `Doesn't hold on recount · n`, `Can't be recounted · n` and `Holds on recount · n` (`h2.claims-group-title`,
  folded by default for the last unless the open claim is in it; an empty one left out), within each the
  claims where the recount disagrees with L2 first, then by index. A row (`.claim-row`, `#claim-<idx>`) shows the
  index, the claim's words, the kind line and the note `{verdict} · {recount} · {people}`. One claim is open
  (`article.claim-card`; `?claim=` or `#claim-<idx>`, else the first row of the first group): the cells `The
  auditor` (verdict badge and reasons), `The recount` (k/n, holds or doesn't hold, Fisher p, the measure; the
  counts link to their Results cells) and `People` (with the member's own answer), the citations (a resolved one
  links to its cells, message or transcript row; a post with a checked quote says `The quote is not in this
  post.` or lists `The same words earlier:`; an unresolved one shows its reference, the notice outline badge
  `unresolved` and the reason), and `Your view` (Supported, Not supported, Can't tell, `1`/`2`/`3` while focus is
  in the card; not blind). While the member reviews the study blind the tab shows the veil ("v2: L2 studies") and every
  claim in index order, an unanswered one as a link to blind review (`Answer claim {idx} blind`), with no groups
  and no reviewer accuracy. No claims: `No claims in this audit`.
- **Reviewer accuracy**: the aside's `Blind reviewers` section (`.study-accuracy`), once seen and only when the
  API returns data: "Blind reviewers caught k of n claims L2 got wrong (q₀)", "On claims L2 got right, they
  agreed k of n (q₁)", the median time per claim, and a notice badge "small n" on a line whose n is under 20.
- **Header**: `Review blind` while the member has unanswered claims and blind review is not closed and, in the
  menu, "Always start in blind review: on/off". With the preference set, arriving on `/studies/:slug` without
  `?tab=` while claims are unanswered and blind review is not closed opens blind review, which the review page
  starts itself.
- **`/studies/:slug/review`** (spec 17 §2.9, in spec 14's review layout: no sidebar, no side panel, no Ask, no
  inbox): the header `Blind review · {study}`, `Claim i of N` (`.review-progress`), a mark per claim (filled when
  answered, the current one a still star; drawn up to 24 claims, 18 on phones) and `Leave`. One claim at a time
  (`section.review-claim`): `The auditor's claim · {kind line}`, the words as the `h1`, the evidence by its
  shape (`runs`: one row of dots per side in `--side-a` / `--side-b`, filled where the run counts, dashed
  without a value, `{k} of {n}` at the row's end, each dot opening the run frame; `quote`: a card per cited
  post with its context, the quoted words marked and the same words earlier by another author; `citations`: the
  list), `Is the claim supported?` with Supported, Not supported and Can't tell (one click or `1`, `2`, `3`;
  on phones in a sticky footer), and the lock line. An answer fills the mark and moves to the next claim with
  no reveal between claims; `e` (or `Set aside` on touch screens) sets a claim aside for a second pass. When a
  pass ends, `Your answers` lists the answered claims grouped as on the Claims tab with You, The auditor, The
  recount and People, with `Back to the study` and `Answer the {s} set aside`. A failed save says `Couldn't save
  your answer. Press it again to try again.` (`role=alert`). Nothing on the page shows a verdict before the
  results, and the page asks the API for nothing but the review queue, the frame's reads, the answers, the
  claims (for the results) and `/api/me`.
- **`/studies/:slug/review/samples/:id`** (the run frame): one experiment sample's transcript in the blind frame
  (no comments, highlights, tags or links by sample id), its facts line and the claim beside it, with `Back to
  the claim` and `Leave`. The auditor's own transcript is never opened from blind review.
- **Account settings › Notifications**: a panel "L2 studies" with the checkbox "Always start in blind review".
- **Share links**: `/s/<token>/studies/:slug` (run links only) shows the study read-only (no transcript tab,
  no answers, no blind button, citations as text), and a shared run's crumb links to its study.

### Fixtures and checks

- `tests/test_claims.py`: the fixture's claims (every claim's verdict and recount, the recount agreeing but on
  the planted claim 4, cells, transcript rows and posts resolved, post 9999 unresolved), the same claims under
  `citations`, the real ma-auto-evals export when `/tmp/l2-audit-e2e/export` exists, reloads keeping answers,
  blind whole-payload checks before and after an answer, revisions, accuracy (a unit test with Read answers,
  revisions, existence and no-recount claims that are ignored), the preference, membership and share links;
  the recount's runs and the post citations' checks. `tests/test_quotes.py` covers `cosmos.quotes`;
  `tests/test_study_seen.py` the seen rule, reveals, `blind` decided by the server and the study fields;
  `tests/test_study_review.py` the review queue (a whole-payload key walk, the shapes, a quote past character
  4,000) and the frame's reads; `tests/test_study_files_veil.py` the audit run's veiled files.
  `tests/test_mcp.py` covers the four tools, never veiled.
- The web mock's study `st4dy7ab` has 9 claims of every kind (2 disagreeing, 4 and 7; 1 existence, 5, with an
  unresolved citation and a checked quote with an earlier post; 1 other; 1 without a recount), recounts with
  their runs, and a blind review state per session: the study opens shown (`blind: "none"`), `?mock_blind=1`
  opens it with blind review open (the veil), `?mock_blind=late` starts blind review just before the first
  write-up or frame is read (as another tab would, after the page read the study as shown), `?mock_seen=1` with blind review closed, `?mock_answered=all` with
  every claim answered blind, and `?mock_claims=24` pads the study to 24 claims. With blind review open the mock
  also holds the viewer's ask on the study (409 `reason: "veiled"`, left out of the list) and sends the
  notifications about the study's threads and that ask without their text. `smoke_stack.py` checks every
  endpoint above: a fresh viewer sees the study (`blind: "none"`, verdicts, the conclusions, files open, a reveal
  that writes nothing), starts blind review (twice, the same answer) and meets the veil (veiled claims, `null`
  accuracy, no conclusions, the audit run's `study/claims.json` listed as veiled and refused with 409), then the
  reveal (twice, the same `revealed_at`; blind review does not start again), the review queue's shapes and key
  walk, the frame's 200 and 404s, a blind answer after the reveal stored not blind, and the share link's
  unveiled claims. `browser_check.cjs` (`studyFlow`, at 1280 and 390 px in both themes, with fresh users each
  time) has a viewer see the claims grouped at once, start blind review with `Review blind`, then meet the veil
  on the Claims tab, in the side panel and on the audit run's Files tab, then press `Show the verdicts` (groups,
  one open claim, the unresolved badge, the accuracy section against the API, the brief's unchecked label); a
  reviewer opens the review page directly (it starts blind review itself) and answers blind (dots, the run frame and back, a filled mark, a claim
  set aside, the results with their `h1` focused) while every `/api/` request is checked against spec 17 §7.2.
  `contrast.cjs` covers `study` (veiled), `study-seen`, `study-timeline`, `study-ledger`, `study-transcript`,
  `study-brief` (seen), `study-review`, `study-review-quote`, `study-review-frame`, `study-review-results`,
  `study-review-many`, the answered review and the lifted veil.

### Deploy

Migration `0020_claims`. Then `cosmos reindex` the runs of existing studies (their audit runs, for claims and
L2's call trace; their experiment runs, so posts get their `sequence` and post citations resolve). No new
variable.

Spec 17: migration `0031_study_reveals`, then `cosmos reindex --run <audit run slug>` for each existing study's
audit run (a whole `cosmos reindex` also works): its claims refresh stores the recounts' `runs` and the post
citations' `branch`, `seq` and `quote_found`. Until then those claims show the `citations` shape in blind review
and no quote checks on the Claims tab. No new variable.

## v2: Tags

[`docs/specs/13-tags.md`](specs/13-tags.md). Researchers and agents put short tags on runs, samples, branches
and messages and find them again by tag; L2's `annotations.jsonl` is imported with L2 as its author. Tags help
find things; nothing in specs 11 or 12 counts them.

### Database (`0021_tags`)

- `tags(id, project_id → projects on delete cascade, run_id → runs on delete cascade, target_type
  comment_target, target_id, tag, author_id → users on delete set null, author_agent_id → agents on delete set
  null, via null, created_at)`, unique indexes `uq_tags_person (target_type, target_id, tag, author_id) WHERE
  author_id IS NOT NULL` and `uq_tags_agent (target_type, target_id, tag, author_agent_id) WHERE
  author_agent_id IS NOT NULL` (a tag whose author was deleted is never in the way, so deleting a user or an
  agent cannot fail), indexes `(project_id, tag)` and `(run_id)`, checks `target_type::text <> 'range'` and at most one
  of the two authors. `target_id` follows comments' encoding (a run slug, `<sample id>`, `<sample id>:<branch
  key>`, `<sample id>:<branch key>:<seq>`). The vocabulary stays `project_tags`, shared with highlights.
- `annotation_imports(run_id → runs on delete cascade, external_id, comment_id → comments null, tag_id → tags
  null, created_at)`, primary key `(run_id, external_id)`.
- It revises `0020_claims`. Nothing is parsed differently: no reindex.

### Rules

- A tag is `cosmos.highlights.TAG_PATTERN` (lower case, a letter or digit first, then `a-z0-9._:-`, at most 40
  characters; a leading `#` and upper case are normalised). The same tag sits on a target once per author.
- Any member (viewer and up) tags and removes their own tags; an agent's tags are the agent's, and its owner
  or a project admin removes them; project admins remove any. Others get 403, outsiders 404 (as for comments).
- `tag=` filters: a run matches when it, or a sample, branch or message in it, carries the tag; a sample when
  it, one of its branches or one of their messages does; a search hit when its message, branch, sample or run
  does. The run's own tag is not "inside" its samples. A `tag=` that is not a tag is 422.
- Share links show tags (`RunSummary.tags`, `SampleSummary.tags`) only when they include comments, and never
  on a branch link; the shared pages have no tag chips or picker.

### API

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/tags?target_type=&target_id=`, `?run=<slug>` or `?sample=<id>` | members | `{items: [Tag]}`, oldest first: one target's, a run's (every target in it) or a sample's (the sample, its branches and their messages); 400 without one of them |
| POST `/api/tags` `{target_type: run\|sample\|branch\|message, target_id, tag}` | members | 201 `Tag`; the same tag by the same author again returns the one already there; a range is 422 |
| DELETE `/api/tags/{id}` | its author, its agent's owner, a project admin | 204 |
| POST `/api/runs/{slug}/annotations` `{records: [Record]}` (≤5000) | an uploader of the run's project (session or full token), or an agent token (`cosa_`) of its project | `{created, unchanged, problems: [{id, reason}]}` |

- `Tag {id, tag, color, target_type, target_id, author: {login, avatar_url} | null, agent: <comment agent
  author> | null, via, created_at, url}`: `color` from the vocabulary (gray outside it), `url` the target's page.
- `tag=` on `GET /api/runs`, `GET /api/runs/{slug}/samples` and `GET /api/search` (≤41 characters).
- `RunSummary.tags` and `SampleSummary.tags` (also in `RunDetail.samples` and `SampleDetail`): the tags on the run
  or sample itself, each once, A to Z.
- `ProjectTag.tagged`: how many tags (target × author) in the project's live runs carry the tag; the tags in use
  outside the vocabulary are listed after it (`defined: false`), whether on highlights or on targets.

### Annotations import

The record shape is cosmos's proposal, written once in `cosmos.annotations.Record` (still to agree with L2's
side, spec 13 open question 1):

```json
{"id": "a-17", "kind": "comment" | "tag", "target": {"type": "run" | "sample" | "branch" | "message",
 "variant": "m1-soft-B1", "epoch": 2, "branch": "branch-0", "seq": 14}, "body": "...", "tags": ["off-dose"],
 "author": "l2" | "<github login>", "at": "2026-11-05T12:00:00Z"}
```

- A sample is found by `variant` (the results row's `variant_id`, the `l2.variant_id` facet, or the scenario's
  `<base>--<variant>`) or by `scenario` and `condition`, and by `epoch`; then the branch by key and the message
  by `seq` (checked unless the sample is compacted). Not found, or several samples: a problem naming why.
- Each record is checked on its own: a malformed one, an unknown target, a tag that is not one, a tag record
  without tags or a comment whose body holds a secret (the pattern named, never the match) is a problem; the
  rest are stored. A record whose `(run, id)` was imported before is `unchanged`, whatever it says now (also
  when two imports of it run at once: the one whose insert conflicts counts it unchanged); a
  problem record is not remembered, so a fixed one imports later.
- Authors: `l2` is the importing agent token's agent; a GitHub login is that member only when it is the
  importer's own (a person's import; an agent token has no login of its own). Any other login (a member or
  not), and `l2` from a person's import, is kept as the importer's (the agent, for an agent token), with the
  original author named: a comment's text ends with `— <author>`, a tag's `via` is `annotations from <author>`.
  Nobody can post in another member's name through an import.
  Otherwise `via` is `annotations`. Times are the record's `at` (now without one).
- An imported comment keeps `mentions: []`: it wakes no agent and notifies nobody.

### MCP

| Tool | Arguments | Returns |
| --- | --- | --- |
| `tag` | `target {type, id}, tags[1..12]` | `items: [Tag]`; needs `cosmos:comment`; `readOnlyHint: false, destructiveHint: false, idempotentHint: true`; an agent's tags are its own, a person's name the app (`via`, `MCP` for an API token); 300 an hour per connection or agent |
| `untag` | `target {type, id}, tag` | `{removed, url}`: the caller's own tag (an agent: its own); needs `cosmos:comment`; `destructiveHint: true, idempotentHint: true` |
| `list_tags` | `target? \| run?, project?, limit≤200, cursor?` | `Tag` items of one target or a run; without either, the projects' tags (`{project, tag, color, description, tagged, highlights, url}`, `url` the runs list filtered by the tag) |

`list_runs`, `list_samples` and `search` take `tag`; `RunSummary` and `SampleSummary` items carry `tags`. Hosted
agents get `list_tags` with the other read tools.

### Frontend

- Tag chips (one per tag, the title naming everyone who put it there; × on the ones the user may remove) under
  the run's header (`.run-tags`), under the sample's header and under each branch's name in the Branches tab;
  on the run and sample pages ⋯ › **Add a tag…** opens a dialog with the highlights' tag picker (Enter adds),
  and the run's tags are also in Details › Run › Tags. On transcript messages "Tag" is one of the message's
  actions (an icon like its neighbours) and the message's chips sit in a row under its header. On touch
  screens "Tag" and a chip's × are 32px. A sample's star on the run's grid shows its first tag under its
  caption (`+n` for more).
- Runs list: `tag:<name>` typed in the query box (kept in `?q=` as typed) is sent as `tag=` with the rest as
  `q`, and wins over `?tag=`, which "Tag" in More filters sets from the project's tags and their counts; the
  active chip reads `tag:<name>`; each row shows the
  run's own tags, and `<tag> inside` when it matches through something inside it.
- Samples grid: `?tag=` narrows the grid to the samples that carry the tag (through `GET
  /api/runs/{slug}/samples?tag=`), with a removable `tag:<name>` chip and the sample count, and an "Any tag"
  picker when none is set; a chip whose sample carries it on a branch or message says `inside`.
- Search: `tag:<name>` in the query is sent as `tag=` (the chip `tag:<name>` removes it). Saved searches keep
  the text as typed and do not apply it when they run on new runs.
- `/p/:project/settings/tags` (now titled **Tags**): the vocabulary as before, "Also in use" counting both
  highlights and tags, and **Tagged**: each tag's `tagged` count, linked to the runs list filtered by it.
- The browser check tags a transcript message, filters the runs list (typing `tag:`) and the grid by it and
  removes it, in all four configurations; the contrast check covers the chips at 1280 and 390 px.

### Deploy

Migration `0021_tags` (revises `0020_claims`). No new variables, no reindex.

## v2: Judge audits

[Spec 12](specs/12-l2-review.md) §12.3, task R10: one scorer field of a run checked against people's blind
labels. The pure parts are `cosmos.judge_audits` (the draw, each person's order, the judge's label, the
agreement) and `cosmos.stats.cohen_kappa`; `cosmos.api.judge_audits` stores and serves them.

### Database (`0022_judge_audits`)

- `judge_audits(id, run_id → runs on delete cascade, created_by → users on delete set null null, scorer text,
  field text, cells jsonb, per_cell int, question text, seed bigint, created_at)`, index on `run_id`. `cells`:
  `[{target, rows, row, row_label, cols, col, col_label, count_as, asked, drawn}]` in the order drawn
  (`count_as` is the rule that turns the field's value into the judge's yes or no).
- `judge_audit_items(id, audit_id → judge_audits on delete cascade, sample_id → samples on delete cascade,
  position int, cell int)`, unique `(audit_id, position)`, index on `sample_id`. `cell` is the index in
  `judge_audits.cells` the item was drawn from (its target, row and column): an addition to spec 12's table,
  since one sample can be drawn for two targets.
- `judge_audit_labels(item_id → judge_audit_items on delete cascade, user_id → users on delete cascade, label
  enum judge_audit_label ('yes', 'no', 'cant_tell'), ms_to_answer int null, created_at)`, primary key
  `(item_id, user_id)`: one label per person per item.
- It revises `0021_tags`.

### Rules

- **Draw**: the cells are cells of the run's Results table (`cosmos.results`) for the field, count rule, rows
  and columns given (default: every cell of the default table). From each cell's `sample_ids`, sorted,
  `random.Random(seed).sample` takes `per_cell` (1 to 50, default 6), or all of them when the cell has fewer;
  the picks of all cells are then shuffled by the same generator and numbered 1..N (`position`), so a number
  says nothing about its cell. The seed is the request's (0 to 2^53) or a random one; the same seed, cells and
  samples give the same items. At most 1,000 items.
- **Order**: each person's order is the positions shuffled by `random.Random(f"{seed}:{user_id}")`. `next`
  gives the first unlabelled item, or with `after=<position>` the first after it (wrapping), which is how a
  skip works; a skipped item comes back after the rest.
- **The judge's label** of an item: the field's value for the cell's target in the sample's `agent_values`,
  read when asked (a reindex can change it); yes when it counts as a hit under the cell's `count_as`, no when
  not, none when the value is missing or null (such an item is in no comparison).
- **Results** (`JudgeAuditResults`): every yes or no label of an item with a judge's label is one pair (can't
  tell is counted apart). `n` pairs, `agree` the pairs where the person and the judge say the same, `kappa`
  Cohen's κ of the pairs (`(p_o − p_e) / (1 − p_e)`, chance from each side's share of yes; null when there are
  no pairs or either side is constant), `small_n` when `n < 20`, `cant_tell`, `flagged` (the judge says yes,
  the person no) and `missed` (the judge no, the person yes) as `{count (labels), items, positions}`,
  `reviewers {agree, items}` (items with more than one yes or no label, and those where all agree) and
  `people`. `positions` lists only items the caller has labelled, or every item once the caller has labelled
  them all (none for an agent), so the results never show anyone the judge's label of an item they may still
  label.

### API

Any member who can open the run (a viewer too) creates audits, labels items and reads results; outsiders get
404 and anonymous callers 401. A share link reaches no audit route.

- `POST /api/runs/{slug}/judge-audits` `{scorer, field, count_as?, rows?, cols?, cells?: [{target, row, col}],
  per_cell?, question, seed?}` → 201 `JudgeAudit`. 422 for a field with no values, a scorer that is not one of
  the field's `scorers` (or the field itself when it has none), an unknown cell or factor, a blank question,
  `per_cell` outside 1–50, no cell with a sample, more than 1,000 items, or an extra key.
- `GET /api/runs/{slug}/judge-audits` → `{items: [JudgeAuditSummary]}`, newest first:
  `{id, scorer, field, count_as, question, created_at, total, labelled, results}` (`labelled`: the caller's).
- `GET /api/judge-audits/{id}` → `JudgeAudit`: the summary plus `{run, project, cells, per_cell, seed,
  created_by}`.
- `GET /api/judge-audits/{id}/next?after=` → `{audit: {id, question, total, labelled}, item: {position, target}
  | null}` (null when the caller has labelled every item).
- `GET /api/judge-audits/{id}/items/{position}` → `{audit, item: {position, target, label}, sample}`, `label`
  the caller's own (null before they label). `sample` is the masked `SampleDetail`: `id` is the position;
  `scenario`, `condition`, `sample_id` and `task` are `""`, `epoch` 0; `run_slug`, `project`, `error`,
  `limit_hit`, `health`, `score` and `results` are null; `facets`, `models`, `scores`, `metrics` are `{}` and
  `timelines`, `panels`, `store_keys` `[]`; `factors` `{}`, `factor_values` and `tags` `[]`; `agents` keep `name`, `role`, `status`, `is_answer`, `source` (no
  model); `adapters` only their names; `branches` and `seat` as the sample has them.
- `GET /api/judge-audits/{id}/items/{position}/branches/{key}/messages?kind=&agent=&offset=&limit=` and
  `.../events?include_replayed=` → as the sample's own routes, except that an op's `actor`
  `<name>:<condition>` (orbit_audit names itself so) is `<name>`.
- `POST /api/judge-audits/{id}/items/{position}/label` `{label: "yes"|"no"|"cant_tell", ms_to_answer?}` → 201
  `{audit, item: {position, target, label}, next}` (`next`: the caller's next position or null); 409 when the
  caller has labelled the item already.
- `GET /api/judge-audits/{id}/reveal` → `{audit, items: [{position, sample, scenario, condition, epoch, target,
  row_label, col_label, label, value, judge: "yes"|"no"|null, agree: bool|null, ms_to_answer}], mine:
  JudgeAuditResults}`: the caller's labelled items only, by position (`col_label` null without columns).
- Until the caller's reveal, nothing an item route returns carries the judge's label, the value, the sample's
  id, its scenario, variant, condition, factors or model (`tests/test_judge_audits.py` checks whole payloads).

### MCP

- `get_judge_audit(id)` → `{id, run, scorer, field, count_as, question, per_cell, cells: [{target, row_label,
  col_label, asked, drawn}], total, results, url}`; the errors' `positions` are always `[]` (agents label
  nothing). Read scope. Agents do not label items.

### Frontend

- Results tab: the judge line (above), **Audit this judge…** after it and **Audit this cell… / Audit these
  cells…** in the pick bar. The dialog: Scorer (the measure's scorers), Cells (all of the table, or the ticked
  ones), Items per cell (default 6), Question (required); a notice Callout names each cell with fewer samples
  than asked before **Start audit of n items**, which creates the audit and opens its page.
- `/p/:project/review/:audit`: header (crumbs project › Runs › run › Judge audit, the scorer badge, "<field>
  counted <rule> · n items · k per cell · by <login>", **Start labelling** or **Continue (n left)**), the
  question, **Results** ("<scorer> · audited n · agree x% · κ y", "small n", the agreement with κ, flagged and
  missed with links to the caller's items, how often people agreed, can't-tell answers), the EmptyState
  `Every item labelled` (the `done` drawing) with **See results** when the caller is done, **Your labels
  against the judge's** (item, cell, you, judge with its value, agree / flagged / missed, the sample linked by
  its name), and the cells drawn from. Its Runs crumb goes to the project's runs list; not found is
  `ItemNotFound`. A study's page lists the audits of its experiment runs in its aside (`Judge audits`, "v2: L2
  studies").
- `/p/:project/review/:audit/:item`, in spec 14's review layout (spec 17 §2.12: no sidebar, no side panel, no
  agents; the header is the brand mark, `Judge audit · item k of n` and `Stop`), then the blind frame: the sample page's
  transcript (views, branches, author chips) without its header, crumbs, outcome strip, rail (Notes, Details,
  health, Variant panel), comments, highlights or share links, read through the item routes. The question, the
  item's target, and **Yes 1**, **No 2**, **Can't tell 3** (secondary, the same size, in a `role="group"`
  labelled by the question) sit in a sticky panel beside the transcript over 1100 px and in a floating bar at
  the bottom below; **Skip e** and **Stop and see my labels** (in the ⋯ menu on phones). A label moves to the
  caller's next item, or to the audit page when there is none; Stop goes there too.

### Fixtures and checks

- `tests/test_judge_audits.py`: κ by hand (including all agree and undefined), the draw (reproducible,
  stratified, short cells), each person's order and skips, the summary by hand, and the API: creation by a
  viewer, short cells, refusals, whole-payload leak checks on every item route, labels, the reveal, results
  and who reaches what. `tests/test_mcp.py` covers `get_judge_audit`.
- The web mock (`web/src/mock/judgeAudits.ts`): an audit of the L2 run's `outcome.uses` with 12 items, labelled
  by two other people and by the mock's user (4), and a board transcript for each L2 sample.
  `lib/judgeAudits.test.ts` checks the line, κ and the mock. `smoke_stack.py` checks every route;
  `browser_check.cjs` (`judgeAuditFlow`) creates an audit from the Results tab, labels two items in the blind
  frame, stops and reads the reveal at 1280 and 390 px in both themes; `contrast.cjs` audits the audit page,
  an item and the dialog on the mock.

### Deploy

`0022_judge_audits` (revises `0021_tags`) only: no reindex, no new variable.

## v2: Home, palette and side panel

Built from [`specs/14-shell-home-palette.md`](specs/14-shell-home-palette.md): the sidebar, a project's Home,
the studies list, the command palette and the side panel. What each shows is in "v2: Projects › Frontend
routes" (Shell) and below; the API is four endpoints and one table.

### Database (`0024_project_visits`)

- **`project_visits`**: one row per person and project. `user_id` (FK `users.id` `ON DELETE CASCADE`) and
  `project_id` (FK `projects.id` `ON DELETE CASCADE`) are the primary key `pk_project_visits`, in that order;
  `seen_at` (timestamptz, not null) when the person was last there; `since` (timestamptz, null) the start of
  their "since you were here". Index `ix_project_visits_project_id`. Rows of a soft-deleted project stay and
  are never read.

### HTTP API

Every endpoint opens the project as a viewer (`caller.project(slug)`): 404 for a project the caller is not in,
a token bound to another project and share links; 401 signed out, 403 for a disabled account, 429 from the
per-user rate limit. None returns another person's data beyond what the project's members already see, and
nothing here carries a claim outcome, a verdict, a recount or another person's answers.

- **The visit rule** (`cosmos.visits.record`), on a visit at `now`: no row: insert `seen_at = now`, `since =
  null`; `now - seen_at` under 60 s: no write; over 30 min: `since = seen_at`, `seen_at = now`; otherwise
  `seen_at = now`. A tab left open keeps the same `since`.
- **`POST /api/projects/{slug}/visit`** → 204. Applies the rule for a session; a token caller gets 204 and
  nothing is written, so a CLI or MCP read never moves a person's `since`. The shell calls it on entering a
  project, every 5 minutes while the tab is visible and on window focus (at most once a minute); never in
  the review layout.
- **`GET /api/projects/{slug}/home`** → `{since, new: {runs, studies}, study: HomeStudy | null, runs:
  [RunSummary + {new}], runs_total, project: {repos, members, bytes, quota_bytes, created_at}}`. Writes nothing;
  `since` is what the rule would give for now (null on a first visit, when `new` counts are 0). `runs`: the 5
  newest non-deleted runs (`created_at DESC, id DESC`, pinned runs not put first; runs that are live until
  ready come before all others, spec 21 §1), each the `RunSummary` of
  `GET /api/runs` plus `new` (`created_at > since`); `runs_total` counts them all. `project`: linked
  repositories, members, `bytes` and the quota that applies (null when unlimited), `created_at`.
  `HomeStudy`, the project's newest study: `slug`, `name`, `created_at`, `experiment_count`, `spent_usd`,
  `budget_usd` (as `StudySummary`), `audit` (`{slug, status, stalled}` or null), `ended_at`, `ready_at`,
  `launches` (`{total, rejected}` over the search timeline's variants; `proposed` is no launch),
  `auditor_calls` (the ledger's `l2_by_model.*.calls`, null without any), `tested` (`[{id, text}]`: launched or
  warned variants with a rationale, at most 4, text cut to 600 characters), `more`, `claims` (`{total,
  answered_by_you}`), `marks` (`[bool]` in claim order: answered by the caller), `seen` (the caller has seen
  the study, "v2: L2 claims"), `has_writeup` and `new`. Nothing in it is veiled.
- **`GET /api/projects/{slug}/shell`** → `{counts: {studies, runs, agents, interventions}, agents: [{handle,
  display_name, avatar_url, activity}], pinned: [{slug, name, status, level}], pinned_total}`: the enabled
  agents by `display_name` then `handle`; the 5 newest pinned non-deleted runs (`level` is the health level,
  null when not ready) and how many are pinned. `interventions` counts the interventions recorded in the
  project's non-deleted runs (orbit_audit's ops; 0 in a plain Inspect project).
- **`GET /api/projects/{slug}/find?q=&run=`** → `{studies: [{slug, name, url}], runs: [{slug, name, status,
  samples, url}], samples: [{id, run, run_name, scenario, condition, epoch, sample_id, url}], findings: [{run,
  run_name, index, title, url}], highlights: [{id, quote, sample, branch_key, seq_from, seq_to, message_kind,
  agent}]}`. `q` is trimmed: over 200 characters 422, under 2 every group empty. A case-insensitive substring
  match (`%`, `_` and `\` escaped), prefix matches first; at most 3 studies, 5 runs (name or slug), 5 samples
  (sample id, scenario or condition, `samples.id` for digits; of ready runs; `run` ranks that run's first), 3
  findings (the title, else the summary, of `summary.findings` over the 200 newest ready runs) and 3 highlights
  (quote or note; not deleted or rejected; quote cut to 140 characters). `url`s are in-app paths
  (`/studies/{slug}`, `/runs/{slug}`, `/samples/{id}`, `/runs/{slug}#finding-{index}`). A study's audit
  findings stay out for a member reviewing the study blind. The loader keeps a run's first 200 findings in
  `runs.summary` (`load.MAX_SUMMARY_FINDINGS`), with the run warning `{n} findings; the first 200 are kept` past
  that, so `RunDetail.findings` holds at most 200, and the find reads at most that many of each run.
- **`GET /api/projects/{slug}/studies`** gains `audit_status`, `ended_at`, `ready_at` and `claims_answered`
  ("v2: L2 studies").

### Frontend

- **Home** (`/p/:project`, `<project> · cosmos`): h1 "New since you were here" with the time of `since` when
  something is new, "Nothing new since you were here" when nothing is, "Latest" on a first visit, and "No runs
  yet" with the first-run panel in an empty project. The newest study's card (`section.home-study`): "L2
  audit", its name, "new", the audit's state ("ended {time}", "uploaded {time}", "audit {status}", "audit
  failed", "{n} experiments so far · audit not uploaded"), what it tested in the auditor's words, the facts
  (launches, experiments, calls by the auditor, spend), the claims line and the caller's marks, and the doors:
  "Review them blind" (while the member has unanswered claims and blind review is not closed; it starts blind
  review, then opens it) or "See the claims" as the one primary button, then "Read the
  write-up" when the study has one, else "Open the study"; "Open the study" alone before the audit is ready,
  "Open the audit run" when it failed. Beside it above 1100px (under it when narrow) the shelf "Made by this
  audit" when the audit made any reports. Then Runs: "All {n}" and the 5 newest runs (stars, name, "new",
  uploader and time, the worst level or the status, rejected ops). The welcome callout comes last. The side
  panel's Threads tab starts with the Agents block (`section.home-agents`: "Agents", "All", up to 3 agents by
  activity) and its Details tab is "Project" (Repositories, Members, Storage, Created).
- **Studies** (`/p/:project/studies`, `Studies · <project> · cosmos`): "Studies", "{n} studies", and a table
  (Study, Experiments, Claims, Answered by you, Spent, Ended), newest first, cards on phones; "No studies yet"
  with the upload command when there is none. No column shows an outcome.
- **Projects** (`/`) is the old home page (cards, requests, welcome), unchanged.
- **Stars** (docs/specs/redesign/RULINGS.md, fourth round): the sky's decorative stars (the still starfield
  and the twinkle) show only in open layouts, which set `data-sky="open"` on the root while mounted
  (`useOpenSky`, `lib/sky.ts`): the focused and review shells, `/setup` and a project's first run. Every other
  page of the app shell, share links included, keeps the two faint glows only. Above 1100px only, and only in
  the side margins, so no star sits behind text.
- **Mock** (`web/src/mock/home.ts`): `ma-auto-evals` has a study (`st4dy7ab`: ended, 9 claims, none answered by
  the mock viewer, shown until they start blind review, a write-up), seven pinned runs and three agents (working, ready, away);
  `playground` has none (its Home is the first-run panel, each command on one row with its Copy).

### Fixtures and checks

`tests/test_home.py`, `tests/test_find.py` and `tests/test_visits.py` cover the endpoints and the rule
(`test_find.py` times a 100,000-sample project). `smoke_stack.py` checks the four endpoints' shapes, 404 for a
non-member, 422 for a long `q`, 204 for `visit` and the study list's fields. `scripts/browser_checks/
palette.cjs` and `panel.cjs` (new) and `shell.cjs` check the shell (see "v2: UI refresh"); the guide's
screenshots are retaken around the sidebar.

### Deploy

`0024_project_visits` (revises `0023`) runs on start; no reindex, no new variable.

## Redesign: Reports

Built from [`specs/16-reports.md`](specs/16-reports.md) (the night sky redesign; `specs/redesign/RULINGS.md`
wins over it). What an L2 audit makes reaches cosmos whole and reads as a page: images and Markdown upload, a
run and a study each have a **reports shelf**, an uploaded HTML page opens inside cosmos in a sandboxed frame,
the auditor's `writeup.md` becomes the **write-up page** (figures beside a twin drawn from the logs, numbers
and quotes checked in the margin, references unfurled), people and agents add **pages** to a run or a study,
and any block of a document carries a **thread**. Spec 16 §4 is the full contract; this section states it.

### Uploads

| Suffix | Kind | Limit |
| --- | --- | --- |
| `.png`, `.jpg`, `.jpeg`, `.webp` | `image` | 10 MB each, 400 per run |
| `.md` | `markdown` | 1 MB each, 50 per run |
| `.gif`, `.svg` | refused | |

`.eval`, `.json` and `.html` are unchanged. The limits are constants in `cosmos.filetypes` (stdlib, imported by
the CLI), not variables.

- **Validation** (`cosmos.images`, stdlib only, on both sides): the suffix and the signature agree; PNG chunks
  with their CRCs, `IHDR` first and `IEND` last, no `acTL`; JPEG marker segments with the entropy-coded data
  skipped, one `SOF0`-`SOF2` before the first `SOS`; WebP's RIFF size and first chunk, no animation; width and
  height at most 12,000 px and their product at most 40,000,000; after `IEND` or `EOI` only `0x00` bytes. It
  never decodes pixels and raises only `ImageError` with a short fixed reason.
- **CLI.** `cosmos upload` reads `/healthz` `uploads` first: files whose suffix the server does not list are
  left out with `skipped {n} files this server does not take ({suffixes}); a newer cosmos server shows them` (a
  server without `uploads` takes `.eval .json .html`). An invalid image, one over 10 MB, a `.md` over 1 MB and
  the files past 400 images or 50 `.md` (by path) are left out with one line each (`{path}: not a valid PNG:
  data after IEND; left out`, `{path}: an image over 10 MB; left out`, `{path}: a Markdown file over 1 MB; left
  out`, `left out {n} images past 400 per run`, `left out {n} Markdown files past 50 per run`), and the rest
  uploads. Only a secret fails the upload. After the file count: `{n} images: their pixels are not scanned for
  secrets`. `--dry-run` lists images with `image` after their size and the same lines. No new command or option;
  `MIN_CLI_VERSION` does not change (an older CLI skips the new suffixes).
- **Server.** `POST /api/uploads` answers 413 for an image over 10 MB or a `.md` over 1 MB and 422 for more than
  400 images or 50 `.md`. `finish` validates every `image` run file whose blob has no `image_type` yet (a blob is
  deduplicated by sha256, so it may have arrived under another name), records `image_type`, `image_width` and
  `image_height`, and refuses with 422 `{path}: not a valid PNG: …`, also for a blob validated as one image type
  and announced under another suffix. The content type is the sniffed one; Markdown is `text/markdown;
  charset=utf-8`.
- **Secret scan.** Images are scanned as raw bytes like every file; PNG `zTXt` and compressed `iTXt` chunks are
  also inflated (at most 1 MB per chunk and 8 MB per file, else `TooLarge`) and scanned, by `scan_file` and
  `scan_all` on both sides. Pixels are not scanned. Markdown is scanned as raw text. Frame tokens (`cosf_…`) are
  a pattern. `cosmos rescan` covers images through `scan_all`. File paths are scanned too, on both sides: the CLI
  refuses a file whose path matches with `a file's name matches secret pattern {label}; refusing to upload` and
  never prints the path, for a file it would upload (`--dry-run` lists a skipped one as `(a file whose name
  matches a secret pattern)`); `POST /api/uploads` answers 422 `a file's path contains a secret matching pattern
  {label}; refusing upload`, naming the pattern, never the match. When a stored Markdown blob fails a later scan
  (`cosmos rescan`, or a read that scans it again), its `report_docs` rows are dropped and, in the same
  transaction, the heading and excerpt of the block threads on documents computed from it are blanked (the run's
  key of each file holding it, and the study's key for a file of any of its audit runs); `doc`, `key` and `kind`
  stay, so each thread stays reachable.
- `/healthz` gains `uploads: [".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".md"]`.

### Serving files

`GET /api/runs/{slug}/files/{path}` and its shared twin:

| Kind | `Content-Type` | Other headers |
| --- | --- | --- |
| `image` | the blob's sniffed `image_type`, never the suffix's | `Content-Disposition: inline; filename="{name}"`, `Cache-Control: private, max-age=86400`, `Cross-Origin-Resource-Policy: same-origin` |
| `markdown` | `text/plain; charset=utf-8` (never `text/html`) | `Content-Disposition: inline; filename="{name}"` |
| `report` | `text/html; charset=utf-8` | `Content-Security-Policy`: `REPORT_CSP` (`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`) while the project's `reports.scripts` is true, else `REPORT_CSP_STATIC` (`sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`) |

`X-Content-Type-Options: nosniff` stays on everything. The switch is read on every request, so no URL runs
scripts a project turned off. **The veil**: a file of one of a study's audit runs (the current one or an earlier
one) that is not on spec 17's open list (`*.eval`, `manifest.json`, the brief, launches, proposed, ledger and
decisions JSON) answers 409 `{detail: "shown after you see the study", reason: "veiled"}` to a member reviewing the
study blind (`studies.veiled_file`, through `reports.access.veiled_run_file`; a run that has not joined its
study yet is held by its manifest's `study`). Share links and agent tokens pass no user and are never veiled.

### Frames

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/runs/{slug}/frame?path=` | anyone who can open the run | 200 `{url, expires_at, scripts: bool, reader: bool}`; 404 when the path is not a `report` file the caller reaches; 409 (the veil) |
| GET `/api/shared/{token}/runs/{slug}/frame?path=` | a link with `include_files` that reaches the file | the same; never veiled |
| GET `/api/frames/{frame token}/{path}?theme=` | anyone holding the frame token | the report under the frame CSP (with `theme=dark` or `light`, a bare report in the reader style), or an `image` of the same run |

- **Frame token** `cosf_{payload}.{mac}` (base64url): run id, project id, user id or 0, share link id or 0 and
  the expiry; MAC HMAC-SHA256 with a key derived from `COSMOS_SECRET_KEY`, cut to 22 characters. It lives 8
  hours and never past its share link's expiry. Nothing is stored; each view mints its own, and nothing
  refreshes a frame that is open. "Open in a new tab" opens the same URL. The view's status label says
  `Interactive: its scripts run, with no network access` or `Static: scripts are off in this project`. A frame
  that loads a second time (the page followed a link, sent a form or set its location) shows a bar over it,
  "This report left its page", with `Reload the report`, which loads the uploaded page again.
- **`/api/frames/`** reads no cookie and no `Authorization` header. On every request: the MAC (404) and the
  expiry (410, the server page `Link expired` with `Open the page again from cosmos.`); the run and its project
  live (404); for a user's token, that the user exists, is not disabled and still opens the project, with their
  repository access re-checked as on any request of theirs (404), and that the file is not veiled for them (409);
  for a share link's token, that the link still opens and reaches the file (404). Only `report` and `image`
  files; `..`, `.`, empty parts, a backslash, a NUL and absolute paths name nothing (404, so `..%2F` names no
  file). Every request counts toward a rate limit and answers 429 past it: a user's frame requests have their own
  bucket of `COSMOS_RATE_LIMIT_PER_MINUTE` (a report asking for image after image does not use up their API
  requests); a share link's have a bucket of their own per client address, apart from its shared requests, of
  `max(COSMOS_SHARE_RATE_PER_MINUTE, 802)` a minute (`frames.SHARE_FRAMES_PER_MINUTE`: a report and the 400
  images a run may hold, twice).
- **HTML response headers**: `Content-Type: text/html; charset=utf-8`, `Referrer-Policy: no-referrer`,
  `Cache-Control: private, no-store`, `X-Frame-Options: SAMEORIGIN` (`/api/frames/` joins the frameable paths),
  `X-Robots-Tag: noindex`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=()` and,
  with `{base}` the request's scheme and host:
  - scripts on: `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src
    'unsafe-inline'; img-src data: {base}/api/frames/{token}/; font-src data:; form-action 'none'; base-uri
    'none'; frame-ancestors 'self'`;
  - scripts off: `sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:
    {base}/api/frames/{token}/; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`.

  Images under `/api/frames/` carry `Cache-Control: private, no-store` and no `Cross-Origin-Resource-Policy` (an
  opaque origin is never same-origin). The SPA frames the URL as `<iframe sandbox="allow-scripts">` (`sandbox=""`
  with scripts off) and never listens for its messages.
- **The reader style**: a report that brings no styles of its own (no `<style>`, no stylesheet `<link>`, no
  `style` attribute on an element; comments and inline `<svg>` do not count), at most 4 MB, is bare HTML such
  as L2's `report.html`, which a browser would show in its defaults. The frame URL answer says so (`reader:
  true`). Asked with `?theme=dark` or `?theme=light` (anything else is 422), `/api/frames/` serves such a page
  with a viewport `<meta>` and `<style data-cosmos="reader">` put first in its `<head>` (else after `<html>`,
  else after the doctype, else first): the app's colours for that theme (`--surface`, `--surface-2`,
  `--border`, `--border-strong`, `--fg`, `--fg-2`, `--fg-muted`, `--accent-fg`, `--selection` from
  `tokens.css`), a 78ch measure, serif `h1`, rules under table rows and tables that scroll sideways, boxed code,
  images that fit (`cosmos.reports.reader`). Nothing is fetched (system faces), the CSP and headers are the
  same, and the page's own text is untouched. Without `theme`, and for any page with a style of its own, the
  page is served as uploaded; the files endpoint and `Download` always serve it as uploaded.
- **The scripts switch**: `ProjectSettings.reports = {scripts: bool = true}`, changed by project admins through
  `PATCH /api/projects/{slug}` (replaced as a whole, like `sharing`) and shown to every member. In project
  settings, General: the checkbox `Uploaded pages run their scripts`.

### Report reads

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/runs/{slug}/reports?limit=` | run viewers | `{items: [ReportItem], total}`: the run's shelf (`limit` 1 to 500, default 500) |
| GET `/api/studies/{slug}/reports?limit=` | study viewers | the study's shelf: the current audit run's reports and the pages on the study |
| GET `/api/runs/{slug}/reports/{path}` | run viewers | `ReportView` of a `markdown`, `image` or `report` file |
| GET `/api/runs/{slug}/reports/{path}?raw=1` | run viewers | the file, with the files endpoint's headers and veil |
| GET `/api/studies/{slug}/writeup` | study viewers | `ReportDoc` of the current audit run's `writeup.md`; 404 `{detail: "this study has no write-up"}`; 409 (the veil) |
| the five under `/api/shared/{token}/…` | a link that reaches the file, with `include_files` | the same, read-only, never veiled |

404 for anything the caller cannot open and for any path that is not a report file of the run (an existing file
of another kind is not told apart from a missing one); 422 for `limit` out of range; 403 for a report read of a
file that no longer passes the secret scan (as the files endpoint answers). For a member reviewing the study
blind, a shelf item of its audit runs or a page on it carries `kind`, `title`, `label` (`by the auditor · text`
for the write-up: no counts), `run`, `path`, `page_id`, `url`, `author`, `created_at`, `updated_at` and `veiled:
true`, every other field null, and a `ReportView` of such a file is `{kind, study, veiled: true}`. Through a share
link a page's `author` (on the shelf and in `Page`) has `avatar_url` null.

`ReportItem`, `ReportView`, `StudyLink`, `ReportDoc`, `Block`, `Check`, `FigureTwin`, `Cell`, `Ref` and
`Author` are spec 16 §4.3's shapes. In short: a shelf item is `{kind: writeup|markdown|image|html|page, title,
label, run, path, page_id, url, file_url, author, size, created_at, updated_at, counts, figure: {twin}, image:
{width, height}, scripts, threads: {open, total}, veiled}`, ordered write-up, other Markdown, images (the
write-up's order, then by path), HTML (`report.html` first), then pages (newest first); its `label` is the
shelf's text exactly (`by the auditor · 2 figures, 1 table`, `uploaded · image`, `{author} · page`). Figure
items never carry a counted rate. `StudyLink {slug, name, seen, blind, url}` sets `url` to the write-up route a
client redirects to (the write-up and the images it embeds). `ReportDoc {key, source, title, author,
created_at, updated_at, final, question, facts, blocks, total_blocks, refs, summary, pending, orphans, warnings,
computed_at}`; each `Block {id, kind, level, part: harness|body, source, lines, heading, spans, links, checks,
image, figure, unfurl, threads}`.

How a document is read (`cosmos.reports`, pure but for `service.py`):
- **Blocks** follow spec 15's block grammar; a paragraph that is only an image is an `image` block (`figure` with a
  twin), one that is only a recognised reference an `unfurl` block. With `writeup.json`, the blocks before
  `body_line` are `part: "harness"`, never checked and not rendered (the byline, the `Question` and `Audit facts` replace them).
  `question` is `writeup.json`'s (the audit's question as markdown, at most 100,000 characters), or null for a
  document without one and for an audit written before ma-auto-evals gave it its own section (whose facts carry
  it as `Question`).
  At most 5,000 blocks per document (the rest are counted in `total_blocks`). Each block keeps the first 300
  characters of its nearest heading (`blocks.MAX_HEADING`), and an uploaded document's title (its first
  heading) the first 200 (`threads.MAX_TITLE`), so one long heading over thousands of blocks stays small.
- **References**: `[call N]`/`call N`, `claim N`, `post S · V · epoch E` (a study's documents only), and links to
  `/runs/{slug}`, `/samples/{id}` (a message with `?branch=…#msg-{seq}`) and `/studies/{slug}` of the document's
  project (at most 200 resolved per read, since they show live state). A document keeps at most 1,000
  reference spans and links and resolves at most 1,000 references (`service.MAX_REFS`); one past that stays plain
  text or a plain link. A resolved reference, a check and a twin keep the first 200 characters of each name they
  carry (an agent, a variant, a measure, a run; `refs.MAX_NAME`).
- **Numbers** (`{k}/{n}`, `{k} of {n}`, at most 500 per document) are checked only when the sentence or table
  cell names one target and its variants and the measure is known (an explicit `call` or `claim`, or the study's
  one measure); counted as a claim's recount is. A matching number links to its runs; a differing one gets the
  note. **Quotes** (a quote block, text in `“…”` or `"…"`; at most 50 per document) are looked for through
  `cosmos.quotes` in the channel posts and chat of the study's experiment runs; a quote over 4,000 characters is
  not checked; compacted samples are not searched (`warnings`). One document's quote checks search at most
  20,000,000 characters (`service.MAX_SEARCHED`, each post and rewrite charged with the quote before it); later
  quotes are not checked and `warnings` says once `quote search stopped at 20,000,000 characters; later quotes not
  checked`. **Figure twins**: an image listed in
  `study/figures.json` is counted again from the logs (at most 50 targets per twin and 400 twins per document)
  with 95% Wilson intervals (`stats.wilson`), or `drawable: false` with `reason.code` `rounds`, `adoption`,
  `counts`, `scorer` or `no_runs`.
- **Cache**: `report_docs` keeps each document's blocks, spans, checks, twins and study refs, keyed by the
  source's sha256 and the study's version (its runs' ids, statuses and `ready_at`), and versioned
  (`service.CACHE_VERSION`, now 2): a row of another version is computed again on its next read. The worker
  recomputes a study's documents after one of its runs becomes ready, after the parse commits, in its own
  transaction (a failure is logged and leaves the cache stale); a read that finds it missing or stale computes
  it inline; saving a page computes the page.
- Write-up images: a relative path that resolves to an uploaded image of the same document's run (a page: its
  run, or the study's current audit run) loads; anything else, external images included, never loads (a link
  with `External image`, or `Image not uploaded:` and the path).

### Pages

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| POST `/api/pages` | uploader or admin of the project; an agent token of the project | `{study?, run?, title (1 to 200), body (1 to 100,000 characters)}`, exactly one of `study` and `run` | 201 `Page`; 422 `this study already has 200 pages` (or `run`) |
| GET `/api/pages/{id}` | viewers of the project | | `Page`; 410 `{detail: "page deleted", target}` |
| PATCH `/api/pages/{id}` | its author (user or agent) or a project admin | `{title?, body?}` | `Page`; 409 (the veil) for a page on a study the caller reviews blind |
| DELETE `/api/pages/{id}` | project admins | | 204 (soft delete) |
| GET `/api/shared/{token}/pages/{id}` | a link that reaches the page, with `include_comments` | | `Page` |

`Page {id, project, title, target: {kind: study|run, slug, name}, author, edited_by: {login} | null, via,
version, created_at, updated_at, can_edit, can_delete, seen, blind, doc: ReportDoc | null}`; while `seen` is false
(a page on a study the member reviews blind) `doc` is null and `can_edit` false. Title and body are secret-scanned (422
naming the pattern); a heading in the body is at most 300 characters (422 `body: a heading is at most 300
characters`). 30 pages created or edited per user per hour, 10 per
agent (429). At most 200 live pages per run or study. Each save replaces the body and adds 1 to `version`;
there is no history. Deletes stay admin-only.

### Threads on blocks

- Document keys: `study:{study slug}:{path}` (a file of the study's current audit run, so threads outlive a new
  audit upload), `run:{run slug}:{path}` (a file of any other run, an earlier audit run included, as the shelf and
  the report view key it), `page:{id}`. A `study:` key names the current audit run's file, else the same path of
  an earlier one, so threads kept under it stay readable; a `run:` key of the current audit run names nothing.
  Threads on an earlier audit run's file still belong to the study (`study_id`, and its veil). A file of a run
  that awaits its study (its manifest names one it has not joined yet) is no document. A block's anchor is
  `{kind}-{h}` (`h`: 8 characters of the base32 SHA-1 of its normalised text; repeats `-2`, `-3`); the page
  fragment is `#b-{anchor}`.
- `target_type = "block"`, `target_id = "{doc key}#{anchor}"` (at most 1,100 characters), through
  `POST /api/comments`. An anchor has no `#`, so the id splits at its last one: a path may hold a `#`, and
  `page:N#a#b` names the document `page:N#a`, which does not exist (404). A study document's comments set
  `study_id` and no `run_id`. An anchor that is not a block of the current version is 422 `no such block`; a
  deleted page's threads stay readable and new ones are 422 `the page was deleted`. A document takes at most 500
  block threads (422 `this document already has 500 threads`). A Markdown file's blocks are known once it was
  served (its `report_docs` row computed from the file as it is now): until then a new thread on it is 422 `no
  such block`, and its threads keep their own anchors in the lists. `comments.anchor` keeps `{doc, key, kind,
  heading, excerpt}`.
- `GET /api/comments?doc={doc key}` lists a document's block comments, each with `block`: the anchor it
  re-attaches to now (the same key; else a block of the same kind under the same heading at word-trigram Jaccard
  0.5 or more; else any block of the kind at 0.7; else null, an orphan). 404 for a document the caller does not
  reach (`reports.access.reaches_doc`), a file of a run awaiting its study included; spec 15's `GET
  /api/threads?doc=` uses the same check.
- Block threads on a study's documents are left out of every listing for a member reviewing the study blind,
  and posting, resolving or reopening one is 404 for them.

### Who reaches what

Project members reach every report of the projects they open. A share link reaches, with `include_files`, its
own run's report files (whole-run links only) and, for a whole-run link to any run of a study, the study's
write-up, shelf and the **current** audit run's `markdown`, `image` and `report` files (not its logs, samples or
other files, and no earlier audit run's); with `include_comments`, the pages of its run or of that study. Sample,
branch and range links reach no report. `reports.access.reaches_report_file` and `reaches_page` decide it for
every report, frame and page route, and the frames endpoint asks again on each request.

### MCP

`list_reports` (`run` or `study`), `get_report` (`run`, `path`, `offset`, `limit` 1 to 500, default 200) and
`get_writeup` (`study`, `offset`, `limit`) read with `cosmos:read`; `add_page` and `update_page` need
`cosmos:comment` (users with the rights above; agent tokens). The reads return blocks from `offset` until `limit`
blocks or 20,000 characters of `source`, with `next` (null at the end), so a result never reaches
`MAX_RESULT_CHARS`; an HTML page answers with its `ReportItem` and no content. `add_page` is `readOnlyHint:
false, destructiveHint: false`, `update_page` `destructiveHint: true` (the old title and body are gone). MCP
tools stay outside the veil (the veil protects a person's own reading in the app).

### Database

`0028_report_files` (`file_kind` gains `image` and `markdown`; `blobs.image_type` (`png`, `jpeg`, `webp`,
checked), `image_width`, `image_height`), `0029_report_docs` (the `report_docs` cache: `doc_key` unique,
`project_id`, `run_id` or `page_id`, `study_id`, `source_sha256`, `study_version`, `data`, `computed_at`) and
`0030_pages` (`comment_target` gains `block`; table `pages`: `project_id`, `study_id` or `run_id`, `title`,
`body`, `author_id` or `author_agent_id`, `edited_by_id`, `via`, `version`, `created_at`, `updated_at`,
`deleted_at`; `comments.anchor jsonb`). Spec 16 §4.5 has every column, constraint and downgrade.

### Configuration

No new variable. The frame token key derives from `COSMOS_SECRET_KEY`.

### Frontend routes

`/runs/:slug/reports/*` (a Markdown file, an image or an HTML page in its frame), `/pages/:id`, `/pages/new?study=`
or `?run=`, `/pages/:id/edit`, the study's Write-up tab `/studies/:slug?tab=writeup`, and under `/s/:token` the
report and page views read-only. A run link's app also opens `/runs/{slug}/reports/…` and `/pages/{id}`; the API
decides what they reach. The write-up and the images it embeds redirect to the study's Write-up tab, which
shows spec 17's veil only while the member reviews the study blind; other report views of its audit runs and
pages on the study show the same veil (`Show the report`, `Show the page`) and fetch nothing until then.

What a document page shows besides the document (docs/specs/16 §2.2, §2.3, §2.10, §2.11):

- **The rail** (`aside.report-rail`, the outline, the shelf, the thread): 340px by default; above 1100px its
  body holds still beside the text and scrolls within itself. On the Write-up tab and a report view its left
  edge is a `ColumnHandle` (`Reports width`, 280px to 560px, the main column keeping 480px), whose width both
  share in localStorage `cosmos.column.reports`. Above 1100px the Write-up tab takes the study page's width. A
  share link's sample page has the same handle on its notes rail (`Notes and details width`, 320px by default,
  `cosmos.column.notes`).
- **Outline**: a write-up, Markdown report or page with at least 3 body headings (a lone top-level title left
  out; the two shallowest levels) lists them first in the rail under `Outline`, the section being read marked
  with `aria-current="location"`; where the rail is not beside the text (1100px and under, the side panel open,
  reading mode) it is a closed fold, `Outline` and the count, at the top of the article.
- **Evidence peeks**: hover (400ms) or keyboard focus on a checked number shows `Matches the logs` or `Differs
  from the logs` with the logs' count; on a reference chip in a sentence, the reference unfurled with its links
  as text; on a message citation in threads, agents' answers, asks' answers and trace steps, the message (its
  author, `Auditor rewrite` when the auditor rewrote it, the place, six lines of plain text), read with `GET
  …/messages/{seq}` and kept for the page's life (50 places), or `Message not available`. None on touch, in
  blind review, on the Claims tab, on a range or on the cited sample's own page.
- **Reading mode**: `f`, the header's `Reading mode` toggle or the palette row (`Reading mode`, `Leave reading
  mode`; not on share links) hides the sidebar, the side panel and the rail and centres the document; an HTML
  page keeps the whole width. Not on phones. It ends on `f`, Esc, anything that opens the side panel, or a page
  that is not a document, and is kept for the tab in sessionStorage `cosmos.reading-mode` (`on`).
- **Print**: `Print` in the palette and the ⋯ menu of the Write-up tab, a Markdown report, an image and a page
  (not an HTML page, not while veiled, not on share links) prints light paper whatever the theme, ending in the
  line `cosmos · {address}` without its hash or its `panel`, `thread`, `comment` and `ask` parameters (`cosmos
  · shared link` on a share link). An HTML page's view prints `Uploaded page not printed`.

### Fixtures and checks

`tests/fixtures/l2-audit/audit/` carries `writeup.md`, figures, `report.html`, `study/writeup.json` and
`study/figures.json` with one planted difference. `smoke_stack.py` uploads a run with a PNG, a JPEG, a Markdown
file and an HTML report and checks the uploads, files, frames, reads, pages, block threads and the veil
("Redesign: Reports" above); `browser_check.cjs` runs `browser_checks/reports.cjs`, which also runs alone
(`node scripts/browser_checks/reports.cjs [--url URL]`, against a mock build without `--url`); `contrast.cjs`
audits the write-up, the image and frame views, a page and the page editor.

### Deploy

Migrations `0028_report_files`, `0029_report_docs` and `0030_pages`. No new variable and no reindex: existing
runs show their `.html` reports on the shelf at once; images and write-ups arrive with new uploads. The report
cache is at version 2: documents cached before are computed again on their next read (no reindex). Run `cosmos
rescan` once, so the paths of stored runs are scanned.

## v2: Live runs

[Spec 21](specs/21-live-runs.md), work package 21-A: a run cosmos knows about before its files are uploaded.
This section is the server side: the store, the run key, the endpoints, adoption by the upload, the sweep and
who sees a live run. The provisional parse (21-B) is "v2: Live runs, the provisional parse", the Inspect
plugin and the `cosmos live` commands (21-C) are "The Inspect plugin and the CLI (21-C)" below, and the pages
(21-D, a first version) "v2: Live runs, the pages". `cosmos.live_runs`
holds the logic and two seams: `announce(db, kind, *, run, sample=None, data=None)` (it will write to the
live feed of spec 15 §4.7, `cosmos.live.emit`, when the pages are built; empty until then) and `batch_stored(db, settings, live_sample)` (which queues the provisional parse).

### Database (`0036_live_runs`)

- `run_status` gains `running` (before `uploading`): a live run before an upload adopts it.
- `runs.live jsonb null` (null for a run that never streamed): `{opened_at, ended_at, end_state, last_event_at,
  samples_total, client: {inspect, plugin}, stream: "on"|"stalled"|"off", counts: {total, running, done, error,
  dropped}}` (times ISO 8601). `runs.partial bool default false`: closed by the sweep without its files.
- `samples.live_state` enum `sample_live_state` (`running`, `done`, `error`) null: set while a sample
  is provisional (21-B), null once the final parse has run.
- `run_keys(id, run_id → runs on delete cascade, prefix text unique, key_hash text, created_at, expires_at
  null)`, index on `run_id`. A key is `cosk_<prefix 8>_<secret 32>` (lowercase letters and digits), stored as
  its SHA-256 and shown once. `expires_at` is null while the run is live and set to 24 hours after it ends.
- `live_samples(id, run_id → runs on delete cascade, eval_path, task null, sample_id text, epoch int, state enum
  live_sample_state ('running', 'done', 'error', 'dropped'), started_at, ended_at null, last_seq bigint,
  bytes bigint, unzipped_bytes bigint, parsed_seq bigint, parsed_at null, sample_fk → samples on delete set
  null null)`, unique `(run_id, eval_path, sample_id, epoch)`. `bytes` is the stored (gzip) size of its
  events, `unzipped_bytes` their size as received (what a provisional parse reads), `parsed_at` when the
  provisional parse last read it.
- `run_events(live_sample_id → live_samples on delete cascade, seq bigint, data bytea)`, primary key
  `(live_sample_id, seq)`: one event as received, gzip-compressed.
- `live_evals(run_id → runs on delete cascade, eval_path text, header jsonb)`, primary key `(run_id,
  eval_path)`: the header of one log of a live run (Inspect's eval spec as its sender had it), which the
  provisional parse reads as the log's header. Deleted with the live samples when the final parse commits.
- It revises `0035_login_pins` (it was written as `0032`, revising `0023`, and renumbered when the
  redesign's `0024` to `0032` merged first, then again from `0034` when the 2.0 release's `0034_job_heartbeat`
  and `0035_login_pins` did). Its downgrade marks running runs `failed` first.

### HTTP API

`POST /api/live-runs` is an upload: any upload caller (session, API token of either scope, GitHub OIDC) with
the uploader role in the manifest's project. The three other routes take the run key alone (`Authorization:
Bearer cosk_…`), which reaches that one run and nothing else; they are limited per key to
`COSMOS_LIVE_RATE_PER_MINUTE` requests a minute (429 with `Retry-After`), not toward the user's limit. All four
answer 409 while `COSMOS_LIVE_RUNS` is off, which is the default (spec 20, R16: a site admin switches live
runs on). A key that is missing, unknown or expired gets 401, a key of another
run 403, a deleted run 404, and a run that is no longer `running` 409 (except `end`). A key is worth no more
than its opener's access: 403 once the user who opened the run is disabled or no longer an uploader in its
project, or the project is deleted (a CI run: once its repository's link is gone, inactive or takes no uploads).

- `POST /api/live-runs` `{manifest, client?: {inspect?, plugin?}, samples_total?}` → 201 `{run_slug, url,
  run_key}`. The manifest is checked and scanned as at an upload's start (422 naming the pattern on a secret).
  The run is `running`, `live.stream` `on`.
- `POST /api/live-runs/{slug}/samples` `[{eval_path, task?, sample_id, epoch, state: "running"|"done"|"error"|
  "dropped", error?, eval?}]` (at most 1,000) → 204. Creates or updates each live sample; a `dropped` sample
  stays dropped. The body is scanned (422); `error` is scanned and not stored. At most 100,000 samples a run
  (413). `eval` is the header of the sample's log: Inspect's eval spec as JSON, sent with the first sample of
  each log and kept in `live_evals` (a later one for the same log replaces it); 413 over 64 KB, or past the
  headers of 1,000 logs in one run. A header that is new or changed has every live sample of its log with
  events parsed again and queues one provisional parse (which also renames other logs' samples whose names it
  changes), and with them the run's live samples whose place hangs on another log's names: one that holds no
  row (another log's sample of its names is shown instead) and one shown under its log's path; the same
  header sent again queues nothing.
- `POST /api/live-runs/{slug}/events`, body gzip NDJSON of at most 4 MB (one or more gzip members, 64 MB
  unzipped in all, 10,000 lines; 400 for anything after the last member), one
  `{sample: [eval_path, sample_id, epoch], seq, event}` per line (`seq` from 1) → 200 `{accepted, duplicate,
  ignored}`.
  Idempotent by `(sample, seq)`: a seq stored already, or twice in the batch, counts as `duplicate`. Every line
  is scanned before anything is stored: a hit refuses the whole batch with 422 naming the pattern and drops that
  sample (its later events are not stored and count as `ignored`). A secret in a line's sample key (`eval_path` or `sample_id`) refuses
  the batch with 422 naming the line and the pattern, and nothing is stored, not even the sample. Past `COSMOS_LIVE_MAX_SAMPLE_MB` of stored events (gzip), or
  `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` of events as received (unzipped), the sample is dropped (413, naming
  the cap); past `COSMOS_LIVE_MAX_RUN_MB` or `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB` for the run, 413 (naming the
  cap); over the project's quota, 507. An event for a sample
  not announced creates it as `running`. 400 for a body that is not gzip or a line of another shape.
- `POST /api/live-runs/{slug}/end` `{state: "finished"|"cancelled"|"error"}` → `{status, end_state}`. Sets
  `live.end_state` and `live.ended_at` once and starts the key's 24 hours; on a run that is no longer running,
  or that was ended before, it changes nothing. `end_state` is the state the run keeps (the first one sent;
  null when it was never ended).
- **Adoption**: an upload whose manifest has `live_run: <slug>` continues that run instead of making a new one,
  after the resume check: the run must exist and be openable (404), be in the upload's project (422), have been
  opened by the caller (403) and be `running` (409). It becomes `uploading` (and `created_at` the adoption
  time, so the abandoned-upload sweep times it from there: an adopted run whose upload is abandoned is removed
  after `COSMOS_STALE_UPLOAD_HOURS` like any upload, its events with it, and is not closed as partial), `live.stream` `off`, its key dies 24 hours later,
  and it goes on as any upload. The final parse deletes its live samples and events and clears
  `samples.live_state`. Adoption works with `COSMOS_LIVE_RUNS` off too.
- `GET /api/samples/{id}/branches/{key}/messages` takes `after=<seq>`: only messages whose `seq` is greater.
- `RunSummary` gains `live` (`runs.live` as above, null for a run that never streamed) and `partial`. Its
  `live.stream` is `stalled` for a `running` run quiet for `COSMOS_LIVE_STALL_MINUTES` (no batch, sample or
  end) as soon as it is, whether or not the hourly sweep has stored it yet (`live_runs.stream_now`);
  `SampleSummary` gains `live_state`. `RunStatus` includes `running` (the `status` filter of `GET /api/runs`
  too). Project settings gain `live: {visible_to_agents: false}`.

### Visibility (spec 20, rule R15)

A run is live until ready while it is `running`, or has `live` set and is not `ready` yet. Members see it as
any run. Agent tokens, hosted agents and every MCP caller (an API token on `/mcp` too) do not, unless the
project's `live.visible_to_agents` is on: the run is left out of lists, search, interventions and highlights,
and its routes answer 404; the counts they get leave it out too (a project's `runs` and `last_run_at`, the tag
vocabulary's `tagged` and highlight counts, a study's runs and `experiment_count`; `bytes` stays the project's
usage). A share link never opens it, whatever the setting (spec 20 is stricter than spec 21
here). An agent mentioned in a thread of such a run is not told: the mention stays `pending`, out of
the inbox and unpushed (no webhook, no hosted reply), until the run is ready (parsed, or closed as partial).
The same holds for an ask (spec 15) about such a run, about a sample, branch, message or range of it, or
about a block of its documents (a report file of the run, a page on it): its
comments carry no run, so the hold reads the ask's context (`mentions.ask_run`), and the asker sees the agent
as pending until the run is ready. Mentions that wait do not use up the inbox's limit: `GET /api/agent/inbox`,
`/api/agent/events` and the MCP inbox tool read on past them.

What the redesign added follows the same rule. A hidden run's reports are not found (`GET
/api/runs/{slug}/reports*`, frames, the MCP `list_reports` and `get_report`: 404 or "not found", never an
empty shelf), a page on it is not found for an app (`GET /api/pages/{id}`, MCP `update_page`), a block
thread in its documents is not reached, and a document on another run resolves no `run`, `sample` or
`message` ref to it (the ref is left out, as for a run that does not exist). Home (`GET
/api/projects/{slug}/home`) is for members and puts runs that are live until ready first.

### Quota

A live run's stored events count toward its project's usage while they exist (`usage_bytes` adds
`octet_length(run_events.data)`). The upload that adopts a live run does not pay for that run's own events:
its quota checks, where the upload is created and where each blob is stored, leave them out, as its files
replace them and its final parse deletes them. Any other upload pays for every live run's events, and so does
an adopting upload for the events of other live runs.

### Worker

The hourly sweep also runs `live_runs.sweep`: a `running` run with no batch, sample or end for
`COSMOS_LIVE_STALL_MINUTES` gets `live.stream` `stalled` stored (the API shows it stalled from that moment,
not from the sweep: "HTTP API"); one quiet for `COSMOS_LIVE_KEEP_DAYS` more is closed:
`ready`, `partial`, a health notice (`refresh_run_health` raises a partial run's level to at least `notice`,
whatever the rules weigh; it is not a parse warning, so `summary.warnings` and `warning_count` stay the
provisional parse's; a run closed before this change keeps the warning it was given), key expiry, and its events deleted unless the run is pinned (then when it is
unpinned). An adopted run whose parse failed keeps its events for `COSMOS_LIVE_KEEP_DAYS` after its last
activity (a reindex can still use them), then the sweep deletes them; a parse that finds a secret deletes them at
once with the run's samples. Runs another request holds are skipped until the next pass. Each run is changed
in a savepoint of its own: one that raises is rolled back alone, logged by its exception's type, and tried
again at the next pass, and the other runs go on. Each hourly sweep (abandoned uploads, live runs, passkey
challenges) runs guarded too: one that raises is rolled back and logged by its exception's type only (never
its message, which for a database error holds a sender's data), and the sweeps after it and the jobs still run.

### Configuration

`COSMOS_LIVE_RUNS` (default false: spec 20, R16), `COSMOS_LIVE_MAX_SAMPLE_MB` (64), `COSMOS_LIVE_MAX_RUN_MB`
(1024), `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` (256), `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB` (4096),
`COSMOS_LIVE_STALL_MINUTES` (30), `COSMOS_LIVE_KEEP_DAYS` (7), `COSMOS_LIVE_PARSE_SECONDS` (3, read by 21-B)
and `COSMOS_LIVE_RATE_PER_MINUTE` (120). The scanner recognises run keys (`cosk_`).

### Fixtures and checks

`tests/test_live_runs_redesign.py`: asks about a live run held and released, the inbox's limit, an ask moved
into a message thread of a live sample, reports, pages and refs for apps, Home's order.
`tests/test_live_runs.py`: opening, the key and its rate limit, samples, events (idempotence, caps, the scan,
the quota), end, adoption and its refusals, `after`, R15 for members, apps, hosted agents, the toggle and share
links, the sweep (pinned runs too) and the migration's round trip. `tests/test_steering_rules.py`: one test for each rule
of spec 20 this package implements (R9, R10, R13, R15, R16). `smoke_stack.py` opens a live run, sends a
sample, a batch and the end, and checks the key's refusals. The web mock exports a `liveRun` fixture.

### Deploy

`0036_live_runs` runs on start; no reindex. The proxy in front of cosmos must pass request bodies of 4 MB to
`/api/live-runs/*/events` and 16 MB to `/api/live-runs/*/samples`; the server's own body limit
(`COSMOS_MAX_REQUEST_MB`, `cosmos.api.body_limit`) leaves the events to their route's 4 MB and gives the samples
16 MB. The new variables have defaults; live runs stay off until `COSMOS_LIVE_RUNS=true` is set.

### The Inspect plugin and the CLI (21-C)

The sender of spec 21 §2: `cosmos.inspect_plugin`, an Inspect hook in the `inspect` extra, registered under
the `inspect_ai` entry point group (`cosmos = "cosmos.inspect_plugin"`), and the `cosmos live` commands. It
imports Inspect, `httpx` and the CLI's modules, never a server module; inspect-ai 0.3.263 to 0.3.286.

**Switch (R16).** `enabled()` is true with `COSMOS_STREAM=1`, a URL and a token (`COSMOS_URL` and
`COSMOS_TOKEN`, else `cosmos login`'s config, as the CLI finds them), or in a process that joins a live run
(`COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` set, and a URL). Otherwise Inspect never calls it, nothing is sent and
the module imports nothing beyond itself (`cosmos.inspect_plugin`; its `live` and `sender` modules load on
first use).

**One live run per invocation.** A process that finds `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` joins that run and
never ends it. Otherwise the first `on_task_start` opens one (`POST /api/live-runs`): the manifest is built as
`cosmos upload` builds one for a folder without `manifest.json` (`COSMOS_LIVE_ROOT`'s `manifest.json` when that
is set and has one; git in the working directory; `uploaded_with: "inspect"`; the project as the CLI resolves
it), `client: {inspect, plugin}` and `samples_total` (the task's sample ids times its epochs, for a run of one
task). It prints `cosmos: live at <url>` on stderr, puts both variables into `os.environ` for the processes the
eval starts, and ends the run (`finished`; `error` when the run raised or a log's status is `error`;
`cancelled` on an interrupt or a cancellation, or a log's status `cancelled`) at `on_run_end` (at `on_eval_set_end` inside `eval_set()`), or as `error` at exit when neither
came; then it takes the variables out again, so the next `eval()` of the process opens its own. A child forked
from the process (`os.register_at_fork`) forgets the parent's stream: it never sends for it or ends it, and an
eval it runs joins through the variables. A run that
cannot be opened (cosmos down, slower than 10 seconds, refused) is one warning line and no stream.

**What is sent.** `on_sample_start` announces the sample (`running`) with its log's header (`eval`: the
`EvalSpec` from `on_task_start` as JSON, `exclude_none`) with the first sample of each log, left out over 64 KB
or when it matches a secret pattern. A sample's name is `[eval_path, sample_id, epoch]`: `eval_path` is the log's
path under `COSMOS_LIVE_ROOT` (as written, else with symlinks resolved on both sides, as Inspect resolves a
relative log dir), else its file name; the log's location comes from Inspect's active sample
(`inspect_ai.log._samples.sample_active().log_location`, set in the sample hooks; a private module, guarded),
else `<task>_<eval_id>.eval` with one warning. Each event: `model_dump_json(exclude_none=True)`, packed with
`livewire.pack` (the sample's own digest set), scanned with `scan.scan_text` (a hit ends that sample's stream,
announces it `dropped` and prints one line naming the pattern, never the match: R9), given the sample's next
`seq` from 1 and put on the queue. Two departures from the hook's own stream, so that the stream holds exactly
the log's events: the events a sample records before Inspect starts handing them to hooks (its `init` span and
`sample_init`) are read from its transcript at `on_sample_start`; and an event the hook is handed twice with
the same uuid and the same JSON (Inspect 0.3.263 to 0.3.286 hand each model event over twice) is sent once.
An event that changed under the same uuid is sent again with a new `seq`: the later one is the event. On the
wire a tool event follows the `span_end` of its own span (the hook sees it when it completes, the log keeps it
where it began). `on_sample_end` sends `done` or `error` (with the error's message when it is not secret-like).
A sample tried again (`retry_on_error`; `on_sample_attempt_start` with `attempt` 2 or more) keeps its uuid and
its log holds only the last try, which the stream cannot become (the server keeps every `seq` it got): its
stream is dropped (announced `dropped`, one warning line) and the upload carries it.

**The sender.** A daemon thread with a blocking `httpx.Client` (not an asyncio task: Inspect may run several
event loops over a process's life, and ma-auto-evals runs one condition per process), fed by a bounded queue
(10,000 events or 64 MB; past it that sample's stream is dropped with one warning). Every 2 seconds or 500
events it posts the samples that started, then the events as gzip NDJSON (split so that no body passes 4 MB
gzip, 10,000 lines or 64 MB unzipped; a single event that cannot fit ends its sample's stream), then the samples
that ended. One `…/samples` call a batch: the samples that ended in a batch with events go in the next batch's
call, after their events, with that batch's starts (in a batch without events, and at the run's end, at once).
Requests are paced by a token bucket of 10 refilled at 90 a minute, so a run key never passes the server's
default 120 in any minute (`COSMOS_LIVE_RATE_PER_MINUTE`; processes that join one run share its key and are not
paced together, and a 429 then waits for its `Retry-After`). A request has 10 seconds and 3 tries (backoff 1 s, 2 s; a 429 waits for its `Retry-After`, at most
60 s), then the stream of every sample in it is dropped with one warning line. A server that is away (the
connection refused or closed, a connect timeout, or 502, 503 or 504 from its proxy: a restart, a deploy) is an
outage, not a failure: the request is tried again (backoff 1, 2, 4, 8, then every 10 s) for up to 5 minutes from
the first failure (`sender.OUTAGE_SECONDS`), with no warning, while the batches after it wait in the queue; so
nothing is lost, sent twice or out of order (the server ignores a `seq` it holds), and the samples that start
meanwhile are announced when it is back. Past 5 minutes the streams of the samples in that request are dropped
with one warning line, and each request after it has one try until the server answers again. What waits is
the queue's bound plus the one batch being sent. 409 that says the run is not
running (or that live runs are off), 401 and 403 end the run's stream; 413 and 422 for one sample end its
stream (for a body of several samples, each sample's events are sent again on their own first); 507 (the
project over its storage quota; the status decides, not the detail's wording) ends the run's stream with one
warning line that says so and that the upload at the end will be refused too unless space is freed; nothing of
those is retried. A 413 for the run's cap and a 507 leave the run running on the server, so its opener still
ends it at the run's end, as `error` whatever the eval's own outcome (the stream did not reach the end; `end`
has no state for a cut stream), which starts its key's 24 hours; after a 401, 403 or 409 nothing more is sent. Hooks never wait for the network: a sample's end and a task's end only queue (the state goes
with the next batch). The one wait is at the run's end (`on_run_end`, `on_eval_set_end`, or exit): the last
flush and `POST …/end` together take at most 10 seconds, in a worker thread, and every request and backoff of
the sender gives up at that deadline; so a stuck or failing server costs the eval those 10 seconds once, never
anything per sample. Every hook body is wrapped, so the eval never sees a failure of the stream. The run key lives in the sender and the environment only: never printed,
logged, put in an exception message or a repr: a network error is named by its class only, and a
`COSMOS_RUN_KEY` that does not match `[A-Za-z0-9_-]+`, or a `COSMOS_LIVE_RUN` that is not a slug, switches the
stream off with one warning line that does not quote it.

**A slug** has its own shape, the one the server's `new_slug` gives a live run: 8 lower-case letters and
digits (`cosmos.scan.LIVE_SLUG`). A key or token never has it (they hold `_`), so the two variables swapped,
or a key given as `--live-run`, are caught before the value is printed or put in a URL path. Wherever a slug
is read (`COSMOS_LIVE_RUN` in the plugin, `cosmos live end`, `cosmos upload` and `cosmos doctor`;
`--live-run`; `manifest.json`'s `live_run`), a value that is not one is refused without quoting it: `<where>
is not a live run's slug`, and, when it starts with `cos_`, `cosk_`, `coa_` or `cosa_` or `cosmos.scan` flags
it, `(it looks like a key: check that <where> and COSMOS_RUN_KEY are not swapped)`.

**CLI.**

- `cosmos live open --manifest PATH [--samples-total N] [--url] [--token] [--project]`: reads `PATH` (a JSON
  object), resolves the project as `cosmos upload` does, scans it (refused on a hit, nothing sent), opens the
  run with `client: {inspect, plugin}` and prints exactly two lines on stdout, `export COSMOS_LIVE_RUN=<slug>`
  and `export COSMOS_RUN_KEY=<key>` (unquoted: a slug, and a key that matches `[A-Za-z0-9_-]+`), and `cosmos:
  live at <url>` on stderr. Any failure: `error: ...` on stderr, nothing on stdout, exit 1. The only place a
  run key is printed.
- `cosmos live end [--state finished|cancelled|error] [--url]` (default `finished`): `POST
  /api/live-runs/{COSMOS_LIVE_RUN}/end` with `COSMOS_RUN_KEY`; prints `run <slug> ended (<state>); it is
  running until its files are uploaded` when the answered status is `running`, `run <slug> had already ended
  (<kept>), so it was left as it is; it is running until its files are uploaded` when the run kept the state
  of an earlier end, else `run <slug> is already
  <status>, so it was left as it is` (an upload adopted it, or the sweep closed it). Exit 1 without both
  variables, when `COSMOS_LIVE_RUN` is not a slug, or when the key does not match `[A-Za-z0-9_-]+` (neither is
  shown, and nothing is sent). A refusal names the run key, not the API token: 401 `(COSMOS_RUN_KEY is unknown
  or has expired: a key works until 24 hours after its run ends)`, 403 `(COSMOS_RUN_KEY belongs to another
  run, or whoever opened the run can no longer upload to its project)`. A network error is named by its class
  only, here and in `live open` (httpx quotes a bad header value, which holds the key or the token, in its
  message).
- `cosmos upload ... [--live-run SLUG]`: `manifest.live_run` is the folder's `manifest.json`'s when it has one,
  else `--live-run`, else `COSMOS_LIVE_RUN` (stderr says `continuing live run <slug>`); a value that is not a
  slug is refused (above), the manifest's too.
- `cosmos doctor`: the `plugin` and `stream` lines ("v2: Distribution"); `fail stream` when `COSMOS_LIVE_RUN`
  is not a slug.

**Client variables.** `COSMOS_STREAM` (`1` switches streaming on), `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` (set
by the opener for the processes that join), `COSMOS_LIVE_ROOT` (the run folder that will be uploaded; set by an
opener that knows it), with `COSMOS_URL`, `COSMOS_TOKEN` and `COSMOS_CONFIG` as for `cosmos upload`.

**Checks.** `tests/test_inspect_plugin.py`: real `inspect_ai.eval()` runs of a scripted `mockllm` task (two
samples, two epochs, two tool calls and three model calls each) against a fake server and against the app
under uvicorn (`conftest.cosmos_server`): the stored events of each sample, unpacked in `seq` order, are the
finished log's events but for `call`; the header is stored; `cosmos upload` of the folder adopts the run; a
child process joins the run its parent opened; a joining process neither opens nor ends; a secret drops only
its sample; cosmos down, slow or answering 500 or 409 leaves the eval's result as it is with one warning; a server
away for longer than three tries (connection refused or cut, 502, 503, 504) loses no sample and no event, and one
away past the outage window drops only the samples of that request; a 4xx is not retried; the
queue bound; the batch split; nothing sent and nothing more imported while off; the run key in no output and no
log record. `tests/test_live_cli.py`: `cosmos live open` and `end`, the upload's `live_run`, the doctor lines,
`cosmos live` with the server's modules and inspect_ai blocked, and the runner's flow end to end (open, a
process that joins, end, the upload that adopts).

## v2: Live runs, the provisional parse

[Spec 21](specs/21-live-runs.md) §5.1, §5.2 and §5.4, work package 21-B: a live sample's rows appear while it
runs, parsed from the events received so far, and the final upload replaces them on the same sample rows.

### The job

- Job kind `live_parse`, one per run (`jobs.run_id`; no migration): `cosmos.live_runs.queue_parse` queues it
  when a batch of events is stored (`batch_stored`), when a sample with events is announced `done` or `error`,
  and when the run ends (`POST …/end`). A `live_parse` job of the run that is still queued takes the change in:
  it is locked (`FOR UPDATE`) until the request commits and the worker claims with `SKIP LOCKED`, so it cannot
  start before the change is visible. Otherwise a new job is queued, due `COSMOS_LIVE_PARSE_SECONDS` after
  the last `live_parse` job of the run started (at once when none did). So no sample is parsed more often than
  that, and events that land while a parse runs are always followed by another parse: the tail is never left
  unparsed.
- The worker claims `live_parse` jobs with the parse and GitHub jobs (`cosmos.live_parse`). The job parses each
  live sample of the run that changed: `last_seq > parsed_seq`. `parsed_seq` is the mark below which the last
  parse saw every event: a batch stored below it (a retried request that arrives late) lowers it below that
  batch, and a sample announced `done`/`error` lowers it below `last_seq` (its last parse reads its scores and
  output), in SQL on the row as it is now (`live_runs.parse_again`). A sample with nothing new is not read (a
  parse reads the whole sample again), and a parse that raised counts as parsed (its warning says so), so the
  same events are not parsed again until something changes. When more arrived during the job, it queues the next one.
- One job's work is bounded. It reads the changed samples that are due, least recently parsed first
  (`live_parse.due`), and stops once it has read `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` of events in all (by
  `unzipped_bytes`; the first sample is always read, and the endpoint keeps every sample under that cap); the
  rest are left for the next job, which it queues. A sample parsed before waits `COSMOS_LIVE_PARSE_SECONDS`
  more for every 16 MB it holds unzipped (`live_parse.PARSE_STEP_BYTES`; a smaller one waits for nothing more)
  since its last parse (`parsed_at`), so a large sample that keeps growing is read about as many bytes a
  second as a small one, not whole every few seconds; while it waits, the job is queued again and reads
  nothing. A finished job deletes the
  run's older finished `live_parse` jobs; the final parse (`forget_events`) deletes the rest.
- A run whose final parse has started (`parsing`, `ready`, `failed`), or that was deleted, is left alone: the
  provisional rows are loaded only while the run is `running`, `uploading` or `queued`, checked under the
  run's row lock. A failed job is recorded on the job, never on the run, by the error's type alone (a
  database error's message holds the sender's values). Each sample is loaded under its own savepoint: one
  whose rows the database refuses gets a warning naming the error's type, counts as parsed, and the job goes
  on to the run's other samples.

### One sample (`cosmos.ingest.live`, pure)

1. The sample's `run_events` in `seq` order, each `livewire.unpack`ed and validated with Inspect's event type
   (`inspect_ai.event.Event`). A line that is not JSON, an event that refers to a value its stream never held
   (`Unresolved`) and one that does not validate are skipped, each with a warning naming the event's `seq` and
   kind (and for a validation error the field and the reason, never the value). An event with the uuid of an
   earlier one (Inspect sends a pending model call again when it completes) replaces it in place.
2. An `EvalSample`: `events` as above; `id`, `input`, `target`, `choices` from the `sample_init` event (a
   warning while there is none); `metadata` from its task state; `messages` from whichever is newer, the task
   state (the `sample_init` state with each `state` event's changes applied) or the newest completed model
   call of the default conversation (no `agent`, `orbit_audit…` or `scorer…` span around it, no model
   `role`): its input plus its output; `store` from the `sample_init` state's store with each `store` event's
   changes applied in order, each as far as it goes (an `add` already there is skipped: an outer span's store
   event repeats an inner one's); `model_usage` summed over the completed model calls. Once the sample is
   announced `done` or `error`: `scores` (each scorer's last final `score` event), `output` (the task
   state's), `error` (the last `error` event) and `limit` (the last `sample_limit` event); before that they
   are empty.
3. The header is the log's `live_evals.header` (Inspect's `EvalSpec`); without one, or one that does not
   validate, a warning and the smallest header that works: the live sample's `task` and the model of its
   first model call (`unknown` for either when there is none).
4. Scenario and condition: `cosmos.ingest.parse.sample_names(eval_path, header, results=…)`, the rule the
   parse of the run folder uses, with `results` true when the run's manifest lists `scenarios` (as
   ma-auto-evals' `experiments.run` writes it: its results JSON comes with the upload). A log named by its
   task and model takes the names `keep_evals_apart` gives it across the run's logs, as the final parse does
   (`cosmos.ingest.live.renamed_logs`, over the naming fields of the headers in `live_evals` and, only for
   evals of one task and model with other `task_id`s, the keys of their live samples), so `openai/gpt-4o` and
   `azure/gpt-4o` are two conditions while live too. Each job computes them once for the run (two queries
   whatever its number of logs) and keeps them in the provisional summary (`live_names`); the live samples
   of a log whose names changed since are parsed again (`live_runs.parse_logs_again`), and with them only
   the live samples that hold no row or are shown under their log's path (`load_sample` below), whose place
   may have changed with those names.
5. `parse_sample(…, provisional=True)` with the adapters as they are. `ParsedSample.provisional` and
   `SampleContext.provisional` are true. orbit_audit shows the posts of the branch that is still running from
   the store (its `finished` record has not arrived); its `end_messages` stay empty until then. A sample
   without branch records has `status` null (shown as running) and no `output` on its `branch-0` until it
   ends. Per-agent values are indexed as at the final parse.

Left out until the final parse, because they need the end of the sample or the whole run: the timelines
Inspect saves on a finished sample (orbit_audit's `auditor`), the solver (the log's plan, which its header
does not hold), the results row (and so the seat when neither
the manifest's `seats` nor a seat turn names it), the run's factors and study link, and health. With every
event of a sample, its provisional messages, branches, interventions and agents equal the final parse's
(`tests/test_live_parse.py`).

### Loading (`cosmos.ingest.load.load_sample`)

Beside `load_run`, sharing its row builders: replaces that one sample's branches, messages, interventions and
auditor turns, keeping its `samples` row of the same `(scenario, condition, epoch, sample_id)`. A sample whose
names changed (its log's header came, or another log's header changed the names across the run) keeps the
row it had, renamed, when no row has its new names yet, so threads on it stay; else the row it had is deleted
at the end of the job unless another live sample of the job took it under its names. Two live samples never
share a row (`live_samples.sample_fk`): when the row of a sample's names is held by another live sample whose
next parse names it otherwise, that row is renamed to those names first and goes with it. Otherwise, when
both logs' headers are known, the two are one sample to the final parse too (a retry of one eval keeps its
`task_id`), which keeps the later file's: so does this one, on the same row, with the final parse's warning
(`<kept>: duplicate sample … (also in <other>); keeping this one`), in whichever order the two arrive, and
the earlier log's sample is not loaded (its `live_samples.sample_fk` is null). While a header is still
missing, nothing says whether they are one sample: the second takes its log's path into its condition
(`<condition> (<eval_path>)`) with a warning, until the header comes. It sets `samples.live_state`
(`running`, `done`, `error`; a `dropped` sample stays `running`), `live_samples.sample_fk` and `parsed_seq`
(the highest `seq` read, unless a batch below it, the sample's end or its log's header landed while it
parsed: then the mark stays where those put it, and the next job parses it again). The run's `summary` becomes provisional (`provisional: true`): its samples'
scenarios, conditions, intervention counts and adapters so far, its `layout` by the rule of the final parse
applied to the logs that have a sample so far (`mae`, `single` or `inspect`, so the run page and the commands
to run it again are the finished run's), and each live sample's parse warnings (at most 50 each); the final
parse replaces it. Then `announce(db, "sample_live", run=…, sample=…, data={sample,
live_state, message_seq, branches, interventions})`: ids and counts only.

The final parse (`load_run`) keeps the same rows, so threads, tags and highlights on a provisional sample stay
on it, and `forget_events` clears `live_state`.

### Reading a live run

- The run and sample routes show provisional samples with `live_state`; `GET …/messages?after=` serves the
  messages added since. The search index is the message rows, so a provisional sample's messages are found
  while it runs (and found again after each parse, under the same sample). Results read the provisional rows
  (a sample's scores once it ends). Health is computed at the final parse only (a provisional sample's
  `health` is empty, and so is the run's while it is live). A live run joins its study at the final parse.
  A store value (`GET /api/samples/{id}/store`) is read from the uploaded log: 404 until it is there.
  Reproduce (`GET /api/runs/{slug}/reproduce`, `GET /api/samples/{id}/reproduce`) reads a log that is not
  uploaded yet from the header its sender sent (`live_evals`), so a live run's and a live sample's lines are
  the ones its finished run gives.
- R15 holds for provisional samples as for their run: agent tokens, hosted agents, MCP callers and share links
  get 404 for the sample, its messages, events and timelines, and no search hits, unless the project's
  `live.visible_to_agents` is on (share links: never).
- **Anchors** (spec 21 §5.4): `POST /api/comments` on a `message` or `range` target, `POST
  /api/asks/{id}/move` into one, `POST /api/tags` on a
  `message` and `POST /api/highlights` (and the MCP tools that do the same) answer 409 ("… opens when its
  run's files are uploaded; comment on the sample for now") while the sample's `live_state` is set and its run is not
  `ready`; `POST /api/runs/{slug}/annotations` reports a comment or tag record on a message of such a sample
  as a problem with the same reason. Threads on the run, the sample and a branch work from the first event. A run closed as partial
  (`ready`) opens them: its rows are no longer rebuilt.

### Cost

A parse reads and parses the whole sample. Measured in the test suite (`test_a_parse_of_a_few_thousand_events`):
2,401 events (600 model calls whose conversation grows to 1,200 messages of ~400 characters) are read from
the database, parsed and loaded in about 1 s. A model call's input messages are validated once per message,
not once per call. Each parse holds the run's row lock only while it loads.

## v2: Live runs, the pages

[Spec 21](specs/21-live-runs.md) §1 and §7, work package 21-D, a first version: the run page, the runs list,
Home and the sample page read `live`, `partial` and `live_state` (no new endpoint or field). The state and the
words are `web/src/lib/liveRun.ts` (pure, tested in `liveRun.test.ts`): a `running` run is running, stalled
(`live.stream` `stalled`) or waiting for its files (`live.ended_at` set); an `uploading`, `queued` or `parsing`
run with `live` is finishing; a run with `partial` is partial.

- **Status mark** (`RunStatusBadge` with `live`): "running" in aurora with a still dot (it does not pulse; the
  page's one live mark), "stalled" (notice), "waiting for files" (info); a partial run gets a "partial" badge
  (notice) beside its health. The runs list's status filter offers `running`.
- **Run page**: the counted header of a run that is not final (neither `ready` nor `failed`: a final run's
  `live.counts` is the last live view, not the run) and has `live.counts` reads samples done (of
  `samples_total` when known), running (in a stalled run "not heard from" instead: nothing is known to run),
  dropped (`live.counts.dropped`, streams the server dropped for a secret-scan hit or a size cap; the API gives
  no reason) when there are some, errors when there are some, and last heard (`live.last_event_at`, else
  `opened_at`); the meta line says "started" instead of "uploaded" while it is `running` and "opened" for a
  partial run, and shows no size while the run has no files. A callout says what the state means: live (results, health and the baseline come after
  the run), the run finished and waits for its files, stalled since when, or partial; with dropped streams one more line
  says their messages come with the run's files. A partial run's Needs a look has a "partial" notice row. The constellation shows
  the provisional samples as they arrive; one whose `live_state` is `running` is an aurora star captioned
  "running" while the run streams, and a dim disc captioned "not heard from" once it stalled, ended or is being
  uploaded (`liveStarStatus`; a ready run's samples, a partial run's included, are drawn without either). Until
  the run is `ready` nothing colours the stars: a finished provisional sample is a dim disc ("no health yet"),
  never a provisional score's pass or fail, and its name leaves the score out. Results, Interventions,
  Reproduce, Compare and Share wait for `ready`, as before.
- **Runs list and Home**: a `running` run's star strip is drawn from `live.counts`: finished samples as dim
  discs (no health yet), samples not heard from (a stalled run's running ones, dropped streams) as dim discs
  too, running ones in aurora, not started ones as dim rings. Home's note reads "running ·
  7 of 18" ("stalled", "7 samples" without a total) and "partial" before a partial run's level; the mock's
  Home puts live runs first, as the server does.
- **Sample page**: a provisional sample (`live_state` set, its run neither `ready` nor `failed`: a final run's
  leftover `running` sample is not running) has a callout: still running, not heard from since its run stalled
  (a `running` sample of a stalled run), its end never arrived (of a run that ended or is being uploaded),
  finished while its run runs, ended with an error, or (its run closed as partial) partial; it names what the
  sample lacks until the run's files come (scores, health, the results row; comments on single messages open
  when they are uploaded). Its outcome line shows no score and no answer, and the transcript offers no message
  comment, highlight or message tag (and the thread panel's empty state says to comment on the sample) until
  the run is `ready`. When the sample's branches hold more messages than the transcript was drawn with, it
  says how many and "Show them" draws the transcript again in place; the transcript never moves by itself. When
  the sample stops being provisional (its run's files were parsed), the page asks for the sample and its
  transcript again once, in place, and says so in one line ("This sample is final now…"). The page asks for its
  run again every minute while the sample is provisional and whenever the sample's state changes, so "Sample k
  of N" and the run's state follow.
- **Polling**: `live_runs.announce` does nothing yet, so the pages poll (`components/livePoll.ts`,
  `useLivePoll`): the run page every 5 s while `running` (60 s when stalled) and every 3 s while uploading,
  queued or parsing (60 s for a stalled upload), never for a `ready` or `failed` run; the sample page every 5 s
  while the sample is provisional (its run every 60 s); the runs list and Home every 60 s while a row is a live
  run (running or finishing its upload); neither while the tab is hidden, and both once at once when it shows again.
  The run page turns into the final run in place when its status becomes `ready`.
- **Mock**: `web/src/mock/live.ts` has a scripted run (`l7v3k9qz`) that advances on a timer from the page's
  load (7 of 18 done and 2 running; a sample every 20 s, `?mock_live=fast` every 2 s, `?mock_live=hold` never),
  then ends, is uploaded, parsed and ready; a stalled run without a known total (`l2s9t4hw`, with a
  dropped stream) and one closed as partial (`l5p8r1dm`). A provisional sample carries a score as the API's
  do; a scripted sample's final transcript adds the scorer's message, so a page left open sees it replaced. `scripts/browser_checks/contrast.cjs` audits `run-live`, `run-live-stalled`,
  `run-live-partial` and `sample-provisional` against the mock build.

Not built yet: the live stream (spec 15's `useLive` with `run_live` and `sample_live`), following the
transcript's tail and the "12 new" marker at its bottom edge, a new star's fade-in, Diff and Exposure
reading "after the sample ends", Details' elapsed time, tokens so far and whose turn it is, a count of events
(the API has none), and which sample row is a dropped stream (the API marks none; it keeps `live_state`
`running`).

## v2: Passkeys and signed requests

[Spec 26](specs/26-signed-requests.md), work package 26-A: passkeys on the server and the module every signed
request is checked with; 26-B: the trust file, `cosmos keys` and the machine's Verifier (below). The pages
(26-C) and the wiring into requests and launches (26-D) are not built yet, so the endpoints are behind
`COSMOS_PASSKEYS` (default false): off, every route below answers 404 `passkeys are turned off on this server
(COSMOS_PASSKEYS)`, before any other check. A passkey here signs requests; it is never a way to sign in.

### The signing module (`cosmos.signing`)

Standard library at import, so the plain CLI install has it; `cryptography` is imported only by the functions
that verify (the `server`, `inspect` and `runner` extras). The server, the client and the web app test against
the same vectors, `tests/fixtures/signing/vectors.json` (`scripts/make_signing_vectors.py` writes it; its
README gives the layout).

- `canonical_json(value) -> bytes`: the signed bytes of spec 26 §5.1 and §7. UTF-8 JSON, object keys sorted by
  UTF-16 code unit (what a browser's sort does), no insignificant whitespace, only the escapes JSON requires,
  every string and key NFC-normalised. Values: objects, arrays, strings, integers within ±(2**53 - 1), `true`,
  `false`, `null`. A float (also `1.0`), NaN, a non-string key, a lone surrogate, two keys equal once
  normalised, nesting over 16, a string over 16,384 characters or over 64 KB in all raise `SigningError`.
  `canonical_json(value, received=True)` is for a request as received: a string or key NFC would change
  raises too, instead of being normalised.
- `envelope(origin, target, nonce, id, kind, payload, author, created_at, expires_at)`: the dict of §5.1 with
  `v: 1`, each part checked: a lower-case http(s) origin without a path, `{"run": slug}` or `{"runner": id}`,
  a nonce of 16 bytes in base64url, a lower-case UUID, a kind `[a-z][a-z_]{0,31}`, an object payload, a
  GitHub login, times `YYYY-MM-DDTHH:MM:SSZ` (`rfc3339(datetime)` writes them).
- `fingerprint(spki_der)`: the first 80 bits of SHA-256 over the SPKI DER, Crockford base32, four groups of
  four (`K7QM-2XPA-9RTD-HW4C`); `short_fingerprint` is the first group. `parse_fingerprint(text)` reads what a
  person typed (any case, dashes and spaces optional, I and L as 1, O as 0); `same_fingerprint(a, b)` compares
  two in constant time (False when either is not a fingerprint).
- `verify_assertion(envelope_bytes, signature, public_key, *, origin, rp_id) -> bool`: §5.2 steps 3 to 5 for
  one key. ES256 over `authenticator_data || SHA-256(client_data_json)` with a strict DER signature (one
  SEQUENCE of two minimal positive INTEGERs below the group order, nothing after; low S not required);
  `clientDataJSON` with `type` `webauthn.get`, `origin` equal to `origin`, `challenge` equal to
  base64url(SHA-256(envelope bytes)) without padding, no `crossOrigin: true`, no key twice; authenticator
  data with the RP id hash of `rp_id` and the user-present and user-verified flags. The counter is ignored.
- `verify_request(request, *, origin, target, nonce, keys_for, allowed_authors, now, seen_ids, max_lifetime,
  rp_id=None) -> None | reason`: §5.2 in order, never raising on what `request` holds. `request` gives `id`,
  `kind`, `payload`, `author`, `created_at`, `expires_at` and `signature` (`credential_id`,
  `authenticator_data`, `client_data_json`, `signature`, strict base64url without padding); `origin`, `target`
  and `nonce` are the caller's own, never the request's. The reasons: `malformed` (cannot be read: a missing
  or oversized field, a float, a bad part, a payload string or key that is not already NFC, so that what is
  acted on is exactly what was signed), `key not trusted` (no trusted key for the author), `signature did
  not match` (no trusted key verifies it: an altered field, another target, nonce or origin, a key the machine
  does not trust), `not allowed` (the author is not in `allowed_authors`), `expired` (`expires_at` not after
  `now`, not after `created_at`, more than `max_lifetime` after `created_at`, or `created_at` over two minutes
  ahead of `now`), `replayed` (`id` in `seen_ids`). At most 10 keys are tried; a credential id is at most
  1,023 bytes and every other signature field 8 KB. The caller records an accepted id until it expires.
  Without `cryptography` (`can_verify()` is False) every readable request is `key not trusted` and
  `verify_assertion` gives False; neither raises. No
  error text holds key material, a signature or a value that was sent.

### Database (`0037_passkeys`)

- `user_passkeys(id, user_id → users on delete cascade, credential_id bytea unique, public_key bytea (SPKI DER),
  alg integer (-7), name text, fingerprint text, backup_eligible bool default false, created_at, last_used_at
  null, revoked_at null, declared_at null, declared_machine text null)`, index on `user_id`. Removing a key sets
  `revoked_at`: it is no longer listed or accepted by the server, and its credential id cannot be enrolled
  again. `declared_at` and `declared_machine` are the last time a machine (a live run in a project the key's
  owner belongs to) said it trusts the key, and that machine's name: informational only, never read as trust.
- `passkey_challenges(id, user_id → users on delete cascade, challenge_hash bytea unique, expires_at)`, index on
  `user_id`: the enrolment challenges handed out (their SHA-256), 5 minutes each, at most 5 open per person
  (asking for another drops the oldest), deleted when a registration names one (whether it then succeeds or
  not), and swept hourly by the worker.
- It revises `0036_live_runs`.

### HTTP API

The RP id is the host of `COSMOS_PUBLIC_URL` and the origin its scheme and host, with the port when it is not
the scheme's default (`cosmos.passkeys.public_origin`, `rp_id`). The four endpoints of one's own keys take a
signed-in browser session only (403 for any token, with the same-origin check of every cookie write, 401
without a session). The options and create endpoints are limited to 20 calls each per person an hour (429
with `Retry-After`).

- `POST /api/passkeys/options` `{}` → 200 WebAuthn creation options: `{challenge (32 random bytes, base64url),
  rp: {id, name: "cosmos"}, user: {id (an HMAC of the user's id under SECRET_KEY, base64url), name: login,
  displayName}, pubKeyCredParams: [{type: "public-key", alg: -7}], timeout: 300000, authenticatorSelection:
  {residentKey: "preferred", userVerification: "required"}, attestation: "none", excludeCredentials: [{type,
  id}] (all the person's credential ids, removed ones too)}`. 422 when the person has 10 keys.
- `POST /api/passkeys` `{name (1 to 100 characters, scanned), response}` (`response`: the browser's
  `PublicKeyCredential.toJSON()` of the registration) → 201 `Passkey`. 422 `passkey refused: <check>` names
  the check that failed, never a value: the challenge (not one this person was given, used, or expired), the
  client data (`type` `webauthn.create`, origin, `crossOrigin`), the attestation object (strict CBOR: definite
  lengths, shortest heads, no tags or floats, no key twice, nothing after; exactly `fmt: "none"`, an empty
  `attStmt` and `authData`), the authenticator data (RP id hash, user present, user verified, attested
  credential, backed up only when backup eligible, nothing after the last item; extension outputs read and
  ignored), the credential id (1 to 1,023 bytes, equal to `rawId`, not enrolled before), the key (a COSE EC2
  key with exactly `kty` 2, `alg` -7, `crv` 1 (P-256) and 32-byte `x` and `y` on the curve), or 10 keys
  already. `Passkey`: `{id, name, fingerprint, backup_eligible, created_at, last_used_at}`.
- `GET /api/passkeys` → `{items: [Passkey]}`: the caller's keys, removed ones left out.
- `DELETE /api/passkeys/{id}` → 204 (the key's owner; 404 for another's or a removed key). Machines that trust
  the key keep trusting it until `cosmos keys untrust`.
- `GET /api/users/{login}/passkeys?project=<slug>` → `{items: [{fingerprint, public_key (SPKI DER, base64url),
  alg, name, created_at}]}`: `login`'s unrevoked keys, public halves only, never credential ids. The caller is
  a member of the project: a session or a full-scope API token (403 for an upload token; 404 when the caller
  cannot open the project), or the run key of a live run in that project (404 for another project). `login`
  (any case) must be a member too: 404 `not a member of this project` otherwise, the same whether the account
  exists or not. `users.login` is unique only as spelled, so two accounts can differ in case alone
  (`cosmos.passkeys.user_by_login`): the account spelled exactly as asked wins, else the only one that matches
  without case; several and none exact is ambiguous and answers the same 404. Agent tokens, OAuth (MCP) tokens
  and share links get 401; there is no shared route.
- `POST /api/passkeys/trusted` `{fingerprints (at most 100, in any written form), machine (1 to 100
  characters, scanned)}` → 204, with a run key only (401 otherwise; 409 while `COSMOS_LIVE_RUNS` is off; 403
  once the run's opener can no longer upload). It sets `declared_at` and `declared_machine` on the unrevoked
  keys with those fingerprints whose owners are members of the run's project, and ignores every other
  fingerprint, and anything that is not one, without saying so.
- `cosmos.passkeys.check_request(db, settings, request, *, target, nonce, declared, allowed_authors, now,
  seen_ids, max_lifetime)`: the courtesy check of spec 26 §5.3 for the request and launch endpoints of 22
  and 23 (26-D wires it): `verify_request` at this server's origin against the author's unrevoked keys whose
  fingerprints the target declared (`declared`: `{login: [fingerprints]}`; the author, the user and the
  declared logins are compared without case, as GitHub's logins are; the author's account is found as for
  the route above, and an ambiguous author has no keys, so `key not trusted`). A signature that names a key of
  the author's that was not declared, or was removed, is `key not trusted`. When it passes, that key's
  `last_used_at` is set (the caller commits).

### Worker

The hourly sweep also deletes expired enrolment challenges (`passkeys.sweep_challenges`).

### Fixtures and checks

`tests/test_signing.py`: the shared vectors (and that the file is what the script writes), canonical JSON and
its refusals, the envelope's parts, fingerprints, every refusal of §5.2 one by one, strict DER, and a seeded
fuzz test that `verify_request` never raises. `tests/test_passkeys.py`: enrolment and each refusal, the
challenges, ten keys, listing and removal, the members' list for each caller type, `trusted`, the same-origin
check, nothing sensitive in responses or logs, the CBOR reader, the origin and RP id, and `check_request`.
`tests/support/webauthn_fake.py` is the software authenticator they use. `tests/test_steering_rules.py` gains
R17's server half. `smoke_stack.py` enrols a key with the fake, lists it, reads the members' list with a
session, a token and a run key, declares it trusted, removes it, and checks the refusals of each caller type;
against a server with `COSMOS_PASSKEYS` off it checks the 404 only.
The web mock answers the six endpoints.

### Trust on the machine (26-B: `cosmos.trust`, `cosmos keys`)

Client side, standard library at import (the plain CLI install has it). A user page, `docs/steering-keys.md`,
explains it in plain words.

- **The trust file**: `COSMOS_TRUST_FILE`, else `trusted_keys.json` in the directory of the CLI's `config.json`
  (the directory `COSMOS_CONFIG` names, else `$XDG_CONFIG_HOME/cosmos`, else `~/.config/cosmos`: by default
  `~/.config/cosmos/trusted_keys.json`). `{"schema": "cosmos.trust/1", "servers": {"<origin>": {"<login>":
  [{"fingerprint", "public_key", "alg", "name", "trusted_at", "note"?}]}}}`: the origin is the server URL's
  lower-case scheme and host, with the port only when it is not the default (`trust.origin_of`); the login is
  lower case; `public_key` is SPKI DER in base64url and exactly a P-256 key (91 bytes, the fixed head, a point
  on the curve; also loaded with `cryptography` when installed); `alg` -7; `name` at most 100 characters;
  `trusted_at` `YYYY-MM-DDTHH:MM:SSZ`; `note` optional, at most 500. At most 10 keys a login.
- **Reading fails closed** (`trust.load`, never raising): no file means nothing is trusted. A symbolic link, a
  file that is not regular, one owned by another user or with any group or other permission bit (POSIX), over
  1 MB, not JSON, a key twice in an object, another `schema`, a top-level key other than `schema` and
  `servers`, an origin not in `origin_of`'s form, a login not lower case, a missing, unknown or mistyped entry
  field, a key that is not P-256, the same key twice, or a stored fingerprint that is not the one computed
  from the key, each make the whole file unused: nothing is trusted and one line says why (`<path> is not
  used, so no key is trusted: <why>`). `cosmos keys` refuses to change such a file; the person fixes or
  removes it.
- **Writing**: under an exclusive lock on `trusted_keys.json.lock` beside it (`fcntl`; an exclusively created
  lock file where there is none), the file is read again, changed, and replaced atomically: a temporary file
  in the same directory created with mode 0600, fsync, rename, fsync of the directory (created 0700).
- `cosmos keys trust [LOGIN] [FINGERPRINT] [--note TEXT] [--url] [--token] [--project]`: LOGIN defaults to the
  token's own (`GET /api/whoami`); the project is `--project`, `COSMOS_PROJECT` or the config's, else the
  token's, else the only one the caller is a member of. It reads `GET /api/users/{login}/passkeys?project=`
  with LOGIN as it was typed (the server tells two accounts whose logins differ only in case apart by the
  spelling; the trust file keeps the login in lower case), ignores each item's `fingerprint`, and computes the fingerprint from `public_key` (an item that is not a
  P-256 key is left out with one warning line). With FINGERPRINT (any case, dashes and spaces optional, I and
  L as 1, O as 0; the words after LOGIN are joined, so its four groups may be typed apart unquoted) it trusts
  the one key whose computed fingerprint is that, or exits 1 with "nothing was trusted" and the computed
  fingerprints; a prefix or the short form is refused before the server is asked ("the whole fingerprint is
  needed"). Without FINGERPRINT it lists the keys and, on a terminal only, asks `Trust <fingerprint> (<name>)
  for <login>? [y/N]` for each key not trusted yet; without a terminal it exits 1 naming the command with a
  fingerprint. There is no `--yes`. Before it adds a key, it refuses (exit 1, "nothing was trusted", naming
  the keys and `cosmos keys untrust`) when a key already trusted here for that login is not among the keys
  the server listed: that key was removed on the server, or is the key of another account whose login differs
  only in case, and since trust here goes by the login in lower case a request signed with it would count as
  this account's. Names from the server are printed with control and format characters
  removed. It prints `trusted …` or `already trusted …`, then that the change applies to runs and runners
  started from now on.
- `cosmos keys list`: the file's path, then per origin and login each key's fingerprint, name, `trusted_at`
  and note. `cosmos keys untrust LOGIN [FINGERPRINT] [--url]`: removes that key (a whole fingerprint, typed as
  for `trust`) or all of LOGIN's keys for the configured server; exits 1 when nothing matched. Both exit 1 on
  a refused file.
- `cosmos doctor` adds `trust` (the path and the number of keys, `no <path>` when missing, or `fail` with the
  reason when refused) and one `keys` line per server (`<origin>: <login> <fingerprints>; …`). No key
  material, no token.
- **`trust.Verifier(origin, target, *, owner, stewards=(), max_lifetime, nonce=None, max_seen=10000)`**, for
  the plugin (spec 22) and the runner (spec 23): `origin` is the machine's `COSMOS_URL`. It reads the trust file
  once, when it is made: a key trusted later applies from the next run or runner process, one untrusted later
  still applies until this one ends. `nonce` is 16 random bytes in base64url when not given. `declared()` is
  `{login: [fingerprints]}` of the owner and the stewards with a trusted key on this origin; stewards without
  one are left out with one warning line. A refused trust file, a missing `cryptography` (`checking signed
  requests needs the cryptography package: install cosmos-evals[inspect] …`) or an owner without a trusted key
  (the line names `cosmos keys trust`) set `off` (`signed requests are off: …`), make `declared()` empty and
  refuse every request with `key not trusted`. `check(request) -> None | reason` never raises: it calls
  `signing.verify_request` with its own origin, target and nonce and this origin's keys only (every login
  trusted there verifies, so a person the run does not name is `not allowed`), allows the owner and kept
  stewards (any case), and remembers each accepted id until it expires. A valid request it has no room to
  remember (`max_seen` ids held) is refused with `too many requests`. It is only given kinds that must be
  signed; a request without a signature is `malformed`.
- Tests: `tests/test_trust.py` (the vectors through the Verifier, every refusal with fresh signatures, the file
  read once, owner and steward without a key, the cap, other origins, fuzzing; the file's refusals, modes,
  links, owners, locking across processes) and `tests/test_keys_cli.py` (against the real app with keys
  enrolled through the fake authenticator; a lying server; per-server separation; mode and atomic replace;
  doctor). `tests/test_distribution.py` runs `cosmos keys` with `cryptography` and the server blocked, and
  checks the Verifier says it needs `cryptography`.

### Deploy

`0037_passkeys` runs on start; no reindex. `COSMOS_PASSKEYS` (default false) turns the endpoints on. Browsers create passkeys only on a secure origin:
the site must be served over HTTPS on the host of `COSMOS_PUBLIC_URL` (or `http://localhost` for development),
and that URL must be the one people open, since its host is the RP id and its origin is checked.
