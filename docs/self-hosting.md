# Self-hosting cosmos

cosmos is a self-hosted server where a team uploads, reads and discusses [Inspect](https://inspect.aisi.org.uk/)
eval logs (with extra views for the `orbit_audit` branches, rollbacks and interventions that Rover
adds). Each release is published as one Docker image for `linux/amd64` and `linux/arm64`,
`ghcr.io/danhelo/cosmos`, that runs as two processes:

| Process | What it does |
| --- | --- |
| `web` (`cosmos serve`) | FastAPI API + the built React app, port 8000 |
| `worker` (`cosmos worker`) | parses uploaded runs from the Postgres job queue (give it about 1 GB of memory) |

Next to them it needs **Postgres** (the bundled compose stack runs Postgres 17; 16 and 17 are tested) and a
**blob store**: a directory (the `blobs` volume) or an S3-compatible bucket. Uploaded files live in the blob
store; everything else in the database can be rebuilt from them with `cosmos reindex`.

## Before you start

Setting up a server for a team takes about fifteen minutes. You need:

- **A machine** that runs Docker (a 2-core, 4 GB VM is plenty; see [Sizing](#sizing)), or Python 3.11+ and
  Postgres for [path 4](#path-4-without-docker).
- **A hostname** that points at it, such as `cosmos.example.org`, served over https. The bundled Caddy gets the
  certificate for you; a server on your own laptop needs neither.
- **A GitHub account for everyone who will sign in** (see below). The person who runs the setup registers a
  GitHub App for the server in two clicks; to register it under an organisation, they must be one of its owners.
- **Nothing else from outside:** no model key, no email server, no object storage unless you want it.

The steps, whichever way you run it: write four values into a file, start the stack, open `/setup` with the
code from the server's log, and [bring your team in](#after-the-setup-bring-your-team-in). To look around first
without a hostname or a GitHub App, use the [local quick start](#local-quick-start).

## Who can sign in

**Everyone signs in with a GitHub account**, on github.com or on a GitHub Enterprise Server you name. There is no
email, Google, OIDC or SAML sign-in. Sign-in goes through a GitHub App that your server registers for itself in
the first-run setup. A laptop instance can use a development login instead, which is refused on any https URL.

What someone can open is decided per project:

| Who | Can open |
| --- | --- |
| Anyone who can read a private repository linked to a project, or push to a linked public one (with the App installed on it) | that project, re-checked every hour |
| Anyone a project admin invited by GitHub login | that project, even before they first sign in |
| Site admins (`COSMOS_ADMIN_LOGINS`, the person who ran the setup, or promoted later) | every project and the admin pages |
| Any other GitHub account | nothing; with `COSMOS_PROJECT_CREATION=approval` (the default) they may request a project, with `admin` they cannot sign in at all |

So a team whose logs are not tied to a GitHub repository still works: create a project and invite people by
login. Details are in [Projects and who can sign in](#projects-and-who-can-sign-in).

## Ways to run it

There are four ways to run it. All four end with the same [first-run setup](#first-run-setup) in the browser,
where you claim the server, register its GitHub App and create the first project, so you do not need to read
deploy notes or create a GitHub app by hand.

| Path | When |
| --- | --- |
| [1. One VM with `docker compose` and Caddy](#path-1-one-vm-with-docker-compose-and-caddy) | a fresh Linux box with ports 80 and 443 free |
| [2. Coolify](#path-2-coolify) | a server that Coolify (or another reverse proxy with compose support) already manages |
| [3. Existing Postgres and S3](#path-3-existing-postgres-and-s3) | you have a managed database and object storage, and run containers elsewhere |
| [4. Without Docker](#path-4-without-docker) | you run Python services yourself, with your own Postgres and init system |

For a quick look on a laptop, see [Local quick start](#local-quick-start).

## Sizing

Measured on test stacks:

- **Memory:** about 1.5 GB for the whole stack. The worker holds one run's text while it parses it; its
  compose limit is 1 GB, and a single 300 MB log stays under 1.5 GB. A run whose logs together are bigger
  than `COSMOS_MAX_RUN_MB` (1024) fails at once with a message instead of running the worker out of memory;
  raise the limit and the worker's memory together for bigger runs.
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
   `/docker-compose.yml`. The base directory matters: Coolify runs compose from it, and
   `docker-compose.yml` builds the image from `..` (the repository root).
2. **web → Domains:** `https://cosmos.example.org:8000` (the `:8000` is the container port; visitors use
   443). Leave the other services without a domain, and add no `ports:`. Leave the `caddy` service off: it is
   behind a compose profile Coolify does not start, and Traefik keeps ports 80 and 443.
3. **Environment Variables:** `POSTGRES_PASSWORD`, `COSMOS_SECRET_KEY` and `COSMOS_PUBLIC_URL` as in path 1.
   Add `COSMOS_VERSION` (the commit you deploy) with **Build Variable** ticked, so feedback reports name the
   build: Coolify builds from a checkout without `.git`. Do not set `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` or
   `COSMOS_IMAGE` there.
4. **Deploy**, then read the setup code in the `web` service's logs and open `/setup`.

If your DNS is on Cloudflare, start with the record set to **DNS only** (grey cloud) so Traefik can complete
the Let's Encrypt HTTP challenge; turn proxying on later with SSL mode **Full (strict)**. Run admin commands
(`cosmos create-admin`, `cosmos github-sync`, `cosmos rescan`) in Coolify's **Terminal** on the `web`
container. **Auto Deploy** (General → Advanced) redeploys on every push to the branch. For backups, Coolify
names the compose project after the resource's UUID, so the volumes are `<uuid>_db` and `<uuid>_blobs`; set
`BACKUP_COMPOSE_PROJECT=<uuid>` for [`deploy/backup.sh`](#backups) (find it with `docker inspect -f '{{index
.Config.Labels "com.docker.compose.project"}}' <the db container>`).

Any other reverse proxy works the same way: route the hostname to service `web`, port
8000, lift request body limits (nginx: `client_max_body_size 0;`) and pass `X-Forwarded-Proto` and
`X-Forwarded-For` (cosmos believes them from the peers `COSMOS_FORWARDED_ALLOW_IPS` lists, by default loopback
and private addresses, for https detection and the client address).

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

## Path 4: without Docker

cosmos is a Python package; the server needs its `server` extra, Python 3.11+ and Postgres (16 and 17 are
tested). The wheel on PyPI carries the web app; from a checkout, build it once (Node 22, or 20.19+), or skip the
build to serve only the API:

```bash
git clone https://github.com/Danhelo/cosmos.git && cd cosmos
uv sync --no-dev --extra server            # or: pip install 'cosmos-evals[server]'
(cd web && npm ci && npm run build)        # writes web/dist
```

Write `/etc/cosmos.env` (mode 0600, as the service's user can read it):

```bash
COSMOS_DATABASE_URL=postgresql+psycopg://cosmos:<password>@localhost:5432/cosmos
COSMOS_PUBLIC_URL=https://cosmos.example.org
COSMOS_SECRET_KEY=<openssl rand -hex 32>   # on http://localhost, COSMOS_DEV_LOGIN=true instead
COSMOS_BLOB_DIR=/var/lib/cosmos/blobs      # or COSMOS_STORAGE=s3 as in path 3
COSMOS_WEB_DIST=/opt/cosmos/web/dist
```

Upgrade the database, then start the two processes (each checks at start that the blob store keeps a file,
and stops with a message if it does not):

```bash
set -a && . /etc/cosmos.env && set +a
cosmos migrate                             # "applied N migration(s) ..." or "already up to date"
cosmos serve --host 127.0.0.1 --port 8000
cosmos worker
```

`serve` and `worker` also upgrade the database when they start. Keep both running with your init system,
for example systemd (a second unit `cosmos-worker.service` runs `cosmos worker` the same way):

```ini
# /etc/systemd/system/cosmos-web.service
[Unit]
After=network-online.target postgresql.service

[Service]
User=cosmos
EnvironmentFile=/etc/cosmos.env
ExecStart=/opt/cosmos/.venv/bin/cosmos serve --host 127.0.0.1 --port 8000
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Put a TLS proxy in front of `127.0.0.1:8000` (what it must pass on is at the end of [path 2](#path-2-coolify)), and read the setup code with
`journalctl -u cosmos-web | grep -A 4 "no site admin"`.

### How many workers

One worker is enough for most servers. More are safe: each job is leased to one worker, which renews the
lease every 30 seconds while it works, and a job whose lease lapses (its worker was killed or lost power) goes
back to the queue after two minutes. A worker that is stopped (SIGTERM, as `docker compose stop` sends) hands
its job back at once, and that does not count against the job's attempts. Each worker parses one run at a
time and answers agent mentions one at a time, so add a worker when runs wait in the queue (the admin page
shows how many jobs are queued and how long the oldest has waited), and give each one memory for `COSMOS_MAX_RUN_MB`. With compose: `docker compose up -d
--scale worker=2`.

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
   there (you need to own it). **Who can install it** is "Any account" by default, so other people can install
   the App on their own repositories (they still open only the projects they may see); "Only this account"
   registers a private App, which GitHub lets only its owner install (you can make it public later under
   **Advanced** in the App's settings on GitHub). GitHub's redirect back carries a code that buys those credentials for an hour;
   cosmos's own logs blank it, but a reverse proxy's access log records the full
   `/api/setup/github-app/callback?code=...` URL, so keep those logs private. Then **Install on repositories** for the repositories whose people and CI should
   reach cosmos; GitHub sends you to `/github/setup`, which links the installed repositories to a project (or
   fills in a new one with them). `/setup` links there too.
3. **Sign in** with GitHub. You are now the site admin; more admins: `cosmos create-admin LOGIN`, or the
   **Admin** page.
4. **First project:** runs live in projects. Create one; link repositories and invite people in its settings.
   A new database already has an empty project, `default`: creating yours deletes it (untick the box to keep
   both), or keep it and rename it in its settings.
5. **Storage:** check that the blob store keeps a file (it writes, reads back and deletes a small one).
6. **Contact email** (optional): shown to people who sign in but cannot open any project yet.

Once the server has a site admin, the same steps are on **Admin → Server** (`/admin/server`).

**Prefer environment variables?** Create the App by hand as in [GitHub App](#github-app) (or keep a GitHub
OAuth app, as before v2) and set its variables and `COSMOS_ADMIN_LOGINS=<your-login>` in `.env`. Environment variables always win over what the setup stored, and
with `COSMOS_ADMIN_LOGINS` set no setup code is printed.

Changing `COSMOS_SECRET_KEY` logs everyone out and makes an App stored by the setup unreadable: `/setup` then
offers to register a new one (delete the old App on GitHub).

## After the setup: bring your team in

The server now has one site admin and one empty project. To make it useful to a team:

1. **Let people in.** Either install the server's GitHub App on the repository your evals live in and link it
   under the project's **Settings → Repositories & CI** (everyone who can read the repository can then open the
   project, with no list to keep), or invite people by GitHub login under **Settings → Members**. Both are
   described in [Projects and who can sign in](#projects-and-who-can-sign-in).
2. **Upload a first run** so the project is not empty when they arrive: see [Upload runs](#upload-runs). No logs
   at hand? `cosmos upload tests/fixtures/inspect` from a checkout of this repository uploads a small example.
3. **Send the team the URL.** Each person signs in with GitHub, creates their own API token under **Settings →
   API tokens** and runs `cosmos login --url <your URL>` once. **Getting started** in the account menu
   (`/guide`) walks them through the web app.
4. **Upload from CI**, so runs arrive without anyone remembering: [`ci-upload.md`](ci-upload.md).
5. **Schedule [backups](#backups)** and keep `COSMOS_SECRET_KEY` with them.
6. **Decide who may create projects.** The default lets any GitHub account sign in and *request* a project,
   which you approve; set `COSMOS_PROJECT_CREATION=admin` to turn strangers away at sign-in, as most single-team
   servers want.

To hear about new releases, watch the repository's releases on GitHub; each one's
[changelog](../CHANGELOG.md) entry says what to do when upgrading ([Upgrades and maintenance](#upgrades-and-maintenance)).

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
`http://localhost:8000/auth/dev-login?login=<you>&role=admin`). Dev login is refused on an https URL, to any
client outside loopback and private networks (or whose address is not an IP address), and whenever
`COSMOS_FORWARDED_ALLOW_IPS` is `*`; the server prints a warning at start while it is on.

**Never turn dev login on for a server anyone else can reach.** Anyone who reaches it signs in as anyone,
site admin included. The local-address check is a safety net, not a boundary: "private" includes the Docker
bridge, so with `docker run -p 8000:8000` (or any port Docker publishes through its userland proxy) a
client from outside can arrive from the bridge gateway (`172.17.0.1`) and look local, and a proxy on a private
network that passes a client's own `X-Forwarded-For` through decides the address cosmos sees.

## Upload runs

Install the CLI anywhere you have run folders (Python 3.11+; it does not pull in the server):

```bash
uv tool install cosmos-evals          # or: pipx install cosmos-evals, pip install cosmos-evals
```

To try an unreleased change, install from the repository instead:
`uv tool install git+https://github.com/Danhelo/cosmos`.

Create a token in the web app under **Settings → API tokens** in the account menu (`/settings/tokens`), then:

```bash
cosmos login --url https://cosmos.example.org    # paste the token when asked; --project SLUG to pick one
cosmos doctor                                     # checks the config, the server, the token and the project
cosmos upload path/to/run-folder --pr 12          # prints the run URL; --project SLUG when you have several
```

`cosmos upload` sends only Inspect logs, reports and images (the list and the limits are in
[`uploading.md`](uploading.md)), refuses `.env`-like and key files, and aborts if any file (`.eval` logs member
by member) contains something that looks like a provider API key. Files the
server already has are skipped, so re-running an upload is cheap. The worker parses the run in the
background; the run page shows progress and any parse error. Any Inspect log folder or single log works; the
branch, diff and intervention views appear when the logs contain `orbit_audit` events.

The server tells the CLI the oldest version it supports; an older CLI prints a warning with the upgrade
command (`uv tool upgrade cosmos-evals`).

From GitHub Actions, use the upload action (`uses: Danhelo/cosmos/action@v2`); see
[`ci-upload.md`](ci-upload.md). With the [GitHub App](#github-app) installed on a repository, its workflows
upload with their GitHub Actions OIDC token (no stored secret), and the App adds a `cosmos` check run to each
uploaded commit and, if a project admin turns it on, a comment on the pull request. Each linked repository's
options are under the project's **Settings → Repositories & CI**. Servers without the App use an upload token.

## GitHub App

People sign in with GitHub through a **GitHub App** that you register once for your server. Unlike an
OAuth app, it asks for little and only on repositories where it is installed: cosmos never holds a token that
can read or write every private repository someone can see. The same App lets GitHub Actions upload runs
without a stored secret and puts a `cosmos` check on each uploaded commit (see [`ci-upload.md`](ci-upload.md)).

The [first-run setup](#first-run-setup) registers it for you from
[`deploy/github-app-manifest.json`](../deploy/github-app-manifest.json) (with your `COSMOS_PUBLIC_URL`) and
keeps its credentials in the database. To keep them in environment variables instead, register it by hand
with the same settings as the manifest:

1. GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App** (or the same under an
   organisation's settings, if the organisation should own it).
2. Fill in:
   - **GitHub App name**: e.g. `cosmos-example`. Its URL name (the "slug", as in
     `github.com/apps/cosmos-example`) is `COSMOS_GITHUB_APP_SLUG`.
   - **Homepage URL**: `https://cosmos.example.org`.
   - **Callback URL**: `https://cosmos.example.org/auth/callback`. Tick **Expire user authorization tokens**
     and **Request user authorization (OAuth) during installation**: GitHub then sends people back to the
     callback URL after they install the App, and cosmos forwards them to its setup page, `/github/setup`.
     Set the **Setup URL** to `https://cosmos.example.org/github/setup` and tick **Redirect on update**, so
     changing an installation's repositories comes back there too (GitHub uses the Setup URL when it does
     not ask for user authorization).
   - **Webhook**: active, URL `https://cosmos.example.org/api/github/webhook`, and a secret
     (`openssl rand -hex 32`), which is `COSMOS_GITHUB_WEBHOOK_SECRET`.
3. **Repository permissions**: Metadata read-only (always on), Checks read and write, Pull requests read and
   write (the PR head commit, and the optional PR comment), Contents read-only (commit messages and default
   branches; without it, a run's commit message comes only from its manifest), Issues read and write
   (feedback reports become issues on `COSMOS_FEEDBACK_REPO`; the manifest asks for it too, and a server
   without feedback forwarding can leave it off). **Account permissions**: none.
4. **Subscribe to events**: Pull request, Check run and Repository. GitHub sends the `installation` and
   `installation_repositories` events to every App without a subscription.
5. **Where can this GitHub App be installed?**: "Any account" if other people's repositories should use your
   server, else "Only on this account".
6. Create it. On its page, note the **App ID** and the **Client ID**, **Generate a new client secret**, and
   **Generate a private key** (a `.pem` file download).

Then set (see [Configuration](#configuration)):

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
`cosmos github-sync` once (`docker compose exec web cosmos github-sync`): it reads every installation of the
App, so links made before the webhook was set up get theirs too. Variables set here always win over an App the
setup stored: while `COSMOS_GITHUB_CLIENT_ID` or `COSMOS_GITHUB_APP_ID` is set, the stored App is not used at
all, so the two are never mixed.

**Installing it.** Whoever owns a repository installs the App on it from `https://github.com/apps/<slug>`
(the project settings page links there for every linked repository without it). GitHub then sends them to
`/github/setup`, which lists the installation's repositories they can read and links them to a project they
administer (at most 20 at a time), or fills in a new project request with them. A repository the App is not
installed on cannot be linked, and its readers do not become project members. Linking a repository, public
or private, takes push access to it (or a site admin): a link decides who opens the project and, with the App,
where the repository's CI uploads and check runs go, so reading the repository is not enough. A **public**
repository, which anyone can read, makes members only of those who can push to it; invite anyone else who
should see the project. While GitHub has an installation suspended,
its repositories' links stay inactive.

**CI tokens** must be minted for this server: `COSMOS_OIDC_AUDIENCE` is the `aud` they must carry, by default
`COSMOS_PUBLIC_URL` (which `cosmos upload` asks GitHub for, unless the job sets `COSMOS_OIDC_AUDIENCE` too).
Set it only to use another audience in your workflows.

**GitHub Enterprise Server:** set `COSMOS_GITHUB_URL=https://<host>`, `COSMOS_GITHUB_API_URL=https://<host>/api/v3`
and `COSMOS_OIDC_ISSUER=https://<host>/_services/token` (compose passes all three; empty means github.com).

### Moving from the OAuth app

v1 servers used an OAuth app with the `repo` scope. `COSMOS_GITHUB_AUTH=oauth` keeps that (with
`COSMOS_GITHUB_CLIENT_ID` and `_SECRET` being the OAuth app's, as before) while you set the App up; the App can
already be installed and used for CI uploads and check runs in that mode. To switch: register the App, set the
variables above with the App's client id and secret, install it on every linked repository (or links lose
their members), run `cosmos github-sync`, then remove `COSMOS_GITHUB_AUTH=oauth`. Everyone whose access comes
from a repository signs in once more; delete the old OAuth app afterwards.

Or let `/setup` register the App while the OAuth app keeps sign-in working: with `COSMOS_GITHUB_CLIENT_ID`
set and no `COSMOS_GITHUB_APP_ID`, the page says that sign-in uses the OAuth app and still offers "Create the
App on GitHub". The App is stored, and you can install it on your repositories right away; it takes over sign-in
once you remove `COSMOS_GITHUB_CLIENT_ID`, `COSMOS_GITHUB_CLIENT_SECRET` (and `COSMOS_GITHUB_AUTH=oauth`, if
set) and restart.

To keep the OAuth app instead: GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**,
callback URL `https://cosmos.example.org/auth/callback`, then **Generate a new client secret**, and set
`COSMOS_GITHUB_AUTH=oauth` with its client id and secret.

## Projects and who can sign in

Runs live in **projects**, one per team. Each project has members with a role (`viewer`, `uploader` or
`admin`), linked GitHub repositories, settings and a storage quota, and nobody sees a project they cannot
open. **Site admins** run the server: they see every project and the admin pages, and approve new projects.

- Someone can open a project when they can read one of its linked repositories (push to it, for a public
  one; checked at login and re-checked every `COSMOS_ACCESS_CHECK_MINUTES`, default 60; losing access removes
  them), when a project
  admin invited their GitHub login (in the project's **Settings → Members**; it works before they ever
  signed in), or when they are a site admin. With the GitHub App, "can read a linked repository" also needs
  the App installed on it. With `COSMOS_GITHUB_AUTH=oauth`, since a private repository is only visible with
  the `repo` OAuth scope, cosmos asks for `repo` while any repository is linked or anyone may request a
  project (and only `read:user` otherwise); if a repository belongs to an organisation with OAuth app
  restrictions, an org owner has to approve the app.
- `COSMOS_ACCESS_REPO=owner/repo`: the database migration that introduced projects creates the first project
  from it (its slug is the repository's name) and links it to it. An existing v1 server keeps every run in that
  first project, and everyone v1 let in keeps their role there.
- `COSMOS_ALLOWED_LOGINS=alice,bob`: may always open the first project, whatever the repo says (and no
  project once the first one is deleted).
- `COSMOS_ADMIN_LOGINS=alice`: site admins. Site admins can promote others on the **Admin** page, or run
  `cosmos create-admin LOGIN`.
- Users are matched by their numeric GitHub id, so a renamed or re-registered login cannot take over
  someone else's account. The two lists name logins, which GitHub frees for anyone to register when an account
  is renamed or deleted, so a login in them grants only to the GitHub account that first signed in with it.
  If another account later signs in with that login, it gets nothing and the server logs a warning. To name
  the account outright (or to hand a login to a new account on purpose), write `login:github_id`, e.g.
  `COSMOS_ADMIN_LOGINS=alice:1234567` (the id is in `https://api.github.com/users/<login>`). An admin who
  renames their own account stays a site admin under the new login.

New projects: with `COSMOS_PROJECT_CREATION=approval` (the default) any GitHub account can sign in, and may
request a project (three waiting at a time) at `/projects/new`, and a site admin approves or declines it on
**Admin → Projects** (the account menu shows how many wait; set `COSMOS_ADMIN_WEBHOOK_URL` to also get a message per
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
project. A link also stops opening once its creator could no longer make it: removed from the project, below
`uploader`, or a disabled account. Requests through share links are limited per client IP address to
`COSMOS_SHARE_RATE_PER_MINUTE` (default 120) per server process; an uploaded HTML report opened through a link
loads through a bucket of its own per address, the larger of that and 802 a minute (a report and the 400
images a run may hold, twice). `cosmos serve` takes the client address from the proxy's `X-Forwarded-For`. The
tokens never appear in cosmos's own logs, but a reverse proxy's access log records the full `/s/<token>` URL:
keep those logs private, or leave the path out of them.

## Feedback

**Send feedback** in the account menu (and the command palette) sends a bug, an idea or a question,
with the page details the sender sees and may trim, and optionally a screenshot. Site admins read and triage
the reports on **Admin → Feedback**; senders follow theirs on **My feedback**. To turn reports into GitHub
issues, install the GitHub App on a repository with Issues write (the App `/setup` registers asks for it) and
set `COSMOS_FEEDBACK_REPO=owner/name`; `COSMOS_FEEDBACK_AUTO_ISSUE=true` files every bug report as it arrives
(by default only when a site admin presses **Create GitHub issue**). Issues never carry the screenshot, run names or transcript text, and name
the project only when its settings allow it. Reports say which app version the browser ran: a build from a
git checkout reads the commit itself; for an image built without `.git`, set `COSMOS_VERSION` in
`deploy/.env` (the compose build passes it on as the build arg `VITE_COSMOS_VERSION`).

## Notifications

Everyone gets notifications in the app (the sidebar's Inbox and `/inbox`): mentions (`@login` in a
comment, by a person or an agent), replies in threads they wrote in (an agent's answer to their mention
among them), their runs becoming ready or failing, regressions of their runs against the baseline, status
changes of their feedback reports, their highlights being confirmed and new hits of saved searches. Each
person chooses what they get on **Notification settings**. CI bot users and agents get none.

Email is optional. Set `COSMOS_SMTP_URL` (`smtps://user:password@smtp.example.org:465` for implicit TLS, or
`smtp://user:password@smtp.example.org:587` for STARTTLS) and `COSMOS_MAIL_FROM` (`cosmos
<cosmos@example.org>`); without both, nothing is emailed and the settings page hides the email column. The
worker sends mentions within a minute and everything else as one digest a day after
`COSMOS_MAIL_DIGEST_HOUR` (UTC, default 7). Emails are plain text with links and never carry transcript
text, only the comment that mentions you. A user's address starts as their public GitHub email and can be
changed or cleared on the settings page (a later login does not fill it again). Someone who is a member
through a linked repository is emailed about that project only after their access was checked within
`COSMOS_ACCESS_CHECK_MINUTES`; the worker checks it again with their stored GitHub token when it is older. The
password is never logged; cosmos refuses to send it over a connection without TLS.

A project admin can also set a Slack or Discord incoming webhook under **Settings → General → Chat
notifications**: cosmos posts there when a run of the project is ready (with its health and its regressions
against the baseline) or fails to parse. Only public https hosts are called.

## Configuration

Every variable is documented in [`deploy/.env.example`](../deploy/.env.example). The ones worth knowing:

- `COSMOS_SECRET_KEY` is required (the server refuses to start without it) unless the instance is a local
  `COSMOS_DEV_LOGIN=true` one without GitHub sign-in. It signs session cookies and CI upload tokens, and
  encrypts the stored GitHub tokens and the App the setup registered. It must be at least 32 characters
  (`openssl rand -hex 32` makes one); a shorter key stops the start.
- With an https `COSMOS_PUBLIC_URL` the server sends `Strict-Transport-Security: max-age=31536000`, so browsers
  stop trying it over plain http.
- `COSMOS_SESSION_DAYS` (default 30) is how long a browser sign-in lasts.
- The GitHub App's variables (`COSMOS_GITHUB_*`, `COSMOS_OIDC_AUDIENCE`, `COSMOS_OIDC_ISSUER`) are described in
  [GitHub App](#github-app). The App's private key, client secret and webhook secret are never logged.
- The server answers only to the host in `COSMOS_PUBLIC_URL` (and `localhost`); add other names to
  `COSMOS_ALLOWED_HOSTS`.
- `COSMOS_FORWARDED_ALLOW_IPS` lists the peers whose `X-Forwarded-For` and `X-Forwarded-Proto` headers the
  server believes (addresses and networks, comma-separated, or `*`). The default, loopback and private networks
  (`127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7`), covers the bundled Caddy and any proxy
  on the same host or Docker network, while a client that reaches the server directly cannot choose the
  address that share-link and client-registration limits count. If your proxy reaches cosmos from a public
  address, list that address. The proxy must also replace, not append to, a client's own `X-Forwarded-For`
  (Caddy and Traefik do; for nginx use `proxy_set_header X-Forwarded-For $remote_addr`). Cookie-authenticated POST/PUT/PATCH/DELETE requests must come from the same origin.
  Responses are gzip-compressed by the app itself, so a proxy does not need its own compression.
- `COSMOS_MAX_LOG_MB` (default 512) caps the uncompressed size of one log: a `.eval` by what its members expand
  to, a `.json` file (read whole) by its size.
- `COSMOS_MAX_RUN_MB` (default 1024, and never below `COSMOS_MAX_LOG_MB`) caps all of a run's logs together.
  The worker holds a run's whole parse in memory while it loads it, so a run over the cap fails at once with a
  message saying so, instead of killing the worker. A run that kills its worker twice anyway fails then
  ("may need more memory than the worker has"). The compose file gives the worker `mem_limit: 1g`; raise the
  two together.
- `COSMOS_DB_POOL_SIZE` (default 5) and `COSMOS_DB_MAX_OVERFLOW` (default 10) are the database connections
  each `cosmos serve` worker process and each `cosmos worker` keeps open, and may add under load. Keep their
  sum, times the processes, under Postgres's `max_connections` (100 by default).
- Values that make no sense are refused at start with a short message: `COSMOS_MAX_LOG_MB`,
  `COSMOS_RETENTION_DAYS` or `COSMOS_SESSION_DAYS` below 1, a disk percentage outside 0 to 100,
  `COSMOS_DISK_REFUSE_PCT` below `COSMOS_DISK_WARN_PCT`, or `COSMOS_STORAGE=s3` without `COSMOS_S3_BUCKET`.
- `COSMOS_MAX_REQUEST_MB` (default 2) caps the request body of most routes; a larger one gets 413 before it is
  read. Announcing an upload may send up to 32 MB, an annotation import 16 MB, a bug report 8 MB, a GitHub
  webhook 25 MB, a live run's samples 16 MB and its batch of events 4 MB, and a file's own bytes are bounded
  by `COSMOS_MAX_LOG_MB`. A proxy in front should allow at
  least as much (the bundled Caddyfile caps everything but file uploads at 64 MB).
- An upload that receives nothing for `COSMOS_STALE_UPLOAD_HOURS` (default 24) is treated as abandoned: the
  worker soft-deletes it (it checks hourly, so no cron is needed for that). Before then the runs list marks it
  "stalled" once nothing has arrived for an hour; its uploader can resume it by running the same
  `cosmos upload` again. Like other deleted runs, it and its unused blobs are purged only when `cosmos compact`
  runs, once it has been deleted for 30 days (see [Upgrades and maintenance](#upgrades-and-maintenance)).

## Live runs

A run can appear in cosmos while it runs (docs/specs/21-live-runs.md): the Inspect plugin opens a live run
with the uploader's token, streams its samples and events with the run's own key (`cosk_…`, valid for that
run only, until 24 hours after it ends), and the upload of the files at the end takes the run over. Only
members see a live run until it is ready: share links open once it is, and agents, MCP clients and OAuth apps
see it only when a project admin turns on `live.visible_to_agents` in the project's settings. Every event is
secret-scanned as it arrives, and stored events count toward the project's quota until the run's final parse
deletes them. The proxy in front of cosmos must pass request bodies up to 16 MB on `/api/live-runs/` (the
bundled Caddyfile does).

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_LIVE_RUNS` | `false` | serve the live-run endpoints; off (the default) they are refused (409) for the whole server, and the Inspect plugin and `cosmos live open` say so and the eval goes on without streaming |
| `COSMOS_LIVE_MAX_SAMPLE_MB` | `64` | stored event bytes (gzip) per sample before its stream is dropped |
| `COSMOS_LIVE_MAX_RUN_MB` | `1024` | the same per run: further batches are refused |
| `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` | `256` | event bytes as received (unzipped) per sample before its stream is dropped: what the worker's provisional parse of the sample reads, and the most one parse job reads in all |
| `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB` | `4096` | the same per run: further batches are refused |
| `COSMOS_LIVE_STALL_MINUTES` | `30` | a running run with nothing new for this long shows as stalled |
| `COSMOS_LIVE_KEEP_DAYS` | `7` | a stalled run no upload took over is closed as partial after this many days: ready, its rows kept, its events deleted (a pinned run keeps them until unpinned) |
| `COSMOS_LIVE_PARSE_SECONDS` | `3` | least time between two provisional parses of one live sample |
| `COSMOS_LIVE_RATE_PER_MINUTE` | `120` | requests per run key per minute, per server process; not counted toward the user's limit |

The worker's hourly pass marks stalled runs and closes the partial ones, so no cron is needed for that.

`COSMOS_PASSKEYS` (default `false`) serves the passkey endpoints of
[spec 26](specs/26-signed-requests.md) (`/api/passkeys*` and `/api/users/{login}/passkeys`); off, they answer
404. Leave it off until the web app can enrol a key: until then nothing on the server uses them, and
`cosmos keys trust` reports the 404.

## Agents (MCP)

cosmos serves an MCP server at `<COSMOS_PUBLIC_URL>/mcp`, so Claude, ChatGPT, Codex, Claude Code, Cursor,
VS Code and Gemini CLI can read runs as the person who connects them; each user finds the steps on
**Connect an app** (Settings › Connected apps). cosmos is its own OAuth authorization server for it, so there is
nothing to set up beyond these, all optional:

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_MCP` | `true` | serve `/mcp`, the OAuth endpoints and the consent page; `false` turns them off |
| `COSMOS_OAUTH_DCR` | `true` | let clients register themselves (dynamic client registration, 10 an hour per IP) |
| `COSMOS_RATE_LIMIT_PER_MINUTE` | `600` | requests per user per minute, API and MCP together, per server process (`0`: no limit; uploads are not counted; an uploaded HTML report's frame requests count in a bucket of their own of the same size) |

Agents' tokens are bound to `<COSMOS_PUBLIC_URL>/mcp`, so `COSMOS_PUBLIC_URL` must be exactly the URL people
use; changing it later disconnects every agent. Behind a reverse proxy, forward `X-Forwarded-For` so the
registration limit counts real client addresses. The OAuth metadata, token and registration endpoints, `/mcp`
and `/llms.txt` answer cross-origin requests (they take no cookies), so browser-based clients work.

## Agents in threads

People @-mention agents in comments, and the agents answer in the thread. Each agent belongs to the person
who adds it on a project's **Settings > Agents** page and runs with that person's credentials and current
access: on their own machine (`cosmos agent run -- claude`, `codex`, `gemini`, an ACP agent or any command;
the plain `cosmos-evals` install is enough), in cosmos's worker with their own API key (Anthropic, OpenAI,
OpenRouter or an OpenAI-compatible URL), or anywhere that speaks the inbox API or MCP. cosmos never holds a
Claude or ChatGPT plan login and never pays for model calls. Hosted agents' keys are encrypted with
`COSMOS_SECRET_KEY`, like GitHub tokens, so keep that key stable. The worker runs hosted agents and webhook
pushes, so it needs outbound HTTPS to the providers people use. An agent run on its owner's machine (`cosmos
agent run`) gets cosmos's tools, with its CLI's own file, shell and web tools switched off as far as each CLI
allows (Claude Code and Gemini CLI fully; Codex by its documented switches; an ACP agent only for what it asks
permission for), and a new one answers only its owner and takes no auto-triage until its owner changes that. People hear of mentions and of agents'
answers through [Notifications](#notifications); agents never get notifications or emails, and CI bot users
can neither be mentioned nor own agents.

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_AGENT_MENTION_HOURS` | `24` | a mention no agent answered expires after this many hours (1–720) |
| `COSMOS_AGENT_PRIVATE_URLS` | `false` | let agent webhooks and OpenAI-compatible model URLs reach private and loopback addresses, over http too (a model server on your network); off, they must be public https addresses |
| `COSMOS_LIVE` | `true` | serve `/api/live` (Server-Sent Events), so new comments and agent steps appear at once; `false` makes the web app poll every 4 s, for a reverse proxy that buffers streams |

Behind a reverse proxy, do not buffer `/api/agent/events` (Server-Sent Events; the response says
`X-Accel-Buffering: no`) and allow responses of up to 10 minutes there; `/api/agent/inbox?wait=` long-polls,
so its idle timeout must be above 60 seconds. The same holds for the web app's live stream `/api/live`: do not
buffer it and allow responses of up to 10 minutes (each browser tab keeps one open and reconnects after 10
minutes; a person may hold 8 at once per server process, and a ninth closes their oldest). Caddy and Traefik
need no change for any of these. If your proxy cannot pass a stream unbuffered, set `COSMOS_LIVE=false`.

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
It locks against overlapping runs and is meant for cron as root on the Docker host. With
`BACKUP_DATABASE_URL` set it runs a local `pg_dump` against that URL instead; the password is taken out of the
URL (percent-encoded or not, any characters) and handed to `pg_dump` in `PGPASSWORD` only, never on its
command line:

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
docker compose exec web cosmos rescan           # scan stored runs again with the current secret patterns
docker compose exec web cosmos compact          # retention: drop derived rows of old unpinned runs,
                                                # delete abandoned uploads, purge runs deleted 30+ days ago
docker compose logs -f web worker
```

Each release's [`CHANGELOG.md`](../CHANGELOG.md) entry has **Deploy notes**: migrations (they run on start),
whether a `cosmos reindex` or a `cosmos rescan` is needed, and new variables. Nothing runs `compact`
automatically: run it now and then, or from cron next to the backup (`docker compose exec -T web cosmos
compact` from `deploy/`). Until it runs, deleted runs keep their rows and blobs.

`/healthz` answers whenever the web process is up; `/readyz` also checks the database and answers 503 while
it cannot reach it, so point a load balancer's readiness check there. The worker writes a heartbeat file (in a directory of its user's own under the temporary directory, so run
`--check` as the same user) every
30 seconds; `cosmos worker --check` exits 1 when it is older than two minutes, and the compose file uses it as
the worker's healthcheck (`docker compose ps` shows the worker "unhealthy" when it is stuck).

### Upgrading from 1.x: review the site admins

1.x made any GitHub account that signed in with a login in `COSMOS_ADMIN_LOGINS` a site admin and stored that
role. GitHub frees a renamed or deleted account's login for anyone to register, so on a server where that
happened, a stranger's account may hold a stored `site_admin` role. 2.0 grants a listed login only to the
account first seen with it, but it does not take a stored role away on its own. After upgrading, run

```bash
docker compose exec web cosmos site-admins
```

It lists every site admin and marks one as `SUSPECT` when it signs in with a listed login from another GitHub
account than the one first seen with it; `cosmos serve` also warns about those at start. Demote anyone you do
not recognise on the Admin page, and pin the real accounts as `login:github_id` in `COSMOS_ADMIN_LOGINS`.

### Rolling back an upgrade

Migrations only move forward when the server starts, so an older image may not run against a database that a
newer one upgraded. Take a dump before you upgrade (`deploy/backup.sh`, or `docker compose exec web cosmos
backup /tmp/out`). To go back:

```bash
docker compose stop web worker
docker compose exec -T db pg_restore --clean --if-exists --no-owner -U cosmos -d cosmos < cosmos-<stamp>.dump
# set COSMOS_IMAGE back to the old tag (or check out the old release and build it), then:
docker compose up -d
```

Runs uploaded after the dump are lost from the database (their blobs stay and `cosmos compact` removes
them). Read the newer release's **Deploy notes** first: a release with no migrations can roll back by
changing the image alone.

### Scanning stored runs again

cosmos scans every file for secrets when it arrives and never again, so runs stored before a release that adds
or fixes a pattern keep what the old scan missed (2.0.0 finds keys at the start of a line in a log, which
earlier builds missed). `cosmos rescan` scans them with the current patterns: every stored file (`.eval`
members decompressed, streamed from disk or S3 in chunks), each run's manifest, the paths of its files (2.0.0
refuses a path that holds a key; runs stored before kept theirs) and the transcript text parsed from its logs.
It prints, per run and file, the names of the patterns that hit, never the text (a path that hits is listed as
`(a file whose name matches)`), and exits 1 when anything hit. It does not read pages or comments, which are
scanned when they are written. It reads the database a page at a time, so it can run while the server is up:

```bash
docker compose exec web cosmos rescan               # every run, or --project SLUG, --run SLUG, --since DATE
docker compose exec web cosmos rescan --quarantine  # and soft-delete each run with a hit
```

A file that hits is no longer handed out: downloading it, reusing it in an upload or parsing it again is
refused. Its run's transcript still shows the text until the run is quarantined. `--quarantine` deletes the runs
with a hit as a project admin's delete does: gone from lists, pages, search, share links (revoked) and MCP;
project admins still find them (`GET /api/runs?deleted=true`, and the run page). Rotate the keys the patterns
name, tell the run's owner, and once they have decided, a project admin restores the run (`POST
/api/runs/<slug>/restore`) or leaves it for `cosmos compact` to purge 30 days later. cosmos keeps no audit trail
of runs, so keep the command's output as the record of why a run was deleted.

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
  have no invite (with `COSMOS_PROJECT_CREATION=admin` they are refused at login), the GitHub App is not
  installed on the repository (the project's **Settings → Repositories & CI** says so), or, with the OAuth app,
  an org restricts it. Invite them in the project's settings, or link a repository they can read.
- **Webhooks fail in the App's "Advanced" tab:** 503 means `COSMOS_GITHUB_WEBHOOK_SECRET` is not set, 401
  that it differs from the App's webhook secret. Missed deliveries can be redelivered from there; `cosmos
  github-sync` also catches up on installations.
- **CI uploads get 403 "this repository is not set up for cosmos uploads":** the repository is not linked to a
  project, the App is not installed on it, or "Uploads from Actions" is off in the project's repository
  settings.
- **Runs stay `queued`:** the worker is not running or is stuck; `docker compose ps` (the worker's
  healthcheck), `docker compose logs worker`. While the database is unreachable the worker logs "worker round
  failed" and tries again, waiting up to a minute between tries, and carries on once it is back.
- **A server command stops with `COSMOS_<NAME>: ...` or "cannot reach the database":** a setting is out of
  range or the database URL is wrong; the message names which, without the password.
- **The CLI misbehaves:** `cosmos doctor` names the failing part: config file, server, token or project.
