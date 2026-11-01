# Contributing to cosmos

Thanks for helping. cosmos is small and its contract is written down, so most changes follow the same path.

## Before you start

- Read [`AGENTS.md`](AGENTS.md): the layout, the commands, the test database, migrations, fixtures and the
  rules every change keeps (text-only rendering, the secret scan on both sides, no secrets in logs). It is
  written for coding agents and works as well for people.
- [`docs/SPEC.md`](docs/SPEC.md) is the contract: the HTTP API, configuration, database, CLI and routes. A
  change to any of them updates SPEC.md in the same pull request.
- [`docs/design.md`](docs/design.md) records the decisions agreed with the owner. Propose changes to it in an
  issue first.
- Bigger features start as a spec in [`docs/specs/`](docs/specs/) (goal, contract, acceptance, deploy notes),
  discussed in an issue or a draft pull request before the code.

Security problems go through a private advisory, not an issue: see [`SECURITY.md`](SECURITY.md).

## Development

```bash
uv sync                                               # Python 3.11+: the CLI and the server
uv run ruff check . && uv run ruff format --check .
uv run pytest -q                                      # starts a throwaway Postgres by itself
cd web && npm ci && npm run lint && npm run test && npm run build
```

These are what CI runs (`.github/workflows/ci.yml`), plus a check that the CLI works from the wheel without the
server extra, and an image build. `npm run dev:mock` runs the web app with no backend; the
[README](README.md) shows how to run the whole stack locally with a development login.

## Pull requests

- Keep each pull request to one change, with tests for new behaviour (pytest for the server and CLI, vitest
  for pure web helpers) and the docs it affects.
- Add a line to [`CHANGELOG.md`](CHANGELOG.md) under the unreleased version for anything users or operators
  notice, and a **Deploy notes** line for a migration, a needed `cosmos reindex` or a new variable.
- Use fake values in tests and examples; the secret scanner refuses real-looking keys.
- Commit messages use a conventional prefix (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).

By contributing you agree that your contribution is licensed under the [MIT license](LICENSE).
