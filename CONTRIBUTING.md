# Contributing to cosmos

Thanks for helping. cosmos's contract is written down, so most changes follow the same path: read the part of
the contract you are changing, change the code and its tests, and update the contract in the same pull request.

## Before you start

- Read [`AGENTS.md`](AGENTS.md): the layout, the commands, the test database, migrations, fixtures and the
  rules every change keeps (text-only rendering, the secret scan on both sides, no secrets in logs). It is
  written for coding agents and works as well for people.
- [`docs/SPEC.md`](docs/SPEC.md) is the build contract: the HTTP API, configuration, database, CLI and routes.
  A change to any of them updates SPEC.md in the same pull request.
- [`docs/glossary.md`](docs/glossary.md) defines the words the code and the UI use.

Security problems go through a private advisory, not an issue: see [`SECURITY.md`](SECURITY.md).

## Prerequisites

- Python 3.11 or newer and [uv](https://docs.astral.sh/uv/).
- Node 22 and npm, for the web app.
- PostgreSQL server binaries (`initdb` and `pg_ctl`, version 16 or 17) for the database tests, which start a
  throwaway cluster by themselves. Debian and Ubuntu: `apt install postgresql` (found under
  `/usr/lib/postgresql/*/bin`); macOS: `brew install postgresql@17`, then `export PG_BIN="$(brew --prefix
  postgresql@17)/bin"`. Or point `COSMOS_TEST_DATABASE_URL` at an empty database you own.
- Docker with the Compose plugin, only to run the whole stack or check `deploy/`.
- [Playwright](https://playwright.dev/) with Chromium, only for the browser checks in `scripts/` (see
  [`docs/verification.md`](docs/verification.md)); it is not a dependency of the project.

## The checks

```bash
uv sync
uv run ruff check . && uv run ruff format --check .
uv run pytest -q -n auto                              # the tests on every core
cd web && npm ci && npm run lint && npm run test && npm run build && npm run build:mock
```

`make check` runs the same (the [`Makefile`](Makefile) lists the other shortcuts: `test`, `web`, `fixtures`,
`e2e`). The database tests need Postgres, as above. To use one in Docker instead of local binaries:

```bash
docker run -d --name cosmos-test-pg -p 5432:5432 -e POSTGRES_USER=cosmos -e POSTGRES_PASSWORD=cosmos \
  -e POSTGRES_DB=cosmos_test postgres:17
export COSMOS_TEST_DATABASE_URL=postgresql+psycopg://cosmos:cosmos@localhost:5432/cosmos_test
```

Without either, the database tests fail and say so; `COSMOS_TEST_ALLOW_NO_DB=1` skips them instead, for a
quick run that does not show the suite passes.

CI (`.github/workflows/ci.yml`) runs these on Python 3.11, 3.12 and 3.13, plus a check that the CLI works from
the wheel without the server extra, the end-to-end checks against real servers (`scripts/e2e_checks.sh`), the
browser checks on the mock build and an image build.

## Running it

- `cd web && npm run dev:mock` runs the web app against in-browser fixtures, with no server.
- The [README](README.md#run-it-locally) runs the whole stack with Docker and a development login; `npm run dev`
  in `web/` then serves the app with hot reload against it.

## Fixtures

The test fixtures in `tests/fixtures/` are committed, so the tests need nothing else. Regenerating them is
only needed when the format they record changes:

- `inspect` (a plain Inspect eval set) and `swarm-0.4` (an inspect_swarm log) regenerate in this repository's
  own environment, with `scripts/make_inspect_fixtures.py` and `scripts/make_swarm_log.py` (`make fixtures`
  runs the first); `swarm` and `swarm-0.3`, from older inspect_swarm releases, in the scratch environment their
  READMEs give.
- `rollback`, `schedule`, `mockrun`, `l2` and `l2-audit` come from
  [ma-auto-evals](https://github.com/wlanderson0/ma-auto-evals) and need a checkout of it next to this one
  (with its pinned Orbit); AGENTS.md "Test fixtures" gives each command.

After regenerating, run the tests that read them and update their expectations on purpose.

## Proposing a change

- Small fixes and improvements: open a pull request.
- Bigger features, or anything that changes the contract or a decision in
  [`docs/design.md`](docs/design.md): open an issue first. A feature starts as a spec in
  [`docs/specs/`](docs/specs/) (goal, contract, acceptance, deploy notes), discussed in the issue or a draft
  pull request before the code.
- The maintainer decides what is merged, with the design record as the reference.

## Pull requests

- Keep each pull request to one change, with tests for new behaviour (pytest for the server and CLI, vitest for
  web helpers) and the docs it affects.
- Add a line to [`CHANGELOG.md`](CHANGELOG.md) under the unreleased version for anything users or operators
  notice, and a **Deploy notes** line for a migration, a needed `cosmos reindex` or `cosmos rescan`, or a new
  variable.
- Use fake values in tests and examples; the secret scanner refuses real-looking keys.
- Commit subjects start with a conventional prefix (`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`,
  `refactor:`) followed by a plain, imperative description; pull requests are merged with such a subject.
  Earlier history used plain imperative subjects without a prefix.

## Questions

Ask in a GitHub issue on [Danhelo/cosmos](https://github.com/Danhelo/cosmos/issues).

By contributing you agree that your contribution is licensed under the [MIT license](LICENSE).
