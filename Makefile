# Shortcuts for the checks CI runs (.github/workflows/ci.yml). `make check` is the quick local pass before a
# pull request; each target is a plain command you can also run by hand.
#
#   make check      lint, format check and the Python tests (`make test`), then the web app (`make web`)
#   make test       the Python tests on every core; they start a throwaway Postgres unless
#                   COSMOS_TEST_DATABASE_URL names one (CONTRIBUTING.md)
#   make lint       ruff check and ruff format --check
#   make format     ruff format and ruff check --fix
#   make web        the web app's lint, tests and both builds
#   make fixtures   regenerate the fixtures this repository's environment can make (the inspect eval set and
#                   the web tests' JSON); the others need an ma-auto-evals checkout (AGENTS.md, "Test fixtures")
#   make e2e        the end-to-end checks against real stacks; needs E2E_POSTGRES (scripts/e2e_checks.sh)

.PHONY: check lint format test web fixtures e2e

export PYTHON_DOTENV_DISABLED := 1
export UV_NO_ENV_FILE := 1

check: lint test web

lint:
	uv run --locked ruff check src tests scripts
	uv run --locked ruff format --check .

format:
	uv run --locked ruff format .
	uv run --locked ruff check --fix src tests scripts

test:
	uv run --locked pytest -q --tb=short -n auto

web:
	cd web && npm ci --no-audit --no-fund && npm run lint && npm run test && npm run build && npm run build:mock

fixtures:
	uv run --locked python scripts/make_inspect_fixtures.py tests/fixtures
	uv run --locked python scripts/make_web_fixtures.py

e2e:
	cd web && npm ci --no-audit --no-fund && npm run build
	E2E_WEB_DIST="$(CURDIR)/web/dist" scripts/e2e_checks.sh
