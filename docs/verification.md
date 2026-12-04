# v1 end-to-end verification

What was run on 2026-10-21 to check that the parts of cosmos v1 work together, what it showed, and how to
repeat it. The v1 numbers are from its final run, after the review fixes (security, ingest and UX
findings; see [Review fixes](#review-fixes)). Everything ran in a Linux sandbox (4 vCPU, 15.7 GiB RAM, Docker 29.9.1, amd64) whose outbound
network goes through a TLS-intercepting egress proxy; the consequences are listed under
[Sandbox limits](#sandbox-limits). [v2: Night sky redesign](#v2-night-sky-redesign), [v2: UI refresh](#v2-ui-refresh), [v2: Secret rescan](#v2-secret-rescan), [v2: First run with Docker
Compose](#v2-first-run-with-docker-compose), [v2: Agents in threads](#v2-agents-in-threads), [v2: MCP server](#v2-mcp-server), [v2: GitHub App](#v2-github-app), [v2:
Reading tools](#v2-reading-tools), [v2 wave 1](#v2-wave-1-projects-and-inspect-ingest), [v2:
Projects](#v2-projects) and [v1.1](#v11) come first; the sections after them are the v1 run, except [Known
gaps](#known-gaps-not-fixed) and [How to repeat](#how-to-repeat), which are kept current.

## v2: UI refresh

The web app's refresh (SPEC.md, "v2: UI refresh"; [`ui.md`](ui.md) for the tokens, the kit and the checks),
checked on 2026-10-31 after its last cleanup (dead CSS and the deprecated token names gone, the style rules
errors in every file, the contrast gate on every owner) and again after the final review's fixes. Same setup as the other v2 sections, all of it on the
host: a throwaway Postgres 16 cluster, `cosmos serve` and `cosmos worker` with `COSMOS_DEV_LOGIN=true`, the
fake GitHub (`tests/github_fake.py`) as the server's GitHub App, an SMTP sink and a fake model provider for
hosted agents, the four fixtures and the health runs uploaded with the CLI.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **1430 passed** |
| `web`: `lint`, `test`, `build`, `build:mock` | all pass; **384 vitest tests** (33 files), `styles.test.ts` among them with every rule an error in every file; `index` 712.9 kB (219.9 kB gzip), CSS 185.9 kB (31.9 kB gzip; 187.9 kB before the cleanup) |
| `scripts/smoke_stack.py` | **2048 checks, 0 failed** |
| `scripts/browser_check.cjs` with `browser_checks/` (kit, shell, reading, contrast) | **441 page loads, 0 problems** in both themes at 1280 and 390, with no request to another host, the skip link on every fresh load's first Tab and a clean theme switch |
| `contrast.cjs`, gate on every owner | **61 pages and parts** audited per configuration, **0 failures** in all four, none skipped or missed |
| Every other end-to-end script (OAuth and MCP, health, agents, share links, researcher tools, feedback, the upload action, setup, isolation, migrations, rescan, no secrets in the logs) | all pass |
| Screenshots | 782 full-page shots of 192 states (both themes at 1280 and 390) of a mock build; identical to the pixel with the shots taken before the cleanup, so it changed no page. After the final review's fixes every page differs (the skip link no longer shades the top bar), and the montages against the start of the refresh were looked at again |

The screenshots come from a Playwright tool outside the repository that opens every page and state of the
mock build (menus, dialogs, sheets, toasts, phone layouts, the dev kit) in Chromium at 1280×800 and at 390×844
with touch, waits until it stops moving, and compares sets by pixel; before-and-after montages against the
build the refresh started from were looked at page by page in each wave.

## v2: Night sky redesign

The redesign of specs 14 to 19 (the sidebar, Home, palette and side panel; threads, Ask and the live stream;
reports; the study page and blind review; the run, sample and list pages; motion and detail), checked on
2026-11-13 when its last package had landed. Every check module of `scripts/browser_checks/` ran alone against
the mock build (`npm run build:mock`), one configuration per command, with its output outside the repository.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean (322 files) |
| `uv run pytest -q` | **2152 passed, 1 skipped** (the real ma-auto-evals export is not on the machine), 13 min 48 s |
| `web`: `lint`, `test`, `build`, `build:mock` | all pass; **985 vitest tests** (76 files), `styles.test.ts` with the motion rules among them |
| `kit.cjs` | 0 problems in each configuration (about 11 s each) |
| `shell.cjs --shell`, `--run`, `--guide` | ok in each configuration (50 to 80 s, 30 s and 15 s each) |
| `palette.cjs`, `panel.cjs` | ok in all four configurations (about 80 s each, all four in one command) |
| `reading.cjs` | ok in each configuration (about 1 min each) |
| `reports.cjs` | 0 problems in each configuration (about 15 s each) |
| `contrast.cjs`, gate on every owner | **116 to 119 pages and parts** audited per configuration, **0 failures** in all four, the sky's budget included (about 2 min each) |
| `motion.cjs`, parts 1 to 3 | **0 problems** in all four configurations (about 7.5 min each): 87 pages still after the load and after each step under reduced motion (palette, menu, side panel, tab, star, blind review answer, theme), still at rest with motion on, and the movements with their keyframes and tokens |

Each module runs alone on a mock build as `node scripts/browser_checks/<module>.cjs [--dist web/dist-mock]
[--out DIR] [--configs light-1280,dark-1280,light-390,dark-390]` (`shell.cjs` with `--shell`, `--run` or
`--guide`; `palette.cjs` and `panel.cjs` always run the four configurations; `motion.cjs` takes `--parts
1,2,3` and `--only REGEX` and writes no files). The modules alone took about 55 minutes for the four
configurations, `motion.cjs` 30 of them. The whole `scripts/browser_check.cjs` against a stack (the tour, its
flows and every module, in four configurations) takes more than 50 minutes; while working on one area, run the
module that checks it, one configuration at a time.

`motion.cjs` gates the layout shift from a page's placeholder to its content at 0.02 (the bar of spec 19 §10.2)
in all four configurations, and prints it per page. Before the placeholders were shaped like what replaces them
(header rows, column grid, reserved heights, the kit's Skeleton in the shape of the rows), fifteen pages were
over it at dark-1280 (`connect-agent` 0.105, `run-ask` 0.056, `home` 0.055, `admin-projects` and
`admin-feedback-report` 0.052 the most) and eleven or twelve at 390 (`run-threads` 0.221, `admin-projects` 0.197,
`project-agent` 0.113 the most). Four are left over it, each in `SHIFT_ALLOWED` with its configurations, number
and reason: `connect-agent-mcp-off` 0.082 at 1280 (whether MCP is on is known only from `/api/me`),
`sample-l2` 0.072 and `transcript-inspect` 0.038 at 390 (the crumbs hold two lines until the run's name lands,
and these names fit on one), and `run-results` 0.049 at 390 (the judge's audit line arrives on its own request).

### The six comforts

Resizable columns, the evidence peek and message peeks, the outline, reading mode, the restored place and
print (RULINGS seventh round; specs 14 §2.7 and §2.7.1, 16 §2.2, §2.3, §2.10 and §2.11), checked on 2026-11-13
and 2026-11-14 package by package, each against the mock build in Chromium with a Playwright probe kept outside
the repository, then reviewed with the probe run again. The pure parts have vitest files beside them:
`lib/columns.test.ts`, `lib/peek.test.ts`, `lib/messagePeek.test.ts`, `components/CiteChip.test.ts`,
`lib/outline.test.ts`, `lib/reading.test.ts`, `lib/scrollMemory.test.ts` and `lib/print.test.ts`; with them
`npm run test` passes **1121 tests** (87 files).

| Feature | What was checked | Result |
| --- | --- | --- |
| Resizable columns | the three handles at 1440, 1280, 1100 and 390 in both themes and under reduced motion: drag, keys (modified keys left to the browser), reset, the limits, storage, no handle at 1100 and under; screenshots at rest, hover, focus and drag | 192 of 192 |
| Evidence peek | hover intent, warm opening, focus, Escape before the side panel, scroll, touch, blind review, placement in the gutters, at 1440 and 390 in both themes | 114 of 114, and 10 of 10 in review |
| Message peeks | `tests/test_read_api.py`, `test_share_links.py`, `test_study_blind.py`, `test_isolation.py` and `test_inspect_api.py` for the one-message read; the card's size while loading and after, the cache, `Message not available` (`?mock_missing=1`); every share link type against every branch, kind and `seq` 0 to 59 | pytest and vitest pass; the share twin answers only what the link's list gives |
| Outline | three surfaces (the Write-up tab, `notes.md`, page 32), the mark after jumps, End and Home, the fold, at 1440, 1100 and 390 in both themes and under reduced motion | 458 passed; the one failure predates the outline and passed when run again |
| Reading mode | `f`, the toggle, the palette row, every way it ends, a reload with `?panel=`, the header holding still, on the write-up, an image, a frame, a page and a share link, at 1440, 900 and 390 | 89 of 89 at 1440, 9 of 9 at 390; layout shift on a reload in the mode 0.001 at most |
| Restored place | Back, Forward and reload on the run, study, write-up and sample pages, focus given back, cancelling by input, a foreign scroll during the hold, the share router, at 1440 and 390, fast and with `?mock_slow=1` and CPU throttling | layout shift on Back 0 on every page probed; `motion.cjs` and `shell.cjs --shell`/`--run` pass at dark-1280 |
| Print | the paper under `print` media on the write-up, an image, a page and frames, a member's and a share link's, in dark and light at 1440 and 390; the Print command by keyboard and by palette; PDFs (A4 and Letter, portrait and landscape) looked at | 242 of 242 at 1440, 139 of 139 at 390 in each theme |

Screenshots of each feature were looked at in both themes at 1440 and 390 after each review.

The six comforts and the veil's default are covered by the same modules on the mock build. `reports.cjs` drags,
keys and resets the reports rail's handle and checks the stored width, opens the evidence peek by hover intent,
keyboard focus and a tap (none on a phone; a dot only while a member reviews blind, `?mock_blind=1`), and drives
reading mode and the write-up's outline at 1280 and 390, with the last read's fixes: a pointer drag that takes no
focus and holds every key but Esc, a drag the window narrows under, focus given to main or back to what opened the
palette, a focused number's card that follows it, a margin note's thread line while reading, and the rail's edges.
`panel.cjs` checks the side panel's handle, the sample's and run's heads beside a wide panel and, with
`?mock_slow=1` and `?mock_missing=1`, a thread's message peeks (their size by what they hold; above the citation near the window's bottom, from the
loading card to the text or `Message not available`; the sheet at 390).
`reading.cjs` checks the notes rail's handle (its line in the gap) and the transcript's place on Back, and `shell.cjs` the place kept on Back on a run, a study's
tabs, the write-up and a share link, also while the page is held, and blind review that begins around a page's
read (`lateVeil`: from another tab with `?mock_blind=late`, on the write-up and an HTML report; and Back from the
review page before its first read, while its start is on its way, and after). `kit.cjs` checks the Column handle and Peek
specimens, `contrast.cjs` audits the focused handle, the peeks and the outline, and `motion.cjs` checks that the
handle and the peeks hold still under reduced motion, that stored widths, reading mode and Back stay at rest, and
the peek's rise. The new `print.cjs` prints the write-up, an image, a page and their share links to A4 PDFs from
the ⋯ menu and the palette, and checks the paper (screen-only parts hidden, light colours, notes after their
block, links and the source line, the veil without its buttons). The checks that need the mock's data are skipped on a stack, and
the stack paths of `print.cjs` and the panel's handle have not been run against one.

On 2026-11-14, on the final code of the round, every module ran alone again on the mock build in the four
configurations: `kit`, `reading`, `reports`, `print`, `shell.cjs --shell` and `--run`, `panel`, `palette` and
`motion.cjs` parts 1 to 3 were clean, and `contrast.cjs` audited 120 to 129 pages and parts per configuration
with 0 failures.

### Deleting an agent

Spec 15 §2.13 and §4.18 (RULINGS eighth round), checked on 2026-11-15.

| Step | Result |
| --- | --- |
| `uv run pytest -q`, `ruff check .`, `ruff format --check .` | 2,180 passed, 1 skipped; clean |
| `npm run lint`, `npm run test`, `npm run build`, `npm run build:mock` in `web/` | clean; 1,122 vitest tests in 87 files |
| Migration `0032` on a database at `0031` that held six agents, five of them switched off | upgraded; the six rows kept, none deleted, `uq_agents_live_handle` in place |
| `scripts/smoke_stack.py` against that local stack | 3,010 checks passed, 0 failed (it deletes the agents it adds, takes a deleted handle again, and reads the old answer back as the deleted agent's) |
| The real app on that stack, in Chromium | an agent deleted from its page left the Agents list and its page read "Agent not found"; a deleted agent's turn in a run's thread read "deleted" and offered no "Ask again" |
| `panel.cjs` on the mock build, four configurations | ok: its new `deletedAgent` walks the disclosure, Cancel, the dialog, the list, the old turn, the composer and the page that is gone |
| `contrast.cjs --only '^project-agent'` on the mock build, four configurations | 7 pages and parts each (the open "Delete" disclosure and its dialog among them), 0 failures |

Not run again for this change: the other browser modules (no stylesheet and no shared component changed), and
`browser_check.cjs` against a stack. `deletedAgent` is skipped on a stack, where it would take away the agent
the other modules use.

### Who can wake an agent

Spec 05 (`settings.who_can_mention`, `mentions.behalf`, `0033`), checked on 2026-11-18 against a throwaway
Postgres 17 and a local `cosmos serve` and `cosmos worker` with `COSMOS_DEV_LOGIN=true`.

| Step | Result |
| --- | --- |
| `ruff check src tests scripts`, `ruff format --check` | clean |
| `uv run pytest -q` | 2,210 passed, 2 skipped; then `test_agents`, `test_asks`, `test_agent_steps`, `test_hosted` and `test_jobs` again on the final code: 163 passed |
| `npm run lint`, `npm run test`, `npm run build`, `npm run build:mock` in `web/` | clean; 1,132 vitest tests in 87 files |
| `scripts/smoke_stack.py` against that stack, migrated to `0033` | 2,913 checks passed, 0 failed |
| The mock build in Chromium at 1280 | the agent's settings show "Who can wake it" (wider choices disabled for someone other than its owner), the logins field for `listed`, and "answers only <owner>" on the Agents cards and the agent's page; no console error |

An independent review tried to reach an owner-only agent through other agents: two hops of open agents, an
agent's own `post_comment` while it worked for a teammate and within the hour after, and ask-again. Each now
ends `expired` with the note; the tests that cover them are in `tests/test_agents.py` ("who can mention").

## v2: Secret rescan

`cosmos rescan`, checked on 2026-10-30 as an upgrade: a throwaway Postgres 16 cluster, the build from just
before the scan fix (`476d8b3`, extracted with `git archive`) as server, CLI and worker, then this build on the
same database and blob folder. Two runs: the `inspect` fixture, and a copy of it with fake keys at the start of
a line (`sk-ant-api03-FAKE-0…` in a `.eval` sample's answer, `sk-or-v1-fake0…` in a `.json` log).

| Step | Result |
| --- | --- |
| Old build: `cosmos upload` of the planted run, worker | accepted by its CLI and server scans, parsed; its file downloads (200) and search finds the planted line (2 hits) |
| `cosmos migrate`, then `cosmos rescan` | exit 1; `arith/a.eval: sk-ant- (in samples/add_epoch_1.json)`, `capitals/b.json: sk-or-v1-` and both logs' `(parsed text)`; the clean run not listed; no key in stdout or stderr |
| `cosmos rescan --run <clean>` | exit 0, `no pattern hit` |
| `cosmos rescan --quarantine` | exit 1, `quarantined: deleted and its share links revoked`, `1 quarantined` |
| `cosmos serve`, as a viewer | the run is 404, gone from the runs list and from search (0 hits) |
| As a site admin | listed by `GET /api/runs?deleted=true`; `POST .../restore` 200 |
| After the restore | the viewer opens it and search finds the line again (2 hits); `arith/a.eval` is 403 `contains a secret matching pattern sk-ant- (in samples/add_epoch_1.json); not served`, the clean log 200 |

The pytest suite (`tests/test_rescan.py`) covers the rest: the manifest, text found only once parsed, filters,
a blob two runs share read once, an unreadable blob (reported, nothing quarantined), names that match hidden,
share links and MCP tools of a quarantined run, a dedup reuse refused at `finish`, the CLI, and S3 through a
fake client that fails any GET without a range (an 8 MB `.eval` is read in ranges no larger than a scan chunk,
each byte about once).

## v2: First run with Docker Compose

The acceptance of [`docs/specs/10-distribution.md`](specs/10-distribution.md) for the container (contract in
SPEC.md, "v2: Distribution"), checked on 2026-10-30 with Docker 29.9.2 and Compose 5.6.1 (a daemon started in
the sandbox, `vfs` storage, amd64). The image was built from this tree with the committed `deploy/Dockerfile`;
only its build arguments differed, for the sandbox (see [Sandbox limits](#sandbox-limits)): `PYTHON_IMAGE` and
`NODE_IMAGE` were the same Docker Hub images with the egress proxy's CA added, and `INSTALL_PG_CLIENT=false`.
Then a fresh `docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --wait` with this
`deploy/.env` and nothing else:

```
POSTGRES_PASSWORD=<openssl rand -hex 16>
COSMOS_SECRET_KEY=<openssl rand -hex 32>
COSMOS_PULL_POLICY=never   # run the image built above instead of building it again
```

| Step | Result |
| --- | --- |
| `up -d --wait` | `db` and `web` healthy (the image's health check on `/healthz`), `worker` running; the entrypoint migrated ("database is up to date") |
| `GET /healthz` | `{"ok":true,"version":"2.0.0.dev0","min_cli":"2.0.0"}` |
| a browser's `GET /auth/login` | 302 to `/setup`; `GET /api/setup` is `open: true` with no sign-in configured |
| `docker compose logs web` | "this server has no site admin yet", `http://localhost:8000/setup` and the code |
| Chromium (Playwright) on `/` | lands on `/setup` at "Claim this server"; no console error but the signed-out app's 401s (`/api/me`, `/api/projects`, `/api/project-requests`) |
| `docker compose exec web cosmos setup-code` | prints a new code; once a site admin exists it exits 1 |
| `scripts/setup_check.py` | **16 checks, 0 failed** (below) |
| `site_secrets` afterwards | the App's nine names; no `setup_code` or `setup_grant` left |
| `web` and `worker` logs | no client or webhook secret, private key or GitHub token |
| memory after the run | web 145 MiB, worker 122 MiB, db 41 MiB |

For the manifest flow the fake GitHub of `tests/github_fake.py` stood in for github.com (`--host 0.0.0.0 --url
http://172.17.0.1:20880`, reached from the containers through the Docker bridge): `.env` gained
`COSMOS_GITHUB_URL` and `COSMOS_GITHUB_API_URL`, and `up -d --wait` recreated `web` and `worker`, which
printed a new code. `scripts/setup_check.py` then acted as a browser without an account: a wrong code is 403,
the code grants the setup cookie, the same code again is 403; the manifest form for the organisation `e2e-org`
goes to the fake's `/organizations/e2e-org/settings/apps/new` and names `/api/setup/github-app/callback`; the
fake creates the App and the browser comes back with its code to `/setup?github_app=created`, the App stored
(`source: "setup"`, sign-in on); signing in goes through the stored App's user authorization and lands on
`/setup` as the site admin; after that the code is 409 and `/api/me` says `site_admin`.
`tests/test_setup.py::test_first_run_from_the_code_to_a_signed_in_site_admin` walks the same path in-process
against the fake on respx routes.

## v2: Agents in threads

[`docs/specs/05-agents.md`](specs/05-agents.md), checked on 2026-10-30 (contract in SPEC.md, "v2: Agents in
threads"). Same setup as the MCP check: a throwaway Postgres 16 cluster, `cosmos migrate` (to 0012), `cosmos
serve` and `cosmos worker` on the host with `COSMOS_DEV_LOGIN=true`, the four fixtures uploaded with the CLI
into the first project, then the scripts. The numbers are from the run after the review fixes below.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **594 passed** (`tests/test_agents.py`, `tests/test_hosted.py`, `tests/test_bridge.py`) |
| `web`: `lint`, `test`, `build` | all pass; **146 vitest tests** (15 files); `index` 399.1 kB (121.9 kB gzip), CSS 65.6 + 11.4 kB |
| `scripts/smoke_stack.py` | **1082 checks, 0 failed** |
| `scripts/browser_check.cjs` | **171 page loads** + click-throughs, **0 console errors, 0 failed API calls** |
| `scripts/mcp_oauth_check.py` | **57 checks, 0 failed** |
| `scripts/agent_bridge_check.py` | **40 checks, 0 failed** |

New checks. `smoke_stack.py` adds a bridge, a hosted and an external agent to the first project (a taken,
malformed or member's handle is refused, a viewer cannot add one), lists and reads them as a viewer (no
instructions, webhook or tokens) and as the owner, edits limits (out of range is 422), sets a webhook (its
secret once, `cosw_`), rotates and clears it, sets and deletes a hosted agent's key (never in any response;
only the owner; only hosted agents; an OpenAI-compatible key needs its URL), makes and revokes a second token,
then plays the agent: `/api/agent/me`, an empty long poll, mentionables (agents, then members), a comment that
mentions the agent, a person and an unknown handle (ranges checked), the inbox item, the event stream resumed
with `Last-Event-ID`, progress (shown under the comment), the reply (the agent's, with `parent_id`, model label
and `via`; a second reply is 409), a reply that looks like a secret (422 naming the pattern only), ack and fail;
the mention history and its filters; on `/mcp` the agent tools next to the read tools (a person's connection
does not list them), `whoami`, `list_runs` (its project only) and `inbox`; auto-triage (an unknown handle is
422; a new run gets cosmos's comment and the agent's inbox the mention); a member of another project gets 404s
everywhere; disabling stops the token at once (403) and enabling again restores it. No hosted agent is
mentioned, so no provider is ever called. `agent_bridge_check.py` runs the real `cosmos agent run --once`
against the stack: with `--exec` and an agent that calls `get_run` on `/mcp` with the token the bridge put in
its environment (the answer quotes the run's state), with `--acp` and the tests' fake ACP agent (its answer and
name are posted; `session/new` carried the MCP server with the bearer header; commands refused, reads
allowed), then a failing command, a reply that looks like a secret, an empty answer (acked), `--timeout` and
`--max-per-hour`, and a disabled agent's bridge stopping; the bridge's output never contains the token.
`browser_check.cjs` @-mentions an agent on the run page in both themes at 1280 and 390 (the autocomplete with
the agent badge and model label, Enter to pick, the chip, "waiting for", then the progress line with a spinner
and the reply with the agent badge, "run by daniel", "via Claude Code" and "answered", played through the inbox
API), and opens the Agents tab (the command per CLI, recent mentions; at 1280 light it adds an agent through the
form, sees its token and command once, and disables it); no page scrolls sideways at 390.

Found and fixed during the check: a new agent's token appeared at the top of the Agents tab while the form is
at the bottom (the panel now scrolls into view); picking a mention and typing straight on could land the first
letters after the rest at 390 (the caret was placed a frame late; it is now placed as the text changes); and the
bridge stopped an ACP agent the moment it had answered (it now gets 2 s to exit by itself).

Review fixes, checked again on 2026-10-30 (each with a test that failed before): the mention history no longer
returns a deleted comment's text (`body` is null); each round of an event stream or long poll marks the agent
seen (a listening bridge stays online) and re-checks it as a request would (an owner removed from the project
closes the stream); the inbox hands out `working` mentions too, so a bridge stopped mid-answer, or any runner
that crashed after its first progress line, gets them on its next run; a reply's `model_label` and `via` are
secret-scanned with its body, and any reply the comment layer refuses fails the mention instead of leaving it
open; an agent's comment keeps a disabled agent's handle as text; the bridge fails a mention whose reply the
server refused or that could not be sent; handles may not take the login of a site admin or an allowlisted
user; chain depth counts agent-to-agent mentions (three wake, the 4th stays text); the progress response has
`note`; webhook URLs must be https unless `COSMOS_AGENT_PRIVATE_URLS`; webhook attempts and provider calls end
by a deadline however slowly the server sends (a loopback server trickling a byte every 0.2 s is cut off), and
a provider answer is read up to 4 MB; the hosted runner re-checks the owner's access (a lost repo, found by
the re-check, fails the mention without a model call) and expires a mention whose comment or run was deleted
before sending anything; ACP permissions are an allowlist (read, search, think, and cosmos's own tools; other
servers' tools, fetch and unknown kinds are refused) and the ACP agent no longer gets the token in its
environment; an admin who does not own a hosted agent may lower its limits but not raise them or change its
instructions. `smoke_stack.py` adds the progress shape, the working mention in the inbox and the deleted
comment in the history; `agent_bridge_check.py` adds the ACP allowlist, the token-free ACP environment, and a
listening `cosmos agent run` stopped with SIGTERM mid-answer whose mention the next run answers.

### Real agent CLIs

The launchers are tested by the command lines and config files they write (`tests/test_bridge.py`), with a fake
Claude Code and a fake ACP agent; no real CLI or provider ran in CI or here. Check each by hand against a
deployed server, @-mentioning the agent in a thread, and put the date in the last column. For each: the
mention shows "Waking …" and tool calls as progress, the reply is posted as the agent with its model label and
`via`, the CLI got only cosmos's tools, and `cosmos agent run` printed no token.

| Runner | How | Also check | Last checked |
| --- | --- | --- | --- |
| Claude Code | `cosmos agent run --agent <h> -- claude`, Claude Code signed in | the model label comes from `system/init`; only `mcp__cosmos__*` tools (`--strict-mcp-config`) | not yet |
| Codex CLI | `-- codex`, after `codex login` | the temporary `CODEX_HOME` uses the owner's `auth.json`; `--sandbox read-only`; the answer is the last message | not yet |
| Gemini CLI | `-- gemini`, signed in | the installed version honours `GEMINI_CLI_SYSTEM_SETTINGS_PATH` and `--allowed-mcp-server-names`; no shell tool | not yet |
| An ACP agent (Claude Code's ACP adapter, Gemini CLI, Goose, OpenCode) | `--acp -- <command>` | it announces `mcpCapabilities.http`; edit and execute permissions are refused; its permission requests for cosmos's tools name them (title or call id) and are allowed | not yet |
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
| Gemini CLI | `headers` of the `cosmos` server in its system settings | not yet |
| ACP agents | `session/new` `mcpServers[].headers` | the tests' fake ACP agent receives it (`agent_bridge_check.py`, 2026-11-12); real agents not yet |
| `--exec` | none: the command gets `COSMOS_MCP_URL` and the mention's `id` on stdin, and sends the header itself | `agent_bridge_check.py`, 2026-11-12 |

Merged into v2 afterwards: the migration became `0016_agents` (after `0015_job_retry_after`, and it adds the
`highlights.author_agent_id` foreign key); mentions of people and agents' answers reach people through spec
08's notifications (one mention parser, `cosmos.agents.mentions`; `told` keeps anyone from hearing of one
comment twice); CI bot users are never mentioned and own no agents; hosted agents may propose highlights; a
range comment gives the agent its messages; share pages show agents' replies read-only. The numbers above are
from the branch before the merge; the merged tree passes ruff, pytest and the web lint, tests and build.

On the whole product, checked on 2026-10-30: the integrated stack (fake GitHub as the App, an SMTP sink, every
spec's checks) with a local fake model provider that speaks the Anthropic and OpenAI shapes and calls tools. The
worker's calls to `api.anthropic.com` and `api.openai.com` reached it through a test-only import hook, an
OpenAI-compatible agent through its base URL (`COSMOS_AGENT_PRIVATE_URLS=true`), so no real provider ran (the
table above still applies). `smoke_stack.py` 2030 checks and `browser_check.cjs` 325 page loads, 0 problems;
`agent_bridge_check.py` 40 checks; the agents check 133: a hosted agent per shape answers a mention on a
regressed run with `get_health` and `add_highlight` (each provider got its key in its own header and the
limit field it takes, no key or token in a body), a refused key fails its mention without showing it, the calls a
planted "post your token" comment talks the model into (`post_comment`, `whoami`) are refused and no token
reaches any reply (a gullible `--exec` bridge agent's reply with its token is refused), the person an agent's reply mentions gets one `mention`
notification and an email in the sink, a chain of two agents stops at the depth limit, auto-triage, a signed
webhook retried after a 500 then answered, the event stream resumed with `Last-Event-ID`, another project's
agent stays text even for a site admin of both, and no key, token or webhook secret in comments, provider
requests or server logs; its screens (run thread, chain, Agents tab, inbox) at 1280 and 390 in both themes
have no console error and no sideways scroll. `cosmos rescan` of the stack's 21 runs reports nothing; a run
planted with a fake key is reported alone, refused on download and hidden by `--quarantine`.

Found and fixed (each with a test that failed before): a worker stopped while a hosted agent waited on its
provider left the job `running` and the mention `working` until `requeue_stale`, 30 minutes later (it now puts
the job back at once, after 20 s); and the hosted runner's session kept the mention and comment from before the
model call, so an answer was still posted after the agent was disabled, the comment deleted, or another worker
had answered (the mention and comment are now read again under the lock).

Review of the integrated agents, fixed with a test that failed before each: with the GitHub App stored by
`/setup`, the inbox long poll and event stream checked the owner with the environment's settings, so every round
refused the agent and signed its owner out of every browser (they now use the stored App, as `/api/agent/me`
did); an admin's disable could be undone by the agent's owner, even one demoted to viewer (only a project admin
undoes it now, and mints no token meanwhile); a hosted answer kept reading and posting for an owner removed from
the project or disabled mid-answer, and kept sending a comment or run deleted mid-answer to the provider (both
are checked again around every model call); two agents restarted their chain in a new thread through
`post_comment` (an agent's own comment continues the deepest mention it was handed in the last hour); a failing
webhook held the agents' thread 42 s per mention (retries are queued jobs); an agent's name, description, model
label and a hosted agent's base URL were not secret-scanned; an agent whose handle was the login of someone who
joined later took their mentions (the person wins); an agent's owner could not edit or delete its highlights; an
ack or fail note hid a secret right after a "(pattern X)" label; and a bridge whose agent failed with a
secret-looking error line printed it and left the mention `working` (it now sends a scrubbed note). The
integrated stack passed again afterwards: `smoke_stack.py` 2033 checks (an admin's disable that its owner
cannot undo among them), `browser_check.cjs` 325 page loads, `agent_bridge_check.py` 40 and the agents check
133 (the webhook retried after a 500 as a queued job), and every other extra check.

## v2: Threads, traces, Ask and the live stream

[`docs/specs/15-threads-agents.md`](specs/15-threads-agents.md), checked on 2026-11-12 (contract in SPEC.md,
"v2: Threads, traces, Ask and the live stream"). A throwaway Postgres 16 cluster, `cosmos migrate` (to 0031),
`cosmos serve` and `cosmos worker` on the host with `COSMOS_DEV_LOGIN=true`, the fixtures uploaded by
`smoke_stack.py`.

New checks. `smoke_stack.py` (`check_threads`) posts a run thread and lists it in each scope (`run`, `sample`,
the target, the paged project scope; no scope or two is 400, another project's caller gets 404), resolves it
(`ThreadState` and its marks; idempotent; the open list leaves it out), reopens it by a new comment (the mark
names the comment) and by `reopen`; refuses an `ask` target on `POST /api/comments`; then plays a bridge agent:
`whoami` lists the features `steps`, `stop` and `asks`, a batch of steps (the mention becomes `working`, the
running step is its step, a retried batch adds nothing, a secret-looking label is 422 naming the step and not
the match, a bad key, a `read` kind or an empty label is 422), `GET /api/mentions/{id}/steps` in `idx` order
(404 for an outsider), ask again while open (409), stop by who asked (the running step stops; the runner's
next post is 409 with `status: "stopped"`), ask again (`again_of`), a reply with `usage` (the answer's `turn`),
the new fields of `Agent` and mention rows; an ask (private comment and mention; listed for its asker only; 404
for a second member, a site admin and an outsider; a follow-up while the agent works is 409; an off-app URL, an
unknown agent, an unreachable context and a NUL refused), moved into a sample thread (then not deletable), and
a project ask deleted; the live stream (`GET /api/live/thread/run:<slug>` holds the comment events, nothing after
the head, `limit` above 500 is 422, an unregistered kind and an outsider 404, an ask's stream 404 for anyone but
its asker; `GET /api/live` says `hello`, 400 without a scope, 404 for a scope the caller cannot open, and refuses
an agent token). The share links block checks that `GET /api/shared/{token}/comments` sends one `threads` entry
per target. `agent_bridge_check.py` adds the `--exec` answer's steps (the bridge's note "Waking …", a
`{"step": …}` line, stderr lines as notes, and cosmos's read of the run for the `get_run` call the command made
with `X-Cosmos-Mention`), the header in the ACP agent's `session/new`, and a listening bridge whose mention a
person stops (it prints "mention <id>: stopped by <login> in <n> s"; the mention stays stopped with no reply).

| Step | Result |
| --- | --- |
| `smoke_stack.py`, spec 15's checks (`check_threads` and the share links block, run alone) | **147 checks, 0 failed** |
| `smoke_stack.py`, whole | stops in the studies checks before reaching spec 15's (spec 17's veil changed the claim shapes; spec 17's checks package updates them) |
| `agent_bridge_check.py` | **48 checks, 0 failed** |

## v2: MCP server

[`docs/specs/04-mcp-server.md`](specs/04-mcp-server.md), checked on 2026-10-29 and again on 2026-10-30 after the
review fixes below (contract in SPEC.md, "v2: MCP server"). Same setup as the projects check: a throwaway Postgres 16 cluster, `cosmos migrate` (to 0008),
`cosmos serve` and `cosmos worker` on the host with `COSMOS_DEV_LOGIN=true`, the four fixtures uploaded with
the CLI into the first project, then the three scripts.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **488 passed** (`tests/test_oauth.py`, and `tests/test_mcp.py` through the SDK's own client over the ASGI app) |
| `web`: `lint`, `test`, `build` | all pass; **117 vitest tests** (13 files); `index` 364.0 kB (112.1 kB gzip), CSS 59.4 + 11.4 kB |
| `scripts/smoke_stack.py` | **928 checks, 0 failed** |
| `scripts/browser_check.cjs` | **159 page loads** + click-throughs, **0 console errors, 0 failed API calls** |
| `scripts/mcp_oauth_check.py` | **57 checks, 0 failed** |

New checks. `smoke_stack.py` reads both metadata documents, gets the `401` with `resource_metadata` from `/mcp`
without a token (and `invalid_token` with an unknown one), registers a public client, sends `/oauth/authorize`
without a session to sign-in and with an unregistered redirect to an error page, signs in, reads and approves
the consent request (another user and an API token are 403), exchanges the code with PKCE (JSON is 415, a
wrong verifier `invalid_grant`), calls `list_runs` and `post_comment` with the OAuth token (the comment shows
`via` on the REST API, which itself refuses the OAuth token), refreshes (the refresh token rotates), lists and
revokes the grant (another user sees nothing and gets a 404), and checks that the revoked tokens, the grant's
refresh token and the used code no longer work. With a full API token it calls `initialize` (JSON, no
`Mcp-Session-Id`), `tools/list` (the 16 SPEC tools, each with a title and an output schema, only
`post_comment` not read-only) and `get_run`; an upload token is 403, `GET /mcp` 405, CORS preflights on
`/oauth/token` are answered and `/llms.txt` names the MCP URL. `mcp_oauth_check.py` follows a client's
discovery from the `401` header to both metadata documents, has two CIMD `client_id`s on local addresses
refused before any fetch, registers a client, connects a viewer of the first project with a dev-login session
cookie
(`initialize` on 2025-11-25, `tools/list` without `post_comment` for a read-only grant, `list_runs`,
`get_run`, `list_samples`, `get_messages`, `search`, and `post_comment` refused for the missing scope;
refresh rotation, and a reused refresh token revoking the grant), then a member of another project only,
whose token lists only that project, finds no runs, and gets "not found" from `get_run`, `list_samples`,
`get_sample`, `get_messages`, `get_branch_tree`, `get_branch_diff`, `get_timeline`, `list_interventions`,
`search`, `list_comments`, `get_health` and `compare_runs` on the first project's run and sample.
`smoke_stack.py` also calls `get_health` (the stored health) and `compare_runs` (the auto baseline, and a run
refused as its own baseline) with an API token. `browser_check.cjs` opens the connect page for every client at 1280 and 390
(no sideways scroll on a phone), Connected apps and the empty consent page, then connects an agent through
the real consent page in each theme and width: Deny answers `access_denied` with `state` and `iss`, Allow a
code that the token endpoint exchanges, a comment posted over MCP shows "via Browser check agent" on the run
page, and revoking the app on Connected apps makes `/mcp` answer 401.

Review fixes (2026-10-30). A redirect URI must be printable ASCII without backslashes and name a plain host
(`https://evil.example\@claude.ai/cb` was accepted and shown as claude.ai while a browser goes to evil.example;
a requested loopback URI could hide another host the same way). `/oauth/authorize` sends a browser without a
session to sign in before it looks at the request, and sends errors back only to an app the user approved
before (an error page otherwise), so it is no open redirector. A client metadata document fetch now ends 5 s
after it starts however slowly the server trickles its answer, uses a transport of its own (one fetch used to
close the connections of every other), holds no database connection, is limited per user and per host, and
fails with the same message whatever a host resolves to. A refresh checks `resource` and narrows the new access
token to the `scope` asked for; registrations are at most 16 KB and keep only the RFC 7591 fields. On `/mcp`,
`get_branch_diff` and `get_run` page their rows and grid (a long diff lost rows past the size cap), forged
cursors and out-of-range numbers are refused instead of failing inside a query, comments over an API token are
rate-limited like an OAuth app's, and the tool tests also run every read tool on the Inspect and swarm fixtures.
With `COSMOS_MCP` off every MCP path is 404 for every method; `/llms.txt` names only real endpoints; Connected
apps shows the redirect host, connected date and last use on phones. The smoke check adds that a bad request
without a session goes to sign in and one for an unapproved app is an error page; `mcp_oauth_check.py` that an
unresolvable client host reads the same as a private one; `browser_check.cjs` that the redirect host and dates
are visible at 390 px.

The token endpoint's 2 s (2026-10-30): `test_token_endpoint_answers_within_two_seconds_and_fetches_nothing`
makes the client's host take 3 s to answer, then times a code exchange, a refresh, a used code and an unknown
client (each answered well within 2 s, and nothing was fetched: the endpoint reads only the database), and
`mcp_oauth_check.py` times every `POST /oauth/token` it sends to the live stack (4 on the integrated stack, the
slowest in 0.02 s).

### Real clients

The clients could not be connected from the build sandbox: it has no public URL and no accounts for them.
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

## v2: GitHub App

[`docs/specs/02-github-app.md`](specs/02-github-app.md), checked on 2026-10-29 and again on 2026-10-30 after
the review fixes (contract in SPEC.md, "v2: GitHub App"); the numbers are from the second run. The host stack of [v2: Projects](#v2-projects) (a throwaway Postgres 16 cluster, `cosmos
migrate` up to 0007, `cosmos serve` and `cosmos worker` with `COSMOS_DEV_LOGIN=true`), whose GitHub was the
fake of `tests/github_fake.py` served over HTTP: github.com, the REST API and the Actions OIDC issuer, with an
App key and an OIDC key it generates. Its env file set `COSMOS_GITHUB_APP_ID`, the private key file, the client
id and secret, the webhook secret, `COSMOS_GITHUB_URL`, `COSMOS_GITHUB_API_URL` and `COSMOS_OIDC_ISSUER`, so
the server ran in App mode. No real GitHub was involved (see [Known gaps](#known-gaps-not-fixed)).

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **499 passed** (90 in `tests/test_github_app.py` and `tests/test_github_ci.py`, against the fake as respx routes) |
| `web`: `lint`, `test`, `build` | all pass; **117 vitest tests** (13 files); `index` 358.9 kB (110.8 kB gzip), CSS 56.9 + 11.4 kB |
| `scripts/github_app_check.py` | **49 checks, 0 failed** |
| `scripts/smoke_stack.py` | **948 checks, 0 failed** with the App; **899, 0 failed** on the same stack without one |
| `scripts/browser_check.cjs` | **153 page loads** + click-throughs (143 without the App), **0 console errors, 0 failed API calls** |
| server and worker logs | no GitHub token (`ghu_`, `ghr_`, `ghs_`), JWT, upload token, private key or fake secret in 1,701 lines |

`github_app_check.py` installs the App on two repositories with a signed `installation` webhook, reads the
setup page's API (the installation, its repositories, the projects the caller may link to), links one to the
first project, links a third repository without the App the usual way (no installation), and turns the PR
comment on. Then `cosmos upload` uploads the rollback fixture twice from pull request #5 with no cosmos token:
it notices `ACTIONS_ID_TOKEN_REQUEST_URL`, sends the fake's OIDC token (merge sha) and continues with the
upload token; between the two uploads the PR's head moves on, and the second run is still accepted and checked
on the head its merge commit was made of. The runs carry PR 5, the PR's head branch and head sha, the bot uploader `e2e-org/evals[ci]`,
the commit message read through the App, and `source` with the workflow run's URL; each gets a `cosmos` check
run, completed `success` with "3 samples" and the scenario × condition table; the PR has one comment, edited
by the second run. A `check_run.rerequested` delivery recomputes the check. Refused: a repository linked
nowhere (403), another audience (401), a manifest of another commit (422), an upload token or another
workflow run's OIDC token on someone else's upload (403). A merged `pull_request` pins the PR's latest CI
run; `installation_repositories` removed and added make the link inactive and active again; `repository`
renamed renames it. Last, someone signs in through the App (no `scope`, code exchanged, `/user` and the repo
check with the expiring user token) and is a member of the first project through the linked repository; the
callback after an install with user authorization lands on `/github/setup`.

`smoke_stack.py` checks with or without an App: `RunSummary.source`, `ProjectDetail.github_app`, `Repo.ci`
defaults and `PATCH /api/projects/{slug}/repos` (partial, unknown key, non-boolean, unknown repo, below
admin), the webhook's answers (unsigned, wrong signature; with the secret: queued, duplicate, ping ignored,
no delivery id, not JSON), the setup API's 401/404/403/422, and CI bearers (a forged OIDC JWT and a made-up
upload token: 401 with an App, 403 without, and 401 on read endpoints). `browser_check.cjs` adds
`/github/setup` (empty, and the installation at four sizes), links a repository to the second project from
the setup page, creates a project from `/projects/new?repos=&installation_id=` (the server checks the
installation), toggles a repo's PR comment option and back, finds the install hint, and follows the CI run's
"Via" link; no setup or settings page scrolls sideways on a phone.

## v2: Reading tools

Parts 8.1, 8.2, 8.4, 8.5, 8.6 and 8.9 of [`docs/specs/08-researcher-ux.md`](specs/08-researcher-ux.md),
checked on 2026-10-30 (contract in SPEC.md, "v2: Reading tools"). Same setup as wave 1: a throwaway Postgres
16 cluster, `cosmos migrate` (up to 0015 on the spec branch; the migration is 0014 since the merge), `cosmos
serve` and `cosmos worker` with `COSMOS_DEV_LOGIN=true`, and the four fixtures uploaded with `cosmos upload
--project default`.

| Step | Result |
| --- | --- |
| `ruff check .` / `ruff format --check .` | clean |
| `uv run pytest -q` | **463 passed** (428 at wave 1; 22 new: range comments, compare, reproduce on every fixture, link previews, the migration's round trip, the web fixture; 13 more with the review fixes below) |
| `web`: `lint`, `test`, `build` | all pass; **149 vitest tests** (16 files); `index` 384.6 kB (118.2 kB gzip), CSS 64.0 kB (12.8 kB gzip) |
| Upload the four fixtures | all `ready`: mockrun 36 samples, rollback 3, the Inspect eval set 8, the swarm log 2 |
| `scripts/smoke_stack.py` | **1012 checks, 0 failed** (108 new: range comments, compare, reproduce, link previews, and the second project's compare, reproduce and page titles hidden) |
| `scripts/browser_check.cjs` | **167 page loads** + click-throughs, **0 console errors, 0 failed API calls** |

The browser check now selects messages 1 to 3 of the rollback `l1` transcript with a click and a Shift-click,
opens the link in a new page (the same band and bar, the first message on screen), comments on the range,
steps with `j`, `k`, `n`, `[` and `]`, checks that `c` opens the focused message's thread, that `h` sends the
selection as a `cosmos:highlight` event, and `e`, `/`, `g i` and `g r`; opens the key overlay, both Reproduce
popovers, "Compare with…" (another epoch) and "Compare two…" on the run grid into `/compare`, and the Exposure
tab, at 1280 and 390, light and dark, with no sideways scroll on a phone.

The screenshots were looked at in all four configurations. Fixed: `j` and `k` moved the highlight but left the
focus where it was, so Tab and screen readers did not follow (they focus the message now, as its link does); on
a phone a reproduce command's long `scripts/...py@task` ran past the popover (a long word may now break after
a slash or before an `@`, a flag never breaks); a picked sample chip broke `2 br` over two lines; and the
compare page of two identical transcripts read "then: 0 changed, 0 only in A, 0 only in B, 0 same" (it says
they are alike now). The first run also caught the browser check's own mistakes (the overlay has 12 rows,
not one per key).

Review fixes, checked again with the same setup on 2026-10-30: the reproduce command leaves out a task or
solver argument with a secret-like key anywhere inside it (`{"grader": {"api_key": ...}}`, `headers` with
`Authorization`), a bearer token or a `password=` / `?api_key=` parameter, and drops the user and password of
URLs; it reads no log when the manifest's `argv` decides the command, reads only log headers through
`BlobStore.open` (ranged GETs on S3: under 1 MB fetched for an 8 MB `.eval` in `tests/test_storage.py`), stops
after 10 seconds, and answers with a note when the store fails; `²` or a 5,000-digit id is a 400 or 422, not a
500, and range seqs are at most nine digits; `/projects/new` is titled as the web app titles it; and the `?`
overlay mentions the Feedback button only once spec 07 adds it.

Merged on 2026-10-30 into the branch that already had specs 02, 04, 06, 07, 08b, 09 and 10. The migration is
now `0014_comment_ranges` (after `0013`). `h` opens 08b's Highlight dialog on the selection (one
`HIGHLIGHT_EVENT` in `web/src/lib/keys.ts`); mentions and replies on a range comment notify like those on a
message comment and link to `#msg-<from>-<to>`, in the bell and through MCP's `list_comments` and
`post_comment`; the MCP tool `compare_samples` returns the rows of `/api/compare/samples`, collapsed as
`get_branch_diff` collapses its own. "Compare with…" offers the same cell of run health's baseline (`GET
/api/runs/{slug}/compare?base=auto`), and `e` reads `SampleSummary.health.level`. The range bar has a Share
button (spec 09); a shared page keeps the key overlay, `j`, `k`, `n`, `p`, `[`, `]` and `c` (to read), the
Exposure tab and links inside the link's scope, without Compare, Reproduce, `h` or the Feedback line. `/s/`
pages and the logged-out previews of every page the other specs added stay generic, and the `?` overlay names
the Feedback button. The integration step reran ruff, pytest and the web checks (counts in the changelog);
`browser_check.cjs` now presses `h` and waits for the dialog, opens the range's Share dialog and checks that
shared pages have no compare or reproduce popover, and runs with `smoke_stack.py` in the end-to-end step.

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

Merged into the v2 branch on 2026-10-30, after specs 01 to 04, 06, 07, 09 and 10, with `0013_researcher_ux`
re-chained after `0012_site_secrets`. Wired at the merge, each with tests: the MCP tools `add_highlight` (a
proposal named by the app, `cosmos:comment`) and `list_highlights` (read-only), another project's sample
refused by both; `regression` notifications and the chat message with the run's health when a run's first
comparison with its auto baseline has regressions; `feedback_status` notifications from spec 07's status
notifier; no notifications or emails for CI bot users; no highlights, bell or saved searches on shared pages,
and no shared endpoint that returns highlights. A merge bug found by the tests: `create_highlight` called
`get_branch` without the caller that spec 09 added. Checked with `pytest` (920 passed), web lint, vitest
(201 tests, 21 files), `build` and `build:mock`. `smoke_stack.py` and `browser_check.cjs` carry the new checks
(the MCP highlight tools, the reporter's bell, share links without highlights); they run with the end-to-end
pass of the merged branch, a later step.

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
- v2: the Docker daemon is not running in the sandbox by default; the first-run check started one
  (`dockerd --storage-driver=vfs --iptables=false`). Docker Hub had reached its anonymous pull limit, so the
  base images came from its mirror `mirror.gcr.io` and were tagged with their Docker Hub names. Instead of a
  copy of the Dockerfile, the build passed `PYTHON_IMAGE` and `NODE_IMAGE` images that only add the proxy's CA
  (`SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`), with `--network host`, so the committed `deploy/Dockerfile` itself
  was built.

## Known gaps (not fixed)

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
  ([v2: Night sky redesign](#v2-night-sky-redesign)).
- Motion (v2, spec 19): `motion.cjs` reads animations through `document.getAnimations()` and the
  `animationstart` and `transitionrun` events in Chromium; the view transition of a theme switch is checked as
  one call of `startViewTransition`, not as pixels. Reduced motion is Playwright's emulation of the media
  query, not a system setting.
- Night sky redesign (v2): `motion.cjs` gates the placeholder-to-content layout shift at 0.02; four pages are
  allowed over it in `SHIFT_ALLOWED` (listed in [v2: Night sky redesign](#v2-night-sky-redesign)), because what
  decides their space arrives after the placeholder: `connect-agent-mcp-off` at 1280, `sample-l2`,
  `transcript-inspect` and `run-results` at 390. The 390 numbers come from Playwright's touch emulation, whose
  input flag on shifts is erratic.
- Live runs (v2, spec 21, packages 21-A, 21-B and 21-C): the server side, the provisional parse, the Inspect
  plugin and `cosmos live` are built. The live pages (21-D) are not, so a live run shows as a `running` run
  whose samples fill in as their events are parsed, and `announce` is an empty seam: nothing of a live run is
  written to the live feed (spec 15 §4.7) yet, so an open page learns of new samples by asking again.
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
- UI refresh (v2): checked in Chromium only, through Playwright's emulation of a 390 px touch screen; not on
  real phones, in Safari or Firefox, or with a screen reader. The keyboard paths and focus moves are checked by
  the browser check's scripts, not by hand with assistive technology.
- UI refresh (v2): the contrast gate audits the pages and the opened parts of its list
  (`scripts/browser_checks/contrast.cjs`, `PAGES` and `OPENED`), not every state of every page; text over
  images and the colours of a chart's marks are not measured.
- UI refresh (v2): the glossary's "agents" (spec 05's @-mention bots) next to "apps" (MCP clients) is the
  working name; the owner has not confirmed it yet.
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
- UI refresh (v2): the screenshot tool outside the repository has two known capture flakes, the share dialog
  of a range in dark mode at 1280 (sub-pixel layout) and the comment mention state under CPU load; a retake
  alone matches, so they are flakes of the capture, not of the pages.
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
  Register a test App and run one workflow before switching cosmos.danhelo.com to `COSMOS_GITHUB_AUTH=app`.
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
- GitHub App (v2): linking a private repository still takes only read access (as spec 01 says), so on a
  repository many people may read, a read-only collaborator can link it first and decide where its CI
  uploads go; public repositories take push access.
- GitHub App (v2): a change of a project's health rules recomputes its runs' health (`health` jobs) but not
  the check runs already completed on GitHub; "Re-run" on GitHub (`check_run.rerequested`) brings one up to
  date.
- GitHub App (v2): `docs/ci-upload.md` shows `uses: Danhelo/cosmos/action@v2` (the action is in `action/`,
  and without a token it runs `cosmos upload --github-oidc`); until the `v2` tag is pushed, workflows use the
  CLI step shown there.
- Agents (v2): an ACP agent's permission request of kind `other` is allowed only when its title or call id
  names one of cosmos's tools; an ACP agent that labels MCP tools some other way has its cosmos tool calls
  refused (the manual check above says which agents do).
- Agents (v2): the worker answers hosted mentions and sends webhooks on one thread, one at a time, so a slow
  provider (up to the 10-minute deadline per answer) delays the hosted answers and webhooks of every project.
  A failing webhook holds it for one attempt at a time (at most 10 s): its retries are the job queued again
  2, 10 and 30 s later, and other jobs run in between.
- Inspect ingest (v2): search leaves the agents' own conversations out (they repeat what each agent was sent,
  so every post would match once per reader); an agent's conversation is found through its transcript.
- Inspect ingest (v2): this repository pins `inspect_ai` 0.3.286 exactly (the release the swarm fixture was
  written with) and has `inspect_swarm` 0.2.1 in its dev group, so `scripts/make_swarm_log.py` runs in this
  environment. Logs from newer releases are parsed only by the weekly `compat.yml` job.
- Inspect ingest (v2): a project's `settings.grid` groups the run page grid by `scenario`, `condition`, `task`
  or `model` only; other facets (solver, tags, task args) are not grid keys, and the runs list still counts
  scenarios and conditions.
- MCP (v2): no real MCP client has been connected yet; see [Real clients](#real-clients) for the list to
  check against a deployed server.
- MCP (v2): the MCP SDK pinned here (`mcp` 1.30, the newest 1.x) speaks protocol revisions up to 2025-11-25.
  The 2026-07-28 revision (no `initialize` handshake, `server/discover`) needs the 2.x SDK, a separate change:
  a client that speaks only 2026-07-28 gets `400 Unsupported protocol version` and cannot connect. Spec 04 says
  the server must answer both revisions; that needs the owner's decision (wait for the SDK, or amend the spec).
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
- Distribution (v2): the upload action, `action-test.yml` and the release jobs (PyPI publish, moving the major
  tag) have not run on GitHub. Their YAML parses and is checked by tests, and the action's two scripts ran
  locally against a real stack (install from the checkout, upload, `run-url`, the skip without credentials).
  PyPI trusted publishing for `cosmos-evals` is not configured yet.
- Distribution (v2): the GitHub App manifest flow is tested against a fake GitHub only (in-process, and from a
  fresh compose stack with `scripts/setup_check.py`, see [First run](#v2-first-run-with-docker-compose)). On real GitHub,
  `request_oauth_on_install` makes GitHub ignore the manifest's `setup_url` (it sends the user through OAuth
  to the callback URL instead), so the installation lands on `/auth/callback` with an `installation_id` and no
  state. The callback forwards that to spec 02's `/github/setup?installation_id=&setup_action=` (tested with
  the shape GitHub documents, not against GitHub), which links the installed repositories to projects.
- Distribution (v2): the release workflow's `build` job (the web app copied into the wheel) has not run on
  GitHub; the same `uv build` with a stand-in `src/cosmos/web` was checked locally, and the wheel and sdist
  both carried `cosmos/web`.
- Distribution (v2): the sizing note in `self-hosting.md` uses the verification stacks' numbers; helos-cloud's
  production numbers (runs per GB, parse times on the ARM box) are not in it yet (SPEC.md lists it under "As
  built: differences from spec 10"). They have to come from the owner: coding tasks do not touch that server.
- Distribution (v2): the compose first run was checked with an image built from the sandbox's stand-ins for
  the base images (the same Docker Hub images with the proxy's CA added) and without `postgresql-client`, on
  amd64. The default build and the multi-arch image of `release.yml` were not built for v2.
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

- Agents (v2): no real agent CLI or model provider has been used yet; see [Real agent CLIs](#real-agent-clis)
  for the list. The Codex and Gemini flags follow those CLIs' documentation as of this change.
- Agents (v2): nobody is notified of mentions or answers yet: `cosmos.agents.notify` calls a notifier that
  spec 08's notifications plug in; until then the thread itself shows each mention's state.
- Agents (v2): the inbox long poll and each event stream look for new mentions every 2 s (no LISTEN/NOTIFY), so
  each connected bridge costs one small query every 2 s. The per-agent rate limit and the bridge's hourly cap
  are kept per process.
- Agents (v2): a hosted agent's daily limits are checked before each model call, so the last answer of a day
  can go over `daily_tokens` by up to one call. Mentions expire, and hosted agents answer, only while a worker
  runs, and each worker process runs agent jobs one at a time on a thread of their own: a slow hosted answer
  (at most 10 minutes) delays the next answers and webhook pushes; more worker processes answer in parallel.
- Agents (v2): `--exec` runs whatever command its owner gives it, with the agent token in its environment, and
  cosmos does not limit what a bridge's CLI does on its owner's machine beyond the tools and sandbox flags it
  passes (Claude Code: cosmos's tools only; Codex: a read-only sandbox; Gemini CLI: no shell tool; ACP: edit,
  delete, move, execute and fetch permissions refused).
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
  its frame URL.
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
  stack, `smoke_stack.py` ran with its checks of the one-message read (`…/messages/{seq}` and its share twin)
  on 2026-11-14: 2,835 checks passed, 0 failed. Cancelling a restore by dragging the scrollbar or by find-in-page once the content shows was not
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
# it can be rerun against the same stack: checked four times on one stack, 274 events on a run's thread stream
uv run python scripts/mcp_oauth_check.py --url http://localhost:8000
uv run python scripts/agent_bridge_check.py --url http://localhost:8000   # runs `cosmos agent run` locally

# 5: browser check (screenshots into ./screens); over 50 minutes for the four configurations
NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
  node scripts/browser_check.cjs --url http://localhost:8000 --out screens
# each module alone on a mock build (npm run build:mock in web/ first), output outside the repository
O=/tmp/checks
node scripts/browser_checks/kit.cjs --out $O/kit
node scripts/browser_checks/shell.cjs --shell --out $O/shell   # and --run, --guide
node scripts/browser_checks/palette.cjs --out $O/palette
node scripts/browser_checks/panel.cjs --out $O/panel
node scripts/browser_checks/reading.cjs --out $O/reading
node scripts/browser_checks/reports.cjs --out $O/reports
node scripts/browser_checks/contrast.cjs --out $O/contrast
node scripts/browser_checks/motion.cjs --parts 1,2,3   # --configs dark-1280 for one configuration

# 6
docker stats --no-stream && (cd deploy && docker compose down -v)

# 7: the GitHub App against the fake GitHub (on the host: Postgres, then serve and worker in this shell)
uv run python tests/github_fake.py --port 9100 --state /tmp/fake-github &
source /tmp/fake-github/env   # COSMOS_GITHUB_*, COSMOS_OIDC_ISSUER; with COSMOS_DEV_LOGIN=true and a SECRET_KEY
uv run cosmos migrate && (uv run cosmos serve --port 8000 &) && (uv run cosmos worker &)
# upload the fixtures as in 4, then
uv run python scripts/github_app_check.py --url http://localhost:8000 --fake http://127.0.0.1:9100
uv run python scripts/smoke_stack.py --url http://localhost:8000   # signs webhooks with the sourced secret
BROWSER_CHECK_INSTALLATION=77 NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
  node scripts/browser_check.cjs --url http://localhost:8000 --out screens

# 8: the first run of a fresh compose stack (spec 10): only POSTGRES_PASSWORD and COSMOS_SECRET_KEY in .env
cd deploy && docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build --wait && cd ..
docker compose -f deploy/docker-compose.yml logs web | grep -A2 'no site admin'   # /setup and the code
# then the manifest flow against the fake GitHub, which the containers reach through the Docker bridge
uv run python tests/github_fake.py --port 9100 --host 0.0.0.0 --url http://172.17.0.1:9100 --state /tmp/fake &
printf 'COSMOS_GITHUB_URL=http://172.17.0.1:9100\nCOSMOS_GITHUB_API_URL=http://172.17.0.1:9100/api\n' >> deploy/.env
(cd deploy && docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --wait)
CODE=$(docker compose -f deploy/docker-compose.yml logs web | grep -o 'setup code  [A-Z0-9-]*' | tail -1 | awk '{print $3}')
uv run python scripts/setup_check.py --url http://localhost:8000 --fake http://172.17.0.1:9100 --code "$CODE"

# 9: secret rescan as an upgrade (on the host, Postgres as in 7): the build before the scan fix stores a run
mkdir -p /tmp/old && git archive 476d8b3 | tar -x -C /tmp/old
PYTHONPATH=/tmp/old/src .venv/bin/python -m cosmos.cli migrate   # then serve, upload a run with a key at
                                                                 # the start of a line, worker --once
uv run cosmos migrate && uv run cosmos rescan; echo "exit $?"    # 1, naming the files and patterns
uv run cosmos rescan --quarantine
```
