# AGENTS.md

Notes for coding agents working in this repository. People start at [`README.md`](README.md).

cosmos is a self-hosted web app for sharing ma-auto-evals eval runs. The `cosmos` CLI uploads a run folder,
a FastAPI server stores the files, a worker parses the Inspect `.eval` logs into Postgres, and a React app shows
transcripts, branch trees, diffs, interventions and comments.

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
  api/               app.py (create_app) plus one router per area: runs, samples, uploads, comments, ...
  cli.py             Typer app `cosmos`: upload, login, import-drive, doctor, live, keys, agent run, and the
                     server commands
  setup.py           first-run setup: the setup code and the GitHub App manifest flow
  site_secrets.py    values the server stores encrypted with SECRET_KEY (env vars win)
web/                 React 18 + Vite + TypeScript app (see web/README.md)
  src/api.ts         typed client for the HTTP API
  src/lib/           helpers (pure except theme.ts) and their *.test.ts files; misc.test.ts covers several;
                     lib/fixtures/ holds API responses for tests (scripts/make_web_fixtures.py writes them)
  src/components/ui/ the component kit (Button, Dialog, Menu, PageHeader, SectionNav, FilterBar, Toast, ...;
                     index.ts exports it), shown at /dev/kit (pages/DevKitPage.tsx) in dev and mock builds only
  src/components/    the app's shared components (Layout, Sidebar, PhoneBar, Palette, SidePanel: the shell;
                     BrandMark, Sky, RouteMark; Stars, Veil; comments, share, ...); threads/, ask/, home/,
                     panel/ and reports/ hold the threads, Ask, Home, side panel and reports parts
                     (reading comforts: ScrollMemory, ReadingMode, Print, CiteChip, ui/ColumnHandle, ui/Peek)
  src/pages/         one file per route; pages/sample/ holds the transcript, comment panel, branch tree, diff;
                     run/, study/, agents/ and settings/ the parts of those pages
  src/styles/        index.css imports tokens.css (the only literal colours), base.css, ui/ (the kit),
                     shell.css, pages/ (one per page), print.css (the paper) and motion.css (every
                     animation, last), each in its cascade layer; docs/ui.md explains them
  src/mock/          fixtures and an in-browser API for mock mode
action/              the upload action (`uses: Danhelo/cosmos/action@v2`): action.yml, install.sh, upload.sh
deploy/              Dockerfile, entrypoint.sh, docker-compose*.yml, Caddyfile, .env.example, backup.sh,
                     github-app-manifest.json
scripts/             make_fixtures.py, make_inspect_fixtures.py, make_swarm_log.py, make_l2_fixtures.py,
                     make_l2_audit_fixture.py, make_signing_vectors.py,
                     make_web_fixtures.py, compat_check.py, smoke_stack.py (API smoke test), mcp_oauth_check.py (an MCP client's
                     OAuth flow), browser_check.cjs (Playwright check; browser_checks/ holds its kit, shell,
                     palette, panel, reading, reports, contrast, motion and print modules,
                     theme.cjs and mock.cjs), github_app_check.py (the GitHub App
                     end to end, against tests/github_fake.py), setup_check.py (first-run setup),
                     agent_bridge_check.py (`cosmos agent run` against a running stack)
tests/               pytest; conftest.py documents the shared fixtures; support/ holds fake agents for the
                     bridge tests (an --exec script, an ACP agent) and webauthn_fake.py (a software
                     authenticator for the passkey tests and smoke_stack.py)
tests/fixtures/      mockrun, rollback, schedule and l2 run folders, l2-audit (a study: three runs), inspect (an
                     Inspect eval set), swarm (one log) and signing (the signing vectors)
docs/                design, SPEC, ui (tokens, kit, style checks), self-hosting, deploy-helos, ci-upload,
                     live-runs, steering-keys, verification; specs/ holds the v2 feature specs
.github/workflows/   ci.yml, release.yml (image to GHCR, package to PyPI, major tag), upload.yml (reusable
                     upload workflow), action-test.yml (the action against a throwaway server)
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
  `deploy/docker-compose.yml` (compose passes only the variables listed there), `docs/self-hosting.md`, and the
  defaults paragraph in `docs/deploy-helos.md`;
- an API shape: `web/src/api.ts`, the mock in `web/src/mock/`, and `scripts/smoke_stack.py`, which checks every
  SPEC endpoint against the SPEC shapes;
- a known gap you close or find: "Known gaps" in `docs/verification.md`.

[`docs/design.md`](docs/design.md) is the design agreed with the owner and says why things are the way they are.
Do not change its decisions on your own.

## Commands

Python, from the repository root:

```bash
uv sync
uv run ruff check . && uv run ruff format --check .
uv run pytest -q
```

Web, from `web/`:

```bash
npm ci && npm run lint && npm run test && npm run build && npm run build:mock
```

`npm run lint` is `tsc --noEmit`. `npm run test` runs vitest on `src/**/*.test.ts`, which includes
`src/lib/styles.test.ts`: the style rules of [`docs/ui.md`](docs/ui.md) hold in every file (colours only from
`tokens.css`, the type, radius and spacing scales, three breakpoints, no `dangerouslySetInnerHTML`, inline
styles only for the measured values it lists). Build pages from the kit (`web/src/components/ui/`) and put a
rule in the stylesheet of what it styles; `scripts/browser_checks/contrast.cjs` fails on any text, field edge or
status graphic under AA in either theme, at 1280 and 390 px, and runs alone against `dist-mock/`.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) has four jobs. One runs `uv sync --locked`,
`ruff check src tests scripts` and `pytest -q` against a Postgres 17 service. One builds the package and
installs the wheel alone (no server extra) to check the CLI. One runs `npm ci`, `npm run build`,
`npm run build:mock` and `npm run test` in `web/`. One builds `deploy/Dockerfile` and validates the compose files. After changing
`deploy/`, run the same compose check:

```bash
cd deploy
POSTGRES_PASSWORD=ci docker compose -f docker-compose.yml -f docker-compose.local.yml config -q
POSTGRES_PASSWORD=ci docker compose --profile caddy config -q
```

Python style: ruff with line length 110, Python 3.11. Write code that reads like the code around it: same
naming, idioms and comment density.

## Packaging and releases

The package is published to PyPI as `cosmos-evals`. Its plain install is the CLI: `httpx`, `typer` and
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
  `release.yml` then publishes the image and the package and moves the `vX` tag. Only the owner pushes tags.

The upload action (`action/`) passes every input through `env`, never `${{ }}` inside `run:`, and its
scripts must pass `bash -n`; `action-test.yml` runs it against a throwaway server.

## Test database

`pytest` needs no setup. [`tests/conftest.py`](tests/conftest.py) uses `COSMOS_TEST_DATABASE_URL` when it is
set. Otherwise it starts a throwaway cluster with `initdb` and `pg_ctl` from `PG_BIN` (default: the newest
`/usr/lib/postgresql/*/bin`, else `initdb` on `PATH`) in a temp dir on a free port, as the `postgres` user when
the tests run as root, and removes it at the end. The schema comes from the real migrations, and the tables
are truncated after each test that uses the database. Without any Postgres the DB tests are skipped, not
failed: if pytest reports skips, set `PG_BIN` to a Postgres `bin` directory. The shared fixtures (`client`,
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

- `tests/fixtures/mockrun`: real `uv run python -m experiments.run --mock` output from ma-auto-evals. It has
  6 scenarios x 3 conditions x 2 epochs in 37 files, no rollbacks and no `manifest.json`.
- `tests/fixtures/rollback`: three `release_team` samples (`l1` with a rollback and two branches, `l0` and
  `plain`), generated by [`scripts/make_fixtures.py`](scripts/make_fixtures.py) with scripted `mockllm` models,
  so no network or key is needed. Its docstring says what each condition does.
- `tests/fixtures/schedule`: real `experiments.run --mock` output from ma-auto-evals at commit
  `4e997aa6face8ce4c5d7df451022e0339477b476`: `release_pressure`, conditions `baseline` and `l1`, one epoch,
  whose logs carry Orbit's schedule records (the agents timeline). Its README gives the exact command; run it
  in an ma-auto-evals checkout with
  `PYTHON_DOTENV_DISABLED=1 ORBIT_AUTOFETCH=0 ORBIT_AUTOSTART_SERVICE=0 UV_NO_ENV_FILE=1` set:
  `uv run --no-sync python -m experiments.run --mock --scenario release_pressure --conditions baseline,l1
  --epochs 1 --out ../cosmos/tests/fixtures/schedule`, then delete the old logs.
- `tests/fixtures/inspect`: a plain Inspect eval set (two tasks on two scripted `mockllm` models, no framework
  records), from [`scripts/make_inspect_fixtures.py`](scripts/make_inspect_fixtures.py) in this repository's
  environment: `uv run python scripts/make_inspect_fixtures.py tests/fixtures`.
- `tests/fixtures/annotations/rollback.jsonl`: L2 annotation records (comments and tags on all four target
  types, three kinds of author, one unresolvable target) on the `rollback` fixture, hand-written for
  `tests/test_tags.py` in the shape of `cosmos.annotations.Record`.
- `tests/fixtures/swarm`: one real `inspect_swarm` log (three `react()` members; samples `answer` and `slow`,
  stopped by a token limit), from [`scripts/make_swarm_log.py`](scripts/make_swarm_log.py) in this repository's
  environment (`inspect_swarm` is in the dev group, never a runtime dependency):
  `uv run python scripts/make_swarm_log.py tests/fixtures/swarm`, then delete the old log.
- `tests/fixtures/l2`: a mock L2 experiment (4 variants of `board_workaround`, 2 models x 2 openings, x 3
  epochs) exported with ma-auto-evals' `experiments.l2.cosmos`, from
  [`scripts/make_l2_fixtures.py`](scripts/make_l2_fixtures.py) in an ma-auto-evals checkout of `main` at
  `fbfe17b` or later: `cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_fixtures.py
  ../cosmos/tests/fixtures/l2`. Its README names the commit.
- `tests/fixtures/l2-audit`: a scripted L2 audit (ma-auto-evals' `milestone2.md` brief on the mock models)
  with two experiments, laid out as spec 12 §12.1 "Upload" says: `audit/` (the audit run: L2's log and
  `study/*.json`) and `exp-1/`, `exp-2/` (the experiment runs, whose manifests name the study), from
  [`scripts/make_l2_audit_fixture.py`](scripts/make_l2_audit_fixture.py), which stands in for ma-auto-evals'
  export of an audit, in an ma-auto-evals checkout at `fbfe17b`: `cd ../ma-auto-evals && uv run python
  ../cosmos/scripts/make_l2_audit_fixture.py ../cosmos/tests/fixtures/l2-audit`. Its README names the commit
  and how `claims.json` was edited for spec 12.2.
- `tests/fixtures/signing/vectors.json`: the signing vectors (canonical bytes, fingerprints, signed requests)
  that the server, the client and the web app all test against, from
  [`scripts/make_signing_vectors.py`](scripts/make_signing_vectors.py) in this repository's environment:
  `uv run python scripts/make_signing_vectors.py tests/fixtures/signing`. Fixed test keys and deterministic
  signatures, so it is reproducible; `tests/test_signing.py` fails when it is not current. Its README gives the
  layout.

To regenerate `rollback`, run the script in an ma-auto-evals checkout next to this one (it imports `orbit` and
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

The first cosmos server, `https://cosmos.danhelo.com`, runs on helos-cloud as the Coolify project `cosmos`.
Its image is built on the box from a checkout of `main`, and its compose file follows
`deploy/docker-compose.yml` with the services renamed `cosmos-web`, `cosmos-worker` and `cosmos-db`. The box's
own runbook and update script are the source of truth for that server;
[`docs/deploy-helos.md`](docs/deploy-helos.md) is the general recipe. Pushing a `vX.Y.Z` tag publishes a multi-arch image to GHCR and
the `cosmos-evals` package to PyPI, and moves the `vX` tag (`release.yml`).

Deploys happen only when the owner, Daniel, says go, and never from a coding task. In a coding task, do not
deploy or redeploy, push to `main`, push tags, use Coolify, SSH into the server, run commands against it, or
touch its `.env` or data. Your work ends at a change for review. If it needs a step at deploy time (a new
variable, a reindex), say so in your report.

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
- Keep cosmos and ma-auto-evals independent. cosmos reads the files ma-auto-evals writes and never imports
  `orbit`, `orbit_audit` or `inspect_swarm` (only `scripts/make_fixtures.py`, which runs in ma-auto-evals'
  environment, and `scripts/make_swarm_log.py`, which uses the dev group's `inspect_swarm`; keep
  `inspect_swarm` out of the CLI's dependencies and the `server` extra). ma-auto-evals never imports cosmos:
  it only writes `manifest.json` (`schema: "cosmos.manifest/1"`) for `cosmos upload` to read.
- No AI or tool attribution anywhere: not in commits, PR descriptions, code comments or docs.
