# v1 end-to-end verification

What was run on 2026-10-21 to check that the parts of cosmos v1 work together, what it showed, and how to
repeat it. The v1 numbers are from its final run, after the review fixes (security, ingest and UX
findings; see [Review fixes](#review-fixes)). Everything ran in a Linux sandbox (4 vCPU, 15.7 GiB RAM, Docker 29.9.1, amd64) whose outbound
network goes through a TLS-intercepting egress proxy; the consequences are listed under
[Sandbox limits](#sandbox-limits). [v2 wave 1](#v2-wave-1-projects-and-inspect-ingest), [v2:
Projects](#v2-projects) and [v1.1](#v11) come first; the sections after them are the v1 run, except [Known
gaps](#known-gaps-not-fixed) and [How to repeat](#how-to-repeat), which are kept current.

## v2 wave 1: projects and Inspect ingest

Specs [01](specs/01-projects.md) and [03](specs/03-inspect-ingest.md) together, checked on 2026-10-29 after
merging both (contracts in SPEC.md, "v2: Projects" and "v2: Inspect ingest and adapters"). Same setup as
below: a throwaway Postgres 16 cluster, `cosmos migrate` (0005 then 0006), `cosmos serve` and `cosmos worker`
with `COSMOS_DEV_LOGIN=true`, mockrun and rollback uploaded with the CLI into the first project; `smoke_stack.py`
uploads the Inspect eval set and the swarm log into the same project itself.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **428 passed** (383 at the merge; the review fixes added 26, the completeness pass below 19) |
| `web`: `lint`, `test`, `build` | all pass; **109 vitest tests** (12 files); `index` 348.3 kB (107.8 kB gzip), CSS 55.9 kB (11.4 kB gzip) |
| Upload the four fixtures with `cosmos upload --project default` | all `ready`, 0 warnings: mockrun 36 samples, rollback 3, the Inspect eval set 8 (`.eval-set-id` and `README.md` skipped), the swarm log 2 |
| `scripts/smoke_stack.py` | **904 checks, 0 failed** |
| `scripts/browser_check.cjs` | **139 page loads** + click-throughs, **0 console errors, 0 failed API calls** |
| Hand checks with curl (below) | **46 passed** (in the run before the completeness pass; the scripts ran again after it) |

The last run (also on 2026-10-29, after the review fixes) uploaded all four fixtures with the CLI before the
scripts ran. By hand, with curl: a user who is only in a second project gets a 404 for the first project's
run, sample, messages (also `?kind=agent`), events, timelines, diff, store value, comments, search, project,
members and every list with `?project=` set to it, and a 404 when commenting on its sample; their unscoped
runs, interventions and search are empty. They request a project (a cross-origin cookie POST is a 403), the
site admin sees it in `pending_requests` and the queue, the requester cannot approve it (403), the site admin
approves it (201) and the requester is its admin and still cannot open the first project. With an upload token
bound to the second project, `cosmos upload` works under the default quota; after `quota_bytes: 1`,
`POST /api/uploads` and a blob `PUT` of an announced upload are 507 "project ... is over its storage quota",
`cosmos upload` fails with that message, and the admin stats show the project over its quota. The blob `PUT`
507 was not in `smoke_stack.py` before; it is now.

The screenshots of that run were looked at at 390 px and in dark mode, with full-page shots of the sample
side column. Fixed: below 1000 px the sample page's side blocks sat two to a row even when open, so a swarm
panel got 150 px (values wrapped a character per line, table columns were cut, store keys broke mid-word); an
open block now takes the whole row. The empty project's `cosmos upload ... --project <slug>` hint broke inside
`--project`; it is a command block now that wraps between words, with a copy button. Sizes no longer wrap away
from their unit, and a sample without a roster has no empty Agents block. `browser_check.cjs` gained a dark
390 config, checks for those three, and the request flow in the browser: a newcomer in no project sees the
welcome page, cannot open the first project's run, sample or page, requests a project on `/projects/new`, the
site admin approves it on `/admin/projects`, and the newcomer sees the decision on the home page and opens
the new project (at 1280 and 390).

Where the specs meet: `RunSummary` and `SampleSummary` carry `project` and the adapter fields side by side;
the store values (`GET /api/samples/{id}/store`) and agent conversations (`?kind=agent`) of another project's
sample are 404s like every other sample endpoint, and `/api/runs?adapter=|task=|model=` stays inside the
projects the caller can open (`tests/test_isolation.py`, and the second project in `smoke_stack.py`); the
smoke and browser checks find the four fixtures in one project.

A completeness pass then went through both specs' Contract and Acceptance lists and added tests where a clause
had none: on the rollback fixture, the `orbit.roster` panel, Orbit's output agent as `is_answer`, every Orbit
agent's own conversation (also through `?kind=agent&agent=`; in `l0`, where the auditor plays PM's seat, PM
has none) and the orbit_audit metrics; the stored adapter versions; `limit.used` for every limit type; the
`model_roles` and `run_id` facets; approving a request under another slug or with a quota, and approving it
after its repo was linked to another project (422, the request stays pending); `COSMOS_ACCESS_CHECK_MINUTES`
outside 1 to 1440; and the migration on a database holding the parsed mockrun and rollback fixtures with a
comment, an upload token and three users. That database goes down to 0004 and up again: 0006's downgrade
deletes only the agents' conversations, every row is in the first project after the upgrade, the roles move
both ways, and a reindex brings the conversations back. `smoke_stack.py` now checks the orbit_audit metrics
and each Orbit agent's conversation, and `browser_check.cjs` opens a v1 `/samples/<id>#msg-3` link cold. One
bug turned up: Inspect lets a model role name several models (`model_roles: {role: [config, ...]}`), and an
eval that did lost every sample to a warning (`'list' object has no attribute 'model'`). Such a role now lists
its models in `facets.model_roles` and `models.roles`.

## v2: Researcher experience (spec 08, parts 8.3, 8.7, 8.8)

Highlights, notifications and saved searches (SPEC.md "v2: Researcher experience"), checked on 2026-10-30 on
their branch with the same setup as wave 1 below (throwaway Postgres 16, `cosmos migrate` up to 0013,
`cosmos serve` and `cosmos worker` with dev login, the four fixtures uploaded with the CLI into the first
project).

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **483 passed** (55 new: highlights, notifications and email, saved searches, migration 0013) |
| `web`: `lint`, `test`, `build`, `build:mock` | all pass; 138 vitest tests (15 files); `index` 401.0 kB (123.3 kB gzip), CSS 72.0 kB (14.2 kB gzip) |
| `scripts/smoke_stack.py` | **1068 checks, 0 failed** |
| `scripts/browser_check.cjs` | **179 page loads** + click-throughs, **0 problems** |
| Extra checks outside the repository | 25 passed, 0 problems in the browser |

The extra checks covered what the scripts cannot reach over HTTP: highlights proposed through an MCP client
(`create_highlight(..., via=...)`, the call spec 04's `add_highlight` makes) stay off the board and out of the
exports, wait under "Waiting for confirmation", are confirmed over HTTP and in the browser (at 1280 light and
390 dark), and tell their author; and notification emails went through `cosmos.mail.send` and smtplib to an
in-process SMTP sink over a socketpair: a mention emailed at once with the comment's lines and its link, the
reply held for the next day's digest without its text, nothing sent twice.

The run found two bugs the unit tests and mock mode had not: saving a highlight from the transcript always
failed with a 422, because the dialog sent its display-only `place` with the body (the mock accepted it; it
now refuses unknown fields like the API), and saving a search reloaded the page without its query, because
the save form was nested in the search form. Fixed with them: the save search popover left the screen at
1280, notification places broke inside `branch-1`, and the transcript's side block opened by itself on phones
after a highlight, pushing the message down. Not reached: a real SMTP server with STARTTLS or implicit TLS
(unit tests use a fake `smtplib`), a chat webhook delivery (it refuses non-public hosts; unit tests use
`respx`), and the `h` key itself, which spec 08a's key handler sends as `cosmos:highlight` (the browser
check sends that event, with 08a's detail).

Review fixes, checked again on 2026-10-30 (same setup): `pytest` **499 passed**; web lint, 140 vitest tests,
`build` and `build:mock` pass; `smoke_stack.py` **1070 checks, 0 failed**; `browser_check.cjs` **179 page loads,
0 problems** (it now sends spec 08a's `cosmos:highlight` event with and without a selection and saves a tag
still being typed with Ctrl+Enter); the extra checks 25 passed. What changed:

- Emails: a line break in a run, scenario or branch name made the Subject header raise, which stopped the
  whole pass and rolled back what earlier users had been sent, so they got it again every minute. Subjects are
  one line now, and each user's mail is sent and marked in a transaction of their own. A membership from a
  linked GitHub repo is re-checked with the stored token (as a request does) before an email carries that
  project's news, and the email waits while it cannot be. "Mark all read" no longer marks kinds kept off the
  web (their emails still go out), and a cleared address stays cleared at the next login (`email_chosen`).
- A run failed by the stale-job check (its job killed MAX_ATTEMPTS workers) is announced like any other failed
  run. Search's `author=agent` finds a plain Inspect log's `assistant` replies. Comments on a range (spec 08a)
  and any other target shape notify instead of failing the comment.
- Highlights: on a compacted sample the messages are restored before the seqs are checked (seqs are capped at
  2^31-1), and the transcript marks the messages it shows instead of walking a highlight's range. The Markdown
  export escapes everything it did not write. The margin mark stacks one segment per tag colour, in the text
  marks' order; Ctrl/Cmd+Enter keeps a tag still being typed; the `h` listener uses spec 08a's
  `cosmos:highlight` event and, without a selection, highlights the message it names.

## v2: Projects

[`docs/specs/01-projects.md`](specs/01-projects.md), checked on 2026-10-29 (contract in SPEC.md, "v2:
Projects"). No Docker this time: a throwaway Postgres 16 cluster, `cosmos migrate`, `cosmos serve` and
`cosmos worker` on the host with `COSMOS_DEV_LOGIN=true`, the fixtures uploaded with the CLI into the first
project (`default`, made by migration 0005), then both scripts.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check src tests scripts` | clean |
| `uv run pytest -q` | **341 passed** (the isolation matrix in `tests/test_isolation.py` among them) |
| `web`: `lint`, `test`, `build` | all pass; **78 vitest tests** (10 files); `index` 324.1 kB (99.8 kB gzip), CSS 49.2 + 11.4 kB |
| `scripts/smoke_stack.py` | **705 checks, 0 failed** |
| `scripts/browser_check.cjs` | **85 page loads** + click-throughs, **0 console errors, 0 failed API calls** |

New checks. `smoke_stack.py` creates a second project and uploads the rollback fixture into it with an upload
token bound to it, as a member of that project only. A viewer of the first project and a full token bound to
the first project (a site admin's) then get a 404 for the run, its files, the sample, messages, events,
timelines, diff, its comments (by run, sample and target), the project and its members, and every list with
`?project=` set to it; pinning it, commenting on it or editing its comment is a 404 too; their runs, PRs,
commits, interventions and search hits are all the first project's; the interventions totals of the projects
add up to the site admin's. Then: a bound token cannot upload to another project (422) and an unbound upload
with several projects asks for `--project` (422); invites (someone who has signed in joins at once and loses
the project at once when removed; an invite for a new login waits); member roles and settings need a project
admin; a repo links to one project only; `quota_bytes: 1` makes the next upload a 507; a project request is
listed for its requester and the site admins, declined with a note, requested again, approved (the requester
becomes its admin) and cannot be approved twice; deleting the project hides it and its run from everyone.
`browser_check.cjs` adds an empty project `browser-check` (and leaves it, so the switcher has a choice), visits
the project list, both projects, the four settings tabs, `/projects/new`, `/admin/projects` and an unknown
project, opens the switcher at 1280 and 390 (it lists both projects, marks the current one, fits the screen,
closes when a project is picked, and switches both ways), and checks that no projects page scrolls sideways on
a phone. A link from before projects, `/?pr=22`, opens the runs of the current project.

## v1.1

Backlog items 1-4, checked the same way later on 2026-10-21 (contract in SPEC.md: "Abandoned uploads", the
message `revision` parse rule, the transcript's comment panel):

- **Abandoned uploads**: a run still `uploading` with nothing received for `COSMOS_STALE_UPLOAD_HOURS` (24) is
  soft-deleted by the worker (at start, then hourly) and by `cosmos compact`; after an idle hour it shows as
  "stalled"; re-running an interrupted `cosmos upload` resumes its run.
- **Model-chat order**: chat messages carry a revision, so auditor turns and ops sit between the chat messages
  instead of all above them.
- **Phones**: scenario, condition and run names wrap after `_`, `-` and `/`, not mid-word.
- **Transcript comments**: a panel for the sample, the branch and its messages (a sheet on phones), a comment
  button with the thread's count on each message, links back to the message (also across the two views);
  `GET /api/comments?sample=<id>`.
- **Secret-looking file names**: the name rule now needs `key`, `keys` or `apikey` as a word of its own and skips
  `.eval` and `.json` names (their contents are scanned anyway), so an Inspect log whose random id happens to
  spell "key" is no longer refused (about 1.5% of 18-log runs were). Same rule in the CLI and the server.
- **Backups**: `deploy/backup.sh` takes `BACKUP_DB_SERVICE` / `BACKUP_WEB_SERVICE` for stacks that rename the
  compose services (the helos-cloud Coolify stack uses `cosmos-db` / `cosmos-web`).

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **285 passed** in 46 s (269 at the stack run; the final review and the file-name fix below added 16) |
| `web`: `lint`, `test`, `build` | all pass; **63 vitest tests** (8 files); build 3.2 s, `index` 269.8 kB (85.8 kB gzip), CSS 34.8 + 11.4 kB |
| ma-auto-evals: `ruff check src tests experiments`, `pytest -q` | clean; **177 passed**, 1 deselected (`live`), 223 s |
| Image build, `docker compose up -d --wait` | 88 s (see below), healthy after 24 s |
| Upload both fixtures with the CLI | 1.5 s + 0.7 s; both `ready` 4.6 s after the first upload began; 36 samples, 664 messages, 40 interventions and 3, 27, 10; 0 warnings |
| `scripts/smoke_stack.py` | **544 checks, 0 failed** |
| `scripts/browser_check.cjs` | 48 route loads + click-throughs, **0 console errors, 0 failed API calls** |
| Interrupted upload: resume, stalled, `compact`, re-upload | as specified (below) |
| ma-auto-evals `experiments.run --mock` (2 samples, 14 s) uploaded with plain `cosmos upload <dir>` | PR, SHA and branch from its manifest (`argv` shows `--out .../mae-run`); `ready`; l1 chat revisions set and non-decreasing |

New checks. `smoke_stack.py`: `resumed` on every upload (the same unfinished upload again is a 200 with the same
slug and `missing`; once deleted, it starts a new run); `stalled` false on finished runs and on a restored
abandoned upload; a PUT of a stored blob after `finish` is a 204; the rollback l1 model chat's revisions are all
set and never decrease (`25, 25, 27`); `?sample=` returns the sample's, branch's and message's comments, not the
run's, and nothing of another sample (404 for an unknown one). `browser_check.cjs`: at 1280 it posts a sample,
a branch and a message comment, sees the card's count go up by one, jumps from the panel back to the message
(hash, focus, on screen) and, from the model chat, to that channel post; the model chat has an auditor event
after its first message. At 390 no header of the run page's samples grid breaks a word, the page does not
scroll sideways, and the comment sheet opens from the toolbar and from a message's button and closes again.

Interrupted upload: a copy of the rollback fixture plus six 50 MB `.html` files (300 MB). `cosmos upload` was
killed 0.5 s into sending (8 of 13 blobs stored); re-run, it printed `(resuming its unfinished upload): 5 of 13
blob(s) to send` and was killed again (9 of 13). With the run's `created_at` and its blobs' `scanned_at` moved
back 25 h, as the tests do, it was `stalled` (badge on the runs list and run page, with the resume notice);
`cosmos compact` printed `deleted 1 abandoned upload(s)` (0 on a second run), the run was a 404 for a viewer and
listed under `?deleted=true`. Running the upload again made a new run that sent **4 of 13** blobs (the two the
deleted run had received were reused) and became `ready`. An announced upload aged the same way was removed when
the worker restarted (`removed 1 abandoned upload(s), idle for 24 hours or more`).

Docker: the daemon was started by hand. `docker compose build` goes through bake, which refuses an override's
`network: host` without `--allow`, so the image was built with `docker build --network host` from a scratch
Dockerfile that only adds the proxy CA (see [Sandbox limits](#sandbox-limits)) and run by compose with
`pull_policy: never`. Idle afterwards: web 176 MiB, worker 119 MiB, db 79 MiB.

Screenshots in `/mnt/project-files/cosmos/screens-v1.1/`: the 48 route shots plus
`transcript-comments-light-1280`, `transcript-comments-sheet-light-390`, `transcript-chat-order-light-1280` and
`run(s)-stalled-light-{1280,390}`. The transcript with comments (1280 light and dark, 390 and its sheet), the
run pages at 390, the model chat on rollback l1 and the stalled run were looked at, and no code fixes were
made then. A later review found what those shots missed: on the wide transcript, scrolled to the bottom of the
page, the side column (now always at its full height) was pushed up under the top bar, hiding the
"Comments N" heading (visible in `transcript-comments-light-1280` and `transcript-chat-order-light-1280`, which
predate the fix). Its max-height now leaves room for the page's bottom padding; on the mock app at 1280x800
and 1440x900 the heading stays 21 px below the top bar at the bottom of the page. Two panel fixes from the same
review were checked there too: Cancel on a message thread with no comments puts focus back on the card's comment
button (at 1280) or on the "Messages on <branch>" heading inside the open sheet (at 390), not on `<body>`; and a
draft started on an uncommented message stays listed, with "Continue draft", after another message's thread
is opened.

## Summary

| Step | Result |
| --- | --- |
| `uv run ruff check .` / `ruff format --check .` | clean (53 files) |
| `uv run pytest -q` | **238 passed** in 50.4 s (56 s wall), offline, throwaway Postgres 16 |
| `web`: `npm ci`, `lint`, `test`, `build` | all pass; **51 vitest tests** (6 files); build 3-10 s |
| `docker compose build` + `up --wait` | image builds in 54 s, stack healthy in 21 s |
| Upload both fixtures with the CLI, worker parses | CLI 1.8 s + 0.7 s (every file content-scanned, `.eval` members included); both `ready` 4.9 s after the first upload |
| Re-upload | **0 of 37** and **0 of 7** blobs sent |
| API smoke test, every SPEC endpoint (`scripts/smoke_stack.py`) | **520 checks, 0 failed** |
| Secret scanner, server side and CLI | planted `sk-or-v1-…` refused in a JSON file and inside a compressed `.eval` member, by both; key never echoed |
| Real browser (`scripts/browser_check.cjs`), 16 routes x 3 viewports + click-throughs | **49 page loads, 0 console errors, 0 failed API calls** |
| `docker compose down -v` | done, no containers or volumes left |
| ma-auto-evals: full suite | **177 passed**, 1 deselected (`live`), 258 s; `ruff check .` clean |

## 1. Lint and Python tests

```bash
uv run ruff check . && uv run ruff format --check . && uv run pytest -q
```

238 passed, 1 warning (Starlette's deprecation notice about `httpx` in its test client): auth 39, CLI 39,
read API 38, uploads 35, parse 22, worker 18, scan 15, load 12, jobs 8, admin 6, diff 6. The DB tests run
against a throwaway Postgres 16 cluster started from `/usr/lib/postgresql/16/bin`.

## 2. Frontend

```bash
cd web && npm ci && npm run lint && npm run test && npm run build
```

| | |
| --- | --- |
| `npm ci` | 135 packages, 4 s |
| `npm run lint` (`tsc --noEmit`) | clean, 5 s |
| `npm run test` | 51 tests in 6 files, 1.2 s |
| `npm run build` | 3-10 s; `index` 258.8 kB (82.0 kB gzip), lazy `BranchesTab` 184.9 kB (60.2 kB gzip), CSS 32.7 + 11.4 kB |

`npm audit` reports 2 critical and 3 moderate advisories, all known: `tinypool` and `@vitest/mocker` come in
through vitest (dev only, not in the bundle); `react-router` 6.x has a moderate open-redirect advisory that is
fixed only in v7.

## 3. Docker Compose stack

`deploy/.env` used for the run (gitignored, deleted afterwards):

```
COMPOSE_PROJECT_NAME=cosmos
COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml   # publishes 127.0.0.1:8000
COSMOS_INSTALL_PG_CLIENT=false                             # apt mirrors unreachable here, see below
POSTGRES_PASSWORD=<openssl rand -hex 24>
COSMOS_PUBLIC_URL=http://localhost:8000
COSMOS_SECRET_KEY=<openssl rand -hex 32>
COSMOS_DEV_LOGIN=true
```

| | |
| --- | --- |
| `docker compose build` | 54 s (BuildKit's npm/uv cache mounts were warm) |
| `docker compose up -d --wait` | 21 s until `db` and `web` were healthy and `worker` running |
| Image `cosmos:local` | **712 MB** unpacked; Python 3.12.15, runs as uid 10001 |
| Migrations | applied by the entrypoint of both `web` and `worker` under an advisory lock |
| `GET /healthz` | `{"ok":true}`; `/` and unknown SPA paths serve `index.html` |

## 4. End to end through the real stack

1. `GET /auth/dev-login?login=daniel&role=admin` set the session cookie; `POST /api/tokens`
   `{"name":"e2e laptop","scope":"full"}` returned a `cos_…` token once.
2. Uploads with the CLI:

   | Command | Files | Blobs sent | CLI wall time |
   | --- | --- | --- | --- |
   | `cosmos upload tests/fixtures/mockrun --pr 22 --sha 20c9798` | 37, 2.4 MB | 37 | 1.8 s |
   | `cosmos upload tests/fixtures/rollback --pr 21 --sha 6560a1f` | 7, 122.5 KB | 7 | 0.7 s |

   The CLI now scans every file by content, `.eval` logs included (20.1 MB of decompressed zip members for
   the mockrun, 0.16 s). Both runs were uploaded from the cosmos checkout with `--sha` naming an
   ma-auto-evals commit, so the CLI no longer records cosmos's branch for them (they show "Branch –").

3. Worker (from its log):

   | Run | Parse + load | Samples | Messages | Interventions | Warnings |
   | --- | --- | --- | --- | --- | --- |
   | mockrun | 3.7 s | 36 (6 scenarios x 3 conditions x 2 epochs) | 664 | 40 | 0 |
   | rollback | 0.4 s | 3 (`release_team` l0, l1, plain) | 27 | 10 (6 applied + 1 rejected, plus 3 replayed) | 0 |

   Both runs were `ready` 4.9 s after the first upload began (the rollback job queued behind the mockrun).
4. Re-running both uploads sent **0 of 37** and **0 of 7** blobs (dedupe by sha256). Each re-upload is a new
   run by design; both duplicates were soft-deleted with `DELETE /api/runs/{slug}` (204).
5. `uv run python scripts/smoke_stack.py --url http://localhost:8000`: **520 checks passed, 0 failed.**
   It calls every endpoint in the SPEC table and checks each response against the SPEC shapes: `/healthz`,
   `/auth/login` (503 here, no OAuth app), `/auth/callback`, dev-login for three roles, `/api/me`, tokens
   (create full/upload, list without plaintext, revoke, revoked token refused), upload-scope token refused on
   read endpoints, `/api/prs`, `/api/commits` (pr, q, branch, paging), `/api/runs` with every filter, run
   detail, pin/unpin (viewer 403), `.eval` download (zip attachment) and `results.json`, sample detail,
   messages (chat/channel, offset/limit, unknown branch 404), events (replayed hidden unless asked), diff
   `branch-0`→`branch-1` on the rollback sample (common prefix, divergence, ops at/after the fork), the
   intervention audit with every filter and facet sums, search (scoped by run, empty and malformed queries),
   comments on run/sample/branch/message targets (edit own, 403 on others, admin delete), admin stats/users
   and role change, soft delete and restore, logout. The report CSP was checked on a tiny run with a
   `report.html`: `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src
   'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`.
   Checks added with the review fixes: `/api/openapi.json` is 401 without a login and 200 with one; a
   `Host: evil.example` request is 400; a cookie POST with `Origin: https://evil.example` is 403;
   `/auth/signed-out` renders; a browser (`Accept: text/html`) `/auth/login` without OAuth gets an HTML page,
   not JSON; `SampleDetail.seat == "pm"` on the rollback l1 sample; a rewritten post stays `agent:coder` and
   carries `rewrites`; JSON responses come back `Content-Encoding: gzip`; search hits carry a marked
   `headline` and `total`, and `tests` matches by stem; a zip uploaded as `x.eval` with the key inside a member
   is refused with 422 naming the member.
   Keys returned beyond the SPEC table (all listed in SPEC "v1 as built" / "Review fixes"): `op_version` and
   audit `seat` on interventions, `source_id/rewrites` on messages, `warnings/findings/deleted_at/
   reindex_error/warning_count` on RunDetail, `warning_count` on RunSummary, `run_slug/eval_file/compacted/
   seat` on samples, `warn_pct/refuse_pct` on admin stats.
6. Secret scanner: a JSON file containing a planted `sk-or-v1-0123…` key. Server side, `PUT
   /api/uploads/{slug}/blobs/{sha}` returned **422** `leak.json: contains a secret matching pattern sk-or-v1-;
   refusing upload` and `finish` then returned 409 (blob missing); the same key inside a deflated member of
   `x.eval` got 422 `… pattern sk-or-v1- (in samples/1_epoch_1.json)`. Client side, a run folder whose
   `s/c/log.eval` holds the key stopped before any request with `error: s/c/log.eval: contains something
   matching secret pattern sk-or-v1- (in samples/1_epoch_1.json); refusing to upload` (exit 1). No message
   contains the key.
7. Also checked on the first stack of the session:
   - a fresh `experiments.run --mock --scenario mfa_rumor --conditions baseline,l1 --epochs 1 --pr 22` run from
     ma-auto-evals (16 s) uploaded with plain `cosmos upload <dir>`: PR, full SHA and branch came from its
     `manifest.json` (`schema: cosmos.manifest/1`), 2 samples, `ready`;
   - `cosmos login` (config written with mode 0600; a bad token is refused with exit 1) and
     `cosmos import-drive tests/fixtures/rollback --pr 21 --sha 6560a1f` (0 blobs sent, run name
     `drive: rollback`);
   - inside the containers: `cosmos create-admin octocat`, `cosmos migrate` (idempotent), `cosmos reindex --run`
     (requeued and re-parsed by the worker; an unknown slug exits 1), `cosmos compact` (nothing to compact).

## 5. Real browser

`scripts/browser_check.cjs` drives Chromium (Playwright 1.56, browsers from `/opt/pw-browsers`) against the
stack with a dev-login cookie. It visits 16 routes at 1280x800 light, 1280x800 dark and 390x844 light
(touch): runs browser, runs filtered by PR, both run pages, transcripts (mockrun Level-0 sample, rollback
`branch-1`, rollback `branch-0`, model chat), branch tree, diff `branch-0`/`branch-1`, intervention audit
(all and `outcome=rejected`), search, tokens, admin, a 404. In light 1280 it also clicks a tree node (lands on
that branch's transcript), focuses a node and presses Enter (same), ticks two branches and presses Diff,
follows an audit row to its `#msg-<seq>` moment, follows a *replayed* rejected audit row (lands with
`replayed=1` and the rejected op card on the page), checks branch-0 shows the rewrite under coder's post and
folds quiet auditor wakes, follows the rollback card's link to `branch-1`, presses j/k, opens a sample from a
run page, opens an unknown run (a "Back to runs" link, no Retry), and signs out (lands on
`/auth/signed-out` and stays there). It fails on any console error, page error or API response >= 400.

Final result: **49 page loads, 0 problems**; slowest route load about 1.16 s, the click-through sequence 9.9 s.
The screenshots were looked at (transcripts in both themes and at 390 px, diff in dark and at 390 px, run page,
runs at 390 px, search). The 48 final screenshots are in `/mnt/project-files/cosmos/screens/`
(`<route>-<light|dark>-<1280|390>.png`); older mock-mode screenshots are in `screens/mock-mode/`.

## 6. Resource use

`docker stats` after the browser run (idle), and the cgroup peak since container start:

| Container | Idle | Peak | Limit |
| --- | --- | --- | --- |
| web | 146 MiB | 160 MiB (198 MiB on a longer-lived stack earlier in the day) | none |
| worker | 134 MiB | 135 MiB parsing the mockrun on a fresh container; 241-248 MiB during a mockrun reindex on a longer-lived stack | 1 GiB |
| db (postgres:17-alpine) | 57 MiB | 98-114 MiB | none |

After the first stack's session (12 runs including soft-deleted ones, 83 samples, 1,449 messages) the
database was 11.6 MB, the `db` volume 68.8 MB and the `blobs` volume 2.7 MB.

## Review fixes

A security, ingest and UX review of v1 produced 39 findings; 38 were fixed and one in part (the upload
workflow's CLI ref, see [Known gaps](#known-gaps-not-fixed)). Details and the contract changes are in SPEC.md
"Review fixes". In short:

- **Security**: the allowlist is enforced on every request when `ACCESS_REPO` is unset; a missing or
  undecryptable GitHub token means "log in again", not a free pass; disabling a user, losing access or the last
  logout clears the stored GitHub token; users are matched by `github_id`; `COSMOS_SECRET_KEY` is required
  outside a local dev-login instance; `TrustedHostMiddleware` (DNS rebinding) and a same-origin check on
  cookie-authenticated writes (CSRF); `/api/openapi.json` needs a login; every uploaded file is
  content-scanned (`.eval` members decompressed, size-capped by `COSMOS_MAX_LOG_MB`), including the manifest and
  blobs reused through dedup, at `finish`, in the worker and before a never-scanned blob is downloaded; the
  stale-job requeue honours the attempt cap; the upload workflow scopes `COSMOS_TOKEN` to two steps and warns
  when the CLI ref is unpinned; ma-auto-evals redacts absolute paths in the manifest `argv`.
- **Ingest**: ma-auto-evals writes the seat into results rows and the manifest, so `off_seat` works for real
  l1 runs; a rewritten post stays the sender's and carries the per-recipient `rewrites` (searchable); auditor
  tool results are labelled `auditor`; the diff fork point and ops use the lowest common ancestor; the
  tsvector document is capped so a huge message cannot fail a run; a failed reindex keeps a ready run ready;
  results rows match by log first; the CLI no longer labels another commit with the checkout's branch; the
  stored report's inline scripts run inside a `sandbox allow-scripts` CSP.
- **UX**: the transcript shows rewrites under the post ("reviewer saw this instead"), says how many replayed
  ops are hidden and why amber posts before a fork came from the parent, links parent/child branches and a
  rollback to the branch it created, resolves an op's target message to `#<seq>`, folds quiet auditor wakes,
  keeps the `#msg-` moment when toggling views, and marks the seat; replayed audit rows open with replayed ops
  shown; the run page shows parse warnings, re-parse errors, findings and manifest provenance; runs show a
  warning badge; Sign out lands on `/auth/signed-out`; search uses server headlines (stemmed matches marked)
  and says when results are truncated; transcripts fetch 2000 messages per request in parallel and draw the
  first page early, and responses are gzip-compressed; PR filters accept `#21`; the branch tree works from the
  keyboard in branch order; phones see full recipients and an icon-only copy button; the diff's "changed" is
  blue (not the auditor-as amber), "same" rows no longer drop below AA contrast, and phones get the row status
  as text; 404s offer "Back to runs" instead of Retry; the admin page fetches nothing for non-admins.

Found while verifying: the content scanner ran at about 4 MB/s (one big alternation whose leading
lookbehinds defeated the regex engine's prefix search), so uploading the mockrun took 12.6 s; each pattern
now starts with its literal and is searched separately (0.16 s for the mockrun's 20 MB).

## Problems found and fixed in the first verification pass

- **CSP blocked the SPA's inline theme script** (`index.html`), logging a console error on every page in the
  real stack. Moved it to `web/public/theme-init.js`; a test now fails if `index.html` gets an inline script.
- **Server secret refusal named the generic `sk-…` pattern** for an OpenRouter key; patterns are now checked
  most specific first, as in the CLI.
- **CLI attached the wrong commit message**: with `--sha` different from the checkout's HEAD, HEAD's commit
  message and dirty flag were stored for the other commit (visible in the PR's commit list). They are now kept
  only when the SHAs match; test added.
- **UI**: "1 scenarios", "1 runs", "1 identical messages" and similar counts are pluralised; admin showed
  "66185 months to 70%" (now "100+ years"); at 390 px the tokens table cut off the Revoke button and the branch
  table's fork column forced the table wider than the screen.
- `/api/docs` and `/redoc` (Swagger/ReDoc) were reachable without login and blank, because they load scripts
  from a CDN that the CSP blocks; they are turned off and `/api/openapi.json` stays.
- `/auth/login` without an OAuth app now says how to use dev login when it is enabled.
- Compose exposes the Dockerfile's `INSTALL_PG_CLIENT` build argument as `COSMOS_INSTALL_PG_CLIENT`.
- README links the deploy, CI and verification docs; SPEC.md lists the v1 additions to the contract.

## Sandbox limits

- `deb.debian.org` and `ghcr.io` are blocked here, so the image was built with
  `COSMOS_INSTALL_PG_CLIENT=false`. `cosmos backup` inside that image fails with `pg_dump not found on PATH`;
  the default build (with `postgresql-client`) was not built here.
- The egress proxy re-signs TLS, so the build stages need its CA. The verified builds used a scratch copy of
  `deploy/Dockerfile` that only adds `COPY --from=proxyca ca-bundle.crt …` plus `SSL_CERT_FILE` /
  `NODE_EXTRA_CA_CERTS` in the `web` and `build` stages, passed through a compose override with
  `additional_contexts: {proxyca: /root/.ccr}` and `BUILDX_BAKE_ENTITLEMENTS_FS=0`. The committed Dockerfile has
  no sandbox-specific lines.
- No arm64 build (no working QEMU here) and no real GitHub OAuth login (no OAuth app; dev login was used).

## Known gaps (not fixed)

- The GitHub workflows have only been checked with actionlint, not run on GitHub.
- The reusable upload workflow still installs the CLI from `main` unless the caller sets `cosmos-ref` (it now
  warns): GitHub exposes the called workflow's own ref only as an OIDC claim (`job_workflow_sha`), which would
  need `id-token: write` from every caller. `COSMOS_TOKEN` is no longer in the install step's environment.
- Access is still granted by GitHub login name in `COSMOS_ALLOWED_LOGINS` / `COSMOS_ADMIN_LOGINS`; accounts
  are matched by id, but an allowlist by numeric id would also survive renames.
- When GitHub is unreachable, the hourly repo-access re-check lets the request through (and retries later).
- The run page of an unfinished (or stalled) upload links every announced file, and "Open report" its first
  `.html`, before they have arrived; a file not received yet opens as a 404 `file was never uploaded`.
- Projects (v2): requesters learn of an approval or a decline only in the app (`/projects/new`, and the home
  page, which shows a new decision once even to someone it would otherwise send straight into their only
  project); the e-mail or bell notifications of specs 05 and 08 do not exist yet. Site admins get the header
  count and, if set, `COSMOS_ADMIN_WEBHOOK_URL`.
- Projects (v2): each stale access check asks GitHub about every repo linked on the server, one request per
  distinct repo, inside the user's request (one request per user at a time does it). That is fine for a few
  projects; the GitHub App of spec 02 replaces `repo_access` with installation lookups.
- Projects (v2): blobs are shared across projects by sha256, so someone who knows the exact hash of another
  project's file can confirm the server holds it and read it through a run of their own (SPEC.md "Shared
  blobs"). Full hashes are not shown anywhere.
- Projects (v2): a repo-based membership is re-checked on the user's next request after
  `COSMOS_ACCESS_CHECK_MINUTES`, so someone who stops using cosmos keeps their `repo` member row (and shows
  in the members list) until they come back; their access is still checked before anything is served.
- Projects (v2): dev-login users have no GitHub token, so a dev-login instance trusts them for repo access
  (linking a repo or requesting a project with repos skips the GitHub check). Dev login stays local only.
- Projects (v2): the files an upload announces count against its project's quota from the announce on, so an
  unfinished upload holds its share until it finishes or is removed as abandoned (`COSMOS_STALE_UPLOAD_HOURS`).
  Two uploads announced at the same moment can both pass the announce check; their blob PUTs then see the
  combined total and answer 507 if it is over.
- Inspect ingest (v2): search leaves the agents' own conversations out (they repeat what each agent was sent,
  so every post would match once per reader); an agent's conversation is found through its transcript.
- Inspect ingest (v2): this repository pins `inspect_ai` 0.3.263, while `inspect_swarm` needs 0.3.283 or
  newer. The pinned version reads the committed swarm log (written by 0.3.286), but regenerating it with
  `scripts/make_swarm_log.py` needs a separate environment, and only the weekly `compat.yml` job parses logs
  with the latest releases.
- Inspect ingest (v2): a project's `settings.grid` groups the run page grid by `scenario`, `condition`, `task`
  or `model` only; other facets (solver, tags, task args) are not grid keys, and the runs list still counts
  scenarios and conditions.
- Researcher experience (v2, spec 08 parts 8.3, 8.7, 8.8): the project chat webhook checks that its host
  resolves only to public addresses, then httpx resolves it again to connect, so a host whose DNS answer
  changes in between (DNS rebinding) could still reach an internal address once; the request is a POST of a
  run's name and link, with no redirects followed and no response read.
- Researcher experience (v2): `regression` and `feedback_status` notifications exist as kinds, preferences and
  email lines, but nothing sends them until specs 06 and 07 call `notifications.notify`; agent-proposed
  highlights show `agent-<id>` until spec 05's `agents` table gives `agent_handles` a handle; the MCP tools
  `add_highlight` and `list_highlights` are spec 04's to wire to `cosmos.highlights`.
- Researcher experience (v2): a run is announced (uploader notification, chat webhook, saved searches) once,
  when it is first ready or first fails. A reindex of a failed run that fails on a storage error, is retried
  and fails again (or whose job kills MAX_ATTEMPTS workers) announces the failure a second time.
- Researcher experience (v2): notifications are recorded on the membership cosmos knows; a repo member who
  lost the repo sees them only after the access re-check of their next request (which hides them), and gets
  their emails only after the same check with their stored token. Saved searches with `notify` keep running
  for such a member until that check removes the membership.
- Researcher experience (v2): a saved search with `notify` counts the hits in each new run, not hits that
  are new since the last check; a reindex does not check again. The digest hour is one UTC hour for everyone,
  and notifications are kept forever (nothing prunes them yet).

## How to repeat

```bash
# 1-2
uv run ruff check . && uv run ruff format --check . && uv run pytest -q
(cd web && npm ci && npm run lint && npm run test && npm run build)
(cd ../ma-auto-evals && uv run ruff check . && uv run pytest -q)

# 3: deploy/.env as above, then
cd deploy && docker compose up -d --build --wait && cd ..

# 4: token from the API, uploads, then the smoke test
curl -c /tmp/cj -s 'http://localhost:8000/auth/dev-login?login=me&role=admin' -o /dev/null
TOKEN=$(curl -b /tmp/cj -s -X POST -H 'content-type: application/json' \
  -d '{"name":"laptop","scope":"full"}' http://localhost:8000/api/tokens | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
uv run cosmos upload tests/fixtures/mockrun --pr 22 --sha 20c9798 --url http://localhost:8000 --token "$TOKEN"
uv run cosmos upload tests/fixtures/rollback --pr 21 --sha 6560a1f --url http://localhost:8000 --token "$TOKEN"
# (on a stack with more than one project, add --project default to both uploads)
# smoke_stack.py uploads the inspect and swarm fixtures into the same project when they are missing
uv run python scripts/smoke_stack.py --url http://localhost:8000

# 5: browser check (screenshots into ./screens)
NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
  node scripts/browser_check.cjs --url http://localhost:8000 --out screens

# 6
docker stats --no-stream && (cd deploy && docker compose down -v)
```
