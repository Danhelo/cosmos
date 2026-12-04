# 01 Projects: several teams on one server

Status: built (contract in [SPEC.md](../SPEC.md), "v2: Projects") · Depends on: nothing · Migration:
`0005_projects`

## Goal

One cosmos server hosts several teams. Each team's runs, comments and settings live in a **project**, and nobody
sees a project they do not belong to. Today's single-repo setup (`COSMOS_ACCESS_REPO`) becomes the server's
first project, with no change for current users and no broken links.

## Concepts

- **Project**: a team's space. It has a slug (`ma-auto-evals`), a name, linked GitHub repositories, members,
  settings and a storage quota.
- **Repo link**: a GitHub repository attached to a project. Anyone with read access to a linked repo is a
  member of the project, checked live as today (hourly). A project can link several repos, or none.
- **Member**: a user's role in one project: `viewer`, `uploader` or `admin`. A member comes from a repo link
  (`source: repo`) or an explicit grant (`source: invite`).
- **Site role**: `user` or `site_admin`. Site admins see the admin pages, every project and the users list.
  `COSMOS_ADMIN_LOGINS` keeps giving the site admin role.

## Contract

### Database (`0005_projects`)

- `projects(id, slug unique, name, description, created_at, created_by user fk null, settings jsonb default
  '{}', quota_bytes bigint null, deleted_at null)`. Slug: `^[a-z0-9][a-z0-9-]{1,38}$`, reserved words refused
  (`api`, `auth`, `admin`, `settings`, `p`, `s`, `runs`, `samples`, `new`).
- `project_repos(id, project_id fk, full_name, github_repo_id bigint null, default_branch text null,
  installation_id bigint null, active bool default true, added_at)`, unique `(project_id, full_name)`.
  `installation_id` is filled by [02](02-github-app.md).
- `project_members(project_id fk, user_id fk, role enum viewer|uploader|admin, source enum repo|invite,
  checked_at null, created_at)`, primary key `(project_id, user_id)`. Repo-sourced rows are a cache of the
  live check, refreshed like `access_checked_at` today.
- `project_invites(id, project_id, github_login, role, invited_by, created_at, accepted_at null)`: a login can
  be invited before it has ever signed in.
- `project_requests(id, requested_by user fk, slug, name, description, repos jsonb, installation_id null,
  reason, status enum pending|approved|declined, decided_by null, decided_at null, note null, project_id null,
  created_at)`.
- `project_id` (not null after the migration, indexed) on `runs`, `commits`, `comments`, `api_tokens` (null =
  every project the user can upload to), and on later tables (feedback, share links, agents, highlights).
- `commits.sha` is unique per project: `unique(project_id, sha)` replaces `unique(sha)`.
- `users.role` becomes the site role: values `user|site_admin`. The migration maps `admin` to `site_admin` and
  everything else to `user`, and writes each user's old role into `project_members` of the first project.

Migration steps: create the first project (slug from the last part of `COSMOS_ACCESS_REPO`, or `default`; name
the same; repo link = `ACCESS_REPO` when set); set `project_id` on every existing row; move the roles. The
downgrade reverses it while there is still exactly one project, and refuses otherwise.

### Access rules

- A user can open a project when any of: they are a site admin; they have an `invite` member row; they have
  read access to an active repo link (checked with their GitHub token, cached on the member row for
  `COSMOS_ACCESS_CHECK_MINUTES`, default 60). `COSMOS_ALLOWED_LOGINS` keeps working for the first project only.
- Role from a repo link: the project's `settings.repo_role` (default `uploader`). Repo admins get project
  `admin` when `settings.repo_admins_are_admins` is true (default false). An explicit invite row wins over the
  repo-derived role.
- Every endpoint that returns a run, sample, branch, message, intervention, comment, file or search hit
  checks the project of that row. A row in a project the caller cannot open is a **404**, never a 403, so
  slugs and ids do not leak which projects exist.
- Logging in requires access to at least one project, or a pending invite, or being a site admin. Otherwise the
  login page says "You don't have access to any cosmos project" and lists how to get it.
- API tokens: a token may be bound to a project (`api_tokens.project_id`); a bound token sees only that project.
  Upload-scope tokens must be bound (new tokens; existing ones are bound to the first project by the migration).

### HTTP API

New:

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/projects` | any user | | `{items:[ProjectSummary]}`: projects the caller can open |
| POST `/api/projects` | site admin | `{slug, name, description?, repos?:[full_name]}` | 201 `ProjectDetail` |
| POST `/api/project-requests` | any user | `{slug, name, description?, repos:[full_name], reason≤2000}` | 201 `ProjectRequest`; the requester must have push access to each repo |
| GET `/api/project-requests` | any user (own) / site admin (all) | `?status=pending|approved|declined` | `{items:[ProjectRequest]}` |
| POST `/api/project-requests/{id}/approve` | site admin | `{slug?, name?, quota_bytes?}` | 201 `ProjectDetail`; the requester becomes project admin |
| POST `/api/project-requests/{id}/decline` | site admin | `{note?}` | `ProjectRequest` |
| GET `/api/projects/{slug}` | member | | `ProjectDetail` |
| PATCH `/api/projects/{slug}` | project admin | `{name?, description?, settings?}` | `ProjectDetail` |
| DELETE `/api/projects/{slug}` | site admin | | 204, soft delete (runs hidden, purged after 30 days like runs) |
| GET `/api/projects/{slug}/members` | member | | `{items:[{user, role, source}], invites:[...]}` |
| POST `/api/projects/{slug}/invites` | project admin | `{github_login, role}` | 201 |
| PATCH/DELETE `/api/projects/{slug}/members/{user_id}` | project admin | `{role}` | member / 204 (repo members cannot be removed, only re-roled; removal = remove the repo link or their GitHub access) |
| POST/DELETE `/api/projects/{slug}/repos` | project admin | `{full_name}` | the repo list (adding a repo checks that the caller has push access to it, unless a site admin) |

Shapes: `ProjectSummary {slug, name, description, role, runs:int, last_run_at, bytes, url}`;
`ProjectDetail` = summary + `{repos:[{full_name, default_branch, active, app_installed}], settings, quota_bytes,
created_at}`.

Changed:

- `GET /api/me` adds `{site_role, projects:[{slug, name, role}]}`; `role` stays as the role in the current
  project when `?project=` is given, for old clients.
- List endpoints (`/api/runs`, `/api/commits`, `/api/prs`, `/api/interventions`, `/api/search`) take
  `?project=<slug>`. Without it they cover every project the caller can open, and each item carries
  `project` (slug). `RunSummary`, `SampleSummary` and `Comment` gain `project`.
- `POST /api/uploads`: the project comes from the token's binding, else `manifest.project`, else the user's only
  uploadable project; otherwise 422 "say which project: --project". The caller needs `uploader` there.
- `/api/admin/*` stays site-admin only; `stats` adds `per_project:[{slug, bytes, runs, quota_bytes}]`.

### Settings (`projects.settings`)

`repo_role` (`viewer|uploader`, default `uploader`), `repo_admins_are_admins` (bool, false),
`default_branch` (override of the repo's, used by [06](06-health.md)), plus keys owned by later specs
(`health`, `ci`, `sharing`, `agents`). Unknown keys are refused with 422 so typos show.

### New projects

On a shared server a team does not create its own project: it asks, and a **site admin** approves. Site admins
(`COSMOS_ADMIN_LOGINS`, or promoted on the admin page) are the server's operators, separate from project admins,
who run one team's project. On cosmos.danhelo.com the site admins are Daniel and whoever he adds.

- A request names the slug, name, repos and a short reason. It is refused when a repo is already linked to
  another project (422 naming the project only if the requester can see it).
- Site admins see pending requests on `/admin/projects` with a count badge in the header, and get a
  notification ([08](08-researcher-ux.md), or the bell from [05](05-agents.md)); an optional site webhook
  `COSMOS_ADMIN_WEBHOOK_URL` also gets one message per request.
- Approving creates the project with the requested repos and makes the requester its admin; the requester is
  notified either way. A declined request can be sent again.
- Requests from the GitHub App's setup page ([02](02-github-app.md)) carry the installation id, so the repo
  links are active as soon as the request is approved.

### Quotas

`quota_bytes` null means `COSMOS_DEFAULT_PROJECT_QUOTA_GB` (default 20; 0 = unlimited). Blob bytes are counted
once per project that references the blob. `POST /api/uploads` and blob `PUT` answer **507** with "project
<slug> is over its storage quota" when the new total would pass it. The admin page and project settings show
usage. The disk-wide warn/refuse percentages stay as they are.

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_ACCESS_REPO` | `` | kept: on first start with no projects, creates the first project linked to it |
| `COSMOS_DEFAULT_PROJECT_QUOTA_GB` | `20` | quota for projects without their own |
| `COSMOS_ACCESS_CHECK_MINUTES` | `60` | how long a repo-access check is trusted (1 to 1440) |
| `COSMOS_PROJECT_CREATION` | `approval` | `approval` = anyone may request a project and a site admin approves it; `admin` = only site admins create projects and requests are refused; `open` = requests are approved automatically (for a self-hosted server inside one organisation) |

Update `config.py`, `deploy/.env.example`, `deploy/docker-compose.yml`, `docs/self-hosting.md` and the
defaults paragraph in `docs/deploy-helos.md`.

### CLI

- `cosmos upload ... --project SLUG` (also `COSMOS_PROJECT`, and `project` in `~/.config/cosmos/config.json`
  via `cosmos login --project`).
- `cosmos create-project SLUG --name N [--repo owner/name]` and `cosmos create-admin LOGIN` (now site admin).

### Frontend

- `/` lists the caller's projects, or redirects to the only one. A user with none sees "Request a project"
  (`/projects/new`: the request form, then its status) and their pending requests.
- `/admin/projects`: site admins see every project (usage, quota, members) and the request queue with
  Approve and Decline. The last project opened is remembered
  (localStorage, wrapped in try/catch).
- `/p/:project` runs browser; `/p/:project/interventions`; `/p/:project/search`; `/p/:project/settings`
  (general, repos, members and invites, quota; later specs add tabs).
- `/runs/:slug` and `/samples/:id` stay global, so every link shared so far keeps working; the header shows the
  run's project with a link back.
- `/interventions` and `/search` without a project redirect to the current project's page.
- Header: a project switcher next to the logo.

## Acceptance

- Migration on a copy of the fixtures database: one project, all rows assigned, roles moved; downgrade works
  while there is one project. `test_migration_matches_models` passes.
- Isolation tests: a user in project A gets 404 for B's run, sample, messages, events, timelines, diff, files,
  comments, search hits and interventions, by id and by slug, via session and via an A-bound token; list
  endpoints never include B's rows; facet counts exclude B.
- Upload picks the project from the token, the manifest, then the user's only project; 422 when ambiguous;
  507 over quota.
- Project requests: create (repos must be readable by the requester), list own vs all, approve (project
  created, requester admin, notified), decline, a repo already linked elsewhere, each `COSMOS_PROJECT_CREATION`
  mode, non-admins refused on approve and decline.
- Repo-based membership is re-checked after `ACCESS_CHECK_MINUTES` and removed when access is lost; invites
  survive.
- `smoke_stack.py` creates two projects and checks isolation on every SPEC endpoint; `browser_check.cjs`
  covers the switcher and the settings page at 1280 and 390.
- Old URLs (`/runs/<slug>`, `/samples/<id>#msg-3`) still open.

## Deploy notes

The migration runs on start. Nothing else is needed for helos-cloud: `COSMOS_ACCESS_REPO` already names the
repo, so the first project becomes `ma-auto-evals`. Two things change for people (as built, see SPEC.md "v2:
Projects"): v1 admins outside `COSMOS_ADMIN_LOGINS` become admins of that project, not site admins; and with
the default `COSMOS_PROJECT_CREATION=approval` any GitHub account can sign in to request a project, where v1
refused everyone without access to the repo. Set `COSMOS_PROJECT_CREATION=admin` to keep sign-in closed.

## Out of scope

Billing, per-project custom domains, project-to-project sharing, moving a run between projects (later: an admin
endpoint).

## Open questions

- Should removing someone's GitHub access to the repo also remove their invite-based membership? Default: no,
  invites are explicit.
