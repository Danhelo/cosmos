"""Passkeys on the server, work package 26-A (docs/specs/26-signed-requests.md §3, §5.3, §7, §8): enrolment and
each way it is refused, listing and removal, the members-only list of public keys for every caller type, what a
machine declares it trusts, the same-origin check, the strict CBOR reader, and the courtesy check of a signed
request against `user_passkeys`."""

from __future__ import annotations

import json
import logging
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from conftest import bearer, dev_login
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from support.webauthn_fake import AT, BE, BS, ED, UP, UV, Authenticator, cbor, request_of

from cosmos import oauth, passkeys, signing
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import OAuthClient, OAuthGrant, PasskeyChallenge, Run, User, UserPasskey
from cosmos.signing import b64url, b64url_decode
from cosmos.webauthn import RegistrationError, cbor_decode


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Passkeys on, and live runs for the run-key cases: a server has both off unless
    COSMOS_PASSKEYS and COSMOS_LIVE_RUNS are set."""
    return settings.model_copy(update={"passkeys": True, "live_runs": True})


ORIGIN = "http://testserver"
RP_ID = "testserver"
FAKE_SECRET = "sk-ant-api03-" + "f" * 40


def options(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/passkeys/options", json={})
    assert response.status_code == 200, response.text
    return response.json()


def enrol(client: TestClient, auth: Authenticator, name: str = "MacBook · Safari", **bad: Any):
    challenge = b64url_decode(options(client)["challenge"])
    response = auth.register(
        challenge, origin=bad.pop("origin", ORIGIN), rp_id=bad.pop("rp_id", RP_ID), **bad
    )
    return client.post("/api/passkeys", json={"name": name, "response": response})


def enrolled(client: TestClient, auth: Authenticator, name: str = "MacBook · Safari") -> dict[str, Any]:
    response = enrol(client, auth, name)
    assert response.status_code == 201, response.text
    return response.json()


def refused(response: Any, words: str) -> None:
    assert response.status_code == 422, response.text
    assert words in response.json()["detail"], response.json()["detail"]


def open_run(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/live-runs", json={"manifest": {"name": "live one"}})
    assert response.status_code == 201, response.text
    return response.json()


# --- enrolment ----------------------------------------------------------------------------------------------


def test_creation_options(uploader_client: TestClient, db: Session) -> None:
    opts = options(uploader_client)
    assert opts["rp"] == {"id": RP_ID, "name": "cosmos"}
    assert opts["pubKeyCredParams"] == [{"type": "public-key", "alg": -7}]
    assert opts["attestation"] == "none"
    assert opts["authenticatorSelection"] == {"residentKey": "preferred", "userVerification": "required"}
    assert opts["excludeCredentials"] == []
    assert opts["timeout"] == 300_000
    assert len(b64url_decode(opts["challenge"])) == 32
    uli = db.scalar(select(User).where(User.login == "uli"))
    handle = opts["user"]["id"]
    assert len(b64url_decode(handle)) == 32 and str(uli.id) not in handle and "uli" not in handle
    assert opts["user"]["name"] == "uli"
    assert options(uploader_client)["user"]["id"] == handle  # stable per person
    stored = db.scalars(select(PasskeyChallenge.challenge_hash)).all()
    assert b64url_decode(opts["challenge"]) not in stored  # only hashes are kept


def test_enrol_a_key(uploader_client: TestClient, db: Session) -> None:
    auth = Authenticator(1)
    key = enrolled(uploader_client, auth)
    assert set(key) == {"id", "name", "fingerprint", "backup_eligible", "created_at", "last_used_at"}
    assert key["fingerprint"] == signing.fingerprint(auth.spki)
    assert key["name"] == "MacBook · Safari" and key["backup_eligible"] is True
    assert key["last_used_at"] is None
    row = db.get(UserPasskey, key["id"])
    assert row.public_key == auth.spki and row.credential_id == auth.credential_id and row.alg == -7
    assert db.scalars(select(PasskeyChallenge)).all() == []  # used up
    assert uploader_client.get("/api/passkeys").json() == {"items": [key]}
    assert options(uploader_client)["excludeCredentials"] == [
        {"type": "public-key", "id": b64url(auth.credential_id)}
    ]
    device = enrolled(uploader_client, Authenticator(2, backup_eligible=False), "YubiKey")
    assert device["backup_eligible"] is False


@pytest.mark.parametrize(
    ("bad", "words"),
    [
        ({"origin": "http://evil.example"}, "origin does not match"),
        ({"origin": "https://testserver"}, "origin does not match"),
        ({"rp_id": "evil.example"}, "RP id hash does not match"),
        ({"client_type": "webauthn.get"}, "type is not webauthn.create"),
        ({"cross_origin": True}, "cross-origin"),
        ({"flags": UP | AT}, "user not verified"),
        ({"flags": UV | AT}, "user not present"),
        ({"flags": UP | UV}, "no attested credential"),
        ({"flags": UP | UV | AT | BS}, "backed up but not backup eligible"),
        ({"cose": {3: -8}}, "algorithm is not ES256"),
        ({"cose": {3: -257}}, "algorithm is not ES256"),
        ({"cose": {1: 3}}, "key type is not EC2"),
        ({"cose": {-1: 2}}, "curve is not P-256"),
        ({"cose": {-2: bytes(32), -3: bytes(32)}}, "not a point on P-256"),
        ({"cose": {-2: bytes(31)}}, "not 32 bytes"),
        ({"cose": {2: b"kid"}}, "labels"),
        ({"fmt": "packed"}, "format is not none"),
        ({"att_stmt": {"alg": -7}}, "with a statement"),
        ({"trailing": b"\x00"}, "bytes after the item"),
        ({"auth_data_trailing": b"\x00"}, "bytes after the last item"),
        ({"credential_id": b"x" * 1024, "raw_id": b"x" * 1024}, "longer than 1023 bytes"),
        ({"credential_id": b"other"}, "differs from rawId"),
        ({"extensions": [1]}, "extensions are not a map"),
    ],
    ids=lambda v: v if isinstance(v, str) else None,
)
def test_enrolment_refusals(
    uploader_client: TestClient, db: Session, bad: dict[str, Any], words: str
) -> None:
    if "cose" in bad:  # the authenticator's own key with one thing changed
        bad = {"cose": {**Authenticator(3).cose(), **bad["cose"]}}
    refused(enrol(uploader_client, Authenticator(3), **bad), words)
    assert db.scalars(select(UserPasskey)).all() == []
    assert db.scalars(select(PasskeyChallenge)).all() == []  # a refused attempt still uses the challenge up


def test_unknown_extensions_are_ignored(uploader_client: TestClient) -> None:
    assert (
        enrol(uploader_client, Authenticator(4), extensions={"credProtect": 2, "x-new": b"?"}).status_code
        == 201
    )


def test_challenges(uploader_client: TestClient, new_client: Callable[..., TestClient], db: Session) -> None:
    auth = Authenticator(5)
    never_given = auth.register(secrets.token_bytes(32), origin=ORIGIN, rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": never_given}), "challenge")

    challenge = b64url_decode(options(uploader_client)["challenge"])
    wrong = auth.register(challenge, origin="http://evil.example", rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": wrong}), "origin")
    right = auth.register(challenge, origin=ORIGIN, rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": right}), "challenge")

    challenge = b64url_decode(options(uploader_client)["challenge"])
    good = auth.register(challenge, origin=ORIGIN, rp_id=RP_ID)
    assert uploader_client.post("/api/passkeys", json={"name": "k", "response": good}).status_code == 201
    replay = Authenticator(6).register(challenge, origin=ORIGIN, rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": replay}), "challenge")

    challenge = b64url_decode(options(uploader_client)["challenge"])
    db.execute(update(PasskeyChallenge).values(expires_at=utcnow() - timedelta(seconds=1)))
    db.commit()
    late = Authenticator(7).register(challenge, origin=ORIGIN, rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": late}), "expired")

    other = new_client("vera", "viewer")
    theirs = b64url_decode(options(other)["challenge"])
    stolen = Authenticator(8).register(theirs, origin=ORIGIN, rp_id=RP_ID)
    refused(uploader_client.post("/api/passkeys", json={"name": "k", "response": stolen}), "challenge")
    assert other.post("/api/passkeys", json={"name": "k", "response": stolen}).status_code == 201


def test_open_challenges_are_capped(uploader_client: TestClient, db: Session) -> None:
    for _ in range(passkeys.MAX_OPEN_CHALLENGES + 3):
        options(uploader_client)
    assert len(db.scalars(select(PasskeyChallenge)).all()) == passkeys.MAX_OPEN_CHALLENGES


def test_at_most_ten_keys_and_no_duplicates(uploader_client: TestClient) -> None:
    first = Authenticator(10)
    enrolled(uploader_client, first)
    refused(enrol(uploader_client, first), "already enrolled")
    for i in range(1, passkeys.MAX_KEYS):
        enrolled(uploader_client, Authenticator(10 + i), f"key {i}")
    eleventh = uploader_client.post("/api/passkeys/options", json={})
    assert eleventh.status_code == 422 and "at most 10" in eleventh.json()["detail"]
    key_id = uploader_client.get("/api/passkeys").json()["items"][0]["id"]
    assert uploader_client.delete(f"/api/passkeys/{key_id}").status_code == 204
    enrolled(uploader_client, Authenticator(30))
    assert uploader_client.post("/api/passkeys/options", json={}).status_code == 422


def test_name_is_checked(uploader_client: TestClient) -> None:
    refused(enrol(uploader_client, Authenticator(40), name=f"key {FAKE_SECRET}"), "secret matching pattern")
    assert FAKE_SECRET not in enrol(uploader_client, Authenticator(40), name=f"k {FAKE_SECRET}").text
    assert enrol(uploader_client, Authenticator(40), name="   ").status_code == 422
    assert enrol(uploader_client, Authenticator(40), name="x" * 101).status_code == 422


def test_rate_limited(uploader_client: TestClient, app: FastAPI) -> None:
    app.state.passkey_limiter.limit = 2
    assert uploader_client.post("/api/passkeys/options", json={}).status_code == 200
    assert uploader_client.post("/api/passkeys/options", json={}).status_code == 200
    third = uploader_client.post("/api/passkeys/options", json={})
    assert third.status_code == 429 and "Retry-After" in third.headers


# --- listing and removal ------------------------------------------------------------------------------------


def test_list_and_remove(uploader_client: TestClient, viewer_client: TestClient, db: Session) -> None:
    mine = enrolled(uploader_client, Authenticator(50))
    theirs = enrolled(viewer_client, Authenticator(51))
    assert [k["id"] for k in uploader_client.get("/api/passkeys").json()["items"]] == [mine["id"]]
    assert uploader_client.delete(f"/api/passkeys/{theirs['id']}").status_code == 404
    assert uploader_client.delete(f"/api/passkeys/{mine['id']}").status_code == 204
    assert uploader_client.get("/api/passkeys").json() == {"items": []}
    assert uploader_client.delete(f"/api/passkeys/{mine['id']}").status_code == 404
    db.expire_all()
    assert db.get(UserPasskey, mine["id"]).revoked_at is not None  # kept, so it is never accepted again
    refused(enrol(uploader_client, Authenticator(50)), "already enrolled")


def test_session_only(
    uploader_client: TestClient,
    client: TestClient,
    make_user: Callable[..., User],
    make_token: Callable[..., str],
) -> None:
    key = enrolled(uploader_client, Authenticator(60))
    token = make_token(make_user("uli"))
    calls = [
        ("post", "/api/passkeys/options", {}),
        ("post", "/api/passkeys", {"name": "k", "response": {}}),
        ("get", "/api/passkeys", None),
        ("delete", f"/api/passkeys/{key['id']}", None),
    ]
    for method, path, body in calls:
        kwargs = {"json": body} if body is not None else {}
        assert getattr(client, method)(path, **kwargs).status_code == 401, path
        response = getattr(client, method)(path, headers=bearer(token), **kwargs)
        assert response.status_code == 403, path
        assert "session" in response.json()["detail"]


def test_off_unless_switched_on(
    make_app: Callable[..., FastAPI], settings: Settings, uploader_client: TestClient, db: Session
) -> None:
    """COSMOS_PASSKEYS is off by default (the web app cannot enrol a key yet); off, every route answers 404
    before any other check, to a session and a run key alike, and changes nothing."""
    assert Settings.model_fields["passkeys"].default is False
    key = enrolled(uploader_client, Authenticator(62))
    run = open_run(uploader_client)
    off = TestClient(make_app(settings.model_copy(update={"passkeys": False})))
    dev_login(off, "uli", "uploader")
    calls = [
        ("post", "/api/passkeys/options", {}, {}),
        ("post", "/api/passkeys", {"name": "k", "response": {}}, {}),
        ("get", "/api/passkeys", None, {}),
        ("delete", f"/api/passkeys/{key['id']}", None, {}),
        ("get", "/api/users/uli/passkeys?project=default", None, {}),
        ("get", "/api/users/uli/passkeys?project=default", None, bearer(run["run_key"])),
        ("post", "/api/passkeys/trusted", {"fingerprints": [key["fingerprint"]], "machine": "m"}, {}),
        (
            "post",
            "/api/passkeys/trusted",
            {"fingerprints": [key["fingerprint"]], "machine": "m"},
            bearer(run["run_key"]),
        ),
    ]
    for method, path, body, headers in calls:
        kwargs = {"json": body} if body is not None else {}
        response = getattr(off, method)(path, headers=headers, **kwargs)
        assert response.status_code == 404, (method, path)
        assert response.json()["detail"] == "passkeys are turned off on this server (COSMOS_PASSKEYS)"
    db.expire_all()
    row = db.get(UserPasskey, key["id"])
    assert row.revoked_at is None and row.declared_at is None


def test_same_origin_check(uploader_client: TestClient) -> None:
    key = enrolled(uploader_client, Authenticator(61))
    evil = {"Origin": "https://evil.example"}
    assert uploader_client.post("/api/passkeys/options", json={}, headers=evil).status_code == 403
    assert (
        uploader_client.post("/api/passkeys", json={"name": "k", "response": {}}, headers=evil).status_code
        == 403
    )
    assert uploader_client.delete(f"/api/passkeys/{key['id']}", headers=evil).status_code == 403
    site = {"Sec-Fetch-Site": "cross-site"}
    assert uploader_client.post("/api/passkeys/options", json={}, headers=site).status_code == 403
    same = {"Origin": ORIGIN}
    assert uploader_client.post("/api/passkeys/options", json={}, headers=same).status_code == 200


# --- a member's public keys ----------------------------------------------------------------------------------


@pytest.fixture
def team(
    new_client: Callable[..., TestClient], make_project: Callable[..., Any], make_user: Callable[..., User]
) -> dict[str, Any]:
    make_project("beta")
    uli = new_client("uli", "uploader")
    keys = [enrolled(uli, Authenticator(70), "MacBook"), enrolled(uli, Authenticator(71), "YubiKey")]
    assert uli.delete(f"/api/passkeys/{keys[1]['id']}").status_code == 204
    outsider = new_client("otto", "uploader", "beta")
    enrolled(outsider, Authenticator(72), "Otto's")
    return {"uli": uli, "key": keys[0], "outsider": outsider, "vera": new_client("vera", "viewer")}


def test_members_list_public_halves(team: dict[str, Any], make_user: Callable[..., User], make_token) -> None:
    response = team["vera"].get("/api/users/uli/passkeys", params={"project": "default"})
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert len(items) == 1  # the removed key is left out
    item = items[0]
    assert set(item) == {"fingerprint", "public_key", "alg", "name", "created_at"}
    assert item["public_key"] == b64url(Authenticator(70).spki) and item["alg"] == -7
    assert item["fingerprint"] == signing.fingerprint(b64url_decode(item["public_key"]))
    assert b64url(Authenticator(70).credential_id) not in response.text
    assert (
        team["vera"].get("/api/users/ULI/passkeys", params={"project": "default"}).json() == response.json()
    )

    token = make_token(make_user("vera", "viewer"))
    with_token = team["uli"].get(
        "/api/users/uli/passkeys", params={"project": "default"}, headers=bearer(token)
    )
    assert with_token.status_code == 200 and with_token.json() == response.json()


def test_members_list_of_logins_that_differ_only_in_case(
    new_client: Callable[..., TestClient], make_user: Callable[..., User], db: Session
) -> None:
    """`users.login` is unique as spelled, so `rhea` and `Rhea` can be two accounts (a GitHub login renamed
    away and taken by another account in another case). The account spelled as asked wins, else the only one
    that matches without case; several and none exact is ambiguous and lists nobody's keys."""
    rhea = enrolled(new_client("rhea", "uploader"), Authenticator(81), "rhea's key")
    vera = new_client("vera", "viewer")

    def listed(login: str) -> Any:
        return vera.get(f"/api/users/{login}/passkeys", params={"project": "default"})

    assert [k["fingerprint"] for k in listed("RHEA").json()["items"]] == [rhea["fingerprint"]]  # the only one
    capital = enrolled(new_client("Rhea", "uploader"), Authenticator(82), "Rhea's key")
    assert sorted(db.scalars(select(User.login).where(User.login.in_(["rhea", "Rhea"])))) == ["Rhea", "rhea"]
    assert [k["fingerprint"] for k in listed("Rhea").json()["items"]] == [capital["fingerprint"]]
    assert [k["fingerprint"] for k in listed("rhea").json()["items"]] == [rhea["fingerprint"]]
    ambiguous = listed("RHEA")
    assert ambiguous.status_code == 404 and rhea["fingerprint"] not in ambiguous.text
    make_user("Rhea", "uploader", disabled=True)  # the exact spelling still wins, and is no member now
    assert listed("Rhea").status_code == 404


def test_members_list_refusals(
    team: dict[str, Any],
    client: TestClient,
    make_user: Callable[..., User],
    make_token: Callable[..., str],
    new_client: Callable[..., TestClient],
    db: Session,
    settings: Settings,
) -> None:
    path, params = "/api/users/uli/passkeys", {"project": "default"}
    not_member = team["vera"].get("/api/users/otto/passkeys", params=params)
    nobody = team["vera"].get("/api/users/nobody-here/passkeys", params=params)
    assert not_member.status_code == nobody.status_code == 404
    assert not_member.json() == nobody.json()
    assert team["outsider"].get(path, params=params).status_code == 404  # the caller is not a member
    assert team["vera"].get(path, params={"project": "beta"}).status_code == 404
    assert team["vera"].get(path).status_code == 422

    upload_token = make_token(make_user("vera", "viewer"), scope="upload")
    assert client.get(path, params=params, headers=bearer(upload_token)).status_code == 403
    assert client.get(path, params=params).status_code == 401  # anonymous, as a share-link visitor is

    agent = team["uli"].post("/api/projects/default/agents", json={"handle": "triage", "runner": "bridge"})
    assert agent.status_code == 201, agent.text
    agent_token = agent.json()["token"]
    assert client.get(path, params=params, headers=bearer(agent_token)).status_code == 401

    vera = db.scalar(select(User).where(User.login == "vera"))
    app_client = OAuthClient(
        client_id="dcr_passkeys", kind="dcr", name="Codex", redirect_uris=[], client_metadata={}
    )
    db.add(app_client)
    db.flush()
    grant = OAuthGrant(
        client_id=app_client.id, user_id=vera.id, scope="cosmos:read", resource=settings.mcp_url
    )
    db.add(grant)
    db.flush()
    body, _ = oauth.issue_tokens(db, settings, grant)
    db.commit()
    assert client.get(path, params=params, headers=bearer(body["access_token"])).status_code == 401

    admin = new_client("ada", "admin")
    assert (
        admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}}).status_code
        == 200
    )
    db.add(Run(slug="shared-run", project_id=1, status="ready", name="shared-run"))
    db.commit()
    link = admin.post("/api/share-links", json={"target_type": "run", "target_id": "shared-run"})
    assert link.status_code == 201, link.text
    share = link.json()["token"]
    assert client.get(path, params=params, headers=bearer(share)).status_code == 401
    assert client.get(f"/api/shared/{share}/users/uli/passkeys", params=params).status_code == 404


def test_members_list_with_a_run_key(team: dict[str, Any], client: TestClient, db: Session) -> None:
    run = open_run(team["uli"])
    keyed = bearer(run["run_key"])
    response = client.get("/api/users/uli/passkeys", params={"project": "default"}, headers=keyed)
    assert response.status_code == 200 and len(response.json()["items"]) == 1
    assert client.get("/api/users/vera/passkeys", params={"project": "default"}, headers=keyed).json() == {
        "items": []
    }
    assert client.get("/api/users/uli/passkeys", params={"project": "beta"}, headers=keyed).status_code == 404
    assert (
        client.get("/api/users/otto/passkeys", params={"project": "default"}, headers=keyed).status_code
        == 404
    )
    bad = bearer("cosk_abcdefgh_" + "x" * 32)
    assert (
        client.get("/api/users/uli/passkeys", params={"project": "default"}, headers=bad).status_code == 401
    )


# --- what a machine trusts -----------------------------------------------------------------------------------


def test_trusted(team: dict[str, Any], client: TestClient, db: Session, make_user, make_token) -> None:
    run = open_run(team["uli"])
    keyed = bearer(run["run_key"])
    mine = team["key"]["fingerprint"]
    otto = signing.fingerprint(Authenticator(72).spki)
    body = {"fingerprints": [mine.lower().replace("-", ""), otto, "garbage", ""], "machine": "lab-box"}
    response = client.post("/api/passkeys/trusted", json=body, headers=keyed)
    assert response.status_code == 204, response.text
    db.expire_all()
    rows = {row.fingerprint: row for row in db.scalars(select(UserPasskey))}
    assert rows[mine].declared_machine == "lab-box" and rows[mine].declared_at is not None
    assert rows[otto].declared_at is None and rows[otto].declared_machine is None  # not a member: ignored
    # informational only: listing does not show it as trust, and nothing else changed
    assert rows[mine].revoked_at is None and rows[mine].last_used_at is None

    assert (
        client.post(
            "/api/passkeys/trusted", json={"fingerprints": [], "machine": "x"}, headers=keyed
        ).status_code
        == 204
    )
    leaky = client.post(
        "/api/passkeys/trusted", json={"fingerprints": [mine], "machine": FAKE_SECRET}, headers=keyed
    )
    assert leaky.status_code == 422 and FAKE_SECRET[13:] not in leaky.text
    assert "pattern" in leaky.json()["detail"]
    long = client.post(
        "/api/passkeys/trusted", json={"fingerprints": [mine], "machine": "m" * 101}, headers=keyed
    )
    assert long.status_code == 422
    many = client.post(
        "/api/passkeys/trusted", json={"fingerprints": [mine] * 101, "machine": "m"}, headers=keyed
    )
    assert many.status_code == 422

    assert team["uli"].post("/api/passkeys/trusted", json=body).status_code == 401  # a session
    token = make_token(make_user("uli"))
    assert client.post("/api/passkeys/trusted", json=body, headers=bearer(token)).status_code == 401


# --- nothing sensitive -----------------------------------------------------------------------------------------


def test_nothing_sensitive_in_responses_or_logs(
    uploader_client: TestClient, client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    auth = Authenticator(80)
    opts = options(uploader_client)
    challenge = b64url_decode(opts["challenge"])
    response = auth.register(challenge, origin="http://evil.example", rp_id=RP_ID)
    texts = [uploader_client.post("/api/passkeys", json={"name": "k", "response": response}).text]
    good = enrolled(uploader_client, auth)
    texts += [json.dumps(good), uploader_client.get("/api/passkeys").text]
    texts.append(enrol(uploader_client, auth).text)  # already enrolled
    run = open_run(uploader_client)
    texts.append(
        client.post(
            "/api/passkeys/trusted", json={"fingerprints": [], "machine": "m"}, headers=bearer(run["run_key"])
        ).text
    )
    secrets_seen = [
        b64url(auth.credential_id),
        b64url(auth.spki),
        opts["challenge"],
        response["response"]["attestationObject"][:40],
        run["run_key"],
    ]
    for text in [*texts, caplog.text]:
        for secret in secrets_seen:
            assert secret not in text


# --- the CBOR reader ------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "data",
    [
        b"\x5f\x41\x00\xff",  # an indefinite-length byte string
        b"\xbf\x01\x02\xff",  # an indefinite-length map
        b"\x18\x01",  # 1 in a two-byte head
        b"\x19\x00\x10",  # 16 in a three-byte head
        b"\xc2\x41\x01",  # a tag
        b"\xf9\x3c\x00",  # a half float
        b"\xfb" + bytes(8),  # a double
        b"\xa2\x01\x01\x01\x02",  # a key twice
        b"\xa1\x41\x00\x01",  # a byte-string key
        b"\x01\x00",  # bytes after the item
        b"\x42\x00",  # truncated
        b"\x63\xff\xfe\xfd",  # text that is not UTF-8
        b"\xf7",  # undefined
        b"\x81" * 20 + b"\x00",  # too deep
    ],
)
def test_cbor_is_strict(data: bytes) -> None:
    with pytest.raises(RegistrationError):
        cbor_decode(data)


def test_cbor_reads_what_webauthn_sends() -> None:
    value = {"fmt": "none", "attStmt": {}, "authData": b"\x01\x02", 1: -7, -1: [True, False, None]}
    assert cbor_decode(cbor(value)) == value
    assert cbor_decode(cbor(2**40)) == 2**40


# --- the origin and the RP id ----------------------------------------------------------------------------------


def test_origin_and_rp_id_come_from_public_url(settings: Settings) -> None:
    for url, origin, rp in [
        ("https://cosmos.example.org", "https://cosmos.example.org", "cosmos.example.org"),
        ("https://cosmos.example.org:443/sub", "https://cosmos.example.org", "cosmos.example.org"),
        ("http://localhost:8000", "http://localhost:8000", "localhost"),
        ("https://Cosmos.Example.org:8443", "https://cosmos.example.org:8443", "cosmos.example.org"),
    ]:
        custom = settings.model_copy(update={"public_url": url})
        assert passkeys.public_origin(custom) == origin
        assert passkeys.rp_id(custom) == rp


# --- the courtesy check of a signed request (§5.3) ----------------------------------------------------------------


def test_check_request(uploader_client: TestClient, db: Session, settings: Settings) -> None:
    mac, yubikey, unknown = Authenticator(90), Authenticator(91), Authenticator(92)
    mac_key, yubikey_key = enrolled(uploader_client, mac), enrolled(uploader_client, yubikey, "YubiKey")
    nonce = b64url(bytes(16))
    now = datetime(2026, 11, 12, 10, 5, tzinfo=UTC)
    env = signing.envelope(
        origin=ORIGIN,
        target={"run": "abc"},
        nonce=nonce,
        id="6f1e2d3c-4b5a-4968-8776-655443322110",
        kind="note",
        payload={"text": "hello"},
        author="uli",
        created_at="2026-11-12T10:00:00Z",
        expires_at="2026-11-12T10:15:00Z",
    )

    def check(auth: Authenticator, declared: dict[str, list[str]], **context: Any) -> str | None:
        kwargs = {
            "target": {"run": "abc"},
            "nonce": nonce,
            "declared": declared,
            "allowed_authors": {"uli"},
            "now": now,
            "seen_ids": set(),
            "max_lifetime": timedelta(minutes=15),
            **context,
        }
        return passkeys.check_request(db, settings, request_of(env, auth.sign(env)), **kwargs)

    declared = {"uli": [mac_key["fingerprint"]]}
    assert check(mac, declared) is None
    db.commit()
    assert db.get(UserPasskey, mac_key["id"]).last_used_at == now
    assert check(mac, {}) == signing.KEY_NOT_TRUSTED
    assert check(yubikey, declared) == signing.KEY_NOT_TRUSTED  # enrolled, not declared by the target
    assert check(unknown, declared) == signing.SIGNATURE_MISMATCH
    assert check(mac, {"uli": [mac_key["fingerprint"].lower()]}) is None
    assert check(mac, declared, nonce=b64url(b"\x02" * 16)) == signing.SIGNATURE_MISMATCH
    assert check(mac, declared, allowed_authors=set()) == signing.NOT_ALLOWED
    assert check(mac, declared, seen_ids={env["id"]}) == signing.REPLAYED
    assert check(mac, {"uli": [mac_key["fingerprint"], yubikey_key["fingerprint"]]}) is None
    assert uploader_client.delete(f"/api/passkeys/{mac_key['id']}").status_code == 204
    db.expire_all()
    assert check(mac, declared) == signing.KEY_NOT_TRUSTED  # removed from cosmos


def test_check_request_compares_logins_without_case(
    uploader_client: TestClient, db: Session, settings: Settings
) -> None:
    """GitHub logins ignore case: the machine declares them lower-cased (`trust.Verifier.declared`), the
    server keeps them as GitHub spells them, and a request may carry either."""
    mac = Authenticator(93)
    mac_key = enrolled(uploader_client, mac)
    user = db.scalar(select(User).where(User.login == "uli"))
    user.login = "Uli"
    db.commit()
    nonce = b64url(bytes(16))
    for author, declared in [("Uli", "uli"), ("uli", "uli"), ("Uli", "Uli"), ("uli", "ULI")]:
        env = signing.envelope(
            origin=ORIGIN,
            target={"run": "abc"},
            nonce=nonce,
            id="6f1e2d3c-4b5a-4968-8776-655443322111",
            kind="note",
            payload={"text": "hello"},
            author=author,
            created_at="2026-11-12T10:00:00Z",
            expires_at="2026-11-12T10:15:00Z",
        )
        reason = passkeys.check_request(
            db,
            settings,
            request_of(env, mac.sign(env)),
            target={"run": "abc"},
            nonce=nonce,
            declared={declared: [mac_key["fingerprint"]]},
            allowed_authors={author},
            now=datetime(2026, 11, 12, 10, 5, tzinfo=UTC),
            seen_ids=set(),
            max_lifetime=timedelta(minutes=15),
        )
        assert reason is None, (author, declared, reason)


def test_check_request_of_logins_that_differ_only_in_case(
    new_client: Callable[..., TestClient], db: Session, settings: Settings
) -> None:
    """Two accounts whose logins differ only in case: a request is checked against the keys of the account
    spelled as its author, and an author that matches several without case and none exactly is not trusted."""
    rhea, capital = Authenticator(94), Authenticator(95)
    rhea_key = enrolled(new_client("rhea", "uploader"), rhea)
    capital_key = enrolled(new_client("Rhea", "uploader"), capital)
    nonce = b64url(bytes(16))
    declared = {"rhea": [rhea_key["fingerprint"], capital_key["fingerprint"]]}

    def check(author: str, auth: Authenticator) -> str | None:
        env = signing.envelope(
            origin=ORIGIN,
            target={"run": "abc"},
            nonce=nonce,
            id="6f1e2d3c-4b5a-4968-8776-655443322112",
            kind="note",
            payload={"text": "hello"},
            author=author,
            created_at="2026-11-12T10:00:00Z",
            expires_at="2026-11-12T10:15:00Z",
        )
        return passkeys.check_request(
            db,
            settings,
            request_of(env, auth.sign(env)),
            target={"run": "abc"},
            nonce=nonce,
            declared=declared,
            allowed_authors={author},
            now=datetime(2026, 11, 12, 10, 5, tzinfo=UTC),
            seen_ids=set(),
            max_lifetime=timedelta(minutes=15),
        )

    assert check("rhea", rhea) is None and check("Rhea", capital) is None
    assert check("Rhea", rhea) == signing.SIGNATURE_MISMATCH  # rhea's key is not Rhea's
    assert check("rhea", capital) == signing.SIGNATURE_MISMATCH
    assert check("RHEA", rhea) == signing.KEY_NOT_TRUSTED  # ambiguous: nobody's keys
    assert check("RHEA", capital) == signing.KEY_NOT_TRUSTED


def test_sweep_challenges(uploader_client: TestClient, db: Session) -> None:
    options(uploader_client)
    options(uploader_client)
    assert passkeys.sweep_challenges(db, utcnow()) == 0
    assert passkeys.sweep_challenges(db, utcnow() + passkeys.CHALLENGE_LIFETIME) == 2
    assert db.scalars(select(PasskeyChallenge)).all() == []


def test_flags_constants_match() -> None:
    from cosmos import webauthn

    assert (webauthn.AT, webauthn.ED, webauthn.BE, webauthn.BS) == (AT, ED, BE, BS)
