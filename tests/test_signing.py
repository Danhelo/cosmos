"""Signed requests (docs/specs/26-signed-requests.md §5, §7, §8): `cosmos.signing` against the shared vectors,
canonical JSON and its refusals, fingerprints, every refusal of §5.2 one by one, and that `verify_request`
never raises on what it is sent. Pure: no database."""

from __future__ import annotations

import copy
import importlib.util
import json
import math
import random
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from support.webauthn_fake import Authenticator, request_of

from cosmos import signing
from cosmos.signing import (
    EXPIRED,
    KEY_NOT_TRUSTED,
    MALFORMED,
    NOT_ALLOWED,
    REASONS,
    REPLAYED,
    SIGNATURE_MISMATCH,
    SigningError,
    b64url,
    b64url_decode,
    canonical_json,
)

ROOT = Path(__file__).resolve().parents[1]
VECTORS_PATH = ROOT / "tests" / "fixtures" / "signing" / "vectors.json"
VECTORS = json.loads(VECTORS_PATH.read_text())

ORIGIN = "http://testserver"
RP_ID = "testserver"
NONCE = b64url(bytes(16))
TARGET = {"run": "abc123"}
NOW = datetime(2026, 11, 12, 10, 5, tzinfo=UTC)
LIFETIME = timedelta(minutes=15)
OWNER = Authenticator(101)
STEWARD = Authenticator(102)
STRANGER = Authenticator(103)


def make_envelope(**overrides: Any) -> dict[str, Any]:
    parts = {
        "origin": ORIGIN,
        "target": TARGET,
        "nonce": NONCE,
        "id": "6f1e2d3c-4b5a-4968-8776-655443322110",
        "kind": "note",
        "payload": {"text": "Look at sample 4 next."},
        "author": "daniel",
        "created_at": "2026-11-12T10:00:00Z",
        "expires_at": "2026-11-12T10:15:00Z",
    }
    parts.update(overrides)
    return signing.envelope(**parts)


def signed(
    auth: Authenticator = OWNER, bad: dict[str, Any] | None = None, **overrides: Any
) -> dict[str, Any]:
    env = make_envelope(**overrides)
    return request_of(env, auth.sign(env, **(bad or {})))


def verify(request: Any, **context: Any) -> str | None:
    trusted = context.pop("trusted", {"daniel": [OWNER.spki], "sarah": [STEWARD.spki]})
    kwargs: dict[str, Any] = {
        "origin": ORIGIN,
        "target": TARGET,
        "nonce": NONCE,
        "keys_for": lambda login: trusted.get(login, []),
        "allowed_authors": {"daniel", "sarah"},
        "now": NOW,
        "seen_ids": set(),
        "max_lifetime": LIFETIME,
    }
    kwargs.update(context)
    return signing.verify_request(request, **kwargs)


# --- the shared vectors -----------------------------------------------------------------------------------


def _vectors_script() -> Any:
    spec = importlib.util.spec_from_file_location(
        "make_signing_vectors", ROOT / "scripts/make_signing_vectors.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_vectors_file_is_what_the_script_writes() -> None:
    assert VECTORS["schema"] == "cosmos.signing-vectors/1"
    built = json.loads(json.dumps(_vectors_script().build()))
    assert built == VECTORS, "run: uv run python scripts/make_signing_vectors.py tests/fixtures/signing"
    assert VECTORS_PATH.read_bytes().isascii()


@pytest.mark.parametrize("vector", VECTORS["canonical"], ids=lambda v: v["name"])
def test_canonical_vectors(vector: dict[str, Any]) -> None:
    data = canonical_json(vector["value"])
    assert data.hex() == vector["hex"]
    assert data.decode("utf-8") == vector["canonical"]
    assert canonical_json(json.loads(data)) == data  # canonical bytes are a fixed point


@pytest.mark.parametrize("vector", VECTORS["refused"], ids=lambda v: v["name"])
def test_refused_vectors(vector: dict[str, Any]) -> None:
    with pytest.raises(SigningError):
        canonical_json(json.loads(vector["json"]))


def test_key_vectors_fingerprints() -> None:
    for key in VECTORS["keys"].values():
        spki = b64url_decode(key["public_key"])
        assert signing.fingerprint(spki) == key["fingerprint"]
        assert signing.short_fingerprint(key["fingerprint"]) == key["short"] == key["fingerprint"][:4]
        assert len(b64url_decode(key["credential_id"])) <= signing.MAX_CREDENTIAL_ID_BYTES


@pytest.mark.parametrize("vector", VECTORS["fingerprints"], ids=lambda v: repr(v["input"]))
def test_fingerprint_input_vectors(vector: dict[str, Any]) -> None:
    if vector["fingerprint"] is None:
        with pytest.raises(SigningError):
            signing.parse_fingerprint(vector["input"])
        assert not signing.same_fingerprint(vector["input"], vector["input"])
    else:
        assert signing.parse_fingerprint(vector["input"]) == vector["fingerprint"]
        assert signing.same_fingerprint(vector["input"], vector["fingerprint"])


@pytest.mark.parametrize("vector", VECTORS["requests"], ids=lambda v: v["name"])
def test_request_vectors(vector: dict[str, Any]) -> None:
    keys = {name: b64url_decode(k["public_key"]) for name, k in VECTORS["keys"].items()}
    context = vector["context"]
    if vector["envelope"] is not None:
        assert canonical_json(vector["envelope"]).decode() == vector["canonical"]
    got = signing.verify_request(
        vector["request"],
        origin=context["origin"],
        rp_id=context["rp_id"],
        target=context["target"],
        nonce=context["nonce"],
        keys_for=lambda login: [keys[k] for k in context["trusted"].get(login, [])],
        allowed_authors=set(context["allowed_authors"]),
        now=signing.parse_time(context["now"]),
        seen_ids=set(context["seen_ids"]),
        max_lifetime=timedelta(seconds=context["max_lifetime_s"]),
    )
    assert got == vector["expect"]


def test_vectors_cover_every_reason() -> None:
    assert {v["expect"] for v in VECTORS["requests"]} == {None, *REASONS}


# --- canonical JSON ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        {"x": 1.5},
        {"x": 1.0},
        {"x": math.nan},
        {"x": math.inf},
        {"x": 2**53},
        {"x": -(2**53)},
        {1: "a"},
        {("a",): 1},
        {"x": b"bytes"},
        {"x": {1, 2}},
        {"x": "\ud83d"},
        {"\udfff": 1},
        {"é": 1, "é": 2},
        {"x": "a" * (signing.MAX_STRING_CHARS + 1)},
        {"x": ["a" * 1000] * 100},
        {"x": object()},
    ],
    # an object's repr holds its address, which differs between pytest-xdist workers
    ids=lambda v: "object" if type(v.get("x")) is object else repr(v)[:40],
)
def test_canonical_json_refuses(value: Any) -> None:
    with pytest.raises(SigningError):
        canonical_json(value)


def test_canonical_json_refuses_deep_nesting() -> None:
    value: Any = 1
    for _ in range(signing.MAX_DEPTH + 1):
        value = [value]
    with pytest.raises(SigningError):
        canonical_json(value)
    for _ in range(10_000):
        value = {"x": value}
    with pytest.raises(SigningError):
        canonical_json(value)


def test_canonical_json_basics() -> None:
    assert canonical_json({}) == b"{}"
    assert canonical_json({"b": [True, None], "a": -1}) == b'{"a":-1,"b":[true,null]}'
    assert canonical_json({"t": "é"}) == canonical_json({"t": "é"}) == '{"t":"é"}'.encode()
    assert canonical_json({"t": "\x1f"}) == b'{"t":"\\u001f"}'


def test_errors_never_hold_the_value() -> None:
    secret = "sk-ant-api03-" + "x" * 40
    for bad in ({"note": [secret, 1.5]}, {secret: 1.5}):
        with pytest.raises(SigningError) as caught:
            canonical_json(bad)
        assert secret not in str(caught.value)


# --- the envelope -----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "overrides",
    [
        {"id": "6F1E2D3C-4B5A-4968-8776-655443322110"},
        {"id": "not-a-uuid"},
        {"kind": "Note"},
        {"kind": ""},
        {"payload": ["text"]},
        {"author": "-daniel"},
        {"author": "a" * 40},
        {"created_at": "2026-11-12T10:00:00.5Z"},
        {"created_at": "2026-11-12T10:00:00+00:00"},
        {"expires_at": "2026-13-12T10:00:00Z"},
        {"origin": "https://cosmos.example/"},
        {"origin": "HTTPS://cosmos.example"},
        {"target": {"run": "a", "runner": 1}},
        {"target": {"runner": True}},
        {"target": {"runner": 0}},
        {"target": {"run": "a/b"}},
        {"nonce": b64url(bytes(15))},
        {"nonce": b64url(bytes(16)) + "="},
    ],
    ids=lambda o: repr(o)[:50],
)
def test_envelope_refuses_wrong_parts(overrides: dict[str, Any]) -> None:
    with pytest.raises(SigningError):
        make_envelope(**overrides)


def test_envelope_shape() -> None:
    env = make_envelope(target={"runner": 7})
    assert set(env) == {
        "v", "origin", "target", "nonce", "id", "kind", "payload", "author", "created_at", "expires_at",
    }  # fmt: skip
    assert env["v"] == 1 and env["target"] == {"runner": 7}
    assert signing.rfc3339(datetime(2026, 1, 2, 3, 4, 5, 999, tzinfo=UTC)) == "2026-01-02T03:04:05Z"
    with pytest.raises(SigningError):
        signing.rfc3339(datetime(2026, 1, 2))  # noqa: DTZ001 - naive on purpose


# --- fingerprints -----------------------------------------------------------------------------------------


def test_fingerprint_form() -> None:
    fp = signing.fingerprint(OWNER.spki)
    assert len(fp) == 19 and fp.count("-") == 3
    assert set(fp.replace("-", "")) <= set(signing.CROCKFORD)
    assert signing.fingerprint(b"") == signing.fingerprint(b"")
    assert signing.fingerprint(OWNER.spki) != signing.fingerprint(STEWARD.spki)
    assert signing.short_fingerprint(fp.lower()) == fp[:4]
    assert not signing.same_fingerprint(fp, signing.fingerprint(STEWARD.spki))
    assert not signing.same_fingerprint(fp, None)


# --- §5.2, one refusal at a time --------------------------------------------------------------------------


def test_good_request_passes_and_credential_id_is_not_used() -> None:
    request = signed()
    assert verify(request) is None
    request["signature"]["credential_id"] = b64url(b"some other credential")
    assert verify(request) is None  # the trust file holds keys, not credential ids
    assert verify(signed(STEWARD, author="sarah")) is None
    request["extra"] = "ignored"
    request["origin"] = "https://evil.example"  # the machine's own origin counts, never the request's
    assert verify(request) is None


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("id", "6f1e2d3c-4b5a-4968-8776-655443322111"),
        ("kind", "answer"),
        ("payload", {"text": "Look at sample 5 next."}),
        ("payload", {"text": "Look at sample 4 next.", "extra": 1}),
        ("author", "sarah"),
        ("created_at", "2026-11-12T10:00:01Z"),
        ("expires_at", "2026-11-12T10:14:59Z"),
    ],
)
def test_a_changed_field_does_not_match(field: str, value: Any) -> None:
    request = signed()
    request[field] = value
    trusted = {"daniel": [OWNER.spki], "sarah": [OWNER.spki]}  # so a changed author still has a key
    assert verify(request, trusted=trusted) == SIGNATURE_MISMATCH


@pytest.mark.parametrize("field", ["authenticator_data", "client_data_json", "signature"])
def test_a_changed_byte_in_the_signature_does_not_match(field: str) -> None:
    request = signed()
    raw = bytearray(b64url_decode(request["signature"][field]))
    for at in (0, len(raw) // 2, len(raw) - 1):
        changed = copy.deepcopy(request)
        flipped = bytearray(raw)
        flipped[at] ^= 0x01
        changed["signature"][field] = b64url(bytes(flipped))
        assert verify(changed) in (SIGNATURE_MISMATCH, MALFORMED), (field, at)


def test_another_runs_nonce_target_or_origin() -> None:
    request = signed()
    assert verify(request, nonce=b64url(b"\x01" * 16)) == SIGNATURE_MISMATCH
    assert verify(request, target={"run": "other"}) == SIGNATURE_MISMATCH
    assert verify(request, target={"runner": 1}) == SIGNATURE_MISMATCH
    assert verify(request, origin="https://testserver") == SIGNATURE_MISMATCH
    assert verify(request, rp_id="other") == SIGNATURE_MISMATCH
    assert verify(signed(bad={"origin": "http://evil.example"})) == SIGNATURE_MISMATCH
    assert verify(signed(bad={"rp_id": "evil.example"})) == SIGNATURE_MISMATCH


def test_client_data_and_flags() -> None:
    assert verify(signed(bad={"flags": 0x01})) == SIGNATURE_MISMATCH  # user not verified
    assert verify(signed(bad={"flags": 0x04})) == SIGNATURE_MISMATCH  # user not present
    assert verify(signed(bad={"cross_origin": True})) == SIGNATURE_MISMATCH
    assert verify(signed(bad={"cross_origin": False})) is None
    assert verify(signed(bad={"client_type": "webauthn.create"})) == SIGNATURE_MISMATCH


def test_untrusted_key_and_author_without_keys() -> None:
    assert verify(signed(STRANGER)) == SIGNATURE_MISMATCH  # a key this machine does not trust
    assert verify(signed(), trusted={"sarah": [STEWARD.spki]}) == KEY_NOT_TRUSTED
    assert verify(signed(), trusted={"daniel": [b"", "not bytes"]}) == KEY_NOT_TRUSTED
    assert verify(signed(), trusted={"daniel": [b"not a key", STEWARD.spki, OWNER.spki]}) is None
    # at most MAX_KEYS are tried
    many = [Authenticator(200 + i).spki for i in range(signing.MAX_KEYS)] + [OWNER.spki]
    assert verify(signed(), trusted={"daniel": many}) == SIGNATURE_MISMATCH


def test_a_declared_steward_without_a_key() -> None:
    assert verify(signed(STEWARD, author="sarah"), trusted={"daniel": [OWNER.spki]}) == KEY_NOT_TRUSTED


def test_author_not_allowed() -> None:
    assert verify(signed(), allowed_authors={"sarah"}) == NOT_ALLOWED


def test_expiry() -> None:
    request = signed()
    assert verify(request, now=datetime(2026, 11, 12, 10, 15, tzinfo=UTC)) == EXPIRED
    assert verify(request, now=datetime(2026, 11, 12, 10, 14, 59, tzinfo=UTC)) is None
    assert verify(request, max_lifetime=timedelta(minutes=14)) == EXPIRED
    backwards = signed(created_at="2026-11-12T10:15:00Z", expires_at="2026-11-12T10:15:00Z")
    assert verify(backwards, now=datetime(2026, 11, 12, 10, 14, tzinfo=UTC)) == EXPIRED
    early = signed(created_at="2026-11-12T11:00:00Z", expires_at="2026-11-12T11:10:00Z")
    assert verify(early) == EXPIRED  # created more than two minutes ahead of the machine's clock
    assert verify(early, now=datetime(2026, 11, 12, 10, 58, tzinfo=UTC)) is None


def test_replayed() -> None:
    request = signed()
    assert verify(request, seen_ids={request["id"]}) == REPLAYED
    assert verify(request, seen_ids={"6f1e2d3c-4b5a-4968-8776-000000000000"}) is None


def test_a_float_in_the_payload_and_unreadable_requests() -> None:
    request = signed()
    request["payload"] = {"usd": 12.5}
    assert verify(request) == MALFORMED
    for bad in (None, [], "x", 1, {}, {"signature": None}):
        assert verify(bad) == MALFORMED
    for field in signing.SIGNATURE_FIELDS:
        missing = signed()
        del missing["signature"][field]
        assert verify(missing) == MALFORMED


def test_a_payload_that_is_not_nfc_is_malformed() -> None:
    """What is acted on is exactly what was signed (R17, spec 26 §7): the browser signs NFC text and sends
    it as signed, so a received string or key that NFC would change is refused, not normalised."""
    request = signed(payload={"recipe": "café", "params": {"path": "Å-data"}, "K": 1})
    assert verify(request) is None
    for payload in (
        {"recipe": "café", "params": {"path": "Å-data"}, "K": 1},
        {"recipe": "café", "params": {"path": "Å-data"}, "K": 1},  # the angstrom sign
        {"recipe": "café", "params": {"path": "Å-data"}, "K": 1},  # the kelvin sign as a key
    ):
        altered = copy.deepcopy(request)
        altered["payload"] = payload
        assert canonical_json(payload) == canonical_json(request["payload"])  # the same signed bytes
        assert verify(altered) == MALFORMED
    assert canonical_json({"text": "é"}) == canonical_json({"text": "é"})  # signing still normalises


@pytest.mark.parametrize("field", signing.SIGNATURE_FIELDS)
def test_truncated_or_oversized_signature_fields(field: str) -> None:
    request = signed()
    raw = b64url_decode(request["signature"][field])
    truncated = copy.deepcopy(request)
    truncated["signature"][field] = b64url(raw[: len(raw) // 2])
    if field == "credential_id":
        assert verify(truncated) is None  # not used to choose a key
    else:
        assert verify(truncated) in (SIGNATURE_MISMATCH, MALFORMED)
    oversized = copy.deepcopy(request)
    limit = signing.MAX_CREDENTIAL_ID_BYTES if field == "credential_id" else signing.MAX_FIELD_BYTES
    oversized["signature"][field] = b64url(bytes(limit + 1))
    assert verify(oversized) == MALFORMED
    padded = copy.deepcopy(request)
    padded["signature"][field] += "=" * (-len(padded["signature"][field]) % 4 or 4)
    assert verify(padded) == MALFORMED
    standard = copy.deepcopy(request)
    standard["signature"][field] = standard["signature"][field].replace("-", "+").replace("_", "/") + "+"
    assert verify(standard) == MALFORMED


def test_oversized_payload() -> None:
    request = signed()
    request["payload"] = {f"k{i}": "x" * 1000 for i in range(80)}
    assert verify(request) == MALFORMED


# --- verify_assertion and strict DER ----------------------------------------------------------------------


def _der(r: int, s: int) -> bytes:
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    return encode_dss_signature(r, s)


def test_strict_der() -> None:
    request = signed()
    sig = b64url_decode(request["signature"]["signature"])
    r, s = signing.parse_der_signature(sig)
    env_bytes = canonical_json(make_envelope())
    fields = request["signature"]

    def check(der: bytes) -> bool:
        return signing.verify_assertion(
            env_bytes, {**fields, "signature": b64url(der)}, OWNER.spki, origin=ORIGIN, rp_id=RP_ID
        )

    assert check(sig)
    assert check(_der(r, signing.P256_ORDER - s))  # high S: WebAuthn does not ask for low S
    assert not check(sig + b"\x00")  # a trailing byte
    assert not check(sig[:-1])
    body = sig[2:]
    assert not check(bytes([0x30, 0x81, len(body)]) + body)  # a long-form length
    r_bytes = r.to_bytes(32, "big")
    padded = b"\x02" + bytes([33]) + b"\x00" + r_bytes if r_bytes[0] < 0x80 else None
    if padded is not None:  # a non-minimal integer
        s_part = sig[4 + sig[3] :]
        assert not check(bytes([0x30, len(padded) + len(s_part)]) + padded + s_part)
    assert not check(b"\x30\x06\x02\x01\x01\x02\x01\x00")  # s = 0
    assert not check(_der(r, s + signing.P256_ORDER))
    assert not signing.verify_assertion(env_bytes, fields, b"garbage", origin=ORIGIN, rp_id=RP_ID)
    assert not signing.verify_assertion(env_bytes, None, OWNER.spki, origin=ORIGIN, rp_id=RP_ID)  # type: ignore[arg-type]


def test_verify_assertion_refuses_a_non_p256_key() -> None:
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    other = ec.generate_private_key(ec.SECP384R1()).public_key()
    spki = other.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    request = signed()
    assert not signing.verify_assertion(
        canonical_json(make_envelope()), request["signature"], spki, origin=ORIGIN, rp_id=RP_ID
    )
    with pytest.raises(SigningError):
        signing.load_es256_key(spki)


# --- never raises -----------------------------------------------------------------------------------------


def _mutate(rng: random.Random, value: Any, depth: int = 0) -> Any:
    junk: list[Any] = [
        None, True, 0, -1, 2**70, 1.5, math.nan, "", "x" * 5000, "\ud800", "é", [], {}, [1, [2, [3]]],
        {"a": {"b": {"c": 1}}}, b"bytes", "AAAA", "====", "-_-_", object(),
    ]  # fmt: skip
    if depth > 3 or rng.random() < 0.25:
        return rng.choice(junk)
    if isinstance(value, dict):
        out = dict(value)
        if out and rng.random() < 0.5:
            key = rng.choice(list(out))
            if rng.random() < 0.3:
                del out[key]
            else:
                out[key] = _mutate(rng, out[key], depth + 1)
        else:
            out[rng.choice(["id", "kind", "payload", "signature", "x", 1, None])] = rng.choice(junk)
        return out
    if isinstance(value, str):
        if value and rng.random() < 0.5:
            at = rng.randrange(len(value))
            return value[:at] + rng.choice("A_-=+/é\x00") + value[at + 1 :]
        return value[: rng.randrange(len(value) + 1)] if value else rng.choice(junk)
    return rng.choice(junk)


def test_verify_request_never_raises_on_random_input() -> None:
    rng = random.Random(2026)
    good = signed()
    accepted = 0
    for _ in range(3000):
        request = _mutate(rng, copy.deepcopy(good))
        result = verify(request)
        assert result is None or result in REASONS
        if result is None:
            accepted += 1
            for field in ("id", "kind", "payload", "author", "created_at", "expires_at"):
                assert request[field] == good[field]
            for field in ("authenticator_data", "client_data_json", "signature"):
                assert request["signature"][field] == good["signature"][field]
    for _ in range(500):
        noise = {k: rng.randbytes(rng.randrange(64)).decode("latin-1") for k in ("id", "kind", "author")}
        assert verify({**good, **noise}) in REASONS
        sig = {k: b64url(rng.randbytes(rng.randrange(200))) for k in signing.SIGNATURE_FIELDS}
        assert verify({**good, "signature": sig}) in REASONS
    assert accepted < 3000


# --- the plain CLI install ----------------------------------------------------------------------------------


def test_module_imports_without_cryptography() -> None:
    """Fingerprints and canonical bytes need only the standard library (§6); verification says what it
    needs."""
    code = (
        "import sys\n"
        "for name in ('cryptography', 'fastapi', 'sqlalchemy', 'pydantic', 'inspect_ai'):\n"
        "    sys.modules[name] = None\n"
        "from cosmos import signing\n"
        "assert signing.canonical_json({'a': 1}) == b'{\"a\":1}'\n"
        "print(signing.fingerprint(b'x'))\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == signing.fingerprint(b"x")


def test_verification_without_cryptography_refuses_and_never_raises() -> None:
    """Without `cryptography` nothing can be verified: `verify_request` refuses every request as `key not
    trusted` (as a Verifier that turned itself off does) and `verify_assertion` gives False, neither
    raising."""
    vector = next(v for v in VECTORS["requests"] if v["expect"] is None)
    context = vector["context"]
    key = VECTORS["keys"][context["trusted"][vector["request"]["author"]][0]]["public_key"]
    code = (
        "import json, sys\n"
        "from datetime import timedelta\n"
        "sys.modules['cryptography'] = None\n"
        "from cosmos import signing\n"
        "vector, key = json.loads(sys.argv[1]), signing.b64url_decode(sys.argv[2])\n"
        "context, request = vector['context'], vector['request']\n"
        "print(signing.verify_request(request, origin=context['origin'], target=context['target'],\n"
        "    nonce=context['nonce'], keys_for=lambda login: [key], allowed_authors={request['author']},\n"
        "    now=signing.parse_time(context['now']), seen_ids=set(), max_lifetime=timedelta(days=1)))\n"
        "print(signing.verify_assertion(vector['canonical'].encode(), request['signature'], key,\n"
        "    origin=context['origin'], rp_id=context['rp_id']))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", code, json.dumps(vector), key], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [KEY_NOT_TRUSTED, "False"]
