# 10 Distribution and self-hosting

Status: proposed · Depends on: [01](01-projects.md), [02](02-github-app.md) for the App manifest · Migration:
`0014_site_secrets`

## Goal

A researcher at another lab can install the CLI with one command, upload from CI with one workflow step, and
an organisation can run its own cosmos server in under an hour without reading our deploy notes.

## Contract

### CLI on PyPI

- Split the package: the CLI and the pure parser need only `httpx`, `typer` and the scanner; the server needs
  FastAPI, SQLAlchemy, psycopg, Alembic, `inspect_ai`, and so on. `pyproject.toml` gets extras: `cosmos-evals`
  (CLI only) and `cosmos-evals[server]`. Command name stays `cosmos`.
- `cosmos upload` keeps scanning before sending, so the CLI depends on `cosmos.scan` (pure) but not on the server.
- Release: on a `v*` tag, `release.yml` also builds the sdist and wheel and publishes with PyPI trusted
  publishing (OIDC; no token stored). Version from the tag.
- `cosmos --version` prints the version; `cosmos doctor` checks config, server reachability, the token's
  identity and project, and the server version.

### Upload action

- `Danhelo/cosmos` is public (decided 2026-10-29), so the action lives in it: `action/action.yml`, a composite
  action used as `uses: Danhelo/cosmos/action@v2`. Inputs `run-dir`, `url`, `project`, `name`, `pr`, `sha`,
  `token` (optional; OIDC is used when absent and `id-token: write` is granted), `cosmos-version` (pinned CLI
  version, default the action's own release). Output `run-url`. It installs the CLI with
  `uv tool install cosmos-evals==<version>`.
- Release tags move a major tag (`v2`) so callers can pin `@v2` or an exact `@v2.x.y`.
- The reusable workflow `upload.yml` now works from other repositories without copying it, since the repo is
  public; it stays for token-based setups. `docs/ci-upload.md` documents the action as the main path.

### Before the repository goes public

A check of every commit (2026-10-29) found no real secrets: the only key-like strings are the scanner's own
patterns and obviously fake test values. What becomes visible, for Daniel to accept or change first:

- `docs/deploy-helos.md` and `docs/design.md` describe the helos-cloud server (Oracle ARM64 size, Coolify and
  Traefik versions, the Coolify project and service names). Nothing in them grants access, but they say what
  runs where.
- Commit author emails: most commits use the GitHub noreply address; one (the v2 specs commit) carries a
  personal address. Rewriting `main` to change it is Daniel's call; GitHub's "Block command line pushes that
  expose my email" setting stops it happening again.
- `tests/fixtures/` hold scripted mock transcripts only (no real model output).
- Add `SECURITY.md` (how to report a vulnerability: GitHub private advisories) and `CONTRIBUTING.md` (points at
  AGENTS.md, the CI commands and the spec process) in the same change that flips visibility.
- Turn on secret scanning push protection and Dependabot alerts in the repository settings.

### First-run setup

- When a server starts with no site admin and no `COSMOS_ADMIN_LOGINS`, it prints a one-time setup code to the
  log. The first person who signs in and enters it on `/setup` becomes site admin. The code is single-use and
  expires after 24 hours (a new one is printed on the next start).
- `/setup` then walks through: GitHub App (shows the App manifest below and the link to create it), first
  project, storage check, optional email.

### GitHub App manifest

`deploy/github-app-manifest.json` with the permissions and events of [02](02-github-app.md), and `/setup` uses
GitHub's App manifest flow (`POST https://github.com/settings/apps/new?state=` with the manifest, then the
conversion callback stores the App id, private key, client id and secret and webhook secret). Those secrets are
written to the database encrypted with `SECRET_KEY` (new `site_secrets` table: `name pk, value_enc,
created_at`), and environment variables still override them.

### Self-hosting docs

- `docs/self-hosting.md` rewritten around three paths: one VM with `docker compose` and Caddy, Coolify (from
  `docs/deploy-helos.md`), and an existing Postgres plus S3.
- A sizing note from helos-cloud's real numbers (runs per GB, parse times).
- `deploy/docker-compose.yml` unchanged in shape; `.env.example` gains every new variable from specs 01 to 09.

### Versioning

- Semantic versions from `v2.0.0`. A `CHANGELOG.md` kept by hand per release, with a "Deploy notes" section
  (migrations, reindex needed, new variables).
- The server reports its version in `/healthz` and `/api/me`; the CLI warns when it is older than the server's
  minimum supported CLI version (`min_cli` in `/healthz`).

## Acceptance

- `pip install dist/cosmos_evals-*.whl` in a clean venv gives a working `cosmos upload --dry-run` without server
  dependencies.
- The action runs in a test workflow in this repository against a throwaway server started in the job, with a
  token (OIDC needs a real audience, so it is covered by the unit tests of [02](02-github-app.md)).
- A fresh `docker compose up` with only `POSTGRES_PASSWORD` and `COSMOS_SECRET_KEY` reaches `/setup`, the code
  works once, and the manifest flow stores the App (tested with a fake GitHub).

## Deploy notes

PyPI trusted publishing must be configured once for the `cosmos-evals` project. Making the repository public is
done by Daniel in the GitHub settings, after the checklist above.

## Open questions

- PyPI name: `cosmos-evals`? (`cosmos` is taken.)
