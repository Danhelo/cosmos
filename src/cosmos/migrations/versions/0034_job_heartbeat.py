"""`jobs.heartbeat_at`: a running job's lease, refreshed by its worker.

The worker touches the jobs it is running every 30 s. A running job whose heartbeat is older than two minutes
lost its worker (killed, out of memory, a lost host) and goes back to the queue then, instead of half an hour
after it started; a long parse is no longer taken for a dead one, so more than one worker can run. Jobs a worker
of an older version claimed have no heartbeat and keep the old rule (30 minutes after `started_at`).

Revision ID: 0034
Revises: 0033
Create Date: 2026-12-04
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("jobs", "heartbeat_at")
