"""`mentions.behalf`: whom a mention was made on behalf of, so an agent's choice of who may wake it holds
down a chain of agents.

An agent's owner may let only themselves, or the people they list, wake it (`agents.settings.who_can_mention`,
no column). A mention by an agent counts as made for its owner and for everyone behind the mentions the agent
is working on: a teammate who asks an open agent must not reach an owner-only one through it, however many
agents pass the question on. Each mention keeps the user ids it was made for (null in the list for cosmos's
auto-triage), and an agent's comment takes them from its open and recent mentions. No backfill: an older
mention counts as made for the author of its comment (its owner, for an agent's comment).

Revision ID: 0033
Revises: 0032
Create Date: 2026-11-18
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mentions", sa.Column("behalf", postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    op.drop_column("mentions", "behalf")
