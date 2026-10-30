"""The OAuth 2.1 authorization server in front of `/mcp` (docs/specs/04-mcp-server.md); mounted only with
COSMOS_MCP on.

- Metadata: `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) and
  `/.well-known/oauth-authorization-server` = `/.well-known/openid-configuration` (RFC 8414).
- `GET /oauth/authorize` sends people without a session to sign in first, then checks the client (fetching
  its metadata document when needed) and its redirect URI (errors there are shown, never redirected), and
  hands the validated request, signed, to the consent page (`/oauth/consent` in the web app), which reads
  `GET /api/oauth/consent` and answers with `POST /api/oauth/consent`. Other errors go back to the app only
  when the user approved it before.
- `POST /oauth/token` (form-encoded only: other bodies get 415), `POST /oauth/register` (RFC 7591, at most
  16 KB, 10 per hour per address) and `POST /oauth/revoke` (RFC 7009).

The logic is in `cosmos.oauth`; this module is HTTP.
"""

from __future__ import annotations

import html
import json
import logging
from typing import Annotated, Any
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from cosmos import oauth
from cosmos.api.auth import html_page
from cosmos.auth import AuthContext, SettingsDep, current_auth, optional_auth
from cosmos.config import Settings
from cosmos.db import DbSession
from cosmos.models import OAuthClient
from cosmos.projects import Caller, load_caller
from cosmos.ratelimit import RateLimited

log = logging.getLogger(__name__)
router = APIRouter(tags=["oauth"])

NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
FORM = "application/x-www-form-urlencoded"
METADATA_CACHE = {"Cache-Control": "public, max-age=300"}


# --- metadata -------------------------------------------------------------------------------


def resource_metadata(settings: Settings) -> dict[str, Any]:
    return {
        "resource": settings.mcp_url,
        "authorization_servers": [settings.public_url],
        "scopes_supported": list(oauth.SCOPES),
        "bearer_methods_supported": ["header"],
        "resource_name": "cosmos",
        "resource_documentation": f"{settings.public_url}/llms.txt",
    }


def server_metadata(settings: Settings) -> dict[str, Any]:
    base = settings.public_url
    body: dict[str, Any] = {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "revocation_endpoint": f"{base}/oauth/revoke",
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "revocation_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "scopes_supported": list(oauth.SCOPES),
        "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True,
        "service_documentation": f"{base}/llms.txt",
    }
    if settings.oauth_dcr:
        body["registration_endpoint"] = f"{base}/oauth/register"
    return body


@router.get("/.well-known/oauth-protected-resource", include_in_schema=False)
@router.get("/.well-known/oauth-protected-resource/mcp", include_in_schema=False)
def protected_resource(settings: SettingsDep) -> JSONResponse:
    return JSONResponse(resource_metadata(settings), headers=METADATA_CACHE)


@router.get("/.well-known/oauth-authorization-server", include_in_schema=False)
@router.get("/.well-known/openid-configuration", include_in_schema=False)
def authorization_server(settings: SettingsDep) -> JSONResponse:
    return JSONResponse(server_metadata(settings), headers=METADATA_CACHE)


# --- authorization --------------------------------------------------------------------------


def _session_auth(request: Request, db: DbSession, settings: SettingsDep) -> AuthContext | None:
    """The signed-in browser, if any; a bearer token never authorizes an app."""
    ctx = optional_auth(request, db, settings)
    return ctx if ctx is not None and ctx.via == "session" else None


def _error_page(exc: oauth.OAuthError) -> Response:
    body = (
        f"<p>{html.escape(exc.description)}</p>"
        "<p>Go back to the app you were connecting and try again. If it keeps happening, the app is not set "
        "up to connect to this cosmos server.</p>"
    )
    response = html_page("Can't connect this app", body, exc.status)
    response.headers.update(NO_STORE)
    return response


@router.get("/oauth/authorize", include_in_schema=False)
def authorize(
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    ctx: Annotated[AuthContext | None, Depends(_session_auth)],
) -> Response:
    params = dict(request.query_params)
    if ctx is None:
        # Sign in first (RFC 9700 4.11.2): for a browser without a session nothing is fetched, checked or
        # sent anywhere but to cosmos's own login, which comes back here.
        here = f"{request.url.path}?{request.url.query}"
        return RedirectResponse(f"/auth/login?{urlencode({'next': here})}", status_code=302, headers=NO_STORE)
    try:
        client = _client(request, db, ctx, params.get("client_id", ""))
        redirect = oauth.authorization_redirect(client, params.get("redirect_uri"))
    except oauth.OAuthError as exc:
        db.rollback()
        return _error_page(exc)
    db.commit()  # keep a fetched metadata document
    try:
        checked = oauth.check_authorization(settings, params, client, ctx.user.id, redirect)
    except oauth.OAuthError as exc:
        if not oauth.has_approved(db, client, ctx.user.id):
            return _error_page(exc)  # never send the browser to an app the user has not approved yet
        answer = {"error": exc.error, "error_description": exc.description}
        return _answer(settings, redirect[0], answer, params.get("state"))
    return RedirectResponse(
        f"/oauth/consent?{urlencode({'request': checked.encode(settings)})}",
        status_code=302,
        headers=NO_STORE,
    )


def _client(request: Request, db: Session, ctx: AuthContext, client_id: str) -> OAuthClient:
    """The client of an authorization request: known already, or its metadata document fetched now, at most
    `oauth.FETCHES_PER_USER` an hour per user and `oauth.FETCHES_PER_HOST` per host (in each server process)."""
    client = oauth.known_client(db, client_id)
    if client is not None:
        return client
    state = request.app.state
    try:
        state.fetch_user_limiter.hit(ctx.user.id)
        state.fetch_host_limiter.hit(urlsplit(client_id).hostname)
    except RateLimited as exc:
        raise oauth.OAuthError(
            "temporarily_unavailable",
            f"too many client metadata documents fetched; try again in {exc.retry_after} s",
            429,
        ) from exc
    db.commit()  # end the transaction: no database connection is held during the fetch
    return oauth.fetch_client(db, state.oauth_fetcher, client_id)


def _answer(settings: Settings, redirect_uri: str, params: dict[str, str], state: str | None) -> Response:
    target = oauth.add_query(redirect_uri, {**params, "state": state, "iss": settings.public_url})
    return RedirectResponse(target, status_code=302, headers=NO_STORE)


def session_caller(
    ctx: Annotated[AuthContext, Depends(current_auth)], db: DbSession, settings: SettingsDep
) -> Caller:
    """The caller of the consent endpoints: only a signed-in browser approves apps, never a token."""
    if ctx.via != "session":
        raise HTTPException(403, "apps are approved in the browser, not with a token")
    return load_caller(db, settings, ctx.user)


SessionCaller = Annotated[Caller, Depends(session_caller)]


def _consent_request(settings: Settings, db: Session, value: str, caller: Caller) -> tuple[Any, OAuthClient]:
    try:
        request = oauth.AuthRequest.decode(settings, value)
    except oauth.OAuthError as exc:
        raise HTTPException(400, exc.description) from exc
    if request.user != caller.user.id:
        raise HTTPException(403, "this request was started by someone else; start again from the app")
    client = db.get(OAuthClient, request.client)
    if client is None:
        raise HTTPException(400, "this app is no longer registered; start again from the app")
    return request, client


@router.get("/api/oauth/consent")
def consent_details(request: str, caller: SessionCaller, db: DbSession, settings: SettingsDep) -> dict:
    """What the consent page shows: the app, where it sends you back, the scopes and your projects."""
    auth_request, client = _consent_request(settings, db, request, caller)
    meta = client.client_metadata or {}
    client_uri = meta.get("client_uri")
    return {
        "client": {
            "name": client.name,
            "client_id": client.client_id,
            "kind": client.kind,
            "logo_uri": client.logo_uri,
            "client_uri": client_uri
            if isinstance(client_uri, str) and client_uri.startswith("https://")
            else None,
            "host": urlsplit(client.client_id).hostname if client.kind == "cimd" else None,
        },
        "redirect_uri": auth_request.redirect_uri,
        "redirect_host": oauth.redirect_label(auth_request.redirect_uri),
        "loopback": oauth.is_loopback(auth_request.redirect_uri),
        "loopback_only": all(oauth.is_loopback(uri) for uri in client.redirect_uris),
        "scopes": [
            {"name": name, "description": oauth.SCOPES[name]} for name in oauth.scope_list(auth_request.scope)
        ],
        "projects": [
            {"slug": o.project.slug, "name": o.project.name, "role": o.role} for o in caller.opened.values()
        ],
        "resource": auth_request.resource,
        "user": {"login": caller.user.login, "name": caller.user.name, "avatar_url": caller.user.avatar_url},
    }


class ConsentAnswer(BaseModel):
    request: str = Field(min_length=1, max_length=8000)
    approve: bool


@router.post("/api/oauth/consent")
def consent(body: ConsentAnswer, caller: SessionCaller, db: DbSession, settings: SettingsDep) -> dict:
    """Approve or deny: returns `{redirect}`, the URL to send the browser to (the app's redirect URI with a
    code, or with `error=access_denied`)."""
    auth_request, _client = _consent_request(settings, db, body.request, caller)
    if body.approve:
        params = {"code": oauth.issue_code(db, auth_request)}
        db.commit()
    else:
        params = {"error": "access_denied", "error_description": "the user denied the request"}
    params |= {"state": auth_request.state, "iss": settings.public_url}
    return {"redirect": oauth.add_query(auth_request.redirect_uri, params)}


# --- token, registration, revocation --------------------------------------------------------


def _oauth_error(exc: oauth.OAuthError, basic: bool = False) -> JSONResponse:
    headers = dict(NO_STORE)
    if exc.status == 401 and basic:
        headers["WWW-Authenticate"] = 'Basic realm="cosmos"'
    return JSONResponse(exc.body(), status_code=exc.status, headers=headers)


async def _form(request: Request) -> dict[str, str]:
    """The form fields of an OAuth endpoint request: form-encoded only (415 otherwise), each field once."""
    media = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media != FORM:
        raise oauth.OAuthError("invalid_request", f"send the parameters as {FORM}", 415)
    form = await request.form()
    fields: dict[str, str] = {}
    for key, value in form.multi_items():
        if key in fields:
            raise oauth.OAuthError("invalid_request", f"parameter {key} given more than once")
        if not isinstance(value, str):
            raise oauth.OAuthError("invalid_request", f"parameter {key} must be text")
        fields[key] = value
    return fields


def _client_credentials(request: Request, form: dict[str, str]) -> tuple[str | None, str | None]:
    basic_id, basic_secret = oauth.basic_credentials(request.headers.get("authorization"))
    if basic_id is not None:
        return basic_id, basic_secret
    return form.get("client_id"), form.get("client_secret")


@router.post("/oauth/token", include_in_schema=False)
async def token(request: Request) -> Response:
    basic = request.headers.get("authorization", "").lower().startswith("basic ")
    try:
        form = await _form(request)
        client_id, secret = _client_credentials(request, form)
    except oauth.OAuthError as exc:
        return _oauth_error(exc, basic)
    return await run_in_threadpool(_token, request.app.state, form, client_id, secret, basic)


def _token(
    state: Any, form: dict[str, str], client_id: str | None, secret: str | None, basic: bool
) -> Response:
    settings: Settings = state.settings
    with state.sessionmaker() as db:
        try:
            client = oauth.authenticate_client(db, client_id, secret)
            grant_type = form.get("grant_type")
            if grant_type == "authorization_code":
                body = oauth.exchange_code(
                    db,
                    settings,
                    client,
                    form.get("code"),
                    form.get("code_verifier"),
                    form.get("redirect_uri"),
                    form.get("resource"),
                )
            elif grant_type == "refresh_token":
                body = oauth.refresh_tokens(
                    db,
                    settings,
                    client,
                    form.get("refresh_token"),
                    form.get("scope"),
                    form.get("resource"),
                )
            else:
                raise oauth.OAuthError(
                    "unsupported_grant_type", "grant_type: authorization_code or refresh_token"
                )
            db.commit()
        except oauth.OAuthError as exc:
            db.rollback()
            return _oauth_error(exc, basic)
    return JSONResponse(body, headers=NO_STORE)


@router.post("/oauth/revoke", include_in_schema=False)
async def revoke(request: Request) -> Response:
    basic = request.headers.get("authorization", "").lower().startswith("basic ")
    try:
        form = await _form(request)
        client_id, secret = _client_credentials(request, form)
        if not form.get("token"):
            raise oauth.OAuthError("invalid_request", "token is required")
    except oauth.OAuthError as exc:
        return _oauth_error(exc, basic)
    return await run_in_threadpool(_revoke, request.app.state, form["token"], client_id, secret, basic)


def _revoke(state: Any, token_value: str, client_id: str | None, secret: str | None, basic: bool) -> Response:
    with state.sessionmaker() as db:
        try:
            client = oauth.authenticate_client(db, client_id, secret)
        except oauth.OAuthError as exc:
            return _oauth_error(exc, basic)
        oauth.revoke_token(db, client, token_value)
        db.commit()
    return Response(status_code=200, headers=NO_STORE)


@router.post("/oauth/register", include_in_schema=False)
async def register(request: Request) -> Response:
    settings: Settings = request.app.state.settings
    if not settings.oauth_dcr:
        return JSONResponse({"detail": "dynamic client registration is turned off"}, status_code=404)
    address = request.client.host if request.client else "unknown"
    try:
        request.app.state.registration_limiter.hit(address)
    except RateLimited as exc:
        return JSONResponse(
            {"error": "invalid_request", "error_description": "too many registrations; try again later"},
            status_code=429,
            headers={"Retry-After": str(exc.retry_after)},
        )
    raw = await _body(request, oauth.MAX_REGISTRATION_BYTES)
    if raw is None:
        too_long = f"the registration is larger than {oauth.MAX_REGISTRATION_BYTES // 1024} KB"
        return _oauth_error(oauth.OAuthError("invalid_client_metadata", too_long, 413))
    try:
        body = json.loads(raw or b"null")
    except ValueError:
        return _oauth_error(oauth.OAuthError("invalid_client_metadata", "the body must be JSON"))
    return await run_in_threadpool(_register, request.app.state, body)


async def _body(request: Request, limit: int) -> bytes | None:
    """The request body, or None when it is longer than `limit` bytes (read no further than that)."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        return None
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            return None
    return bytes(body)


def _register(state: Any, body: Any) -> Response:
    with state.sessionmaker() as db:
        try:
            client, secret = oauth.register_client(db, body)
        except oauth.OAuthError as exc:
            return _oauth_error(exc)
        db.commit()
        log.info("registered OAuth client %s (%s)", client.client_id, client.name)
        return JSONResponse(oauth.registration_response(client, secret), status_code=201, headers=NO_STORE)
