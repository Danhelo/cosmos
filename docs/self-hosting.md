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

This runs cosmos on `http://localhost:8000` with a development login, so you do not need a GitHub App.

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

### GitHub App

People sign in with GitHub through a **GitHub App** that you register once for your server. Unlike an
OAuth app, it asks for little and only on repositories where it is installed: cosmos never holds a token that
can read or write every private repository someone can see. The same App lets GitHub Actions upload runs
without a stored secret and puts a `cosmos` check on each uploaded commit (see [`ci-upload.md`](ci-upload.md)).

1. GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App** (or the same under an
   organisation's settings, if the organisation should own it).
2. Fill in:
   - **GitHub App name**: e.g. `cosmos-example`. Its URL name (the "slug", as in
     `github.com/apps/cosmos-example`) is `COSMOS_GITHUB_APP_SLUG`.
   - **Homepage URL**: `https://cosmos.example.org`.
   - **Callback URL**: `https://cosmos.example.org/auth/callback`. Tick **Expire user authorization tokens**
     and **Request user authorization (OAuth) during installation**: GitHub then sends people back to the
     callback URL after they install the App, and cosmos forwards them to its setup page, `/github/setup`.
     GitHub leaves the **Setup URL** field off in that case; tick **Redirect on update** so changing an
     installation's repositories also comes back. (Without user authorization during installation, set the
     Setup URL to `https://cosmos.example.org/github/setup` instead.)
   - **Webhook**: active, URL `https://cosmos.example.org/api/github/webhook`, and a secret
     (`openssl rand -hex 32`), which is `COSMOS_GITHUB_WEBHOOK_SECRET`.
3. **Repository permissions**: Metadata read-only (always on), Checks read and write, Pull requests read and
   write (the PR head commit, and the optional PR comment), Contents read-only (commit messages and default
   branches; without it, a run's commit message comes only from its manifest). **Account permissions**:
   none. Feedback forwarding to GitHub issues, when the server uses it, also needs Issues read and write.
4. **Subscribe to events**: Pull request, Check run and Repository. GitHub sends the `installation` and
   `installation_repositories` events to every App without a subscription.
5. **Where can this GitHub App be installed?**: "Any account" if other people's repositories should use your
   server, else "Only on this account".
6. Create it. On its page, note the **App ID** and the **Client ID**, **Generate a new client secret**, and
   **Generate a private key** (a `.pem` file download).

Then set (see [Configure](#configure)):

```bash
COSMOS_GITHUB_APP_ID=123456
COSMOS_GITHUB_APP_SLUG=cosmos-example
COSMOS_GITHUB_CLIENT_ID=Iv23li...
COSMOS_GITHUB_CLIENT_SECRET=...
COSMOS_GITHUB_WEBHOOK_SECRET=...
COSMOS_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/cosmos-app.pem   # mounted into web and worker
# or the PEM itself: COSMOS_GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n"
```

With `COSMOS_GITHUB_APP_ID` set the server signs people in through the App (`COSMOS_GITHUB_AUTH` defaults to
`app`). The private key must reach both `web` and `worker` (the worker posts check runs); with the `_FILE`
form, mount the file into both, e.g. with a compose override. Either one refuses to start when it cannot read
the key or the key is not an RSA private key, and says which variable is wrong. After the first start, run
`cosmos github-sync` once (`docker compose exec web cosmos github-sync`): it reads every installation of the App, so
links made before the webhook was set up get theirs too.

**Installing it.** Whoever owns a repository installs the App on it from `https://github.com/apps/<slug>`
(the project settings page links there for every linked repository without it). GitHub then sends them to
`/github/setup`, which lists the installation's repositories they can read and links them to a project they
administer (at most 20 at a time), or fills in a new project request with them. A repository the App is not
installed on cannot be linked, and its readers do not become project members. A **public** repository, which
anyone can read, is linked only by someone who can push to it (or by a site admin): with the App, its link
also decides where the repository's CI uploads and check runs go. While GitHub has an installation suspended,
its repositories' links stay inactive.

**CI tokens** must be minted for this server: `COSMOS_OIDC_AUDIENCE` is the `aud` they must carry, by default
`COSMOS_PUBLIC_URL` (which `cosmos upload` asks GitHub for, unless the job sets `COSMOS_OIDC_AUDIENCE` too).
Set it only to use another audience in your workflows.

**GitHub Enterprise Server:** set `COSMOS_GITHUB_URL`, `COSMOS_GITHUB_API_URL` and
`COSMOS_OIDC_ISSUER=https://<host>/_services/token`.

#### Moving from the OAuth app

v1 servers used an OAuth app with the `repo` scope. `COSMOS_GITHUB_AUTH=oauth` keeps that (with
`COSMOS_GITHUB_CLIENT_ID` and `_SECRET` being the OAuth app's, as before) while you set the App up; the App can
already be installed and used for CI uploads and check runs in that mode. To switch: register the App, set the
variables above with the App's client id and secret, install it on every linked repository (or links lose
their members), run `cosmos github-sync`, then remove `COSMOS_GITHUB_AUTH=oauth`. Everyone whose access comes
from a repository signs in once more; delete the old OAuth app afterwards.

To keep the OAuth app instead: GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**,
callback URL `https://cosmos.example.org/auth/callback`, then **Generate a new client secret**, and set
`COSMOS_GITHUB_AUTH=oauth` with its client id and secret.

### Projects and who can log in

Runs live in **projects**, one per team. Each project has members with a role (`viewer`, `uploader` or
`admin`), linked GitHub repositories, settings and a storage quota, and nobody sees a project they cannot
open. **Site admins** run the server: they see every project and the admin pages, and approve new projects.

- Someone can open a project when they can read one of its linked repositories (checked at login and
  re-checked every `COSMOS_ACCESS_CHECK_MINUTES`, default 60; losing access removes them), when a project
  admin invited their GitHub login (in the project's **Settings → Members**; it works before they ever
  signed in), or when they are a site admin. With the GitHub App, "can read a linked repository" also needs
  the App installed on it. With `COSMOS_GITHUB_AUTH=oauth`, since a private repository is only visible with
  the `repo` OAuth scope, cosmos asks for `repo` while any repository is linked or anyone may request a
  project (and only `read:user` otherwise); if a repository belongs to an organisation with OAuth app
  restrictions, an org owner has to approve the app.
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

### Configure

In `deploy/.env` (every variable is documented in [`deploy/.env.example`](../deploy/.env.example)):

```bash
POSTGRES_PASSWORD=<openssl rand -hex 24>
COSMOS_PUBLIC_URL=https://cosmos.example.org
COSMOS_SECRET_KEY=<openssl rand -hex 32>
COSMOS_GITHUB_APP_ID=...                 # the GitHub App, see above
COSMOS_GITHUB_APP_SLUG=...
COSMOS_GITHUB_APP_PRIVATE_KEY_FILE=...
COSMOS_GITHUB_CLIENT_ID=...
COSMOS_GITHUB_CLIENT_SECRET=...
COSMOS_GITHUB_WEBHOOK_SECRET=...
# COSMOS_OIDC_AUDIENCE=...               # the `aud` of CI tokens; default COSMOS_PUBLIC_URL
COSMOS_ACCESS_REPO=your-org/your-evals-repo
COSMOS_ADMIN_LOGINS=your-login
COSMOS_DEV_LOGIN=false
# and remove COMPOSE_FILE=...local.yml unless you proxy to 127.0.0.1:8000 yourself
```

`COSMOS_SECRET_KEY` is required (the server refuses to start without it) unless the instance is a local
`COSMOS_DEV_LOGIN=true` one without GitHub sign-in; it signs session cookies and CI upload tokens, and
encrypts the stored GitHub tokens. Dev login is always refused on an https URL. The App's private key, client
secret and webhook secret are never logged.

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
docker compose exec web cosmos compact          # retention: drop derived rows of old unpinned runs,
                                                # delete abandoned uploads, purge runs deleted 30+ days ago
docker compose logs -f web worker
```

Nothing runs `compact` automatically: run it now and then, or from cron next to the backup
(`docker compose exec -T web cosmos compact` from `deploy/`). Until it runs, deleted runs keep their rows and
blobs.

### Uploading from CI

With the GitHub App installed on a repository, its workflows upload with their GitHub Actions OIDC token (no
stored secret), and the App adds a `cosmos` check run to each uploaded commit and, if a project admin turns
it on, a comment on the pull request. Each linked repository's options are under the project's **Settings →
Repositories**. Servers without the App use an upload token and the reusable workflow. See
[`ci-upload.md`](ci-upload.md).

## Troubleshooting

- **`web` never becomes healthy:** `docker compose logs web`. Most often the database password changed
  after the `db` volume was created (Postgres keeps the first password) or `COSMOS_SECRET_KEY` is missing
  with an https public URL.
- **GitHub says the redirect URI is not associated:** the App's (or OAuth app's) callback URL must be
  exactly `${COSMOS_PUBLIC_URL}/auth/callback`.
- **Logged in users bounce back to login, or see no projects:** they cannot read any linked repository and
  have no invite (with `COSMOS_PROJECT_CREATION=admin` they are refused at login), the GitHub App is not
  installed on the repository (the project's **Settings → Repositories** says so), or, with the OAuth app,
  an org restricts it. Invite them in the project's settings, or link a repository they can read.
- **Webhooks fail in the App's "Advanced" tab:** 503 means `COSMOS_GITHUB_WEBHOOK_SECRET` is not set, 401
  that it differs from the App's webhook secret. Missed deliveries can be redelivered from there; `cosmos
  github-sync` also catches up on installations.
- **CI uploads get 403 "this repository is not set up for cosmos uploads":** the repository is not linked to a
  project, the App is not installed on it, or "Uploads from Actions" is off in the project's repository
  settings.
- **Runs stay `queued`:** the worker is not running or crashed; `docker compose logs worker`.
