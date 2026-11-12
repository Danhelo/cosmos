"""Signed requests (docs/specs/26-signed-requests.md §5): the one module a request signed with a passkey in a
browser is checked with, on the server (a courtesy, §5.3) and on the researcher's machine (the check that
counts, §5.2). Standard library at module level, so the plain CLI install imports it; `cryptography` is
imported only inside the functions that verify a signature (the `server`, `inspect` and `runner` extras).

- `canonical_json`: the bytes that are signed (§5.1, §7). UTF-8 JSON, object keys sorted by UTF-16 code
  units (what a browser's `Array.prototype.sort` does; the same as code points for every key below U+E000),
  no insignificant whitespace, no `\\uXXXX` escapes beyond the ones JSON requires, every string (keys too)
  NFC-normalised. Values are objects, arrays, strings, integers within ±(2**53 - 1) (what a browser's number
  holds exactly), `true`, `false` and `null`. A float, NaN, a non-string key, a lone surrogate, two keys that
  are equal once normalised, or anything too big or too deep is refused with `SigningError`.
- `envelope`: the dict of §5.1, from its parts, with strict types.
- `fingerprint`, `short_fingerprint`, `parse_fingerprint`, `same_fingerprint`: a key's fingerprint (§3.3).
- `verify_assertion`: §5.2 steps 3 to 5 for one public key.
- `verify_request`: §5.2 in order; it returns None or one of `REASONS` and never raises on what it was sent.

No error text here holds key material or a signature; fingerprints may be named.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
import unicodedata
from collections.abc import Callable, Container, Iterable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

VERSION = 1

SIGNATURE_MISMATCH = "signature did not match"
KEY_NOT_TRUSTED = "key not trusted"
EXPIRED = "expired"
REPLAYED = "replayed"
NOT_ALLOWED = "not allowed"
MALFORMED = "malformed"
REASONS = (SIGNATURE_MISMATCH, KEY_NOT_TRUSTED, EXPIRED, REPLAYED, NOT_ALLOWED, MALFORMED)
"""Every reason `verify_request` gives, the four of §5.2 and two more: `not allowed` for an author who is
neither the owner nor a declared steward, `malformed` for a request that cannot be read."""

ES256 = -7
"""The one COSE algorithm accepted: ECDSA over P-256 with SHA-256."""

MAX_SAFE_INTEGER = 2**53 - 1
MAX_DEPTH = 16
"""Nesting of objects and arrays in a payload, the envelope's own two levels included."""
MAX_ENVELOPE_BYTES = 64 * 1024
"""The canonical bytes of one envelope."""
MAX_FIELD_BYTES = 8 * 1024
"""Each decoded field of a signature (§7)."""
MAX_CREDENTIAL_ID_BYTES = 1023
MAX_KEYS = 10
"""Keys tried for one author (§5.2 step 2): more are not looked at."""
MAX_STRING_CHARS = 16 * 1024
CLOCK_SKEW = timedelta(minutes=2)
"""How far in the future an envelope's `created_at` may be (spec 22 §4.1 uses the same two minutes)."""

SIGNATURE_FIELDS = ("credential_id", "authenticator_data", "client_data_json", "signature")
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CROCKFORD_INPUT = str.maketrans({"I": "1", "L": "1", "O": "0"})
_FINGERPRINT = re.compile(r"[0-9A-HJKMNP-TV-Z]{16}")
_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})")
_KIND = re.compile(r"[a-z][a-z_]{0,31}")
_ORIGIN = re.compile(r"https?://[a-z0-9.-]+(?::[0-9]{1,5})?")
_RUN_SLUG = re.compile(r"[A-Za-z0-9_-]{1,100}")
_B64URL = re.compile(r"[A-Za-z0-9_-]*")

UP = 0x01
UV = 0x04
"""The user-present and user-verified flags of authenticator data."""


class SigningError(ValueError):
    """A value that cannot be signed or read as part of a signed request. Its text names the problem, never
    a value that came with it."""


# --- canonical bytes --------------------------------------------------------------------------------------


def _string(value: str, where: str, received: bool = False) -> str:
    if len(value) > MAX_STRING_CHARS:
        raise SigningError(f"{where}: a string longer than {MAX_STRING_CHARS} characters")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise SigningError(f"{where}: a lone surrogate in a string") from None
    if received and not unicodedata.is_normalized("NFC", value):
        raise SigningError(f"{where}: a string that is not NFC-normalised, so not what was signed")
    return unicodedata.normalize("NFC", value)


def _utf16(key: str) -> bytes:
    return key.encode("utf-16-be")


def _encode(value: Any, out: list[str], depth: int, where: str, received: bool) -> None:
    if depth > MAX_DEPTH:
        raise SigningError(f"{where}: nested deeper than {MAX_DEPTH}")
    if value is None:
        out.append("null")
    elif value is True:
        out.append("true")
    elif value is False:
        out.append("false")
    elif isinstance(value, int):
        if not -MAX_SAFE_INTEGER <= value <= MAX_SAFE_INTEGER:
            raise SigningError(f"{where}: an integer outside ±(2**53 - 1); send it as a decimal string")
        out.append(str(int(value)))
    elif isinstance(value, float):
        raise SigningError(f"{where}: a float; numbers are integers or decimal strings")
    elif isinstance(value, str):
        out.append(json.dumps(_string(value, where, received), ensure_ascii=False))
    elif isinstance(value, list | tuple):
        out.append("[")
        for i, item in enumerate(value):
            if i:
                out.append(",")
            _encode(item, out, depth + 1, f"{where}[{i}]", received)
        out.append("]")
    elif isinstance(value, Mapping):
        items: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise SigningError(f"{where}: an object key that is not a string")
            normal = _string(key, where, received)
            if normal in items:
                raise SigningError(f"{where}: two keys that are the same once NFC-normalised")
            items[normal] = item
        out.append("{")
        for i, key in enumerate(sorted(items, key=_utf16)):
            if i:
                out.append(",")
            out.append(json.dumps(key, ensure_ascii=False))
            out.append(":")
            _encode(items[key], out, depth + 1, f"{where}.{key}" if len(key) <= 40 else where, received)
        out.append("}")
    else:
        raise SigningError(f"{where}: a {type(value).__name__}, which JSON has no form for here")


def canonical_json(value: Any, *, received: bool = False) -> bytes:
    """The canonical bytes of `value` (the module docstring says which). Raises SigningError.

    `received=True` is for a request as it arrived: there every string and key must already be NFC, since
    the browser signs NFC text and sends it as signed, and what is acted on must be exactly what was
    signed (R17). A string NFC would change is refused rather than normalised."""
    out: list[str] = []
    _encode(value, out, 0, "$", received)
    data = "".join(out).encode("utf-8")
    if len(data) > MAX_ENVELOPE_BYTES:
        raise SigningError(f"more than {MAX_ENVELOPE_BYTES} bytes once encoded")
    return data


def b64url(data: bytes) -> str:
    """base64url without padding, as WebAuthn writes it."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text: Any, limit: int = MAX_FIELD_BYTES, where: str = "value") -> bytes:
    """Strict base64url: no padding, no other characters, canonical trailing bits, at most `limit` bytes."""
    if not isinstance(text, str):
        raise SigningError(f"{where}: not a base64url string")
    if len(text) > (limit * 4 + 2) // 3 or len(text) % 4 == 1 or not _B64URL.fullmatch(text):
        raise SigningError(f"{where}: not base64url, or longer than {limit} bytes")
    try:
        data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (binascii.Error, ValueError):
        raise SigningError(f"{where}: not base64url") from None
    if b64url(data) != text:
        raise SigningError(f"{where}: not in canonical base64url")
    return data


def challenge(envelope_bytes: bytes) -> bytes:
    """What the browser passes as the WebAuthn challenge: SHA-256 of the canonical bytes (§5.1)."""
    return hashlib.sha256(envelope_bytes).digest()


# --- the envelope ------------------------------------------------------------------------------------------


def rfc3339(moment: datetime) -> str:
    """`moment` (timezone-aware) as the envelope writes times: UTC, whole seconds, `Z`."""
    if moment.tzinfo is None:
        raise SigningError("a time without a timezone")
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(text: Any, where: str = "time") -> datetime:
    if not isinstance(text, str) or not _TIME.fullmatch(text):
        raise SigningError(f"{where}: not an RFC 3339 time in whole seconds with Z")
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
    except ValueError:
        raise SigningError(f"{where}: not a valid date and time") from None


def check_target(target: Any) -> dict[str, Any]:
    """`{"run": "<slug>"}` or `{"runner": <id>}`."""
    if isinstance(target, Mapping) and len(target) == 1:
        if isinstance(run := target.get("run"), str) and _RUN_SLUG.fullmatch(run):
            return {"run": run}
        runner = target.get("runner")
        if isinstance(runner, int) and not isinstance(runner, bool) and 0 < runner <= MAX_SAFE_INTEGER:
            return {"runner": runner}
    raise SigningError('target: neither {"run": <slug>} nor {"runner": <id>}')


def check_nonce(nonce: Any) -> str:
    if not isinstance(nonce, str) or len(b64url_decode(nonce, 16, "nonce")) != 16:
        raise SigningError("nonce: not 16 bytes in base64url")
    return nonce


def check_origin(origin: Any) -> str:
    if not isinstance(origin, str) or not _ORIGIN.fullmatch(origin):
        raise SigningError("origin: not a lower-case http(s) origin without a path")
    return origin


def envelope(
    *,
    origin: str,
    target: Mapping[str, Any],
    nonce: str,
    id: str,
    kind: str,
    payload: Mapping[str, Any],
    author: str,
    created_at: str,
    expires_at: str,
) -> dict[str, Any]:
    """The envelope of §5.1 from its parts. Raises SigningError on a part of the wrong type or shape;
    `canonical_json` of the result is what is signed."""
    if not isinstance(id, str) or not _UUID.fullmatch(id):
        raise SigningError("id: not a lower-case UUID")
    if not isinstance(kind, str) or not _KIND.fullmatch(kind):
        raise SigningError("kind: not a request kind")
    if not isinstance(payload, Mapping):
        raise SigningError("payload: not an object")
    if not isinstance(author, str) or not _LOGIN.fullmatch(author):
        raise SigningError("author: not a login")
    parse_time(created_at, "created_at")
    parse_time(expires_at, "expires_at")
    return {
        "v": VERSION,
        "origin": check_origin(origin),
        "target": check_target(target),
        "nonce": check_nonce(nonce),
        "id": id,
        "kind": kind,
        "payload": dict(payload),
        "author": author,
        "created_at": created_at,
        "expires_at": expires_at,
    }


# --- fingerprints ------------------------------------------------------------------------------------------


def fingerprint(spki_der: bytes) -> str:
    """The key's fingerprint (§3.3): the first 80 bits of SHA-256 over its SPKI DER, in Crockford base32, as
    four groups of four (`K7QM-2XPA-9RTD-HW4C`)."""
    bits = int.from_bytes(hashlib.sha256(spki_der).digest()[:10], "big")
    chars = "".join(CROCKFORD[(bits >> (75 - 5 * i)) & 31] for i in range(16))
    return "-".join(chars[i : i + 4] for i in range(0, 16, 4))


def short_fingerprint(value: str) -> str:
    """The first group of a fingerprint (`K7QM`)."""
    return parse_fingerprint(value)[:4]


def parse_fingerprint(text: Any) -> str:
    """A fingerprint as a person typed or pasted it, in its written form: case does not matter, dashes and
    spaces are optional, and Crockford's I and L (read as 1) and O (read as 0) are accepted. Raises
    SigningError otherwise."""
    if not isinstance(text, str) or len(text) > 64:
        raise SigningError("not a fingerprint")
    chars = re.sub(r"[\s-]", "", text).upper().translate(_CROCKFORD_INPUT)
    if not _FINGERPRINT.fullmatch(chars):
        raise SigningError("not a fingerprint: 16 characters of Crockford base32 in four groups")
    return "-".join(chars[i : i + 4] for i in range(0, 16, 4))


def same_fingerprint(a: Any, b: Any) -> bool:
    """Whether two written fingerprints name the same key, compared in constant time; False when either is
    not a fingerprint."""
    try:
        left, right = parse_fingerprint(a), parse_fingerprint(b)
    except SigningError:
        return False
    return hmac.compare_digest(left.encode(), right.encode())


# --- verification ------------------------------------------------------------------------------------------


def _signature_fields(signature: Any) -> dict[str, bytes]:
    if not isinstance(signature, Mapping):
        raise SigningError("signature: not an object")
    fields = {}
    for name in SIGNATURE_FIELDS:
        limit = MAX_CREDENTIAL_ID_BYTES if name == "credential_id" else MAX_FIELD_BYTES
        fields[name] = b64url_decode(signature.get(name), limit, f"signature.{name}")
    if not fields["credential_id"] or len(fields["authenticator_data"]) < 37:
        raise SigningError("signature: an empty credential id or authenticator data under 37 bytes")
    return fields


def _der_length(data: bytes, at: int) -> tuple[int, int]:
    if at >= len(data) or data[at] >= 0x80:  # an ES256 signature never needs the long form
        raise SigningError("signature: not strict DER")
    return data[at], at + 1


def _der_integer(data: bytes, at: int) -> tuple[int, int]:
    if at >= len(data) or data[at] != 0x02:
        raise SigningError("signature: not strict DER")
    length, at = _der_length(data, at + 1)
    body = data[at : at + length]
    if length == 0 or len(body) != length or length > 33:
        raise SigningError("signature: not strict DER")
    if body[0] & 0x80 or (length > 1 and body[0] == 0 and not body[1] & 0x80):
        raise SigningError("signature: a negative or non-minimal integer")
    return int.from_bytes(body, "big"), at + length


P256_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551


def parse_der_signature(data: bytes) -> tuple[int, int]:
    """`(r, s)` of an ECDSA signature in strict DER: one SEQUENCE of two minimal positive INTEGERs below the
    P-256 group order, nothing after it. Low S is not required (WebAuthn does not ask for it)."""
    if len(data) < 8 or data[0] != 0x30:
        raise SigningError("signature: not strict DER")
    length, at = _der_length(data, 1)
    if at + length != len(data):
        raise SigningError("signature: not strict DER")
    r, at = _der_integer(data, at)
    s, at = _der_integer(data, at)
    if at != len(data) or not 0 < r < P256_ORDER or not 0 < s < P256_ORDER:
        raise SigningError("signature: not strict DER")
    return r, s


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise SigningError("client data: a key twice")
        out[key] = value
    return out


def _client_data(raw: bytes) -> dict[str, Any]:
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SigningError("client data: not JSON") from None
    if not isinstance(data, dict):
        raise SigningError("client data: not an object")
    return data


def check_client_data(raw: bytes, *, type: str, challenge_b64: str, origin: str) -> None:
    """The checks on `clientDataJSON` both ceremonies share: its `type`, its `origin` exactly, its
    `challenge` exactly, and no `crossOrigin: true`. Raises SigningError naming the check that failed."""
    data = _client_data(raw)
    if data.get("type") != type:
        raise SigningError(f"client data: type is not {type}")
    got = data.get("challenge")
    if not isinstance(got, str) or not hmac.compare_digest(got.encode(), challenge_b64.encode()):
        raise SigningError("client data: challenge does not match")
    if data.get("origin") != origin:
        raise SigningError("client data: origin does not match")
    if data.get("crossOrigin", False) is not False:
        raise SigningError("client data: made in a cross-origin frame")


def check_authenticator_data(data: bytes, *, rp_id: str) -> int:
    """The checks on authenticator data both ceremonies share: the RP id hash, and the user-present and
    user-verified flags. Returns the flags byte; raises SigningError naming the check that failed."""
    if len(data) < 37:
        raise SigningError("authenticator data: shorter than 37 bytes")
    if not hmac.compare_digest(data[:32], hashlib.sha256(rp_id.encode("utf-8")).digest()):
        raise SigningError("authenticator data: RP id hash does not match")
    flags = data[32]
    if not flags & UP:
        raise SigningError("authenticator data: user not present")
    if not flags & UV:
        raise SigningError("authenticator data: user not verified")
    return flags


def load_es256_key(spki_der: bytes) -> Any:
    """The P-256 public key in `spki_der`; raises SigningError for anything else."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import load_der_public_key

    try:
        key = load_der_public_key(spki_der)
    except (ValueError, TypeError):
        raise SigningError("public key: not SPKI DER") from None
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise SigningError("public key: not a P-256 key")
    return key


def can_verify() -> bool:
    """Whether `cryptography` is here, without which no signature can be verified (§6)."""
    try:
        import cryptography.hazmat.primitives.asymmetric.ec  # noqa: F401
    except ImportError:
        return False
    return True


def _check_assertion(
    envelope_bytes: bytes, fields: dict[str, bytes], spki_der: bytes, origin: str, rp_id: str
) -> None:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    key = load_es256_key(spki_der)
    r, s = parse_der_signature(fields["signature"])
    signed = fields["authenticator_data"] + hashlib.sha256(fields["client_data_json"]).digest()
    try:
        key.verify(encode_dss_signature(r, s), signed, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        raise SigningError("the signature does not verify with this key") from None
    check_client_data(
        fields["client_data_json"],
        type="webauthn.get",
        challenge_b64=b64url(challenge(envelope_bytes)),
        origin=origin,
    )
    check_authenticator_data(fields["authenticator_data"], rp_id=rp_id)


def verify_assertion(
    envelope_bytes: bytes, signature: Mapping[str, Any], public_key: bytes, *, origin: str, rp_id: str
) -> bool:
    """§5.2 steps 3 to 5 for one key: the ES256 signature over `authenticator_data || SHA-256(client_data_json)`
    verifies with `public_key` (SPKI DER); the client data is a `webauthn.get` made at `origin` (not in a
    cross-origin frame) over the challenge base64url(SHA-256(`envelope_bytes`)); the authenticator data
    names `rp_id` and has the user-present and user-verified flags. The signature counter is ignored.
    `signature` holds the four base64url fields. True when all of it holds; False otherwise, never raising
    (also False without `cryptography`)."""
    if not can_verify():
        return False
    try:
        fields = _signature_fields(signature)
        _check_assertion(envelope_bytes, fields, public_key, origin, rp_id)
    except (SigningError, ValueError, TypeError):
        return False
    return True


def rp_id_of(origin: str) -> str:
    """The RP id for an origin: its host, without the port."""
    host = check_origin(origin).split("://", 1)[1]
    return host.rsplit(":", 1)[0] if ":" in host else host


def verify_request(
    request: Any,
    *,
    origin: str,
    target: Mapping[str, Any],
    nonce: str,
    keys_for: Callable[[str], Iterable[bytes]],
    allowed_authors: Container[str],
    now: datetime,
    seen_ids: Container[str],
    max_lifetime: timedelta,
    rp_id: str | None = None,
) -> str | None:
    """§5.2 for one received request: None when it may be applied (step 7, the declaration's other limits,
    is the caller's), else the reason it is refused, one of `REASONS`. Never raises on what `request` holds.

    `request` holds `id`, `kind`, `payload`, `author`, `created_at`, `expires_at` and `signature` (other
    fields are ignored: `origin`, `target` and `nonce` are the caller's own, never the request's).
    `keys_for(author)` gives the SPKI DER keys trusted for `author` on this machine and server; at most
    `MAX_KEYS` are tried. `allowed_authors` holds the owner and the declared stewards. `seen_ids` holds the
    ids already accepted by this run or runner process: the caller records an accepted request's id there
    until it expires. `rp_id` defaults to the host of `origin`.

    Without `cryptography` every readable request is `key not trusted`. In order: a request that cannot be
    read is `malformed` (also one whose payload holds a string or key that is not already NFC: the signed
    bytes are of the normalised text, so the text acted on must be that text); an author with no trusted
    key, `key not trusted`; a signature that verifies with none of them (an altered field, another run's
    nonce, another origin, a key this machine does not trust), `signature did not match`; then `not
    allowed`, `expired` (also a lifetime over `max_lifetime`, or a `created_at` over two minutes ahead of
    `now`) and `replayed`."""
    try:
        if not isinstance(request, Mapping):
            raise SigningError("not an object")
        fields = _signature_fields(request.get("signature"))
        built = envelope(
            origin=origin,
            target=target,
            nonce=nonce,
            id=request.get("id"),
            kind=request.get("kind"),
            payload=request.get("payload"),
            author=request.get("author"),
            created_at=request.get("created_at"),
            expires_at=request.get("expires_at"),
        )
        envelope_bytes = canonical_json(built, received=True)
        created_at = parse_time(built["created_at"])
        expires_at = parse_time(built["expires_at"])
        rp_id = rp_id or rp_id_of(origin)
    except (SigningError, ValueError, TypeError, RecursionError):
        return MALFORMED

    if not can_verify():
        return KEY_NOT_TRUSTED  # nothing can be checked here, as with a Verifier that turned itself off
    author = built["author"]
    keys = []
    for key in keys_for(author):
        if len(keys) == MAX_KEYS:
            break
        if isinstance(key, bytes) and key:
            keys.append(key)
    if not keys:
        return KEY_NOT_TRUSTED
    verified = False
    for key in keys:
        try:
            _check_assertion(envelope_bytes, fields, key, origin, rp_id)
        except (SigningError, ValueError, TypeError):
            continue
        verified = True
        break
    if not verified:
        return SIGNATURE_MISMATCH

    if author not in allowed_authors:
        return NOT_ALLOWED
    if (
        expires_at <= now
        or expires_at <= created_at
        or expires_at - created_at > max_lifetime
        or created_at > now + CLOCK_SKEW
    ):
        return EXPIRED
    if built["id"] in seen_ids:
        return REPLAYED
    return None
