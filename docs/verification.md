# Verification

How cosmos is checked, what the checks cover, what still has to be checked by hand against a real server,
and the known gaps. The dated logs of earlier verification runs are in the git history of this file.
Limitations a user or operator would notice are summarised in [known-limitations.md](known-limitations.md).

## How to verify

The checks CI runs, from the repository root (see [CONTRIBUTING.md](../CONTRIBUTING.md) for prerequisites):

```bash
uv sync --locked
uv run ruff check src tests scripts && uv run ruff format --check .
uv run pytest -q -n auto                          # starts a throwaway Postgres from PG_BIN by itself
(cd web && npm ci && npm run lint && npm run test && npm run build && npm run build:mock)
```

Against a running stack (the Docker quick start in the [README](../README.md), with `COSMOS_DEV_LOGIN=true`):

```bash
# a token from the API, the two fixtures, then the API smoke test (every SPEC endpoint against its shape)
curl -c cookies -s 'http://localhost:8000/auth/dev-login?login=me&role=admin' -o /dev/null
TOKEN=$(curl -b cookies -s -X POST -H 'content-type: application/json' \
  -d '{"name":"laptop","scope":"full"}' http://localhost:8000/api/tokens | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
uv run cosmos upload tests/fixtures/mockrun --pr 22 --sha 20c9798 --url http://localhost:8000 --token "$TOKEN"
uv run cosmos upload tests/fixtures/rollback --pr 21 --sha 6560a1f --url http://localhost:8000 --token "$TOKEN"
uv run python scripts/smoke_stack.py --url http://localhost:8000      # uploads the other fixtures it needs
uv run python scripts/mcp_oauth_check.py --url http://localhost:8000  # an MCP client's OAuth flow
uv run python scripts/agent_bridge_check.py --url http://localhost:8000   # `cosmos agent run`, locally
```

The browser checks need [Playwright](https://playwright.dev/) with Chromium, installed outside the
repository (for example `npm install -g playwright && npx playwright install chromium`):

```bash
# every route in both themes at 1280 and 390 px against the stack (takes about an hour)
NODE_PATH=$(npm root -g) node scripts/browser_check.cjs --url http://localhost:8000 --out screens
# each module alone against the mock build (npm run build:mock in web/ first); no server needed
for m in kit shell palette panel reading reports routes contrast print; do
  NODE_PATH=$(npm root -g) node scripts/browser_checks/$m.cjs --out "/tmp/checks/$m"
done
NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 1,2,3
# the placeholder-to-content shift of some pages, again and again, also with slow answers
NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 2 --only '^(run-results|sample-l2)$' --repeat 5 --slow
# the sweep before a release (docs/releasing.md): every page, slow answers, then staggered answers and late
# fonts, three rounds each; two to three hours each, so run the two side by side
NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 2 --slow --repeat 3
NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 2 --jitter 1 --late-fonts 1000 --repeat 3
```

The GitHub App and the first-run setup are checked against a fake GitHub (`tests/github_fake.py`):

```bash
uv run python tests/github_fake.py --port 9100 --state /tmp/fake-github &
source /tmp/fake-github/env       # COSMOS_GITHUB_*, COSMOS_OIDC_ISSUER; add COSMOS_DEV_LOGIN=true and a SECRET_KEY
uv run cosmos migrate && (uv run cosmos serve --port 8000 &) && (uv run cosmos worker &)
uv run python scripts/github_app_check.py --url http://localhost:8000 --fake http://127.0.0.1:9100
# on a fresh server, the first-run setup with the code from the server's log:
uv run python scripts/setup_check.py --url http://localhost:8000 --fake http://127.0.0.1:9100 --code "$CODE"
```

## What the checks cover

- **pytest** (`tests/`): the parser on every fixture (plain Inspect, inspect_swarm, Orbit, orbit_audit, L2), the
  loader, every API router against a real Postgres built from the migrations, the CLI (with the server's
  modules blocked, as the plain install has them), the secret scanner, OAuth and MCP, agents and the bridge
  (with fake agent CLIs), the GitHub App (with `respx` routes for GitHub), and that the migrations match the
  models.
- **vitest** (`web/src/**/*.test.ts`): the web app's pure helpers, and the style rules of
  [ui.md](ui.md) in every file.
- **CI** also builds the wheel and runs the CLI from it alone, runs `scripts/e2e_checks.sh` (the stack checks
  above against three throwaway stacks; `make e2e` locally, with `E2E_POSTGRES`), runs the kit, contrast,
  reading, routes, motion and print browser checks against the mock build, builds the image and validates the compose
  files.
- **Workflows** (`.github/workflows/lint-workflows.yml`): actionlint and zizmor on the workflows and the upload
  action, when they change. **CodeQL** (`codeql.yml`) scans the Python package and the web app.
- **Compat** (`.github/workflows/compat.yml`), weekly: the parser against the newest `inspect_ai` and
  `inspect_swarm` releases.
- **Action test** (`.github/workflows/action-test.yml`): the upload action against a throwaway server.
- **By hand**, before a release: the stack checks and browser checks above, and the manual checks below.

## Manual checks

Things only a real server, real accounts and real agent CLIs can show. Check them against a deployed server and
put the date in the last column.

### MCP clients

Check each against a deployed server whose `COSMOS_PUBLIC_URL` is the URL used below, and put the date in the
last column. For each: the consent page names the app and the redirect host, the tools are listed, a read tool
answers (for example "list the latest runs in cosmos"), the app shows on **Connected apps**, and **Revoke**
there disconnects it (the next call fails and the app asks to sign in again).

| Client | How to connect | Also check | Last checked |
| --- | --- | --- | --- |
| Claude custom connector (claude.ai or Desktop) | Settings, Connectors, Add custom connector, `{PUBLIC_URL}/mcp` | redirect host `claude.ai`; read tools run without a confirmation prompt | not yet |
| Claude Code | `claude mcp add --transport http cosmos {PUBLIC_URL}/mcp`, then `/mcp`, Authenticate | the consent page warns about the loopback redirect (any port); the `--header "Authorization: Bearer $COSMOS_TOKEN"` variant with an API token | not yet |
| ChatGPT developer mode | Settings, Apps, Advanced settings, developer mode; create a connector with OAuth | read tools run without confirmation; `post_comment` asks first and the comment shows "via ChatGPT" | not yet |
| Codex CLI (OAuth) | `[mcp_servers.cosmos] url = "{PUBLIC_URL}/mcp"` in `~/.codex/config.toml`, `codex mcp login cosmos` | loopback redirect; refresh after an hour without signing in again | not yet |
| Codex CLI (bearer) | the same with `bearer_token_env_var = "COSMOS_TOKEN"` and a full API token | a token bound to one project sees only that project | not yet |
| Cursor | `~/.cursor/mcp.json` with `{"mcpServers": {"cosmos": {"url": "{PUBLIC_URL}/mcp"}}}`, Connect in Settings, MCP | the private-use or loopback redirect it registers is accepted | not yet |

### Agent CLIs

The launchers are tested by the command lines and config files they write (`tests/test_bridge.py`), with a fake
Claude Code and a fake ACP agent; no real CLI or provider runs in CI. Check each by hand against a
deployed server, @-mentioning the agent in a thread, and put the date in the last column. For each: the
mention shows "Waking …" and tool calls as progress, the reply is posted as the agent with its model label and
`via`, the CLI got only cosmos's tools, and `cosmos agent run` printed no token.

| Runner | How | Also check | Last checked |
| --- | --- | --- | --- |
| Claude Code | `cosmos agent run --agent <h> -- claude`, Claude Code signed in | the model label comes from `system/init`; only `mcp__cosmos__*` tools: asked to read `~/.bashrc`, it says it has no tool for that | not yet |
| Codex CLI | `-- codex`, after `codex login` | the temporary `CODEX_HOME` uses the owner's `auth.json`; asked to run `cat ~/.bashrc`, it has no shell tool; the answer is the last message | config accepted by 0.174 under `--strict-config`, tools checked with `codex debug prompt-input` (no shell, no image viewer); not yet signed in |
| Gemini CLI | `-- gemini`, signed in | the installed version reads the workspace settings (or `GEMINI_CLI_SYSTEM_SETTINGS_PATH`) and `--allowed-mcp-server-names`; asked to read `~/.bashrc`, it has no file or shell tool | tool list checked on 0.72 against a local stand-in for the model API (only `mcp_cosmos_*`); not yet signed in |
| An ACP agent (Claude Code's ACP adapter, Gemini CLI, Goose, OpenCode) | `--acp -- <command>` | it announces `mcpCapabilities.http`; read, edit and execute permissions are refused, and it does not read files without asking; its permission requests for cosmos's tools name them (title or call id) and are allowed | not yet |
| Hosted, Anthropic | a hosted agent with an Anthropic key | the tool loop, the model label, today's tokens on the Agents tab | not yet |
| Hosted, OpenAI and OpenRouter | the same with those keys | `max_completion_tokens` (OpenAI) and `max_tokens` (OpenRouter) accepted | not yet |
| Webhook | an `external` agent with a webhook URL | the receiver verifies `X-Cosmos-Signature` with the secret shown once | not yet |

Spec 15 adds the header `X-Cosmos-Mention: <mention id>` to the cosmos MCP server in each CLI's config, so
cosmos records the agent's reads as steps of the mention it answers. Whether a CLI sends a configured header
depends on its version; without it, cosmos still records the calls when the agent has exactly one open mention
(the bridge answers one at a time unless `--concurrency` is raised). Check by hand that the mention's trace
lists the reads ("Get a run", "Read messages") and put the date in the last column.

| CLI | Where the bridge writes the header | Last checked |
| --- | --- | --- |
| Claude Code | `headers` beside `Authorization` in the `mcpServers` config (`--mcp-config`) | not yet |
| Codex CLI | `http_headers = { "X-Cosmos-Mention" = "<id>" }` in `[mcp_servers.cosmos]` of the temporary `config.toml` | not yet |
| Gemini CLI | `headers` of the `cosmos` server in its settings (workspace and system) | not yet |
| ACP agents | `session/new` `mcpServers[].headers` | the tests' fake ACP agent receives it (`agent_bridge_check.py`, 2026-11-12); real agents not yet |
| `--exec` | none: the command gets `COSMOS_MCP_URL` and the mention's `id` on stdin, and sends the header itself | `agent_bridge_check.py`, 2026-11-12 |

## Known gaps

- CI, the upload action's test and the weekly compatibility job run on GitHub; the release workflow and the
  reusable upload workflow (`upload.yml`) have not run there yet. Their YAML parses and is checked by tests,
  and the action's two scripts ran locally against a real stack. PyPI trusted publishing for `cosmos-evals`
  has to be configured before the first release.
- The S3 blob store is tested against a fake client, not a real bucket: the disk store is the one exercised
  end to end.
- The compose first run was checked on amd64 only; the multi-arch image `release.yml` builds has not been
  built yet.
- L2 claims (v2, spec 12 step 12.2): cosmos's recount reads which `probe` answer counts as adopting from the
  experiment runs' `study.probes` (ma-auto-evals' export). Only audits exported before that field fall back to
  L2's own transcript wording ("answering NOT_REQUIRED counts as adopting", as the brief and `describe` write
  it); such a study whose transcript does not say it gets "no recount" for its probe claims. Claims read with
  the `counts` scorer (cosmos has no per-agent counts) or up to a round (cosmos counts whole runs) are "no recount" too. Post
  citations resolve only for experiment runs parsed with `messages.sequence` (reindex older ones).
- L2 results (v2, spec 11 step 11.3): the Results tab's family of checks lives in the page (Holm is asked for the
  checks added since it opened; the URL keeps the table and the two ticked cells, not the family).
  A run without factors (`runs.factors` empty) falls back to its L2 variants (one factor), else to scenario
  and condition. A check logged by a member through REST names the member; only MCP calls with an agent token
  name the agent.
- Judge audits (v2, spec 12 §12.3): the blind frame masks the sample's metadata, not its transcript: a
  variant's opening post or an auditor's stated reason is evidence and stays, so an item can give its cell away
  through what was said. The item payloads also keep the global database ids of messages and ops, so a member
  who set out to cheat could look them up on the sample's own routes to find the sample; blind review is
  opt-in and meant for honest reviewers. Results count every yes or no label (each person's label of an item is one pair with
  the judge), so items labelled by several people weigh more. The Results tab names the newest audit with labels
  of the same measure and count rule; older audits are on their own pages only. The cell's "⋯" menu of the
  design is the pick bar's "Audit this cell…" / "Audit these cells…". The `1`, `2`, `3` and `e` keys of the blind
  frame reuse the sample page's tab and next-sample shortcuts, so the `?` overlay still names those.
- Run and sample pages (v2, spec 18): the `l2-audit` fixture's audit run has no findings (its write-up is
  `writeup.md`, which spec 16's veil covers), so on a stack the run aside's check follows the viewer's own
  state (the Findings veil only while blind review is open) but has no finding to find; the mock's audit run
  has one, and `shell.cjs --run` checks its three states there (by default, `?mock_blind=1`, `?mock_seen=1`).
- Night sky redesign (v2, specs 14 to 19): the full `scripts/browser_check.cjs` was never run in one go over
  the four configurations on a stack after the redesign (it takes more than 50 minutes); its modules and flows
  ran one configuration at a time, and on a stack the flows were never run at dark-1280 or light-390. The
  check modules ran alone on the mock build in all four configurations
 .
- Motion (v2, spec 19): `motion.cjs` reads animations through `document.getAnimations()` and the
  `animationstart` and `transitionrun` events in Chromium; the view transition of a theme switch is checked as
  one call of `startViewTransition`, not as pixels. Reduced motion is Playwright's emulation of the media
  query, not a system setting.
- Night sky redesign (v2): `motion.cjs` gates the placeholder-to-content layout shift at 0.02 on every page,
  with no allowances. Whether a page shifts can depend on when its answers and the text faces land (the mock
  answers in 120 to 240 ms at random), so one clean run proves little: `--only` picks pages, `--slow` gives
  them the mock's slow answers (`?mock_slow=1`: every request 800 ms, which keeps their order),
  `--jitter [SEED]` staggered ones (`?mock_jitter=S`: each request 40 to 1500 ms from a generator seeded
  with S, so the answers land one by one in an order of their own; a problem names its seed),
  `--late-fonts MS` answers the font files MS later, and `--repeat N` runs the check N times. On the mock a
  page counts as settled only once no request waits for its answer (`window.__mockPending`). CI's motion job
  runs neither: the sweep of every page in all four configurations (slow, then staggered with late fonts,
  three rounds each) takes hours, and is a step before a release (`docs/releasing.md`). The 390 numbers come
  from Playwright's touch emulation, whose input flag on shifts is erratic.
- Live runs (v2, spec 21, packages 21-A, 21-B and 21-C): the server side, the provisional parse, the Inspect
  plugin and `cosmos live` are built. Of the live pages (21-D) only minimal live state on the run and sample
  pages is: a live run shows as a `running` run whose samples fill in as their events are parsed, and
  `announce` is an empty seam: nothing of a live run is written to the live feed (spec 15 §4.7) yet, so an
  open page learns of new samples by polling.
  Steering, the runner, hypotheses and watches (specs 22 to 24) are not built. The per-key rate limit is per
  process (as the user limit is). `smoke_stack.py`'s live checks, the plugin and `cosmos live` have been run
  against a local stack only, never against a deployed server.
- Live runs and the redesign (merged 2026-11-16): after the merge three reviewers looked for a live run
  reaching an app or a share link through the redesign's pages, each finding proven by a failing test. Ten
  were found and fixed (`tests/test_live_runs_redesign.py`): an ask about a live run handed to its agent and
  pushed, reports and pages of a hidden run served to apps, a document's refs naming it, an ask moved into a
  message thread of a live sample, held mentions using up the inbox's limit, Home's order. Not changed: a
  write-up's checks are emptied for every reader while any run of its study is being parsed, a hidden adopted
  live run included, so an app can tell that some run of the study is parsing.
- Live runs, the provisional parse (v2, spec 21 §5.1, 21-B): checked on the fixture logs' events dumped as the
  plugin dumps them (`tests/test_live_parse.py`) and by the plugin's own runs in `tests/test_inspect_plugin.py`,
  but there is no recorded stream fixture (`tests/fixtures/live`). A provisional sample lacks what needs the
  end of the sample or the run until the upload: the timelines Inspect saves on a finished sample (orbit_audit's
  auditor timeline), its solver, its results row, factors, study link and health; its seat (and so `off_seat`)
  is known only from the manifest's `seats` or a seat turn. Logs named by their task and model are
  kept apart as the final parse keeps them (`keep_evals_apart`) only by the headers and samples known so far:
  a log streamed without a header can share names with another until its header comes, and is until then
  shown under its path in its condition (with a warning). If its header never comes, it keeps that condition
  until the upload, whose final parse makes a new row for it (threads on the provisional row no longer find
  their sample). An eval and its retry, both with headers, are one sample on one row (the later file's), as
  at the final parse; a thread written on that row while it showed the earlier log's sample stays on the row.
  When both logs of a retried eval streamed without headers and the headers come later, the later log's
  sample moves from its path row to the one row, and a thread written on the path row loses its sample. One
  `live_parse` job parses every changed sample of its run one after another, so a run with many samples
  streaming at once is parsed a sample at a time. Each parse still reads its sample whole (it is not
  incremental): what bounds the worker is the unzipped cap per sample and per job and the longer wait of a
  large sample (`COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB`, `live_parse.PARSE_STEP_BYTES`), so a large sample's
  provisional rows lag its events by up to `COSMOS_LIVE_PARSE_SECONDS` for every 16 MB it holds (48 s at the
  default 256 MB).
- Integers the adapters read (`as_int`, such as an `orbit_audit_intervention` record's `sequence`) are not
  checked against the 32-bit columns they go into: one past 2^31 makes the database refuse the sample's rows.
  The provisional parse (21-B) turns that into a warning on the one sample; the final parse of an upload
  fails the run.
- Passkeys and trusted keys (v2, spec 26, packages 26-A and 26-B): enrolment, listing, the members' list,
  `trusted`, `cosmos.signing`, the trust file, `cosmos keys` and `trust.Verifier` are built. They are tested
  with a software authenticator (`tests/support/webauthn_fake.py`), never with a real browser or
  authenticator, and never against a deployed server: `smoke_stack.py`'s passkey checks (`check_passkeys`)
  were run in-process against the app (45 checks, 0 failed). The pages (26-C) and the signing of requests and
  launches (26-D) are not built, so nothing calls `passkeys.check_request` or the Verifier yet. Runner tokens
  (spec 23) do not exist yet, so the members' list and `trusted` take a run key but no runner token. The
  enrolment rate limit is per process. The trust file is tested on Linux only: its Windows paths (no
  `fcntl`: an exclusively created lock file; no owner or mode check, since POSIX modes do not apply) are
  written but not run.
- Logins that differ only in case: `users.login` is unique as spelled, and `auth.upsert_user` matches it as
  spelled, so two accounts can differ in case alone (a GitHub login renamed away and taken by another account
  in another case). The passkey routes and the courtesy check pick the account spelled as asked, else the only
  one that matches without case, and treat several with none exact as no account
  (`passkeys.user_by_login`). A unique index on `lower(login)` would close it, but needs a migration and a
  decision about existing rows that collide. The trust file files keys under the lower-cased login, so on a
  machine the two accounts are one label: `cosmos keys trust` asks the server for the login as typed and
  adds no key while a key trusted for that label is not among the keys the server lists for the account
  asked about, so one label never holds both accounts' keys through the CLI.
- Fonts (v2): the app waits for its preloaded faces before its first render, at most 3 s (`src/main.tsx`);
  past that, text drawn in the fallback face can still rewrap when the face lands. Faces that are not
  preloaded (the serif italic) swap in when first used.
- UI refresh (v2): checked in Chromium only, through Playwright's emulation of a 390 px touch screen; not on
  real phones, in Safari or Firefox, or with a screen reader. The keyboard paths and focus moves are checked by
  the browser check's scripts, not by hand with assistive technology.
- UI refresh (v2): the contrast gate audits the pages and the opened parts of its list
  (`scripts/browser_checks/contrast.cjs`, `PAGES` and `OPENED`), not every state of every page; text over
  images and the colours of a chart's marks are not measured.
- UI refresh (v2): small looks left as they are: a disabled primary button is the same neutral grey as every
  other disabled button; the shade at a scrolling tab strip's
  cut-off edge assumes the strip sits on the page or a panel background; the interventions table's stacked
  rows on phones have no 40 px floor.
- UI refresh (v2): the older `.notice` and `.notice-warn` classes are still used by a few notes (a form's
  note, the run's parse warnings, the agent policy) instead of the kit's `Callout`; they take their colours
  from the tokens like everything else. Error boxes (`ErrorBox`, a sample's error) are danger Callouts.
- UI refresh (v2): inline styles remain where a value is measured or comes from data (`INLINE_ALLOWED` in
  `web/src/lib/styles.test.ts`: React Flow's edge labels and height, the virtualised transcript's offsets, the
  floating Highlight button, the health bar's segments, the project avatar's hue and the quota bar's width).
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
  project): a project decision is not one of the notification kinds, so it reaches neither the bell nor
  email. Site admins get the header
  count and, if set, `COSMOS_ADMIN_WEBHOOK_URL`.
- Projects (v2): each stale access check asks GitHub about every repo linked on the server, one request per
  distinct repo, inside the user's request (one request per user at a time does it). That is fine for a few
  projects. The GitHub App (spec 02) keeps this shape: the user's App token is asked per repo (GitHub answers
  404 for repos without the App, so those cost a request too), and a public repo adds the App's own
  installation check, cached 10 minutes per process.
- Share links (v2): the per-IP rate limit (`COSMOS_SHARE_RATE_PER_MINUTE`) and the once-an-hour view count
  live in each server process, so several web processes each allow the full rate and may count a visitor once
  each, and a restart forgets both. The IP is uvicorn's client address, which `cosmos serve` takes from
  `X-Forwarded-For` of any peer: a client can choose the address it is counted under by sending that header
  (through a proxy that appends to it, or directly when uvicorn is reachable), so the limit slows casual
  scraping, not a determined client. Tokens are 32 random characters, so guessing one is not the threat the
  limit guards against.
- Share links (v2): opening a shared run or sample can recompute its stale health (`ensure_health`, as a
  member's read does). That writes derived health only, never what the visitor sends, and is rate-limited per
  IP like every shared request.
- Share links (v2): the link's token is in the page's URL (`/s/<token>/...`), so it is in the visitor's
  browser history and in a reverse proxy's access log (cosmos's own logs blank it). `Referrer-Policy:
  no-referrer` keeps it out of requests to other sites.
- Share links (v2): a link opens only while its creator is an enabled `uploader` of its project, but a `repo`
  member's role is as their last access check left it, so the links of someone who lost GitHub access and
  never signs in again keep opening until an admin disables the account or revokes them.
- Secret scan: a key right after a JSON escape (`\n`, `\t`, `\uXXXX`) or a percent-encoded byte, and cosmos's own
  `cos_` tokens, were not found before the cross-feature review. Blobs scanned before then are not scanned
  again by themselves (`scanned_at` is set), and their text is already parsed. `cosmos rescan` scans the stored
  blobs and the parsed text again (`--quarantine` hides the runs with a hit), but only when an operator runs
  it: nothing schedules it, so a server upgraded from before the fix needs it once (CHANGELOG deploy notes). It
  does not cover feedback, whose page details were scanned as JSON too, or blobs no run uses. Its S3 path was
  checked against a fake client that answers ranged GETs, not a real bucket. cosmos keeps no audit trail of
  runs, so why a run was quarantined is only in the command's output, and a restored run's transcript shows
  the key again (its files stay refused, since their blobs lost `scanned_at`).
- Comments: `POST /api/comments` has no per-token limit; MCP's `post_comment` keeps its 30 an hour per app or
  token, and the general per-user rate limit covers the REST API.
- Projects (v2): only `public` repositories count as readable by anyone. An `internal` repository (GitHub
  Enterprise) is treated as private, so every member of the enterprise who can read it gets the link's role.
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
- GitHub App (v2): checked only against a fake GitHub (`tests/github_fake.py`, as respx routes in pytest and
  as an HTTP server in the end-to-end run) built from GitHub's documented API: no real App registration,
  installation, user authorization, Actions OIDC token, check run or webhook delivery has been through it.
- GitHub App (v2): the installation-token, JWKS and "is the App installed" caches live in each process
  (`web` and `worker` each fetch their own), and are lost on restart; that costs a few GitHub requests, not
  correctness.
- GitHub App (v2): the user token's refresh commits inside the request that needed it (GitHub retires the old
  refresh token, so the new pair must be stored even if the request then fails); during the repo-access
  re-check that commit also releases the user row's lock early, so a second request of the same user can
  start its own re-check meanwhile. Both re-checks reach the same result.
- GitHub App (v2): a webhook delivery whose handler fails is kept with its error and handled again only when
  GitHub redelivers it (by hand, or through the API); nothing retries it on its own. `cosmos github-sync`
  repairs installations and repo links, not pins or check reruns.
- GitHub App (v2): the check run of a CI upload that never finishes (the workflow stopped, or the secret scan
  refused a file) stays "in progress" until the stale-upload sweep removes the run after
  `COSMOS_STALE_UPLOAD_HOURS` (default 24); only then is it completed as neutral.
- GitHub App (v2): commits are shared by the uploads of a project. A CI upload writes GitHub's branch, and its
  PR when GitHub names one, onto the commit row; a push names none, so a PR an earlier token upload claimed
  for that commit stays on the row (and in the PR list), while the CI run itself shows GitHub's `pr: null`
  and is never pinned for that PR.
- GitHub App (v2): a change of a project's health rules recomputes its runs' health (`health` jobs) but not
  the check runs already completed on GitHub; "Re-run" on GitHub (`check_run.rerequested`) brings one up to
  date.
- GitHub App (v2): `docs/ci-upload.md` shows `uses: Danhelo/cosmos/action@v2`, which resolves once the first
  `v2.x.y` release tag exists; before that, workflows pin `@main` or a commit sha.
- Agents (v2): an ACP agent's permission request of kind `other` is allowed only when its title or call id
  names one of cosmos's tools; an ACP agent that labels MCP tools some other way has its cosmos tool calls
  refused (the manual check above says which agents do).
- Agents (v2): the worker answers hosted mentions and sends webhooks on one thread, one at a time, so a slow
  provider (up to the 10-minute deadline per answer) delays the hosted answers and webhooks of every project.
  A failing webhook holds it for one attempt at a time (at most 10 s): its retries are the job queued again
  2, 10 and 30 s later, and other jobs run in between.
- Inspect ingest (v2): search leaves the agents' own conversations out (they repeat what each agent was sent,
  so every post would match once per reader); an agent's conversation is found through its transcript.
- Inspect ingest (v2): the server extra takes `inspect_ai` 0.3.291 or later below 0.4 (the lockfile has
  0.3.294; docs/compatibility.md). Releases newer than the lockfile's are parsed only by the weekly
  `compat.yml` job, which opens an issue when they fail.
- Inspect ingest (v2): a project's `settings.grid` groups the run page grid by `scenario`, `condition`, `task`
  or `model` only; other facets (solver, tags, task args) are not grid keys, and the runs list still counts
  scenarios and conditions.
- MCP (v2): no real MCP client has been connected yet; see [Manual checks](#manual-checks) for the list to
  check against a deployed server.
- MCP (v2): the MCP SDK pinned here (`mcp` 1.30, the newest 1.x) speaks protocol revisions up to 2025-11-25.
  The 2026-07-28 revision (no `initialize` handshake, `server/discover`) needs the 2.x SDK, a separate change:
  a client that speaks only 2026-07-28 gets `400 Unsupported protocol version` and cannot connect. Spec 04 says
  the server must answer both revisions; that needs the maintainer's decision (wait for the SDK, or amend the spec).
- MCP (v2): the per-user rate limit (`COSMOS_RATE_LIMIT_PER_MINUTE`), the registration limit (10 an hour per
  address) and the client metadata fetch limits (30 an hour per user, 120 per host) are kept in each server
  process's memory, so they reset on restart and multiply with `--workers`.
- MCP (v2): a client metadata document fetch is bounded at 5 s from its first connection to its last byte, but
  the name lookups before it are bounded only by the system resolver's own timeout.
- MCP (v2): registered (DCR) clients are never removed, used or not; registration is limited to 10 an hour per
  address and 16 KB each.
- MCP (v2): client logos from metadata documents are not shown (the app's CSP keeps images same-origin); the
  consent page and Connected apps show an initial instead.
- Run health (v2): the GitHub check run (spec 02) and its PR comment show `cosmos.health.check_summary`; the
  MCP tools `get_health` and `compare_runs` call `cosmos.health.comparison`.
- Run health (v2): runs parsed before `0009_health` have no `facets.scorers`, so a declared scorer that left
  no score at all is flagged only after `cosmos reindex`; `cosmos health --all` fills in everything else.
- Run health (v2): a comparison with fewer than 3 samples on either side turns a `fail` rule into a notice,
  and every committed fixture has 2 epochs per cell, so the fixtures and mock mode show notices only; the fail
  path is covered by `tests/test_health.py`.
- Run health (v2): letter-grade scores other than Inspect's `C`/`I`/`P`/`N` (and yes/no, true/false) have no
  number, so they appear in neither the comparison nor the score rules; `incomplete_score` still sees them.
- Run health (v2): the runs list and its `?health=` filter show the stored level. A run whose health missed a
  rules change and whose `health` job did not run (it failed) is brought up to date when it is opened or
  compared, not in the list.
- Run health (v2): the baseline goes by each run's own branch (its manifest's), but `RunSummary.branch` (a v1
  shape) still prefers its commit's, which is the branch of the first run uploaded at that sha; two runs at
  one sha from different branches show the same branch in the runs list.
- Feedback (v2): GitHub issues go through spec 02's GitHub App (`create_app` installs its `create_issue` and
  `can_open_issues`); they were opened against the fake GitHub only (`tests/github_fake.py`), never on GitHub.
  The availability check does not see whether the installation has the Issues permission: without it the
  button shows and the attempt answers 502.
- Feedback (v2): an issue hides project slugs found in error texts by the list of projects, so a slug of a
  project that no longer exists stays in an error message (paths and queries that name a project are hidden
  whatever the name), and a slug that is also a common word (`default`, `main`) is hidden in error texts
  wherever it stands alone.
- Feedback (v2): reporters learn of a status change in the bell (a `feedback_status` notification, emailed in
  the daily digest when email is on) and on **My feedback** (the user menu's count and the dot on the avatar),
  which stays as a second way. The `?` help overlay names the Feedback button (spec 08a).
- Feedback (v2): the screenshot is drawn from the page's DOM by `html-to-image`, not captured by the browser:
  images from other origins (GitHub avatars) are left out, a sticky header scrolled out of view is not in it,
  and a long transcript takes a moment, since every element's computed style is copied. It shows the visible
  part of the page only.
- Feedback (v2): the rate limit counts reports per user per rolling hour in the database; a site admin is
  limited like everyone else.
- Distribution (v2): the GitHub App manifest flow is tested against a fake GitHub only (in-process, and from a
  fresh compose stack with `scripts/setup_check.py`). On real GitHub,
  `request_oauth_on_install` makes GitHub ignore the manifest's `setup_url` (it sends the user through OAuth
  to the callback URL instead), so the installation lands on `/auth/callback` with an `installation_id` and no
  state. The callback forwards that to spec 02's `/github/setup?installation_id=&setup_action=` (tested with
  the shape GitHub documents, not against GitHub), which links the installed repositories to projects.
- Distribution (v2): the release workflow's `build` job (the web app copied into the wheel) has not run on
  GitHub; the same `uv build` with a stand-in `src/cosmos/web` was checked locally, and the wheel and sdist
  both carried `cosmos/web`.
- Distribution (v2): every `cosmos serve` start on a server without a site admin replaces the setup code, so
  with several web replicas only the newest code printed works.
- Researcher experience (v2, spec 08 parts 8.3, 8.7, 8.8): the project chat webhook checks that its host
  resolves only to public addresses, then httpx resolves it again to connect, so a host whose DNS answer
  changes in between (DNS rebinding) could still reach an internal address once; the request is a POST of a
  run's name and link, with no redirects followed and no response read.
- Researcher experience (v2): agent-proposed highlights show `agent-<id>` until spec 05's `agents` table gives
  `agent_handles` a handle. A `regression` notification goes to the run's uploader only, so a CI upload (whose
  uploader is the repository's bot user, which gets no notifications) announces its regressions to the chat
  webhook and the GitHub check run, not to the person who pushed. The regression check compares a run once,
  when it is first ready: a later change of the health rules or the baseline sends nothing.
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
- Reading tools (v2): a run's Reproduce reads its logs' eval specs when the popover opens (not at ingest),
  kept per server process: on S3 a few ranged GETs per log, at most 200 logs and 10 seconds a request (the
  rest are counted in a note and read on the next request). Two people opening the same run's popover at
  once both read.
- Reading tools (v2): a message or range comment is checked for its shape (seqs of at most nine digits), not
  against the branch's messages (a compacted sample has none in the database until it is restored), so a
  range past the transcript's end is stored and listed in the comment panel but marks no message.
- Reading tools (v2): the reproduce command drops task and solver arguments by what their names and strings
  look like (secret-like names at any depth, bearer tokens, `password=` or `?api_key=` parameters, vendor key
  patterns) and strips the user and password from URLs; a secret under an innocent name in a plain string
  (`-T note=hunter2`) still shows.
- Reading tools (v2): an ma-auto-evals run uploaded without the runner's manifest gets the runner for its
  scenarios and conditions, not its exact flags (the notes say so); the popover cannot tell whether the commit
  it checks out is reachable from the reader's clone.
- Reading tools (v2): link previews are rendered per caller, so a cache in front of cosmos must honour
  `Cache-Control: private` and `Vary: Cookie, Authorization` (the bundled Caddy config does not cache).
- Agents (v2): no real agent CLI or model provider has been used yet; see [Manual checks](#manual-checks)
  for the list. The Codex and Gemini presets were checked against Codex 0.174 and Gemini CLI 0.72 without
  signing in (see the agent-bridge rows there).
- Agents (v2): the inbox long poll and each event stream look for new mentions every 2 s (no LISTEN/NOTIFY), so
  each connected bridge costs one small query every 2 s. The per-agent rate limit and the bridge's hourly cap
  are kept per process.
- Agents (v2): a hosted agent's daily limits are checked before each model call, so the last answer of a day
  can go over `daily_tokens` by up to one call. Mentions expire, and hosted agents answer, only while a worker
  runs, and each worker process runs agent jobs one at a time on a thread of their own: a slow hosted answer
  (at most 10 minutes) delays the next answers and webhook pushes; more worker processes answer in parallel.
- Agents (v2): `--exec` runs whatever command its owner gives it, with the agent token in its environment, and
  cosmos does not limit what a bridge's CLI does on its owner's machine beyond the tools and sandbox flags it
  passes. Claude Code gets cosmos's tools only (`--tools ""`, `--setting-sources ""`, `--permission-mode
  dontAsk`). Codex has its shell, image viewer, apps, plugins, browser and computer use, image generation and
  web search turned off and a read-only sandbox. Checked against Codex 0.174 without signing in: the config is
  accepted under `--strict-config`, and the tools `codex debug prompt-input` shows the model include no shell
  and no image viewer, but do include `apply_patch` (refused by the read-only sandbox), the MCP resource
  readers (for cosmos's server only) and subagents (`spawn_agent`, with the same settings); tools that appear
  only once signed in (connectors, image generation, web search) were not seen, and a built-in tool a later
  Codex version adds is not covered until the preset lists it. Gemini CLI gets an allow-list (`tools.core`) of
  cosmos's tools: checked against Gemini CLI 0.72 with a local stand-in for the model API, the model is offered
  `mcp_cosmos_*` tools only, even when the owner's own settings allow more. Before this, Gemini CLI 0.72
  ignored the preset's system settings file (not owned by root), so the deny-list applied only to older
  versions. An ACP agent's permission requests are allowed
  for thinking and cosmos's tools only, but a tool it runs without asking is outside the bridge's reach. See [the security model](../SECURITY.md#security-model).
- Threads and agent steps (v2, spec 15): deleting an ask while its mention is open sends the runner no `stop`
  event; the runner learns of it from the 404 on its next post (step, progress or reply) and stops then.
- Agent steps (v2, spec 15): an ACP agent's tool step is labelled with the tool call's `title` as the agent
  wrote it (scanned, cut to 200 characters), so its wording is the agent's, not cosmos's.
- Agent steps (v2, spec 15): the bridge's stream readers for Claude Code (`stream-json`), Codex (`--json`) and
  Gemini CLI (`stream-json`) are tested against hand-written event fixtures that follow each CLI's documented
  format, not against recorded output of the real CLIs (see "Real agent CLIs" above).
- Study review (v2, spec 17): a study's conclusions show to a member unless they are reviewing it blind
  (RULINGS sixth round); `blind` on an answer means "was reviewing the study blind when this answer arrived",
  not "saw nothing": a member can read the conclusions, then start blind review, and their answers are then
  stored as blind (reviewer accuracy counts them). While reviewing blind, without recording a reveal, a member can read the raw
  record: the raw counts of a count
  claim (and whether a claim shows dots or citations, which says whether cosmos could count it), the Brief,
  Search, Ledger and Transcript tabs, the audit run's own page (but its Findings block) and file names, its
  `.eval` log and sample page (L2's `request_review` call holds its draft claims and the checker's reading of
  them, `end_audit` the final claims and the conclusions), and the experiment runs and their samples. MCP tools
  are never veiled, so a member who asks an agent reads the verdicts with no reveal recorded, and a member who
  opens a share link of a study's run reads them too (a share link is never veiled). These are accepted (spec 17
  §7.2, decision 11).
- Study review (v2): the checks do not cover the Write-up tab's veil and Home's two doors in a browser (the
  l2-audit fixture has no write-up; Home is spec 14's), the review layout's palette state, an agent
  connection's `seen: true` over MCP (pytest only), or the review queue's caps (200 quote cards and 4,000,000
  characters searched per queue; quotes up to 4,000 characters in posts up to 100,000 and 100,000,000 characters
  per claims refresh) and the 404 and 400 answers to a NUL character, which only pytest exercises. A share link's
  `POST …/studies/{slug}/reveal` and `…/blind` answer 405, not 404 (no route takes a POST there).
- Reports (spec 16): the pixels of uploaded images are not scanned for secrets (their bytes and PNG metadata
  text are); a key visible in a screenshot is uploaded. The CLI says so on every upload with images.
- Reports (spec 16): a sandboxed report can still navigate its own frame to another site, and CSP has no
  directive that stops it. What it could carry out is what it can read: its own content, its run's images and
  its frame URL. The app at least notices: a second load of the frame shows "This report left its page" with
  a Reload.
- Reports (spec 16): a frame URL opens its report and that run's images for 8 hours to whoever holds it (the
  owner's ruling: "Open in a new tab" keeps it), and only while its minting user still opens the project or its
  share link still opens. Frame responses send `Referrer-Policy: no-referrer`, and access logs blank the token.
- Reports (spec 16): MCP report tools are outside the veil, as spec 17's other MCP tools are.
- Reports (spec 16): MCP `get_report` of an image or an HTML page builds the run's whole shelf to find its one
  item.
- Studies (spec 17): `GET /api/projects/{slug}/studies` computes each study's summary on its own, a few queries
  per study.
- Study review (spec 17): a held-back claim row warning that names a sample still counts in that sample's stored
  health level; only the run's own counts and level leave it out.
- Study review (spec 17): the run-ready webhook text names the stored health level of an audit run, its
  held-back warnings included.
- Mock mode: the mock viewer is always an admin, and the mock does not veil block threads on a study page.
- Mock mode names agents by handle: after an agent is deleted there, a new agent added with its handle would
  show under the deleted one's old turns. The server keeps the two apart (spec 15 §4.18).
- Deleting an agent (spec 15 §4.18): a comment written before the delete keeps its `@<handle>` chip as stored,
  also once a new agent has the handle; a deleted agent cannot be brought back short of the database.
- The six comforts (RULINGS seventh round): the probes that checked them ran on the mock build only; against a
  stack, `smoke_stack.py` checks the one-message read (`…/messages/{seq}` and its share twin). Cancelling a restore by dragging the scrollbar or by find-in-page once the content shows was not
  tried in a browser; in a browser that fires no `pointerdown` on a drag of the root's scrollbar (Firefox),
  such a drag during the hold is undone until the content shows (at most 4 s).
- Reading mode (spec 16 §2.10): right after Esc closes the ⋯ menu, focus stays on the menu's button, and a
  second Esc does not leave the mode until focus moves: `ESC_OWNERS` in `components/Shortcuts.tsx` asks whether
  the key came from inside a popover, open or not. Clearing a transcript range behaves the same way.
- Message peeks (spec 16 §2.3): only `content` is cut at 4,000 characters; a post's `rewrites[].content` and
  its tool calls' arguments come back whole, as the list gives them. A citation with `?kind=agent` and no
  `agent=` peeks the agent message at that `seq`, while the sample page opens on its default transcript.
- Blind review (spec 17, sixth round): for up to one heartbeat (25 s) after a member starts blind review, their
  open `/api/live` connection still hears the names and `seq` of the study's streams (reading them is 404 at
  once). While an ask is held and its agent is still at work, the asker can neither stop the mention (404) nor
  follow up (409); deleting the ask stops it.
