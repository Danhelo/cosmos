"""Trust on the machine, work package 26-B (docs/specs/26-signed-requests.md §4, §5.2): the trust file read
strictly and written atomically (`cosmos.trust`), and the `Verifier` a live run's plugin or a runner checks
signed requests with, against the shared vectors and fresh signatures from the software authenticator."""

from __future__ import annotations

import json
import multiprocessing
import os
import random
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from support.webauthn_fake import Authenticator, request_of

from cosmos import signing, trust
from cosmos.signing import b64url_decode

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "signing" / "vectors.json").read_text())
ORIGIN = "https://cosmos.example"
OTHER = "https://other.example"
RUN = {"run": "r-7f3k2q"}
NOW = datetime(2026, 11, 12, 10, 5, tzinfo=UTC)
LIFETIME = timedelta(minutes=15)


@pytest.fixture(autouse=True)
def trust_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "config" / "cosmos" / "trusted_keys.json"
    monkeypatch.setenv("COSMOS_TRUST_FILE", str(path))
    return path


def vector_key(name: str) -> trust.PublicKey:
    key = VECTORS["keys"][name]
    return trust.PublicKey(b64url_decode(key["public_key"]), name)


def trust_vectors(origin: str, trusted: dict[str, list[str]]) -> None:
    for login, names in trusted.items():
        for name in names:
            trust.trust(origin, login, vector_key(name))


def make_verifier(lines: list[str] | None = None, **kwargs: Any) -> trust.Verifier:
    said = lines if lines is not None else []
    options = {
        "owner": "daniel",
        "stewards": ["sarah"],
        "max_lifetime": LIFETIME,
        "nonce": "AAECAwQFBgcICQoLDA0ODw",
        "say": said.append,
        "clock": lambda: NOW,
    } | kwargs
    return trust.Verifier(options.pop("origin", ORIGIN), options.pop("target", RUN), **options)


def signed(
    auth: Authenticator,
    *,
    author: str = "daniel",
    origin: str = ORIGIN,
    target: dict[str, Any] = RUN,
    nonce: str = "AAECAwQFBgcICQoLDA0ODw",
    kind: str = "note",
    payload: dict[str, Any] | None = None,
    created: datetime = NOW,
    lifetime: timedelta = timedelta(minutes=10),
) -> dict[str, Any]:
    envelope = signing.envelope(
        origin=origin,
        target=target,
        nonce=nonce,
        id=str(uuid.uuid4()),
        kind=kind,
        payload=payload if payload is not None else {"text": "try the variant without the system prompt"},
        author=author,
        created_at=signing.rfc3339(created),
        expires_at=signing.rfc3339(created + lifetime),
    )
    return request_of(envelope, auth.sign(envelope))


def trust_auth(auth: Authenticator, login: str = "daniel", origin: str = ORIGIN) -> trust.TrustedKey:
    entry, added = trust.trust(origin, login, trust.PublicKey(auth.spki, f"{login} key"))
    assert added
    return entry


# --- the shared vectors -----------------------------------------------------------------------------------


@pytest.mark.parametrize("case", VECTORS["requests"], ids=[case["name"] for case in VECTORS["requests"]])
def test_the_vectors(case: dict[str, Any]) -> None:
    context = case["context"]
    trust_vectors(context["origin"], context["trusted"])
    owner, *stewards = context["allowed_authors"]
    verifier = make_verifier(
        origin=context["origin"],
        target=context["target"],
        nonce=context["nonce"],
        owner=owner,
        stewards=stewards,
        max_lifetime=timedelta(seconds=context["max_lifetime_s"]),
        clock=lambda: signing.parse_time(context["now"]),
    )
    far = signing.parse_time(context["now"]) + timedelta(days=1)
    for seen in context["seen_ids"]:  # ids an earlier request of this run used
        verifier._seen[seen] = far
    assert verifier.check(case["request"]) == case["expect"]


def test_the_fingerprints_of_the_vector_keys() -> None:
    for name, key in VECTORS["keys"].items():
        assert vector_key(name).fingerprint == key["fingerprint"]
        assert trust.check_public_key(b64url_decode(key["public_key"]))


# --- fresh signatures -------------------------------------------------------------------------------------


def test_a_good_request_then_its_replay() -> None:
    auth = Authenticator(101)
    trust_auth(auth)
    verifier = make_verifier()
    request = signed(auth)
    assert verifier.check(request) is None
    assert verifier.check(request) == signing.REPLAYED
    assert verifier.check(signed(auth)) is None  # another id


def test_every_refusal_of_5_2() -> None:
    auth, stranger, sarah = Authenticator(102), Authenticator(103), Authenticator(104)
    trust_auth(auth)
    trust_auth(sarah, "sarah")
    trust_auth(Authenticator(105), "mallory")
    verifier = make_verifier()

    altered = signed(auth)
    altered["payload"] = {"text": "something else"}
    assert verifier.check(altered) == signing.SIGNATURE_MISMATCH
    for field, value in (("kind", "answer"), ("author", "sarah"), ("expires_at", "2026-11-12T10:14:00Z")):
        request = signed(auth)
        request[field] = value
        assert verifier.check(request) == signing.SIGNATURE_MISMATCH, field
    assert verifier.check(signed(auth, nonce="EBESExQVFhcYGRobHB0eHw")) == signing.SIGNATURE_MISMATCH
    assert verifier.check(signed(auth, target={"run": "r-other"})) == signing.SIGNATURE_MISMATCH
    assert verifier.check(signed(auth, origin=OTHER)) == signing.SIGNATURE_MISMATCH
    assert verifier.check(signed(stranger)) == signing.SIGNATURE_MISMATCH
    flags = signed(auth)
    envelope = signing.envelope(
        origin=ORIGIN,
        target=RUN,
        nonce=verifier.nonce,
        **{k: flags[k] for k in ("id", "kind", "payload", "author", "created_at", "expires_at")},
    )
    flags["signature"] = auth.sign(envelope, flags=0x01)  # user not verified
    assert verifier.check(flags) == signing.SIGNATURE_MISMATCH

    assert verifier.check(signed(Authenticator(106), author="nobody")) == signing.KEY_NOT_TRUSTED
    assert verifier.check(signed(Authenticator(105), author="mallory")) == signing.NOT_ALLOWED
    assert verifier.check(signed(sarah, author="sarah")) is None
    assert verifier.check(signed(auth, created=NOW - timedelta(minutes=11))) == signing.EXPIRED
    assert verifier.check(signed(auth, lifetime=timedelta(minutes=16))) == signing.EXPIRED
    assert verifier.check(signed(auth, created=NOW + timedelta(minutes=3))) == signing.EXPIRED
    assert verifier.check({**signed(auth), "payload": {"usd": 1.5}}) == signing.MALFORMED

    unsigned = signed(auth)
    del unsigned["signature"]
    assert verifier.check(unsigned) == signing.MALFORMED
    assert verifier.check({**signed(auth), "signature": None}) == signing.MALFORMED


def test_the_request_names_no_origin_target_or_nonce_the_verifier_uses() -> None:
    auth = Authenticator(107)
    trust_auth(auth)
    verifier = make_verifier()
    request = signed(auth, origin=OTHER, nonce="EBESExQVFhcYGRobHB0eHw", target={"run": "r-other"})
    request |= {"origin": OTHER, "nonce": "EBESExQVFhcYGRobHB0eHw", "target": {"run": "r-other"}}
    assert verifier.check(request) == signing.SIGNATURE_MISMATCH


def test_logins_ignore_case() -> None:
    auth = Authenticator(108)
    trust_auth(auth, "Daniel")
    verifier = make_verifier(owner="DANIEL")
    assert verifier.declared() == {"daniel": [signing.fingerprint(auth.spki)]}
    assert verifier.check(signed(auth, author="Daniel")) is None


def test_another_origins_keys_are_never_used() -> None:
    here, there = Authenticator(109), Authenticator(110)
    trust_auth(here)
    trust_auth(there, origin=OTHER)
    verifier = make_verifier()
    assert verifier.declared() == {"daniel": [signing.fingerprint(here.spki)]}
    assert verifier.check(signed(there)) == signing.SIGNATURE_MISMATCH
    assert verifier.check(signed(here)) is None

    only_there = make_verifier(origin="https://third.example")
    assert only_there.off is not None and only_there.declared() == {}
    assert only_there.check(signed(there, origin="https://third.example")) == signing.KEY_NOT_TRUSTED


def test_the_trust_file_is_read_once() -> None:
    first, second = Authenticator(111), Authenticator(112)
    trust_auth(first)
    verifier = make_verifier()
    trust.untrust(ORIGIN, "daniel", signing.fingerprint(first.spki))
    trust_auth(second)
    assert verifier.check(signed(first)) is None  # untrusted later: still applies to this run
    assert verifier.check(signed(second)) == signing.SIGNATURE_MISMATCH  # trusted later: the next run
    assert verifier.declared() == {"daniel": [signing.fingerprint(first.spki)]}

    after = make_verifier()
    assert after.check(signed(second)) is None
    assert after.check(signed(first)) == signing.SIGNATURE_MISMATCH


def test_an_owner_without_a_trusted_key_turns_signed_requests_off() -> None:
    sarah = Authenticator(113)
    trust_auth(sarah, "sarah")
    lines: list[str] = []
    verifier = make_verifier(lines)
    assert verifier.off is not None and lines == [verifier.off]
    assert "daniel has no key trusted for https://cosmos.example" in verifier.off
    assert "`cosmos keys trust`" in verifier.off
    assert verifier.declared() == {}
    assert verifier.check(signed(sarah, author="sarah")) == signing.KEY_NOT_TRUSTED


def test_a_steward_without_a_trusted_key_is_left_out_with_one_line() -> None:
    auth = Authenticator(114)
    trust_auth(auth)
    lines: list[str] = []
    verifier = make_verifier(lines, stewards=["sarah", "john", "daniel", "sarah"])
    assert verifier.off is None
    assert verifier.stewards == ()
    assert verifier.declared() == {"daniel": [signing.fingerprint(auth.spki)]}
    assert len(lines) == 1 and lines == verifier.warnings
    assert lines[0].startswith("steward(s) sarah, john left out")
    assert "`cosmos keys trust sarah <fingerprint>`" in lines[0]


def test_a_runner_declares_its_owner_only() -> None:
    auth = Authenticator(115)
    trust_auth(auth)
    trust_auth(Authenticator(116), "sarah")
    verifier = make_verifier(target={"runner": 12}, stewards=(), max_lifetime=timedelta(hours=24))
    assert verifier.declared() == {"daniel": [signing.fingerprint(auth.spki)]}
    launch = {"recipe": "audit", "params": {"seed": 3}, "parent": None, "commit": None}
    assert verifier.check(signed(auth, target={"runner": 12}, kind="launch", payload=launch)) is None
    assert verifier.check(signed(Authenticator(116), author="sarah", target={"runner": 12})) == (
        signing.NOT_ALLOWED
    )


def test_the_seen_ids_are_capped() -> None:
    auth = Authenticator(117)
    trust_auth(auth)
    verifier = make_verifier(max_seen=2)
    first, second, third = (signed(auth, lifetime=timedelta(minutes=m)) for m in (1, 2, 10))
    assert verifier.check(first) is None
    assert verifier.check(second) is None
    assert verifier.check(third) == trust.TOO_MANY
    assert verifier.check(first) == signing.REPLAYED  # a refused request still gets its own reason
    # once the first has expired its id is forgotten, and there is room again
    later = NOW + timedelta(minutes=1, seconds=1)
    assert verifier.check(third, now=later) is None
    assert verifier.check(first, now=later) == signing.EXPIRED
    assert len(verifier._seen) == 2


def test_a_fresh_nonce_when_none_is_given() -> None:
    trust_auth(Authenticator(118))
    one, two = make_verifier(nonce=None), make_verifier(nonce=None)
    assert len(b64url_decode(one.nonce)) == 16 and one.nonce != two.nonce


def test_the_configuration_is_checked() -> None:
    for bad in (
        {"origin": "ftp://cosmos.example"},
        {"origin": "https://[::1]"},
        {"target": {"run": "a b"}},
        {"nonce": "short"},
        {"max_lifetime": timedelta(0)},
        {"owner": "not a login"},
        {"stewards": ["bad login"]},
        {"max_seen": 0},
    ):
        with pytest.raises(trust.TrustError):
            make_verifier(**bad)


def test_a_refused_trust_file_or_no_cryptography_turns_signed_requests_off(
    trust_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    auth = Authenticator(119)
    trust_auth(auth)
    monkeypatch.setattr(trust, "_cryptography_missing", lambda: True)
    verifier = make_verifier()
    assert verifier.off == f"signed requests are off: {trust.CRYPTOGRAPHY_MISSING}"
    assert verifier.check(signed(auth)) == signing.KEY_NOT_TRUSTED
    monkeypatch.undo()

    trust_file.chmod(0o644)
    verifier = make_verifier(path=trust_file)
    assert verifier.off is not None and "group or others can read or write it" in verifier.off
    assert verifier.check(signed(auth)) == signing.KEY_NOT_TRUSTED


def test_random_input_never_raises() -> None:
    auth = Authenticator(120)
    trust_auth(auth)
    verifier = make_verifier(max_seen=50)
    good = signed(auth)
    rng = random.Random(26)
    junk: list[Any] = [None, 1, 1.5, "x", [], {}, b"\x00", {"signature": {}}, {"id": [1]}, object()]

    def mutate(value: Any) -> Any:
        if isinstance(value, dict) and value:
            key = rng.choice(list(value))
            out = dict(value)
            out[key] = mutate(value[key]) if rng.random() < 0.6 else rng.choice(junk)
            return out
        if isinstance(value, str) and value:
            i = rng.randrange(len(value))
            return value[:i] + rng.choice(["", "\ud800", "é", "\x00", value[i] * 3]) + value[i + 1 :]
        return rng.choice(junk)

    class Hostile(dict):
        def get(self, *args: Any) -> Any:
            raise RuntimeError("boom")

    for _ in range(400):
        assert verifier.check(mutate(good)) in (*signing.REASONS, trust.TOO_MANY, None)
    for value in junk + [Hostile(good)]:
        assert verifier.check(value) in signing.REASONS


# --- the trust file ---------------------------------------------------------------------------------------


def test_trust_writes_a_private_file_and_reads_it_back(trust_file: Path) -> None:
    auth = Authenticator(121)
    entry = trust_auth(auth)
    assert trust_file.stat().st_mode & 0o777 == 0o600
    assert trust_file.parent.stat().st_mode & 0o777 == 0o700
    doc = json.loads(trust_file.read_text())
    assert doc["schema"] == "cosmos.trust/1"
    stored = doc["servers"][ORIGIN]["daniel"][0]
    assert set(stored) == {"fingerprint", "public_key", "alg", "name", "trusted_at"}
    assert stored["fingerprint"] == signing.fingerprint(auth.spki) == entry.fingerprint
    assert trust.keys_for(ORIGIN, "daniel") == [entry]
    assert trust.declared(ORIGIN, ["daniel", "sarah"]) == {"daniel": [entry.fingerprint]}
    assert trust.trust(ORIGIN, "daniel", trust.PublicKey(auth.spki, "again")) == (entry, False)
    assert not list(trust_file.parent.glob(".*.tmp"))


def test_the_note_is_kept() -> None:
    trust.trust(ORIGIN, "sarah", vector_key("sarah-phone"), note="read aloud on a call\x1b[2J")
    assert trust.keys_for(ORIGIN, "sarah")[0].note == "read aloud on a call[2J"


def test_at_most_ten_keys_a_login() -> None:
    for i in range(trust.MAX_KEYS):
        trust_auth(Authenticator(200 + i))
    with pytest.raises(trust.TrustError, match="already has 10 keys"):
        trust_auth(Authenticator(299))


def test_untrust() -> None:
    a, b = trust_auth(Authenticator(122)), trust_auth(Authenticator(123))
    trust_auth(Authenticator(124), "sarah")
    assert trust.untrust(ORIGIN, "daniel", a.fingerprint.lower()) == [a]
    assert trust.untrust(ORIGIN, "daniel", a.fingerprint) == []
    with pytest.raises(trust.TrustError, match="the whole fingerprint is needed"):
        trust.untrust(ORIGIN, "daniel", b.fingerprint[:4])
    assert trust.untrust(OTHER, "daniel") == []
    assert trust.untrust(ORIGIN, "daniel") == [b]
    assert trust.declared(ORIGIN, ["daniel", "sarah"]).keys() == {"sarah"}


def _write_one(args: tuple[str, int]) -> None:
    os.environ["COSMOS_TRUST_FILE"] = args[0]
    trust.trust(ORIGIN, f"user{args[1]}", trust.PublicKey(Authenticator(300 + args[1]).spki, "k"))


def test_concurrent_changes_are_not_lost(trust_file: Path) -> None:
    with multiprocessing.get_context("spawn").Pool(4) as pool:
        pool.map(_write_one, [(str(trust_file), i) for i in range(12)])
    assert sorted(trust.load().servers[ORIGIN]) == sorted(f"user{i}" for i in range(12))


def _entry(auth: Authenticator, **changes: Any) -> dict[str, Any]:
    return {
        "fingerprint": signing.fingerprint(auth.spki),
        "public_key": signing.b64url(auth.spki),
        "alg": -7,
        "name": "MacBook",
        "trusted_at": "2026-11-12T10:00:00Z",
    } | changes


def _file(trust_file: Path, doc: Any) -> None:
    trust_file.parent.mkdir(parents=True, exist_ok=True)
    trust_file.write_text(doc if isinstance(doc, str) else json.dumps(doc))
    trust_file.chmod(0o600)


A = Authenticator(130)


@pytest.mark.parametrize(
    ("doc", "words"),
    [
        ("{not json", "it is not JSON"),
        ("[]", "it is not a JSON object"),
        ({"schema": "cosmos.trust/2", "servers": {}}, 'its schema is not "cosmos.trust/1"'),
        ({"schema": "cosmos.trust/1", "servers": {}, "extra": 1}, "not exactly"),
        ({"schema": "cosmos.trust/1", "servers": []}, "not exactly"),
        ({"schema": "cosmos.trust/1", "servers": {"https://Cosmos.example": {}}}, "is not a server origin"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN + "/": {}}}, "is not a server origin"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"Daniel": []}}}, "lower-case GitHub login"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": {}}}}, "not a list"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, alg="-7")]}}}, "alg"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, name=3)]}}}, "name"),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, extra=1)]}}}, "fields"),
        (
            {"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, trusted_at="now")]}}},
            "time",
        ),
        (
            {"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, public_key="AAAA")]}}},
            "public_key",
        ),
        (
            {
                "schema": "cosmos.trust/1",
                "servers": {ORIGIN: {"daniel": [_entry(A, fingerprint="K7QM-2XPA-9RTD-HW4C")]}},
            },
            "is not the key's",
        ),
        ({"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A), _entry(A)]}}}, "twice"),
        ('{"schema": "cosmos.trust/1", "schema": "cosmos.trust/1", "servers": {}}', "twice"),
    ],
)
def test_a_file_that_is_not_exactly_right_trusts_nothing(trust_file: Path, doc: Any, words: str) -> None:
    _file(trust_file, doc)
    found = trust.load()
    assert found.state == "refused" and found.servers == {}
    assert words in (found.reason or ""), found.reason
    assert found.reason.startswith(f"{trust_file} is not used, so no key is trusted: ")
    assert trust.keys_for(ORIGIN, "daniel") == []
    with pytest.raises(trust.TrustError, match="fix or remove it first"):
        trust_auth(Authenticator(131))
    assert trust_file.read_text() == (doc if isinstance(doc, str) else json.dumps(doc))  # not written over


def test_a_tampered_key_is_refused_even_with_a_matching_fingerprint(trust_file: Path) -> None:
    """A point off the curve, or a key of another curve, is refused however its fingerprint was written."""
    off_curve = A.spki[:-1] + bytes([A.spki[-1] ^ 1])
    p384 = bytes.fromhex("3076301006072a8648ce3d020106052b81040022036200") + b"\x04" + bytes(96)
    for spki in (off_curve, p384):
        entry = _entry(A, public_key=signing.b64url(spki), fingerprint=signing.fingerprint(spki))
        _file(trust_file, {"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [entry]}}})
        assert trust.load().state == "refused"


def test_a_good_hand_written_file_is_read(trust_file: Path) -> None:
    _file(trust_file, {"schema": "cosmos.trust/1", "servers": {ORIGIN: {"daniel": [_entry(A, note="x")]}}})
    found = trust.load()
    assert found.state == "ok" and found.count() == 1
    assert found.keys_for(ORIGIN, "daniel")[0].note == "x"


@pytest.mark.skipif(os.name != "posix", reason="file modes and links")
def test_modes_links_and_owners(trust_file: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    trust_auth(Authenticator(132))
    for mode in (0o640, 0o604, 0o620, 0o666):
        trust_file.chmod(mode)
        found = trust.load()
        assert found.state == "refused" and f"(mode {mode:o})" in found.reason
    trust_file.chmod(0o600)
    assert trust.load().state == "ok"

    link = tmp_path / "link.json"
    link.symlink_to(trust_file)
    found = trust.load(link)
    assert found.state == "refused" and "symbolic link" in found.reason

    directory = tmp_path / "dir.json"
    directory.mkdir(mode=0o700)
    assert "not a regular file" in (trust.load(directory).reason or "")

    monkeypatch.setattr(os, "getuid", lambda: os.stat(trust_file).st_uid + 1)
    found = trust.load()
    assert found.state == "refused" and "belongs to another user" in found.reason


def test_the_default_path_follows_the_cli_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COSMOS_TRUST_FILE")
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "c" / "config.json"))
    assert trust.trust_path() == tmp_path / "c" / "trusted_keys.json"
    monkeypatch.delenv("COSMOS_CONFIG")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert trust.trust_path() == tmp_path / "xdg" / "cosmos" / "trusted_keys.json"
    monkeypatch.delenv("XDG_CONFIG_HOME")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    assert trust.trust_path() == tmp_path / "home" / ".config" / "cosmos" / "trusted_keys.json"


@pytest.mark.parametrize(
    ("url", "origin"),
    [
        ("https://Cosmos.Example/", "https://cosmos.example"),
        ("https://cosmos.example:443/runs/x?y=1", "https://cosmos.example"),
        ("http://localhost:8000", "http://localhost:8000"),
        ("HTTP://127.0.0.1:80", "http://127.0.0.1"),
    ],
)
def test_origin_of(url: str, origin: str) -> None:
    assert trust.origin_of(url) == origin


@pytest.mark.parametrize(
    "url", ["cosmos.example", "ftp://x.example", "https://", "https://[::1]:8000", "https://x:99999"]
)
def test_origin_of_refuses(url: str) -> None:
    with pytest.raises(trust.TrustError):
        trust.origin_of(url)


def test_public_keys_without_cryptography(monkeypatch: pytest.MonkeyPatch) -> None:
    """The hand check alone: exactly 91 bytes, the P-256 head, an uncompressed point on the curve."""
    import builtins

    real = builtins.__import__

    def blocked(name: str, *args: Any, **kwargs: Any) -> Any:
        if name.startswith("cryptography"):
            raise ImportError(name)
        return real(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", blocked)
    assert trust.check_public_key(A.spki) == A.spki
    bad = [A.spki[:-1], A.spki + b"\x00", b"\x00" + A.spki[1:], A.spki[:26] + b"\x02" + A.spki[27:]]
    bad.append(A.spki[:-1] + bytes([A.spki[-1] ^ 1]))
    for spki in bad:
        with pytest.raises(trust.TrustError):
            trust.check_public_key(spki)
    assert trust._cryptography_missing()


def test_plain_text_strips_controls() -> None:
    assert trust.plain_text("Mac\u202eBook\x1b[31m · Safari\n\x00") == "MacBook[31m · Safari"
    assert trust.plain_text("x" * 300) == "x" * 100
    assert trust.plain_text(None) == ""
