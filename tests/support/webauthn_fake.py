"""A software authenticator for tests (docs/specs/26-signed-requests.md §8): ES256 keys with `cryptography`,
registration responses with attestation `none` and assertions, shaped as a browser's
`PublicKeyCredential.toJSON()` gives them, with switches that make each kind of bad response.

Signatures are deterministic (RFC 6979), so a fixed key gives the same bytes every time; that is what makes
`scripts/make_signing_vectors.py` reproducible.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from cosmos.signing import b64url, canonical_json, challenge

UP, UV, BE, BS, AT, ED = 0x01, 0x04, 0x08, 0x10, 0x40, 0x80
AAGUID = bytes(16)


def cbor(value: Any) -> bytes:
    """Minimal CBOR (the subset WebAuthn uses), in shortest form."""

    def head(major: int, n: int) -> bytes:
        if n < 24:
            return bytes([major << 5 | n])
        for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
            if n < 1 << (8 * size):
                return bytes([major << 5 | info]) + n.to_bytes(size, "big")
        raise ValueError("too big")

    if value is False:
        return b"\xf4"
    if value is True:
        return b"\xf5"
    if value is None:
        return b"\xf6"
    if isinstance(value, int):
        return head(0, value) if value >= 0 else head(1, -1 - value)
    if isinstance(value, bytes):
        return head(2, len(value)) + value
    if isinstance(value, str):
        data = value.encode()
        return head(3, len(data)) + data
    if isinstance(value, list):
        return head(4, len(value)) + b"".join(cbor(v) for v in value)
    if isinstance(value, dict):
        return head(5, len(value)) + b"".join(cbor(k) + cbor(v) for k, v in value.items())
    raise TypeError(type(value).__name__)


class Authenticator:
    """One passkey: a P-256 key (from `secret`, a fixed integer, so tests and vectors are reproducible) and
    its credential id."""

    def __init__(
        self, secret: int, credential_id: bytes | None = None, *, backup_eligible: bool = True
    ) -> None:
        self.key = ec.derive_private_key(secret, ec.SECP256R1())
        self.credential_id = credential_id or hashlib.sha256(b"credential %d" % secret).digest()
        self.backup_eligible = backup_eligible

    @property
    def spki(self) -> bytes:
        return self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)

    def cose(self) -> dict[int, Any]:
        numbers = self.key.public_key().public_numbers()
        return {1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")}

    def _flags(self, base: int) -> int:
        return base | (BE | BS if self.backup_eligible else 0)

    # --- registration ---------------------------------------------------------------------------------

    def register(
        self,
        challenge_bytes: bytes,
        *,
        origin: str,
        rp_id: str,
        client_type: str = "webauthn.create",
        cross_origin: bool | None = None,
        flags: int | None = None,
        cose: dict[int, Any] | None = None,
        fmt: str = "none",
        att_stmt: dict[str, Any] | None = None,
        extensions: Any = None,
        trailing: bytes = b"",
        auth_data_trailing: bytes = b"",
        credential_id: bytes | None = None,
        raw_id: bytes | None = None,
    ) -> dict[str, Any]:
        """A registration response for `challenge_bytes`. Each keyword makes one thing wrong: another
        clientData type, a crossOrigin flag, other flags, another COSE key, another attestation format or a
        statement, bytes after the attestation object or after the authenticator data, another credential id
        in the authenticator data, or another `rawId`."""
        client: dict[str, Any] = {"type": client_type, "challenge": b64url(challenge_bytes), "origin": origin}
        if cross_origin is not None:
            client["crossOrigin"] = cross_origin
        cred = self.credential_id if credential_id is None else credential_id
        base = UP | UV | AT | (ED if extensions is not None else 0)
        auth_data = (
            hashlib.sha256(rp_id.encode()).digest()
            + bytes([self._flags(base) if flags is None else flags])
            + (0).to_bytes(4, "big")
            + AAGUID
            + len(cred).to_bytes(2, "big")
            + cred
            + cbor(self.cose() if cose is None else cose)
            + (cbor(extensions) if extensions is not None else b"")
            + auth_data_trailing
        )
        attestation = cbor({"fmt": fmt, "attStmt": att_stmt or {}, "authData": auth_data}) + trailing
        raw = b64url(self.credential_id if raw_id is None else raw_id)
        return {
            "id": raw,
            "rawId": raw,
            "type": "public-key",
            "response": {
                "clientDataJSON": b64url(json.dumps(client).encode()),
                "attestationObject": b64url(attestation),
                "transports": ["internal"],
            },
            "authenticatorAttachment": "platform",
            "clientExtensionResults": {},
        }

    # --- assertion ------------------------------------------------------------------------------------

    def get_assertion(
        self,
        challenge_bytes: bytes,
        *,
        origin: str,
        rp_id: str,
        client_type: str = "webauthn.get",
        cross_origin: bool | None = None,
        flags: int | None = None,
    ) -> dict[str, str]:
        """An assertion over `challenge_bytes`, as the four base64url fields a request's `signature` holds.
        The keywords make the client data or the flags wrong; the signature still verifies over them."""
        client: dict[str, Any] = {"type": client_type, "challenge": b64url(challenge_bytes), "origin": origin}
        if cross_origin is not None:
            client["crossOrigin"] = cross_origin
        client_data = json.dumps(client, separators=(",", ":")).encode()
        auth_data = (
            hashlib.sha256(rp_id.encode()).digest()
            + bytes([self._flags(UP | UV) if flags is None else flags])
            + (7).to_bytes(4, "big")
        )
        signature = self.key.sign(
            auth_data + hashlib.sha256(client_data).digest(),
            ec.ECDSA(hashes.SHA256(), deterministic_signing=True),
        )
        return {
            "credential_id": b64url(self.credential_id),
            "authenticator_data": b64url(auth_data),
            "client_data_json": b64url(client_data),
            "signature": b64url(signature),
        }

    def sign(self, envelope: dict[str, Any], *, rp_id: str | None = None, **bad: Any) -> dict[str, str]:
        """The signature fields for `envelope` (the dict of spec 26 §5.1), made at its origin."""
        origin = bad.pop("origin", envelope["origin"])
        rp_id = rp_id or envelope["origin"].split("://", 1)[1].split(":", 1)[0]
        return self.get_assertion(challenge(canonical_json(envelope)), origin=origin, rp_id=rp_id, **bad)


def request_of(envelope: dict[str, Any], signature: dict[str, str]) -> dict[str, Any]:
    """The request a machine receives: the envelope's own fields and the signature (no origin, target or
    nonce: the machine has its own)."""
    fields = ("id", "kind", "payload", "author", "created_at", "expires_at")
    return {**{k: envelope[k] for k in fields}, "signature": signature}
