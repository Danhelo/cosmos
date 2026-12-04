# Deploying cosmos on helos-cloud (Coolify)

How the first cosmos server runs at `https://cosmos.danhelo.com` as its own Coolify project on helos-cloud.

**Current state (2026-11-02):** the server runs v2 from `main` but still signs people in through the GitHub
OAuth app (`repo` scope). The GitHub App of step 2 is built but not registered, so App sign-in, CI uploads without
a token (OIDC), check runs and PR comments described below are not live yet. The box's own runbook says what
is deployed; this guide is the recipe for the switch.

What this guide assumes about the box, and nothing more:

- Coolify 4.4.6 manages it; its Traefik v3.6 proxy owns ports 80/443 and issues TLS certificates.
- `ufw` allows only 22, 80 and 443. cosmos publishes no host ports, so nothing changes there.
- About 89 GB of free disk, shared with other stacks.
- Other stacks run their own Postgres. cosmos brings its own `db` container and never touches theirs.

## 0. Before you start

- The `Danhelo/cosmos` repository is on GitHub with this `deploy/` folder on `main`.
- You can log into the Coolify dashboard as an admin, and SSH into the box for the backup step.
- You control DNS for `danhelo.com`.

## 1. DNS

Create an `A` record `cosmos.danhelo.com` → the server's public IPv4 (and `AAAA` if the box has IPv6).
If the zone is on Cloudflare, start with the record set to **DNS only** (grey cloud) so Traefik can
complete the Let's Encrypt HTTP challenge; you can turn proxying on later with SSL mode **Full (strict)**.

Check: `dig +short cosmos.danhelo.com` returns the server IP.

## 2. GitHub App

A new server can skip this step: leave the `COSMOS_GITHUB_*` variables and `COSMOS_ADMIN_LOGINS` empty, and
the first-run setup at `/setup` registers a GitHub App for it (from `deploy/github-app-manifest.json`) and
makes you the site admin (see [`self-hosting.md`](self-hosting.md#first-run-setup)). `cosmos.danhelo.com`
keeps its App in environment variables, which always win over what the setup stores.

Register the cosmos GitHub App on Daniel's account (it can be transferred to an organisation later), as in
[`self-hosting.md`](self-hosting.md) "GitHub App", with:

- GitHub App name `cosmos-danhelo` (any free name; its URL name is `COSMOS_GITHUB_APP_SLUG`), Homepage URL
  `https://cosmos.danhelo.com`.
- Callback URL `https://cosmos.danhelo.com/auth/callback`, **Expire user authorization tokens** and **Request
  user authorization (OAuth) during installation** ticked; Setup URL
  `https://cosmos.danhelo.com/github/setup` with **Redirect on update** ticked.
- Webhook URL `https://cosmos.danhelo.com/api/github/webhook` and a secret from `openssl rand -hex 32`.
- Repository permissions: Metadata read, Contents read, Checks read and write, Pull requests read and write,
  Issues read and write (feedback issues on `COSMOS_FEEDBACK_REPO`). Events: Pull request, Check run,
  Repository (GitHub sends the installation events to every App).
- Installable on "Any account" (other teams install it on their repositories).

Then note the App ID and Client ID, generate a client secret and a private key, and keep them for step 5.
Install the App on `wlanderson0/ma-auto-evals` from `https://github.com/apps/<slug>`: William approves the
installation as the repository's owner.

Access works through projects: `COSMOS_ACCESS_REPO=wlanderson0/ma-auto-evals` makes the first project,
`ma-auto-evals`, linked to that repository, so anyone who can read it can open the project, re-checked
hourly. The App asks people for no scope: their sign-in token sees only repositories where the App is
installed, and cosmos uses it only to call `GET /repos/<owner>/<name>` for the repositories linked to
projects, so the App must be installed on every linked repository. Other teams
request their own project at `/projects/new`, and a site admin approves it on **Admin → Projects**. With
`COSMOS_PROJECT_CREATION=approval` (the default) that means any GitHub account can sign in and ask; set it to
`admin` to keep sign-in to people who can open a project, as before projects.

## 3. Create the Coolify project and resource

1. **Projects → + Add**: name `cosmos`, description "eval sharing platform". Open its `production`
   environment.
2. **+ New → Private Repository (with GitHub App)** and pick the GitHub App source that can see
   `Danhelo/cosmos` (if none can, add the repository to the app's installation on GitHub first). If the
   repository is public you can use **Public Repository** with `https://github.com/Danhelo/cosmos` instead.
3. Repository `Danhelo/cosmos`, branch `main`, **Build Pack: Docker Compose**.
4. Set:
   - **Base Directory:** `/deploy`
   - **Docker Compose Location:** `/docker-compose.yml`

   The base directory matters: Coolify runs compose with the base directory as the project directory, and
   `docker-compose.yml` builds the image from `..` (the repo root) and reads `.env` from `deploy/`.
5. **Continue**. Coolify parses the file and lists the services `web`, `worker`, `db` and `caddy`.

## 4. Domain

In the resource's **General** tab, under the services:

- **web → Domains:** `https://cosmos.danhelo.com:8000`

  The `:8000` suffix tells Coolify which container port to send traffic to; visitors still use 443.
  Coolify generates the Traefik labels (router, TLS via Let's Encrypt, HTTP→HTTPS redirect) from this field.
- **worker**, **db**, **caddy:** leave the domain empty.

Do not use the `caddy` service on this box: it sits behind the `caddy` compose profile, so `docker compose
up` (which Coolify runs) never starts it, and Traefik keeps 80/443. Do not add `ports:` to any service.

Save.

## 5. Environment variables

In **Environment Variables**, Coolify has already listed every `${VAR}` it found in the compose file. Set
these (mark the secrets as **Is Secret** where the UI offers it; leave **Build Variable** unchecked, except
for `COSMOS_VERSION`):

| Variable | Value |
| --- | --- |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` (hex only: it goes into a URL) |
| `COSMOS_PUBLIC_URL` | `https://cosmos.danhelo.com` |
| `COSMOS_SECRET_KEY` | `openssl rand -hex 32` (required; changing it later logs everyone out) |
| `COSMOS_GITHUB_APP_ID` | the App ID from step 2 |
| `COSMOS_GITHUB_APP_SLUG` | the App's URL name from step 2 |
| `COSMOS_GITHUB_APP_PRIVATE_KEY` | the private key from step 2: the whole PEM, or on one line with `\n` for the line breaks (secret) |
| `COSMOS_GITHUB_CLIENT_ID` | the App's Client ID from step 2 |
| `COSMOS_GITHUB_CLIENT_SECRET` | the App's client secret from step 2 |
| `COSMOS_GITHUB_WEBHOOK_SECRET` | the webhook secret from step 2 |
| `COSMOS_ACCESS_REPO` | `wlanderson0/ma-auto-evals` |
| `COSMOS_ADMIN_LOGINS` | `Danhelo` (comma-separate more logins) |
| `COSMOS_DEV_LOGIN` | `false` |
| `COSMOS_VERSION` | the short sha of the commit you deploy, with **Build Variable** checked |

`COSMOS_VERSION` is the app version feedback reports carry. The build bakes it into the web app, and the
image is built from a checkout without `.git`, so unless Coolify passes it at build time reports from this
server name no version and nobody can tell which build a bug came from. Update it when you deploy another
commit (a stale value only mislabels reports).

Leave the rest at their defaults (`COSMOS_STORAGE=disk`, `COSMOS_RETENTION_DAYS=90`, `COSMOS_SESSION_DAYS=30`,
`COSMOS_DISK_WARN_PCT=70`, `COSMOS_DISK_REFUSE_PCT=90`, `COSMOS_MAX_LOG_MB=512`, `COSMOS_STALE_UPLOAD_HOURS=24`,
`COSMOS_ACCESS_CHECK_MINUTES=60`, `COSMOS_PROJECT_CREATION=approval`, `COSMOS_DEFAULT_PROJECT_QUOTA_GB=20`,
`COSMOS_ADMIN_WEBHOOK_URL` empty, `COSMOS_GITHUB_AUTH` empty (`app`, since `COSMOS_GITHUB_APP_ID` is set),
`COSMOS_GITHUB_URL` and `COSMOS_GITHUB_API_URL` empty (`https://github.com` and `https://api.github.com`),
`COSMOS_GITHUB_APP_PRIVATE_KEY_FILE` empty, `COSMOS_OIDC_AUDIENCE` empty (`COSMOS_PUBLIC_URL`),
`COSMOS_OIDC_ISSUER=https://token.actions.githubusercontent.com`, `COSMOS_MCP=true`, `COSMOS_OAUTH_DCR=true`,
`COSMOS_RATE_LIMIT_PER_MINUTE=600`, `COSMOS_FEEDBACK_REPO` empty (set it to `Danhelo/cosmos` once the GitHub
App is installed there with Issues write), `COSMOS_FEEDBACK_AUTO_ISSUE=false`, `COSMOS_SHARE_RATE_PER_MINUTE=120`, `COSMOS_LIVE_RUNS=false`,
`COSMOS_LIVE_MAX_SAMPLE_MB=64`, `COSMOS_LIVE_MAX_RUN_MB=1024`, `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB=256`,
`COSMOS_LIVE_MAX_RUN_UNZIPPED_MB=4096`, `COSMOS_LIVE_STALL_MINUTES=30`, `COSMOS_LIVE_KEEP_DAYS=7`,
`COSMOS_LIVE_PARSE_SECONDS=3`, `COSMOS_LIVE_RATE_PER_MINUTE=120`, `COSMOS_PASSKEYS=false` (live runs need 4 MB request bodies on `/api/live-runs/`; Traefik sets no body limit unless a middleware does),
`COSMOS_SMTP_URL` and `COSMOS_MAIL_FROM` empty (no notification emails; set both to send them),
`COSMOS_MAIL_DIGEST_HOUR=7`, `COSMOS_AGENT_MENTION_HOURS=24`, `COSMOS_AGENT_PRIVATE_URLS=false`, `COSMOS_LIVE=true`,
`COSMOS_ALLOWED_HOSTS` empty: the host of `COSMOS_PUBLIC_URL` is accepted, and Traefik forwards the original Host header). No
Traefik compress middleware is needed: the app gzips its own responses. Do not set `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE`
or `COSMOS_IMAGE` here: Coolify names the project after the resource UUID and builds the image from the
repository. The full list with explanations is in `deploy/.env.example`.

Note on the disk guard: the percentages are of the filesystem holding the blob volume, which is shared with
the other stacks. With 89 GB free, 70% used will be reached by whatever fills the disk first, not only by
cosmos; the admin page shows the numbers.

## 6. Deploy

Press **Deploy**. Coolify clones the repo, builds the image natively on the ARM64 box (`docker compose
build`, a few minutes the first time) and starts the stack. Watch the deployment log; then:

- `db` becomes healthy, `web` and `worker` run migrations (serialised by a Postgres advisory lock) and start.
- `web` turns healthy via the image's `/healthz` check; `worker` has no health check (it serves no HTTP).

Check from anywhere:

```bash
curl -fsS https://cosmos.danhelo.com/healthz      # {"ok":true,"version":"2.0.0","min_cli":"2.0.0"}
```

Enable **Auto Deploy** (General → Advanced) if you want every push to `main` to redeploy; the GitHub App
delivers the webhook.

After an upgrade, follow the release's **Deploy notes** in `CHANGELOG.md`. For 2.0.0 that includes one secret
rescan, because the runs stored before it were scanned by patterns that missed a key at the start of a line:
in the Coolify **Terminal** on `web`, run `cosmos rescan`. It prints the pattern names that hit per run and file
(never the text) and exits 1 if anything did. If it did, rotate those keys, run `cosmos rescan --quarantine` to
hide the runs (deleted as an admin deletes them, share links revoked), keep the output as the record, and tell
each run's owner; a project admin restores a run with `POST /api/runs/<slug>/restore` once they have decided.

## 7. First admin

Open `https://cosmos.danhelo.com`, **Log in with GitHub**, authorize the App. Because `Danhelo` is in
`COSMOS_ADMIN_LOGINS`, that account is a site admin: it sees every project, the admin pages and the queue of
project requests.

Alternative, or to promote someone later without a redeploy: open the **Terminal** tab in Coolify, pick the
`web` container and run

```bash
cosmos create-admin <github-login>
```

Run `cosmos github-sync` once in the same terminal: it reads the App's installations, so the `ma-auto-evals`
link gets its installation even if William installed the App before the webhook could reach the server. CI
then uploads with the workflow's OIDC token, with no stored secret (see `docs/ci-upload.md`); create a personal
token under **API tokens** in the user menu, at `/settings/tokens`, for `cosmos login`.

## 8. Backups

The stack's data lives in two Docker volumes Coolify created for the resource: `<uuid>_db` (Postgres) and
`<uuid>_blobs` (uploaded files, the source of truth). `deploy/backup.sh` dumps the first and copies the
second. Run it from root's cron on the host.

1. SSH in and put the script somewhere stable:

   ```bash
   sudo mkdir -p /opt/cosmos
   sudo curl -fsSL -o /opt/cosmos/backup.sh \
     https://raw.githubusercontent.com/Danhelo/cosmos/main/deploy/backup.sh
   sudo chmod 755 /opt/cosmos/backup.sh
   ```

   (For a private repository, copy `deploy/backup.sh` over with `scp` instead.) It needs `bash`, `flock`,
   `rsync` and `docker` on the host, plus `rclone` if you use an rclone target.

2. Find the compose project name Coolify uses (the resource UUID):

   ```bash
   docker ps --format '{{.Names}}' | grep -E '^(db|web)-'
   docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' <the db-... container>
   ```

3. Write the settings:

   ```bash
   sudo tee /etc/cosmos-backup.env >/dev/null <<'EOF'
   BACKUP_COMPOSE_PROJECT=<uuid from step 2>
   # Only if the Coolify compose file renamed the services (e.g. cosmos-db / cosmos-web):
   #BACKUP_DB_SERVICE=cosmos-db
   #BACKUP_WEB_SERVICE=cosmos-web
   BACKUP_DIR=/var/backups/cosmos
   BACKUP_KEEP=14
   # Off-box target, once decided, e.g. rclone to Oracle Object Storage or rsync to another host:
   #BACKUP_REMOTE=rclone:oci:cosmos-backups
   #BACKUP_REMOTE=backup@other-host:/srv/backups/cosmos
   EOF
   sudo chmod 600 /etc/cosmos-backup.env
   ```

   Without `BACKUP_REMOTE` the script also mirrors the blobs into `/var/backups/cosmos/blobs`, which
   doubles their disk use on the same disk the other stacks share. Until an off-box target exists, either
   accept that while the blob volume is small (check with `du -sh` on the path from
   `docker volume inspect -f '{{.Mountpoint}}' <uuid>_blobs`), or add `BACKUP_SKIP_BLOBS=true` to keep only
   the (small) database dumps.

4. Try it once, then schedule it nightly:

   ```bash
   sudo /opt/cosmos/backup.sh /etc/cosmos-backup.env
   echo '17 3 * * * root /opt/cosmos/backup.sh /etc/cosmos-backup.env >> /var/log/cosmos-backup.log 2>&1' \
     | sudo tee /etc/cron.d/cosmos-backup
   ```

Restore steps are in `docs/self-hosting.md` (Backups). The compose project UUID stays the same across
redeploys, so the cron entry keeps working; it changes only if the resource is deleted and recreated.

## Operations cheat sheet

| Task | How |
| --- | --- |
| Logs | Coolify → resource → **Logs** (per service), or `docker logs -f web-<uuid>` |
| Shell / admin commands | Coolify **Terminal** → `web` → `cosmos reindex`, `cosmos health --all`, `cosmos rescan`, `cosmos compact`, `cosmos create-admin X`, `cosmos github-sync` |
| Secret rescan | Coolify **Terminal** → `web` → `cosmos rescan` (report; exit 1 if anything hit), then `cosmos rescan --quarantine` to hide those runs |
| Which version runs | `curl -fsS https://cosmos.danhelo.com/healthz`, or the user menu; deploy notes per version in `CHANGELOG.md` |
| Webhook deliveries | GitHub → the App's settings → **Advanced**: recent deliveries, their answers, **Redeliver** |
| Redeploy a fix | push to `main` (auto deploy) or **Redeploy**; set `COSMOS_VERSION` to the new commit first |
| Roll back | redeploy an earlier commit (General → set the commit SHA, or revert on `main`) |
| Disk use | cosmos **Admin** page; on the host `docker system df -v` |
| Stop everything | Coolify → **Stop**; volumes and data stay |
