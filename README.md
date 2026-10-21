# cosmos

A self-hosted sharing platform for [ma-auto-evals](https://github.com/wlanderson0/ma-auto-evals) runs:
Inspect transcripts, auditor branches and rollbacks, interventions and reports, browsable by PR, commit and
scenario.

- Design: [`docs/design.md`](docs/design.md)
- Build contracts: [`docs/SPEC.md`](docs/SPEC.md)
- Run your own copy: [`docs/self-hosting.md`](docs/self-hosting.md) (Coolify on helos-cloud:
  [`docs/deploy-helos.md`](docs/deploy-helos.md))
- Upload from CI: [`docs/ci-upload.md`](docs/ci-upload.md)
- End-to-end verification of v1 and how to repeat it: [`docs/verification.md`](docs/verification.md)

## Development

```bash
uv sync                                   # Python 3.11+, installs the `cosmos` CLI
uv run ruff check . && uv run pytest -q   # DB tests start a throwaway Postgres from /usr/lib/postgresql/*/bin
cd web && npm ci && npm run lint && npm run test && npm run build
```

`uv run cosmos upload RUN_DIR --url URL --token TOKEN` uploads a run folder; `cosmos --help` lists the
server commands (`serve`, `worker`, `migrate`, `reindex`, `compact`, `create-admin`, `backup`).
