"""Passkeys on the server (docs/specs/26-signed-requests.md §3, §5.3): the origin and RP id the server stands
for, enrolment challenges, and the courtesy check of a signed request against `user_passkeys`.

The server holds public keys only. Nothing here makes a key trusted: trust is a person's act on their machine
(`cosmos keys trust`), and `declared_at` (what a machine said it trusts) is shown, never checked.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from collections.abc import Container, Mapping
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from cosmos import signing
from cosmos.config import Settings
from cosmos.models import PasskeyChallenge, User, UserPasskey

CHALLENGE_LIFETIME = timedelta(minutes=5)
MAX_OPEN_CHALLENGES = 5
"""Challenges one person may hold at once; asking for another drops the oldest."""
MAX_KEYS = 10
"""Unrevoked keys per person (§3.2)."""
DEFAULT_PORTS = {"http": 80, "https": 443}


def public_origin(settings: Settings) -> str:
    """The origin of PUBLIC_URL (scheme, host, and the port when it is not the scheme's default): what a
    browser puts in `clientDataJSON.origin` for a page of this server."""
    parts = urlsplit(settings.public_url)
    host = (parts.hostname or "").lower()
    port = parts.port
    if port is not None and port != DEFAULT_PORTS.get(parts.scheme):
        return f"{parts.scheme}://{host}:{port}"
    return f"{parts.scheme}://{host}"


def rp_id(settings: Settings) -> str:
    """The WebAuthn RP id: PUBLIC_URL's host, without a port."""
    return (urlsplit(settings.public_url).hostname or "").lower()


def user_handle(settings: Settings, user: User) -> str:
    """The opaque `user.id` of the creation options: an HMAC of the user's id under SECRET_KEY (base64url),
    so it names the person to their authenticator without saying who they are."""
    key = hashlib.sha256(f"cosmos:passkey-user:{settings.secret_key}".encode()).digest()
    return signing.b64url(hmac.new(key, str(user.id).encode(), hashlib.sha256).digest())


def _hash(challenge: bytes) -> bytes:
    return hashlib.sha256(challenge).digest()


def new_challenge(db: Session, user: User, now: datetime) -> bytes:
    """A fresh 32-byte challenge for `user`, kept (hashed) for CHALLENGE_LIFETIME; their expired ones and,
    beyond MAX_OPEN_CHALLENGES, their oldest are dropped. Flushes."""
    db.execute(
        delete(PasskeyChallenge).where(
            PasskeyChallenge.user_id == user.id, PasskeyChallenge.expires_at <= now
        )
    )
    open_ids = db.scalars(
        select(PasskeyChallenge.id)
        .where(PasskeyChallenge.user_id == user.id)
        .order_by(PasskeyChallenge.id.desc())
        .offset(MAX_OPEN_CHALLENGES - 1)
    ).all()
    if open_ids:
        db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.id.in_(open_ids)))
    challenge = secrets.token_bytes(32)
    db.add(
        PasskeyChallenge(
            user_id=user.id, challenge_hash=_hash(challenge), expires_at=now + CHALLENGE_LIFETIME
        )
    )
    db.flush()
    return challenge


def take_challenge(db: Session, user: User, challenge: bytes, now: datetime) -> bool:
    """Use up `challenge`: True when it is one `user` was given and it has not expired. It is deleted either
    way, so it never works twice. Flushes."""
    row = db.scalar(
        delete(PasskeyChallenge)
        .where(PasskeyChallenge.user_id == user.id, PasskeyChallenge.challenge_hash == _hash(challenge))
        .returning(PasskeyChallenge.expires_at)
    )
    return row is not None and row > now


def sweep_challenges(db: Session, now: datetime) -> int:
    """Delete expired enrolment challenges (the worker, hourly). Commits."""
    removed = db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.expires_at <= now)).rowcount
    db.commit()
    return removed or 0


def active_keys(db: Session, user_id: int) -> list[UserPasskey]:
    return list(
        db.scalars(
            select(UserPasskey)
            .where(UserPasskey.user_id == user_id, UserPasskey.revoked_at.is_(None))
            .order_by(UserPasskey.id)
        )
    )


def user_by_login(db: Session, login: str) -> User | None:
    """The account a GitHub login names, compared without case as GitHub does. `users.login` is unique only as
    spelled, so two accounts can differ in case alone (one renamed away, its login taken in another case): the
    one spelled exactly as asked wins, else the only one that matches without case. Several and none exact is
    ambiguous: None, never whichever row the database returns first."""
    found = db.scalars(select(User).where(func.lower(User.login) == login.lower())).all()
    exact = [user for user in found if user.login == login]
    if exact:
        return exact[0]
    return found[0] if len(found) == 1 else None


def check_request(
    db: Session,
    settings: Settings,
    request: Any,
    *,
    target: Mapping[str, Any],
    nonce: str,
    declared: Mapping[str, Any],
    allowed_authors: Container[str],
    now: datetime,
    seen_ids: Container[str],
    max_lifetime: timedelta,
) -> str | None:
    """The server's courtesy check of a signed request (§5.3), for the request and launch endpoints: the
    checks of §5.2 (`signing.verify_request`) against the author's unrevoked keys in `user_passkeys` that
    the target declared (`declared`: `{login: [fingerprints]}`, the stored `steer.keys` or the runner's
    keys; logins compared without case, as GitHub does; the author's account is `user_by_login`'s, and an
    ambiguous login has no keys), at this server's origin. Returns None or a reason of
    `signing.REASONS`; a signature made with a key of the author's that the target did not declare (or that
    was removed) is `key not trusted`. When it passes, the key's `last_used_at` is set (the caller commits).
    The machine checks again and its answer is the one shown. `allowed_authors` is the caller's."""
    author = request.get("author") if isinstance(request, Mapping) else None
    user = user_by_login(db, author) if isinstance(author, str) and len(author) <= 39 else None
    keys = active_keys(db, user.id) if user is not None else []
    # GitHub logins ignore case: a machine declares them lower-cased, users.login keeps GitHub's spelling
    declared = {login.lower(): f for login, f in declared.items() if isinstance(login, str)}
    named = declared.get(author.lower()) if isinstance(author, str) else None
    fingerprints = [f for f in named if isinstance(f, str)] if isinstance(named, list) else []
    trusted = [k for k in keys if any(signing.same_fingerprint(k.fingerprint, f) for f in fingerprints)]

    def keys_for(login: str) -> list[bytes]:
        return [k.public_key for k in trusted] if login == author else []

    reason = signing.verify_request(
        request,
        origin=public_origin(settings),
        target=target,
        nonce=nonce,
        keys_for=keys_for,
        allowed_authors=allowed_authors,
        now=now,
        seen_ids=seen_ids,
        max_lifetime=max_lifetime,
        rp_id=rp_id(settings),
    )
    try:
        credential_id = signing.b64url_decode(
            request["signature"]["credential_id"], signing.MAX_CREDENTIAL_ID_BYTES, "credential_id"
        )
    except (signing.SigningError, KeyError, TypeError):
        return reason
    named_key = (
        db.scalar(
            select(UserPasskey).where(
                UserPasskey.user_id == user.id, UserPasskey.credential_id == credential_id
            )
        )
        if user is not None
        else None
    )
    if reason == signing.SIGNATURE_MISMATCH and named_key is not None and named_key not in trusted:
        return signing.KEY_NOT_TRUSTED  # signed, or said to be, with a key the target did not declare
    if reason is None and named_key is not None and named_key in trusted:
        named_key.last_used_at = now
    return reason
