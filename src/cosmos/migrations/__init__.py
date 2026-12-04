"""Alembic migrations, configured in code (no alembic.ini) so `cosmos migrate` works from any cwd."""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config

MIGRATIONS_DIR = Path(__file__).resolve().parent


def alembic_config(database_url: str) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    return config


def current_revision(database_url: str) -> str | None:
    """The revision the database is at; None for an empty database."""
    from alembic.runtime.migration import MigrationContext
    from sqlalchemy import create_engine

    engine = create_engine(database_url)
    try:
        with engine.connect() as conn:
            return MigrationContext.configure(conn).get_current_revision()
    finally:
        engine.dispose()


def upgrade(database_url: str | None = None, revision: str = "head") -> list[str]:
    """Upgrade the database to `revision` (default: head). Returns the revisions applied, oldest first."""
    from alembic.script import ScriptDirectory

    if database_url is None:
        from cosmos.config import get_settings

        database_url = get_settings().database_url
    config = alembic_config(database_url)
    before = current_revision(database_url)
    command.upgrade(config, revision)
    after = current_revision(database_url)
    if after == before or after is None:
        return []
    steps = ScriptDirectory.from_config(config).iterate_revisions(after, before)
    return [step.revision for step in reversed(list(steps))]


def downgrade(database_url: str, revision: str) -> None:
    command.downgrade(alembic_config(database_url), revision)
