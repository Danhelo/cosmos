"""RS256 JSON Web Tokens, by hand with `cryptography` (RFC 7515/7519; only what cosmos needs).

`encode_rs256` signs the GitHub App's own JWT (to ask for installation tokens). `decode_rs256` checks the
signature of a GitHub Actions OIDC token with a key from its issuer's JWKS (`public_key_from_jwk`); the claims
(issuer, audience, times) are checked by the caller.
"""

from __future__ import annotations

import base64
import binascii
import json
from functools import lru_cache
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

MAX_TOKEN_BYTES = 16 * 1024
"""Longer bearer values are not looked at (GitHub's OIDC tokens are about 1 KB)."""


class JwtError(Exception):
    """A token that is not a well-formed RS256 JWT, or whose signature does not verify."""


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text: str) -> bytes:
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (binascii.Error, ValueError) as exc:
        raise JwtError("invalid base64url") from exc


def _json_part(text: str) -> dict[str, Any]:
    try:
        value = json.loads(b64url_decode(text))
    except (ValueError, UnicodeDecodeError) as exc:
        raise JwtError("invalid JSON") from exc
    if not isinstance(value, dict):
        raise JwtError("not a JSON object")
    return value


def looks_like_jwt(token: str) -> bool:
    """Three dot-separated base64url parts, the first decoding to a JSON header (no verification)."""
    if len(token) > MAX_TOKEN_BYTES or token.count(".") != 2:
        return False
    try:
        _json_part(token.split(".", 1)[0])
    except JwtError:
        return False
    return True


@lru_cache(maxsize=4)
def load_private_key(pem: str) -> rsa.RSAPrivateKey:
    """The RSA private key of a PEM; raises JwtError when it is not one."""
    try:
        key = serialization.load_pem_private_key(pem.encode(), password=None)
    except (ValueError, TypeError) as exc:
        raise JwtError("the private key is not a PEM RSA key") from exc
    if not isinstance(key, rsa.RSAPrivateKey):
        raise JwtError("the private key is not an RSA key")
    return key


def encode_rs256(claims: dict[str, Any], private_key_pem: str, *, kid: str | None = None) -> str:
    """A compact JWT of `claims` signed with RS256 by the PEM private key."""
    header: dict[str, Any] = {"alg": "RS256", "typ": "JWT"}
    if kid is not None:
        header["kid"] = kid
    signing_input = ".".join(
        b64url_encode(json.dumps(part, separators=(",", ":")).encode()) for part in (header, claims)
    )
    signature = load_private_key(private_key_pem).sign(
        signing_input.encode(), padding.PKCS1v15(), hashes.SHA256()
    )
    return f"{signing_input}.{b64url_encode(signature)}"


def unverified_header(token: str) -> dict[str, Any]:
    """The JOSE header, to pick the key (`kid`) before verifying."""
    if len(token) > MAX_TOKEN_BYTES or token.count(".") != 2:
        raise JwtError("not a JWT")
    return _json_part(token.split(".", 1)[0])


def decode_rs256(token: str, key: rsa.RSAPublicKey) -> dict[str, Any]:
    """The claims of an RS256 JWT whose signature `key` verifies; raises JwtError otherwise."""
    header = unverified_header(token)
    if header.get("alg") != "RS256":
        raise JwtError(f"unsupported algorithm {str(header.get('alg'))[:20]!r}")
    signing_input, _, signature = token.rpartition(".")
    try:
        key.verify(b64url_decode(signature), signing_input.encode(), padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature as exc:
        raise JwtError("bad signature") from exc
    return _json_part(signing_input.split(".", 1)[1])


def public_key_from_jwk(jwk: dict[str, Any]) -> rsa.RSAPublicKey:
    """An RSA public key from a JWK (`kty: RSA`, base64url `n` and `e`)."""
    if jwk.get("kty") != "RSA" or not isinstance(jwk.get("n"), str) or not isinstance(jwk.get("e"), str):
        raise JwtError("not an RSA JWK")
    n = int.from_bytes(b64url_decode(jwk["n"]), "big")
    e = int.from_bytes(b64url_decode(jwk["e"]), "big")
    try:
        return rsa.RSAPublicNumbers(e, n).public_key()
    except ValueError as exc:
        raise JwtError("invalid RSA JWK") from exc


def jwk_from_public_key(key: rsa.RSAPublicKey, kid: str) -> dict[str, str]:
    """The JWK of an RSA public key (for fakes of GitHub's JWKS endpoint in tests)."""
    numbers = key.public_numbers()

    def encode(value: int) -> str:
        return b64url_encode(value.to_bytes((value.bit_length() + 7) // 8, "big"))

    return {
        "kty": "RSA",
        "use": "sig",
        "alg": "RS256",
        "kid": kid,
        "n": encode(numbers.n),
        "e": encode(numbers.e),
    }
