#!/usr/bin/env bash
# The end-to-end checks against real cosmos stacks (`cosmos serve` and `cosmos worker` on a Postgres server),
# as CI's e2e job runs them:
#
#   E2E_POSTGRES=postgresql://cosmos:cosmos@127.0.0.1:5432 scripts/e2e_checks.sh
#
# E2E_POSTGRES names a Postgres server (no database) whose user may create databases; each stack gets a
# fresh database there (`cosmos_e2e_<n>`, dropped first). Three stacks, one after the other, on port 8000
# (E2E_PORT), with the fake GitHub of tests/github_fake.py on 9100 (E2E_FAKE_PORT):
#
#   1. dev login, with live runs and passkeys on (both off by default; the unit tests cover them off):
#      scripts/smoke_stack.py, then scripts/mcp_oauth_check.py and scripts/agent_bridge_check.py (they need
#      the rollback fixture the smoke test uploads);
#   2. dev login and the fake's GitHub App: scripts/github_app_check.py;
#   3. a fresh server with neither (no site admin yet): scripts/setup_check.py with the code
#      `cosmos setup-code` prints.
#
# E2E_WEB_DIST names a built web app (`npm run build` in web/) for the servers to serve; the smoke test checks
# the app's pages are served, so it fails without one. Logs go to E2E_LOGS (default: a temp dir); a failing
# stack's server and worker logs are printed. Needs psql, curl and the locked environment (`uv sync --locked`).
# Exits non-zero on the first failing check.
set -euo pipefail

: "${E2E_POSTGRES:?set E2E_POSTGRES to a Postgres server URL, such as postgresql://cosmos:cosmos@127.0.0.1:5432}"
PORT="${E2E_PORT:-8000}"
FAKE_PORT="${E2E_FAKE_PORT:-9100}"
LOGS="${E2E_LOGS:-$(mktemp -d)}"
URL="http://localhost:$PORT"
FAKE="http://127.0.0.1:$FAKE_PORT"
mkdir -p "$LOGS"
export PYTHON_DOTENV_DISABLED=1 UV_NO_ENV_FILE=1
if [ -n "${E2E_WEB_DIST:-}" ]; then export COSMOS_WEB_DIST="$E2E_WEB_DIST"; fi

pids=()
stop_all() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  pids=()
  # the next stack must not find this one still answering on the port
  for _ in $(seq 30); do
    curl -sf "$URL/healthz" > /dev/null || return 0
    sleep 1
  done
  echo "a stopped stack still answers on $URL"
  return 1
}
trap stop_all EXIT

fresh_database() {
  local name="cosmos_e2e_$1"
  psql "$E2E_POSTGRES/postgres" -qc "DROP DATABASE IF EXISTS $name WITH (FORCE)" -c "CREATE DATABASE $name"
  echo "postgresql+psycopg://${E2E_POSTGRES#postgresql://}/$name"
}

# start_stack NAME [VAR=value ...]: migrate a fresh database, then serve and work on it in the background.
start_stack() {
  local name="$1"
  shift
  export COSMOS_DATABASE_URL
  COSMOS_DATABASE_URL="$(fresh_database "$name")"
  export COSMOS_PUBLIC_URL="$URL" COSMOS_SECRET_KEY="e2e-not-a-secret-but-32-characters" COSMOS_BLOB_DIR="$LOGS/blobs-$name"
  for assignment in "$@"; do export "${assignment?}"; done
  uv run --locked cosmos migrate > "$LOGS/$name-migrate.log" 2>&1
  uv run --locked cosmos serve --host 127.0.0.1 --port "$PORT" > "$LOGS/$name-serve.log" 2>&1 &
  pids+=($!)
  uv run --locked cosmos worker > "$LOGS/$name-worker.log" 2>&1 &
  pids+=($!)
  for _ in $(seq 60); do
    if curl -sf "$URL/healthz" > /dev/null; then return 0; fi
    sleep 1
  done
  echo "the $name stack did not answer /healthz"
  cat "$LOGS/$name-serve.log"
  return 1
}

# check NAME SCRIPT ARGS...: run one check script; on failure show the stack's logs and stop. Only the
# script's name is printed (the setup check's arguments hold the setup code).
check() {
  local name="$1" script="$2"
  shift 2
  echo "::group::$script"
  if ! uv run --locked python "$script" "$@"; then
    echo "::endgroup::"
    echo "FAILED: $script"
    echo "--- server log"; tail -n 200 "$LOGS/$name-serve.log"
    echo "--- worker log"; tail -n 200 "$LOGS/$name-worker.log"
    exit 1
  fi
  echo "::endgroup::"
}

end_stack() {
  stop_all
  unset COSMOS_DEV_LOGIN COSMOS_LIVE_RUNS COSMOS_PASSKEYS COSMOS_GITHUB_URL COSMOS_GITHUB_API_URL COSMOS_OIDC_ISSUER COSMOS_GITHUB_APP_ID \
    COSMOS_GITHUB_APP_SLUG COSMOS_GITHUB_CLIENT_ID COSMOS_GITHUB_CLIENT_SECRET COSMOS_GITHUB_WEBHOOK_SECRET \
    COSMOS_GITHUB_APP_PRIVATE_KEY_FILE
}

# 1. the API, MCP's OAuth flow and the agent bridge
start_stack dev COSMOS_DEV_LOGIN=true COSMOS_LIVE_RUNS=true COSMOS_PASSKEYS=true
check dev scripts/smoke_stack.py --url "$URL"
check dev scripts/mcp_oauth_check.py --url "$URL"
check dev scripts/agent_bridge_check.py --url "$URL"
end_stack

# The fake GitHub stays up for the last two stacks. Its env file names the App it plays.
uv run --locked python tests/github_fake.py --port "$FAKE_PORT" --state "$LOGS/fake-github" \
  > "$LOGS/fake-github.log" 2>&1 &
fake_pid=$!
for _ in $(seq 30); do [ -f "$LOGS/fake-github/env" ] && break; sleep 1; done
[ -f "$LOGS/fake-github/env" ] || { cat "$LOGS/fake-github.log"; exit 1; }

# 2. the GitHub App against the fake
# shellcheck disable=SC1091
. "$LOGS/fake-github/env"
start_stack app COSMOS_DEV_LOGIN=true
check app scripts/github_app_check.py --url "$URL" --fake "$FAKE"
end_stack

# 3. first-run setup: no dev login and no GitHub sign-in of its own, GitHub being the fake
start_stack setup COSMOS_GITHUB_URL="$FAKE" COSMOS_GITHUB_API_URL="$FAKE/api"
code="$(uv run --locked --quiet cosmos setup-code | head -n 1 | tr -d '[:space:]')"
check setup scripts/setup_check.py --url "$URL" --fake "$FAKE" --code "$code"
end_stack
kill "$fake_pid" 2>/dev/null || true
echo "all end-to-end checks passed"
