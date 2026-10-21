"""SQLAlchemy engine and session helpers (sync, psycopg 3)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker


def make_engine(database_url: str) -> Engine:
    return create_engine(database_url, pool_pre_ping=True, future=True)


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


@lru_cache
def _cached_sessionmaker(database_url: str) -> sessionmaker[Session]:
    return make_sessionmaker(make_engine(database_url))


@contextmanager
def session_scope(database_url: str) -> Iterator[Session]:
    """A session for scripts and the worker: commits on success, rolls back on error."""
    with _cached_sessionmaker(database_url)() as session:
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise


def get_db(request: Request) -> Iterator[Session]:
    """FastAPI dependency: a session bound to the app's engine.

    Handlers must call `db.commit()` themselves; anything uncommitted is rolled back when the
    request ends.
    """
    with request.app.state.sessionmaker() as session:
        yield session


DbSession = Annotated[Session, Depends(get_db)]
