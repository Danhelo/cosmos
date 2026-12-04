"""The OAuth dance an MCP client does, against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Needs the rollback fixture in the server's first project (`smoke_stack.py` or `cosmos upload` puts it there):

    uv run python scripts/mcp_oauth_check.py --url http://localhost:8000 [--project SLUG]

`--project` names the project to use as the first one (a server set up through `/setup` has deleted its own;
`smoke_stack.py` then uses `smoke`).

Discovery from the 401 of `/mcp` (resource metadata, then authorization server metadata); two Client ID
Metadata Document ids on local addresses refused before any fetch (the SSRF guard); dynamic client
registration; `/oauth/authorize` with a dev-login session cookie, the consent API and the code exchanged with
PKCE; `initialize`, `tools/list` and tool calls with the access token (a read-only grant lists no
`post_comment` and cannot comment); refresh rotation, and a reused refresh token revoking the grant. Then a
member of another project only connects the same way: their token lists only that project and gets "not
found" from every tool asked about the first project's run and sample. Every `POST /oauth/token` must answer
within 2 s (spec 04; Claude gives the OAuth endpoints 10 s). Side effects on the stack: a few users, an OAuth
client with revoked and live grants, and a project `oauth-check-elsewhere`. Exits 1 if any check fails.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import re
import secrets
import sys
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18"}
REDIRECT = "http://127.0.0.1:47011/callback"
CLIENT_NAME = "oauth check client"
ELSEWHERE = "oauth-check-elsewhere"
READ_TOOLS = {
    "list_projects", "list_runs", "get_run", "list_samples", "get_sample", "get_messages", "get_message",
    "get_branch_tree", "get_branch_diff", "compare_samples", "list_interventions", "get_timeline", "search",
    "list_comments", "get_health", "compare_runs", "list_highlights", "get_results", "compare_cells",
    "get_judge_audit", "list_studies", "get_study", "list_claims", "get_claim", "list_tags", "list_reports",
    "get_report", "get_writeup",
}  # fmt: skip
"""The tools a `cosmos:read` grant lists (docs/SPEC.md "v2: MCP server"): every tool but the writing ones
(`post_comment`, `add_highlight`, `tag`, `untag`, `add_page`, `update_page`)."""
LOGGING_READ_TOOLS = {"compare_cells"}
"""Read tools that are not read-only: `compare_cells` logs the check it ran on the run."""
TOKEN_DEADLINE = 2.0
"""Seconds `POST /oauth/token` may take (spec 04)."""


class Check:
    def __init__(self, url: str) -> None:
        self.url = url.rstrip("/")
        self.failures: list[str] = []
        self.passed = 0
        self.token_seconds: list[float] = []
        """How long each `POST /oauth/token` took, connection included."""

    def __call__(self, ok: bool, name: str, detail: object = "") -> bool:
        if ok:
            self.passed += 1
            print(f"ok   {name}")
        else:
            self.failures.append(name)
            print(f"FAIL {name}  {str(detail)[:400]}")
        return ok

    def client(self, **kwargs: Any) -> httpx.Client:
        return httpx.Client(base_url=self.url, timeout=30, follow_redirects=False, **kwargs)

    project: str | None = None
    """The project that stands in for the server's first project (`--project`), else None."""

    def login(self, login: str, role: str, project: str | None = None) -> httpx.Client:
        session = self.client()
        if project is None and role != "admin":
            project = self.project
        params = {"login": login, "role": role} | ({"project": project} if project else {})
        r = session.get("/auth/dev-login", params=params)
        self(
            r.status_code == 302 and "cosmos_session" in session.cookies, f"dev-login {login}", r.status_code
        )
        return session

    def rpc(self, token: str, method: str, params: dict | None = None) -> httpx.Response:
        body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
        with self.client() as http:
            return http.post("/mcp", json=body, headers=MCP_HEADERS | {"Authorization": f"Bearer {token}"})

    def call(self, token: str, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """A tool call's result, or an error-shaped stand-in when the HTTP request itself failed."""
        r = self.rpc(token, "tools/call", {"name": name, "arguments": arguments})
        if r.status_code != 200:
            return {
                "isError": True,
                "content": [{"type": "text", "text": f"HTTP {r.status_code} {r.text[:300]}"}],
            }
        return r.json()["result"]

    def token(self, form: dict[str, str]) -> httpx.Response:
        with self.client() as http:
            started = time.perf_counter()
            response = http.post("/oauth/token", data=form)
            self.token_seconds.append(time.perf_counter() - started)
            return response


def text_of(result: dict[str, Any]) -> str:
    return " ".join(block.get("text", "") for block in result.get("content", []))


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def discover(check: Check, anon: httpx.Client) -> dict[str, Any]:
    """What a client learns from the 401 of /mcp: the resource and the authorization server metadata."""
    base = check.url
    r = anon.post(
        "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}, headers=MCP_HEADERS
    )
    header = r.headers.get("www-authenticate", "")
    check(r.status_code == 401, "POST /mcp without a token is 401", r.status_code)
    found = re.search(r'resource_metadata="([^"]+)"', header)
    check(
        found is not None and 'scope="cosmos:read"' in header, "WWW-Authenticate names the metadata", header
    )
    resource_url = found.group(1) if found else f"{base}/.well-known/oauth-protected-resource/mcp"
    check(
        resource_url == f"{base}/.well-known/oauth-protected-resource/mcp", "the metadata URL", resource_url
    )
    resource = anon.get(urlsplit(resource_url).path).json()
    check(resource["resource"] == f"{base}/mcp", "the resource is {URL}/mcp", resource)
    issuer = resource["authorization_servers"][0]
    meta = anon.get("/.well-known/oauth-authorization-server").json()
    check(meta["issuer"] == issuer == base, "the issuer is the server", meta)
    check(
        meta.get("client_id_metadata_document_supported") is True, "client metadata documents are advertised"
    )
    check(meta["code_challenge_methods_supported"] == ["S256"], "PKCE S256 only")
    r = check.rpc("cos_aaaaaaaa_" + "b" * 32, "tools/list")
    check(
        r.status_code == 401 and 'error="invalid_token"' in r.headers.get("www-authenticate", ""),
        "an unknown API token is invalid_token",
        r.headers.get("www-authenticate"),
    )
    return meta


def ssrf_guard(check: Check, session: httpx.Client, meta: dict[str, Any]) -> None:
    """A client metadata document on a local address is refused, and nothing is fetched from it."""
    params = {
        "response_type": "code",
        "redirect_uri": REDIRECT,
        "code_challenge": pkce()[1],
        "code_challenge_method": "S256",
    }
    path = urlsplit(meta["authorization_endpoint"]).path
    r = session.get(path, params=params | {"client_id": f"{check.url}/oauth-client.json"})
    check(
        r.status_code == 400 and r.headers.get("content-type", "").startswith("text/html"),
        "a client metadata document over http is refused",
        r.text[:300],
    )
    r = session.get(path, params=params | {"client_id": "https://127.0.0.1/oauth-client.json"})
    check(
        r.status_code == 400 and "cannot be fetched from a public address" in r.text,
        "a client on a loopback IP is refused",
        r.text[:300],
    )
    r = session.get(path, params=params | {"client_id": "https://does-not-resolve.invalid/client.json"})
    check(
        r.status_code == 400 and "cannot be fetched from a public address" in r.text,
        "a client whose host does not resolve reads the same (the answer says nothing about the network)",
        r.text[:300],
    )


def connect(check: Check, session: httpx.Client, meta: dict[str, Any], client_id: str, who: str) -> dict:
    """Authorize with the browser session, approve on the consent API, exchange the code: the tokens."""
    verifier, challenge = pkce()
    state = secrets.token_hex(8)
    r = session.get(
        urlsplit(meta["authorization_endpoint"]).path,
        params={
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": REDIRECT,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "scope": "cosmos:read offline_access",
            "state": state,
            "resource": f"{check.url}/mcp",
        },
    )
    location = r.headers.get("location", "")
    check(
        r.status_code == 302 and location.startswith("/oauth/consent?request="),
        f"{who}: authorize -> consent",
        location,
    )
    request = parse_qs(urlsplit(location).query).get("request", [""])[0]
    details = session.get("/api/oauth/consent", params={"request": request}).json()
    check(
        details.get("client", {}).get("name") == CLIENT_NAME and details.get("loopback"),
        f"{who}: consent details",
        details,
    )
    r = session.post(
        "/api/oauth/consent", json={"request": request, "approve": True}, headers={"Origin": check.url}
    )
    answer = parse_qs(urlsplit(r.json().get("redirect", "")).query)
    check(
        answer.get("state") == [state] and answer.get("iss") == [check.url], f"{who}: state and iss", answer
    )
    r = check.token(
        {
            "grant_type": "authorization_code",
            "code": answer.get("code", [""])[0],
            "redirect_uri": REDIRECT,
            "client_id": client_id,
            "code_verifier": verifier,
            "resource": f"{check.url}/mcp",
        }
    )
    check(r.status_code == 200, f"{who}: the code is exchanged with the PKCE verifier", r.text[:300])
    tokens = r.json() if r.status_code == 200 else {"access_token": "", "refresh_token": "", "scope": ""}
    check(
        tokens["access_token"].startswith("coa_") and tokens["refresh_token"].startswith("cor_"),
        f"{who}: token formats",
    )
    check(tokens["scope"] == "cosmos:read offline_access", f"{who}: the granted scope", tokens["scope"])
    return tokens


def insider(check: Check, meta: dict[str, Any], client_id: str) -> dict[str, Any]:
    """A viewer of the first project: MCP calls, then refresh rotation and reuse detection. Returns what the
    outsider asks about: the rollback run and one of its samples, and a word from its transcript."""
    session = check.login("oauth-check-insider", "viewer")
    tokens = connect(check, session, meta, client_id, "insider")
    access = tokens["access_token"]
    r = check.rpc(
        access,
        "initialize",
        {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "oauth-check", "version": "1"},
        },
    )
    init = r.json().get("result", {}) if r.status_code == 200 else {}
    check(
        init.get("protocolVersion") == "2025-11-25"
        and init.get("serverInfo", {}).get("name") == "cosmos"
        and "untrusted" in init.get("instructions", ""),
        "initialize on 2025-11-25",
        r.text[:300],
    )
    tools = check.rpc(access, "tools/list").json()["result"]["tools"]
    names = [t["name"] for t in tools]
    check(set(names) == READ_TOOLS, f"a read-only grant lists the {len(READ_TOOLS)} read tools", names)
    check(
        all(t["annotations"]["readOnlyHint"] is (t["name"] not in LOGGING_READ_TOOLS) for t in tools),
        "every listed tool is read-only, but compare_cells, which logs its check",
    )

    runs = check.call(access, "list_runs", {"limit": 50})
    items = runs.get("structuredContent", {}).get("items", [])
    check(not runs.get("isError") and len(items) >= 1, "list_runs sees the first project's runs", runs)
    roll = next((run for run in items if run.get("pr") == 21), items[0] if items else {})
    slug = roll.get("slug", "")
    run = check.call(access, "get_run", {"run": slug})
    check(
        not run.get("isError") and run["structuredContent"]["run"]["url"] == f"{check.url}/runs/{slug}",
        "get_run cites the run page",
        run,
    )
    samples = check.call(access, "list_samples", {"run": slug}).get("structuredContent", {}).get("items", [])
    check(len(samples) == 3, "list_samples of the rollback run", samples)
    sample = samples[0]["id"] if samples else 0
    messages = check.call(access, "get_messages", {"sample": sample, "limit": 5})
    listed = messages.get("structuredContent", {}).get("items", [])
    check(not messages.get("isError") and bool(listed), "get_messages", messages)
    words = (w for m in listed for w in str(m.get("content", "")).split() if re.fullmatch(r"[A-Za-z]{6,}", w))
    word = next(words, "release")
    hits = check.call(access, "search", {"q": word})
    check(
        not hits.get("isError") and bool(hits["structuredContent"]["items"]),
        f"search {word!r} finds it",
        hits,
    )
    denied = check.call(access, "post_comment", {"target_type": "run", "target_id": slug, "body": "x"})
    check(
        denied.get("isError") is True and "cosmos:comment" in text_of(denied),
        "a read-only grant cannot comment",
        denied,
    )

    refresh = {
        "grant_type": "refresh_token",
        "refresh_token": tokens["refresh_token"],
        "client_id": client_id,
    }
    r = check.token(refresh)
    rotated = r.json() if r.status_code == 200 else {}
    check(
        rotated.get("refresh_token") not in (None, tokens["refresh_token"]),
        "the refresh token rotates",
        r.text[:200],
    )
    reused = check.token(refresh)
    check(
        reused.status_code == 400 and reused.json().get("error") == "invalid_grant",
        "a used refresh token is refused",
        reused.text,
    )
    check(
        check.rpc(rotated.get("access_token", ""), "tools/list").status_code == 401,
        "and it revokes the grant",
    )
    return {"run": slug, "project": roll.get("project", ""), "sample": sample, "word": word}


def outsider(check: Check, meta: dict[str, Any], client_id: str, first: dict[str, Any]) -> None:
    """A member of another project only gets nothing of the first project through any tool."""
    admin = check.login("oauth-check-admin", "admin")
    r = admin.post(
        "/api/projects",
        json={"slug": ELSEWHERE, "name": "Elsewhere", "description": "another team"},
        headers={"Origin": check.url},
    )
    check(r.status_code in (201, 409), "a second project", r.text[:200])
    session = check.login("oauth-check-outsider", "viewer", ELSEWHERE)
    token = connect(check, session, meta, client_id, "outsider")["access_token"]
    projects = check.call(token, "list_projects", {}).get("structuredContent", {}).get("items", [])
    check(
        [p["slug"] for p in projects] == [ELSEWHERE],
        "outsider: list_projects shows only their project",
        projects,
    )
    theirs = check.call(token, "list_runs", {"limit": 50})
    check(
        not theirs.get("isError") and theirs["structuredContent"]["items"] == [], "outsider: no runs", theirs
    )
    scoped = check.call(token, "list_runs", {"project": first["project"]})
    check(
        scoped.get("isError") is True and "not found" in text_of(scoped),
        "outsider: the first project is not found",
        scoped,
    )
    slug, sample = first["run"], first["sample"]
    for name, arguments in (
        ("get_run", {"run": slug}),
        ("list_samples", {"run": slug}),
        ("get_sample", {"sample": sample}),
        ("get_messages", {"sample": sample}),
        ("get_branch_tree", {"sample": sample}),
        ("get_branch_diff", {"sample": sample}),
        ("compare_samples", {"a": str(sample), "b": str(sample)}),
        ("get_timeline", {"sample": sample}),
        ("list_interventions", {"run": slug}),
        ("search", {"q": first["word"], "run": slug}),
        ("list_comments", {"run": slug}),
        ("get_health", {"run": slug}),
        ("compare_runs", {"head": slug}),
    ):
        result = check.call(token, name, arguments)
        check(
            result.get("isError") is True
            and "not found" in text_of(result)
            and slug not in str(result.get("structuredContent")),
            f"outsider: {name} on the first project's data is not found",
            result,
        )
    found = check.call(token, "search", {"q": first["word"]})
    check(
        not found.get("isError") and found["structuredContent"]["items"] == [],
        "outsider: search finds nothing",
        found,
    )
    with check.client(headers={"Authorization": f"Bearer {token}"}) as bearer:
        check(bearer.get("/api/runs").status_code == 401, "OAuth tokens do not open the REST API")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--project", help="the project to use as the first one (default: the server's own)")
    args = parser.parse_args()
    check = Check(args.url)
    check.project = args.project
    with check.client() as anon:
        meta = discover(check, anon)
        ssrf_guard(check, check.login("oauth-check-insider", "viewer"), meta)
        r = anon.post(
            urlsplit(meta["registration_endpoint"]).path,
            json={
                "client_name": CLIENT_NAME,
                "redirect_uris": [REDIRECT],
                "token_endpoint_auth_method": "none",
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
            },
        )
        check(
            r.status_code == 201 and "client_secret" not in r.json(),
            "registration of a public client",
            r.text[:300],
        )
    client_id = r.json().get("client_id", "")
    first = insider(check, meta, client_id)
    outsider(check, meta, client_id, first)
    slowest = max(check.token_seconds, default=0.0)
    check(
        bool(check.token_seconds) and slowest < TOKEN_DEADLINE,
        f"POST /oauth/token answered within {TOKEN_DEADLINE:.0f} s "
        f"({len(check.token_seconds)} requests, the slowest in {slowest:.2f} s)",
        slowest,
    )
    print(f"{check.passed} checks passed, {len(check.failures)} failed")
    return 1 if check.failures else 0


if __name__ == "__main__":
    sys.exit(main())
