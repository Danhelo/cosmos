"""Passkeys (docs/specs/26-signed-requests.md §3.2): enrol, list and remove one's own keys from a signed-in
browser session; read a project member's public keys; and let a live run's machine say which keys it trusts.

Enrolment takes a session only, with the same-origin check of every cookie write: an API token, an agent,
an OAuth app or a share link cannot add a key. A key enrolled through a stolen session is trusted by no
machine until someone runs `cosmos keys trust` on it, so enrolment asks for no re-authentication (§3.2).
The RP id is PUBLIC_URL's host and the origin its scheme and host (`cosmos.passkeys`). Responses and errors
never hold a credential id, a challenge or key bytes, except the public key of the members' list.

Every route answers 404 while COSMOS_PASSKEYS is off (the default until the web app can enrol a key and
requests are signed: spec 26's packages 26-C and 26-D).
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from cosmos import passkeys, signing
from cosmos.api.live_runs import run_key
from cosmos.auth import AuthContext, SettingsDep, current_auth, optional_auth, utcnow
from cosmos.db import DbSession
from cosmos.live_runs import KEY_PREFIX, opener_may_upload
from cosmos.models import Project, Run, User, UserPasskey
from cosmos.projects import load_caller, project_roles
from cosmos.ratelimit import RateLimited
from cosmos.scan import scan_text
from cosmos.webauthn import RegistrationError, client_challenge, verify_registration

OFF = "passkeys are turned off on this server (COSMOS_PASSKEYS)"


def passkeys_on(settings: SettingsDep) -> None:
    if not settings.passkeys:
        raise HTTPException(404, OFF)


router = APIRouter(tags=["passkeys"], dependencies=[Depends(passkeys_on)])

ENROL_PER_HOUR = 20
"""Calls a person may make to the options endpoint, and as many to the create endpoint, in an hour."""
MAX_FINGERPRINTS = 100
"""Fingerprints one `trusted` call may name."""


def session_user(ctx: Annotated[AuthContext, Depends(current_auth)]) -> User:
    """The person of a browser session (the same-origin check has run); 403 for any token."""
    if ctx.via != "session":
        raise HTTPException(403, "passkeys are managed from a signed-in browser session, not with a token")
    return ctx.user


SessionUser = Annotated[User, Depends(session_user)]


def _limit(request: Request, what: str, user: User) -> None:
    try:
        request.app.state.passkey_limiter.hit((what, user.id))
    except RateLimited as exc:
        raise HTTPException(
            429,
            f"too many passkey enrolment requests: at most {ENROL_PER_HOUR} an hour; "
            f"try again in {exc.retry_after} s",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc


def _passkey_json(row: UserPasskey) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "fingerprint": row.fingerprint,
        "backup_eligible": row.backup_eligible,
        "created_at": row.created_at,
        "last_used_at": row.last_used_at,
    }


def _count(db: DbSession, user: User) -> int:
    return db.scalar(
        select(func.count())
        .select_from(UserPasskey)
        .where(UserPasskey.user_id == user.id, UserPasskey.revoked_at.is_(None))
    )


TOO_MANY = f"at most {passkeys.MAX_KEYS} keys a person: remove one first"


# --- enrolment --------------------------------------------------------------------------------------------


class Empty(BaseModel):
    model_config = ConfigDict(extra="forbid")


@router.post("/api/passkeys/options")
def creation_options(
    request: Request, user: SessionUser, db: DbSession, settings: SettingsDep, body: Empty | None = None
) -> dict:
    """WebAuthn creation options with a fresh single-use challenge (5 minutes)."""
    _limit(request, "options", user)
    if _count(db, user) >= passkeys.MAX_KEYS:
        raise HTTPException(422, TOO_MANY)
    challenge = passkeys.new_challenge(db, user, utcnow())
    exclude = db.scalars(select(UserPasskey.credential_id).where(UserPasskey.user_id == user.id)).all()
    db.commit()
    return {
        "challenge": signing.b64url(challenge),
        "rp": {"id": passkeys.rp_id(settings), "name": "cosmos"},
        "user": {
            "id": passkeys.user_handle(settings, user),
            "name": user.login,
            "displayName": user.name or user.login,
        },
        "pubKeyCredParams": [{"type": "public-key", "alg": signing.ES256}],
        "timeout": int(passkeys.CHALLENGE_LIFETIME.total_seconds() * 1000),
        "authenticatorSelection": {"residentKey": "preferred", "userVerification": "required"},
        "attestation": "none",
        "excludeCredentials": [{"type": "public-key", "id": signing.b64url(c)} for c in exclude],
    }


class PasskeyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)
    response: dict[str, Any]
    """The browser's registration response (`PublicKeyCredential.toJSON()`)."""


def _refuse(reason: str) -> HTTPException:
    return HTTPException(422, f"passkey refused: {reason}")


@router.post("/api/passkeys", status_code=201)
def create_passkey(
    body: PasskeyCreate, request: Request, user: SessionUser, db: DbSession, settings: SettingsDep
) -> dict:
    """Enrol a key: 201 `Passkey`; 422 naming the check that failed."""
    _limit(request, "create", user)
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "name: empty")
    if label := scan_text(name):
        raise HTTPException(422, f"name: contains a secret matching pattern {label}")
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())  # one enrolment at a time
    try:
        challenge = client_challenge(body.response)
    except RegistrationError as exc:
        raise _refuse(str(exc)) from None
    if not passkeys.take_challenge(db, user, challenge, utcnow()):
        db.commit()
        raise _refuse("challenge: not one this account was given, already used, or expired")
    db.commit()  # the challenge is used up whatever follows
    try:
        registered = verify_registration(
            body.response,
            challenge=challenge,
            origin=passkeys.public_origin(settings),
            rp_id=passkeys.rp_id(settings),
        )
    except RegistrationError as exc:
        raise _refuse(str(exc)) from None
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    if _count(db, user) >= passkeys.MAX_KEYS:
        raise HTTPException(422, TOO_MANY)
    if db.scalar(select(UserPasskey.id).where(UserPasskey.credential_id == registered.credential_id)):
        raise _refuse("credential id: already enrolled")
    row = UserPasskey(
        user_id=user.id,
        credential_id=registered.credential_id,
        public_key=registered.public_key,
        alg=registered.alg,
        name=name,
        fingerprint=signing.fingerprint(registered.public_key),
        backup_eligible=registered.backup_eligible,
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise _refuse("credential id: already enrolled") from None
    db.refresh(row)
    return _passkey_json(row)


@router.get("/api/passkeys")
def list_passkeys(user: SessionUser, db: DbSession) -> dict:
    """The caller's keys (removed ones left out)."""
    return {"items": [_passkey_json(row) for row in passkeys.active_keys(db, user.id)]}


@router.delete("/api/passkeys/{passkey_id}", status_code=204)
def remove_passkey(passkey_id: int, user: SessionUser, db: DbSession) -> Response:
    """Remove one of the caller's keys: it is no longer listed or accepted by the server. Machines that
    trust it keep trusting it until `cosmos keys untrust`."""
    row = db.get(UserPasskey, passkey_id)
    if row is None or row.user_id != user.id or row.revoked_at is not None:
        raise HTTPException(404, "passkey not found")
    row.revoked_at = utcnow()
    db.commit()
    return Response(status_code=204)


# --- a member's public keys ---------------------------------------------------------------------------------


def _bearer(request: Request) -> str:
    header = request.headers.get("authorization", "")
    return header[7:].strip() if header.lower().startswith("bearer ") else ""


def _keyed_run(request: Request, db: DbSession, settings: SettingsDep) -> Run:
    """The live run whose run key the request carries (401 without a working one); 403 when whoever opened
    it can no longer upload to its project."""
    key = run_key(request, db, settings)
    run = db.get(Run, key.run_id)
    if run is None or run.deleted_at is not None or not opener_may_upload(db, settings, run):
        raise HTTPException(403, "this run key's run can no longer reach its project")
    return run


NOT_MEMBER = "not a member of this project"


@router.get("/api/users/{login}/passkeys")
def member_passkeys(
    login: str,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    project: Annotated[str, Query(min_length=1, max_length=100)],
) -> dict:
    """`login`'s unrevoked keys, public halves only, for a member of `project`: a session or a full-scope API
    token of a member, or the run key of a live run in that project. 404 when `login` is not a member,
    whether or not the account exists, and when it is ambiguous (`passkeys.user_by_login`)."""
    if _bearer(request).startswith(KEY_PREFIX):
        run = _keyed_run(request, db, settings)
        found = db.get(Project, run.project_id)
        if found is None or found.slug != project:
            raise HTTPException(404, "project not found")
    else:
        ctx = optional_auth(request, db, settings)
        if ctx is None:
            raise HTTPException(401, "not authenticated")
        if ctx.scope != "full":
            raise HTTPException(403, "this token may only be used for uploads")
        found = load_caller(db, settings, ctx.user, ctx.project_id).project(project)
    member = passkeys.user_by_login(db, login)  # an ambiguous login (two accounts, case apart) is no member
    if member is None or member.disabled or found.id not in project_roles(db, settings, member):
        raise HTTPException(404, NOT_MEMBER)
    return {
        "items": [
            {
                "fingerprint": row.fingerprint,
                "public_key": signing.b64url(row.public_key),
                "alg": row.alg,
                "name": row.name,
                "created_at": row.created_at,
            }
            for row in passkeys.active_keys(db, member.id)
        ]
    }


# --- what a machine trusts ----------------------------------------------------------------------------------


class Trusted(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fingerprints: list[str] = Field(max_length=MAX_FINGERPRINTS)
    machine: str = Field(min_length=1, max_length=100)


@router.post("/api/passkeys/trusted", status_code=204)
def declare_trusted(body: Trusted, request: Request, db: DbSession, settings: SettingsDep) -> Response:
    """A live run's machine says which keys its trust file holds (run key only). Informational: it records
    `declared_at` and the machine's name on those keys of members of the run's project, and ignores every
    other fingerprint without saying so. Nothing reads it as trust."""
    run = _keyed_run(request, db, settings)
    machine = body.machine.strip()
    if not machine:
        raise HTTPException(422, "machine: empty")
    if label := scan_text(machine):
        raise HTTPException(422, f"machine: contains a secret matching pattern {label}")
    wanted = set()
    for text in body.fingerprints:
        try:
            wanted.add(signing.parse_fingerprint(text))
        except signing.SigningError:
            continue
    if not wanted:
        return Response(status_code=204)
    rows = db.scalars(
        select(UserPasskey).where(UserPasskey.fingerprint.in_(wanted), UserPasskey.revoked_at.is_(None))
    ).all()
    now = utcnow()
    members: dict[int, bool] = {}
    for row in rows:
        if row.user_id not in members:
            owner = db.get(User, row.user_id)
            members[row.user_id] = (
                owner is not None
                and not owner.disabled
                and run.project_id in project_roles(db, settings, owner)
            )
        if members[row.user_id]:
            row.declared_at = now
            row.declared_machine = machine
    db.commit()
    return Response(status_code=204)
