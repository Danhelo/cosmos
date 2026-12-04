"""cosmos as an OAuth 2.1 authorization server for its MCP endpoint (docs/specs/04-mcp-server.md).

People sign in to cosmos as usual (GitHub, or dev login locally); an MCP client then gets a token for
`{PUBLIC_URL}/mcp` through the authorization code flow with PKCE (S256 only):

- **Clients** identify themselves with a Client ID Metadata Document (an https `client_id` whose JSON
  document cosmos fetches, `MetadataFetcher`) or, for older clients, by registering (RFC 7591).
- **Redirect URIs** match exactly, except loopback ones (`http://localhost`, `http://127.0.0.1`), whose port
  is ignored.
- **Tokens** are opaque and stored hashed: access `coa_...` (1 hour) and refresh `cor_...` (30 days, rotated
  on every use; presenting a used one revokes the grant). Both carry the grant's scopes (an access token
  fewer when a refresh asked for fewer) and are bound to the resource `{PUBLIC_URL}/mcp`.

The HTTP endpoints are in `cosmos.api.oauth`; `/mcp` checks tokens with `verify_access_token`.
"""

from __future__ import annotations

import base64
import functools
import hashlib
import hmac
import ipaddress
import json
import logging
import re
import secrets
import socket
import ssl
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import SplitResult, parse_qsl, unquote_plus, urlencode, urljoin, urlsplit, urlunsplit

import httpcore
import httpx
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.auth import hash_token, sign, unsign
from cosmos.config import Settings
from cosmos.models import OAuthClient, OAuthCode, OAuthGrant, OAuthToken, User

log = logging.getLogger(__name__)

READ, COMMENT, OFFLINE = "cosmos:read", "cosmos:comment", "offline_access"
SCOPES = {
    READ: "Read the runs, samples, transcripts and comments of your projects",
    COMMENT: "Post comments and propose highlights in your name",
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
AUTHORITY = re.compile(r"(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?", re.IGNORECASE)
"""The authority of an http(s) redirect URI: an ASCII host name or IP address and an optional port. No user
info, backslash or percent-encoding, which Python's `urlsplit` and browsers read differently (in
`https://evil.example\\@claude.ai/cb` Python finds the host claude.ai, a browser evil.example)."""
CHALLENGE = re.compile(r"^[A-Za-z0-9_-]{43}$")
VERIFIER = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")
CLIENT_NAME_MAX = 100
MAX_REDIRECT_URIS = 10
MAX_STATE = 2000
MAX_REGISTRATION_BYTES = 16 * 1024
"""A registration (RFC 7591) is at most this long, like a client metadata document."""
REGISTRATION_FIELDS = (
    "client_name",
    "client_uri",
    "logo_uri",
    "scope",
    "contacts",
    "tos_uri",
    "policy_uri",
    "software_id",
    "software_version",
)
"""The RFC 7591 fields kept from a registration besides the ones checked; anything else is dropped."""
FETCHES_PER_USER, FETCHES_PER_HOST = 30, 120
"""Client metadata documents fetched (not served from the cache) per user, and from one host, an hour."""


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


def plain_authority(parts: SplitResult) -> bool:
    """Whether an http(s) URL's authority is just a host and a valid port (`AUTHORITY`), so the host cosmos
    shows is the host the browser goes to."""
    if not AUTHORITY.fullmatch(parts.netloc):
        return False
    try:
        port = parts.port
    except ValueError:
        return False
    return port != 0


def plain_url(uri: str) -> bool:
    """Whether `uri` is printable ASCII without backslashes and, for http(s), has a plain authority."""
    if not all("!" <= char <= "~" for char in uri) or "\\" in uri:
        return False
    parts = urlsplit(uri)
    return parts.scheme not in ("http", "https") or plain_authority(parts)


def is_loopback(uri: str) -> bool:
    parts = urlsplit(uri)
    return parts.scheme == "http" and (parts.hostname or "") in LOOPBACK_HOSTS and plain_url(uri)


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
    fragments. A URI is printable ASCII without backslashes, and an http(s) one has a plain authority
    (`plain_authority`), so the redirect host the consent page shows is where the browser goes.
    """
    if not isinstance(uri, str) or not uri or len(uri) > 2000:
        return "a redirect URI must be a URL"
    if not plain_url(uri):
        return (
            f"{uri!r}: a redirect URI is printable ASCII without backslashes, and its host a plain host name "
            "or address with an optional port (no user name, no escapes)"
        )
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


NOT_PUBLIC = "the client metadata document cannot be fetched from a public address"


def is_cimd(client_id: str) -> bool:
    """A `client_id` that is an https URL with a path names a Client ID Metadata Document."""
    parts = urlsplit(client_id)
    return parts.scheme == "https" and bool(parts.hostname) and parts.path not in ("", "/")


def resolve_host(host: str) -> list[str]:
    """Every address `host` resolves to (an IP literal resolves to itself)."""
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


NAT64 = ipaddress.ip_network("64:ff9b::/96")
"""The well-known NAT64 prefix: a host with NAT64 routing reaches the IPv4 address in the last 32 bits."""
IPV4_COMPATIBLE = ipaddress.ip_network("::/96")
"""The deprecated IPv4-compatible addresses `::a.b.c.d` (`::` and `::1` among them)."""
IPV4_TRANSLATED = ipaddress.ip_network("::ffff:0:0:0/96")
"""SIIT's IPv4-translated addresses `::ffff:0:a.b.c.d` (RFC 6145): a translator reaches the IPv4 address."""
GLOBAL_UNICAST = ipaddress.ip_network("2000::/3")
"""The only IPv6 block handed out as global unicast; anything outside it (site-local `fec0::/10`, unique
local, link-local, multicast, reserved) is never a public host."""


def is_public(address: str) -> bool:
    """Whether `address` is a public unicast address: allowed, not merely not refused. An IPv6 address that
    carries an IPv4 one (mapped, IPv4-translated, NAT64, IPv4-compatible, 6to4, Teredo) is judged by the IPv4
    address it reaches; any other IPv6 address must be global unicast (in `2000::/3`) and global by IANA's
    registry. An IPv4 address must be global by IANA's registry (not private, loopback, link-local, shared,
    reserved, ...) and not multicast."""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip in NAT64 or ip in IPV4_COMPATIBLE or ip in IPV4_TRANSLATED:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        elif ip.sixtofour is not None:
            ip = ip.sixtofour
        elif ip.teredo is not None:
            ip = ip.teredo[1]
        elif ip not in GLOBAL_UNICAST or ip.is_site_local:
            return False
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def public_addresses(host: str, resolve: Callable[[str], list[str]]) -> list[str]:
    """The addresses of `host`, all of them public; FetchError when one is not, or none resolves.

    The error says the same in every case, so an answer does not tell anyone how names resolve inside the
    server's network; the log has the reason."""
    try:
        addresses = resolve(host)
    except OSError:
        addresses = []
    if not addresses or not all(is_public(address) for address in addresses):
        log.info("client metadata host %s refused: %s", host, addresses or "does not resolve")
        raise FetchError(NOT_PUBLIC)
    return addresses


def _time_left(deadline: float, timeout: float | None, error: type[Exception]) -> float:
    """The timeout for the next network operation of a fetch that must end by `deadline`."""
    left = deadline - time.monotonic()
    if left <= 0:
        raise error("the request ran past its deadline")
    return left if timeout is None else min(timeout, left)


class _DeadlineStream(httpcore.NetworkStream):
    """A connection whose every read, write and TLS handshake ends by `deadline`, so a server that trickles
    its headers or body a byte at a time cannot stretch a fetch past it (httpx's timeouts are per read)."""

    def __init__(self, inner: httpcore.NetworkStream, deadline: float) -> None:
        self._inner = inner
        self._deadline = deadline

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self._inner.read(max_bytes, _time_left(self._deadline, timeout, httpcore.ReadTimeout))

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self._inner.write(buffer, _time_left(self._deadline, timeout, httpcore.WriteTimeout))

    def close(self) -> None:
        self._inner.close()

    def start_tls(
        self, ssl_context: ssl.SSLContext, server_hostname: str | None = None, timeout: float | None = None
    ) -> httpcore.NetworkStream:
        left = _time_left(self._deadline, timeout, httpcore.ConnectTimeout)
        return _DeadlineStream(self._inner.start_tls(ssl_context, server_hostname, left), self._deadline)

    def get_extra_info(self, info: str) -> Any:
        return self._inner.get_extra_info(info)


class _PublicOnlyBackend(httpcore.NetworkBackend):
    """Connects only to public addresses, checked at connection time, so a DNS answer that changes between
    the check and the request (DNS rebinding) cannot reach a private address. TLS still verifies the
    certificate against the URL's host name. With a `deadline` every connection ends by it
    (`_DeadlineStream`). `inner` is the backend that really connects (tests pass their own)."""

    def __init__(
        self,
        resolve: Callable[[str], list[str]],
        deadline: float | None = None,
        inner: httpcore.NetworkBackend | None = None,
    ) -> None:
        self._inner = inner or httpcore.SyncBackend()
        self._resolve = resolve
        self._deadline = deadline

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
        if self._deadline is not None:
            timeout = _time_left(self._deadline, timeout, httpcore.ConnectTimeout)
        stream = self._inner.connect_tcp(
            address, port, timeout=timeout, local_address=local_address, socket_options=socket_options
        )
        return stream if self._deadline is None else _DeadlineStream(stream, self._deadline)

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore.NetworkStream:
        raise httpcore.ConnectError("unix sockets are not allowed")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


class _DeadlineBackend(httpcore.NetworkBackend):
    """Connects to any address (a server the operator allowed on the local network), each connection ending
    by `deadline` (`_DeadlineStream`)."""

    def __init__(self, deadline: float, inner: httpcore.NetworkBackend | None = None) -> None:
        self._inner = inner or httpcore.SyncBackend()
        self._deadline = deadline

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.NetworkStream:
        timeout = _time_left(self._deadline, timeout, httpcore.ConnectTimeout)
        stream = self._inner.connect_tcp(
            host, port, timeout=timeout, local_address=local_address, socket_options=socket_options
        )
        return _DeadlineStream(stream, self._deadline)

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore.NetworkStream:
        raise httpcore.ConnectError("unix sockets are not allowed")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


@functools.cache
def _ssl_context() -> ssl.SSLContext:
    return httpx.create_ssl_context()


def guarded_transport(
    resolve: Callable[[str], list[str]] = resolve_host, deadline: float | None = None
) -> httpx.HTTPTransport:
    """An httpx transport that connects only to public addresses, each connection ending by `deadline`
    (`_PublicOnlyBackend`)."""
    transport = httpx.HTTPTransport()
    # httpx has no public option for the network backend; its pool is the documented httpcore one.
    transport._pool = httpcore.ConnectionPool(
        ssl_context=_ssl_context(), network_backend=_PublicOnlyBackend(resolve, deadline)
    )
    return transport


def deadline_transport(deadline: float) -> httpx.HTTPTransport:
    """An httpx transport that connects to any address, each connection ending by `deadline`
    (`_DeadlineBackend`): for servers the operator allowed on the local network."""
    transport = httpx.HTTPTransport()
    transport._pool = httpcore.ConnectionPool(
        ssl_context=_ssl_context(), network_backend=_DeadlineBackend(deadline)
    )
    return transport


class MetadataFetcher:
    """Fetches Client ID Metadata Documents for `fetch_client`.

    https only; every host (the document's and each redirect's) must resolve to public addresses only, which
    the transport checks again when it connects; at most `MAX_REDIRECTS` redirects; 16 KB; 5 seconds in all,
    from the first connection to the last byte however slowly the server answers (name lookups are bounded
    by the system resolver's own timeout). HTTP proxies from the environment are not used. Each fetch has
    its own transport, closed when it ends, so fetches running at the same time never share a connection.
    Tests pass a fixed `transport` (used as it is and never closed here) and their own `resolve`.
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
        self.transport = transport

    def fetch(self, url: str) -> tuple[dict[str, Any], int]:
        """The document at `url` and how long it may be cached (seconds, at most 24 hours)."""
        deadline = time.monotonic() + self.TIMEOUT
        client = httpx.Client(
            transport=self.transport or guarded_transport(self.resolve, deadline),
            timeout=self.TIMEOUT,
            follow_redirects=False,
            trust_env=False,
            headers={"Accept": "application/json", "User-Agent": "cosmos-oauth"},
        )
        try:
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
                except httpx.TimeoutException as exc:
                    raise FetchError("the client metadata document took longer than 5 seconds") from exc
                except httpx.HTTPError as exc:
                    raise FetchError(
                        f"could not fetch the client metadata document ({type(exc).__name__})"
                    ) from exc
            raise FetchError("too many redirects")
        finally:
            if self.transport is None:
                client.close()  # and the transport made for this fetch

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


def known_client(db: Session, client_id: str) -> OAuthClient | None:
    """The client `client_id` names, when cosmos knows it without fetching anything: a registered client, or a
    metadata document cached while fresh. None when its metadata document must be fetched (`fetch_client`).
    Raises OAuthError(`invalid_client`)."""
    if not client_id or len(client_id) > 2000:
        raise OAuthError("invalid_client", "missing or invalid client_id")
    row = db.scalar(select(OAuthClient).where(OAuthClient.client_id == client_id))
    if not is_cimd(client_id):
        if row is None or row.kind != "dcr":
            raise OAuthError("invalid_client", "unknown client_id; register the client first")
        return row
    if not plain_url(client_id):
        raise OAuthError("invalid_client", "a client_id URL must be printable ASCII with a plain host")
    if row is not None and row.expires_at is not None and row.expires_at > utcnow():
        return row
    return None


def fetch_client(db: Session, fetcher: MetadataFetcher, client_id: str) -> OAuthClient:
    """Fetch the metadata document `client_id` names (a URL `known_client` accepted), check it and store it:
    a new client, or the cached one updated. Call it with no transaction open, since the fetch takes up to 5
    seconds and must not hold a database connection meanwhile. Raises OAuthError(`invalid_client`)."""
    try:
        document, max_age = fetcher.fetch(client_id)
        fields = validate_cimd(client_id, document)
    except FetchError as exc:
        raise OAuthError("invalid_client", f"client metadata document {client_id}: {exc}") from exc
    now = utcnow()
    values = {
        "name": fields["name"],
        "logo_uri": fields["logo_uri"],
        "redirect_uris": fields["redirect_uris"],
        "application_type": fields["application_type"],
        "metadata": fields["metadata"],
        "fetched_at": now,
        "expires_at": now + timedelta(seconds=max_age),
    }
    # an upsert: another request may store the same document meanwhile
    table = OAuthClient.__table__
    row_id = db.scalar(
        insert(table)
        .values(client_id=client_id, kind="cimd", **values)
        .on_conflict_do_update(index_elements=["client_id"], set_=values)
        .returning(table.c.id)
    )
    return db.get_one(OAuthClient, row_id, populate_existing=True)


def register_client(db: Session, body: Any) -> tuple[OAuthClient, str | None]:
    """RFC 7591 dynamic registration: the new client and its secret (None for a public client). Only the
    known fields are kept (`REGISTRATION_FIELDS` and the checked ones).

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
        **{key: body[key] for key in REGISTRATION_FIELDS if key in body},
        "redirect_uris": uris,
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
    Raises OAuthError, which the caller sends back to the redirect URI when `has_approved`."""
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


UNUSED_CLIENT_AFTER = timedelta(days=1)
"""A client never used this long after it registered (or its metadata document was first fetched) is deleted:
registration is anonymous, and an authorization code lives 10 minutes."""


def purge_unused_clients(db: Session, now: datetime) -> int:
    """Delete clients that never got a token and have no grant, UNUSED_CLIENT_AFTER after they appeared; their
    codes go with them. Returns how many."""
    has_grant = select(OAuthGrant.id).where(OAuthGrant.client_id == OAuthClient.id).exists()
    result = db.execute(
        delete(OAuthClient).where(
            OAuthClient.last_used_at.is_(None),
            OAuthClient.created_at < now - UNUSED_CLIENT_AFTER,
            ~has_grant,
        )
    )
    return result.rowcount or 0


def has_approved(db: Session, client: OAuthClient, user_id: int) -> bool:
    """Whether the user approved the client before (a grant not revoked): only then does an error in an
    authorization request go back to the client's redirect URI rather than onto cosmos's error page, so
    cosmos sends nobody to an app they never approved (RFC 9700 4.11.2)."""
    approved = select(OAuthGrant.id).where(
        OAuthGrant.client_id == client.id, OAuthGrant.user_id == user_id, OAuthGrant.revoked_at.is_(None)
    )
    return db.scalar(approved.limit(1)) is not None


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


def issue_tokens(
    db: Session, settings: Settings, grant: OAuthGrant, scope: str | None = None
) -> tuple[dict[str, Any], str | None]:
    """A new access token for the grant, with `scope` when a refresh narrowed it (else the grant's), and a
    refresh token when the grant has `offline_access` (with the grant's scope, so a later refresh can ask
    for any of it again, RFC 6749 6). Returns the token response body and the refresh token's hash
    (flushes)."""
    now = utcnow()
    access = _random_token(ACCESS_PREFIX)
    narrowed = scope if scope is not None and scope != grant.scope else None
    db.add(
        OAuthToken(
            token_hash=hash_token(access),
            grant_id=grant.id,
            kind="access",
            expires_at=now + ACCESS_TTL,
            scope=narrowed,
        )
    )
    body: dict[str, Any] = {
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": int(ACCESS_TTL.total_seconds()),
        "scope": narrowed or grant.scope,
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
    db: Session,
    settings: Settings,
    client: OAuthClient,
    token: str | None,
    scope: str | None,
    resource: str | None,
) -> dict[str, Any]:
    """The `refresh_token` grant: rotate the refresh token. Presenting a refresh token that was already used
    revokes the whole grant (it may have been stolen). `scope` may narrow the new access token to part of
    the grant (unknown scopes are ignored, as at authorization; `cosmos:read` is always kept); `resource`,
    when given, must be the grant's. Raises OAuthError; commits a revocation itself."""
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
    if resource and check_resource(settings, resource) != grant.resource:
        raise OAuthError("invalid_target", "resource does not match the grant")
    narrowed = None
    if scope:
        asked = {name for name in scope.split() if name in SCOPES} | {READ}
        if not asked <= set(grant.scope.split()):
            raise OAuthError("invalid_scope", "a refresh cannot add scopes")
        narrowed = " ".join(name for name in SCOPES if name in asked)
    if grant.user.disabled:
        raise OAuthError("invalid_grant", "the user of this grant cannot sign in")
    now = utcnow()
    db.execute(delete(OAuthToken).where(OAuthToken.grant_id == grant.id, OAuthToken.expires_at <= now))
    body, refresh_hash = issue_tokens(db, settings, grant, narrowed)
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


def verify_access_token(db: Session, settings: Settings, token: str) -> OAuthToken | None:
    """The live access token for this server's `/mcp` (its `grant` and `granted_scope`), or None (unknown,
    expired, revoked, or for another resource). Records the grant's use (commits)."""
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
    return row
