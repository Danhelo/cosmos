"""Passkey enrolment (docs/specs/26-signed-requests.md §3.2, §6, §7): reading the browser's registration
response, pure (no database, no network). `cryptography` is imported inside the function that builds the key.

What is accepted is narrow on purpose: attestation `none`, one algorithm (ES256: an EC2 key on P-256), and
strict CBOR (definite lengths, minimal heads, no tags, no floats, no duplicate map keys, nothing after the
last item). Everything else is refused with `RegistrationError`, whose text says which check failed and never
holds a key, a credential id or a challenge.

The CBOR reader is the subset WebAuthn needs (RFC 8949 major types 0 to 5, and `false`, `true`, `null`);
an authenticator's extension outputs are read with it and then ignored.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from cosmos.signing import (
    ES256,
    MAX_CREDENTIAL_ID_BYTES,
    MAX_FIELD_BYTES,
    SigningError,
    b64url,
    b64url_decode,
    check_authenticator_data,
    check_client_data,
)

MAX_CBOR_DEPTH = 8
MAX_CBOR_ITEMS = 256
"""Entries one CBOR array or map may hold."""

AT = 0x40
"""Attested credential data is included."""
ED = 0x80
"""Extension data is included."""
BE = 0x08
BS = 0x10
"""Backup eligible, backed up (a synced passkey)."""

COSE_KTY, COSE_ALG, COSE_CRV, COSE_X, COSE_Y = 1, 3, -1, -2, -3
COSE_EC2 = 2
COSE_P256 = 1


class RegistrationError(ValueError):
    """The registration response failed a check; the text names the check."""


# --- CBOR -------------------------------------------------------------------------------------------------


class _Reader:
    def __init__(self, data: bytes) -> None:
        self.data = data
        self.at = 0

    def take(self, n: int) -> bytes:
        if n < 0 or self.at + n > len(self.data):
            raise RegistrationError("CBOR: truncated")
        out = self.data[self.at : self.at + n]
        self.at += n
        return out

    def head(self) -> tuple[int, int]:
        """The major type and argument of the next item, refusing indefinite lengths and non-minimal heads."""
        first = self.take(1)[0]
        major, info = first >> 5, first & 0x1F
        if info < 24:
            return major, info
        if info > 27:
            raise RegistrationError("CBOR: an indefinite length or a reserved head")
        size = 1 << (info - 24)
        value = int.from_bytes(self.take(size), "big")
        if value < (24 if size == 1 else 1 << (8 * size // 2)):
            raise RegistrationError("CBOR: a head that is not in its shortest form")
        return major, value

    def item(self, depth: int = 0) -> Any:
        if depth > MAX_CBOR_DEPTH:
            raise RegistrationError("CBOR: nested too deep")
        major, value = self.head()
        if major == 0:
            return value
        if major == 1:
            return -1 - value
        if major == 2:
            return self.take(value)
        if major == 3:
            try:
                return self.take(value).decode("utf-8")
            except UnicodeDecodeError:
                raise RegistrationError("CBOR: a text string that is not UTF-8") from None
        if major == 4:
            if value > MAX_CBOR_ITEMS:
                raise RegistrationError("CBOR: an array that is too long")
            return [self.item(depth + 1) for _ in range(value)]
        if major == 5:
            if value > MAX_CBOR_ITEMS:
                raise RegistrationError("CBOR: a map that is too long")
            out: dict[Any, Any] = {}
            for _ in range(value):
                key = self.item(depth + 1)
                if not isinstance(key, int | str) or isinstance(key, bool):
                    raise RegistrationError("CBOR: a map key that is neither an integer nor text")
                if key in out:
                    raise RegistrationError("CBOR: a map key twice")
                out[key] = self.item(depth + 1)
            return out
        if major == 7 and value in (20, 21, 22):
            return {20: False, 21: True, 22: None}[value]
        raise RegistrationError("CBOR: a tag, a float or a simple value, which are not accepted")


def cbor_decode(data: bytes) -> Any:
    """One CBOR item that fills `data` exactly."""
    reader = _Reader(data)
    value = reader.item()
    if reader.at != len(data):
        raise RegistrationError("CBOR: bytes after the item")
    return value


# --- COSE -------------------------------------------------------------------------------------------------


def cose_to_spki(cose: Any) -> bytes:
    """The SPKI DER of a COSE_Key that is EC2, ES256, P-256, with 32-byte coordinates of a point on the
    curve, and nothing else in it."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    if not isinstance(cose, dict):
        raise RegistrationError("credential public key: not a COSE key")
    if set(cose) != {COSE_KTY, COSE_ALG, COSE_CRV, COSE_X, COSE_Y}:
        raise RegistrationError("credential public key: not exactly an EC2 key's labels")
    if cose[COSE_KTY] != COSE_EC2:
        raise RegistrationError("credential public key: key type is not EC2")
    if cose[COSE_ALG] != ES256:
        raise RegistrationError("credential public key: algorithm is not ES256 (-7)")
    if cose[COSE_CRV] != COSE_P256:
        raise RegistrationError("credential public key: curve is not P-256")
    x, y = cose[COSE_X], cose[COSE_Y]
    if not isinstance(x, bytes) or not isinstance(y, bytes) or len(x) != 32 or len(y) != 32:
        raise RegistrationError("credential public key: coordinates are not 32 bytes each")
    try:
        numbers = ec.EllipticCurvePublicNumbers(
            int.from_bytes(x, "big"), int.from_bytes(y, "big"), ec.SECP256R1()
        )
        key = numbers.public_key()
    except ValueError:
        raise RegistrationError("credential public key: not a point on P-256") from None
    return key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)


# --- the registration response ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Registered:
    """What an accepted registration gives: the credential id, the public key (SPKI DER), its COSE algorithm,
    and whether the authenticator says it may be synced (`backup eligible`)."""

    credential_id: bytes
    public_key: bytes
    alg: int
    backup_eligible: bool


def client_challenge(response: Any) -> bytes:
    """The challenge the browser put in `clientDataJSON` (decoded), so the caller can find which one of its
    challenges this is before the other checks. Raises RegistrationError."""
    client_data = _field(_inner(response), "clientDataJSON")
    try:
        data = json.loads(client_data.decode("utf-8"))
        challenge = data["challenge"] if isinstance(data, dict) else None
        return b64url_decode(challenge, 64, "challenge")
    except (ValueError, KeyError, TypeError, SigningError):
        raise RegistrationError("client data: no readable challenge") from None


def _inner(response: Any) -> Mapping[str, Any]:
    if not isinstance(response, Mapping) or not isinstance(response.get("response"), Mapping):
        raise RegistrationError("response: not a registration response")
    if response.get("type") != "public-key":
        raise RegistrationError("response: type is not public-key")
    return response["response"]


def _field(inner: Mapping[str, Any], name: str) -> bytes:
    try:
        return b64url_decode(inner.get(name), MAX_FIELD_BYTES, name)
    except SigningError as exc:
        raise RegistrationError(str(exc)) from None


def verify_registration(response: Any, *, challenge: bytes, origin: str, rp_id: str) -> Registered:
    """Check a registration response (the browser's `PublicKeyCredential.toJSON()`) made for `challenge` at
    `origin` for `rp_id`: client data of type `webauthn.create` with that challenge and origin, not in a
    cross-origin frame; attestation `none` with an empty statement; authenticator data with the RP id hash,
    the user-present, user-verified and attested-credential flags; a credential id of at most 1,023 bytes
    equal to `rawId`; an ES256 P-256 key; nothing after the last item. Raises RegistrationError."""
    inner = _inner(response)
    client_data = _field(inner, "clientDataJSON")
    attestation = _field(inner, "attestationObject")
    try:
        raw_id = b64url_decode(response.get("rawId"), MAX_CREDENTIAL_ID_BYTES, "rawId")
        check_client_data(client_data, type="webauthn.create", challenge_b64=b64url(challenge), origin=origin)
    except SigningError as exc:
        raise RegistrationError(str(exc)) from None
    if response.get("id") != response.get("rawId"):
        raise RegistrationError("response: id and rawId differ")

    statement = cbor_decode(attestation)
    if not isinstance(statement, dict) or set(statement) != {"fmt", "attStmt", "authData"}:
        raise RegistrationError("attestation object: not fmt, attStmt and authData")
    if statement["fmt"] != "none":
        raise RegistrationError("attestation object: format is not none")
    if statement["attStmt"] != {}:
        raise RegistrationError("attestation object: a none attestation with a statement")
    auth_data = statement["authData"]
    if not isinstance(auth_data, bytes):
        raise RegistrationError("attestation object: authData is not bytes")

    try:
        flags = check_authenticator_data(auth_data, rp_id=rp_id)
    except SigningError as exc:
        raise RegistrationError(str(exc)) from None
    if not flags & AT:
        raise RegistrationError("authenticator data: no attested credential")
    if flags & BS and not flags & BE:
        raise RegistrationError("authenticator data: backed up but not backup eligible")

    reader = _Reader(auth_data)
    reader.take(37 + 16)  # RP id hash, flags, counter (ignored), AAGUID (ignored: attestation is none)
    length = int.from_bytes(reader.take(2), "big")
    if not 0 < length <= MAX_CREDENTIAL_ID_BYTES:
        raise RegistrationError(f"credential id: empty or longer than {MAX_CREDENTIAL_ID_BYTES} bytes")
    credential_id = reader.take(length)
    if credential_id != raw_id:
        raise RegistrationError("credential id: differs from rawId")
    public_key = cose_to_spki(reader.item())
    # extension outputs: read strictly, then ignored
    if flags & ED and not isinstance(reader.item(), dict):
        raise RegistrationError("authenticator data: extensions are not a map")
    if reader.at != len(auth_data):
        raise RegistrationError("authenticator data: bytes after the last item")
    return Registered(credential_id, public_key, ES256, bool(flags & BE))
