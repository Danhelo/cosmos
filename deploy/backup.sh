#!/usr/bin/env bash
# Back up a cosmos stack: pg_dump of the database + copy of the blob store. Safe to run from cron:
# non-interactive, takes a lock so runs never overlap, writes dumps atomically, exits non-zero on failure.
#
# Usage: backup.sh [ENV_FILE]      (ENV_FILE, if given, is sourced first; handy for cron)
#
# Where things come from (first match wins):
#   database  BACKUP_DATABASE_URL set  -> local pg_dump against that URL (pg_dump >= 17 on PATH)
#             otherwise                -> `docker exec` pg_dump inside the stack's `db` container
#   blobs     BACKUP_BLOB_DIR set      -> that directory
#             otherwise                -> the host path of the `web` container's /data/blobs volume
#   Containers are found by compose labels: project BACKUP_COMPOSE_PROJECT (default: $COMPOSE_PROJECT_NAME
#   or "cosmos"; on Coolify it is the resource UUID shown in the container names) and service names
#   BACKUP_DB_SERVICE / BACKUP_WEB_SERVICE (default "db" / "web"; set them if your compose file renames
#   the services, e.g. cosmos-db / cosmos-web).
#
# Where things go:
#   BACKUP_DIR     local directory for dumps (default /var/backups/cosmos); keeps BACKUP_KEEP newest (14)
#   BACKUP_REMOTE  optional off-box target. "rclone:<remote>:<path>" uses rclone, anything else is an
#                  rsync destination ("user@host:/path" or a mounted path). Dumps and blobs are copied there.
#                  Without it, blobs are mirrored into BACKUP_DIR/blobs (same disk: not a real backup).
#   BACKUP_SKIP_BLOBS=true   skip blobs (e.g. COSMOS_STORAGE=s3, where the bucket has its own backups)
#
# Example cron line (root, nightly 03:17):
#   17 3 * * * /opt/cosmos/deploy/backup.sh /etc/cosmos-backup.env >> /var/log/cosmos-backup.log 2>&1
set -euo pipefail
umask 077

if [[ $# -ge 1 ]]; then
    set -a
    # shellcheck source=/dev/null
    . "$1"
    set +a
fi

BACKUP_DIR=${BACKUP_DIR:-/var/backups/cosmos}
BACKUP_KEEP=${BACKUP_KEEP:-14}
BACKUP_REMOTE=${BACKUP_REMOTE:-}
BACKUP_SKIP_BLOBS=${BACKUP_SKIP_BLOBS:-false}
BACKUP_COMPOSE_PROJECT=${BACKUP_COMPOSE_PROJECT:-${COMPOSE_PROJECT_NAME:-cosmos}}
BACKUP_DB_SERVICE=${BACKUP_DB_SERVICE:-db}
BACKUP_WEB_SERVICE=${BACKUP_WEB_SERVICE:-web}
POSTGRES_USER=${POSTGRES_USER:-cosmos}
POSTGRES_DB=${POSTGRES_DB:-cosmos}

log() { printf '%s cosmos-backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

container_for() {
    local service=$1 id
    id=$(docker ps -q \
        --filter "label=com.docker.compose.project=${BACKUP_COMPOSE_PROJECT}" \
        --filter "label=com.docker.compose.service=${service}" | head -n1)
    [[ -n $id ]] || die "no running '${service}' container in compose project '${BACKUP_COMPOSE_PROJECT}'"
    printf '%s' "$id"
}

# Percent-decode $1 into $decoded: each %XX becomes its byte, anything else (a backslash, a `%` not followed
# by two hex digits) stays as it is.
percent_decode() {
    local LC_ALL=C rest=$1 byte
    decoded=""
    while [[ -n $rest ]]; do
        if [[ $rest =~ ^%([0-9A-Fa-f]{2}) ]]; then
            printf -v byte '%b' "\\x${BASH_REMATCH[1]}"
            decoded+=$byte
            rest=${rest:3}
        else
            decoded+=${rest:0:1}
            rest=${rest:1}
        fi
    done
}

# Split a database URL ($1) into $db_url, the same URL without its password, and $db_password, the password
# decoded (empty when the URL has none). The user and password end at the last `@`, so a password with a raw
# `@` or `/` (which a URL should percent-encode, but people paste them) is still taken out of the URL.
split_database_url() {
    local url=${1/postgresql+psycopg:/postgresql:} scheme rest userinfo user
    db_url=$url
    db_password=""
    [[ $url =~ ^([A-Za-z][A-Za-z0-9+.-]*://)(.*)$ ]] || return 0
    scheme=${BASH_REMATCH[1]}
    rest=${BASH_REMATCH[2]}
    [[ $rest == *@* ]] || return 0
    userinfo=${rest%@*}
    [[ $userinfo == *:* ]] || return 0
    user=${userinfo%%:*}
    percent_decode "${userinfo#*:}"
    db_password=$decoded
    db_url="${scheme}${user}@${rest##*@}"
}

require() {
    local cmd
    for cmd in "$@"; do
        command -v "$cmd" >/dev/null 2>&1 || die "'$cmd' is required but not installed"
    done
}

require flock
if [[ -n ${BACKUP_DATABASE_URL:-} ]]; then require pg_dump pg_restore; else require docker; fi
if [[ $BACKUP_REMOTE == rclone:* ]]; then require rclone; elif [[ $BACKUP_SKIP_BLOBS != true || -n $BACKUP_REMOTE ]]; then
    require rsync
fi

mkdir -p "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.lock"
flock -n 9 || die "another backup is running (lock $BACKUP_DIR/.lock)"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
dump="$BACKUP_DIR/cosmos-$stamp.dump"
partial="$dump.partial"
trap 'rm -f "$partial"' EXIT

# --- database --------------------------------------------------------------------------------
if [[ -n ${BACKUP_DATABASE_URL:-} ]]; then
    log "dumping database with local pg_dump"
    split_database_url "$BACKUP_DATABASE_URL"
    if [[ -n $db_password ]]; then
        # the password goes to pg_dump in PGPASSWORD, never on its command line (visible to `ps`)
        PGPASSWORD=$db_password
        export PGPASSWORD
    fi
    pg_dump --format=custom --no-owner --file="$partial" "$db_url"
    pg_restore --list "$partial" >/dev/null
else
    db=$(container_for "$BACKUP_DB_SERVICE")
    log "dumping database from container ${db}"
    docker exec "$db" pg_dump --format=custom --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB" >"$partial"
    docker exec -i "$db" pg_restore --list <"$partial" >/dev/null
fi
[[ -s $partial ]] || die "pg_dump produced an empty file"
mv "$partial" "$dump"
log "wrote $dump ($(du -h "$dump" | cut -f1))"

# Keep the newest BACKUP_KEEP dumps.
mapfile -t old < <(find "$BACKUP_DIR" -maxdepth 1 -name 'cosmos-*.dump' -printf '%f\n' | sort -r \
    | tail -n +"$((BACKUP_KEEP + 1))")
for name in "${old[@]}"; do
    rm -f -- "${BACKUP_DIR:?}/$name"
done

# --- blobs -----------------------------------------------------------------------------------
# Blobs are content-addressed and never rewritten, so copies are incremental and never --delete.
blob_src=""
if [[ $BACKUP_SKIP_BLOBS != true ]]; then
    if [[ -n ${BACKUP_BLOB_DIR:-} ]]; then
        blob_src=$BACKUP_BLOB_DIR
    else
        web=$(container_for "$BACKUP_WEB_SERVICE")
        blob_src=$(docker inspect -f \
            '{{range .Mounts}}{{if eq .Destination "/data/blobs"}}{{.Source}}{{end}}{{end}}' "$web")
    fi
    [[ -n $blob_src && -d $blob_src ]] || die "blob directory not found (${blob_src:-unset}); set BACKUP_BLOB_DIR"
fi

# --- copy off-box ----------------------------------------------------------------------------
if [[ -z $BACKUP_REMOTE ]]; then
    if [[ -n $blob_src ]]; then
        log "mirroring blobs into $BACKUP_DIR/blobs (no BACKUP_REMOTE: this copy lives on the same disk)"
        rsync -a "$blob_src/" "$BACKUP_DIR/blobs/"
    fi
elif [[ $BACKUP_REMOTE == rclone:* ]]; then
    target=${BACKUP_REMOTE#rclone:}
    log "copying dumps to $target with rclone"
    rclone copy --include 'cosmos-*.dump' "$BACKUP_DIR" "$target/db"
    if [[ -n $blob_src ]]; then
        log "copying blobs to $target/blobs with rclone"
        rclone copy "$blob_src" "$target/blobs"
    fi
else
    log "copying dumps to $BACKUP_REMOTE with rsync"
    rsync -a --include 'cosmos-*.dump' --exclude '*' "$BACKUP_DIR/" "$BACKUP_REMOTE/db/"
    if [[ -n $blob_src ]]; then
        log "copying blobs to $BACKUP_REMOTE/blobs with rsync"
        rsync -a "$blob_src/" "$BACKUP_REMOTE/blobs/"
    fi
fi

log "done"
