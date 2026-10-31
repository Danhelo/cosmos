"""End-to-end check of the GitHub App (docs/SPEC.md "v2: GitHub App") against a running stack whose GitHub is
the fake of `tests/github_fake.py`, served over HTTP:

    uv run python tests/github_fake.py --port 9100 --state /tmp/fake-github &
    source /tmp/fake-github/env      # COSMOS_GITHUB_*, COSMOS_OIDC_ISSUER; then start `cosmos serve` and `worker`
    uv run python scripts/github_app_check.py --url http://localhost:8000 --fake http://127.0.0.1:9100

The stack needs COSMOS_DEV_LOGIN=true (for the site admin this script acts as) and the worker running. The
script installs the App (installation 77) on `e2e-org/evals` and `e2e-org/sandbox` with a signed `installation`
webhook, links `e2e-org/evals` to the server's first project through the setup page's API (and
`e2e-org/no-app`, which has no App, the usual way), then uploads the rollback fixture with `cosmos upload` from
two workflow runs of pull request #5 (the PR's head moves on between them), authenticated with the fake's OIDC
tokens. It checks the runs' source, commit and PR; the `cosmos` check run (completed, with its summary, on the
head the merge commit was made of); the PR comment (edited by the second run,
not duplicated); a rerequested check; refused OIDC uploads; pin on merge; installation and repository events;
and signing in through the App (a user who reads `e2e-org/evals` becomes a member of the project).

It leaves the installation, the links and the CI runs in place, so `scripts/browser_check.cjs` can show them
(with BROWSER_CHECK_INSTALLATION=77), and unpins the run it had pinned. Exits 1 if any check fails.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "rollback"
INSTALLATION = 77
OWNER = "e2e-org"
EVALS, SANDBOX, NO_APP = f"{OWNER}/evals", f"{OWNER}/sandbox", f"{OWNER}/no-app"
PR = 5
HEAD = "5ead" + "0" * 36
MERGE = "3e26" + "0" * 36
NEWER = "2e3e" + "0" * 36
"""Pushed to the PR after the workflow's merge commit was made: the uploads still name HEAD."""
NAME = "ci rollback"
READER = "octo-reader"
REQUEST_TOKEN = "fake-request-token"
"""The bearer the fake's `ACTIONS_ID_TOKEN_REQUEST_URL` takes (`tests/github_fake.py`)."""


class Check:
    def __init__(self, url: str, fake: str, secret: str) -> None:
        self.url, self.fake, self.secret = url.rstrip("/"), fake.rstrip("/"), secret
        self.passed = 0
        self.failures: list[str] = []
        self.deliveries = 0

    def check(self, ok: bool, name: str, detail: Any = "") -> bool:
        if ok:
            self.passed += 1
        else:
            self.failures.append(f"{name} {detail}".strip())
            print(f"FAIL {name} {detail}", file=sys.stderr)
        return ok

    def client(self, **kwargs: Any) -> httpx.Client:
        return httpx.Client(base_url=self.url, timeout=30, follow_redirects=False, **kwargs)

    def login(self, login: str, role: str) -> httpx.Client:
        client = self.client()
        r = client.get("/auth/dev-login", params={"login": login, "role": role})
        self.check(r.status_code == 302, f"dev-login {login}", r.status_code)
        return client

    # --- the fake GitHub ------------------------------------------------------------------------

    def world(self, step: str, **body: Any) -> Any:
        r = httpx.post(f"{self.fake}/_fake/{step}", json=body, timeout=10)
        r.raise_for_status()
        return r.json()

    def state(self) -> dict[str, Any]:
        return httpx.get(f"{self.fake}/_fake/state", timeout=10).json()

    def oidc_request_url(self, repo: str, **claims: Any) -> str:
        """The fake's `ACTIONS_ID_TOKEN_REQUEST_URL` for a workflow run of `repo` with these claims."""
        query = {"repo": repo, "claims": json.dumps(claims)}
        return f"{self.fake}/oidc/_fake/id-token?{urlencode(query)}"

    def oidc_token(self, repo: str, audience: str | None = None, **claims: Any) -> str:
        url = f"{self.oidc_request_url(repo, **claims)}&{urlencode({'audience': audience or self.url})}"
        r = httpx.get(url, headers={"Authorization": f"bearer {REQUEST_TOKEN}"}, timeout=10)
        r.raise_for_status()
        return r.json()["value"]

    def webhook(self, event: str, payload: dict[str, Any]) -> httpx.Response:
        body = json.dumps(payload).encode()
        self.deliveries += 1
        headers = {
            "X-GitHub-Event": event,
            "X-GitHub-Delivery": f"e2e-{time.time_ns()}-{self.deliveries}",
            "X-Hub-Signature-256": "sha256="
            + hmac.new(self.secret.encode(), body, hashlib.sha256).hexdigest(),
            "content-type": "application/json",
        }
        r = httpx.post(f"{self.url}/api/github/webhook", content=body, headers=headers, timeout=10)
        self.check(r.status_code == 202 and r.json()["status"] == "queued", f"webhook {event} queued", r.text)
        return r


def wait(what: str, probe: Any, seconds: float = 45) -> Any:
    """Poll `probe` until it returns something truthy; the last value (falsy) after `seconds`."""
    deadline = time.monotonic() + seconds
    while True:
        value = probe()
        if value or time.monotonic() > deadline:
            if not value:
                print(f"gave up waiting for {what}", file=sys.stderr)
            return value
        time.sleep(0.5)


def cli_upload(check: Check, run_id: str) -> str | None:
    """`cosmos upload` of the rollback fixture from workflow run `run_id` of PR #5 (no cosmos token: the CLI
    takes the OIDC token by itself); returns the run slug."""
    claims = {
        "ref": f"refs/pull/{PR}/merge",
        "event_name": "pull_request",
        "sha": MERGE,
        "run_id": run_id,
        "workflow": "cosmos",
        "actor": "octo",
    }
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("GITHUB_", "COSMOS_TOKEN", "COSMOS_PROJECT", "ACTIONS_"))
    }
    with tempfile.TemporaryDirectory() as home:
        env |= {
            "COSMOS_CONFIG": str(Path(home) / "config.json"),
            "ACTIONS_ID_TOKEN_REQUEST_URL": check.oidc_request_url(EVALS, **claims),
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": REQUEST_TOKEN,
        }
        cosmos = Path(sys.executable).parent / "cosmos"
        done = subprocess.run(
            [str(cosmos), "upload", str(FIXTURE), "--url", check.url, "--sha", HEAD, "--name", NAME],
            env=env,
            capture_output=True,
            check=False,
            text=True,
            timeout=300,
        )
    found = re.search(r"/runs/([a-z0-9]+)\s*$", done.stdout)
    check.check(
        done.returncode == 0 and found is not None,
        f"cosmos upload with the OIDC token of workflow run {run_id}",
        done.stderr[-500:],
    )
    check.check(
        "authenticating with the GitHub Actions OIDC token" in done.stderr,
        "the CLI uses the OIDC token by itself in GitHub Actions",
        done.stderr[-300:],
    )
    return found.group(1) if found else None


def wait_ready(admin: httpx.Client, slug: str) -> dict[str, Any]:
    def probe() -> dict[str, Any] | None:
        run = admin.get(f"/api/runs/{slug}").json()
        return run if run.get("status") in ("ready", "failed") else None

    return wait(f"run {slug}", probe) or admin.get(f"/api/runs/{slug}").json()


def check_runs_of(check: Check, slug: str) -> list[dict[str, Any]]:
    return [c for c in check.state()["check_runs"] if c.get("external_id") == slug]


def completed(check: Check, slug: str) -> dict[str, Any] | None:
    found = check_runs_of(check, slug)
    return found[0] if len(found) == 1 and found[0].get("status") == "completed" else None


def comments(check: Check) -> list[dict[str, Any]]:
    return [c for c in check.state()["comments"] if c["repo"] == EVALS and c["issue"] == PR]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default=os.environ.get("URL", "http://localhost:8000"))
    parser.add_argument("--fake", default=os.environ.get("COSMOS_GITHUB_FAKE", "http://127.0.0.1:9100"))
    args = parser.parse_args()
    secret = os.environ.get("COSMOS_GITHUB_WEBHOOK_SECRET", "")
    if not secret:
        print("set COSMOS_GITHUB_WEBHOOK_SECRET (source the fake's env file)", file=sys.stderr)
        return 2
    check = Check(args.url, args.fake, secret)
    admin = check.login("e2e-admin", "admin")
    first = admin.get("/api/projects").json()["items"][0]["slug"]
    project = admin.get(f"/api/projects/{first}").json()
    check.check(
        project["github_app"]
        == {"slug": "cosmos-test", "install_url": f"{check.fake}/apps/cosmos-test/installations/new"},
        "ProjectDetail.github_app names the App and its install link",
        project["github_app"],
    )

    # --- installing the App, the setup page, links ------------------------------------------------
    repos = {name: check.world("add_repo", full_name=name) for name in (EVALS, SANDBOX, NO_APP)}
    installation = check.world("install", id=INSTALLATION, account=OWNER, repos=[EVALS, SANDBOX])
    check.world("add_pull", repo=EVALS, number=PR, head_sha=HEAD, branch="feature/ci")
    check.world("add_merge", repo=EVALS, merge_sha=MERGE, base_sha="ba5e" + "0" * 36, head_sha=HEAD)
    check.world("add_commit", repo=EVALS, sha=HEAD, message="Run the mock suite in CI\n\nmore text")
    check.world("add_user", login=READER, reads=[EVALS])
    covered = [{"id": repos[n]["id"], "full_name": n} for n in (EVALS, SANDBOX)]
    check.webhook(
        "installation", {"action": "created", "installation": installation, "repositories": covered}
    )

    setup = admin.get(f"/api/github/installations/{INSTALLATION}")
    check.check(setup.status_code == 200, "GET /api/github/installations/{id}", setup.text[:200])
    setup = setup.json()
    check.check(
        setup["installation"] | {"manage_url": setup["installation"]["manage_url"].removeprefix(check.fake)}
        == {
            "id": INSTALLATION,
            "account_login": OWNER,
            "account_type": "Organization",
            "target_repos": "selected",
            "suspended": False,
            "manage_url": f"/organizations/{OWNER}/settings/installations/{INSTALLATION}",
        },
        "the setup page's installation",
        setup["installation"],
    )
    check.check(
        [(r["full_name"], r["linked"], r["private"]) for r in setup["repos"]]
        == [(EVALS, False, True), (SANDBOX, False, True)],
        "the setup page lists the installation's repositories",
        setup["repos"],
    )
    check.check(
        first in [p["slug"] for p in setup["projects"]] and setup["can_create"] is True,
        "a site admin may link to the first project or create one",
        setup,
    )
    r = admin.post(
        f"/api/github/installations/{INSTALLATION}/link", json={"project": first, "repos": [EVALS]}
    )
    linked = {item["full_name"]: item for item in r.json().get("items", [])} if r.status_code == 200 else {}
    check.check(
        EVALS in linked and linked[EVALS]["app_installed"] and linked[EVALS]["active"],
        "POST /api/github/installations/{id}/link",
        r.text[:300],
    )
    r = admin.post(
        f"/api/github/installations/{INSTALLATION}/link", json={"project": first, "repos": [NO_APP]}
    )
    check.check(r.status_code == 422, "only the installation's repositories are offered", r.text[:200])
    again = admin.get(f"/api/github/installations/{INSTALLATION}").json()
    check.check(
        [(r["full_name"], (r["project"] or {}).get("slug")) for r in again["repos"]]
        == [(EVALS, first), (SANDBOX, None)],
        "the setup page shows the linked repository's project",
        again["repos"],
    )
    r = admin.post(f"/api/projects/{first}/repos", json={"full_name": NO_APP})
    no_app = next((i for i in r.json().get("items", []) if i["full_name"] == NO_APP), None)
    check.check(
        r.status_code == 201 and no_app is not None and no_app["app_installed"] is False,
        "a repository without the App links without an installation",
        r.text[:300],
    )
    r = admin.patch(f"/api/projects/{first}/repos", json={"full_name": EVALS, "ci": {"comment": True}})
    check.check(r.status_code == 200, "PATCH repo CI: turn the PR comment on", r.text[:200])

    # --- uploads from GitHub Actions ------------------------------------------------------------
    slug = cli_upload(check, "9001")
    if slug is None:
        return report(check)
    run = wait_ready(admin, slug)
    source = run.get("source") or {}
    check.check(run["status"] == "ready", "the CI run becomes ready", run.get("error"))
    check.check(
        (run["pr"], run["branch"], run["sha"], run["uploader"]) == (PR, "feature/ci", HEAD, f"{EVALS}[ci]"),
        "the CI run's PR, branch and commit come from GitHub; the repository's bot uploads it",
        (run["pr"], run["branch"], run["sha"], run["uploader"]),
    )
    check.check(
        {k: source.get(k) for k in ("via", "repository", "workflow", "run_id", "event", "pr")}
        == {
            "via": "ci",
            "repository": EVALS,
            "workflow": "cosmos",
            "run_id": "9001",
            "event": "pull_request",
            "pr": PR,
        }
        and source.get("url") == f"{check.fake}/{EVALS}/actions/runs/9001",
        "RunSummary.source of a CI run",
        source,
    )
    commits = admin.get("/api/commits", params={"pr": PR}).json()["items"]
    check.check(
        [c["message"] for c in commits if c["sha"] == HEAD] == ["Run the mock suite in CI"],
        "the App reads the commit message",
        commits,
    )
    done = wait("the completed check run", lambda: completed(check, slug))
    # The conclusion and title come from the run's health (docs/specs/06-health.md): neutral when samples have
    # notices or are dirty (or the comparison with a baseline raised a notice), else success; the title reads
    # "3 samples · clean" or "3 samples · 1 dirty".
    level = (run.get("health") or {}).get("level")
    check.check(
        bool(done)
        and done["conclusion"] in (("success", "neutral") if level == "clean" else ("neutral",))
        and done["head_sha"] == HEAD
        and done["name"] == "cosmos"
        # Details open the run, its Health panel when it is not clean, or the comparison when a rule fired
        and done["details_url"].startswith(f"{check.url}/runs/{slug}")
        and (done["details_url"] == f"{check.url}/runs/{slug}")
        == (level == "clean" and done["conclusion"] == "success")
        and done["output"]["title"].startswith("3 samples · ")
        and "`release_team`" in done["output"]["summary"]
        and "### Health flags" in done["output"]["summary"],
        "the check run is completed with the run's health and summary",
        done or check_runs_of(check, slug),
    )
    first_comments = wait("the PR comment", lambda: comments(check))
    marker = f"<!-- cosmos:run-comment:{first}:{NAME} -->"
    check.check(
        len(first_comments) == 1
        and first_comments[0]["body"].startswith(marker)
        and slug in first_comments[0]["body"],
        "one PR comment with the summary and the marker",
        first_comments,
    )

    # someone pushes to the PR: the next workflow run of the same merge commit still uploads HEAD
    check.world("add_pull", repo=EVALS, number=PR, head_sha=NEWER, branch="feature/ci")
    second = cli_upload(check, "9002")
    if second is None:
        return report(check)
    wait_ready(admin, second)
    second_check = wait("the second check run", lambda: completed(check, second))
    check.check(
        bool(second_check) and second_check["head_sha"] == HEAD,
        "a run of the PR's merge commit is checked on the head it tested, after the PR moved on",
        second_check,
    )
    edited = wait("the edited comment", lambda: [c for c in comments(check) if second in c["body"]])
    check.check(
        len(comments(check)) == 1 and bool(edited),
        "a second workflow run edits the PR comment instead of adding one",
        comments(check),
    )

    # a check run asked to run again is recomputed, without an upload
    updates = (completed(check, slug) or {}).get("updates", 0)
    check_id = (completed(check, slug) or {}).get("id")
    check.webhook("check_run", {"action": "rerequested", "check_run": {"id": check_id}})
    recomputed = wait(
        "the rerequested check", lambda: (completed(check, slug) or {}).get("updates", 0) > updates
    )
    check.check(bool(recomputed), "check_run.rerequested recomputes the check run", completed(check, slug))

    # --- refusals -------------------------------------------------------------------------------
    files = [{"path": "results.json", "sha256": hashlib.sha256(b"[]").hexdigest(), "size": 2}]

    def announce(token: str, manifest: dict[str, Any]) -> httpx.Response:
        bearer = {"Authorization": f"Bearer {token}"}
        return httpx.post(
            f"{check.url}/api/uploads",
            json={"manifest": manifest, "files": files},
            headers=bearer,
            timeout=30,
        )

    push = {"ref": "refs/heads/main", "event_name": "push", "sha": "e" * 40, "run_id": "9100"}
    for token, manifest, status, what in (
        (check.oidc_token(SANDBOX, **push), {}, 403, "a repository linked nowhere"),
        (check.oidc_token(EVALS, audience="https://other.example", **push), {}, 401, "another audience"),
        (check.oidc_token(EVALS, **push), {"sha": "d" * 40}, 422, "a manifest of another commit"),
    ):
        r = announce(token, manifest)
        check.check(r.status_code == status, f"an OIDC upload from {what} is a {status}", r.text[:200])
    r = announce(check.oidc_token(EVALS, **push), {"name": "e2e refused later"})
    created = r.json() if r.status_code == 201 else {}
    check.check(bool(created.get("upload_token")), "an OIDC upload gets an upload token", r.text[:200])
    if created:
        other = {"Authorization": f"Bearer {created['upload_token']}"}
        r = httpx.post(f"{check.url}/api/uploads/{slug}/finish", headers=other, timeout=30)
        check.check(r.status_code == 403, "an upload token continues only its own upload", r.text[:200])
        stranger = {"Authorization": f"Bearer {check.oidc_token(EVALS, **{**push, 'run_id': '9200'})}"}
        r = httpx.post(f"{check.url}/api/uploads/{created['run_slug']}/finish", headers=stranger, timeout=30)
        check.check(
            r.status_code == 403, "another workflow run's token cannot finish the upload", r.text[:200]
        )
        check.check(
            admin.delete(f"/api/runs/{created['run_slug']}").status_code == 204, "delete the refused upload"
        )

    # --- pull requests, installations, repositories ---------------------------------------------
    evals = {"id": repos[EVALS]["id"], "full_name": EVALS}
    check.webhook(
        "pull_request",
        {
            "action": "closed",
            "number": PR,
            "pull_request": {"number": PR, "merged": True},
            "repository": evals,
        },
    )
    pinned = wait("the pin on merge", lambda: admin.get(f"/api/runs/{second}").json().get("pinned"))
    check.check(bool(pinned), "merging the PR pins its latest ready CI run", pinned)
    check.check(admin.get(f"/api/runs/{slug}").json().get("pinned") is False, "only the latest run is pinned")
    check.check(admin.delete(f"/api/runs/{second}/pin").status_code == 200, "unpin it again")

    def link_state() -> tuple[bool, bool] | None:
        found = [r for r in admin.get(f"/api/projects/{first}").json()["repos"] if r["full_name"] == EVALS]
        return (found[0]["active"], found[0]["app_installed"]) if found else None

    payload = {"action": "removed", "installation": installation, "repositories_removed": [evals]}
    check.webhook("installation_repositories", payload)
    check.check(
        bool(wait("the removed repository", lambda: link_state() == (False, False))),
        "installation_repositories.removed makes the link inactive",
        link_state(),
    )
    payload = {"action": "added", "installation": installation, "repositories_added": [evals]}
    check.webhook("installation_repositories", payload)
    check.check(
        bool(wait("the added repository", lambda: link_state() == (True, True))),
        "installation_repositories.added makes it active again",
        link_state(),
    )
    for name in (f"{OWNER}/evals-renamed", EVALS):
        check.webhook(
            "repository", {"action": "renamed", "repository": {"id": evals["id"], "full_name": name}}
        )
        names = wait(
            f"the rename to {name}",
            lambda name=name: (
                name in [r["full_name"] for r in admin.get(f"/api/projects/{first}").json()["repos"]]
            ),
        )
        check.check(bool(names), f"repository.renamed renames the link to {name}")

    # --- signing in through the App -------------------------------------------------------------
    browser = check.client()
    r = browser.get("/auth/login", params={"next": f"/p/{first}"})
    location = r.headers.get("location", "")
    query = {k: v[-1] for k, v in parse_qs(urlsplit(location).query).items()}
    check.check(
        r.status_code == 302
        and location.startswith(f"{check.fake}/login/oauth/authorize?")
        and query.get("client_id") == "Iv1.testclient"
        and "scope" not in query,
        "/auth/login sends the browser to the App's user authorization, without a scope",
        location,
    )
    code = check.world("authorize", login=READER)["code"]
    r = browser.get("/auth/callback", params={"code": code, "state": query.get("state", "")})
    check.check(
        r.status_code == 302
        and r.headers.get("location") == f"/p/{first}"
        and "cosmos_session" in browser.cookies,
        "the callback signs the user in",
        f"{r.status_code} {r.text[:200]}",
    )
    me = browser.get("/api/me").json()
    roles = {p["slug"]: p["role"] for p in me.get("projects", [])}
    check.check(
        me.get("login") == READER and roles.get(first) == project["settings"]["repo_role"],
        "someone who reads a linked repository with the App installed is a member",
        me,
    )
    r = check.client().get(
        "/auth/callback", params={"code": "x", "installation_id": INSTALLATION, "setup_action": "install"}
    )
    check.check(
        r.status_code == 302
        and r.headers.get("location") == f"/github/setup?installation_id={INSTALLATION}&setup_action=install",
        "installing with user authorization lands on the setup page",
        r.headers.get("location"),
    )
    return report(check)


def report(check: Check) -> int:
    print(f"{check.passed} checks passed, {len(check.failures)} failed")
    for failure in check.failures:
        print(f"  FAIL {failure}")
    return 1 if check.failures else 0


if __name__ == "__main__":
    sys.exit(main())
