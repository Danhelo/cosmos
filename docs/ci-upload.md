# Uploading runs from CI

cosmos ships a reusable GitHub Actions workflow, `.github/workflows/upload.yml`, that:

1. gets a run folder (from an artifact uploaded earlier in the same workflow, or from the checkout),
2. installs the `cosmos` CLI from this repository with `uv tool install`,
3. runs `cosmos upload` (same allowlist and secret scan as on a laptop),
4. comments the run URL on the pull request with the workflow's `GITHUB_TOKEN`, updating its previous
   comment instead of adding a new one on every push.

CI never runs live evals and never needs a model key: it uploads what an offline (`--mock`) run, or an
earlier step, wrote.

## One-time setup

1. In cosmos, open **API tokens** in the user menu, at `/settings/tokens`, and create a token with scope
   **upload** for the project the runs belong to. It can only call the upload endpoints, and only uploads to
   that project (no `--project` needed).
2. In the calling repository (e.g. `wlanderson0/ma-auto-evals`) → **Settings → Secrets and variables →
   Actions**, add:
   - `COSMOS_URL` = `https://cosmos.danhelo.com`
   - `COSMOS_TOKEN` = the token from step 1
3. The workflow file must be reachable from the caller: `Danhelo/cosmos` has to be public (GitHub only
   lets other owners' repositories call reusable workflows from public repos; the CLI install also clones
   it anonymously). If it is private, copy `upload.yml` into the caller's `.github/workflows/` and point
   `cosmos-repository` at a location the runner can clone.

## Inputs, secrets, outputs

| Name | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `run-dir` | input | artifact root / `.` | run folder; relative to the artifact when `artifact-name` is set, else to the checkout |
| `artifact-name` | input | | artifact (from the same workflow run) holding the run folder |
| `pr` | input | triggering PR | PR number recorded on the run and commented on |
| `name` | input | | run display name; also keys the PR comment, so different names get separate comments |
| `sha` | input | `manifest.json`, else PR head / pushed sha | commit the run belongs to |
| `comment` | input | `true` | comment the URL on the PR |
| `cosmos-url` | input | | server URL as a plain value (alternative to the secret, see below) |
| `cosmos-repository` / `cosmos-ref` | input | `Danhelo/cosmos` / `main` (with a warning) | where the CLI is installed from; set `cosmos-ref` to the `uses:` ref |
| `COSMOS_URL` | secret | | server URL |
| `COSMOS_TOKEN` | secret, required | | upload-scope token |
| `run-url` | output | | the run URL |

Commit and branch come from the run's `manifest.json` (written by `experiments.run`) when present, so the
job that writes it must check out the PR head, as the example below does (`actions/checkout` defaults to
GitHub's temporary merge commit on `pull_request`). Without a manifest the workflow passes the PR head sha and
branch. Either way a run is never attached to the merge commit.

GitHub masks secret values, and a job output that contains one is dropped. If you need the `run-url`
output in a later job, pass the server URL with the `cosmos-url` input instead of the `COSMOS_URL` secret
(the URL is not sensitive; the token is). The PR comment works either way.

Pull requests from forks do not receive secrets; the workflow then logs a notice and skips the upload
instead of failing.

## Example: ma-auto-evals

`.github/workflows/cosmos.yml` in ma-auto-evals: run the offline mock suite on every PR, upload it, and
comment the link.

```yaml
name: cosmos upload

on:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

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
    name: Offline mock run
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
    uses: Danhelo/cosmos/.github/workflows/upload.yml@main   # pin to a release tag or commit SHA
    with:
      artifact-name: cosmos-run
      name: mock
    secrets:
      COSMOS_URL: ${{ secrets.COSMOS_URL }}
      COSMOS_TOKEN: ${{ secrets.COSMOS_TOKEN }}
```

To upload a folder that is already in the checkout (no artifact), drop `artifact-name` and set
`run-dir: path/to/run`.

Pin the `uses:` line to a tag (`@v0.1.0`) or full commit SHA once cosmos has releases, and set
`cosmos-ref` to the same value: a reusable workflow cannot see the ref it was called at, so without
`cosmos-ref` the CLI comes from `main` (the job logs a warning). `COSMOS_TOKEN` is passed only to the
configuration check and the upload step, never to checkout, artifact download, `setup-uv` or the CLI build.

## Without the reusable workflow

The CLI works in any CI system:

```bash
uv tool install "cosmos-evals @ git+https://github.com/Danhelo/cosmos"
COSMOS_URL=https://cosmos.danhelo.com COSMOS_TOKEN=cos_... \
  cosmos upload runs/ci --pr "$PR_NUMBER" --sha "$HEAD_SHA" --branch "$BRANCH"
```

It prints the run URL on stdout (progress goes to stderr) and exits non-zero on failure. On GitHub,
`--comment-pr` posts the URL to the PR itself using `GITHUB_TOKEN` and `GITHUB_REPOSITORY`.
