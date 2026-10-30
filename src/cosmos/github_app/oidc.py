"""Uploads from GitHub Actions with no stored secret (docs/specs/02-github-app.md "Uploads from CI with OIDC").

A workflow with `permissions: id-token: write` asks GitHub for an OIDC token whose audience is this server
(COSMOS_OIDC_AUDIENCE, default PUBLIC_URL) and sends it as the bearer of `POST /api/uploads`:

1. the token is an RS256 JWT from COSMOS_OIDC_ISSUER, signed by a key of the issuer's JWKS (cached an hour,
   fetched again for an unknown `kid`, at most once a minute), for our audience, valid now and at most ten
   minutes old;
2. its `repository_id` names an active repo link with `ci.upload` on and the App installed (403 otherwise);
3. the manifest's commit is the workflow's: the `sha` claim, or for a pull request (`ref` =
   `refs/pull/N/merge`, whose `sha` is GitHub's merge commit) the PR head that merge commit was made of (its
   second parent, which the App looks up; the PR's current head when GitHub does not say), even if the PR
   has moved on since; `pr` and `branch` come from GitHub (422 on a mismatch);
4. the run is uploaded by the repository's bot user (`<owner>/<repo>[ci]`, `uploader` in that project only)
   and `runs.source` records the workflow run;
5. blob PUTs and `finish` take an OIDC token of the same workflow run, or the `upload_token` the first answer
   returns (an hour, that run only), which the CLI uses after its first call.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from cosmos import auth
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.github import GitHubError
from cosmos.github_app import client, installations
from cosmos.github_app.credentials import github_credentials
from cosmos.github_app.installations import repo_ci
from cosmos.github_app.jwt import (
    JwtError,
    b64url_decode,
    b64url_encode,
    decode_rs256,
    looks_like_jwt,
    public_key_from_jwk,
    unverified_header,
)
from cosmos.models import ProjectRepo, Run
from cosmos.projects import Caller, Opened

log = logging.getLogger(__name__)

UPLOAD_TOKEN_PREFIX = "cos_up_"
UPLOAD_TOKEN_TTL = 3600
MAX_TOKEN_AGE = 600
"""An OIDC token older than this (by `iat`) is refused, whatever its `exp`."""
LEEWAY = 60
"""Clock difference tolerated on `exp`, `nbf` and `iat`."""
JWKS_TTL = timedelta(hours=1)
JWKS_REFETCH_AFTER = timedelta(minutes=1)
"""The JWKS is asked for at most this often, whether that worked or not, so made-up tokens cannot hammer
GitHub (or tie up the server while GitHub is slow)."""
NOT_SET_UP = "this repository is not set up for cosmos uploads"
REQUIRED_CLAIMS = ("repository", "repository_id", "run_id", "sha", "ref", "event_name")
PULL_REF = re.compile(r"^refs/pull/(\d+)/(?:merge|head)$")


@dataclass
class _Jwks:
    """An issuer's keys and when they were fetched; when they were last asked for, and why that failed."""

    keys: dict[str, rsa.RSAPublicKey] = field(default_factory=dict)
    fetched_at: datetime | None = None
    tried_at: datetime | None = None
    error: str | None = None


_jwks: dict[str, _Jwks] = {}
_jwks_lock = threading.Lock()
_fetch_lock = threading.Lock()
"""One JWKS fetch at a time: requests that need one meanwhile wait for it and use its answer."""


def clear_caches() -> None:
    with _jwks_lock:
        _jwks.clear()


@dataclass(frozen=True)
class CiIdentity:
    """Who is uploading: a workflow run of a repository, from its OIDC token or an upload token."""

    repository_id: int
    run_id: str
    repository: str = ""
    run_attempt: str | None = None
    workflow: str | None = None
    actor: str | None = None
    event: str = ""
    ref: str = ""
    sha: str = ""
    upload: str | None = None
    """For an upload token: the slug of the one run it may continue."""

    @classmethod
    def from_claims(cls, claims: dict[str, Any]) -> CiIdentity:
        def text(key: str) -> str | None:
            value = claims.get(key)
            return str(value) if isinstance(value, str | int) and not isinstance(value, bool) else None

        try:
            repository_id = int(str(claims["repository_id"]))
        except (KeyError, ValueError):
            raise HTTPException(401, "the GitHub OIDC token has no valid repository_id") from None
        return cls(
            repository_id=repository_id,
            run_id=text("run_id") or "",
            repository=text("repository") or "",
            run_attempt=text("run_attempt"),
            workflow=text("workflow"),
            actor=text("actor"),
            event=text("event_name") or "",
            ref=text("ref") or "",
            sha=(text("sha") or "").lower(),
        )


@dataclass
class CiCaller(Caller):
    """An upload from GitHub Actions: the repository's bot user, `uploader` in the linked project only."""

    ci: CiIdentity = field(default_factory=lambda: CiIdentity(0, ""))
    link: ProjectRepo | None = None


# --- the OIDC token ---------------------------------------------------------------------------


def _fetch_jwks(settings: Settings) -> dict[str, rsa.RSAPublicKey]:
    url = f"{settings.oidc_issuer}/.well-known/jwks"
    response = httpx.get(url, headers={"Accept": "application/json"}, timeout=client.TIMEOUT)
    data = client.json_of(client.expect(response, "the OIDC issuer's keys"), "JWKS")
    keys: dict[str, rsa.RSAPublicKey] = {}
    for jwk in data.get("keys", []) if isinstance(data, dict) else []:
        if isinstance(jwk, dict) and isinstance(jwk.get("kid"), str):
            try:
                keys[jwk["kid"]] = public_key_from_jwk(jwk)
            except JwtError:
                continue
    return keys


def _cached_key(issuer: str, kid: str, now: datetime) -> tuple[rsa.RSAPublicKey | None, bool]:
    """The key `kid` from the cache, and whether the JWKS should be fetched first. Raises GitHubError while
    the last fetch, less than JWKS_REFETCH_AFTER ago, failed and the key is not cached."""
    with _jwks_lock:
        state = _jwks.setdefault(issuer, _Jwks())
        key = state.keys.get(kid)
        if key is not None and state.fetched_at is not None and now - state.fetched_at < JWKS_TTL:
            return key, False
        if state.tried_at is None or now - state.tried_at >= JWKS_REFETCH_AFTER:
            return key, True
        if key is None and state.error is not None:
            raise GitHubError(f"the OIDC issuer's keys could not be fetched a moment ago ({state.error})")
        return key, False  # an unknown kid, or keys an hour old that could not be fetched again


def signing_key(settings: Settings, kid: str) -> rsa.RSAPublicKey | None:
    """The issuer's key `kid`, from the cached JWKS. The JWKS is fetched again when it is an hour old or
    `kid` is unknown, but at most once a minute, whether that worked or not, and by one request at a time.
    Keys an hour old are used while the issuer cannot be reached. Raises GitHubError or httpx.HTTPError
    when the key is not cached and the JWKS cannot be fetched."""
    issuer = settings.oidc_issuer
    key, due = _cached_key(issuer, kid, datetime.now(UTC))
    if not due:
        return key
    with _fetch_lock:
        now = datetime.now(UTC)
        key, due = _cached_key(issuer, kid, now)  # fetched while this request waited
        if not due:
            return key
        try:
            keys = _fetch_jwks(settings)
        except (GitHubError, httpx.HTTPError) as exc:
            with _jwks_lock:
                _jwks[issuer].tried_at, _jwks[issuer].error = now, str(exc) or type(exc).__name__
            if key is not None:
                log.warning("fetching the OIDC issuer's keys failed, using the cached ones: %s", exc)
                return key
            raise
        with _jwks_lock:
            _jwks[issuer] = _Jwks(keys=keys, fetched_at=now, tried_at=now)
    return keys.get(kid)


def verify_actions_token(settings: Settings, token: str) -> dict[str, Any]:
    """The claims of a valid GitHub Actions OIDC token for this server; 401 otherwise (503 when the issuer's
    keys cannot be fetched)."""
    try:
        header = unverified_header(token)
        kid = header.get("kid")
        if not isinstance(kid, str):
            raise JwtError("no kid")
        try:
            key = signing_key(settings, kid)
        except (GitHubError, httpx.HTTPError) as exc:
            log.warning("fetching the OIDC issuer's keys failed: %s", exc)
            raise HTTPException(503, "cannot check the GitHub OIDC token right now; try again") from None
        if key is None:
            raise JwtError("unknown signing key")
        claims = decode_rs256(token, key)
    except JwtError as exc:
        raise HTTPException(401, f"invalid GitHub OIDC token ({exc})") from None
    if claims.get("iss") != settings.oidc_issuer:
        raise HTTPException(401, "the GitHub OIDC token comes from another issuer")
    audience = claims.get("aud")
    audiences = audience if isinstance(audience, list) else [audience]
    if settings.ci_audience not in audiences:
        raise HTTPException(
            401, f"the GitHub OIDC token is not for this server (audience {settings.ci_audience})"
        )
    now = time.time()
    exp, nbf, iat = claims.get("exp"), claims.get("nbf"), claims.get("iat")
    if not isinstance(exp, int | float) or exp < now - LEEWAY:
        raise HTTPException(401, "the GitHub OIDC token expired")
    if isinstance(nbf, int | float) and nbf > now + LEEWAY:
        raise HTTPException(401, "the GitHub OIDC token is not valid yet")
    if not isinstance(iat, int | float) or iat > now + LEEWAY or now - iat > MAX_TOKEN_AGE + LEEWAY:
        raise HTTPException(401, "the GitHub OIDC token is more than 10 minutes old; request a new one")
    missing = [name for name in REQUIRED_CLAIMS if claims.get(name) in (None, "")]
    if missing:
        raise HTTPException(401, f"the GitHub OIDC token lacks {', '.join(missing)}")
    return claims


# --- the upload token -------------------------------------------------------------------------


def issue_upload_token(settings: Settings, slug: str, identity: CiIdentity) -> str:
    """A token that continues the upload `slug` for an hour: its blob PUTs and `finish`."""
    payload = {
        "r": slug,
        "repo": identity.repository_id,
        "run": identity.run_id,
        "exp": int(time.time()) + UPLOAD_TOKEN_TTL,
    }
    value = b64url_encode(json.dumps(payload, separators=(",", ":")).encode())
    return UPLOAD_TOKEN_PREFIX + auth.sign(settings, "ci-upload", value)


def read_upload_token(settings: Settings, token: str) -> CiIdentity:
    value = auth.unsign(settings, "ci-upload", token.removeprefix(UPLOAD_TOKEN_PREFIX))
    if value is None:
        raise HTTPException(401, "invalid upload token")
    try:
        data = json.loads(b64url_decode(value))
        slug, repository_id, run_id, exp = (
            str(data["r"]),
            int(data["repo"]),
            str(data["run"]),
            int(data["exp"]),
        )
    except (JwtError, ValueError, KeyError, TypeError):
        raise HTTPException(401, "invalid upload token") from None
    if exp < time.time():
        raise HTTPException(401, "the upload token expired; run the upload again")
    return CiIdentity(repository_id=repository_id, run_id=run_id, upload=slug)


# --- the caller -------------------------------------------------------------------------------


def is_ci_bearer(token: str) -> bool:
    return token.startswith(UPLOAD_TOKEN_PREFIX) or looks_like_jwt(token)


def ci_caller(db: Session, settings: Settings, token: str) -> CiCaller:
    """The caller of a CI upload: the repository's bot user, `uploader` in the project of its link."""
    if not github_credentials(settings, db).app:
        raise HTTPException(
            403, "this server has no GitHub App, so it does not take uploads from GitHub OIDC"
        )
    if token.startswith(UPLOAD_TOKEN_PREFIX):
        identity = read_upload_token(settings, token)
    else:
        identity = CiIdentity.from_claims(verify_actions_token(settings, token))
    link = installations.ci_link(db, identity.repository_id)
    if link is None or not repo_ci(link).upload:
        raise HTTPException(403, NOT_SET_UP)
    user = installations.ci_user(db, link.full_name)
    db.commit()
    if user.disabled:
        raise HTTPException(403, "account disabled")
    project = link.project
    return CiCaller(
        user=user,
        site_admin=False,
        opened={project.id: Opened(project, "uploader")},
        token_project_id=project.id,
        ci=identity,
        link=link,
    )


def upload_caller(request: Request, db: DbSession, settings: auth.SettingsDep) -> Caller:
    """The caller of an upload endpoint: a GitHub Actions OIDC token or an upload token (`CiCaller`), else a
    session or an API token of either scope (`cosmos.auth.upload_caller`)."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer ") and is_ci_bearer(token := header[7:].strip()):
        return ci_caller(db, settings, token)
    ctx = auth.current_auth(auth.optional_auth(request, db, settings))
    return auth.upload_caller(ctx, db, settings)


UploadCaller = Annotated[Caller, Depends(upload_caller)]
"""Any logged-in user via session or a token of either scope, or a CI upload; upload endpoints check the
project role."""


# --- the upload -------------------------------------------------------------------------------


def _pull_request(db: Session, settings: Settings, caller: CiCaller, number: int) -> dict[str, Any]:
    assert caller.link is not None and caller.link.installation_id is not None
    repository = caller.ci.repository or caller.link.full_name
    try:
        response = client.installation_call(
            settings, caller.link.installation_id, "GET", f"/repos/{repository}/pulls/{number}", db=db
        )
        if response.status_code == 404:
            raise HTTPException(422, f"pull request #{number} of {repository} was not found")
        data = client.json_of(client.expect(response, f"pull request {number}"), "pull request")
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("looking up PR %s of %s failed: %s", number, repository, exc)
        raise HTTPException(502, "GitHub did not answer while checking the commit; try again") from None
    head = data.get("head") if isinstance(data, dict) else None
    if not isinstance(head, dict) or not isinstance(head.get("sha"), str):
        raise HTTPException(502, f"GitHub returned no head commit for pull request #{number}")
    return head


def _commit(db: Session, settings: Settings, caller: CiCaller, sha: str) -> dict[str, Any] | None:
    """The repository's commit `sha` as GitHub describes it (best effort; needs the App's Contents read
    permission)."""
    assert caller.link is not None and caller.link.installation_id is not None
    repository = caller.ci.repository or caller.link.full_name
    try:
        response = client.installation_call(
            settings, caller.link.installation_id, "GET", f"/repos/{repository}/commits/{sha}", db=db
        )
        if response.status_code != 200:
            return None
        data = client.json_of(response, "commit")
    except (GitHubError, httpx.HTTPError) as exc:
        log.warning("looking up commit %s of %s failed: %s", sha[:12], repository, exc)
        return None
    return data if isinstance(data, dict) else None


ABBREVIATED = re.compile(r"[0-9a-f]{7,39}")
"""An abbreviated commit sha: at least the 7 hex digits git prints by default."""


def _merged_head(db: Session, settings: Settings, caller: CiCaller, merge_sha: str) -> str | None:
    """The PR head a pull request workflow's merge commit was made of: its second parent (the first is the
    base). It is the commit the workflow tested, even when the PR has moved on since."""
    parents = (_commit(db, settings, caller, merge_sha) or {}).get("parents")
    if not isinstance(parents, list) or len(parents) != 2 or not isinstance(parents[1], dict):
        return None
    head = parents[1].get("sha")
    return head.lower() if isinstance(head, str) and re.fullmatch(r"[0-9a-fA-F]{40,64}", head) else None


def _commit_message(db: Session, settings: Settings, caller: CiCaller, sha: str) -> str | None:
    """The first line of the commit's message (best effort)."""
    data = _commit(db, settings, caller, sha)
    commit = data.get("commit") if isinstance(data, dict) else None
    message = commit.get("message") if isinstance(commit, dict) else None
    return message.strip().splitlines()[0][:500] if isinstance(message, str) and message.strip() else None


def ci_upload(
    db: Session, settings: Settings, caller: CiCaller, manifest: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Check that the manifest's commit is the workflow run's and fill in what GitHub says (sha, branch, pr,
    and the commit message when the manifest has none). Returns the manifest to store and `runs.source`."""
    identity = caller.ci
    if identity.upload is not None:
        raise HTTPException(403, "an upload token only continues the upload it came with")
    accepted = {identity.sha}
    head_sha, branch, pr = identity.sha, None, None
    if match := PULL_REF.match(identity.ref):
        pr = int(match.group(1))
        head = _pull_request(db, settings, caller, pr)
        if identity.ref.endswith("/head"):
            head_sha = identity.sha
        else:
            head_sha = _merged_head(db, settings, caller, identity.sha) or head["sha"].lower()
        accepted.add(head_sha)
        branch = head.get("ref") if isinstance(head.get("ref"), str) else None
    elif identity.ref.startswith("refs/heads/"):
        branch = identity.ref.removeprefix("refs/heads/")
    given = manifest.get("sha")
    sha = str(given).strip().lower() if given not in (None, "") else head_sha
    if sha not in accepted and ABBREVIATED.fullmatch(sha):
        # Inspect logs name their commit abbreviated (`git rev-parse --short`), and so does a run uploaded
        # from them: one of the workflow's commits that starts with it is that commit.
        found = [full for full in accepted if full.startswith(sha)]
        sha = found[0] if len(found) == 1 else sha
    if sha not in accepted:
        expected = " or ".join(sorted(accepted, key=lambda s: s != head_sha))
        raise HTTPException(
            422, f"manifest sha {sha[:40]} is not the commit of this workflow run ({expected})"
        )
    stored = {**manifest, "sha": sha, "branch": branch, "pr": pr}
    has_message = stored.get("message") or stored.get("commit_message")
    if not has_message and (message := _commit_message(db, settings, caller, sha)):
        stored["message"] = message
    source = {
        "via": "ci",
        "repository": identity.repository,
        "repository_id": identity.repository_id,
        "workflow": identity.workflow,
        "run_id": identity.run_id,
        "run_attempt": identity.run_attempt,
        "actor": identity.actor,
        "event": identity.event,
        "ref": identity.ref,
        "head_sha": head_sha,
        "pr": pr,
    }
    return stored, source


def check_ci_run(caller: Caller, run: Run) -> None:
    """A CI caller continues only the upload of its own workflow run (or of its upload token); 403 otherwise."""
    if not isinstance(caller, CiCaller):
        return
    if caller.ci.upload is not None:
        allowed = caller.ci.upload == run.slug
    else:
        source = run.source or {}
        allowed = (
            source.get("via") == "ci"
            and source.get("repository_id") == caller.ci.repository_id
            and str(source.get("run_id")) == caller.ci.run_id
        )
    if not allowed:
        raise HTTPException(403, "this upload belongs to another workflow run")
