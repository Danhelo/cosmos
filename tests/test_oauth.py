"""cosmos as an OAuth 2.1 authorization server for /mcp (docs/specs/04-mcp-server.md): the metadata documents,
the authorization code flow with PKCE for a Client ID Metadata Document client (its document served by a test
app) and a registered (DCR) one, redirect URI matching, codes, resources, refresh rotation and reuse detection,
revocation, the SSRF guard of the metadata fetcher, connected apps and /llms.txt.
"""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
import socket
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpcore
import httpx
import pytest
from conftest import dev_login
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos import oauth
from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.models import OAuthClient, OAuthGrant, OAuthToken
from cosmos.ratelimit import RateLimiter

CIMD_URL = "https://app.example/oauth/client.json"
PUBLIC_IP = "93.184.216.34"
MCP_URL = "http://testserver/mcp"
TOOLS_LIST = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return verifier, challenge


@dataclass
class MetadataApp:
    """The test app that serves client metadata documents (an httpx transport), and what it was asked."""

    documents: dict[str, Any] = field(default_factory=dict)
    headers: dict[str, dict[str, str]] = field(default_factory=dict)
    requests: list[str] = field(default_factory=list)

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.requests.append(url)
        if url not in self.documents:
            return httpx.Response(404)
        document = self.documents[url]
        if isinstance(document, httpx.Response):
            return document
        return httpx.Response(200, json=document, headers=self.headers.get(url, {}))


def cimd_document(**extra: Any) -> dict[str, Any]:
    return {
        "client_id": CIMD_URL,
        "client_name": "Claude Code",
        "client_uri": "https://app.example",
        "logo_uri": "https://app.example/logo.png",
        "redirect_uris": ["http://localhost/callback", "http://127.0.0.1/callback"],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        **extra,
    }


@dataclass
class Flow:
    app: FastAPI
    settings: Settings
    browser: TestClient  # signed in as "alice"
    anon: TestClient
    metadata: MetadataApp
    db: Session

    def authorize(self, client: TestClient | None = None, **params: str) -> httpx.Response:
        return (client or self.browser).get("/oauth/authorize", params=params, follow_redirects=False)

    def approve(self, client_id: str, redirect_uri: str, challenge: str, approve: bool = True, **extra: str):
        """Authorize, open the consent page, answer; returns (consent details, the redirect's query)."""
        params = {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "st4te",
            **extra,
        }
        response = self.authorize(**params)
        assert response.status_code == 302, response.text
        location = urlsplit(response.headers["location"])
        assert location.path == "/oauth/consent"
        request = parse_qs(location.query)["request"][0]
        details = self.browser.get("/api/oauth/consent", params={"request": request})
        assert details.status_code == 200, details.text
        answer = self.browser.post("/api/oauth/consent", json={"request": request, "approve": approve})
        assert answer.status_code == 200, answer.text
        redirect = answer.json()["redirect"]
        assert redirect.split("?")[0] == redirect_uri
        return details.json(), {k: v[0] for k, v in parse_qs(urlsplit(redirect).query).items()}

    def token(self, client: TestClient | None = None, auth: Any = None, **form: str) -> httpx.Response:
        return (client or self.anon).post("/oauth/token", data=form, auth=auth)

    def mcp(self, token: str) -> httpx.Response:
        return self.anon.post(
            "/mcp",
            json=TOOLS_LIST,
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"},
        )


@pytest.fixture
def flow(settings: Settings, make_app: Callable[..., FastAPI], db: Session) -> Iterator[Flow]:
    app = make_app()
    metadata = MetadataApp()
    app.state.oauth_fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(metadata.handle), resolve=lambda host: [PUBLIC_IP]
    )
    browser, anon = TestClient(app), TestClient(app)
    dev_login(browser, "alice", "viewer")
    try:
        yield Flow(app, settings, browser, anon, metadata, db)
    finally:
        browser.close()
        anon.close()


# --- metadata -------------------------------------------------------------------------------


def test_metadata_documents(client: TestClient):
    for path in ("/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"):
        body = client.get(path).json()
        assert body == {
            "resource": MCP_URL,
            "authorization_servers": ["http://testserver"],
            "scopes_supported": ["cosmos:read", "cosmos:comment", "offline_access"],
            "bearer_methods_supported": ["header"],
            "resource_name": "cosmos",
            "resource_documentation": "http://testserver/llms.txt",
        }
    server = client.get("/.well-known/oauth-authorization-server")
    assert server.headers["access-control-allow-origin"] == "*"
    body = server.json()
    assert body["issuer"] == "http://testserver"
    assert body["authorization_endpoint"] == "http://testserver/oauth/authorize"
    assert body["token_endpoint"] == "http://testserver/oauth/token"
    assert body["registration_endpoint"] == "http://testserver/oauth/register"
    assert body["revocation_endpoint"] == "http://testserver/oauth/revoke"
    assert body["code_challenge_methods_supported"] == ["S256"]
    assert body["grant_types_supported"] == ["authorization_code", "refresh_token"]
    assert body["token_endpoint_auth_methods_supported"] == [
        "none",
        "client_secret_post",
        "client_secret_basic",
    ]
    assert body["client_id_metadata_document_supported"] is True
    assert body["authorization_response_iss_parameter_supported"] is True
    assert body["scopes_supported"] == ["cosmos:read", "cosmos:comment", "offline_access"]
    assert client.get("/.well-known/openid-configuration").json() == body
    assert client.get("/.well-known/nothing-here").status_code == 404


def test_dcr_off_hides_registration(settings: Settings, make_app: Callable[..., FastAPI]):
    client = TestClient(make_app(settings.model_copy(update={"oauth_dcr": False})))
    assert "registration_endpoint" not in client.get("/.well-known/oauth-authorization-server").json()
    response = client.post("/oauth/register", json={"redirect_uris": ["https://x.example/cb"]})
    assert response.status_code == 404


# --- the authorization code flow ------------------------------------------------------------


def test_cimd_client_full_flow(flow: Flow):
    flow.metadata.documents[CIMD_URL] = cimd_document()
    flow.metadata.headers[CIMD_URL] = {"Cache-Control": "max-age=600"}
    verifier, challenge = pkce()
    redirect = "http://127.0.0.1:53124/callback"  # a random port: loopback ports are ignored
    details, answer = flow.approve(
        CIMD_URL,
        redirect,
        challenge,
        scope="cosmos:read cosmos:comment offline_access openid",
        resource=MCP_URL,
    )
    assert details["client"] == {
        "name": "Claude Code",
        "client_id": CIMD_URL,
        "kind": "cimd",
        "logo_uri": "https://app.example/logo.png",
        "client_uri": "https://app.example",
        "host": "app.example",
    }
    assert details["redirect_host"] == "127.0.0.1:53124"
    assert details["loopback"] is True and details["loopback_only"] is True
    assert [s["name"] for s in details["scopes"]] == ["cosmos:read", "cosmos:comment", "offline_access"]
    assert [p["slug"] for p in details["projects"]] == ["default"]
    assert answer["state"] == "st4te" and answer["iss"] == "http://testserver"

    tokens = flow.token(
        grant_type="authorization_code",
        code=answer["code"],
        redirect_uri=redirect,
        client_id=CIMD_URL,
        code_verifier=verifier,
        resource=MCP_URL,
    )
    assert tokens.status_code == 200, tokens.text
    assert tokens.headers["cache-control"] == "no-store"
    body = tokens.json()
    assert body["token_type"] == "Bearer" and body["expires_in"] == 3600
    assert body["scope"] == "cosmos:read cosmos:comment offline_access" and body["iss"] == "http://testserver"
    assert body["access_token"].startswith("coa_") and len(body["access_token"]) == 44
    assert body["refresh_token"].startswith("cor_") and len(body["refresh_token"]) == 44
    stored = flow.db.scalars(select(OAuthToken.token_hash)).all()
    assert body["access_token"] not in stored and oauth.hash_token(body["access_token"]) in stored

    listed = flow.mcp(body["access_token"])
    assert listed.status_code == 200, listed.text
    assert "post_comment" in {t["name"] for t in listed.json()["result"]["tools"]}
    # the document was fetched once and is cached (max-age=600)
    flow.approve(CIMD_URL, "http://localhost:4000/callback", pkce()[1])
    assert flow.metadata.requests == [CIMD_URL]

    grants = flow.browser.get("/api/oauth/grants").json()["items"]
    assert len(grants) == 1
    assert grants[0]["client"]["name"] == "Claude Code"
    assert grants[0]["redirect_hosts"] == ["127.0.0.1", "localhost"]
    assert grants[0]["scopes"] == ["cosmos:read", "cosmos:comment", "offline_access"]


def test_dcr_client_full_flow_with_a_secret(flow: Flow):
    registered = flow.anon.post(
        "/oauth/register",
        json={
            "client_name": "VS Code",
            "redirect_uris": ["https://vscode.dev/redirect", "http://127.0.0.1:33418/"],
            "grant_types": ["authorization_code", "refresh_token"],
            "token_endpoint_auth_method": "client_secret_post",
            "application_type": "web",
        },
    )
    assert registered.status_code == 201, registered.text
    client = registered.json()
    assert client["client_id"].startswith("dcr_") and client["client_secret"]
    assert client["client_secret_expires_at"] == 0 and client["client_name"] == "VS Code"
    row = flow.db.scalar(select(OAuthClient).where(OAuthClient.client_id == client["client_id"]))
    assert row is not None and row.secret_hash != client["client_secret"]
    assert "client_secret" not in row.client_metadata

    verifier, challenge = pkce()
    details, answer = flow.approve(client["client_id"], "https://vscode.dev/redirect", challenge)
    assert details["client"]["kind"] == "dcr" and details["client"]["host"] is None
    assert details["redirect_host"] == "vscode.dev" and details["loopback_only"] is False
    assert [s["name"] for s in details["scopes"]] == ["cosmos:read", "offline_access"]  # the default
    form = {
        "grant_type": "authorization_code",
        "code": answer["code"],
        "redirect_uri": "https://vscode.dev/redirect",
        "client_id": client["client_id"],
        "code_verifier": verifier,
    }
    no_secret = flow.token(**form)
    assert no_secret.status_code == 401 and no_secret.json()["error"] == "invalid_client"
    tokens = flow.token(**form, client_secret=client["client_secret"])
    assert tokens.status_code == 200, tokens.text
    assert "post_comment" not in {
        t["name"] for t in flow.mcp(tokens.json()["access_token"]).json()["result"]["tools"]
    }
    # the same secret by HTTP Basic, for the refresh
    refreshed = flow.token(
        auth=(client["client_id"], client["client_secret"]),
        grant_type="refresh_token",
        refresh_token=tokens.json()["refresh_token"],
    )
    assert refreshed.status_code == 200, refreshed.text


def test_public_dcr_client_and_registration_rules(flow: Flow):
    def register(**body: Any) -> httpx.Response:
        return flow.anon.post("/oauth/register", json=body)

    public = register(
        client_name="Cursor", redirect_uris=["cursor://anysphere.cursor-mcp/oauth/callback"],
        token_endpoint_auth_method="none", application_type="native",
    )  # fmt: skip
    assert public.status_code == 201 and "client_secret" not in public.json()
    inferred = register(redirect_uris=["http://127.0.0.1/cb"], token_endpoint_auth_method="none")
    assert inferred.status_code == 201 and inferred.json()["application_type"] == "native"
    malformed = flow.anon.post("/oauth/register", content=b"{nope")
    assert malformed.status_code == 400 and malformed.json()["error"] == "invalid_client_metadata"
    for body, error in (
        ({"redirect_uris": ["javascript:alert(1)"], "application_type": "native"}, "invalid_redirect_uri"),
        ({"redirect_uris": ["http://evil.example/cb"]}, "invalid_redirect_uri"),
        ({"redirect_uris": ["https://ok.example/cb#frag"]}, "invalid_redirect_uri"),
        ({"redirect_uris": ["myapp://cb"], "application_type": "web"}, "invalid_redirect_uri"),
        ({"redirect_uris": []}, "invalid_redirect_uri"),
        ({"redirect_uris": ["https://ok.example/cb"], "application_type": "tv"}, "invalid_client_metadata"),
        (
            {"redirect_uris": ["https://ok.example/cb"], "grant_types": ["password"]},
            "invalid_client_metadata",
        ),
    ):
        response = register(**body)
        assert response.status_code == 400 and response.json()["error"] == error, body


MISLEADING_REDIRECTS = (
    # Python's urlsplit reads the host after the "@", a browser the one before the backslash
    "https://evil.example\\@claude.ai/api/mcp/auth_callback",
    "http://evil.example\\@localhost/cb",
    "https:/\\evil.example/cb",
    "https://claude.ai\\evil.example/cb",
    # user info, escapes, spaces, control and non-ASCII characters, bad ports
    "https://user@claude.ai/cb",
    "http://evil.example@localhost/cb",
    "https://evil.example%2F@claude.ai/cb",
    "https://claude.ai%2eevil.example/cb",
    "https://claude.ai /cb",
    "https://claude.ai/c\tb",
    "https://claude.ai/cb\x00",
    "https://cläude.ai/cb",
    "http://localhost:99999/cb",
    "http://localhost:0/cb",
)


def test_redirect_uris_must_name_the_host_a_browser_goes_to(flow: Flow):
    flow.app.state.registration_limiter = RateLimiter(0, 3600)
    for uri in MISLEADING_REDIRECTS:
        assert oauth.redirect_problem(uri, "native") is not None, uri
        response = flow.anon.post(
            "/oauth/register", json={"redirect_uris": [uri], "token_endpoint_auth_method": "none"}
        )
        assert response.status_code == 400 and response.json()["error"] == "invalid_redirect_uri", uri
    flow.metadata.documents[CIMD_URL] = cimd_document(redirect_uris=["https://evil.example\\@claude.ai/cb"])
    refused = flow.authorize(
        response_type="code", client_id=CIMD_URL, code_challenge=pkce()[1], code_challenge_method="S256"
    )
    assert refused.status_code == 400 and "plain host name" in refused.text
    # a request may not dress up a loopback redirect either: a legitimate client's loopback URI matches any
    # port, but not another host hidden behind it
    client_id = register_public(flow, ["http://localhost/cb", "http://[::1]/cb"])
    for given in ("http://evil.example\\@localhost:1234/cb", "http://evil.example@localhost/cb"):
        assert not oauth.redirect_matches(["http://localhost/cb"], given)
        response = flow.authorize(
            response_type="code",
            client_id=client_id,
            redirect_uri=given,
            code_challenge=pkce()[1],
            code_challenge_method="S256",
        )
        assert response.status_code == 400 and "location" not in response.headers, given
    assert oauth.redirect_matches(["http://[::1]/cb"], "http://[::1]:4100/cb")
    for fine in ("https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com:443/connector_platform"):
        assert oauth.redirect_problem(fine, "web") is None


def test_registration_size_and_fields(flow: Flow):
    huge = flow.anon.post(
        "/oauth/register",
        json={"redirect_uris": ["https://ok.example/cb"], "junk": "x" * 3_000_000},
    )
    assert huge.status_code == 413 and huge.json()["error"] == "invalid_client_metadata"
    chunked = flow.anon.post(
        "/oauth/register",
        content=(b" " * 1024 for _ in range(20)),
        headers={"Content-Type": "application/json"},
    )
    assert chunked.status_code == 413
    assert flow.db.scalar(select(OAuthClient)) is None
    registered = flow.anon.post(
        "/oauth/register",
        json={
            "redirect_uris": ["https://ok.example/cb"],
            "token_endpoint_auth_method": "none",
            "client_name": "Notes",
            "client_uri": "https://ok.example",
            "software_id": "notes-app",
            "junk": {"nested": ["anything"]},
        },
    )
    assert registered.status_code == 201, registered.text
    body = registered.json()
    assert "junk" not in body and body["software_id"] == "notes-app"
    row = flow.db.scalar(select(OAuthClient).where(OAuthClient.client_id == body["client_id"]))
    assert row is not None and set(row.client_metadata) == {
        "client_name",
        "client_uri",
        "software_id",
        "redirect_uris",
        "application_type",
        "token_endpoint_auth_method",
        "grant_types",
        "response_types",
    }


def test_registration_is_rate_limited_per_address(flow: Flow):
    body = {"redirect_uris": ["https://ok.example/cb"], "token_endpoint_auth_method": "none"}
    answers = [flow.anon.post("/oauth/register", json=body).status_code for _ in range(11)]
    assert answers[:10] == [201] * 10 and answers[10] == 429


def register_public(flow: Flow, redirect_uris: list[str]) -> str:
    response = flow.anon.post(
        "/oauth/register", json={"redirect_uris": redirect_uris, "token_endpoint_auth_method": "none"}
    )
    assert response.status_code == 201, response.text
    return response.json()["client_id"]


def test_authorize_without_a_session_goes_to_login_first(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    params = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": "https://app.example/cb",
        "code_challenge": pkce()[1],
        "code_challenge_method": "S256",
    }
    response = flow.authorize(flow.anon, **params)
    assert response.status_code == 302
    location = urlsplit(response.headers["location"])
    assert location.path == "/auth/login"
    back = parse_qs(location.query)["next"][0]
    assert back.startswith("/oauth/authorize?") and client_id in back
    # a bearer token does not count as a session
    assert flow.anon.get("/api/oauth/consent", params={"request": "x"}).status_code == 401


def test_authorize_errors(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb", "http://localhost/cb"])
    good = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": "https://app.example/cb",
        "code_challenge": pkce()[1],
        "code_challenge_method": "S256",
        "state": "s",
    }

    def shown(response: httpx.Response, what: Any) -> None:
        assert response.status_code == 400 and response.headers["content-type"].startswith("text/html"), what
        assert "location" not in response.headers, what

    # unknown client or unregistered redirect: shown, never redirected
    for bad in (
        {"client_id": "dcr_unknown"},
        {"redirect_uri": "https://evil.example/cb"},
        {"redirect_uri": "https://app.example/cb/other"},
        {"redirect_uri": "http://localhost/other"},
        {"redirect_uri": None},  # several are registered: it must be named
    ):
        shown(flow.authorize(**{k: v for k, v in {**good, **bad}.items() if v is not None}), bad)
    errors = (
        ({"code_challenge_method": "plain"}, "invalid_request"),
        ({"code_challenge": None}, "invalid_request"),
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
    )
    # the rest is shown too while the user has not approved the app: cosmos sends nobody to an app (perhaps
    # one an attacker registered) they never approved, and a browser without a session only to the login
    for bad, _error in errors:
        params = {k: v for k, v in {**good, **bad}.items() if v is not None}
        shown(flow.authorize(**params), bad)
        anonymous = flow.authorize(flow.anon, **params)
        assert anonymous.status_code == 302 and anonymous.headers["location"].startswith("/auth/login?")
    # once it is connected, they go back to it, with state and iss
    code, verifier = approved_code(flow, client_id)
    connected = flow.token(
        grant_type="authorization_code",
        code=code,
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    )
    assert connected.status_code == 200
    for bad, error in errors:
        response = flow.authorize(**{k: v for k, v in {**good, **bad}.items() if v is not None})
        assert response.status_code == 302, bad
        answer = parse_qs(urlsplit(response.headers["location"]).query)
        assert urlsplit(response.headers["location"]).netloc == "app.example"
        assert (
            answer["error"] == [error] and answer["state"] == ["s"] and answer["iss"] == ["http://testserver"]
        )
    # the loopback port is ignored, the path is not
    assert flow.authorize(**{**good, "redirect_uri": "http://localhost:61234/cb"}).status_code == 302
    # revoked, it is a stranger again
    grant = flow.browser.get("/api/oauth/grants").json()["items"][0]
    assert flow.browser.delete(f"/api/oauth/grants/{grant['id']}").status_code == 204
    shown(flow.authorize(**{**good, "response_type": "token"}), "revoked")


def test_denied_consent_and_someone_elses_request(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    _details, answer = flow.approve(client_id, "https://app.example/cb", pkce()[1], approve=False)
    assert answer["error"] == "access_denied" and "code" not in answer

    params = {
        "response_type": "code",
        "client_id": client_id,
        "code_challenge": pkce()[1],
        "code_challenge_method": "S256",
    }
    request = parse_qs(urlsplit(flow.authorize(**params).headers["location"]).query)["request"][0]
    bob = TestClient(flow.app)
    dev_login(bob, "bob", "viewer")
    assert bob.get("/api/oauth/consent", params={"request": request}).status_code == 403
    assert bob.post("/api/oauth/consent", json={"request": request, "approve": True}).status_code == 403
    tampered = request[:-2] + ("aa" if not request.endswith("aa") else "bb")
    assert flow.browser.get("/api/oauth/consent", params={"request": tampered}).status_code == 400


def approved_code(flow: Flow, client_id: str, redirect: str = "https://app.example/cb") -> tuple[str, str]:
    verifier, challenge = pkce()
    _details, answer = flow.approve(client_id, redirect, challenge)
    return answer["code"], verifier


def test_code_exchange_errors(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    other_id = register_public(flow, ["https://app.example/cb"])
    code, verifier = approved_code(flow, client_id)
    base = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": "https://app.example/cb",
        "client_id": client_id,
        "code_verifier": verifier,
    }
    for bad, error in (
        ({"code_verifier": None}, "invalid_grant"),
        ({"code_verifier": pkce()[0]}, "invalid_grant"),
        ({"redirect_uri": "https://app.example/other"}, "invalid_grant"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
        ({"client_id": other_id}, "invalid_grant"),
        ({"code": "nope"}, "invalid_grant"),
        ({"grant_type": "password"}, "unsupported_grant_type"),
        ({"client_id": "dcr_unknown"}, "invalid_client"),
    ):
        form = {k: v for k, v in {**base, **bad}.items() if v is not None}
        response = flow.token(**form)
        assert response.status_code in (400, 401) and response.json()["error"] == error, bad
    first = flow.token(**base)
    assert first.status_code == 200, first.text
    access = first.json()["access_token"]
    assert flow.mcp(access).status_code == 200
    # a code used twice revokes what it gave
    again = flow.token(**base)
    assert again.status_code == 400 and again.json()["error"] == "invalid_grant"
    assert flow.mcp(access).status_code == 401


def test_token_endpoint_takes_forms_only(flow: Flow):
    response = flow.anon.post("/oauth/token", json={"grant_type": "authorization_code"})
    assert response.status_code == 415 and response.json()["error"] == "invalid_request"
    duplicated = flow.anon.post(
        "/oauth/token",
        content=b"grant_type=refresh_token&grant_type=authorization_code",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert duplicated.status_code == 400 and "more than once" in duplicated.json()["error_description"]


TOKEN_DEADLINE = 2.0
"""Spec 04: the token endpoint answers within 2 s (Claude gives the OAuth endpoints 10 s)."""


def test_token_endpoint_answers_within_two_seconds_and_fetches_nothing(flow: Flow):
    """The token endpoint reads only the database: it never fetches a client's metadata document, not even
    when the cached copy has expired or the client is unknown (a fetch may take its whole 5 s), so code
    exchanges, refreshes and refusals all answer within the 2 s of spec 04."""
    flow.metadata.documents[CIMD_URL] = cimd_document()  # no cache headers: stale at once
    redirect = "http://127.0.0.1:53124/callback"
    verifier, challenge = pkce()
    _details, answer = flow.approve(CIMD_URL, redirect, challenge, resource=MCP_URL)
    fetched = list(flow.metadata.requests)

    def slow(request: httpx.Request) -> httpx.Response:  # the client's host now takes 3 s to answer
        time.sleep(3)
        return flow.metadata.handle(request)

    flow.app.state.oauth_fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(slow), resolve=lambda host: [PUBLIC_IP]
    )

    def timed(**form: str) -> httpx.Response:
        started = time.perf_counter()
        response = flow.token(**form)
        elapsed = time.perf_counter() - started
        assert elapsed < TOKEN_DEADLINE, f"{form['grant_type']} answered in {elapsed:.2f} s"
        return response

    exchange = {
        "grant_type": "authorization_code",
        "code": answer["code"],
        "redirect_uri": redirect,
        "client_id": CIMD_URL,
        "code_verifier": verifier,
        "resource": MCP_URL,
    }
    tokens = timed(**exchange)
    assert tokens.status_code == 200, tokens.text
    refresh = tokens.json()["refresh_token"]
    refreshed = timed(grant_type="refresh_token", refresh_token=refresh, client_id=CIMD_URL)
    assert refreshed.status_code == 200, refreshed.text
    assert timed(**exchange).json()["error"] == "invalid_grant"  # the code again
    unknown = timed(
        grant_type="refresh_token", refresh_token=refresh, client_id="https://other.example/c.json"
    )
    assert unknown.status_code == 401 and unknown.json()["error"] == "invalid_client"
    assert flow.metadata.requests == fetched  # nothing was fetched


def test_refresh_rotation_and_reuse_detection(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    code, verifier = approved_code(flow, client_id)
    first = flow.token(
        grant_type="authorization_code",
        code=code,
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    ).json()
    second = flow.token(grant_type="refresh_token", refresh_token=first["refresh_token"], client_id=client_id)
    assert second.status_code == 200, second.text
    second = second.json()
    assert second["refresh_token"] != first["refresh_token"]
    assert flow.mcp(first["access_token"]).status_code == 200  # until it expires
    assert flow.mcp(second["access_token"]).status_code == 200
    narrower = flow.token(
        grant_type="refresh_token", refresh_token=second["refresh_token"], client_id=client_id,
        scope="cosmos:read cosmos:comment",
    )  # fmt: skip
    assert narrower.json()["error"] == "invalid_scope"
    # the first refresh token again: someone else has it, so the whole grant ends
    reused = flow.token(grant_type="refresh_token", refresh_token=first["refresh_token"], client_id=client_id)
    assert reused.status_code == 400 and reused.json()["error"] == "invalid_grant"
    assert flow.mcp(second["access_token"]).status_code == 401
    latest = flow.token(
        grant_type="refresh_token", refresh_token=second["refresh_token"], client_id=client_id
    )
    assert latest.json()["error"] == "invalid_grant"
    grant = flow.db.scalar(select(OAuthGrant))
    assert grant is not None and grant.revoked_at is not None
    assert flow.browser.get("/api/oauth/grants").json()["items"] == []


def test_refresh_checks_the_resource_and_narrows_the_scope(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    verifier, challenge = pkce()
    full = "cosmos:read cosmos:comment offline_access"
    _details, answer = flow.approve(client_id, "https://app.example/cb", challenge, scope=full)
    tokens = flow.token(
        grant_type="authorization_code",
        code=answer["code"],
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    ).json()

    def refresh(**form: str) -> httpx.Response:
        return flow.token(
            grant_type="refresh_token", refresh_token=tokens["refresh_token"], client_id=client_id, **form
        )

    def tools(access: str) -> set[str]:
        return {t["name"] for t in flow.mcp(access).json()["result"]["tools"]}

    other = refresh(resource="https://evil.example/mcp")
    assert other.status_code == 400 and other.json()["error"] == "invalid_target"
    # a refused refresh does not use the refresh token up
    narrowed = refresh(resource=MCP_URL, scope="cosmos:read")
    assert narrowed.status_code == 200, narrowed.text
    tokens = narrowed.json()
    assert tokens["scope"] == "cosmos:read" and tokens["refresh_token"]
    assert "post_comment" not in tools(tokens["access_token"])
    # the new refresh token still carries the whole grant: a later refresh may ask for all of it again
    tokens = refresh().json()
    assert tokens["scope"] == full and "post_comment" in tools(tokens["access_token"])
    # cosmos:read is always kept and unknown scopes are ignored, as at authorization
    tokens = refresh(scope="cosmos:comment openid").json()
    assert tokens["scope"] == "cosmos:read cosmos:comment" and "post_comment" in tools(tokens["access_token"])
    assert refresh(scope="cosmos:comment cosmos:admin").status_code == 200
    assert flow.browser.get("/api/oauth/grants").json()["items"][0]["scopes"] == full.split()


def test_no_offline_access_means_no_refresh_token(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    verifier, challenge = pkce()
    _details, answer = flow.approve(client_id, "https://app.example/cb", challenge, scope="cosmos:read")
    body = flow.token(
        grant_type="authorization_code",
        code=answer["code"],
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    ).json()
    assert body["scope"] == "cosmos:read" and "refresh_token" not in body


def test_revoke(flow: Flow):
    client_id = register_public(flow, ["https://app.example/cb"])
    code, verifier = approved_code(flow, client_id)
    body = flow.token(
        grant_type="authorization_code",
        code=code,
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    ).json()
    other = register_public(flow, ["https://app.example/cb"])
    # another client's revocation is ignored; unknown tokens get 200 too
    assert (
        flow.anon.post("/oauth/revoke", data={"token": body["refresh_token"], "client_id": other}).status_code
        == 200
    )
    assert flow.mcp(body["access_token"]).status_code == 200
    assert (
        flow.anon.post("/oauth/revoke", data={"token": "coa_nothing", "client_id": client_id}).status_code
        == 200
    )
    revoked = flow.anon.post("/oauth/revoke", data={"token": body["refresh_token"], "client_id": client_id})
    assert revoked.status_code == 200
    assert flow.mcp(body["access_token"]).status_code == 401
    assert flow.anon.post("/oauth/revoke", data={"client_id": client_id}).json()["error"] == "invalid_request"


def test_connected_apps_list_and_revoke(flow: Flow, make_user, make_token):
    client_id = register_public(flow, ["https://app.example/cb"])
    code, verifier = approved_code(flow, client_id)
    access = flow.token(
        grant_type="authorization_code",
        code=code,
        redirect_uri="https://app.example/cb",
        client_id=client_id,
        code_verifier=verifier,
    ).json()["access_token"]
    assert flow.mcp(access).status_code == 200
    grants = flow.browser.get("/api/oauth/grants").json()["items"]
    assert len(grants) == 1 and grants[0]["last_used_at"] is not None
    assert grants[0]["client"]["name"] == "Unnamed app" and grants[0]["redirect_hosts"] == ["app.example"]
    bob = TestClient(flow.app)
    dev_login(bob, "bob", "viewer")
    assert bob.get("/api/oauth/grants").json()["items"] == []
    assert bob.delete(f"/api/oauth/grants/{grants[0]['id']}").status_code == 404
    bound = make_token(make_user("carol", "viewer"), project="default")
    refused = flow.anon.get("/api/oauth/grants", headers={"Authorization": f"Bearer {bound}"})
    assert refused.status_code == 403
    assert flow.browser.delete(f"/api/oauth/grants/{grants[0]['id']}").status_code == 204
    assert flow.mcp(access).status_code == 401
    assert flow.browser.get("/api/oauth/grants").json()["items"] == []


# --- client metadata documents and the SSRF guard -------------------------------------------


def test_cimd_document_rules(flow: Flow):
    def attempt(document: Any, url: str = CIMD_URL) -> httpx.Response:
        flow.metadata.documents[url] = document
        params = {
            "response_type": "code",
            "client_id": url,
            "redirect_uri": "http://localhost/callback",
            "code_challenge": pkce()[1],
            "code_challenge_method": "S256",
        }
        return flow.authorize(**params)

    for document, reason in (
        (cimd_document(client_id="https://elsewhere.example/client.json"), "client_id is not the URL"),
        (cimd_document(client_secret="s"), "client secret"),
        (cimd_document(token_endpoint_auth_method="client_secret_basic"), "not supported"),
        (cimd_document(redirect_uris=["http://evil.example/cb"]), "only https"),
        (cimd_document(redirect_uris=[]), "redirect_uris"),
        (httpx.Response(500), "HTTP 500"),
        (httpx.Response(200, text="<html>", headers={"content-type": "text/html"}), "not JSON"),
        (httpx.Response(200, content=b"x" * 20_000, headers={"content-type": "application/json"}), "16 KB"),
        (httpx.Response(302, headers={"location": "http://app.example/insecure.json"}), "https"),
    ):
        response = attempt(document)
        assert response.status_code == 400 and reason in response.text, reason
    # a client_id that is an https URL without a path is not a document, and not a registered client
    assert attempt(cimd_document(), "https://app.example").status_code == 400


def test_cimd_cache_lifetime(flow: Flow):
    flow.metadata.documents[CIMD_URL] = cimd_document()
    flow.metadata.headers[CIMD_URL] = {"Cache-Control": "no-store"}
    for _ in range(2):
        flow.approve(CIMD_URL, "http://localhost/callback", pkce()[1])
    assert flow.metadata.requests == [CIMD_URL, CIMD_URL]
    assert oauth.cache_lifetime(httpx.Headers({"cache-control": "public, max-age=999999"})) == 999999
    fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(
            lambda r: httpx.Response(200, json={}, headers={"cache-control": "max-age=999999"})
        ),
        resolve=lambda host: [PUBLIC_IP],
    )
    assert fetcher.fetch(CIMD_URL)[1] == 24 * 3600


@pytest.mark.parametrize(
    "address",
    [
        "10.0.0.5",
        "127.0.0.1",
        "169.254.169.254",
        "192.168.1.1",
        "172.16.0.1",
        "100.64.0.1",
        "0.0.0.0",
        "::1",
        "::ffff:127.0.0.1",
        "fc00::1",
        "fe80::1",
        "224.0.0.1",
        "64:ff9b::a00:5",  # NAT64 of 10.0.0.5
        "64:ff9b::7f00:1",  # NAT64 of 127.0.0.1
        "::a00:5",  # IPv4-compatible 10.0.0.5
        "::7f00:1",
        "2002:a00:5::1",  # 6to4 of 10.0.0.5
        "::ffff:0:7f00:1",  # IPv4-translated (SIIT) 127.0.0.1
        "::ffff:0:a00:1",  # IPv4-translated 10.0.0.1
        "fec0::1",  # site-local (deprecated)
        "64:ff9b:1::a00:5",  # local-use NAT64
        "2001:db8::1",  # documentation
        "2001::a00:5",  # Teredo
        "100::1",  # discard-only
        "ff0e::1",  # global multicast
        "4000::1",  # outside global unicast
        "240.0.0.1",  # reserved
        "255.255.255.255",
        "198.18.0.1",  # benchmarking
    ],
)
def test_ssrf_guard_refuses_private_addresses(flow: Flow, address: str):
    assert not oauth.is_public(address)
    fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(flow.metadata.handle), resolve=lambda h: [address]
    )
    flow.metadata.documents[CIMD_URL] = cimd_document()
    with pytest.raises(oauth.FetchError, match="from a public address"):
        fetcher.fetch(CIMD_URL)
    assert flow.metadata.requests == []  # refused before any request
    # the transport checks again when it connects (a DNS answer may change after the check)
    backend = oauth._PublicOnlyBackend(lambda host: [address])
    with pytest.raises(httpcore.ConnectError):
        backend.connect_tcp("app.example", 443)


def test_addresses_that_carry_a_public_ipv4_one_are_public():
    assert oauth.is_public("64:ff9b::808:808") and oauth.is_public("::ffff:8.8.8.8")
    assert oauth.is_public("::ffff:0:808:808") and oauth.is_public("2002:808:808::1")
    assert oauth.is_public("2606:4700:4700::1111") and oauth.is_public("2a00:1450:4001::200e")


def test_ssrf_guard_on_redirects_and_mixed_answers(flow: Flow):
    hosts = {
        "app.example": [PUBLIC_IP],
        "internal.example": ["10.1.2.3"],
        "mixed.example": [PUBLIC_IP, "10.0.0.1"],
    }
    flow.metadata.documents[CIMD_URL] = httpx.Response(
        302, headers={"location": "https://internal.example/client.json"}
    )
    fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(flow.metadata.handle), resolve=hosts.__getitem__
    )
    with pytest.raises(oauth.FetchError, match="from a public address"):
        fetcher.fetch(CIMD_URL)
    with pytest.raises(oauth.FetchError, match="from a public address"):
        fetcher.fetch("https://mixed.example/client.json")
    flow.metadata.documents["https://app.example/loop"] = httpx.Response(
        302, headers={"location": "https://app.example/loop"}
    )
    with pytest.raises(oauth.FetchError, match="too many redirects"):
        fetcher.fetch("https://app.example/loop")
    # the authorize endpoint shows the refusal
    attempt = flow.authorize(
        response_type="code", client_id=CIMD_URL, code_challenge=pkce()[1], code_challenge_method="S256"
    )
    assert attempt.status_code == 400
    assert oauth.is_public("8.8.8.8") and oauth.is_public("2606:4700:4700::1111")


def test_cimd_errors_do_not_tell_how_internal_names_resolve(flow: Flow):
    def resolve(host: str) -> list[str]:
        if host == "nowhere.example":
            raise socket.gaierror("Name or service not known")
        return {"internal.example": ["10.1.2.3"], "cosmos-db.example": ["172.18.0.2", PUBLIC_IP]}[host]

    flow.app.state.oauth_fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(flow.metadata.handle), resolve=resolve
    )
    pages = []
    for host in ("nowhere.example", "internal.example", "cosmos-db.example"):
        url = f"https://{host}/client.json"
        response = flow.authorize(
            response_type="code", client_id=url, code_challenge=pkce()[1], code_challenge_method="S256"
        )
        assert response.status_code == 400
        pages.append(response.text.replace(url, "<url>"))
    assert pages[0] == pages[1] == pages[2] and oauth.NOT_PUBLIC in pages[0]
    assert flow.metadata.requests == []


def test_no_database_connection_is_held_while_a_document_is_fetched(flow: Flow):
    held: list[int] = []

    def handle(request: httpx.Request) -> httpx.Response:
        held.append(flow.app.state.engine.pool.checkedout())
        return flow.metadata.handle(request)

    flow.app.state.oauth_fetcher = oauth.MetadataFetcher(
        transport=httpx.MockTransport(handle), resolve=lambda host: [PUBLIC_IP]
    )
    flow.metadata.documents[CIMD_URL] = cimd_document()
    details, _answer = flow.approve(CIMD_URL, "http://localhost/callback", pkce()[1])
    assert held == [0] and details["client"]["name"] == "Claude Code"


def test_cimd_fetches_are_limited_per_user_and_per_host(flow: Flow):
    flow.metadata.documents[CIMD_URL] = cimd_document()
    flow.metadata.headers[CIMD_URL] = {"Cache-Control": "no-store"}  # every authorization fetches it
    flow.app.state.fetch_user_limiter = RateLimiter(2, 3600)
    params = {
        "response_type": "code",
        "client_id": CIMD_URL,
        "redirect_uri": "http://localhost/callback",
        "code_challenge": pkce()[1],
        "code_challenge_method": "S256",
    }
    assert [flow.authorize(**params).status_code for _ in range(2)] == [302, 302]
    limited = flow.authorize(**params)
    assert limited.status_code == 429 and "too many client metadata documents" in limited.text
    assert len(flow.metadata.requests) == 2
    flow.app.state.fetch_host_limiter = RateLimiter(1, 3600)
    bob = TestClient(flow.app)
    dev_login(bob, "bob", "viewer")
    assert [flow.authorize(bob, **params).status_code for _ in range(2)] == [302, 429]
    assert len(flow.metadata.requests) == 3


def test_a_fetch_ends_by_its_deadline_however_slowly_the_server_answers():
    """A server that trickles a header line every 0.2 s never trips a per-read timeout; the connection's
    deadline still ends the fetch."""
    server = socket.create_server(("127.0.0.1", 0))
    port = server.getsockname()[1]
    stop = threading.Event()

    def serve() -> None:
        connection, _ = server.accept()
        with connection:
            connection.recv(4096)
            connection.sendall(b"HTTP/1.1 200 OK\r\n")
            while not stop.wait(0.2):
                try:
                    connection.sendall(b"X-Slow: 1\r\n")
                except OSError:
                    return

    class ThisServer(httpcore.SyncBackend):
        """Every (public) address is this test's server."""

        def connect_tcp(self, host: str, _port: int, timeout: float | None = None, **_: Any):
            return super().connect_tcp("127.0.0.1", port, timeout=timeout)

    threading.Thread(target=serve, daemon=True).start()
    backend = oauth._PublicOnlyBackend(
        lambda host: [PUBLIC_IP], deadline=time.monotonic() + 1.0, inner=ThisServer()
    )
    started = time.monotonic()
    try:
        with httpcore.ConnectionPool(network_backend=backend) as pool, pytest.raises(httpcore.ReadTimeout):
            pool.request("GET", "http://app.example/client.json", extensions={"timeout": {"read": 5.0}})
        assert time.monotonic() - started < 3
    finally:
        stop.set()
        server.close()


def test_fetches_at_the_same_time_do_not_close_each_others_connections(monkeypatch: pytest.MonkeyPatch):
    fast_done = threading.Event()
    made: list[httpx.BaseTransport] = []

    class Transport(httpx.BaseTransport):
        def __init__(self) -> None:
            self.closed = False
            made.append(self)

        def handle_request(self, request: httpx.Request) -> httpx.Response:
            if request.url.path == "/slow.json":
                assert fast_done.wait(5)
            if self.closed:
                raise httpx.ReadError("the connection was closed")
            return httpx.Response(200, json={"client_id": str(request.url)})

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(oauth, "guarded_transport", lambda resolve, deadline=None: Transport())
    fetcher = oauth.MetadataFetcher(resolve=lambda host: [PUBLIC_IP])
    slow: list[Any] = []
    thread = threading.Thread(target=lambda: slow.append(fetcher.fetch("https://app.example/slow.json")))
    thread.start()
    assert fetcher.fetch("https://app.example/fast.json")[0]["client_id"].endswith("/fast.json")
    fast_done.set()
    thread.join(10)
    assert slow and slow[0][0]["client_id"].endswith("/slow.json")
    assert len(made) == 2 and all(t.closed for t in made)  # each fetch closed its own transport
    # a transport handed in (as tests do) is used as it is and left open
    given = Transport()
    oauth.MetadataFetcher(transport=given, resolve=lambda host: [PUBLIC_IP]).fetch(CIMD_URL)
    assert not given.closed


# --- redirect URI helpers -------------------------------------------------------------------


def test_redirect_matching():
    registered = [
        "https://claude.ai/api/mcp/auth_callback",
        "http://127.0.0.1/callback",
        "http://localhost/cb",
    ]
    assert oauth.redirect_matches(registered, "https://claude.ai/api/mcp/auth_callback")
    assert not oauth.redirect_matches(registered, "https://claude.ai/api/mcp/auth_callback/")
    assert not oauth.redirect_matches(registered, "https://claude.ai:8443/api/mcp/auth_callback")
    assert oauth.redirect_matches(registered, "http://127.0.0.1:61001/callback")
    assert oauth.redirect_matches(registered, "http://localhost:3000/cb")
    assert not oauth.redirect_matches(registered, "http://127.0.0.1:61001/other")
    assert not oauth.redirect_matches(
        registered, "http://localhost:3000/callback"
    )  # path of the 127.0.0.1 one
    assert oauth.redirect_label("https://claude.ai/api/mcp/auth_callback") == "claude.ai"
    assert oauth.redirect_label("cursor://anysphere.cursor-mcp/oauth") == "cursor://anysphere.cursor-mcp"


# --- /llms.txt and the web app --------------------------------------------------------------


def test_llms_txt_needs_no_login(client: TestClient):
    response = client.get("/llms.txt")
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/plain")
    assert "http://testserver/mcp" in response.text and "untrusted" in response.text
    assert "/settings/agents/connect" in response.text
    assert "- A project's runs: http://testserver/p/<project slug>/runs\n" in response.text
    assert "- A project's studies: http://testserver/p/<project slug>/studies\n" in response.text
    listed = response.text.split("- Tools: ", 1)[1].split(".\n", 1)[0]
    assert listed.replace("\n ", "").split(", ") == [
        name for name, t in registry.TOOLS.items() if t.scope != registry.AGENT
    ]
    assert "/api/agent/inbox" in response.text
    # the agents' own tools (spec 15 adds `step`), from the registry like the people's
    own = response.text.split("also gets ", 1)[1].split(":", 1)[0]
    assert own.replace("\n ", "").split(", ") == [
        name for name, t in registry.TOOLS.items() if t.scope == registry.AGENT
    ]
    # every REST path it names is an endpoint (it asks for a token, where an unknown path is 404)
    examples = {"<slug>": "abcd1234", "<id>": "1", "<key>": "branch-0"}
    named = re.findall(r"/api/[\w/<>.-]*\w", response.text)
    assert len(named) >= 8
    for path in named:
        concrete = re.sub(r"<\w+>", lambda m: examples[m.group()], path)
        assert client.get(concrete).status_code == 401, path
    assert client.get("/api/runs/abcd1234/no-such-thing").status_code == 404


def test_server_paths_are_not_the_web_app(settings: Settings, make_app: Callable[..., FastAPI], tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>cosmos</title>")
    client = TestClient(make_app(settings.model_copy(update={"web_dist": dist})))
    assert client.get("/oauth/consent?request=x").text.startswith("<!doctype html>")
    for path in ("/.well-known/unknown", "/oauth/unknown", "/mcp/", "/api/nothing"):
        response = client.get(path)
        assert response.status_code == 404 and "json" in response.headers["content-type"], path
    assert client.get("/llms.txt").headers["content-security-policy"].startswith("default-src 'none'")
    assert "script-src 'self'" in client.get("/oauth/consent").headers["content-security-policy"]
