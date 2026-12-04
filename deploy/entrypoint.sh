#!/bin/sh
# Container entrypoint: `serve` and `worker` first bring the schema up to date, then exec cosmos.
# Any other cosmos subcommand runs as-is; anything else (e.g. `sh`) is exec'd directly.
#
#   COSMOS_MIGRATE_ON_START=false   skip the migration step
#   COSMOS_DB_WAIT_SECONDS=60       how long to wait for Postgres to accept connections
set -eu

migrate() {
    # A Postgres advisory lock serialises web and worker starting at the same time.
    python - <<'PY'
import os
import re
import sys
import time

import psycopg

from cosmos.config import get_settings
from cosmos.migrations import upgrade

url = get_settings().database_url
libpq_url = re.sub(r"^postgresql\+\w+://", "postgresql://", url)
deadline = time.monotonic() + float(os.environ.get("COSMOS_DB_WAIT_SECONDS", "60"))
while True:
    try:
        conn = psycopg.connect(libpq_url, connect_timeout=5, autocommit=True)
        break
    except psycopg.OperationalError as exc:
        if time.monotonic() > deadline:
            sys.exit(f"cosmos-entrypoint: database not reachable: {exc}")
        print("cosmos-entrypoint: waiting for the database...", file=sys.stderr)
        time.sleep(2)
with conn:
    conn.execute("SELECT pg_advisory_lock(hashtext('cosmos-migrate'))")
    upgrade(url)
    print("cosmos-entrypoint: database is up to date", file=sys.stderr)
PY
}

[ "$#" -eq 0 ] && set -- serve

case "$1" in
    serve | worker)
        if [ "${COSMOS_MIGRATE_ON_START:-true}" = "true" ]; then
            migrate
        fi
        exec cosmos "$@"
        ;;
    upload | import-drive | login | doctor | migrate | reindex | health | rescan | create-admin | site-admins \
        | create-project | setup-code | github-sync | compact | backup | --help | --version)
        exec cosmos "$@"
        ;;
    *)
        exec "$@"
        ;;
esac
