"""`agents.deleted_at`: an agent can be deleted, and what it wrote keeps its name.

Until now an agent could only be switched off, and it stayed in the project's list and counted towards the
project's 50 for good. A deleted agent's row stays, because its comments, its answers with their traces, its
pages, highlights and tags name it; the delete removes its tokens, key, webhook and settings, and the row is
left disabled and in no list. Its handle is free again: the unique constraint on `(project_id, handle)`
becomes a unique index over the agents that are not deleted. No backfill: no agent is deleted yet.

The downgrade removes the deleted agents (what they wrote loses its author, as it does when an agent's owner
is deleted), since two agents of a project could otherwise share a handle under the old constraint.

Revision ID: 0032
Revises: 0031
Create Date: 2026-11-15
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("agents", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.drop_constraint(op.f("uq_agents_project_id_handle"), "agents", type_="unique")
    op.create_index(
        "uq_agents_live_handle",
        "agents",
        ["project_id", "handle"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )


def downgrade() -> None:
    op.execute("DELETE FROM agents WHERE deleted_at IS NOT NULL")
    op.drop_index(
        "uq_agents_live_handle", table_name="agents", postgresql_where=sa.text("deleted_at IS NULL")
    )
    op.create_unique_constraint(op.f("uq_agents_project_id_handle"), "agents", ["project_id", "handle"])
    op.drop_column("agents", "deleted_at")
