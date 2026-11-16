# cosmos

cosmos is a small self-hosted web app for sharing [ma-auto-evals](https://github.com/wlanderson0/ma-auto-evals)
eval runs. You upload a run folder with the `cosmos` CLI or from CI, and your team browses it by PR, commit and
scenario: Inspect transcripts that show who wrote each message, the auditor's branch tree and rollbacks, diffs
between branches, an audit of every intervention, and comments on runs, samples and messages. Any Inspect log
folder works; the branch, diff and intervention views appear when the logs contain `orbit_audit` events.

![Branches tab of a sample: branch-0 was rolled back to revision 17, and branch-1 forked there and completed](docs/img/branches.png)

![Diff tab: branch-0 and branch-1 side by side, the fork at revision 17 with the auditor's replace_generation op, and the posts that changed after it](docs/img/diff.png)

## Try it on your machine

This takes about five minutes, most of it the first image build. You need Docker Engine 24+ with the Compose
plugin (v2.24+) and [uv](https://docs.astral.sh/uv/). cosmos runs on `http://localhost:8000` with a
development login, so you do not need a GitHub App.

1. Get the code and create `deploy/.env`:

   ```bash
   git clone https://github.com/Danhelo/cosmos.git
   cd cosmos/deploy
   cp .env.example .env
   ```

2. In `deploy/.env`, fill in `POSTGRES_PASSWORD`, set `COSMOS_DEV_LOGIN=true` and uncomment the
   `COMPOSE_FILE` line:

   ```bash
   POSTGRES_PASSWORD=<output of: openssl rand -hex 24>
   COSMOS_DEV_LOGIN=true
   COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml
   ```

   `COMPOSE_FILE` adds `docker-compose.local.yml`, which publishes the app on `127.0.0.1:8000`; without it the
   stack has no host ports. Leave `COSMOS_PUBLIC_URL=http://localhost:8000` as it is: dev login is refused
   whenever `COSMOS_PUBLIC_URL` is https. `COSMOS_SECRET_KEY` may stay empty, but only on a local dev-login
   instance without GitHub sign-in. Never turn on dev login on a server other people can reach.

3. Start the stack (`web`, `worker` and Postgres). `web` and `worker` run the database migrations when they
   start.

   ```bash
   docker compose up -d --build --wait     # returns once db and web are healthy
   ```

4. Log in as an admin: open `http://localhost:8000/auth/dev-login?login=<your-name>&role=admin`. Then open
   **Settings → API tokens** in the user menu (`/settings/tokens`), create a token and copy it. It is shown
   only once.

5. Upload the two test runs from the repository root:

   ```bash
   cd ..
   uv run cosmos login --url http://localhost:8000          # paste the token when asked
   uv run cosmos upload tests/fixtures/mockrun --pr 22 --sha 20c9798
   uv run cosmos upload tests/fixtures/rollback --pr 21 --sha 6560a1f
   ```

   Each upload prints the run URL, and the worker parses the run within seconds. `mockrun` has 36 samples
   (6 scenarios x 3 conditions x 2 epochs) and no rollbacks. `rollback` has 3 samples; its `l1` sample is the
   one in the screenshots above. `--pr` and `--sha` only label the runs; these values are the ones
   `scripts/smoke_stack.py` and `scripts/browser_check.cjs` look for.

To stop, run `docker compose down` in `deploy/`. Add `-v` to delete the database and the uploaded files too.

## Using cosmos

A project opens on **Home** (`/p/<project>`): what is new since you were here, the newest study and the newest
runs. The sidebar holds its places (Home, Studies, Runs, Interventions, Highlights, Agents), your pinned runs,
the Inbox and the account menu; **⌘K** (Ctrl+K) opens the command palette and **⌘J** (Ctrl+J) the side panel
beside the page (Threads, Ask and Details). A study's page (`/studies/<slug>`) leads with its claims, and
**Review them blind** (`/studies/<slug>/review`) answers them one at a time before you see the auditor's
verdicts. A run's and a study's reports (uploaded pages, images, the auditor's write-up) open inside cosmos.

Once you are signed in, **Getting started** in the account menu (`/guide`) walks through
uploading a run, finding your way, reading and triaging, commenting and @-mentions, and share links, with
commands for your server to copy. **Connect an agent** (`/guide/agents`) does the same for MCP clients (Claude,
ChatGPT, Codex and others) and agents in threads. `scripts/make_guide_shots.cjs` remakes the guide's
screenshots from the mock build.

## Uploading runs

`cosmos upload RUN_DIR` takes a folder written by ma-auto-evals' `experiments.run`, any folder of Inspect logs
(eval sets included) or a single `.eval` or `.json` log. Outside ma-auto-evals runs, samples are grouped by task
and model, and `inspect_swarm` logs show each member's conversation, budget and metrics. It takes the commit and
branch from the folder's `manifest.json`, else the commit from the logs' git revision, else both from the git
checkout in the current directory, unless that checkout is at another commit than the manifest or `--sha` names.
The PR comes from the manifest or, in GitHub
Actions, from the pull request ref. `--pr`, `--sha`, `--branch` and `--name` override them. On a server with
several projects, `--project SLUG` (or `COSMOS_PROJECT`, or `cosmos login --project`) says where the run goes;
a token bound to a project, or being able to upload to one project only, picks it for you. It sends only
`.eval`, `.json` and `.html` files, refuses key-like file names, and stops before sending anything if a file
contains something that looks like a provider API key. Files the server already has are skipped. If an upload
is cut off, run the same command again to resume it. An upload that receives nothing for
`COSMOS_STALE_UPLOAD_HOURS` (default 24) is treated as abandoned: the worker soft-deletes it, and
`cosmos compact` purges it (with its unused blobs) once it has been deleted for 30 days.

Without a checkout, install the CLI from PyPI: `uv tool install cosmos-evals` (or `pipx install cosmos-evals`).
Until 2.0.0 is released (no release tag yet, so the package is not on PyPI and `action@v2` does not resolve),
install it from the repository instead: `uv tool install git+https://github.com/Danhelo/cosmos`. It needs only
Python 3.11+, `httpx` and `typer`; `cosmos doctor` checks its configuration, the server and the
token, and `cosmos --version` prints its version. From GitHub Actions, one step uploads a run:

```yaml
      - uses: Danhelo/cosmos/action@v2
        with:
          run-dir: runs/ci
          url: https://cosmos.example.org
          token: ${{ secrets.COSMOS_TOKEN }}   # or none, with `id-token: write` and the cosmos GitHub App
```

See [`docs/ci-upload.md`](docs/ci-upload.md).

## Agents in threads

Add an agent on a project's **Agents** page (`/p/<project>/agents`) and @-mention it in any comment ("@codex-dan why was
this rollback refused?"): it reads the run through cosmos's tools and answers in the thread, with links. Each
person brings their own agent and credentials. `cosmos agent run --agent codex-dan -- codex` wakes Codex, Claude
Code (`-- claude`), Gemini CLI (`-- gemini`), any ACP agent (`--acp -- <command>`) or any script (`--exec --
<command>`) on your machine with its own login; a hosted agent runs in cosmos's worker with your API key; anything
else can read its inbox over the REST API or MCP. The contract is in [`docs/SPEC.md`](docs/SPEC.md), "v2: Agents in
threads".

## Documentation

| Doc | What it covers |
| --- | --- |
| [`docs/design.md`](docs/design.md) | The agreed design: goals, decisions, architecture, privacy |
| [`docs/SPEC.md`](docs/SPEC.md) | The build contract: configuration, tables, HTTP API, CLI, routes |
| [`docs/ui.md`](docs/ui.md) | The web app's styles: tokens, the component kit (shown at `/dev/kit` in dev and mock builds) and the style and contrast checks |
| [`docs/self-hosting.md`](docs/self-hosting.md) | Run your own server (one VM with compose and Caddy, Coolify, or existing Postgres and S3), the first-run setup and the GitHub App |
| [`docs/deploy-helos.md`](docs/deploy-helos.md) | Deploy the first server on helos-cloud with Coolify |
| [`docs/ci-upload.md`](docs/ci-upload.md) | Upload runs from GitHub Actions: the upload action without a stored secret, check runs and PR comments, the reusable workflow, the CLI |
| [`docs/live-runs.md`](docs/live-runs.md) | Watch an eval while it runs: the Inspect plugin (`COSMOS_STREAM=1`), `cosmos live open` and `end` for runners, what is sent and what never is |
| [`docs/verification.md`](docs/verification.md) | What was verified end to end, how to repeat it, known gaps |
| [`CHANGELOG.md`](CHANGELOG.md) | Releases, with the deploy notes for each |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) / [`SECURITY.md`](SECURITY.md) | How to contribute; how to report a vulnerability |

Coding agents: read [`AGENTS.md`](AGENTS.md).

## Development

```bash
uv sync                                               # Python 3.11+: the CLI and the server (dev group)
uv run ruff check . && uv run ruff format --check .
uv run pytest -q                                      # DB tests start a throwaway Postgres by themselves
cd web && npm ci && npm run lint && npm run test && npm run build && npm run build:mock
```

The DB tests use `COSMOS_TEST_DATABASE_URL` when it is set. Otherwise they start a temporary cluster from
`PG_BIN` (default: the newest `/usr/lib/postgresql/*/bin`, else `initdb` on `PATH`), and they are skipped when
there is no Postgres at all.

In `web/`, `npm run dev` serves the app on `http://localhost:5173` and proxies `/api` and `/auth` to
`http://localhost:8000` (the stack above, for example). `npm run dev:mock` runs it against in-browser fixtures
with no backend; both serve the component kit at `/dev/kit`. Styles live in `web/src/styles/` (one file per
owner, in cascade layers) and follow [`docs/ui.md`](docs/ui.md): `npm run test` fails on a literal colour, a
size off the scales or an inline style outside the few measured ones, and `scripts/browser_check.cjs` (with
its `scripts/browser_checks/` modules) checks the kit, the shell, the palette, the side panel, the reading
pages, the reports, AA contrast and motion (still under reduced motion, still at rest) in both themes at 1280
and 390 px; each module also runs alone on the mock build ([`docs/verification.md`](docs/verification.md)). See [`web/README.md`](web/README.md).

The package is published as `cosmos-evals`: the plain install is the CLI, and the server's dependencies
come with the `server` extra (`pip install 'cosmos-evals[server]'`; `uv sync` installs them through the dev
group, and the image installs them too). Release packages include the built web app; a server run from a
checkout serves `web/dist` once it is built (`cosmos serve` warns when there is no web app). `cosmos --help`
lists the server commands under their own heading: `serve`, `worker`, `migrate`, `reindex`, `health`
(recomputes run health without re-parsing), `rescan` (scans stored runs again with the current secret
patterns; `--quarantine` hides the runs with a hit until an admin restores them), `create-admin` (a site
admin), `create-project`, `setup-code`, `github-sync` (brings the GitHub App's installations and links up to
date), `backup` and `compact` (retention: compacts old unpinned non-main runs, soft-deletes abandoned uploads,
purges runs and projects deleted 30+ days ago). Releases follow [`CHANGELOG.md`](CHANGELOG.md).

## License

MIT, see [`LICENSE`](LICENSE).
