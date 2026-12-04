# Uploading runs from CI

CI never runs live evals and never needs a model key: it uploads what an offline (`--mock`) run, or an
earlier step, wrote. There are three ways, from simplest:

1. **The upload action**, `uses: Danhelo/cosmos/action@v2`: one step in the job that wrote the run.
2. **The reusable workflow** `.github/workflows/upload.yml`: a separate job that takes the run from an
   artifact and comments the run URL on the pull request.
3. **The CLI** in any CI system.

All three run `cosmos upload`, with the same allowlist and secret scan as on a laptop.

**Before 2.0.0 is released** there is no `v2` tag and `cosmos-evals` is not on PyPI, so `@v2` and `uv tool
install cosmos-evals` fail. Until then use the reusable workflow with `cosmos-ref` set to a commit of `main`,
or install the CLI with `uv tool install git+https://github.com/Danhelo/cosmos@<sha>` in a CLI step.

On a server with the cosmos GitHub App (see [`self-hosting.md`](self-hosting.md), "GitHub App"), a workflow
uploads with nothing stored in the repository: GitHub Actions gives each job a short-lived OIDC token, and
cosmos checks that it comes from a workflow of a repository linked to a project. The App then puts a `cosmos`
check on the uploaded commit with the run's results and, when a project admin turns it on, keeps a comment on
the pull request ([With the GitHub App](#with-the-github-app)). On a server without the App, or for CI
outside GitHub, upload with an upload-scope token.

## The upload action

```yaml
      - uses: Danhelo/cosmos/action@v2
        with:
          run-dir: runs/ci
          url: https://cosmos.example.org
          project: my-project
          token: ${{ secrets.COSMOS_TOKEN }}
```

The action installs the CLI (`uv tool install cosmos-evals==<version>`, the release the action belongs to
unless `cosmos-version` says otherwise), uploads, and sets the `run-url` output. Pin `@v2` to follow v2
releases, or an exact `@v2.x.y`.

| Input | Default | Meaning |
| --- | --- | --- |
| `run-dir` | (required) | run folder (ma-auto-evals output or any folder of Inspect logs) or a single `.eval`/`.json` log, relative to the workspace |
| `url` | `COSMOS_URL` from the job's environment | the cosmos server |
| `project` | the token's project, or the only one the uploader can upload to | project slug |
| `name` | | run display name |
| `pr` | the triggering pull request | PR number recorded on the run |
| `sha` | `manifest.json`, else the PR head or the pushed commit | commit the run belongs to |
| `token` | | upload-scope token, from a secret; without one, GitHub's OIDC token (below) |
| `cosmos-version` | the action's own release | which `cosmos-evals` CLI to install |

| Output | Meaning |
| --- | --- |
| `run-url` | the uploaded run's URL (empty when the upload was skipped) |

**Credentials.** Either:

- a **token**: in cosmos, **API tokens** in the user menu (`/settings/tokens`), scope **upload**, bound to
  the project; store it as a repository secret (`COSMOS_TOKEN`) and pass it as `token`; or
- **no token**: grant the job `permissions: id-token: write` and install the server's GitHub App on the
  repository. The action then runs `cosmos upload --github-oidc`, which sends GitHub's OIDC token, and cosmos
  checks it against the repositories linked to projects ([With the GitHub App](#with-the-github-app)), so
  there is no secret to rotate.

Pull requests from forks get neither secrets nor OIDC tokens: the action then logs a notice and skips the
upload instead of failing (`run-url` is empty).

Commit and branch come from the run's `manifest.json` (written by `experiments.run`) when present, so the job
that writes it must check out the PR head, as the example below does (`actions/checkout` defaults to GitHub's
temporary merge commit on `pull_request`). Without a manifest the action passes the PR head sha and branch.
Either way a run is never attached to the merge commit.

Inputs reach the action's scripts through environment variables, never spliced into shell, and the token is
masked in the log.

### Example: ma-auto-evals

`.github/workflows/cosmos.yml` in ma-auto-evals: run the offline mock suite on every PR and upload it.

```yaml
name: cosmos upload

on:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read
  id-token: write   # OIDC upload through the cosmos GitHub App; drop it when you pass a token

concurrency:
  group: cosmos-${{ github.ref }}
  cancel-in-progress: true

env:
  PYTHON_DOTENV_DISABLED: "1"
  ORBIT_AUTOFETCH: "0"
  ORBIT_AUTOSTART_SERVICE: "0"
  UV_NO_ENV_FILE: "1"

jobs:
  mock-run:
    name: Offline mock run and upload
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          # the PR head, not the merge commit: experiments.run records this commit in manifest.json
          ref: ${{ github.event.pull_request.head.sha || github.sha }}
          persist-credentials: false
      - uses: astral-sh/setup-uv@1c37ad07a6a961277cf70c0d37d6f313000f5884 # v10.3.0
        with:
          python-version: "3.12"
          enable-cache: true
      - run: uv sync --locked
      - name: Run the scripted (no model key) suite
        run: uv run --locked python -m experiments.run --mock --epochs 1 --out runs/ci
      - name: Upload to cosmos
        id: cosmos
        uses: Danhelo/cosmos/action@v2
        with:
          run-dir: runs/ci
          url: https://cosmos.danhelo.com
          project: ma-auto-evals
          name: mock
      - run: echo "cosmos run ${{ steps.cosmos.outputs.run-url }}"
```

This repository tests the action against a throwaway server on every change to it
(`.github/workflows/action-test.yml`).

## With the GitHub App

### One-time setup

1. Install the cosmos App on the repository whose workflow uploads (from `https://github.com/apps/<slug>`,
   or the link on the project's **Settings → Repositories** page). A repository or organisation owner
   approves the installation.
2. Link the repository to the project its runs belong to: GitHub sends you to cosmos's setup page after
   the installation, or a project admin adds it under **Settings → Repositories**.
3. On that settings page each linked repository has four options for GitHub Actions:
   - **Uploads from Actions** (on): workflows of this repository may upload with their OIDC token.
   - **Check run** (on): a `cosmos` check on the uploaded commit, in progress while the run is read, then
     with its results. "Re-run" on GitHub recomputes it.
   - **PR comment** (off): one comment by the App on the pull request with the same summary, edited on every
     upload (one comment per run name, so a `mock` and a `live` upload keep separate comments).
   - **Pin on merge** (on): when the pull request is merged, its latest ready run is pinned.

Nothing else is needed: no secret, no token, no variable in the repository.

`cosmos.danhelo.com` does not use the GitHub App yet (it still signs people in through the OAuth app), so its
uploads need a token until the App is registered there; the examples that name it show the workflow it will
use then.

### The workflow

The job needs `permissions: id-token: write` to ask for the OIDC token, and passes no `token`: the
[ma-auto-evals example](#example-ma-auto-evals) above is such a workflow. It uploads as the repository's bot
user, `<owner>/<repo>[ci]`, into the project that links the repository. The same step with the CLI directly:

```yaml
      - name: Upload to cosmos
        env:
          COSMOS_URL: https://cosmos.danhelo.com
        run: |
          uv tool install cosmos-evals
          cosmos upload runs/ci --project ma-auto-evals --name mock --github-oidc
```

Inside GitHub Actions, `cosmos upload` uses the OIDC token by itself when no cosmos token is configured
(`--github-oidc` forces it, `--no-github-oidc` turns it off). It asks GitHub for a token whose audience is the
server URL (or `COSMOS_OIDC_AUDIENCE`, when the server sets another), sends it with the upload's first call,
and continues with the short upload token the server returns (valid an hour, for that upload only).

What cosmos checks, so a workflow cannot upload where it should not:

- the token is GitHub's, made for this server, and at most ten minutes old;
- its repository (by numeric id, so a renamed or re-created repository does not count) is linked to a
  project, with the App installed and **Uploads from Actions** on; otherwise 403 "this repository is not set
  up for cosmos uploads";
- the run's commit is the workflow's: the pushed commit or, for a pull request, the PR head commit GitHub's
  temporary merge commit was made of (its second parent), so a push to the PR while the workflow runs does
  not refuse the upload, and the check run goes on the commit the workflow tested. The PR number and branch
  come from GitHub, not from the run's manifest, and replace what an earlier upload of the same commit said.
  A run whose `manifest.json` names another commit is refused (422), so check out the PR head as above,
  because `experiments.run` records the checked-out commit;
- blob uploads and `finish` come from the same workflow run.

The check run (and the PR comment) reads the run's health and its comparison with the project's baseline
(the latest ready run on its default branch): titled like "18 samples · clean" or "2 regressions vs main", it
fails when the run failed to parse or a `fail` regression rule fires, is neutral for notices and samples that
are not clean, and succeeds otherwise. Its summary has the samples per scenario × condition, the health flags
and the regressions, with links to the run and the comparison.

The run page shows where the run came from ("Via: GitHub Actions · cosmos #1234", linked to the workflow
run). If the workflow stops before the upload finishes, the `cosmos` check run stays in progress until the
server removes the abandoned upload (after `COSMOS_STALE_UPLOAD_HOURS`), then completes as neutral; deleting a
CI run completes its check run the same way.

Pull requests from forks get no OIDC token: the upload step prints a notice and skips without failing the
job (when no cosmos token is configured, or with `--github-oidc`). Uploading fork PRs is not supported.

## The reusable workflow

`.github/workflows/upload.yml` stays for token-based setups that want the upload in its own job and a PR
comment. It:

1. gets a run folder (from an artifact uploaded earlier in the same workflow, or from the checkout),
2. installs the `cosmos` CLI from this repository with `uv tool install`,
3. runs `cosmos upload`,
4. comments the run URL on the pull request with the workflow's `GITHUB_TOKEN`, updating its previous
   comment instead of adding a new one on every push.

Since `Danhelo/cosmos` is public, other repositories call it directly without copying it.

### One-time setup

1. In cosmos, open **API tokens** in the user menu, at `/settings/tokens`, and create a token with scope
   **upload** for the project the runs belong to. It can only call the upload endpoints, and only uploads to
   that project (no `--project` needed).
2. In the calling repository (e.g. `wlanderson0/ma-auto-evals`) → **Settings → Secrets and variables →
   Actions**, add:
   - `COSMOS_URL` = `https://cosmos.danhelo.com`
   - `COSMOS_TOKEN` = the token from step 1

### Inputs, secrets, outputs

| Name | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `run-dir` | input | artifact root / `.` | run folder; relative to the artifact when `artifact-name` is set, else to the checkout |
| `artifact-name` | input | | artifact (from the same workflow run) holding the run folder |
| `pr` | input | triggering PR | PR number recorded on the run and commented on |
| `name` | input | | run display name; also keys the PR comment, so different names get separate comments |
| `sha` | input | `manifest.json`, else PR head / pushed sha | commit the run belongs to |
| `comment` | input | `true` | comment the URL on the PR |
| `cosmos-url` | input | | server URL as a plain value (alternative to the secret, see below) |
| `cosmos-repository` / `cosmos-ref` | input | `Danhelo/cosmos` / the newest release tag, else `main` (with a warning) | where the CLI is installed from; set `cosmos-ref` to the `uses:` ref |
| `COSMOS_URL` | secret | | server URL |
| `COSMOS_TOKEN` | secret, required | | upload-scope token |
| `run-url` | output | | the run URL |

GitHub masks secret values, and a job output that contains one is dropped. If you need the `run-url`
output in a later job, pass the server URL with the `cosmos-url` input instead of the `COSMOS_URL` secret
(the URL is not sensitive; the token is). The PR comment works either way.

Pull requests from forks do not receive secrets; the workflow then logs a notice and skips the upload
instead of failing.

### Example

The mock run from above, uploaded by the reusable workflow in a second job:

```yaml
jobs:
  mock-run:
    # ... as above, but instead of the upload step:
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: cosmos-run
          path: runs/ci
          retention-days: 3

  upload:
    name: Upload to cosmos
    needs: mock-run
    # The called workflow cannot have more permissions than the caller grants here.
    permissions:
      contents: read
      pull-requests: write
    uses: Danhelo/cosmos/.github/workflows/upload.yml@v2   # or a full commit SHA
    with:
      artifact-name: cosmos-run
      name: mock
      cosmos-ref: v2
    secrets:
      COSMOS_URL: ${{ secrets.COSMOS_URL }}
      COSMOS_TOKEN: ${{ secrets.COSMOS_TOKEN }}
```

To upload a folder that is already in the checkout (no artifact), drop `artifact-name` and set
`run-dir: path/to/run`. Set `cosmos-ref` to the same tag or SHA as the `uses:` line: a reusable workflow
cannot see the ref it was called at, so without `cosmos-ref` the CLI comes from the newest release tag, or
from `main` before the first release (the job logs a warning). `COSMOS_TOKEN` is passed only to the configuration check and the upload step, never to checkout,
artifact download, `setup-uv` or the CLI build.

## The CLI in any CI system

```bash
uv tool install cosmos-evals            # or: pip install cosmos-evals
COSMOS_URL=https://cosmos.example.org COSMOS_TOKEN=cos_... \
  cosmos upload runs/ci --pr "$PR_NUMBER" --sha "$HEAD_SHA" --branch "$BRANCH"
```

It prints the run URL on stdout (progress goes to stderr) and exits non-zero on failure. `cosmos doctor`
checks the URL, token and project first. On GitHub, `--comment-pr` posts the URL to the PR itself using
`GITHUB_TOKEN` and `GITHUB_REPOSITORY`, and `--github-oidc` uploads with the job's OIDC token instead of
`COSMOS_TOKEN` ([With the GitHub App](#with-the-github-app)).
