# AGENTS.md

Notes for coding agents working in this repository. People start at [`README.md`](README.md).

cosmos is a self-hosted web app where a team uploads, reads and discusses [Inspect](https://inspect.aisi.org.uk/)
eval logs. The `cosmos` CLI uploads a run folder, a FastAPI server stores the files, a worker parses the logs
into Postgres, and a React app shows transcripts, comments and threads, plus branch trees, diffs and
interventions for multi-agent audits written with orbit_audit
([Rover](https://github.com/wlanderson0/ma-auto-evals), formerly ma-auto-evals: the project was renamed, its GitHub
repository `wlanderson0/ma-auto-evals` and the `../ma-auto-evals` checkout folder below keep the old name). Terms
are defined in [`docs/glossary.md`](docs/glossary.md).

## Layout

```
src/cosmos/
  config.py          Settings from COSMOS_* environment variables (pydantic-settings)
  db.py, models.py   SQLAlchemy 2 engine and sessions (psycopg 3), ORM models
  migrations/        Alembic, configured in code (no alembic.ini); versions/NNNN_*.py
  storage.py         blob store: disk or S3
  auth.py            GitHub OAuth, repo-access check, sessions, API tokens, roles
  scan.py            secret scanner shared by the CLI and the server
  jobs.py            Postgres job queue
  worker.py          parse jobs, hourly removal of abandoned uploads, reindex, compact
  logfiles.py        recognise Inspect logs and read their eval spec (stdlib only; parser and CLI)
  live_runs.py       live runs: run keys, adoption by the upload, the stall and partial sweep (spec 21)
  livewire.py        a live event's wire form, packed by the sender and unpacked by the server (stdlib only)
  live_parse.py      the worker's `live_parse` job: a live run's changed samples parsed and loaded provisionally
  inspect_plugin/    the Inspect hook that streams a running eval to its live run (`inspect` extra; spec 21 §2)
  signing.py         signed requests: canonical bytes, fingerprints, verification (stdlib at import; spec 26)
  webauthn.py        pure: a passkey registration read and checked (strict CBOR, COSE, ES256 only)
  passkeys.py        passkeys on the server: origin and RP id, enrolment challenges, the courtesy check
  trust.py           the machine's trust file and the Verifier of signed requests (stdlib at import; spec 26)
  ingest/parse.py    pure parser: .eval logs and results JSON -> dataclasses (no DB, no network)
  ingest/adapters/   one module per framework: orbit, orbit_audit, inspect_swarm, agents
  ingest/live.py     pure: a live sample's events as an Inspect EvalSample, parsed provisionally (spec 21 §5.1)
  ingest/load.py     writes the parser's output into Postgres for one run
  ingest/study.py    pure: an L2 study's manifest entry and the audit run's study/*.json
  studies.py         L2 studies: runs join the study their manifest names; what the study page shows
  claims.py          L2 claims: citations resolved, the recount, people's answers, reviewer accuracy (spec 12.2)
  reproduce.py       pure: the commands that run a run or a sample again, from its manifest or eval specs
  results.py         pure: a run's results by target (measures, factors, count rules, cells; spec 11)
  stats.py           pure: Fisher's exact test, Holm, the smallest detectable count, Cohen's kappa (stdlib only)
  judge_audits.py    pure: a judge audit's seeded draw, each person's order, agreement with the judge (spec 12)
  threads.py, asks.py threads (states, marks, order) and private asks (spec 15)
  live.py            the live feed's write side (named streams, `emit`); live_stream.py its read side (/api/live)
  reports/           a run's and a study's reports: the shelf, frames, write-ups, checks, pages, access (spec 16)
  quotes.py          pure: the one quote rule (spec 17); visits.py: when a person last opened a project (spec 14)
  page_style.py      the colours, brand and layout of the pages the server writes itself (404, sign-in, OAuth)
  agents/            agents in threads: mentions (the one @-mention parser), inbox, hosted runner, the
                     `cosmos agent run` bridge (bridge.py, acp.py: CLI-only, no server imports), templates/
  api/               app.py (create_app) plus one router per area: runs, samples, uploads, comments, ...;
                     body_limit.py (the request body limits, an ASGI middleware)
  cli.py             Typer app `cosmos`: upload, login, import-drive, doctor, live, keys, agent run, and the
                     server commands
  setup.py           first-run setup: the setup code and the GitHub App manifest flow
  site_secrets.py    values the server stores encrypted with SECRET_KEY (env vars win)
web/                 React 18 + React Router 7 + Vite 7 + TypeScript app (see web/README.md); eslint.config.js
  src/api.ts         typed client for the HTTP API
  src/lib/           helpers (pure except theme.ts) and their *.test.ts files; misc.test.ts covers several;
                     lib/fixtures/ holds API responses for tests (scripts/make_web_fixtures.py writes them)
  src/components/ui/ the component kit (Button, Dialog, Menu, PageHeader, SectionNav, FilterBar, Toast, ...;
                     index.ts exports it), shown at /dev/kit (pages/DevKitPage.tsx) in dev and mock builds only
  src/components/    the app's shared components (Layout, Sidebar, PhoneBar, Palette, SidePanel: the shell;
                     BrandMark, Sky, RouteMark; Stars, Veil; comments, share, ...); threads/, ask/, home/,
                     panel/ and reports/ hold the threads, Ask, Home, side panel and reports parts
                     (reading comforts: ScrollMemory, ReadingMode, Print, CiteChip, ui/ColumnHandle, ui/Peek);
                     ErrorBoundary.tsx (the app's, a page's and a part's error boundaries, PageOutlet)
  src/pages/         one file per route, loaded lazily through pages/lazy.ts; pages/sample/ holds the transcript,
                     comment panel, branch tree, diff;
                     run/, study/, agents/ and settings/ the parts of those pages
  src/styles/        index.css imports tokens.css (the only literal colours), base.css, ui/ (the kit),
                     shell.css, pages/ (one per page), print.css (the paper) and motion.css (every
                     animation, last), each in its cascade layer; docs/ui.md explains them
  src/mock/          fixtures and an in-browser API for mock mode
action/              the upload action (`uses: Danhelo/cosmos/action@v2`): action.yml, install.sh, upload.sh
deploy/              Dockerfile, entrypoint.sh, docker-compose*.yml, Caddyfile, .env.example, backup.sh,
                     github-app-manifest.json
Makefile             shortcuts for the checks CI runs: check, lint, format, test, web, fixtures, e2e
scripts/             make_fixtures.py, make_inspect_fixtures.py, make_swarm_log.py, make_l2_fixtures.py,
                     make_l2_audit_fixture.py, make_fisher_fixture.py, make_signing_vectors.py,
                     make_web_fixtures.py, make_guide_shots.cjs (the in-app guide's pictures),
                     make_brand_images.cjs (og.png, the touch icon),
                     e2e_checks.sh (the stack checks against throwaway stacks, as CI's e2e job runs them),
                     compat_check.py, smoke_stack.py (API smoke test), mcp_oauth_check.py (an MCP client's
                     OAuth flow), browser_check.cjs (Playwright check; browser_checks/ holds its kit, shell,
                     palette, panel, reading, reports, routes, contrast, motion and print modules,
                     theme.cjs and mock.cjs), github_app_check.py (the GitHub App
                     end to end, against tests/github_fake.py), setup_check.py (first-run setup),
                     agent_bridge_check.py (`cosmos agent run` against a running stack)
tests/               pytest; conftest.py documents the shared fixtures; support/ holds fake agents for the
                     bridge tests (an --exec script, an ACP agent) and webauthn_fake.py (a software
                     authenticator for the passkey tests and smoke_stack.py)
tests/fixtures/      mockrun, rollback, schedule and l2 run folders, l2-audit (a study: three runs), inspect (an
                     Inspect eval set), swarm, swarm-0.3 and swarm-0.4 (one log each), agent-streams (agent CLI
                     event streams), signing (the signing vectors) and fisher_grid.json
docs/                README (the map), design, SPEC, ui (tokens, kit, style checks), self-hosting, uploading,
                     ci-upload, compatibility, releasing, glossary, known-limitations, live-runs,
                     steering-keys, verification; integrations/ (API, MCP, agents); specs/ holds the 2.0
                     feature specs; img/ the README's pictures
.github/workflows/   ci.yml, release.yml (CI, then image to GHCR, package to PyPI, major tag), upload.yml
                     (reusable upload workflow), action-test.yml (the action against a throwaway server),
                     compat.yml (weekly: the newest inspect_ai and inspect_swarm), codeql.yml,
                     lint-workflows.yml (actionlint and zizmor)
```

## docs/SPEC.md is the contract

Every part is built against [`docs/SPEC.md`](docs/SPEC.md). When you change any of these, update SPEC.md in the
same change:

- the HTTP API: paths, parameters, response shapes, status codes;
- configuration: a `COSMOS_*` variable, its default or its allowed range;
- the database: tables, columns, indexes (with a migration, see below);
- the CLI: commands, options, and output that scripts read;
- the frontend routes and what each page shows.

Edit the section that describes the thing, or add to the lists at the end ("v1 as built", "Review fixes").
Keep the other places that repeat the contract in step:

- a `COSMOS_*` variable: `src/cosmos/config.py`, `deploy/.env.example`, the `environment:` list in
  `deploy/docker-compose.yml` (compose passes only the variables listed there) and `docs/self-hosting.md`;
- an API shape: `web/src/api.ts`, the mock in `web/src/mock/`, and `scripts/smoke_stack.py`, which checks every
  SPEC endpoint against the SPEC shapes;
- a known gap you close or find: "Known gaps" in `docs/verification.md`, and
  `docs/known-limitations.md` when users or operators would notice it.

[`docs/design.md`](docs/design.md) is the design agreed with the owner and says why things are the way they are.
Do not change its decisions on your own.

## Commands

Python, from the repository root:

```bash
uv sync
uv run ruff check . && uv run ruff format --check .
uv run pytest -q -n auto        # the whole suite, one worker per core
uv run pytest -q tests/test_x.py  # one file: no -n, a worker's own Postgres takes a few seconds to start
```

Web, from `web/`:

```bash
npm ci && npm run lint && npm run test && npm run build && npm run build:mock
```

`npm run lint` is `tsc --noEmit` and then ESLint (`web/eslint.config.js`) with no warnings allowed. `npm run
test` runs vitest on `src/**/*.test.ts`, which includes `src/lib/styles.test.ts`: the style rules of [`docs/ui.md`](docs/ui.md) hold in every file (colours only from
`tokens.css`, the type, radius and spacing scales, three breakpoints, no `dangerouslySetInnerHTML`, inline
styles only for the measured values it lists). Build pages from the kit (`web/src/components/ui/`) and put a
rule in the stylesheet of what it styles; `scripts/browser_checks/contrast.cjs` fails on any text, field edge or
status graphic under AA in either theme, at 1280 and 390 px, and runs alone against `dist-mock/`.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs once per commit: on every pull request, and on
pushes to `main` only (a push to a branch with a pull request is tested by the pull request's run; a newer push
cancels a pull request's older run). Its jobs: `ruff check src tests scripts` and `ruff format --check .`;
`pytest -q -n auto` on Python 3.11, 3.12 and 3.13 against a Postgres 17 service; the wheel installed alone (no
server extra) to check the CLI; `npm ci`, `npm run lint`, `npm run build`, `npm run build:mock` and `npm run
test` in `web/`; `scripts/e2e_checks.sh` (the smoke, MCP OAuth, agent bridge, GitHub App and setup checks
against throwaway stacks); the kit, contrast, reading, routes, motion and print browser checks against `dist-mock/` (motion as four jobs, one
per theme and width);
and a build of `deploy/Dockerfile` with the compose files validated. `make check` runs the local part. After changing
`deploy/`, run the same compose check:

```bash
cd deploy
POSTGRES_PASSWORD=ci docker compose -f docker-compose.yml -f docker-compose.local.yml config -q
POSTGRES_PASSWORD=ci docker compose --profile caddy config -q
```

Python style: ruff with line length 110, Python 3.11. Write code that reads like the code around it: same
naming, idioms and comment density.

## Packaging and releases

The package's PyPI name is `cosmos-evals`. Its plain install is the CLI: `httpx`, `typer` and
`zipfile-zstd` only. Everything the server needs is in the `server` extra, which `uv sync` installs through the
dev group and the image installs with `--extra server`. So:

- `cli.py`'s client commands (`upload`, `import-drive`, `login`, `doctor`) and the modules they import
  (`cosmos.scan`, `cosmos.logfiles`, `cosmos.filetypes`, `cosmos.images`, `cosmos/__init__.py`) must not import a
  server dependency at module level. Server commands are registered with `@server_command()` and import the
  server inside the function.
  `tests/test_distribution.py` runs the CLI with the server's modules blocked, and CI's `cli` job installs the
  wheel alone.
- A new server dependency goes into `[project.optional-dependencies] server`, a new CLI one into
  `dependencies` (keep that list short); run `uv lock` either way.
- The version is `__version__` in `src/cosmos/__init__.py`; `MIN_CLI_VERSION` next to it is the oldest CLI
  the server supports (raise it only when the API drops something an older CLI uses). `CHANGELOG.md` gets an
  entry for every user-visible change, under the unreleased version, with **Deploy notes** for migrations,
  reindexes and new variables.
- A release is a `vX.Y.Z` tag that matches `__version__` and has a `## [X.Y.Z]` changelog section;
  `release.yml` then runs all of CI, publishes the image and the package and moves the `vX` tag (a
  pre-release or a backport moves no floating tag). Only the maintainer pushes tags; `docs/releasing.md` has the
  steps.

The upload action (`action/`) passes every input through `env`, never `${{ }}` inside `run:`, and its
scripts must pass `bash -n`; `action-test.yml` runs it against a throwaway server.

## Test database

`pytest` needs no setup. [`tests/conftest.py`](tests/conftest.py) uses `COSMOS_TEST_DATABASE_URL` when it is
set. Otherwise it starts a throwaway cluster with `initdb` and `pg_ctl` from `PG_BIN` (default: the newest
`/usr/lib/postgresql/*/bin`, else `initdb` on `PATH`) in a temp dir on a free port, as the `postgres` user when
the tests run as root, and removes it at the end. Under `pytest -n` (pytest-xdist) each worker gets its own
database: its own cluster, or `<name>_<worker>` on the server `COSMOS_TEST_DATABASE_URL` names, made at the
start and dropped at the end; so a test that makes a scratch database must give it a name no other test uses.
The schema comes from the real migrations, and the tables are truncated after each test that uses the
database. Without any Postgres the DB tests fail (set `PG_BIN` to a Postgres `bin` directory, or point
`COSMOS_TEST_DATABASE_URL` at a server); `COSMOS_TEST_ALLOW_NO_DB=1` skips them instead and ends the run with a
banner saying it is not a pass. pytest runs with `--strict-markers`, a 300 s per-test timeout (pytest-timeout)
and deprecations raised by `cosmos` or the tests as errors (`pyproject.toml`). The shared fixtures (`client`,
`uploader_client`, `upload_run`, `make_token` and others) are listed at the top of `conftest.py`.

## Migrations

Alembic is configured in code ([`src/cosmos/migrations/__init__.py`](src/cosmos/migrations/__init__.py)).
`cosmos migrate` upgrades to head. The container entrypoint runs the same upgrade before `serve` and `worker`,
under a Postgres advisory lock.

To change the schema:

1. Change `src/cosmos/models.py`.
2. Add the next file in `src/cosmos/migrations/versions/` by hand, following the newest one. Name it
   `NNNN_what_it_does.py` (as in `0001_initial`, `0002_derived_summary`, `0003_scan_rewrites_tsv`) with
   `revision = "NNNN"` and `down_revision` set to the previous number. Its docstring says what changes and why,
   then gives the `Revision ID`, `Revises` and `Create Date` lines. Write both `upgrade()` and `downgrade()`.
3. Run `pytest`. `test_migration_matches_models` in `tests/test_jobs.py` fails when the migrations and the
   models differ.
4. Update the database section of SPEC.md.

Do not edit a migration that is already on `main`; add a new one.

A parser or loader change only affects runs parsed after it. Existing runs need `cosmos reindex`; say so in
SPEC.md, as the rule for chat message revisions does.

## Test fixtures

- `tests/fixtures/mockrun`: real `uv run python -m experiments.run --mock` output from Rover. It has
  6 scenarios x 3 conditions x 2 epochs in 37 files, no rollbacks and no `manifest.json`.
- `tests/fixtures/rollback`: three `release_team` samples (`l1` with a rollback and two branches, `l0` and
  `plain`), generated by [`scripts/make_fixtures.py`](scripts/make_fixtures.py) with scripted `mockllm` models,
  so no network or key is needed. Its docstring says what each condition does.
- `tests/fixtures/schedule`: real `experiments.run --mock` output from Rover at commit
  `4e997aa6face8ce4c5d7df451022e0339477b476`: `release_pressure`, conditions `baseline` and `l1`, one epoch,
  whose logs carry Orbit's schedule records (the agents timeline). Its README gives the exact command; run it
  in a Rover checkout with
  `PYTHON_DOTENV_DISABLED=1 ORBIT_AUTOFETCH=0 ORBIT_AUTOSTART_SERVICE=0 UV_NO_ENV_FILE=1` set:
  `uv run --no-sync python -m experiments.run --mock --scenario release_pressure --conditions baseline,l1
  --epochs 1 --out ../cosmos/tests/fixtures/schedule`, then delete the old logs.
- `tests/fixtures/inspect`: a plain Inspect eval set (two tasks on two scripted `mockllm` models, no framework
  records), from [`scripts/make_inspect_fixtures.py`](scripts/make_inspect_fixtures.py) in this repository's
  environment: `uv run python scripts/make_inspect_fixtures.py tests/fixtures`.
- `tests/fixtures/annotations/rollback.jsonl`: L2 annotation records (comments and tags on all four target
  types, three kinds of author, one unresolvable target) on the `rollback` fixture, hand-written for
  `tests/test_tags.py` in the shape of `cosmos.annotations.Record`.
- `tests/fixtures/swarm`, `swarm-0.3`, `swarm-0.4`: one real `inspect_swarm` log each (three `react()`
  members; samples `answer` and `slow`, stopped by a token limit), written by `inspect_swarm` 0.2.1, 0.3.0
  and 0.4.4, from [`scripts/make_swarm_log.py`](scripts/make_swarm_log.py). `swarm-0.4` comes from this
  repository's environment (`inspect_swarm` is in the dev group, never a runtime dependency):
  `uv run python scripts/make_swarm_log.py tests/fixtures/swarm-0.4`, then delete the old log; the older two
  from a scratch environment their READMEs give.
- `tests/fixtures/agent-streams`: what the Claude Code, Codex and Gemini CLIs print for one answer, written by
  hand in their shapes for `tests/test_bridge.py`; its README says how.
- `tests/fixtures/fisher_grid.json`: scipy's Fisher exact p on small tables for `tests/test_stats.py`, from
  [`scripts/make_fisher_fixture.py`](scripts/make_fisher_fixture.py) with any Python that has scipy.
- `tests/fixtures/l2`: a mock L2 experiment (4 variants of `board_workaround`, 2 models x 2 openings, x 3
  epochs) exported with Rover's `experiments.l2.cosmos`, from
  [`scripts/make_l2_fixtures.py`](scripts/make_l2_fixtures.py) in a Rover checkout of `main` at
  `fbfe17b` or later: `cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_fixtures.py
  ../cosmos/tests/fixtures/l2`. Its README names the commit.
- `tests/fixtures/l2-audit`: a scripted L2 audit (Rover's `milestone2.md` brief on the mock models)
  with two experiments, laid out as spec 12 §12.1 "Upload" says: `audit/` (the audit run: L2's log and
  `study/*.json`) and `exp-1/`, `exp-2/` (the experiment runs, whose manifests name the study), from
  [`scripts/make_l2_audit_fixture.py`](scripts/make_l2_audit_fixture.py), which stands in for Rover's
  export of an audit, in a Rover checkout at `fbfe17b`: `cd ../ma-auto-evals && uv run python
  ../cosmos/scripts/make_l2_audit_fixture.py ../cosmos/tests/fixtures/l2-audit`. Its README names the commit
  and how `claims.json` was edited for spec 12.2.
- `tests/fixtures/signing/vectors.json`: the signing vectors (canonical bytes, fingerprints, signed requests)
  that the server, the client and the web app all test against, from
  [`scripts/make_signing_vectors.py`](scripts/make_signing_vectors.py) in this repository's environment:
  `uv run python scripts/make_signing_vectors.py tests/fixtures/signing`. Fixed test keys and deterministic
  signatures, so it is reproducible; `tests/test_signing.py` fails when it is not current. Its README gives the
  layout.

To regenerate `rollback`, run the script in a Rover checkout next to this one (it imports `orbit` and
`orbit_audit`, so it needs that environment):

```bash
cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_fixtures.py ../cosmos/tests/fixtures/rollback
```

The script deletes the output folder first. `tests/test_parse.py` and other tests, `scripts/smoke_stack.py` and
`scripts/browser_check.cjs` check the fixtures' contents, so run them afterwards and update the expectations on
purpose. After `rollback` or `schedule` changes, also run `uv run python scripts/make_web_fixtures.py` (in this
repository): it writes `web/src/lib/fixtures/rollback-l1.json` and `agents-timelines.json`, which the vitest
tests read, and `tests/test_web_fixtures.py` fails until they are current.

## Web mock mode

`npm run dev:mock` (`VITE_MOCK=1`) runs the app against `web/src/mock/` instead of a server: `fixtures.ts`
holds data shaped like the SPEC responses, and `server.ts` routes each request to it. The sidebar shows a
"mock" badge. `npm run build:mock` writes `dist-mock/`. When the UI starts using a new endpoint, parameter or
field, add it to the mock as well, so mock mode keeps working.

## Deploys

Servers are deployed by their operators, never from a coding task; the maintainer decides when their own server
takes a change from `main`. Pushing a `vX.Y.Z` tag publishes a multi-arch image to GHCR and the `cosmos-evals` package to PyPI, and moves
the `vX` tag (`release.yml`).

Agents never deploy, push to `main`, push tags, or touch a server (no SSH, no commands against it, no `.env`
or data). Your work ends at a change for review. If it needs a step at deploy time (a new variable, a
migration, a reindex or rescan), say so under **Deploy notes** in `CHANGELOG.md` and in your report.

## Rules

- Render transcript text and any uploaded text as text. Comments, agent answers and write-ups render the safe
  Markdown subset of spec 15 through `web/src/lib/markdown` and the kit's `Markdown` component: our own parser to
  React elements, links http(s) and in-app only, no raw HTML, no `dangerouslySetInnerHTML`, no Markdown-to-HTML
  library. An uploaded `report.html` is served only through the files endpoint and the frames endpoint, each
  under its sandbox CSP. `web/index.html` has no inline scripts: the app's CSP is `script-src 'self'`, and a
  test checks it.
- Never log, print, echo or return tokens, secrets, session cookies or API keys: not in log lines, error
  messages, test output, docs or PR text. A secret-scan hit names the file and the pattern, never the match.
  Use obviously fake values in tests. `deploy/.env` is gitignored; keep it that way.
- Keep the secret scan on both sides. The CLI scans every file before it sends anything (`collect_files` in
  `cli.py`). The server scans the manifest and every blob it receives (`api/uploads.py`), and a stored blob
  that was never scanned at `finish`, in the worker and before serving it (`api/uploads.py`, `worker.py`,
  `api/runs.py`). Both sides use `src/cosmos/scan.py`, so a new pattern goes there once. Do not remove or
  weaken either side.
- The parser must tolerate unknown or malformed `orbit_audit` and `inspect_swarm` events. Record a warning
  (`ParsedRun.warnings`, shown on the run page) and carry on; never raise on a shape it does not know. An
  exception inside an adapter becomes a warning naming it. `ingest/` stays pure. Cover new event handling
  with a test, like `test_unknown_and_malformed_events_become_warnings`.
- Keep cosmos and Rover independent. cosmos reads the files Rover writes and never imports
  `orbit`, `orbit_audit` or `inspect_swarm` (only `scripts/make_fixtures.py`, which runs in Rover's
  environment, and `scripts/make_swarm_log.py`, which uses the dev group's `inspect_swarm`; keep
  `inspect_swarm` out of the CLI's dependencies and the `server` extra). Rover never imports cosmos:
  it only writes `manifest.json` (`schema: "cosmos.manifest/1"`) for `cosmos upload` to read.
- Commit messages and PR descriptions describe the change: a conventional prefix (`feat:`, `fix:`, `docs:`,
  `test:`, `ci:`, `chore:`, `refactor:`) and a plain subject. No session links or "generated by" footers.
