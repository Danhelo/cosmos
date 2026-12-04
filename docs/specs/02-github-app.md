# 02 GitHub App: narrow login, secretless CI, check runs

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [01](01-projects.md) (uses [06](06-health.md) if present) · Migration:
`0007_github_app`

## Goal

Replace the GitHub OAuth app, which asks for the `repo` scope (read and write on every private repo the user
can see) only to check read access to one repo. A GitHub App asks for little, only on repos where it is
installed. It also lets CI upload runs with no stored secret and report results on pull requests as check
runs.

## Why an App

| Need | OAuth app today | GitHub App |
| --- | --- | --- |
| Check repo read access | `repo` scope on all repos, long-lived token stored | user token limited to installed repos and the App's permissions; expires in 8 hours, refreshable |
| CI upload | `COSMOS_TOKEN` secret per repo, created by hand, never expires | GitHub Actions OIDC token, minted per job, nothing to store |
| PR feedback | comment as `github-actions` via the workflow token | check run and optional comment as the App |
| Project setup | edit env vars on the server | install the App on repos, pick or create a project |

## The App

One App per cosmos server (self-hosters register their own; [10](10-distribution.md) gives a manifest).

- **Repository permissions**: Metadata read (mandatory), Checks read and write, Pull requests read and write
  (PR head lookup and the optional comment), Contents read (commit message and default branch; can be dropped if
  the operator prefers; then the commit message comes only from the manifest). Issues write is requested only by the
  feedback forwarding of [07](07-feedback.md), and only matters on the repo named by `COSMOS_FEEDBACK_REPO`.
- **Account permissions**: none.
- **Events**: `installation`, `installation_repositories`, `pull_request`, `check_run`, `repository` (renames).
- **User authorization**: "Request user authorization (OAuth) during installation" on; "Expire user
  authorization tokens" on.
- **Callback URL** `{PUBLIC_URL}/auth/callback`; **Setup URL** `{PUBLIC_URL}/github/setup` (redirect on
  update); **Webhook URL** `{PUBLIC_URL}/api/github/webhook` with a secret.

## Contract

### Configuration

| Var | Default | Meaning |
| --- | --- | --- |
| `COSMOS_GITHUB_AUTH` | `app` if `GITHUB_APP_ID` is set, else `oauth` | which login flow is used; `oauth` keeps v1 behaviour for self-hosters during the change |
| `COSMOS_GITHUB_APP_ID`, `COSMOS_GITHUB_APP_SLUG` | | the App |
| `COSMOS_GITHUB_APP_PRIVATE_KEY` or `_FILE` | | PEM for installation tokens; never logged |
| `COSMOS_GITHUB_CLIENT_ID` / `_SECRET` | | now the App's client id and secret |
| `COSMOS_GITHUB_WEBHOOK_SECRET` | | HMAC secret; webhooks are refused without it |
| `COSMOS_OIDC_AUDIENCE` | `PUBLIC_URL` | `aud` that CI tokens must carry |

### Database (`0007_github_app`)

- `github_installations(id bigint pk = installation id, account_login, account_type, target_repos
  enum all|selected, suspended_at null, created_at, updated_at)`.
- `users`: `gh_token_enc` keeps the access token (encrypted); add `gh_refresh_enc`, `gh_token_expires_at`,
  `gh_refresh_expires_at`.
- `project_repos.installation_id` (from [01](01-projects.md)) and `project_repos.ci jsonb default '{}'`
  (`upload: bool` default true, `check_run: bool` default true, `comment: bool` default false,
  `pin_on_merge: bool` default true).
- `runs.source jsonb default '{}'`: how the run arrived: `{via: "cli"|"ci", repository, workflow,
  run_id, run_attempt, actor, event}` for CI.
- `check_runs(id, run_id fk, repo full_name, head_sha, github_check_id bigint, status, conclusion,
  updated_at)`.

### Login

- `/auth/login` sends the browser to the App's user authorization URL (no `scope` parameter; Apps ignore it).
- `/auth/callback` exchanges the code, stores access and refresh tokens encrypted, and refreshes the access
  token when it is within 5 minutes of expiry. A failed refresh means "log in again" (401, sessions revoked), as
  a missing token does today.
- The repo-access check for project membership ([01](01-projects.md)) uses `GET /repos/{owner}/{repo}` with
  the user token: 200 only when the App is installed there and the user can read the repo. A link to a repo
  without the App installed shows "install the cosmos App on <repo>" on the project's settings page.
- With `COSMOS_GITHUB_AUTH=oauth` everything stays as in v1.

### Installing the App and projects

- `/github/setup?installation_id=&setup_action=install|update` (login required): cosmos fetches the
  installation's repos with an installation token and shows a page: link these repos to an existing project the
  user administers, or request a new project ([01](01-projects.md) "New projects": a site admin approves it; a
  site admin installing the App can create it directly). Only repos the user can read are offered.
- Webhooks keep things in step: `installation.deleted` and `installation.suspend` mark the repo links inactive
  (data is never deleted; repo-based members lose access at their next check); `installation_repositories`
  removes or adds inactive links; `repository.renamed` updates `full_name` by `github_repo_id`.
- Webhook handling: `POST /api/github/webhook`, verify `X-Hub-Signature-256` with constant-time compare, refuse
  without a configured secret, dedupe by `X-GitHub-Delivery` (keep the last 10,000 ids), answer 202 and queue the
  work as a `github_event` job. Unknown events: 202, ignored.

### Uploads from CI with OIDC

`POST /api/uploads` (and the blob and finish calls of that upload) also accept `Authorization: Bearer <GitHub
Actions OIDC token>`:

1. Verify the JWT: `iss` = `https://token.actions.githubusercontent.com` (GHES: configurable), signature from
   that issuer's JWKS (cached 1 hour, refetched on an unknown `kid`), `aud` = `COSMOS_OIDC_AUDIENCE`, `exp`,
   `nbf`, at most 10 minutes old.
2. Find the active `project_repos` row by the `repository_id` claim (not the name), with `ci.upload` on and an
   installation present. Otherwise 403 "this repository is not set up for cosmos uploads".
3. Check the commit: the manifest's `sha` must equal the `sha` claim, or, for `pull_request` events (whose `sha`
   is GitHub's merge commit), the head sha of PR `N` from `ref = refs/pull/N/merge`, looked up with the
   installation token. `pr` and `branch` are taken from GitHub, not trusted from the manifest. A mismatch is 422.
4. The run is uploaded by a per-repo bot user (`login = "<owner>/<repo>[ci]"`, site role user, project role
   uploader, cannot log in) and `runs.source` records the workflow, run id, attempt, actor and event.
5. The OIDC token is valid for that upload only: blob PUTs and `finish` must present a token from the same
   workflow run (`run_id` and `repository_id` match), or the short upload token the first response returns
   (`upload_token`, 1 hour, this run only). The CLI uses the upload token after the first call.

Forks: `pull_request` workflows from forks get no OIDC token; the upload step logs a notice and skips, as
today. Uploading fork PRs is out of scope.

The CLI: `cosmos upload --github-oidc` (automatic when `ACTIONS_ID_TOKEN_REQUEST_URL` is set and no token is
configured) requests the token for `COSMOS_OIDC_AUDIENCE` and sends it. The workflow needs
`permissions: id-token: write`.

### Check runs and PR comments

- When a CI upload starts, create a check run `cosmos` on the head sha (`in_progress`, details URL = the run).
- When the run is `ready` or `failed`, complete it: title like "18 samples · clean" or "2 regressions vs main";
  summary in Markdown: counts per scenario × condition, health flags ([06](06-health.md)), the comparison with
  the baseline when there is one, and the run link. Conclusion: `failure` when the run failed to parse or a
  `fail` rule of the project's regression rules fires; `neutral` when there are notices; `success` otherwise.
  Without [06](06-health.md): `success` when ready, `failure` when failed.
- A `check_run.rerequested` webhook recomputes and updates it (no re-upload).
- When `ci.comment` is on, the App also keeps one comment on the PR, updated in place, with the same summary.
  The comment is found by a hidden marker `<!-- cosmos:run-comment:<project>:<name> -->`.
- `pull_request.closed` with `merged = true` pins the PR's latest ready run when `ci.pin_on_merge` is on.

### Workflow for ma-auto-evals (replaces the token-based example in `docs/ci-upload.md`)

```yaml
permissions:
  contents: read
  id-token: write
jobs:
  mock-run:
    steps:
      - uses: actions/checkout@v4
        with: { ref: "${{ github.event.pull_request.head.sha || github.sha }}" }
      - uses: astral-sh/setup-uv@v6
      - run: uv sync --locked && uv run python -m experiments.run --mock --out run --pr "${{ github.event.number }}"
      - uses: Danhelo/cosmos/action@v2        # see 10-distribution
        with: { run-dir: run, url: https://cosmos.example.org, project: ma-auto-evals }
```

`upload.yml` keeps working with `COSMOS_TOKEN` for servers without the App.

## Acceptance

- Unit tests with a fake GitHub (respx or a local ASGI app): App login, token refresh and refresh failure,
  repo-access check, webhook signature (good, bad, missing secret), delivery dedupe, installation and repo
  events updating links.
- OIDC tests with a locally generated key and JWKS: good token, wrong audience, expired, unknown repo, repo
  with uploads off, `pull_request` merge sha resolved to the head sha, manifest sha mismatch, token from another
  workflow run on `finish`.
- Check-run tests: created on upload, completed with the right conclusion, recomputed on rerequest; the comment
  is updated, not duplicated.
- No code path logs the private key, an installation token, a user token or an OIDC token (test with a log
  capture that greps for them).
- `docs/ci-upload.md` and `docs/self-hosting.md` describe registering the App (with the App manifest from
  [10](10-distribution.md)) and the new workflow.

## Deploy notes

Register the App for the server (under the operator's account or an organisation), install it on the linked
repositories (an owner of each repository's organisation approves the install), set the new variables, then
switch `COSMOS_GITHUB_AUTH=app`. Everyone signs in again once. After that, ma-auto-evals adds the workflow above.

## Out of scope

GitHub Enterprise Server specifics beyond a configurable issuer and API URL; uploads from fork PRs; running live
evals in CI.

## Open questions

- Decided 2026-10-29: the App belongs to the operator's account (transferable to an organisation later). Site admins,
  not the App owner, decide which teams get projects ([01](01-projects.md)).
- Keep Contents read? Default: yes, for commit messages and default branches.
