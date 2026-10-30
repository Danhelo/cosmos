"""A small, stateful fake of the parts of GitHub the cosmos GitHub App uses: no network, no real keys.

It plays github.com (the user authorization's token endpoint), api.github.com (the REST calls of the App, its
installations and its users, and the App manifest conversion) and the Actions OIDC issuer (its JWKS, and a
token endpoint like `ACTIONS_ID_TOKEN_REQUEST_URL`). Its App and OIDC keys are generated on the spot. An App
created from a manifest (`create_app`, then the conversion) is this fake's own App, so a server that stored it
signs people in through the fake.

Tests mount it on a respx router (`fake.mount(router)`). `python tests/github_fake.py --port N --state DIR`
serves it over HTTP for an end-to-end stack: point COSMOS_GITHUB_URL, COSMOS_GITHUB_API_URL and
COSMOS_OIDC_ISSUER at it; it writes the App's private key and its settings to DIR (`DIR/env`, to source),
`POST /_fake/<step>` sets up its world (`add_repo`, `add_user`, `install`, `add_pull`, `add_commit`,
`add_merge`, `authorize`, which returns the `code` GitHub would send a user's browser back with, and
`create_app` with `{manifest, owner?}`, which returns the `code` GitHub sends to the manifest's `redirect_url`
once someone creates the App), `GET /_fake/state` shows what the App did (check runs, comments, issues), and
`GET /oidc/_fake/id-token?repo=&audience=&claims=` hands out OIDC tokens like `ACTIONS_ID_TOKEN_REQUEST_URL`
(bearer `fake-request-token`). `--host` is the address it listens on (127.0.0.1) and `--url` where cosmos
reaches it (`http://127.0.0.1:PORT`), for a server in a container.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import itertools
import json
import re
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, ClassVar
from urllib.parse import parse_qs, urlsplit

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from cosmos.github_app.jwt import JwtError, decode_rs256, encode_rs256, jwk_from_public_key

APP_ID = "4242"
APP_SLUG = "cosmos-test"
CLIENT_ID = "Iv1.testclient"
CLIENT_SECRET = "fake-client-secret"
WEBHOOK_SECRET = "fake-webhook-secret"
OIDC_KID = "fake-oidc-key"

Reply = tuple[int, Any]


@lru_cache
def shared_key(name: str) -> rsa.RSAPrivateKey:
    """An RSA key generated once per process (generating one per test would be slow)."""
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def pem(key: rsa.RSAPrivateKey) -> str:
    return key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()


def sign_webhook(body: bytes, secret: str = WEBHOOK_SECRET) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class FakeGitHub:
    github_url: str = "https://github.com"
    api_url: str = "https://api.github.com"
    issuer: str = "https://token.actions.githubusercontent.com"
    audience: str = "http://testserver"
    app_key: rsa.RSAPrivateKey = field(default_factory=lambda: shared_key("app"))
    oidc_key: rsa.RSAPrivateKey = field(default_factory=lambda: shared_key("oidc"))
    user_token_ttl: int = 8 * 3600
    """Seconds an access token lives (`expires_in`); 0: tokens that do not expire (an OAuth app)."""

    users: dict[str, dict[str, Any]] = field(default_factory=dict)
    repos: dict[str, dict[str, Any]] = field(default_factory=dict)
    installations: dict[int, dict[str, Any]] = field(default_factory=dict)
    pulls: dict[tuple[str, int], dict[str, Any]] = field(default_factory=dict)
    commits: dict[tuple[str, str], str] = field(default_factory=dict)
    """Commit messages by (repo, sha)."""
    parents: dict[tuple[str, str], list[str]] = field(default_factory=dict)
    """Parent shas by (repo, sha): a pull request's merge commit has the base, then the PR's head."""
    check_runs: dict[int, dict[str, Any]] = field(default_factory=dict)
    comments: dict[int, dict[str, Any]] = field(default_factory=dict)
    issues: list[dict[str, Any]] = field(default_factory=list)
    codes: dict[str, str] = field(default_factory=dict)
    manifests: dict[str, tuple[dict[str, Any], str]] = field(default_factory=dict)
    """App manifests by the code GitHub sends back after the App is created, with the App's owner."""
    access_tokens: dict[str, tuple[str, datetime | None]] = field(default_factory=dict)
    refresh_tokens: dict[str, str] = field(default_factory=dict)
    installation_tokens: dict[str, tuple[int, datetime]] = field(default_factory=dict)
    calls: list[tuple[str, str]] = field(default_factory=list)
    minted: list[str] = field(default_factory=list)
    """Every token handed out (user, refresh, installation and OIDC tokens), to check none is logged."""
    router: Any = None
    """The respx router the fake is mounted on (tests add routes for other hosts to it)."""
    down: bool = False
    """Answer every call with 503 (GitHub not answering)."""
    refuse_refresh: bool = False
    _ids: itertools.count = field(default_factory=lambda: itertools.count(1000))

    # --- setting up the world ---------------------------------------------------------------

    @property
    def app_key_pem(self) -> str:
        return pem(self.app_key)

    def settings(self) -> dict[str, Any]:
        """Settings fields that point a cosmos server at this fake as its GitHub App."""
        return {
            "github_url": self.github_url,
            "github_api_url": self.api_url,
            "oidc_issuer": self.issuer,
            "github_app_id": APP_ID,
            "github_app_slug": APP_SLUG,
            "github_app_private_key": self.app_key_pem,
            "github_client_id": CLIENT_ID,
            "github_client_secret": CLIENT_SECRET,
            "github_webhook_secret": WEBHOOK_SECRET,
        }

    def add_user(
        self,
        login: str,
        *,
        reads: tuple[str, ...] = (),
        writes: tuple[str, ...] = (),
        user_id: int | None = None,
    ) -> None:
        """A GitHub account that can read `reads` and push to `writes` (which it can read too)."""
        known = self.users.get(login.lower(), {})
        self.users[login.lower()] = {
            "login": login,
            "id": user_id or known.get("id") or next(self._ids),
            "name": login.title(),
            "avatar_url": None,  # GitHub's are on avatars.githubusercontent.com; a browser check loads none
            "reads": {name.lower() for name in (*reads, *writes)},
            "writes": {name.lower() for name in writes},
        }

    def add_repo(
        self,
        full_name: str,
        *,
        repo_id: int | None = None,
        private: bool = True,
        default_branch: str = "main",
    ) -> dict[str, Any]:
        repo = {
            "id": repo_id or next(self._ids),
            "full_name": full_name,
            "name": full_name.split("/")[1],
            "owner": {"login": full_name.split("/")[0]},
            "private": private,
            "default_branch": default_branch,
        }
        self.repos[full_name.lower()] = repo
        return repo

    def install(
        self, installation_id: int, account: str, repos: list[str], *, org: bool = True
    ) -> dict[str, Any]:
        self.installations[installation_id] = {
            "id": installation_id,
            "account": {"login": account, "type": "Organization" if org else "User"},
            "repository_selection": "selected",
            "suspended_at": None,
            "repos": [name.lower() for name in repos],
        }
        return self.installation_json(installation_id)

    def installation_json(self, installation_id: int) -> dict[str, Any]:
        found = self.installations[installation_id]
        return {key: value for key, value in found.items() if key != "repos"} | {"app_id": int(APP_ID)}

    def add_pull(self, repo: str, number: int, head_sha: str, branch: str = "feature") -> None:
        self.pulls[(repo.lower(), number)] = {"number": number, "head": {"sha": head_sha, "ref": branch}}

    def add_merge(self, repo: str, merge_sha: str, base_sha: str, head_sha: str) -> None:
        """The merge commit GitHub makes for a pull request's workflow (`refs/pull/N/merge`)."""
        self.parents[(repo.lower(), merge_sha.lower())] = [base_sha, head_sha]

    def authorize(self, login: str) -> str:
        """The `code` GitHub would send to the callback after `login` authorizes the App."""
        code = secrets.token_hex(8)
        self.codes[code] = login.lower()
        return code

    def create_app(self, manifest: dict[str, Any], owner: str = "fake-org") -> str:
        """The `code` GitHub sends to the manifest's `redirect_url` after someone creates the App from it; the
        conversion (`POST /app-manifests/{code}/conversions`) answers it once."""
        code = secrets.token_hex(10)
        self.manifests[code] = (manifest, owner)
        return code

    def mint_user_tokens(self, login: str) -> dict[str, Any]:
        access, refresh = f"ghu_{secrets.token_hex(12)}", f"ghr_{secrets.token_hex(12)}"
        expires = _now() + timedelta(seconds=self.user_token_ttl) if self.user_token_ttl else None
        self.access_tokens[access] = (login.lower(), expires)
        self.minted += [access, refresh]
        body: dict[str, Any] = {"access_token": access, "token_type": "bearer", "scope": ""}
        if self.user_token_ttl:
            self.refresh_tokens[refresh] = login.lower()
            body |= {
                "expires_in": self.user_token_ttl,
                "refresh_token": refresh,
                "refresh_token_expires_in": 15_552_000,
            }
        return body

    def oidc_claims(self, repo: str, **overrides: Any) -> dict[str, Any]:
        found = self.repos[repo.lower()]
        now = int(time.time())
        claims = {
            "iss": self.issuer,
            "aud": self.audience,
            "iat": now,
            "nbf": now,
            "exp": now + 300,
            "repository": found["full_name"],
            "repository_id": str(found["id"]),
            "repository_owner": found["owner"]["login"],
            "run_id": "7001",
            "run_attempt": "1",
            "workflow": "cosmos",
            "actor": "octo",
            "event_name": "push",
            "ref": "refs/heads/main",
            "sha": "a" * 40,
        }
        return claims | overrides

    def oidc_token(self, repo: str, **overrides: Any) -> str:
        """A GitHub Actions OIDC token of a workflow run of `repo`, signed with the issuer's key."""
        token = encode_rs256(self.oidc_claims(repo, **overrides), pem(self.oidc_key), kid=OIDC_KID)
        self.minted.append(token)
        return token

    def jwks(self) -> dict[str, Any]:
        return {"keys": [jwk_from_public_key(self.oidc_key.public_key(), OIDC_KID)]}

    # --- what the App did -------------------------------------------------------------------

    def check_runs_of(self, repo: str) -> list[dict[str, Any]]:
        return [run for run in self.check_runs.values() if run["repo"] == repo.lower()]

    def comments_on(self, repo: str, number: int) -> list[dict[str, Any]]:
        return [c for c in self.comments.values() if c["repo"] == repo.lower() and c["issue"] == number]

    def state(self) -> dict[str, Any]:
        return {
            "check_runs": list(self.check_runs.values()),
            "comments": list(self.comments.values()),
            "issues": self.issues,
            "calls": [list(call) for call in self.calls[-200:]],
        }

    # --- authentication ---------------------------------------------------------------------

    def _bearer(self, headers: dict[str, str]) -> str:
        value = headers.get("authorization", "")
        return value.split(" ", 1)[1].strip() if " " in value else ""

    def _app_ok(self, headers: dict[str, str]) -> bool:
        try:
            claims = decode_rs256(self._bearer(headers), self.app_key.public_key())
        except JwtError:
            return False
        now = time.time()
        return (
            claims.get("iss") == APP_ID and claims.get("exp", 0) > now and claims.get("iat", now) <= now + 60
        )

    def _installation(self, headers: dict[str, str]) -> int | None:
        found = self.installation_tokens.get(self._bearer(headers))
        if found is None or found[1] <= _now():
            return None
        installation = self.installations.get(found[0])
        return found[0] if installation is not None and not installation["suspended_at"] else None

    def _user(self, headers: dict[str, str]) -> dict[str, Any] | None:
        found = self.access_tokens.get(self._bearer(headers))
        if found is None or (found[1] is not None and found[1] <= _now()):
            return None
        return self.users.get(found[0])

    def _installed_on(self, repo: str) -> int | None:
        for installation_id, installation in self.installations.items():
            if repo.lower() in installation["repos"]:
                return installation_id
        return None

    def _user_reads(self, user: dict[str, Any], repo: str) -> bool:
        """Explicit read access, as listed for the user (GET /repos also lets anyone read a public repo)."""
        return repo.lower() in user["reads"] and repo.lower() in self.repos

    def _as_user(self, user: dict[str, Any], repo: dict[str, Any]) -> dict[str, Any]:
        """The repository object as the user sees it, with their `permissions`."""
        push = repo["full_name"].lower() in user["writes"]
        return repo | {"permissions": {"admin": False, "push": push, "pull": True}}

    # --- the API ----------------------------------------------------------------------------

    def handle(self, method: str, url: str, headers: dict[str, str], body: bytes) -> Reply:
        parts = urlsplit(url)
        path, query = parts.path, {k: v[-1] for k, v in parse_qs(parts.query).items()}
        headers = {k.lower(): v for k, v in headers.items()}
        self.calls.append((method, path))
        if self.down:
            return 503, {"message": "unavailable"}
        base = f"{parts.scheme}://{parts.netloc}"
        for prefix, routes in (
            (self.github_url, self.WEB),
            (self.api_url, self.API),
            (self.issuer, self.ISSUER),
        ):
            root = urlsplit(prefix)
            if base != f"{root.scheme}://{root.netloc}" or not path.startswith(root.path):
                continue
            local = path[len(root.path.rstrip("/")) :] or "/"
            for verb, pattern, handler in routes:
                if verb == method and (match := re.fullmatch(pattern, local)):
                    return handler(self, headers, query, body, **match.groupdict())
        return 404, {"message": "Not Found"}

    def _token(self, headers: dict, query: dict, body: bytes) -> Reply:
        fields = {k: v[-1] for k, v in parse_qs(body.decode()).items()}
        if fields.get("client_id") != CLIENT_ID or fields.get("client_secret") != CLIENT_SECRET:
            return 200, {"error": "incorrect_client_credentials"}
        if fields.get("grant_type") == "refresh_token":
            login = self.refresh_tokens.pop(fields.get("refresh_token", ""), None)
            if login is None or self.refuse_refresh:
                return 200, {"error": "bad_refresh_token"}
            return 200, self.mint_user_tokens(login)
        login = self.codes.pop(fields.get("code", ""), None)
        if login is None:
            return 200, {"error": "bad_verification_code"}
        return 200, self.mint_user_tokens(login)

    def _id_token(self, headers: dict, query: dict, body: bytes) -> Reply:
        """Like ACTIONS_ID_TOKEN_REQUEST_URL: `?repo=` names the workflow's repository (fake only)."""
        repo = query.get("repo", "")
        if self._bearer(headers) != "fake-request-token" or repo.lower() not in self.repos:
            return 403, {"message": "forbidden"}
        extra = json.loads(query["claims"]) if query.get("claims") else {}
        return 200, {"value": self.oidc_token(repo, aud=query.get("audience", self.audience), **extra)}

    def _jwks(self, headers: dict, query: dict, body: bytes) -> Reply:
        return 200, self.jwks()

    def _get_user(self, headers: dict, query: dict, body: bytes) -> Reply:
        user = self._user(headers)
        if user is None:
            return 401, {"message": "Bad credentials"}
        return 200, {k: user[k] for k in ("login", "id", "name", "avatar_url")}

    def _get_repo(self, headers: dict, query: dict, body: bytes, owner: str, name: str) -> Reply:
        full = f"{owner}/{name}".lower()
        repo = self.repos.get(full)
        installation = self._installation(headers)
        if installation is not None:
            visible = repo is not None and full in self.installations[installation]["repos"]
        else:
            user = self._user(headers)
            if user is None:
                return 401, {"message": "Bad credentials"}
            # Any token reads a public repo (with `permissions.pull`); a user-to-server token sees a private
            # repo only where the user reads it and the App is installed.
            visible = repo is not None and (
                not repo["private"] or (self._user_reads(user, full) and self._installed_on(full) is not None)
            )
        if not visible:
            return 404, {"message": "Not Found"}
        if installation is not None:
            return 200, repo
        return 200, self._as_user(user, repo)

    def _repo_installation(self, headers: dict, query: dict, body: bytes, owner: str, name: str) -> Reply:
        if not self._app_ok(headers):
            return 401, {"message": "A JSON web token could not be decoded"}
        installation_id = self._installed_on(f"{owner}/{name}")
        if installation_id is None:
            return 404, {"message": "Not Found"}
        return 200, self.installation_json(installation_id)

    def _app_installations(self, headers: dict, query: dict, body: bytes) -> Reply:
        if not self._app_ok(headers):
            return 401, {"message": "A JSON web token could not be decoded"}
        return 200, [self.installation_json(i) for i in sorted(self.installations)]

    def _app_installation(self, headers: dict, query: dict, body: bytes, installation: str) -> Reply:
        if not self._app_ok(headers):
            return 401, {"message": "A JSON web token could not be decoded"}
        if int(installation) not in self.installations:
            return 404, {"message": "Not Found"}
        return 200, self.installation_json(int(installation))

    def _access_token(self, headers: dict, query: dict, body: bytes, installation: str) -> Reply:
        if not self._app_ok(headers):
            return 401, {"message": "A JSON web token could not be decoded"}
        if int(installation) not in self.installations:
            return 404, {"message": "Not Found"}
        token, expires = f"ghs_{secrets.token_hex(12)}", _now() + timedelta(hours=1)
        self.installation_tokens[token] = (int(installation), expires)
        self.minted.append(token)
        return 201, {"token": token, "expires_at": _iso(expires)}

    def _page(self, items: list[Any], query: dict) -> list[Any]:
        size, page = int(query.get("per_page", 30)), int(query.get("page", 1))
        return items[(page - 1) * size : page * size]

    def _installation_repos(self, headers: dict, query: dict, body: bytes) -> Reply:
        installation = self._installation(headers)
        if installation is None:
            return 401, {"message": "Bad credentials"}
        names = self.installations[installation]["repos"]
        repos = [self.repos[name] for name in names if name in self.repos]
        return 200, {"total_count": len(repos), "repositories": self._page(repos, query)}

    def _user_installation_repos(self, headers: dict, query: dict, body: bytes, installation: str) -> Reply:
        user = self._user(headers)
        if user is None:
            return 401, {"message": "Bad credentials"}
        found = self.installations.get(int(installation))
        repos = [
            self._as_user(user, self.repos[n])
            for n in (found or {}).get("repos", [])
            if self._user_reads(user, n)
        ]
        if found is None or not repos:
            return 404, {"message": "Not Found"}
        return 200, {"total_count": len(repos), "repositories": self._page(repos, query)}

    def _repo_call(self, headers: dict, owner: str, name: str) -> str | None:
        """The repo, when the call carries an installation token that covers it."""
        installation = self._installation(headers)
        full = f"{owner}/{name}".lower()
        if installation is None or full not in self.installations[installation]["repos"]:
            return None
        return full

    def _get_pull(self, headers: dict, query: dict, body: bytes, owner: str, name: str, number: str) -> Reply:
        full = self._repo_call(headers, owner, name)
        pull = self.pulls.get((full or "", int(number)))
        return (200, pull) if full and pull else (404, {"message": "Not Found"})

    def _get_commit(self, headers: dict, query: dict, body: bytes, owner: str, name: str, sha: str) -> Reply:
        full = self._repo_call(headers, owner, name)
        key = (full or "", sha.lower())
        if not full or (key not in self.commits and key not in self.parents):
            return 404, {"message": "Not Found"}
        parents = [{"sha": parent} for parent in self.parents.get(key, ["0" * 40])]
        return 200, {"sha": sha, "commit": {"message": self.commits.get(key, "")}, "parents": parents}

    def _commit_checks(
        self, headers: dict, query: dict, body: bytes, owner: str, name: str, sha: str
    ) -> Reply:
        full = self._repo_call(headers, owner, name)
        if full is None:
            return 404, {"message": "Not Found"}
        found = [
            {**run, "app": {"id": int(APP_ID), "slug": APP_SLUG}}
            for run in self.check_runs.values()
            if run["repo"] == full
            and str(run.get("head_sha", "")).lower() == sha.lower()
            and run.get("name") == query.get("check_name", run.get("name"))
        ]
        return 200, {"total_count": len(found), "check_runs": self._page(found, query)}

    def _create_check(self, headers: dict, query: dict, body: bytes, owner: str, name: str) -> Reply:
        full = self._repo_call(headers, owner, name)
        if full is None:
            return 403, {"message": "Resource not accessible by integration"}
        data = json.loads(body)
        check_id = next(self._ids)
        self.check_runs[check_id] = {"id": check_id, "repo": full, **data, "updates": 0}
        return 201, {"id": check_id, "head_sha": data.get("head_sha")}

    def _update_check(
        self, headers: dict, query: dict, body: bytes, owner: str, name: str, check: str
    ) -> Reply:
        full = self._repo_call(headers, owner, name)
        found = self.check_runs.get(int(check))
        if full is None or found is None or found["repo"] != full:
            return 404, {"message": "Not Found"}
        found.update(json.loads(body))
        found["updates"] += 1
        return 200, {"id": found["id"]}

    def _list_comments(
        self, headers: dict, query: dict, body: bytes, owner: str, name: str, number: str
    ) -> Reply:
        full = self._repo_call(headers, owner, name)
        if full is None:
            return 404, {"message": "Not Found"}
        return 200, self._page(self.comments_on(full, int(number)), query)

    def _add_comment(
        self, headers: dict, query: dict, body: bytes, owner: str, name: str, number: str
    ) -> Reply:
        full = self._repo_call(headers, owner, name)
        if full is None:
            return 404, {"message": "Not Found"}
        comment_id = next(self._ids)
        self.comments[comment_id] = {
            "id": comment_id,
            "repo": full,
            "issue": int(number),
            "body": json.loads(body)["body"],
            "user": {"login": f"{APP_SLUG}[bot]"},
            "performed_via_github_app": {"id": int(APP_ID)},
        }
        return 201, self.comments[comment_id]

    def _edit_comment(
        self, headers: dict, query: dict, body: bytes, owner: str, name: str, comment: str
    ) -> Reply:
        full = self._repo_call(headers, owner, name)
        found = self.comments.get(int(comment))
        if full is None or found is None or found["repo"] != full:
            return 404, {"message": "Not Found"}
        found["body"] = json.loads(body)["body"]
        return 200, found

    def _create_issue(self, headers: dict, query: dict, body: bytes, owner: str, name: str) -> Reply:
        full = self._repo_call(headers, owner, name)
        if full is None:
            return 404, {"message": "Not Found"}
        number = len(self.issues) + 1
        self.issues.append({"repo": full, "number": number, **json.loads(body)})
        return 201, {"number": number, "html_url": f"{self.github_url}/{full}/issues/{number}"}

    def _convert_manifest(self, headers: dict, query: dict, body: bytes, code: str) -> Reply:
        """The App made from a manifest: this fake's own App (its id, key and secrets) under the manifest's
        name. GitHub answers a code once."""
        found = self.manifests.pop(code, None)
        if found is None:
            return 404, {"message": "Not Found"}
        manifest, owner = found
        return 201, {
            "id": int(APP_ID),
            "slug": APP_SLUG,
            "name": manifest.get("name") or APP_SLUG,
            "owner": {"login": owner},
            "html_url": f"{self.github_url}/apps/{APP_SLUG}",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "webhook_secret": WEBHOOK_SECRET,
            "pem": self.app_key_pem,
        }

    def _state(self, headers: dict, query: dict, body: bytes) -> Reply:
        return 200, self.state()

    R: ClassVar[str] = r"(?P<owner>[^/]+)/(?P<name>[^/]+)"
    WEB: ClassVar[list[tuple[str, str, Callable[..., Reply]]]] = [
        ("POST", "/login/oauth/access_token", _token),
        ("GET", "/_fake/state", _state),
    ]
    API: ClassVar[list[tuple[str, str, Callable[..., Reply]]]] = [
        ("GET", "/user", _get_user),
        ("GET", "/app/installations", _app_installations),
        ("GET", r"/app/installations/(?P<installation>\d+)", _app_installation),
        ("POST", r"/app/installations/(?P<installation>\d+)/access_tokens", _access_token),
        ("GET", "/installation/repositories", _installation_repos),
        ("GET", r"/user/installations/(?P<installation>\d+)/repositories", _user_installation_repos),
        ("GET", rf"/repos/{R}", _get_repo),
        ("GET", rf"/repos/{R}/installation", _repo_installation),
        ("GET", rf"/repos/{R}/pulls/(?P<number>\d+)", _get_pull),
        ("GET", rf"/repos/{R}/commits/(?P<sha>[0-9a-fA-F]+)", _get_commit),
        ("GET", rf"/repos/{R}/commits/(?P<sha>[0-9a-fA-F]+)/check-runs", _commit_checks),
        ("POST", rf"/repos/{R}/check-runs", _create_check),
        ("PATCH", rf"/repos/{R}/check-runs/(?P<check>\d+)", _update_check),
        ("GET", rf"/repos/{R}/issues/(?P<number>\d+)/comments", _list_comments),
        ("POST", rf"/repos/{R}/issues/(?P<number>\d+)/comments", _add_comment),
        ("PATCH", rf"/repos/{R}/issues/comments/(?P<comment>\d+)", _edit_comment),
        ("POST", rf"/repos/{R}/issues", _create_issue),
        ("POST", r"/app-manifests/(?P<code>[^/]+)/conversions", _convert_manifest),
    ]
    ISSUER: ClassVar[list[tuple[str, str, Callable[..., Reply]]]] = [
        ("GET", "/.well-known/jwks", _jwks),
        ("GET", "/_fake/id-token", _id_token),
    ]

    # --- transports -------------------------------------------------------------------------

    def respond(self, request: httpx.Request) -> httpx.Response:
        status, data = self.handle(request.method, str(request.url), dict(request.headers), request.content)
        return httpx.Response(status, json=data)

    def mount(self, router: Any) -> None:
        """Route every call to GitHub's hosts on a respx router to this fake."""
        self.router = router
        for root in {urlsplit(u).netloc for u in (self.github_url, self.api_url, self.issuer)}:
            router.route(host=root).mock(side_effect=self.respond)


def serve(port: int, state_dir: Path, host: str = "127.0.0.1", url: str | None = None) -> None:
    base = (url or f"http://127.0.0.1:{port}").rstrip("/")
    fake = FakeGitHub(github_url=base, api_url=f"{base}/api", issuer=f"{base}/oidc")
    state_dir.mkdir(parents=True, exist_ok=True)
    (state_dir / "app-key.pem").write_text(fake.app_key_pem)
    (state_dir / "env").write_text(
        "".join(
            f"export COSMOS_{key.upper()}={value}\n"
            for key, value in fake.settings().items()
            if key != "github_app_private_key"
        )
        + f"export COSMOS_GITHUB_APP_PRIVATE_KEY_FILE={state_dir / 'app-key.pem'}\n"
    )
    control = {
        "add_repo": lambda body: fake.add_repo(body["full_name"], private=body.get("private", True)),
        "add_user": lambda body: fake.add_user(
            body["login"], reads=tuple(body.get("reads", ())), writes=tuple(body.get("writes", ()))
        ),
        "install": lambda body: fake.install(body["id"], body["account"], body["repos"]),
        "add_pull": lambda body: fake.add_pull(
            body["repo"], body["number"], body["head_sha"], body["branch"]
        ),
        "add_commit": lambda body: fake.commits.__setitem__(
            (body["repo"].lower(), body["sha"].lower()), body["message"]
        ),
        "add_merge": lambda body: fake.add_merge(
            body["repo"], body["merge_sha"], body["base_sha"], body["head_sha"]
        ),
        "authorize": lambda body: {"code": fake.authorize(body["login"])},
        "create_app": lambda body: {
            "code": fake.create_app(body["manifest"], body.get("owner") or "fake-org")
        },
    }

    class Handler(BaseHTTPRequestHandler):
        def _reply(self) -> None:
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            path = urlsplit(self.path).path
            if self.command == "POST" and path.startswith("/_fake/") and path[7:] in control:
                status, data = 200, control[path[7:]](json.loads(body or b"{}"))
            else:
                status, data = fake.handle(self.command, f"{base}{self.path}", dict(self.headers), body)
            payload = json.dumps(data, default=str).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        do_GET = do_POST = do_PATCH = _reply

        def log_message(self, format: str, *args: Any) -> None:
            pass

    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--host", default="127.0.0.1", help="the address to listen on")
    parser.add_argument("--url", help="where cosmos reaches the fake (default http://127.0.0.1:PORT)")
    args = parser.parse_args()
    serve(args.port, args.state, args.host, args.url)
