"""Values the server keeps for itself in `site_secrets`, encrypted with COSMOS_SECRET_KEY.

The first-run setup (`/setup`, docs/specs/10-distribution.md) stores the GitHub App it registers through
GitHub's manifest flow here: its id and slug, private key, client id and secret, and webhook secret. Each is
stored under the name of the `Settings` field (and so the `COSMOS_*` variable) it stands in for, and an
environment variable that is set always wins over the stored value.

    get(db, name, settings=None) -> str | None      the stored value (None: not stored, or not readable)
    resolve(db, settings, name) -> str | None       the environment's value when set, else the stored one
    overlay(db, settings) -> Settings               settings with the stored App secrets filled in where the
                                                    environment leaves them empty

Request handlers get the overlaid settings from `SettingsDep` (`current`, refreshed every
`REFRESH_SECONDS`), so code that reads `settings.github_client_id` sees an App the setup stored without
knowing where it came from. Code outside a request (the worker) calls `overlay` itself.

A value stored under another SECRET_KEY cannot be decrypted: it reads as missing (with a warning that names
it, never its value), and the setup page offers to register the App again.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import time
from datetime import datetime
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from pydantic import SecretStr, TypeAdapter, ValidationError
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from cosmos.config import Settings, get_settings
from cosmos.models import SiteSecret

log = logging.getLogger(__name__)

GITHUB_APP_SECRETS = (
    "github_app_id",
    "github_app_slug",
    "github_app_private_key",
    "github_client_id",
    "github_client_secret",
    "github_webhook_secret",
)
"""What the manifest flow stores, named after the `Settings` fields (`COSMOS_<NAME>`) they stand in for.
`overlay` fills in those of them that `Settings` has (spec 02 adds the App's own fields)."""
ENVIRONMENT_APP = ("github_client_id", "github_app_id")
"""Set in the environment, these name its own sign-in app: then nothing stored is overlaid (`overlay`)."""
GITHUB_APP_INFO = ("github_app_owner", "github_app_name", "github_app_html_url")
"""Shown on the setup page; nothing reads them as configuration."""
REFRESH_SECONDS = 30.0
"""How long a web process trusts the stored secrets it read before it reads them again."""


def _fernet(settings: Settings) -> Fernet:
    key = hashlib.sha256(f"cosmos:site-secret:{settings.secret_key}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def _decrypt(settings: Settings, row: SiteSecret) -> str | None:
    try:
        return _fernet(settings).decrypt(row.value_enc.encode()).decode()
    except InvalidToken:
        log.warning("site secret %s cannot be decrypted with the current COSMOS_SECRET_KEY", row.name)
        return None


def get(db: Session, name: str, settings: Settings | None = None, lock: bool = False) -> str | None:
    """The value stored under `name`, decrypted; None when there is none or it cannot be decrypted (it was
    stored under another SECRET_KEY). `settings` defaults to the process's own (`get_settings()`). `lock`:
    read it with SELECT ... FOR UPDATE, which waits for a transaction that changes or deletes it."""
    if lock:
        locked = select(SiteSecret).where(SiteSecret.name == name).with_for_update()
        row = db.scalar(locked.execution_options(populate_existing=True))
    else:
        row = db.get(SiteSecret, name)
    return None if row is None else _decrypt(settings or get_settings(), row)


def get_many(db: Session, settings: Settings, names: tuple[str, ...]) -> dict[str, str]:
    """The readable stored values among `names`."""
    rows = db.scalars(select(SiteSecret).where(SiteSecret.name.in_(names)))
    return {row.name: value for row in rows if (value := _decrypt(settings, row)) is not None}


def stored_at(db: Session, name: str) -> datetime | None:
    """When the value under `name` was stored."""
    return db.scalar(select(SiteSecret.created_at).where(SiteSecret.name == name))


def put(db: Session, settings: Settings, values: dict[str, str]) -> None:
    """Store (or replace) values; `created_at` becomes now. The caller commits."""
    if not values:
        return
    db.execute(delete(SiteSecret).where(SiteSecret.name.in_(values)))
    fernet = _fernet(settings)
    for name, value in values.items():
        db.add(SiteSecret(name=name, value_enc=fernet.encrypt(value.encode()).decode()))
    db.flush()


def remove(db: Session, *names: str) -> None:
    """Forget the values under `names`. The caller commits."""
    db.execute(delete(SiteSecret).where(SiteSecret.name.in_(names)))


def from_environment(settings: Settings, name: str) -> str | None:
    """The configured (environment) value of the `Settings` field `name`, when it has one (a secret field's
    `SecretStr` is unwrapped, so an empty one counts as unset)."""
    value = getattr(settings, name, None)
    if isinstance(value, SecretStr):
        value = value.get_secret_value()
    return str(value) if value not in (None, "") else None


def resolve(db: Session, settings: Settings, name: str) -> str | None:
    """The environment's value of `name` when it is set, else the stored one."""
    return from_environment(settings, name) or get(db, name, settings)


def overlay(db: Session, settings: Settings) -> Settings:
    """`settings` with each App secret that the environment leaves empty and the setup stored filled in.

    Only while the environment names no sign-in app of its own (no `COSMOS_GITHUB_CLIENT_ID` and no
    `COSMOS_GITHUB_APP_ID`): one configured in the environment is never mixed with the stored App's id, key
    or secrets. A key file (`COSMOS_GITHUB_APP_PRIVATE_KEY_FILE`) counts as the environment's private key."""
    if any(
        from_environment(settings, name) for name in ENVIRONMENT_APP if name in type(settings).model_fields
    ):
        return settings
    wanted = tuple(
        name
        for name in GITHUB_APP_SECRETS
        if name in type(settings).model_fields
        and from_environment(settings, name) is None
        and not (name == "github_app_private_key" and getattr(settings, "github_app_private_key_file", None))
    )
    stored = get_many(db, settings, wanted) if wanted else {}
    if not stored:
        return settings
    update: dict[str, Any] = {}
    for name, value in stored.items():
        try:
            update[name] = TypeAdapter(type(settings).model_fields[name].annotation).validate_python(value)
        except ValidationError:
            log.warning("site secret %s does not fit the setting of that name; ignored", name)
    return settings.model_copy(update=update)


def current(state: Any) -> Settings:
    """The app's settings (`state.settings`) with the stored App secrets filled in, read again every
    `REFRESH_SECONDS` and right after this process stores new ones (`invalidate`). A database that cannot
    be read (not migrated yet) leaves the settings as configured."""
    cached = getattr(state, "site_settings", None)
    now = time.monotonic()
    if cached is not None and now < cached[0]:
        return cached[1]
    settings: Settings = state.settings
    try:
        with state.sessionmaker() as db:
            settings = overlay(db, settings)
    except SQLAlchemyError as exc:
        log.warning("cannot read site secrets: %s", exc.__class__.__name__)
    state.site_settings = (now + REFRESH_SECONDS, settings)
    return settings


def invalidate(state: Any) -> None:
    """Make the next `current(state)` read the stored secrets again."""
    state.site_settings = None
