# Self-hosting cosmos

cosmos is a small web app for sharing [Inspect](https://inspect.aisi.org.uk/) eval runs (and the
`orbit_audit` branches, rollbacks and interventions that ma-auto-evals adds). It ships as one Docker image,
published for `linux/amd64` and `linux/arm64` as `ghcr.io/danhelo/cosmos`, that runs as two processes:

| Process | What it does |
| --- | --- |
| `web` (`cosmos serve`) | FastAPI API + the built React app, port 8000 |
| `worker` (`cosmos worker`) | parses uploaded runs from the Postgres job queue (give it about 1 GB of memory) |

Next to them it needs **Postgres** (the bundled compose stack runs Postgres 17; 16 and 17 are tested) and a
**blob store**: a directory (the `blobs` volume) or an S3-compatible bucket. Uploaded files live in the blob
store; everything else in the database can be rebuilt from them with `cosmos reindex`.

There are three ways to run it. All three end with the same [first-run setup](#first-run-setup) in the browser,
where you claim the server, register its GitHub App and create the first project, so you do not need to read
deploy notes or create a GitHub app by hand.

| Path | When |
| --- | --- |
| [1. One VM with `docker compose` and Caddy](#path-1-one-vm-with-docker-compose-and-caddy) | a fresh Linux box with ports 80 and 443 free |
| [2. Coolify](#path-2-coolify) | a server that Coolify (or another reverse proxy with compose support) already manages |
| [3. Existing Postgres and S3](#path-3-existing-postgres-and-s3) | you have a managed database and object storage, and run containers elsewhere |

For a quick look on a laptop, see [Local quick start](#local-quick-start).

## Sizing

From the verification stacks in [`verification.md`](verification.md):

- **Memory:** about 1.5 GB for the whole stack. The worker holds one run's text while it parses it; its
  compose limit is 1 GB, and a single 300 MB log stays under 1.5 GB (raise the limit, or
  `COSMOS_MAX_LOG_MB`, for bigger logs).
- **CPU:** one or two cores. The 36-sample mock run (37 files, 2.4 MB) parses in 3.7 s and a three-sample
  rollback run in 0.4 s; uploads are bound by the network.
- **Disk:** the blob store holds the logs as uploaded (`.eval` files are already compressed), so plan on the
  size of your run folders: about 400 runs per GB at the mock run's 2.4 MB, and identical files are stored
  once. The database stays small next to it: 12 runs with 83 samples and 1,449 messages took 11.6 MB (69 MB
  for the whole Postgres volume). The image is about 710 MB.

A 2-core, 4 GB VM with 50 GB of disk holds thousands of typical runs. The admin page shows bytes per run and
how many months remain before the disk warning, and each project has a quota (20 GB by default).

## Path 1: one VM with `docker compose` and Caddy

Requirements: Docker Engine 24+ with the Compose plugin (v2.24+), a hostname pointing at the VM (say
`cosmos.example.org`), and ports 80 and 443 reachable (Caddy gets and renews the certificate).

```bash
git clone https://github.com/Danhelo/cosmos.git
cd cosmos/deploy
cp .env.example .env
```

Set four values in `deploy/.env`:

```bash
POSTGRES_PASSWORD=<output of: openssl rand -hex 24>
COSMOS_SECRET_KEY=<output of: openssl rand -hex 32>
COSMOS_PUBLIC_URL=https://cosmos.example.org
COSMOS_DOMAIN=cosmos.example.org
```

Start it (the first build takes a few minutes; to skip it, set `COSMOS_IMAGE=ghcr.io/danhelo/cosmos:2` and
`COSMOS_PULL_POLICY=always` in `.env`):

```bash
docker compose --profile caddy up -d
docker compose ps                     # web becomes "healthy"
docker compose logs web | grep -A 4 "no site admin"
```

The last command shows the setup code. Open `https://cosmos.example.org/setup` and continue with the
[first-run setup](#first-run-setup).

## Path 2: Coolify

Coolify's own proxy (Traefik) terminates TLS, so the bundled Caddy stays off.

1. **+ New → Public Repository**, `https://github.com/Danhelo/cosmos`, branch `main` (or a release tag),
   **Build Pack: Docker Compose**, **Base Directory** `/deploy`, **Docker Compose Location**
   `/docker-compose.yml`.
2. **web → Domains:** `https://cosmos.example.org:8000` (the `:8000` is the container port; visitors use
   443). Leave the other services without a domain, and add no `ports:`.
3. **Environment Variables:** `POSTGRES_PASSWORD`, `COSMOS_SECRET_KEY` and `COSMOS_PUBLIC_URL` as in path 1.
4. **Deploy**, then read the setup code in the `web` service's logs and open `/setup`.

[`deploy-helos.md`](deploy-helos.md) walks through every screen, including DNS, backups and updates, for the
first cosmos server. Any other reverse proxy works the same way: route the hostname to service `web`, port
8000, lift request body limits (nginx: `client_max_body_size 0;`) and pass `X-Forwarded-Proto` and
`X-Forwarded-For` (cosmos trusts them for https detection).

## Path 3: existing Postgres and S3

Run the image twice, without the bundled database or volumes. Create an empty database and a user that may
create tables in it (migrations run when `serve` and `worker` start, under a Postgres advisory lock), and a
bucket with credentials that can put, get, list and delete objects in it. Then write `cosmos.env`:

```bash
COSMOS_DATABASE_URL=postgresql+psycopg://cosmos:<password>@db.example.internal:5432/cosmos
COSMOS_SECRET_KEY=<openssl rand -hex 32>
COSMOS_PUBLIC_URL=https://cosmos.example.org
COSMOS_STORAGE=s3
COSMOS_S3_BUCKET=cosmos-blobs
COSMOS_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com   # omit for AWS
COSMOS_S3_PREFIX=cosmos/
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_DEFAULT_REGION=auto
```

```bash
docker run -d --name cosmos-web --restart unless-stopped --env-file cosmos.env \
  -p 127.0.0.1:8000:8000 ghcr.io/danhelo/cosmos:2 serve
docker run -d --name cosmos-worker --restart unless-stopped --env-file cosmos.env \
  --memory 1g ghcr.io/danhelo/cosmos:2 worker
docker logs cosmos-web 2>&1 | grep -A 4 "no site admin"
```

Put your TLS proxy in front of `127.0.0.1:8000` (or run the containers on your platform of choice: Fly,
Kubernetes, ECS; anything that runs two containers from one image with the same environment). The setup's
storage step checks the bucket for you.

## First-run setup

A server with no site admin (and no `COSMOS_ADMIN_LOGINS`) prints a one-time **setup code** to its log every
time it starts:

```
cosmos: this server has no site admin yet. To set it up, open
    https://cosmos.example.org/setup
and enter the setup code  ABCD-EFGH-JKLM-NPQR
It works once and expires in 24 hours; every start prints a new one.
```

The code works once and expires after 24 hours. Lost it? Restart `web`, or print a new one with
`docker compose exec web cosmos setup-code`. On `/setup`:

1. **Claim this server:** enter the code. The browser that entered it may run the setup, and whoever signs
   in from it next becomes the site admin.
2. **GitHub App:** cosmos signs people in with a GitHub App that the server owns. "Create the App on GitHub"
   sends GitHub the manifest (the same as [`deploy/github-app-manifest.json`](../deploy/github-app-manifest.json),
   with your URL); you confirm on GitHub, and cosmos stores the new App's id, private key, client secret and
   webhook secret in its database, encrypted with `COSMOS_SECRET_KEY`. Name an organisation to register it
   there (you need to own it). Then **Install on repositories** for the repositories whose people and CI should
   reach cosmos; GitHub sends you back to `/setup`.
3. **Sign in** with GitHub. You are now the site admin; more admins: `cosmos create-admin LOGIN`, or the
   **Admin** page.
4. **First project:** runs live in projects. Create one; link repositories and invite people in its settings.
   A new database already has an empty project, `default`: creating yours deletes it (untick the box to keep
   both), or keep it and rename it in its settings.
5. **Storage:** check that the blob store keeps a file (it writes, reads back and deletes a small one).
6. **Contact email** (optional): shown to people who sign in but cannot open any project yet.

Every step stays on `/setup` for site admins (user menu → **Server setup**).

**Prefer environment variables?** Create the App by hand from `deploy/github-app-manifest.json` (or keep a
GitHub OAuth app, as before v2) and set `COSMOS_GITHUB_CLIENT_ID`, `COSMOS_GITHUB_CLIENT_SECRET` and
`COSMOS_ADMIN_LOGINS=<your-login>` in `.env`. Environment variables always win over what the setup stored, and
with `COSMOS_ADMIN_LOGINS` set no setup code is printed.

Changing `COSMOS_SECRET_KEY` logs everyone out and makes an App stored by the setup unreadable: `/setup` then
offers to register a new one (delete the old App on GitHub).

## Local quick start

On a laptop, with a development login instead of GitHub:

```bash
git clone https://github.com/Danhelo/cosmos.git && cd cosmos/deploy && cp .env.example .env
```

In `deploy/.env`:

```bash
POSTGRES_PASSWORD=<output of: openssl rand -hex 24>
COSMOS_DEV_LOGIN=true
COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml   # publishes 127.0.0.1:8000
```

`docker compose up -d --build`, then open `http://localhost:8000/setup`, enter the code from `docker compose
logs web` and use **Dev login** in the sign-in step (or skip the setup: open
`http://localhost:8000/auth/dev-login?login=<you>&role=admin`). Dev login is refused on an https URL.

## Upload runs

Install the CLI anywhere you have run folders (Python 3.11+; it does not pull in the server):

```bash
uv tool install cosmos-evals          # or: pipx install cosmos-evals, pip install cosmos-evals
```

Create a token in the web app under **API tokens** in the user menu (`/settings/tokens`), then:

```bash
cosmos login --url https://cosmos.example.org    # paste the token when asked; --project SLUG to pick one
cosmos doctor                                     # checks the config, the server, the token and the project
cosmos upload path/to/run-folder --pr 12          # prints the run URL; --project SLUG when you have several
```

`cosmos upload` only sends `.eval`, `.json` and `.html` files, refuses `.env`-like and key files, and aborts
if any file (`.eval` logs member by member) contains something that looks like a provider API key. Files the
server already has are skipped, so re-running an upload is cheap. The worker parses the run in the
background; the run page shows progress and any parse error. Any Inspect log folder or single log works; the
branch, diff and intervention views appear when the logs contain `orbit_audit` events.

The server tells the CLI the oldest version it supports; an older CLI prints a warning with the upgrade
command (`uv tool upgrade cosmos-evals`).

From GitHub Actions, use the upload action (`uses: Danhelo/cosmos/action@v2`); see
[`ci-upload.md`](ci-upload.md).

## Projects and who can sign in

Runs live in **projects**, one per team. Each project has members with a role (`viewer`, `uploader` or
`admin`), linked GitHub repositories, settings and a storage quota, and nobody sees a project they cannot
open. **Site admins** run the server: they see every project and the admin pages, and approve new projects.

- Someone can open a project when they can read one of its linked repositories (checked at login and
  re-checked every `COSMOS_ACCESS_CHECK_MINUTES`, default 60; losing access removes them), when a project
  admin invited their GitHub login (in the project's **Settings → Members**; it works before they ever
  signed in), or when they are a site admin. If a repository belongs to an organisation with OAuth app
  restrictions, an org owner has to approve the app.
- `COSMOS_ACCESS_REPO=owner/repo`: the database migration that introduced projects creates the first project
  from it (its slug is the repository's name) and links it to it. An existing v1 server keeps every run in that
  first project, and everyone v1 let in keeps their role there.
- `COSMOS_ALLOWED_LOGINS=alice,bob`: may always open the first project, whatever the repo says (and no
  project once the first one is deleted).
- `COSMOS_ADMIN_LOGINS=alice`: site admins. Site admins can promote others on the **Admin** page, or run
  `cosmos create-admin LOGIN`.
- Users are matched by their numeric GitHub id, so a renamed or re-registered login cannot take over
  someone else's account.

New projects: with `COSMOS_PROJECT_CREATION=approval` (the default) any GitHub account can sign in, and may
request a project (three waiting at a time) at `/projects/new`, and a site admin approves or declines it on
**Admin → Projects** (the header shows how many wait; set `COSMOS_ADMIN_WEBHOOK_URL` to also get a message per
request, e.g. a Slack incoming webhook). `admin` lets only site admins create projects (on the same page, or
`cosmos create-project SLUG --name N --repo owner/name`), and people without a project cannot sign in. `open`
approves requests at once, for a server inside one organisation. Each project's storage is capped at its own
quota, else `COSMOS_DEFAULT_PROJECT_QUOTA_GB` (default 20, 0 = unlimited); uploads over it are refused with
507.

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

## Feedback

Every page has a **Feedback** button (in the user menu on phones) that sends a bug, an idea or a question,
with the page details the sender sees and may trim, and optionally a screenshot. Site admins read and triage
the reports on **Admin → Feedback**; senders follow theirs on **My feedback**. To turn reports into GitHub
issues, install the GitHub App on a repository with Issues write (the App `/setup` registers asks for it) and
set `COSMOS_FEEDBACK_REPO=owner/name`; `COSMOS_FEEDBACK_AUTO_ISSUE=true` files every bug report as it arrives
(by default only when a site admin presses **Create GitHub issue**). Issues never carry the screenshot, run names or transcript text, and name
the project only when its settings allow it. Reports say which app version the browser ran: a build from a
git checkout reads the commit itself; for an image built without `.git`, set `COSMOS_VERSION` in
`deploy/.env` (the compose build passes it on as the build arg `VITE_COSMOS_VERSION`).

## Configuration

Every variable is documented in [`deploy/.env.example`](../deploy/.env.example). The ones worth knowing:

- `COSMOS_SECRET_KEY` is required (the server refuses to start without it) unless the instance is a local
  `COSMOS_DEV_LOGIN=true` one without GitHub sign-in. It signs session cookies and encrypts the stored GitHub
  tokens and the App the setup registered.
- The server answers only to the host in `COSMOS_PUBLIC_URL` (and `localhost`); add other names to
  `COSMOS_ALLOWED_HOSTS`. Cookie-authenticated POST/PUT/PATCH/DELETE requests must come from the same origin.
  Responses are gzip-compressed by the app itself, so a proxy does not need its own compression.
- `COSMOS_MAX_LOG_MB` (default 512) caps the uncompressed size of one log: a `.eval` by what its members expand
  to, a `.json` file (read whole) by its size.
- An upload that receives nothing for `COSMOS_STALE_UPLOAD_HOURS` (default 24) is treated as abandoned: the
  worker soft-deletes it (it checks hourly, so no cron is needed for that). Before then the runs list marks it
  "stalled" once nothing has arrived for an hour; its uploader can resume it by running the same
  `cosmos upload` again. Like other deleted runs, it and its unused blobs are purged only when `cosmos compact`
  runs, once it has been deleted for 30 days (see [Upgrades and maintenance](#upgrades-and-maintenance)).

## Agents (MCP)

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

## Storage

By default blobs go to the `blobs` volume. The admin page shows bytes per run, disk use and how many months
remain before the warning threshold; above `COSMOS_DISK_WARN_PCT` (70) a banner appears and above
`COSMOS_DISK_REFUSE_PCT` (90) uploads are refused.

For S3-compatible storage (AWS, Oracle Object Storage, Cloudflare R2, MinIO) set `COSMOS_STORAGE=s3`,
`COSMOS_S3_BUCKET`, `COSMOS_S3_ENDPOINT` (omit for AWS), `COSMOS_S3_PREFIX` and the standard `AWS_*`
credentials, as in [path 3](#path-3-existing-postgres-and-s3). Existing disk blobs are not moved
automatically; copy them to the bucket (same keys) before switching.

## Backups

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
container if you prefer your own tooling. With path 3, back up your database and bucket with your provider's
tools. Keep `COSMOS_SECRET_KEY` with the backup: without it the stored GitHub App cannot be read.

## Upgrades and maintenance

```bash
git pull && docker compose up -d --build        # or bump COSMOS_IMAGE and `docker compose pull && up -d`
docker compose exec web cosmos reindex          # re-parse every run after parser improvements
docker compose exec web cosmos health --all     # recompute run health without re-parsing (after 0009_health)
docker compose exec web cosmos compact          # retention: drop derived rows of old unpinned runs,
                                                # delete abandoned uploads, purge runs deleted 30+ days ago
docker compose logs -f web worker
```

Each release's [`CHANGELOG.md`](../CHANGELOG.md) entry has **Deploy notes**: migrations (they run on start),
whether a `cosmos reindex` is needed, and new variables. Nothing runs `compact` automatically: run it now and
then, or from cron next to the backup (`docker compose exec -T web cosmos compact` from `deploy/`). Until it
runs, deleted runs keep their rows and blobs.

## Troubleshooting

- **`web` never becomes healthy:** `docker compose logs web`. Most often the database password changed
  after the `db` volume was created (Postgres keeps the first password) or `COSMOS_SECRET_KEY` is missing
  with an https public URL.
- **No setup code in the log:** the server has a site admin already, or `COSMOS_ADMIN_LOGINS` is set; sign in
  as that admin. `cosmos setup-code` says which.
- **"wrong or expired setup code":** codes expire after 24 hours and a restart replaces them; use the newest
  one from the log, or `cosmos setup-code`.
- **GitHub says the redirect URI is not associated:** the App's (or OAuth app's) callback URL must be exactly
  `${COSMOS_PUBLIC_URL}/auth/callback`. Registering the App through `/setup` sets it from `COSMOS_PUBLIC_URL`,
  so set that first.
- **Logged in users bounce back to login, or see no projects:** they cannot read any linked repository and
  have no invite (with `COSMOS_PROJECT_CREATION=admin` they are refused at login), or an org restricts the
  app. Invite them in the project's settings, or link a repository they can read.
- **Runs stay `queued`:** the worker is not running or crashed; `docker compose logs worker`.
- **The CLI misbehaves:** `cosmos doctor` names the failing part: config file, server, token or project.
