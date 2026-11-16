"""Frame tokens (docs/specs/16-reports.md, 4.2): what addresses an uploaded report in its cookie-less frame.

A token is `cosf_{payload}.{mac}`, both base64url without padding. The payload packs five unsigned 32-bit
integers: the run id, its project id, the minting user's id or 0, the share link's id or 0, and the expiry
in Unix seconds. The MAC is HMAC-SHA256 of the payload text, under a key derived from `COSMOS_SECRET_KEY`, cut
to 22 characters. Nothing is stored: the frames endpoint reads the token, then checks the run, the user or
the link again on every request (`cosmos.api.frames`). A token lives 8 hours, and never past its share link.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import re
import struct
from dataclasses import dataclass
from datetime import UTC, datetime

PREFIX = "cosf_"
TTL_SECONDS = 8 * 3600
MAC_CHARS = 22
_PAYLOAD = struct.Struct(">5I")
TOKEN_PATTERN = re.compile(r"cosf_([A-Za-z0-9_-]{27})\.([A-Za-z0-9_-]{22})")
"""A token as `mint` writes it: 20 bytes of payload are 27 characters."""


@dataclass(frozen=True)
class FrameToken:
    """What a token carries. `user_id` and `link_id` are None when it was minted without one."""

    run_id: int
    project_id: int
    user_id: int | None
    link_id: int | None
    expires: int
    """Unix seconds."""

    @property
    def expires_at(self) -> datetime:
        return datetime.fromtimestamp(self.expires, UTC)

    def expired(self, now: datetime | None = None) -> bool:
        return (now or datetime.now(UTC)).timestamp() >= self.expires


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _key(secret_key: str) -> bytes:
    return hmac.new(secret_key.encode(), b"cosmos frame token", hashlib.sha256).digest()


def _mac(secret_key: str, payload: str) -> str:
    return _b64(hmac.new(_key(secret_key), payload.encode(), hashlib.sha256).digest())[:MAC_CHARS]


def mint(
    secret_key: str,
    *,
    run_id: int,
    project_id: int,
    user_id: int | None = None,
    link_id: int | None = None,
    link_expires: datetime | None = None,
    now: datetime | None = None,
) -> tuple[str, FrameToken]:
    """A new token and what it carries: 8 hours from `now`, or until `link_expires` when that is sooner."""
    expires = int((now or datetime.now(UTC)).timestamp()) + TTL_SECONDS
    if link_expires is not None:
        expires = min(expires, int(link_expires.timestamp()))
    frame = FrameToken(run_id, project_id, user_id or None, link_id or None, expires)
    payload = _b64(_PAYLOAD.pack(run_id, project_id, user_id or 0, link_id or 0, max(expires, 0)))
    return f"{PREFIX}{payload}.{_mac(secret_key, payload)}", frame


def read(secret_key: str, token: str) -> FrameToken | None:
    """What a well-formed token with a valid MAC carries, expired or not; None for anything else."""
    match = TOKEN_PATTERN.fullmatch(token)
    if match is None:
        return None
    payload, mac = match.groups()
    if not hmac.compare_digest(mac, _mac(secret_key, payload)):
        return None
    try:
        run_id, project_id, user_id, link_id, expires = _PAYLOAD.unpack(
            base64.urlsafe_b64decode(payload + "=")
        )
    except (binascii.Error, ValueError, struct.error):
        return None
    return FrameToken(run_id, project_id, user_id or None, link_id or None, expires)
