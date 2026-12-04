"""`cosmos keys` and the trust lines of `cosmos doctor`, work package 26-B (docs/specs/26-signed-requests.md §4):
trusting a member's passkey against the real server with keys enrolled through the software authenticator,
every refusal, a server that lies about a key, one server's keys apart from another's, the file's mode and
atomic replacement, and a trust file that is not exactly right trusting nothing."""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable
from pathlib import Path

import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from support.webauthn_fake import Authenticator
from test_trust import LIFETIME, NOW, signed
from typer.testing import CliRunner

from cosmos import MIN_CLI_VERSION, cli, signing, trust
from cosmos.config import Settings
from cosmos.models import User
from cosmos.signing import b64url, b64url_decode


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Passkeys on: a server has them off unless COSMOS_PASSKEYS is set."""
    return settings.model_copy(update={"passkeys": True})


SERVER = "http://testserver"
OTHER = "https://other.example"
ANSI = re.compile(r"\x1b\[[0-9;]*m")


@pytest.fixture
def runner() -> CliRunner:
    return CliRunner()


@pytest.fixture(autouse=True)
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "config" / "cosmos" / "config.json"))
    path = tmp_path / "config" / "cosmos" / "trusted_keys.json"
    monkeypatch.setenv("COSMOS_TRUST_FILE", str(path))
    for var in ("COSMOS_URL", "COSMOS_TOKEN", "COSMOS_PROJECT"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(cli, "_interactive", lambda: False)
    cli._warn_outdated.cache_clear()
    return path


def fp(auth: Authenticator) -> str:
    return signing.fingerprint(auth.spki)


def enrol(client: TestClient, auth: Authenticator, name: str) -> None:
    options = client.post("/api/passkeys/options", json={})
    assert options.status_code == 200, options.text
    response = auth.register(b64url_decode(options.json()["challenge"]), origin=SERVER, rp_id="testserver")
    created = client.post("/api/passkeys", json={"name": name, "response": response})
    assert created.status_code == 201, created.text


class Server:
    """The real app, with daniel's two keys and sarah's one enrolled; the CLI talks to it as `token`'s
    owner."""

    def __init__(self, app: FastAPI, new_client: Callable[..., TestClient], db: Session, make_token) -> None:
        self.mac, self.yubikey, self.phone = Authenticator(41), Authenticator(42), Authenticator(43)
        daniel, sarah = new_client("daniel"), new_client("sarah", role="viewer")
        enrol(daniel, self.mac, "MacBook · Safari")
        enrol(daniel, self.yubikey, "YubiKey")
        enrol(sarah, self.phone, "Pixel")
        user = db.scalar(select(User).where(User.login == "daniel"))
        self.token = make_token(user)
        self.api = TestClient(app, base_url=SERVER)
        self.api.headers["Authorization"] = f"Bearer {self.token}"
        self.requests: list[str] = []
        self.api.event_hooks = {"request": [lambda r: self.requests.append(r.url.path)], "response": []}


@pytest.fixture
def server(app: FastAPI, new_client, db: Session, make_token, monkeypatch: pytest.MonkeyPatch) -> Server:
    found = Server(app, new_client, db, make_token)
    monkeypatch.setattr(cli, "_client", lambda url, token: found.api)
    return found


def keys(runner: CliRunner, *args: str, input: str | None = None):
    return runner.invoke(cli.app, ["keys", *args], input=input)


def run_trust(runner: CliRunner, server: Server, *args: str, input: str | None = None):
    return keys(runner, "trust", *args, "--url", SERVER, "--token", server.token, input=input)


def stored(path: Path) -> dict[str, list[str]]:
    doc = json.loads(path.read_text())
    return {
        f"{origin} {login}": [entry["fingerprint"] for entry in entries]
        for origin, logins in doc["servers"].items()
        for login, entries in logins.items()
    }


# --- trust ------------------------------------------------------------------------------------------------


def test_trust_ones_own_key_by_its_fingerprint(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    os.umask(0o022)
    result = runner.invoke(
        cli.app, ["keys", "trust", "daniel", fp(server.mac).lower(), "--url", SERVER, "--token", server.token]
    )
    assert result.exit_code == 0, result.output
    assert f"trusted {fp(server.mac)} (MacBook · Safari) for daniel on {SERVER}" in result.stdout
    assert trust.TRUST_HINT in result.stdout
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.mac)]}
    assert isolated_env.stat().st_mode & 0o777 == 0o600
    assert server.token not in result.output
    assert "/api/users/daniel/passkeys" in server.requests

    again = run_trust(runner, server, "daniel", fp(server.mac))
    assert again.exit_code == 0 and "already trusted" in again.stdout
    assert trust.TRUST_HINT not in again.stdout


def test_a_server_with_passkeys_off(
    runner: CliRunner,
    server: Server,
    isolated_env: Path,
    make_app: Callable[..., FastAPI],
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """COSMOS_PASSKEYS off (the server's default): the command stops with the server's reason, trusts
    nothing and writes no file."""
    off = TestClient(make_app(settings.model_copy(update={"passkeys": False})), base_url=SERVER)
    off.headers["Authorization"] = f"Bearer {server.token}"
    monkeypatch.setattr(cli, "_client", lambda url, token: off)
    result = run_trust(runner, server, "daniel", fp(server.mac))
    assert result.exit_code == 1
    assert "HTTP 404: passkeys are turned off on this server (COSMOS_PASSKEYS)" in ANSI.sub("", result.output)
    assert server.token not in result.output and not isolated_env.exists()


def test_without_login_it_is_the_tokens_own(
    runner: CliRunner, server: Server, isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert run_trust(runner, server, "daniel", fp(server.yubikey)).exit_code == 0
    cli.save_config({"url": SERVER, "token": server.token})
    monkeypatch.setattr(cli, "_interactive", lambda: True)
    result = keys(runner, "trust", input="y\n")
    assert result.exit_code == 0, result.output
    assert "/api/whoami" in server.requests
    assert f"Trust {fp(server.mac)} (MacBook · Safari) for daniel? [y/N]" in result.stdout
    assert f"{fp(server.yubikey)} (YubiKey)  (trusted)" in result.stdout  # not asked again
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.yubikey), fp(server.mac)]}


def test_trust_another_member_and_a_note(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    written = fp(server.phone).replace("0", "O").replace("1", "l").replace("-", " ")
    result = run_trust(runner, server, "Sarah", written, "--note", "read to me on a call")
    assert result.exit_code == 0, result.output
    assert f"trusted {fp(server.phone)} (Pixel) for sarah" in result.stdout
    entry = json.loads(isolated_env.read_text())["servers"][SERVER]["sarah"][0]
    assert entry["note"] == "read to me on a call" and entry["name"] == "Pixel"
    assert entry["public_key"] == b64url(server.phone.spki)


def test_a_login_is_asked_for_as_it_is_spelled(
    runner: CliRunner, server: Server, new_client, isolated_env: Path
) -> None:
    """Two accounts whose logins differ only in case (an old account and its renamed successor): the server
    tells them apart by the spelling, so the CLI sends the login as typed and never shows the other's keys."""
    old, current = Authenticator(91), Authenticator(92)
    enrol(new_client("rhea", "uploader"), old, "the old account's")
    enrol(new_client("Rhea", "uploader"), current, "Rhea's")
    result = run_trust(runner, server, "Rhea", fp(current))
    assert result.exit_code == 0, result.output
    assert "/api/users/Rhea/passkeys" in server.requests
    assert fp(old) not in result.output
    assert stored(isolated_env) == {f"{SERVER} rhea": [fp(current)]}  # filed under the lower-cased login


def test_a_login_never_holds_the_keys_of_two_accounts(
    runner: CliRunner, server: Server, new_client, isolated_env: Path
) -> None:
    """Trust here goes by the login in lower case, so the keys of `rhea` and `Rhea` would be one person's: a
    key is not added beside one the server does not list for the account asked about."""
    old, current = Authenticator(93), Authenticator(94)
    enrol(new_client("rhea", "uploader"), old, "the old account's")
    enrol(new_client("Rhea", "uploader"), current, "Rhea's")
    assert run_trust(runner, server, "Rhea", fp(current)).exit_code == 0
    refused = run_trust(runner, server, "rhea", fp(old))
    assert refused.exit_code == 1
    assert f"trusted here for rhea, but not among the keys {SERVER} lists for rhea:" in refused.stderr
    assert fp(current) in refused.stderr and "cosmos keys untrust rhea <fingerprint>" in refused.stderr
    assert "nothing was trusted" in refused.stderr
    assert stored(isolated_env) == {f"{SERVER} rhea": [fp(current)]}
    assert run_trust(runner, server, "Rhea", fp(current)).exit_code == 0  # already trusted: nothing to refuse

    verifier = trust.Verifier(
        SERVER,
        {"run": "r-7f3k2q"},
        owner="Rhea",
        max_lifetime=LIFETIME,
        nonce="AAECAwQFBgcICQoLDA0ODw",
        say=None,
        clock=lambda: NOW,
    )
    assert verifier.check(signed(current, author="Rhea", origin=SERVER)) is None
    assert verifier.check(signed(old, author="Rhea", origin=SERVER)) is not None
    assert verifier.check(signed(old, author="rhea", origin=SERVER)) is not None

    assert keys(runner, "untrust", "RHEA", fp(current), "--url", SERVER).exit_code == 0
    assert run_trust(runner, server, "rhea", fp(old)).exit_code == 0
    assert stored(isolated_env) == {f"{SERVER} rhea": [fp(old)]}


def test_a_key_removed_on_the_server_is_untrusted_before_another_is_trusted(
    runner: CliRunner, server: Server, new_client, isolated_env: Path
) -> None:
    assert run_trust(runner, server, "daniel", fp(server.mac)).exit_code == 0
    daniel = new_client("daniel")
    mac = next(k for k in daniel.get("/api/passkeys").json()["items"] if k["name"].startswith("MacBook"))
    assert daniel.delete(f"/api/passkeys/{mac['id']}").status_code == 204
    refused = run_trust(runner, server, "daniel", fp(server.yubikey))
    assert refused.exit_code == 1 and fp(server.mac) in refused.stderr
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.mac)]}
    assert keys(runner, "untrust", "daniel", fp(server.mac), "--url", SERVER).exit_code == 0
    assert run_trust(runner, server, "daniel", fp(server.yubikey)).exit_code == 0
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.yubikey)]}


@pytest.mark.parametrize("login", ["../whoami", "a/b", "rhea%2F..", "rh ea", "..", "rhea?project=x"])
def test_a_login_that_is_not_one_never_reaches_the_server(
    runner: CliRunner, server: Server, login: str
) -> None:
    result = run_trust(runner, server, login, fp(server.mac))
    assert result.exit_code != 0
    assert not any("passkeys" in path for path in server.requests)


def test_list_and_untrust_take_the_login_in_any_case(
    runner: CliRunner, server: Server, new_client, isolated_env: Path
) -> None:
    current = Authenticator(95)
    enrol(new_client("Rhea", "uploader"), current, "Rhea's")
    assert run_trust(runner, server, "  Rhea ", fp(current)).exit_code == 0
    assert "/api/users/Rhea/passkeys" in server.requests
    assert "rhea" in keys(runner, "list").stdout
    gone = keys(runner, "untrust", "RHEA", fp(current), "--url", SERVER)
    assert gone.exit_code == 0, gone.output
    assert stored(isolated_env) == {}


def test_a_fingerprint_that_matches_no_key_trusts_nothing(
    runner: CliRunner, server: Server, isolated_env: Path
) -> None:
    result = run_trust(runner, server, "daniel", fp(server.phone))
    assert result.exit_code == 1
    assert (
        f"none of daniel's keys has the fingerprint {fp(server.phone)}: nothing was trusted" in result.stderr
    )
    assert fp(server.mac) in result.stderr and fp(server.yubikey) in result.stderr
    assert not isolated_env.exists()


@pytest.mark.parametrize("form", ["groups", "quoted", "dashed"])
def test_a_fingerprint_typed_in_groups_trusts_and_untrusts(
    runner: CliRunner, server: Server, isolated_env: Path, form: str
) -> None:
    """docs/steering-keys.md: dashes and spaces do not matter, so `76t6 9pps nhdd hfny` unquoted is the
    fingerprint too (the words after the login are joined)."""
    groups = fp(server.mac).lower().split("-")
    typed = {"groups": groups, "quoted": [" ".join(groups)], "dashed": ["-".join(groups)]}[form]
    result = keys(runner, "trust", "daniel", *typed, "--url", SERVER, "--token", server.token)
    assert result.exit_code == 0, result.output
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.mac)]}
    result = keys(runner, "untrust", "daniel", *typed, "--url", SERVER)
    assert result.exit_code == 0, result.output
    assert f"untrusted {fp(server.mac)} (MacBook · Safari) for daniel" in result.stdout
    assert stored(isolated_env) == {}


def test_groups_short_of_a_whole_fingerprint_are_refused(
    runner: CliRunner, server: Server, isolated_env: Path
) -> None:
    groups = fp(server.mac).split("-")
    result = run_trust(runner, server, "daniel", *groups[:3])
    assert result.exit_code == 1 and "the whole fingerprint is needed" in result.stderr
    assert not isolated_env.exists() and server.requests == []
    assert run_trust(runner, server, "daniel", *groups).exit_code == 0
    result = keys(runner, "untrust", "daniel", *groups[:2], "--url", SERVER)
    assert result.exit_code == 1 and "the whole fingerprint is needed" in result.stderr
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.mac)]}
    result = run_trust(runner, server, "daniel", *groups, "XXXX")  # a word too many
    assert result.exit_code == 1 and "not a fingerprint" in result.stderr


@pytest.mark.parametrize("cut", [4, 9, 14, 18])
def test_a_prefix_or_the_short_form_is_refused(
    runner: CliRunner, server: Server, isolated_env: Path, cut: int
) -> None:
    result = run_trust(runner, server, "daniel", fp(server.mac)[:cut])
    assert result.exit_code == 1
    assert "the whole fingerprint is needed" in result.stderr
    assert not isolated_env.exists() and server.requests == []  # refused before asking the server

    result = run_trust(runner, server, "daniel", "K7QM-2XPA-9RTD-HW4U")
    assert result.exit_code == 1 and "not a fingerprint" in result.stderr


def test_no_prompt_without_a_terminal(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    result = run_trust(runner, server, "daniel", input="y\ny\n")
    assert result.exit_code == 1
    assert "not asking without a terminal" in result.stderr
    assert "cosmos keys trust daniel <fingerprint>" in result.stderr
    assert fp(server.mac) in result.stdout and "[y/N]" not in result.stdout
    assert not isolated_env.exists()


def test_prompt_per_key_defaults_to_no(
    runner: CliRunner, server: Server, isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(cli, "_interactive", lambda: True)
    result = run_trust(runner, server, "daniel", input="\ny\n")
    assert result.exit_code == 0, result.output
    assert f"Trust {fp(server.mac)} (MacBook · Safari) for daniel? [y/N]" in result.stdout
    assert f"Trust {fp(server.yubikey)} (YubiKey) for daniel? [y/N]" in result.stdout
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.yubikey)]}

    result = run_trust(runner, server, "sarah", input="n\n")
    assert result.exit_code == 0 and "nothing was trusted" in result.stdout


def test_there_is_no_yes_option(runner: CliRunner) -> None:
    command = next(c for c in cli.keys_app.registered_commands if c.name == "trust")
    import inspect

    assert not {"yes", "y", "force", "assume_yes"} & set(inspect.signature(command.callback).parameters)
    for flag in ("--yes", "-y", "--force"):
        result = keys(runner, "trust", "daniel", flag)
        assert result.exit_code == 2, flag
    helped = ANSI.sub("", keys(runner, "trust", "--help").stdout)
    assert "--yes" not in helped and "--note" in helped


def test_a_server_that_lies_is_caught(
    runner: CliRunner, isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The page showed daniel the fingerprint of key A; the server sends key B under A's fingerprint and a name
    with terminal escapes. The fingerprint compared and shown is the one computed from B's bytes."""
    a, b = Authenticator(51), Authenticator(52)
    item = {
        "fingerprint": fp(a),
        "public_key": b64url(b.spki),
        "alg": -7,
        "name": "Mac\x1b[2J\u202eBook",
        "created_at": "2026-11-12T10:00:00Z",
    }
    junk = {"fingerprint": fp(a), "public_key": b64url(b"\x30" * 91), "alg": -7, "name": "x"}
    who = {"login": "daniel", "project": None, "projects": [{"slug": "default", "role": "uploader"}]}
    token = "cos_abcdefgh_" + "q" * 32

    def invoke(*args: str, input: str | None = None):
        with respx.mock() as router:
            router.get(f"{OTHER}/api/whoami").respond(200, json=who)
            route = router.get(f"{OTHER}/api/users/daniel/passkeys").respond(
                200, json={"items": [item, junk]}
            )
            result = keys(runner, "trust", *args, "--url", OTHER, "--token", token, input=input)
            assert route.calls[0].request.url.params["project"] == "default"
        return result

    result = invoke("daniel", fp(a))
    assert result.exit_code == 1
    assert f"{fp(b)} (Mac[2JBook)" in result.stderr
    assert "nothing was trusted" in result.stderr
    assert "left out 1 item(s) the server sent that are not P-256 public keys" in result.stderr
    assert "\x1b" not in result.output and "\u202e" not in result.output
    assert not isolated_env.exists()

    monkeypatch.setattr(cli, "_interactive", lambda: True)
    result = invoke(input="n\n")
    assert f"Trust {fp(b)} (Mac[2JBook) for daniel? [y/N]" in result.stdout
    assert fp(a) not in result.output

    result = invoke(input="y\n")
    assert result.exit_code == 0, result.output
    assert stored(isolated_env) == {f"{OTHER} daniel": [fp(b)]}


def test_keys_are_kept_per_server(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    assert run_trust(runner, server, "daniel", fp(server.mac)).exit_code == 0
    trust.trust(OTHER, "daniel", trust.PublicKey(server.yubikey.spki, "other's"))
    assert trust.keys_for(SERVER, "daniel")[0].fingerprint == fp(server.mac)
    assert trust.keys_for(OTHER, "daniel")[0].fingerprint == fp(server.yubikey)
    assert trust.keys_for("https://third.example", "daniel") == []

    listed = keys(runner, "list")
    assert listed.exit_code == 0, listed.output
    text = listed.stdout
    assert (
        text.index(SERVER) < text.index(fp(server.mac)) < text.index(OTHER) < text.index(fp(server.yubikey))
    )

    result = keys(runner, "untrust", "daniel", fp(server.mac), "--url", OTHER)
    assert result.exit_code == 1 and "nothing was changed" in result.stderr
    assert trust.keys_for(SERVER, "daniel")


def test_the_file_is_replaced_atomically(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    old_umask = os.umask(0)
    try:
        assert run_trust(runner, server, "daniel", fp(server.mac)).exit_code == 0
        first = isolated_env.stat()
        assert first.st_mode & 0o777 == 0o600  # 0600 from creation, whatever the umask
        assert run_trust(runner, server, "daniel", fp(server.yubikey)).exit_code == 0
    finally:
        os.umask(old_umask)
    second = isolated_env.stat()
    assert second.st_ino != first.st_ino and second.st_mode & 0o777 == 0o600
    leftovers = {p.name for p in isolated_env.parent.iterdir()} - {
        "trusted_keys.json",
        "trusted_keys.json.lock",
    }
    assert leftovers == set()


def test_untrust_and_list(runner: CliRunner, server: Server, isolated_env: Path) -> None:
    empty = keys(runner, "list")
    assert empty.exit_code == 0 and f"no key is trusted: {isolated_env} does not exist" in empty.stdout
    for args in (("daniel", fp(server.mac)), ("daniel", fp(server.yubikey)), ("sarah", fp(server.phone))):
        assert run_trust(runner, server, *args).exit_code == 0

    listed = keys(runner, "list").stdout
    assert re.search(rf"    {fp(server.mac)}  MacBook · Safari  trusted \d{{4}}-\d\d-\d\dT[\d:]+Z", listed)
    assert "  sarah\n" in listed

    result = keys(runner, "untrust", "daniel", fp(server.mac)[:4], "--url", SERVER)
    assert result.exit_code == 1 and "the whole fingerprint is needed" in result.stderr
    result = keys(runner, "untrust", "daniel", fp(server.mac).lower(), "--url", SERVER)
    assert result.exit_code == 0, result.output
    assert f"untrusted {fp(server.mac)} (MacBook · Safari) for daniel on {SERVER}" in result.stdout
    assert trust.TRUST_HINT in result.stdout
    result = keys(runner, "untrust", "sarah", "--url", SERVER)
    assert result.exit_code == 0 and f"untrusted {fp(server.phone)} (Pixel) for sarah" in result.stdout
    assert stored(isolated_env) == {f"{SERVER} daniel": [fp(server.yubikey)]}
    result = keys(runner, "untrust", "sarah", "--url", SERVER)
    assert result.exit_code == 1 and "no key of sarah is trusted" in result.stderr


# --- a trust file that is not exactly right -----------------------------------------------------------------


def _refuse_by(kind: str, path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    if kind == "mode":
        path.chmod(0o644)
        return "(mode 644)"
    if kind == "symlink":
        real = path.with_name("real.json")
        path.rename(real)
        path.symlink_to(real)
        return "symbolic link"
    if kind == "owner":
        uid = path.stat().st_uid
        monkeypatch.setattr(os, "getuid", lambda: uid + 1)
        return "belongs to another user"
    if kind == "broken":
        path.write_text('{"schema": "cosmos.trust/1", "servers": {')
        return "it is not JSON"
    if kind == "schema":
        doc = json.loads(path.read_text())
        path.write_text(json.dumps(doc | {"schema": "cosmos.trust/0"}))
        return 'its schema is not "cosmos.trust/1"'
    raise AssertionError(kind)


@pytest.mark.skipif(os.name != "posix", reason="file modes, links and owners")
@pytest.mark.parametrize("kind", ["mode", "symlink", "owner", "broken", "schema"])
def test_a_refused_file_trusts_nothing(
    runner: CliRunner, server: Server, isolated_env: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    assert run_trust(runner, server, "daniel", fp(server.mac)).exit_code == 0
    words = _refuse_by(kind, isolated_env, monkeypatch)
    before = isolated_env.read_bytes() if kind != "symlink" else None

    found = trust.load()
    assert found.state == "refused" and words in found.reason
    assert trust.keys_for(SERVER, "daniel") == [] and trust.declared(SERVER, ["daniel"]) == {}

    listed = keys(runner, "list")
    assert listed.exit_code == 1 and words in listed.stderr and "fix or remove it first" in listed.stderr
    again = run_trust(runner, server, "daniel", fp(server.yubikey))
    assert again.exit_code == 1 and words in again.stderr
    assert server.requests.count("/api/whoami") == 1  # the second trust stopped before the server
    gone = keys(runner, "untrust", "daniel", "--url", SERVER)
    assert gone.exit_code == 1 and words in gone.stderr
    if before is not None:
        assert isolated_env.read_bytes() == before  # never written over


# --- doctor ---------------------------------------------------------------------------------------------------


def _doctor(runner: CliRunner):
    token = "cos_abcdefgh_" + "d" * 32
    who = {
        "login": "ada",
        "scope": "full",
        "project": None,
        "projects": [{"slug": "lab", "role": "uploader"}],
    }
    with respx.mock() as router:
        router.get(f"{OTHER}/healthz").respond(
            200, json={"ok": True, "version": "2.0.0", "min_cli": MIN_CLI_VERSION}
        )
        router.get(f"{OTHER}/api/whoami").respond(200, json=who)
        result = runner.invoke(cli.app, ["doctor", "--url", OTHER, "--token", token])
    assert token not in result.output
    return result, [line for line in result.stdout.splitlines() if line.split()[1:2] in (["trust"], ["keys"])]


def test_doctor_reports_the_trust_file(
    runner: CliRunner, isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result, lines = _doctor(runner)
    assert result.exit_code == 0, result.output
    assert lines == [f"ok    trust    no {isolated_env} (`cosmos keys trust` writes one): no key is trusted"]

    mac, phone = Authenticator(61), Authenticator(62)
    trust.trust(OTHER, "daniel", trust.PublicKey(mac.spki, "Mac"))
    trust.trust(OTHER, "sarah", trust.PublicKey(phone.spki, "Pixel"))
    trust.trust(SERVER, "daniel", trust.PublicKey(phone.spki, "Pixel"))
    result, lines = _doctor(runner)
    assert result.exit_code == 0, result.output
    assert lines == [
        f"ok    trust    {isolated_env}: 3 key(s) trusted",
        f"ok    keys     {SERVER}: daniel {fp(phone)}",
        f"ok    keys     {OTHER}: daniel {fp(mac)}; sarah {fp(phone)}",
    ]
    assert b64url(mac.spki) not in result.output

    isolated_env.chmod(0o640)
    result, lines = _doctor(runner)
    assert result.exit_code == 1
    assert lines[0].startswith(f"fail  trust    {isolated_env} is not used, so no key is trusted: group or")
    assert len(lines) == 1
