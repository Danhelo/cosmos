"""Retries wait: a job that failed and is retried is not claimed again at once.

- `jobs.run_after`: a queued retry is not claimed before then (`cosmos.jobs.fail` sets it, 30 seconds after
  the first attempt and 5 minutes after the second). Without it every attempt ran within milliseconds, so a
  `github_check` job lost its check run's completion to a GitHub outage of a second. Null for every job queued
  otherwise: those are due at once, as before.

Revision ID: 0015
Revises: 0014
Create Date: 2026-10-30
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("run_after", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("jobs", "run_after")
