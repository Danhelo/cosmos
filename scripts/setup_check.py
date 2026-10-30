"""The first-run setup of a fresh server (docs/SPEC.md "v2: Distribution", spec 10's acceptance), through its
API as a browser would, against the fake GitHub of `tests/github_fake.py` served over HTTP:

    uv run python tests/github_fake.py --port 9100 --state /tmp/fake-github &
    # a server with no site admin and no GitHub sign-in of its own, whose COSMOS_GITHUB_URL is the fake and
    # COSMOS_GITHUB_API_URL the fake's /api (for example the compose stack, see docs/verification.md)
    uv run python scripts/setup_check.py --url http://localhost:8000 --fake http://127.0.0.1:9100 \\
        --code "$(docker compose logs web | grep -o 'setup code  [A-Z0-9-]*' | tail -1 | awk '{print $3}')"

`--code` is the setup code the server printed when it started. The script checks that a browser of the new
server is sent to `/setup` and the page loads; that a wrong code is refused and the right one grants this
browser setup authority once (a second claim of it is refused); that the App manifest flow (the manifest
POSTed to the fake, which plays GitHub creating the App and sending the browser back with a code) stores
the App, so the setup page shows it and sign-in uses its client id; and that the next sign-in through that App
makes its user the site admin, after which the server is set up and no code is accepted. The fake's App is the
one the conversion hands over, so it signs people in. Exits 1 if any check fails.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

FOUNDER = "founder"
OWNER = "e2e-org"


class Check:
    def __init__(self, url: str, fake: str) -> None:
        self.url, self.fake = url.rstrip("/"), fake.rstrip("/")
        self.passed = 0
        self.failures: list[str] = []

    def __call__(self, ok: bool, name: str, detail: object = "") -> bool:
        if ok:
            self.passed += 1
            print(f"ok   {name}")
        else:
            self.failures.append(name)
            print(f"FAIL {name}  {str(detail)[:400]}")
        return ok

    def browser(self) -> httpx.Client:
        """A browser: keeps its cookies and sends the Origin header the server checks on cookie writes."""
        return httpx.Client(
            base_url=self.url, timeout=30, follow_redirects=False, headers={"Origin": self.url}
        )

    def world(self, step: str, **body: Any) -> Any:
        r = httpx.post(f"{self.fake}/_fake/{step}", json=body, timeout=10)
        r.raise_for_status()
        return r.json()


def query_of(location: str) -> dict[str, str]:
    return {key: values[-1] for key, values in parse_qs(urlsplit(location).query).items()}


def run(check: Check, code: str) -> None:
    with check.browser() as browser, check.browser() as other:
        state = browser.get("/api/setup").json()
        check(
            state.get("open") is True and state.get("can_setup") is False and state.get("user") is None,
            "a new server is open for setup",
            state,
        )
        r = browser.get("/auth/login", headers={"Accept": "text/html"})
        check(
            r.status_code == 302 and r.headers.get("location") == "/setup", "a browser is sent to /setup", r
        )
        r = browser.get("/setup", headers={"Accept": "text/html"})
        check(
            r.status_code == 200 and '<div id="root">' in r.text, "/setup serves the web app", r.status_code
        )

        r = browser.post("/api/setup/claim", json={"code": "AAAA-BBBB-CCCC-DDDD"})
        check(r.status_code == 403, "a wrong code is refused", r.status_code)
        r = browser.post("/api/setup/claim", json={"code": code})
        granted = (
            r.status_code == 200 and r.json().get("can_setup") is True and "cosmos_setup" in browser.cookies
        )
        check(granted, "the code grants this browser setup authority", r.text[:300])
        r = other.post("/api/setup/claim", json={"code": code})
        check(r.status_code == 403, "the code works once", r.status_code)
        if not granted:
            return

        r = browser.post("/api/setup/github-app", json={"owner": OWNER})
        started = r.json() if r.status_code == 200 else {}
        action = started.get("action", "")
        check(
            action.startswith(f"{check.fake}/organizations/{OWNER}/settings/apps/new?state="),
            "the manifest form goes to the GitHub the server is configured with",
            r.text[:300],
        )
        manifest = json.loads(started.get("manifest") or "{}")
        redirect = manifest.get("redirect_url", "")
        check(
            redirect == f"{check.url}/api/setup/github-app/callback", "the manifest's redirect URL", redirect
        )
        # GitHub: someone creates the App from the manifest, and the browser comes back with a code
        created = check.world("create_app", manifest=manifest, owner=OWNER)["code"]
        r = browser.get(urlsplit(redirect).path, params={"code": created, "state": query_of(action)["state"]})
        check(r.headers.get("location") == "/setup?github_app=created", "the App is created", r.headers)
        state = browser.get("/api/setup").json()
        app = state.get("github_app") or {}
        check(
            app.get("source") == "setup" and app.get("owner") == OWNER and bool(app.get("app_id")),
            "the setup stored the App",
            app,
        )
        check(
            state.get("sign_in", {}).get("github") is True,
            "sign-in through GitHub is on",
            state.get("sign_in"),
        )

        check.world("add_user", login=FOUNDER)
        r = browser.get("/auth/login", params={"next": "/"})
        authorize = query_of(r.headers.get("location", ""))
        check(
            r.status_code == 302
            and r.headers["location"].startswith(f"{check.fake}/login/oauth/authorize?")
            and bool(authorize.get("client_id")),
            "sign-in goes to the stored App's user authorization",
            r.headers,
        )
        signed = check.world("authorize", login=FOUNDER)["code"]
        r = browser.get("/auth/callback", params={"code": signed, "state": authorize.get("state", "")})
        check(
            r.status_code == 302 and r.headers.get("location") == "/setup", "the sign-in lands on /setup", r
        )
        state = browser.get("/api/setup").json()
        check(
            state.get("open") is False and state.get("user") == {"login": FOUNDER, "site_admin": True},
            "the grant made the user who signed in the site admin",
            state.get("user"),
        )
        r = other.post("/api/setup/claim", json={"code": code})
        check(r.status_code == 409, "the server is set up: nothing is left to claim", r.status_code)
        me = browser.get("/api/me")
        check(me.status_code == 200 and me.json().get("site_role") == "site_admin", "/api/me", me.status_code)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--fake", required=True, help="the fake GitHub, as the server reaches it")
    parser.add_argument("--code", required=True, help="the setup code the server printed")
    args = parser.parse_args()
    check = Check(args.url, args.fake)
    run(check, args.code)
    print(f"{check.passed} checks passed, {len(check.failures)} failed")
    return 1 if check.failures else 0


if __name__ == "__main__":
    sys.exit(main())
