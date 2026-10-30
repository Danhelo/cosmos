# Changelog

Every release of cosmos: the server image `ghcr.io/danhelo/cosmos`, the `cosmos-evals` package on PyPI and
the upload action `Danhelo/cosmos/action`, which share one version. Versions follow
[semantic versioning](https://semver.org/) from 2.0.0. Each release lists its **Deploy notes**: migrations
(they run when `web` and `worker` start), whether existing runs need `cosmos reindex`, and new or changed
variables.

## [2.0.0] - unreleased

v2 turns cosmos from one team's server into something any lab can install and run.

### Added

- **Projects** ([spec 01](docs/specs/01-projects.md)): runs live in projects with members, roles, linked
  repositories, settings and quotas; site admins approve project requests. Isolation between projects on every
  endpoint.
- **Inspect ingest and adapters** ([spec 03](docs/specs/03-inspect-ingest.md)): any folder of Inspect logs or a
  single log, grouped by task and model; adapters for Orbit, orbit_audit, `inspect_swarm` and per-agent
  conversations; panels, metrics, limits and store values on the sample page.
- **Distribution** ([spec 10](docs/specs/10-distribution.md)):
  - the CLI on PyPI as `cosmos-evals` (`uv tool install cosmos-evals`), without the server's dependencies;
    the server is `cosmos-evals[server]`, and the package includes the built web app;
  - `cosmos --version` and `cosmos doctor` (checks the config, the server and its version, the token and where
    an upload would go);
  - the upload action, `uses: Danhelo/cosmos/action@v2`, with a token or GitHub's OIDC token;
  - a first-run setup at `/setup`: the server prints a one-time setup code, and the page registers the
    server's GitHub App through GitHub's manifest flow, makes the first person to sign in the site admin,
    creates the first project, checks storage and takes an optional contact address;
  - `/healthz` and `/api/me` report the server's `version` and the oldest CLI it supports (`min_cli`); an older
    CLI warns with the upgrade command. `GET /api/whoami` tells a token's owner and project.
- `SECURITY.md`, `CONTRIBUTING.md` and this changelog.

### Changed

- The server commands (`serve`, `worker`, `migrate`, ...) need the `server` extra; without it they say so.
- The self-hosting guide is organised around three ways to run cosmos: one VM with compose and Caddy,
  Coolify, or an existing Postgres and S3.
- A site admin can sign in before any project exists.

### Deploy notes

- Migrations `0005_projects`, `0006_ingest_adapters` and `0014_site_secrets` run on start. `0005` reads
  `COSMOS_ACCESS_REPO`, `COSMOS_ALLOWED_LOGINS` and `COSMOS_ADMIN_LOGINS`, so keep them set as before when it
  runs.
- Run `cosmos reindex` once after the upgrade, so existing runs get adapters, facets, panels, metrics, store
  keys and agent conversations.
- New variables: `COSMOS_ACCESS_CHECK_MINUTES`, `COSMOS_PROJECT_CREATION` (default `approval`: any GitHub
  account can sign in and request a project; set `admin` to keep sign-in closed),
  `COSMOS_DEFAULT_PROJECT_QUOTA_GB` and `COSMOS_ADMIN_WEBHOOK_URL`.
- A server without a site admin and without `COSMOS_ADMIN_LOGINS` prints a setup code at every start. The
  GitHub App registered at `/setup` is stored encrypted with `COSMOS_SECRET_KEY`: changing the key makes it
  unreadable. Environment variables always win over it.
- The image now installs `cosmos-evals[server,s3]`; a custom image that runs `uv sync` needs `--extra server`.
- Releases: PyPI trusted publishing must be configured once for `cosmos-evals` (publisher `Danhelo/cosmos`,
  workflow `release.yml`, environment `pypi`) before the first `v2.0.0` tag.

## [0.1.0] - v1, never tagged

The first server for ma-auto-evals runs (package version 0.1.0, deployed from `main`): uploads with the `cosmos`
CLI and from CI, transcripts with authorship, branch trees, diffs, the intervention audit, comments, search,
timelines, retention and backups.
