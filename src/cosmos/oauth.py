"""cosmos as an OAuth 2.1 authorization server for its MCP endpoint (docs/specs/04-mcp-server.md).

People sign in to cosmos as usual (GitHub, or dev login locally); an MCP client then gets a token for
`{PUBLIC_URL}/mcp` through the authorization code flow with PKCE (S256 only):

- **Clients** identify themselves with a Client ID Metadata Document (an https `client_id` whose JSON
  document cosmos fetches, `MetadataFetcher`) or, for older clients, by registering (RFC 7591).
- **Redirect URIs** match exactly, except loopback ones (`http://localhost`, `http://127.0.0.1`), whose port
  is ignored.
- **Tokens** are opaque and stored hashed: access `coa_...` (1 hour) and refresh `cor_...` (30 days, rotated
  on every use; presenting a used one revokes the grant). Both carry the grant's scopes and are bound to the
  resource `{PUBLIC_URL}/mcp`.

The HTTP endpoints are in `cosmos.api.oauth`; `/mcp` checks tokens with `verify_access_token`.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import socket
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import parse_qsl, unquote_plus, urlencode, urljoin, urlsplit, urlunsplit

import httpcore
import httpx
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from cosmos.auth import hash_token, sign, unsign
from cosmos.config import Settings
from cosmos.models import OAuthClient, OAuthCode, OAuthGrant, OAuthToken, User

READ, COMMENT, OFFLINE = "cosmos:read", "cosmos:comment", "offline_access"
SCOPES = {
    READ: "Read the runs, samples, transcripts and comments of your projects",
    COMMENT: "Post comments in your name",
    OFFLINE: "Stay connected (a refresh token) until you revoke it",
}
"""Every scope, in display order."""
DEFAULT_SCOPE = f"{READ} {OFFLINE}"

ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=30)
CODE_TTL = timedelta(minutes=10)
REQUEST_TTL = 600
"""Seconds a signed authorization request stays valid on the consent page."""
LAST_USED_EVERY = timedelta(minutes=1)
"""`last_used_at` of grants and clients is written at most this often."""

ACCESS_PREFIX, REFRESH_PREFIX = "coa_", "cor_"
TOKEN_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
TOKEN_LENGTH = 40
"""Random characters after the prefix (the secret scanner's `coa_` and `cor_` patterns expect them)."""

LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
UNSAFE_SCHEMES = frozenset(
    {"javascript", "data", "file", "vbscript", "about", "blob", "filesystem", "ftp", "ws", "wss"}
)
"""Schemes no redirect URI may use, whatever the client type."""
CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43}$")
VERIFIER = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")
CLIENT_NAME_MAX = 100
MAX_REDIRECT_URIS = 10
MAX_STATE = 2000


def utcnow() -> datetime:
    return datetime.now(UTC)


class OAuthError(Exception):
    """An RFC 6749 error: `error` is the code (`invalid_request`, `invalid_grant`, ...)."""

    def __init__(self, error: str, description: str, status: int = 400) -> None:
        super().__init__(description)
        self.error = error
        self.description = description
        self.status = status

    def body(self) -> dict[str, str]:
        return {"error": self.error, "error_description": self.description}


# --- scopes, resource, PKCE -----------------------------------------------------------------


def parse_scope(requested: str | None) -> str:
    """The scopes to grant for a requested `scope`: the known ones it names, always with `cosmos:read` (a
    client that asks for nothing gets `DEFAULT_SCOPE`). Unknown scopes are ignored, as RFC 6749 allows, so
    a client that also asks for `openid` still connects; the token response says what was granted."""
    names = set((requested or DEFAULT_SCOPE).split()) | {READ}
    return " ".join(name for name in SCOPES if name in names)


def scope_list(scope: str) -> list[str]:
    return [name for name in SCOPES if name in scope.split()]


def check_resource(settings: Settings, resource: str | None) -> str:
    """The resource a token is for: `{PUBLIC_URL}/mcp`, the only one cosmos serves (RFC 8707)."""
    if resource and resource.rstrip("/") != settings.mcp_url:
        raise OAuthError("invalid_target", f"this server only issues tokens for {settings.mcp_url}")
    return settings.mcp_url


def s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def _random_token(prefix: str) -> str:
    return prefix + "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(TOKEN_LENGTH))


# --- redirect URIs --------------------------------------------------------------------------


def is_loopback(uri: str) -> bool:
    parts = urlsplit(uri)
    return parts.scheme == "http" and (parts.hostname or "") in LOOPBACK_HOSTS


def redirect_matches(registered: Iterable[str], given: str) -> bool:
    """Exact match, except that a loopback redirect may use any port (native apps pick a free one)."""
    registered = list(registered)
    if given in registered:
        return True
    if not is_loopback(given):
        return False
    wanted = urlsplit(given)
    for uri in registered:
        parts = urlsplit(uri)
        if (
            is_loopback(uri)
            and parts.hostname == wanted.hostname
            and parts.path == wanted.path
            and parts.query == wanted.query
        ):
            return True
    return False


def redirect_problem(uri: Any, application_type: str) -> str | None:
    """Why `uri` cannot be a redirect URI for a client of this type, or None.

    Clients redirect to https or a loopback address (http); native clients also to a private-use scheme
    (`cursor://...`, `com.example.app:/cb`). Never `javascript:`, `data:`, `file:` and the like, and no
    fragments.
    """
    if not isinstance(uri, str) or not uri or len(uri) > 2000:
        return "a redirect URI must be a URL"
    parts = urlsplit(uri)
    if parts.fragment or "#" in uri:
        return f"{uri}: a redirect URI cannot have a fragment"
    scheme = parts.scheme.lower()
    if scheme == "https" and parts.hostname:
        return None
    if scheme == "http" and is_loopback(uri):
        return None  # web clients too: VS Code registers a loopback and an https redirect together
    if scheme in ("http", "https"):
        return f"{uri}: only https, or http on localhost or 127.0.0.1"
    private_use = re.fullmatch(r"[a-z][a-z0-9+.-]*", scheme) is not None and scheme not in UNSAFE_SCHEMES
    if application_type == "native" and private_use:
        return None  # RFC 8252 7.1
    return f"{uri}: not an allowed redirect URI for a {application_type} client"


def add_query(uri: str, params: dict[str, str | None]) -> str:
    """`uri` with `params` added to its query (None values left out)."""
    parts = urlsplit(uri)
    query = parse_qsl(parts.query, keep_blank_values=True)
    query += [(key, value) for key, value in params.items() if value is not None]
    return urlunsplit(parts._replace(query=urlencode(query)))


def redirect_label(uri: str) -> str:
    """What the consent page shows of a redirect URI: its host (with a non-default port), or its scheme."""
    parts = urlsplit(uri)
    if parts.scheme in ("http", "https"):
        return parts.netloc.lower() if parts.port else (parts.hostname or "")
    return f"{parts.scheme}://{parts.netloc}" if parts.netloc else f"{parts.scheme}:"


# --- Client ID Metadata Documents -----------------------------------------------------------


class FetchError(Exception):
    """A client metadata document could not be fetched (the message says why, without secrets)."""


def is_cimd(client_id: str) -> bool:
    """A `client_id` that is an https URL with a path names a Client ID Metadata Document."""
    parts = urlsplit(client_id)
    return parts.scheme == "https" and bool(parts.hostname) and parts.path not in ("", "/")


def resolve_host(host: str) -> list[str]:
    """Every address `host` resolves to (an IP literal resolves to itself)."""
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


def is_public(address: str) -> bool:
    """Whether `address` is a public unicast address (not private, loopback, link-local, shared, ...)."""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def public_addresses(host: str, resolve: Callable[[str], list[str]]) -> list[str]:
    """The addresses of `host`, all of them public; FetchError when one is not (or none resolves)."""
    try:
        addresses = resolve(host)
    except OSError as exc:
        raise FetchError(f"{host} does not resolve") from exc
    if not addresses:
        raise FetchError(f"{host} does not resolve")
    if not all(is_public(address) for address in addresses):
        raise FetchError(f"{host} resolves to a private or reserved address")
    return addresses


class _PublicOnlyBackend(httpcore.NetworkBackend):
    """Connects only to public addresses, checked at connection time, so a DNS answer that changes between
    the check and the request (DNS rebinding) cannot reach a private address. TLS still verifies the
    certificate against the URL's host name."""

    def __init__(self, resolve: Callable[[str], list[str]]) -> None:
        self._inner = httpcore.SyncBackend()
        self._resolve = resolve

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.NetworkStream:
        try:
            address = public_addresses(host, self._resolve)[0]
        except FetchError as exc:
            raise httpcore.ConnectError(str(exc)) from exc
        return self._inner.connect_tcp(
            address, port, timeout=timeout, local_address=local_address, socket_options=socket_options
        )

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore.NetworkStream:
        raise httpcore.ConnectError("unix sockets are not allowed")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


def guarded_transport(resolve: Callable[[str], list[str]] = resolve_host) -> httpx.HTTPTransport:
    """An httpx transport that connects only to public addresses (`_PublicOnlyBackend`)."""
    transport = httpx.HTTPTransport()
    # httpx has no public option for the network backend; its pool is the documented httpcore one.
    transport._pool = httpcore.ConnectionPool(
        ssl_context=httpx.create_ssl_context(), network_backend=_PublicOnlyBackend(resolve)
    )
    return transport


class MetadataFetcher:
    """Fetches Client ID Metadata Documents for `resolve_client`.

    https only; every host (the document's and each redirect's) must resolve to public addresses only, which
    the transport checks again when it connects; at most `MAX_REDIRECTS` redirects; 5 seconds and 16 KB in
    all; HTTP proxies from the environment are not used. Tests pass their own `transport` and `resolve`.
    """

    TIMEOUT = 5.0
    MAX_BYTES = 16 * 1024
    MAX_REDIRECTS = 3
    MAX_AGE = 24 * 3600

    def __init__(
        self,
        transport: httpx.BaseTransport | None = None,
        resolve: Callable[[str], list[str]] = resolve_host,
    ) -> None:
        self.resolve = resolve
        self.transport = transport or guarded_transport(resolve)

    def fetch(self, url: str) -> tuple[dict[str, Any], int]:
        """The document at `url` and how long it may be cached (seconds, at most 24 hours)."""
        deadline = time.monotonic() + self.TIMEOUT
        with httpx.Client(
            transport=self.transport,
            timeout=self.TIMEOUT,
            follow_redirects=False,
            trust_env=False,
            headers={"Accept": "application/json", "User-Agent": "cosmos-oauth"},
        ) as client:
            for _ in range(self.MAX_REDIRECTS + 1):
                parts = urlsplit(url)
                if parts.scheme != "https" or not parts.hostname:
                    raise FetchError("client metadata must be served over https")
                public_addresses(parts.hostname, self.resolve)
                try:
                    with client.stream("GET", url) as response:
                        if response.is_redirect:
                            url = urljoin(url, response.headers.get("location", ""))
                            continue
                        if response.status_code != 200:
                            raise FetchError(
                                f"the client metadata document answered HTTP {response.status_code}"
                            )
                        body = self._read(response, deadline)
                        return self._parse(response, body)
                except httpx.HTTPError as exc:
                    raise FetchError(
                        f"could not fetch the client metadata document ({type(exc).__name__})"
                    ) from exc
        raise FetchError("too many redirects")

    def _read(self, response: httpx.Response, deadline: float) -> bytes:
        body = bytearray()
        for chunk in response.iter_bytes():
            body += chunk
            if len(body) > self.MAX_BYTES:
                raise FetchError("the client metadata document is larger than 16 KB")
            if time.monotonic() > deadline:
                raise FetchError("the client metadata document took longer than 5 seconds")
        return bytes(body)

    def _parse(self, response: httpx.Response, body: bytes) -> tuple[dict[str, Any], int]:
        media = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if media != "application/json" and not media.endswith("+json"):
            raise FetchError("the client metadata document is not JSON")
        try:
            document = json.loads(body)
        except ValueError as exc:
            raise FetchError("the client metadata document is not valid JSON") from exc
        if not isinstance(document, dict):
            raise FetchError("the client metadata document is not a JSON object")
        return document, min(cache_lifetime(response.headers), self.MAX_AGE)


def cache_lifetime(headers: httpx.Headers) -> int:
    """Seconds a response may be cached by its `Cache-Control` (or `Expires`); 0 when it says nothing."""
    directives = [d.strip().lower() for d in headers.get("cache-control", "").split(",") if d.strip()]
    if "no-store" in directives or "no-cache" in directives:
        return 0
    for directive in directives:
        if directive.startswith("max-age="):
            try:
                return max(0, int(directive.removeprefix("max-age=").strip('"')))
            except ValueError:
                return 0
    if expires := headers.get("expires"):
        try:
            return max(0, int((parsedate_to_datetime(expires) - utcnow()).total_seconds()))
        except (TypeError, ValueError):
            return 0
    return 0


def _text(value: Any, limit: int) -> str | None:
    return value.strip()[:limit] or None if isinstance(value, str) else None


def _https(value: Any) -> str | None:
    return (
        value if isinstance(value, str) and urlsplit(value).scheme == "https" and len(value) <= 2000 else None
    )


def validate_cimd(url: str, document: dict[str, Any]) -> dict[str, Any]:
    """The client fields of a metadata document fetched from `url`; FetchError when it is not valid for it."""
    if document.get("client_id") != url:
        raise FetchError("the document's client_id is not the URL it was fetched from")
    if "client_secret" in document or "client_secret_expires_at" in document:
        raise FetchError("a client metadata document cannot carry a client secret")
    method = document.get("token_endpoint_auth_method", "none")
    if method != "none":
        raise FetchError(f"token_endpoint_auth_method {method!r} is not supported (only 'none')")
    uris = document.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > MAX_REDIRECT_URIS:
        raise FetchError(f"redirect_uris must list 1 to {MAX_REDIRECT_URIS} URIs")
    application_type = document.get("application_type") or infer_application_type(uris)
    if application_type not in ("web", "native"):
        raise FetchError("application_type must be web or native")
    for uri in uris:
        if problem := redirect_problem(uri, application_type):
            raise FetchError(problem)
    return {
        "name": _text(document.get("client_name"), CLIENT_NAME_MAX) or urlsplit(url).hostname or url,
        "logo_uri": _https(document.get("logo_uri")),
        "redirect_uris": uris,
        "application_type": application_type,
        "metadata": document,
    }


def infer_application_type(uris: Iterable[Any]) -> str:
    """`native` when every redirect URI is a loopback address or a private-use scheme, else `web`."""
    native = all(
        isinstance(uri, str) and (is_loopback(uri) or urlsplit(uri).scheme not in ("http", "https"))
        for uri in uris
    )
    return "native" if native else "web"


# --- clients --------------------------------------------------------------------------------


def resolve_client(db: Session, fetcher: MetadataFetcher, client_id: str) -> OAuthClient:
    """The client `client_id` names: its metadata document (fetched, or cached while fresh) or its
    registration. Raises OAuthError(`invalid_client`). Flushes."""
    if not client_id or len(client_id) > 2000:
        raise OAuthError("invalid_client", "missing or invalid client_id")
    row = db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id))
    if not is_cimd(client_id):
        if row is None or row.kind != "dcr":
            raise OAuthError("invalid_client", "unknown client_id; register the client first")
        return row
    now = utcnow()
    if row is not None and row.expires_at is not None and row.expires_at > now:
        return row
    try:
        document, max_age = fetcher.fetch(client_id)
        fields = validate_cimd(client_id, document)
    except FetchError as exc:
        raise OAuthError("invalid_client", f"client metadata document {client_id}: {exc}") from exc
    if row is None:
        row = OAuthClient(client_id=client_id, kind="cimd")
        db.add(row)
    row.name, row.logo_uri = fields["name"], fields["logo_uri"]
    row.redirect_uris, row.application_type = fields["redirect_uris"], fields["application_type"]
    row.client_metadata = fields["metadata"]
    row.fetched_at, row.expires_at = now, now + timedelta(seconds=max_age)
    db.flush()
    return row


def register_client(db: Session, body: Any) -> tuple[OAuthClient, str | None]:
    """RFC 7591 dynamic registration: the new client and its secret (None for a public client).

    `application_type` is `web` or `native`; a client that leaves it out gets the type its redirect URIs
    imply (`infer_application_type`). `token_endpoint_auth_method` defaults to `client_secret_basic`, as
    RFC 7591 says, so public clients must ask for `none`. Raises OAuthError (`invalid_client_metadata`,
    `invalid_redirect_uri`).
    """
    if not isinstance(body, dict):
        raise OAuthError("invalid_client_metadata", "the registration must be a JSON object")
    uris = body.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > MAX_REDIRECT_URIS:
        raise OAuthError("invalid_redirect_uri", f"redirect_uris must list 1 to {MAX_REDIRECT_URIS} URIs")
    application_type = body.get("application_type") or infer_application_type(uris)
    if application_type not in ("web", "native"):
        raise OAuthError("invalid_client_metadata", "application_type must be web or native")
    for uri in uris:
        if problem := redirect_problem(uri, application_type):
            raise OAuthError("invalid_redirect_uri", problem)
    method = body.get("token_endpoint_auth_method", "client_secret_basic")
    if method not in ("none", "client_secret_basic", "client_secret_post"):
        raise OAuthError("invalid_client_metadata", f"token_endpoint_auth_method {method!r} is not supported")
    grant_types = body.get("grant_types", ["authorization_code"])
    if not isinstance(grant_types, list) or not set(grant_types) <= {"authorization_code", "refresh_token"}:
        raise OAuthError("invalid_client_metadata", "grant_types: only authorization_code and refresh_token")
    response_types = body.get("response_types", ["code"])
    if response_types != ["code"]:
        raise OAuthError("invalid_client_metadata", "response_types: only code")
    secret = secrets.token_urlsafe(32) if method != "none" else None
    metadata = {
        **{key: value for key, value in body.items() if key not in ("client_secret", "client_id")},
        "application_type": application_type,
        "token_endpoint_auth_method": method,
        "grant_types": grant_types,
        "response_types": response_types,
    }
    client = OAuthClient(
        client_id="dcr_" + "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(24)),
        kind="dcr",
        name=_text(body.get("client_name"), CLIENT_NAME_MAX) or "Unnamed app",
        logo_uri=_https(body.get("logo_uri")),
        redirect_uris=uris,
        application_type=application_type,
        client_metadata=metadata,
        secret_hash=hash_token(secret) if secret else None,
    )
    db.add(client)
    db.flush()
    return client, secret


def registration_response(client: OAuthClient, secret: str | None) -> dict[str, Any]:
    body = {
        **client.client_metadata,
        "client_id": client.client_id,
        "client_id_issued_at": int(client.created_at.timestamp()) if client.created_at else int(time.time()),
        "client_name": client.name,
        "redirect_uris": client.redirect_uris,
    }
    if secret is not None:
        body |= {"client_secret": secret, "client_secret_expires_at": 0}
    return body


def authenticate_client(db: Session, client_id: str | None, secret: str | None) -> OAuthClient:
    """The client calling the token or revocation endpoint. A registered confidential client must present
    its secret; public clients (CIMD ones included) only name themselves. Raises OAuthError(401)."""
    row = db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id)) if client_id else None
    if row is None:
        raise OAuthError("invalid_client", "unknown client", 401)
    if row.secret_hash is not None and not (
        secret and hmac.compare_digest(row.secret_hash, hash_token(secret))
    ):
        raise OAuthError("invalid_client", "client authentication failed", 401)
    return row


def basic_credentials(header: str | None) -> tuple[str | None, str | None]:
    """(client id, secret) from an `Authorization: Basic` header (RFC 6749 2.3.1), else (None, None)."""
    if not header or not header.lower().startswith("basic "):
        return None, None
    try:
        decoded = base64.b64decode(header[6:].strip(), validate=True).decode()
    except (ValueError, UnicodeDecodeError) as exc:
        raise OAuthError("invalid_client", "malformed Basic credentials", 401) from exc
    client_id, _, secret = decoded.partition(":")
    return unquote_plus(client_id), unquote_plus(secret)


# --- the authorization request --------------------------------------------------------------


@dataclass(frozen=True)
class AuthRequest:
    """A validated authorization request, carried signed from `/oauth/authorize` to the consent page."""

    client: int
    """`OAuthClient.id`."""
    user: int
    redirect_uri: str
    """Where to send the answer (the one given, or the client's only one)."""
    redirect_given: bool
    scope: str
    resource: str
    code_challenge: str
    state: str | None
    expires: int

    def encode(self, settings: Settings) -> str:
        payload = json.dumps(
            [
                self.client,
                self.user,
                self.redirect_uri,
                self.redirect_given,
                self.scope,
                self.resource,
                self.code_challenge,
                self.state,
                self.expires,
            ],
            separators=(",", ":"),
        )
        return sign(
            settings, "oauth-request", base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")
        )

    @classmethod
    def decode(cls, settings: Settings, value: str | None) -> AuthRequest:
        payload = unsign(settings, "oauth-request", value)
        if payload is None:
            raise OAuthError("invalid_request", "this authorization request is not valid; start again")
        try:
            fields = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            request = cls(*fields)
        except (ValueError, TypeError) as exc:
            raise OAuthError(
                "invalid_request", "this authorization request is not valid; start again"
            ) from exc
        if request.expires < time.time():
            raise OAuthError("invalid_request", "this authorization request expired; start again")
        return request


def authorization_redirect(client: OAuthClient, redirect_uri: str | None) -> tuple[str, bool]:
    """The redirect URI to answer to and whether the request named it; OAuthError when it is not one of the
    client's. Errors here are shown to the user, never sent to an unchecked URI."""
    if redirect_uri:
        if not redirect_matches(client.redirect_uris, redirect_uri):
            raise OAuthError(
                "invalid_request", f"redirect_uri {redirect_uri} is not registered for this client"
            )
        return redirect_uri, True
    if len(client.redirect_uris) != 1:
        raise OAuthError("invalid_request", "redirect_uri is required: the client has several")
    return client.redirect_uris[0], False


def check_authorization(
    settings: Settings, params: dict[str, str], client: OAuthClient, user_id: int, redirect: tuple[str, bool]
) -> AuthRequest:
    """Validate the rest of an authorization request (after the client and redirect URI) for `user_id`.
    Raises OAuthError, which the caller sends back to the redirect URI."""
    if params.get("response_type") != "code":
        raise OAuthError("unsupported_response_type", "response_type must be code")
    challenge = params.get("code_challenge") or ""
    if params.get("code_challenge_method") != "S256" or not CHALLENGE.match(challenge):
        raise OAuthError(
            "invalid_request", "PKCE is required: code_challenge with code_challenge_method=S256"
        )
    state = params.get("state")
    if state is not None and len(state) > MAX_STATE:
        raise OAuthError("invalid_request", "state is too long")
    return AuthRequest(
        client=client.id,
        user=user_id,
        redirect_uri=redirect[0],
        redirect_given=redirect[1],
        scope=parse_scope(params.get("scope")),
        resource=check_resource(settings, params.get("resource")),
        code_challenge=challenge,
        state=state,
        expires=int(time.time()) + REQUEST_TTL,
    )


def issue_code(db: Session, request: AuthRequest) -> str:
    """Store a new authorization code for an approved request; returns it (flushes)."""
    now = utcnow()
    db.execute(delete(OAuthCode).where(OAuthCode.expires_at < now - timedelta(days=1)))
    code = secrets.token_urlsafe(32)
    db.add(
        OAuthCode(
            code_hash=hash_token(code),
            client_id=request.client,
            user_id=request.user,
            redirect_uri=request.redirect_uri if request.redirect_given else None,
            code_challenge=request.code_challenge,
            scope=request.scope,
            resource=request.resource,
            expires_at=now + CODE_TTL,
        )
    )
    db.flush()
    return code


# --- tokens ---------------------------------------------------------------------------------


def issue_tokens(db: Session, settings: Settings, grant: OAuthGrant) -> tuple[dict[str, Any], str | None]:
    """A new access token for the grant, and a refresh token when it has `offline_access`. Returns the token
    response body and the refresh token's hash (flushes)."""
    now = utcnow()
    access = _random_token(ACCESS_PREFIX)
    db.add(
        OAuthToken(
            token_hash=hash_token(access), grant_id=grant.id, kind="access", expires_at=now + ACCESS_TTL
        )
    )
    body: dict[str, Any] = {
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": int(ACCESS_TTL.total_seconds()),
        "scope": grant.scope,
        "iss": settings.public_url,
    }
    refresh_hash = None
    if OFFLINE in grant.scope.split():
        refresh = _random_token(REFRESH_PREFIX)
        refresh_hash = hash_token(refresh)
        db.add(
            OAuthToken(
                token_hash=refresh_hash, grant_id=grant.id, kind="refresh", expires_at=now + REFRESH_TTL
            )
        )
        body["refresh_token"] = refresh
    db.flush()
    return body, refresh_hash


def revoke_grant(db: Session, grant: OAuthGrant) -> None:
    """End the grant and every token of it (flushes)."""
    if grant.revoked_at is None:
        grant.revoked_at = utcnow()
    db.execute(delete(OAuthToken).where(OAuthToken.grant_id == grant.id))
    db.flush()


def exchange_code(
    db: Session,
    settings: Settings,
    client: OAuthClient,
    code: str | None,
    verifier: str | None,
    redirect_uri: str | None,
    resource: str | None,
) -> dict[str, Any]:
    """The `authorization_code` grant: a new grant and its tokens. A code presented a second time revokes the
    grant it gave (RFC 6749 4.1.2). Raises OAuthError; commits a replay's revocation itself."""
    row = (
        db.scalar(select(OAuthCode).where(OAuthCode.code_hash == hash_token(code)).with_for_update())
        if code
        else None
    )
    if row is None or row.client_id != client.id:
        raise OAuthError("invalid_grant", "unknown authorization code")
    if row.used_at is not None:
        if row.grant_id is not None and (grant := db.get(OAuthGrant, row.grant_id)) is not None:
            revoke_grant(db, grant)
        db.commit()
        raise OAuthError("invalid_grant", "this authorization code was already used; its tokens are revoked")
    if row.expires_at <= utcnow():
        raise OAuthError("invalid_grant", "the authorization code expired")
    if row.redirect_uri is not None and redirect_uri != row.redirect_uri:
        raise OAuthError("invalid_grant", "redirect_uri does not match the authorization request")
    if (
        not verifier
        or not VERIFIER.match(verifier)
        or not hmac.compare_digest(s256(verifier), row.code_challenge)
    ):
        raise OAuthError("invalid_grant", "PKCE verification failed: wrong or missing code_verifier")
    if resource and check_resource(settings, resource) != row.resource:
        raise OAuthError("invalid_target", "resource does not match the authorization request")
    user = db.get(User, row.user_id)
    if user is None or user.disabled:
        raise OAuthError("invalid_grant", "the user who approved this request cannot sign in")
    grant = OAuthGrant(client_id=client.id, user_id=user.id, scope=row.scope, resource=row.resource)
    db.add(grant)
    db.flush()
    row.used_at, row.grant_id = utcnow(), grant.id
    client.last_used_at = utcnow()
    body, _ = issue_tokens(db, settings, grant)
    return body


def refresh_tokens(
    db: Session, settings: Settings, client: OAuthClient, token: str | None, scope: str | None
) -> dict[str, Any]:
    """The `refresh_token` grant: rotate the refresh token. Presenting a refresh token that was already used
    revokes the whole grant (it may have been stolen). Raises OAuthError; commits a revocation itself."""
    row = (
        db.scalar(
            select(OAuthToken)
            .where(OAuthToken.token_hash == hash_token(token), OAuthToken.kind == "refresh")
            .with_for_update()
        )
        if token
        else None
    )
    grant = db.get(OAuthGrant, row.grant_id) if row is not None else None
    if row is None or grant is None or grant.client_id != client.id:
        raise OAuthError("invalid_grant", "unknown refresh token")
    if row.replaced_by is not None:
        revoke_grant(db, grant)
        db.commit()
        raise OAuthError("invalid_grant", "this refresh token was already used; the grant is revoked")
    if grant.revoked_at is not None or row.expires_at <= utcnow():
        raise OAuthError("invalid_grant", "the refresh token expired or was revoked")
    if scope and not set(scope.split()) <= set(grant.scope.split()):
        raise OAuthError("invalid_scope", "a refresh cannot add scopes")
    if grant.user.disabled:
        raise OAuthError("invalid_grant", "the user of this grant cannot sign in")
    now = utcnow()
    db.execute(delete(OAuthToken).where(OAuthToken.grant_id == grant.id, OAuthToken.expires_at <= now))
    body, refresh_hash = issue_tokens(db, settings, grant)
    row.replaced_by = refresh_hash
    grant.last_used_at = client.last_used_at = now
    db.flush()
    return body


def revoke_token(db: Session, client: OAuthClient, token: str | None) -> None:
    """RFC 7009: revoking either token of a grant revokes the grant. Unknown tokens, and tokens of another
    client, are ignored (the endpoint answers 200 either way)."""
    if not token:
        return
    row = db.scalar(select(OAuthToken).where(OAuthToken.token_hash == hash_token(token)))
    grant = db.get(OAuthGrant, row.grant_id) if row is not None else None
    if grant is not None and grant.client_id == client.id:
        revoke_grant(db, grant)


def verify_access_token(db: Session, settings: Settings, token: str) -> OAuthGrant | None:
    """The live grant of an access token for this server's `/mcp`, or None (unknown, expired, revoked, or
    for another resource). Records the grant's use (commits)."""
    row = db.scalar(
        select(OAuthToken).where(OAuthToken.token_hash == hash_token(token), OAuthToken.kind == "access")
    )
    now = utcnow()
    if row is None or row.expires_at <= now:
        return None
    grant = row.grant
    if grant.revoked_at is not None or grant.resource != settings.mcp_url:
        return None
    if grant.last_used_at is None or now - grant.last_used_at >= LAST_USED_EVERY:
        db.execute(update(OAuthGrant).where(OAuthGrant.id == grant.id).values(last_used_at=now))
        db.execute(update(OAuthClient).where(OAuthClient.id == grant.client_id).values(last_used_at=now))
        db.commit()
    return grant
