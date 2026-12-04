"""Server hardening that has no other home: which proxies are believed about the client's address, HSTS on
https servers, the secret key's minimum length, and dev login's limits."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from cosmos import cli
from cosmos.api import auth as auth_api
from cosmos.config import PRIVATE_NETWORKS, Settings

LONG_KEY = "k" * 32


def _client_seen(trusted: str, peer: str, forwarded: str) -> str:
    """The client address a route sees for a request from `peer` that says `X-Forwarded-For: forwarded`."""
    seen: list[str] = []

    async def app(scope: dict, receive: Any, send: Any) -> None:
        seen.append(scope["client"][0])

    scope = {
        "type": "http",
        "scheme": "http",
        "client": (peer, 1234),
        "headers": [(b"x-forwarded-for", forwarded.encode())],
    }
    asyncio.run(ProxyHeadersMiddleware(app, trusted_hosts=trusted)(scope, None, None))  # type: ignore[arg-type]
    return seen[0]


def test_only_a_proxy_on_a_private_network_is_believed():
    default = Settings(_env_file=None, secret_key=LONG_KEY).forwarded_allow_ips
    assert default == PRIVATE_NETWORKS
    # The bundled Caddy (or Coolify's Traefik) on the Docker network passes the client's address on.
    assert _client_seen(default, "172.18.0.5", "203.0.113.9") == "203.0.113.9"
    # A client reaching the server directly cannot pick the address the per-IP limits count.
    assert _client_seen(default, "198.51.100.7", "10.0.0.1") == "198.51.100.7"
    # Behind a proxy that appends, a forged first entry is skipped too.
    assert _client_seen(default, "127.0.0.1", "6.6.6.6, 203.0.113.9") == "203.0.113.9"


def test_forwarded_allow_ips_is_checked_and_passed_to_uvicorn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    assert Settings(_env_file=None, secret_key=LONG_KEY, forwarded_allow_ips=" * ").forwarded_allow_ips == "*"
    # blob_dir: `serve` checks the store at start, and the default /data/blobs is not ours to write
    custom = Settings(
        _env_file=None, secret_key=LONG_KEY, forwarded_allow_ips="10.1.2.3, fd00::/8", blob_dir=tmp_path
    )
    assert custom.forwarded_allow_ips == "10.1.2.3,fd00::/8"
    with pytest.raises(ValueError, match="not an IP address or network"):
        Settings(_env_file=None, secret_key=LONG_KEY, forwarded_allow_ips="proxy.internal")
    ran: dict[str, Any] = {}
    monkeypatch.setattr(cli, "_settings", lambda: custom)
    monkeypatch.setattr(cli, "announce_setup", lambda settings: None)
    monkeypatch.setattr("uvicorn.run", lambda *args, **kwargs: ran.update(kwargs))
    assert CliRunner().invoke(cli.app, ["serve"]).exit_code == 0
    assert ran["forwarded_allow_ips"] == "10.1.2.3,fd00::/8" and ran["proxy_headers"] is True


def test_serve_warns_loudly_when_dev_login_is_on(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setattr(cli, "announce_setup", lambda settings: None)
    monkeypatch.setattr("uvicorn.run", lambda *args, **kwargs: None)
    for dev, warned in ((True, True), (False, False)):
        settings = Settings(_env_file=None, secret_key=LONG_KEY, dev_login=dev, blob_dir=tmp_path)
        monkeypatch.setattr(cli, "_settings", lambda settings=settings: settings)
        result = CliRunner().invoke(cli.app, ["serve"])
        assert result.exit_code == 0 and ("WARNING: COSMOS_DEV_LOGIN is on" in result.output) is warned


def test_hsts_only_on_https(make_app, settings: Settings):
    with TestClient(make_app(settings)) as plain:
        assert "strict-transport-security" not in plain.get("/healthz").headers
    secure = settings.model_copy(update={"public_url": "https://testserver", "dev_login": False})
    with TestClient(make_app(secure), base_url="https://testserver") as client:
        assert client.get("/healthz").headers["strict-transport-security"] == "max-age=31536000"


@pytest.mark.parametrize(
    "fields", [{}, {"public_url": "https://cosmos.example"}, {"dev_login": True, "github_client_id": "x"}]
)
def test_a_short_secret_key_is_refused(fields: dict[str, Any]):
    with pytest.raises(ValueError, match="at least 32"):
        Settings(_env_file=None, secret_key="changeme", **fields)
    assert Settings(_env_file=None, secret_key=LONG_KEY, **fields).secret_key == LONG_KEY


def test_a_local_dev_login_instance_may_keep_a_short_key():
    assert Settings(_env_file=None, secret_key="dev", dev_login=True).secret_key == "dev"


@pytest.mark.parametrize(
    ("host", "local"),
    [
        ("127.0.0.1", True),
        ("::1", True),
        ("172.18.0.1", True),  # the Docker gateway, for a browser on the host
        ("192.168.1.20", True),
        ("::ffff:10.0.0.4", True),
        ("8.8.8.8", False),
        ("2606:4700::1111", False),
        ("::ffff:8.8.8.8", False),
        # not an IP address (uvicorn passes an `X-Forwarded-For` entry on as it is): not local
        ("unknown", False),
        ("1.2.3.4:5", False),
        ("[2001:db8::1]", False),
        ("", False),
    ],
)
def test_dev_login_answers_only_local_clients(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, host, local
):
    class Peer:
        pass

    peer = Peer()
    peer.host = host  # type: ignore[attr-defined]
    request = type("R", (), {"client": peer})()
    assert auth_api.local_client(request) is local  # type: ignore[arg-type]


def test_a_client_without_an_address_is_local():
    """A Unix socket: uvicorn gives no client at all."""
    request = type("R", (), {"client": None})()
    assert auth_api.local_client(request) is True  # type: ignore[arg-type]


def test_dev_login_is_off_when_every_proxy_is_trusted(make_app, settings: Settings):
    """With COSMOS_FORWARDED_ALLOW_IPS=* any client names its own address in `X-Forwarded-For`."""
    trusting = settings.model_copy(update={"forwarded_allow_ips": "*"})
    with TestClient(make_app(trusting), client=("127.0.0.1", 5000)) as local:
        response = local.get("/auth/dev-login", params={"login": "dev"}, follow_redirects=False)
        assert response.status_code == 403 and "FORWARDED_ALLOW_IPS" in response.json()["detail"]


def test_dev_login_from_a_public_address_is_refused(make_app, settings: Settings):
    with TestClient(make_app(settings), client=("8.8.8.8", 5000)) as remote:
        response = remote.get("/auth/dev-login", params={"login": "eve", "site_admin": "true"})
        assert response.status_code == 403
    with TestClient(make_app(settings), client=("127.0.0.1", 5000)) as local:
        assert (
            local.get("/auth/dev-login", params={"login": "dev"}, follow_redirects=False).status_code == 302
        )
