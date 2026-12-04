# Releasing cosmos

A release is one version of three things: the server image `ghcr.io/danhelo/cosmos`, the `cosmos-evals`
package on PyPI and the upload action `Danhelo/cosmos/action`. Pushing a tag `vX.Y.Z` starts
[`release.yml`](../.github/workflows/release.yml), which:

1. checks that the tag, `__version__` in `src/cosmos/__init__.py` and a `## [X.Y.Z]` section of
   `CHANGELOG.md` agree, and stops before anything else if they do not;
2. runs all of CI (`ci.yml`) on the tagged commit;
3. builds the sdist and the wheel (with the web app) and installs the wheel in a clean environment;
4. builds the multi-arch image and pushes it to GHCR, with provenance and an SBOM;
5. publishes the sdist and the wheel to PyPI with trusted publishing (no API token) and PEP 740
   attestations;
6. moves the major tag (`v2`) to the release, so `uses: Danhelo/cosmos/action@v2` picks it up.

Image tags: `X.Y.Z` always; `X.Y`, `X` and `latest` only for a stable release that is the newest of its major
version. A pre-release (`v2.1.0rc1`) or a backport (`v2.0.5` after `v2.1.0`) moves none of them, and no
`vX` git tag either.

Only the maintainer pushes tags. The steps below cut the first release, 2.0.0; later releases skip the
one-time setup.

## One-time setup

1. **PyPI trusted publisher.** Sign in to PyPI and open *Your account -> Publishing*. Add a pending publisher
   for GitHub with:
   - PyPI project name: `cosmos-evals`
   - Owner: `Danhelo`
   - Repository name: `cosmos`
   - Workflow name: `release.yml`
   - Environment name: `pypi`

   The pending publisher turns into the project's trusted publisher on the first upload. Until then the name
   is not reserved, so do this shortly before the first release.
2. **The `pypi` environment.** In the repository, open *Settings -> Environments -> New environment*, name it
   `pypi`. Under *Deployment branches and tags*, allow only tags matching `v*.*.*`. Adding yourself as a
   required reviewer makes every PyPI upload wait for your approval; that is optional.
3. **The major tag.** The last job pushes `v2` with the workflow's own token. If a ruleset protects tags
   matching `v*`, let GitHub Actions bypass it, or that job fails (the image and the package are out by then).
4. **Actions billing.** Every job must get a runner. A job that fails in a second or two with no log, and the
   annotation "recent account payments have failed or your spending limit needs to be increased", is the
   account's billing, not the code: fix it under your profile's *Settings -> Billing and licensing*, then rerun.
5. **Security settings**, before the repository goes public. In *Settings -> Advanced Security* (*Code security*
   on some accounts), turn on:
   - **Private vulnerability reporting**: [`SECURITY.md`](../SECURITY.md) sends reporters to *Security ->
     Report a vulnerability*, which exists only with it on;
   - **Dependabot alerts** and **Dependabot security updates** (`.github/dependabot.yml` covers the weekly
     version updates);
   - **Secret scanning** and **Push protection**, so a pushed key is caught and a push with one is refused;
   - **Code scanning** stays with `codeql.yml`; leave *Default setup* off, or the two clash.

   In *Settings -> Actions -> General*:
   - *Fork pull request workflows from outside collaborators*: **Require approval for all external
     contributors**;
   - *Workflow permissions*: **Read repository contents and packages permissions**, and leave *Allow GitHub
     Actions to create and approve pull requests* off (each workflow asks for the permissions it needs).

## Dry run

Run the workflow by hand: *Actions -> Release -> Run workflow* on `main`. It runs the checks, the build and
the image build, pushes nothing and skips the PyPI and major-tag jobs. Fix anything red before you tag.

## Cut 2.0.0

1. **Release PR.** On a branch:
   - set `__version__ = "2.0.0"` in `src/cosmos/__init__.py` (leave `MIN_CLI_VERSION` unless the API dropped
     something an older CLI uses);
   - date the changelog: `## [2.0.0] - unreleased` becomes `## [2.0.0] - YYYY-MM-DD`, and check its
     **Deploy notes**.

   Merge it once CI is green, and wait for the CI run on `main` to finish green too.

   Before merging, run the motion sweep on the release PR's commit (CI's motion job runs each page once at
   the mock's usual speed, and a shift that depends on the order answers land can pass it and fail the next
   run on `main`). In `web/`, `npm run build:mock`, then from the repository root, two at a time on a
   4-core machine (each takes two to three hours):

   ```bash
   NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 2 --slow --repeat 3
   NODE_PATH=$(npm root -g) node scripts/browser_checks/motion.cjs --parts 2 --jitter 1 --late-fonts 1000 --repeat 3
   ```

   Both must end with `0 problem(s)`. A problem names the page and, under `--jitter`, the `mock_jitter` seed
   that shows it: open the page with that seed in `npm run dev:mock` to see the shift.
2. **Tag.** From an up-to-date `main`:

   ```bash
   git switch main && git pull --ff-only
   git tag -a v2.0.0 -m "cosmos 2.0.0"
   git push origin v2.0.0
   ```

3. **Watch the run** under *Actions -> Release*. With a required reviewer on `pypi`, approve the PyPI job when
   it asks.
4. **Make the image public.** GHCR creates the package private on its first push. Open the `cosmos` package
   (your profile -> *Packages*), then *Package settings -> Change visibility -> Public*. Later releases keep
   that setting.
5. **Create the GitHub release** from the tag (*Releases -> Draft a new release*), with the changelog section
   as its notes.

## Check it from outside

On a machine that is not signed in to GHCR or PyPI:

```bash
docker logout ghcr.io
docker pull ghcr.io/danhelo/cosmos:2.0.0
docker run --rm ghcr.io/danhelo/cosmos:2.0.0 --version     # cosmos 2.0.0
docker buildx imagetools inspect ghcr.io/danhelo/cosmos:2.0.0   # linux/amd64 and linux/arm64
docker pull ghcr.io/danhelo/cosmos:2 && docker pull ghcr.io/danhelo/cosmos:latest

uvx --from cosmos-evals==2.0.0 cosmos --version             # cosmos 2.0.0
git ls-remote --tags https://github.com/Danhelo/cosmos v2   # the same commit as v2.0.0
```

On PyPI, each file of the release shows its attestation (*Provenance*), naming this repository and
`release.yml`.

## Open the next version

Right after the release, a PR sets `__version__ = "2.0.1.dev0"` and adds `## [2.0.1] - unreleased` at the top
of the changelog, so new entries have a home.

## Pre-releases and backports

A pre-release uses a PEP 440 version: `__version__ = "2.1.0rc1"`, changelog `## [2.1.0rc1]`, tag
`v2.1.0rc1`. It publishes `2.1.0rc1` to PyPI (pip installs it only when asked for) and the image tag
`2.1.0rc1`, and moves nothing else.

A backport release (`v2.0.5` after `v2.1.0` exists) is cut the same way from a branch off its minor version.
It publishes its own version and image tag `2.0.5`, and moves no other tag: not `2.0`, `2`, `latest` or the
`v2` git tag, which stay with the newest release of the major version.

## When something fails

- **Before the image job**: nothing was published. Fix the cause on `main`, then move the tag: `git push
  --delete origin v2.0.0`, tag the new commit and push it again.
- **After the image was pushed, before PyPI**: rerun the failed jobs from the run page. Do not move the tag
  once anything is published.
- **A broken release on PyPI**: PyPI never takes the same version twice. Yank it on PyPI if it must not be
  installed, and release the fix as the next patch version.
