# Self-hosting cosmos

cosmos is a small web app for sharing [Inspect](https://inspect.aisi.org.uk/) eval runs (and the
`orbit_audit` branches, rollbacks and interventions that ma-auto-evals adds). It ships as one Docker image
and a `docker compose` stack:

| Service | What it does |
| --- | --- |
| `web` | FastAPI API + the built React app, port 8000 inside the stack |
| `worker` | same image, parses uploaded runs from the Postgres job queue (memory capped at 1 GB) |
| `db` | Postgres 17, data in the `db` volume |
| `caddy` | optional (profile `caddy`): TLS reverse proxy for hosts without one |

Uploaded files live in the `blobs` volume (or an S3 bucket). Everything else in the database can be rebuilt
from them with `cosmos reindex`. The image is published for `linux/amd64` and `linux/arm64`.

Requirements: Docker Engine 24+ with the Compose plugin (v2.24+), about 1.5 GB RAM, and disk for your logs
(Inspect `.eval` files are already compressed; plan on roughly the size of your run folders).

## 1. Quick start on your machine

This runs cosmos on `http://localhost:8000` with a development login, so you do not need a GitHub OAuth app.

```bash
git clone https://github.com/Danhelo/cosmos.git
cd cosmos/deploy
cp .env.example .env
```

Edit `deploy/.env`:

```bash
POSTGRES_PASSWORD=<output of: openssl rand -hex 24>
COSMOS_DEV_LOGIN=true
# publish 127.0.0.1:8000 (otherwise the stack has no host ports at all)
COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml
```

Start it (the first build takes a few minutes):

```bash
docker compose up -d --build
docker compose ps          # web should become "healthy"
```

Log in by opening `http://localhost:8000/auth/dev-login?login=<your-github-login>`, then make yourself a
site admin (or log in with `&role=admin` straight away):

```bash
docker compose exec web cosmos create-admin <your-github-login>
```

### Upload a run

Install the CLI anywhere you have run folders (it only needs Python 3.11+):

```bash
uv tool install "cosmos-evals @ git+https://github.com/Danhelo/cosmos"
# or: pipx install "git+https://github.com/Danhelo/cosmos"
```

Create a token in the web app under **API tokens** in the user menu, at `/settings/tokens`, then:

```bash
cosmos login --url http://localhost:8000          # paste the token when asked; --project SLUG to pick one
cosmos upload path/to/run-folder --pr 12          # prints the run URL; --project SLUG when you have several
```

`cosmos upload` only sends `.eval`, `.json` and `.html` files, refuses `.env`-like and key files, and aborts
if any file (`.eval` logs member by member) contains something that looks like a provider API key. Files the
server already has are skipped, so re-running an upload is cheap. The worker parses the run in the
background; the run page shows progress and any parse error.

Any Inspect log folder works. The branch, diff and intervention views appear when the logs contain
`orbit_audit` events.

## 2. Production with GitHub login

### DNS and TLS

Point a hostname (say `cosmos.example.org`) at your server. cosmos itself speaks plain HTTP on port 8000
inside the compose network; something in front must terminate TLS. Pick one:

- **No proxy on the host yet:** use the bundled Caddy profile. Ports 80 and 443 must be free and reachable.
  Set `COSMOS_DOMAIN=cosmos.example.org` in `.env` and start with `docker compose --profile caddy up -d`.
  Caddy gets and renews the certificate itself.
- **Existing reverse proxy** (Traefik, nginx, Coolify, ...): route the hostname to service `web`, port
  `8000`, on the compose network, or publish a port with an override file like `docker-compose.local.yml`
  and proxy to it. Run uploads can be large: lift request body limits (nginx: `client_max_body_size 0;`)
  and keep `X-Forwarded-Proto` / `X-Forwarded-For` headers (cosmos trusts them for https detection).
- **Coolify:** see [`deploy-helos.md`](deploy-helos.md) for a full walk-through.

### GitHub OAuth app

1. GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App** (or the same under an
   organisation's settings).
2. Homepage URL: `https://cosmos.example.org`.
   Authorization callback URL: `https://cosmos.example.org/auth/callback`.
3. Register, then **Generate a new client secret**. Copy the client ID and secret.

### Projects and who can log in

Runs live in **projects**, one per team. Each project has members with a role (`viewer`, `uploader` or
`admin`), linked GitHub repositories, settings and a storage quota, and nobody sees a project they cannot
open. **Site admins** run the server: they see every project and the admin pages, and approve new projects.

- Someone can open a project when they can read one of its linked repositories (checked at login and
  re-checked every `COSMOS_ACCESS_CHECK_MINUTES`, default 60; losing access removes them), when a project
  admin invited their GitHub login (in the project's **Settings → Members**; it works before they ever
  signed in), or when they are a site admin. Because a private repository is only visible with the `repo`
  OAuth scope, cosmos asks for `repo` while any repository is linked or anyone may request a project (and
  only `read:user` otherwise). If a repository belongs to an organisation with OAuth app restrictions, an
  org owner has to approve the app.
- `COSMOS_ACCESS_REPO=owner/repo`: the database migration that introduced projects creates the first project
  from it (its slug is the repository's name) and links it to it. An existing v1 server keeps every run in that
  first project, and everyone v1 let in keeps their role there (v1 admins outside `COSMOS_ADMIN_LOGINS` as
  project admins; promote them again on the **Admin** page if they should run the server).
- `COSMOS_ALLOWED_LOGINS=alice,bob`: may always open the first project, whatever the repo says (and no
  project once the first one is deleted).
- `COSMOS_ADMIN_LOGINS=alice`: site admins. Site admins can promote others on the **Admin** page, or run
  `cosmos create-admin LOGIN`.
- Users are matched by their numeric GitHub id, so a renamed or re-registered login cannot take over
  someone else's account.

New projects: with `COSMOS_PROJECT_CREATION=approval` (the default) any GitHub account can sign in, and may
request a project (three waiting at a time) at `/projects/new`, and a site admin approves or declines it on **Admin → Projects** (the header
shows how many wait; set `COSMOS_ADMIN_WEBHOOK_URL` to also get a message per request, e.g. a Slack incoming
webhook). `admin` lets only site admins create projects (on the same page, or `cosmos create-project SLUG
--name N --repo owner/name`), and people without a project cannot sign in. `open` approves requests at once,
for a server inside one organisation. Each project's storage is capped at its own quota, else
`COSMOS_DEFAULT_PROJECT_QUOTA_GB` (default 20, 0 = unlimited); uploads over it are refused with 507.

When someone can upload to several projects, `cosmos upload` needs `--project SLUG` (or `COSMOS_PROJECT`,
`project` in the run's `manifest.json`, or `cosmos login --project SLUG`); a token bound to a project uploads
there.

Share links: a project admin can let members share a run, sample, branch or range of a transcript with people
who have no account (project settings, **Sharing**; off by default, links live at most 30 days unless the admin
changes it, and lowering it shortens the links already made). Anyone holding a link reads what it was made for
at `/s/<token>` until it expires or is revoked (deleting a run revokes its links), and nothing else of the
project. Requests through share links are limited per client IP address to
`COSMOS_SHARE_RATE_PER_MINUTE` (default 120) per server process; `cosmos serve` takes the client address from
the proxy's `X-Forwarded-For`. The tokens never appear in cosmos's own logs, but a reverse proxy's access log
records the full `/s/<token>` URL: keep those logs private, or leave the path out of them.

### Feedback

Every page has a **Feedback** button (in the user menu on phones) that sends a bug, an idea or a question,
with the page details the sender sees and may trim, and optionally a screenshot. Site admins read and triage
the reports on **Admin → Feedback**; senders follow theirs on **My feedback**. To turn reports into GitHub
issues, install the GitHub App on a repository with Issues write and set `COSMOS_FEEDBACK_REPO=owner/name`;
`COSMOS_FEEDBACK_AUTO_ISSUE=true` files every bug report as it arrives (by default only when a site admin
presses **Create GitHub issue**). Issues never carry the screenshot, run names or transcript text, and name
the project only when its settings allow it. Reports say which app version the browser ran: a build from a
git checkout reads the commit itself; for an image built without `.git`, set `COSMOS_VERSION` in
`deploy/.env` (the compose build passes it on as the build arg `VITE_COSMOS_VERSION`).

### Configure

In `deploy/.env` (every variable is documented in [`deploy/.env.example`](../deploy/.env.example)):

```bash
POSTGRES_PASSWORD=<openssl rand -hex 24>
COSMOS_PUBLIC_URL=https://cosmos.example.org
COSMOS_SECRET_KEY=<openssl rand -hex 32>
COSMOS_GITHUB_CLIENT_ID=...
COSMOS_GITHUB_CLIENT_SECRET=...
COSMOS_ACCESS_REPO=your-org/your-evals-repo
COSMOS_ADMIN_LOGINS=your-login
COSMOS_DEV_LOGIN=false
# and remove COMPOSE_FILE=...local.yml unless you proxy to 127.0.0.1:8000 yourself
```

`COSMOS_SECRET_KEY` is required (the server refuses to start without it) unless the instance is a local
`COSMOS_DEV_LOGIN=true` one without GitHub OAuth; it signs session cookies and encrypts the stored GitHub
tokens. Dev login is always refused on an https URL.

The server answers only to the host in `COSMOS_PUBLIC_URL` (and `localhost`); add other names to
`COSMOS_ALLOWED_HOSTS`. Cookie-authenticated POST/PUT/PATCH/DELETE requests must come from the same
origin. Responses are gzip-compressed by the app itself, so a proxy does not need its own compression.
`COSMOS_MAX_LOG_MB` (default 512) caps the uncompressed size of one log: a `.eval` by what its members expand
to, a `.json` file (read whole) by its size.
An upload that receives nothing for `COSMOS_STALE_UPLOAD_HOURS` (default 24) is treated as abandoned: the
worker soft-deletes it (it checks hourly, so no cron is needed for that). Before then the runs list marks it
"stalled" once nothing has arrived for an hour; its uploader can resume it by running the same
`cosmos upload` again. Like other deleted runs, it and its unused blobs are purged only when `cosmos compact`
runs, once it has been deleted for 30 days (see [Upgrades and maintenance](#upgrades-and-maintenance)).

### Agents (MCP)

cosmos serves an MCP server at `<COSMOS_PUBLIC_URL>/mcp`, so Claude, ChatGPT, Codex, Claude Code, Cursor,
VS Code and Gemini CLI can read runs as the person who connects them; each user finds the steps on
**Connect an agent** in the user menu. cosmos is its own OAuth authorization server for it, so there is
nothing to set up beyond these, all optional:

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_MCP` | `true` | serve `/mcp`, the OAuth endpoints and the consent page; `false` turns them off |
| `COSMOS_OAUTH_DCR` | `true` | let clients register themselves (dynamic client registration, 10 an hour per IP) |
| `COSMOS_RATE_LIMIT_PER_MINUTE` | `600` | requests per user per minute, API and MCP together, per server process (`0`: no limit; uploads are not counted) |

Agents' tokens are bound to `<COSMOS_PUBLIC_URL>/mcp`, so `COSMOS_PUBLIC_URL` must be exactly the URL people
use; changing it later disconnects every agent. Behind a reverse proxy, forward `X-Forwarded-For` so the
registration limit counts real client addresses. The OAuth metadata, token and registration endpoints, `/mcp`
and `/llms.txt` answer cross-origin requests (they take no cookies), so browser-based clients work.

To run a released image instead of building from the checkout:

```bash
COSMOS_IMAGE=ghcr.io/danhelo/cosmos:0.1.0
COSMOS_PULL_POLICY=always
```

Then `docker compose up -d` (add `--profile caddy` if you use it). Database migrations run automatically
when `web` and `worker` start.

### Storage

By default blobs go to the `blobs` volume. The admin page shows bytes per run, disk use and how many months
remain before the warning threshold; above `COSMOS_DISK_WARN_PCT` (70) a banner appears and above
`COSMOS_DISK_REFUSE_PCT` (90) uploads are refused.

For S3-compatible storage (AWS, Oracle Object Storage, Cloudflare R2, MinIO):

```bash
COSMOS_STORAGE=s3
COSMOS_S3_BUCKET=cosmos-blobs
COSMOS_S3_ENDPOINT=https://<namespace>.compat.objectstorage.<region>.oraclecloud.com   # omit for AWS
COSMOS_S3_PREFIX=cosmos/
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_DEFAULT_REGION=...
```

Existing disk blobs are not moved automatically; copy them to the bucket (same keys) before switching.

### Backups

[`deploy/backup.sh`](../deploy/backup.sh) dumps the database (`pg_dump` inside the `db` container,
verified with `pg_restore --list`) and copies the blob store, optionally off the box with rsync or rclone.
It locks against overlapping runs and is meant for cron as root on the Docker host:

```bash
cat > /etc/cosmos-backup.env <<'EOF'
BACKUP_COMPOSE_PROJECT=cosmos            # COMPOSE_PROJECT_NAME of the stack
#BACKUP_DB_SERVICE=db                    # compose service names, if your compose file renames them
#BACKUP_WEB_SERVICE=web
BACKUP_DIR=/var/backups/cosmos           # dumps (the newest BACKUP_KEEP=14 are kept)
BACKUP_REMOTE=backup@nas:/srv/cosmos     # or rclone:<remote>:<path>; omit for on-box only
EOF
chmod 600 /etc/cosmos-backup.env
echo '17 3 * * * root /path/to/cosmos/deploy/backup.sh /etc/cosmos-backup.env >> /var/log/cosmos-backup.log 2>&1' \
  > /etc/cron.d/cosmos-backup
```

Restore into a fresh stack:

```bash
docker compose up -d db
docker compose exec -T db pg_restore --clean --if-exists --no-owner -U cosmos -d cosmos < cosmos-<stamp>.dump
# put the blobs back into the blobs volume (path: docker volume inspect -f '{{.Mountpoint}}' cosmos_blobs)
rsync -a /backup/blobs/ "$(docker volume inspect -f '{{.Mountpoint}}' cosmos_blobs)/"
docker compose up -d
```

`docker compose exec web cosmos backup /tmp/out` also writes a dump plus a list of blobs from inside the
container if you prefer your own tooling.

### Upgrades and maintenance

```bash
git pull && docker compose up -d --build        # or bump COSMOS_IMAGE and `docker compose pull && up -d`
docker compose exec web cosmos reindex          # re-parse every run after parser improvements
docker compose exec web cosmos health --all     # recompute run health without re-parsing (after 0009_health)
docker compose exec web cosmos compact          # retention: drop derived rows of old unpinned runs,
                                                # delete abandoned uploads, purge runs deleted 30+ days ago
docker compose logs -f web worker
```

Nothing runs `compact` automatically: run it now and then, or from cron next to the backup
(`docker compose exec -T web cosmos compact` from `deploy/`). Until it runs, deleted runs keep their rows and
blobs.

### Uploading from CI

A reusable GitHub Actions workflow uploads a run folder and comments the run URL on the PR; see
[`ci-upload.md`](ci-upload.md).

## Troubleshooting

- **`web` never becomes healthy:** `docker compose logs web`. Most often the database password changed
  after the `db` volume was created (Postgres keeps the first password) or `COSMOS_SECRET_KEY` is missing
  with an https public URL.
- **GitHub says the redirect URI is not associated:** the OAuth app's callback must be exactly
  `${COSMOS_PUBLIC_URL}/auth/callback`.
- **Logged in users bounce back to login, or see no projects:** they cannot read any linked repository and
  have no invite (with `COSMOS_PROJECT_CREATION=admin` they are refused at login), or an org restricts the
  OAuth app. Invite them in the project's settings, or link a repository they can read.
- **Runs stay `queued`:** the worker is not running or crashed; `docker compose logs worker`.
