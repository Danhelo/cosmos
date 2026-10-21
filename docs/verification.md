# v1 end-to-end verification

What was run on 2026-10-21 to check that the parts of cosmos v1 work together, what it showed, and how to
repeat it. The numbers below are from the final run, after the review fixes (security, ingest and UX
findings; see [Review fixes](#review-fixes)). Everything ran in a Linux sandbox (4 vCPU, 15.7 GiB RAM, Docker 29.9.1, amd64) whose outbound
network goes through a TLS-intercepting egress proxy; the consequences are listed under
[Sandbox limits](#sandbox-limits).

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

- An abandoned upload stays as an `uploading` run in the runs list until an admin deletes it; `compact` does not
  clean these up.
- In the transcript's model-chat view all auditor events are listed above the chat (chat messages have no
  revision to place them at), so on the rollback sample the 3 chat messages sit below 9 event cards.
- On phones the run page's samples grid breaks long scenario names mid-word.
- The transcript has no comment panel (the API supports sample, branch and message comments; only the run page
  shows comments).
- The GitHub workflows have only been checked with actionlint, not run on GitHub.
- The reusable upload workflow still installs the CLI from `main` unless the caller sets `cosmos-ref` (it now
  warns): GitHub exposes the called workflow's own ref only as an OIDC claim (`job_workflow_sha`), which would
  need `id-token: write` from every caller. `COSMOS_TOKEN` is no longer in the install step's environment.
- Access is still granted by GitHub login name in `COSMOS_ALLOWED_LOGINS` / `COSMOS_ADMIN_LOGINS`; accounts
  are matched by id, but an allowlist by numeric id would also survive renames.
- When GitHub is unreachable, the hourly repo-access re-check lets the request through (and retries later).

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
uv run python scripts/smoke_stack.py --url http://localhost:8000

# 5: browser check (screenshots into ./screens)
NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
  node scripts/browser_check.cjs --url http://localhost:8000 --out screens

# 6
docker stats --no-stream && (cd deploy && docker compose down -v)
```
