"""`project_visits`: when each person last opened a project and the start of their "since you were here", for
Home (docs/specs/14 §4.1).

One row per person and project, written only for session callers. No data migration: an empty table means
every person's next visit is a first visit (Home reads "Latest").

Revision ID: 0024
Revises: 0023
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_visits",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("since", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_visits_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_project_visits_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "project_id", name=op.f("pk_project_visits")),
    )
    op.create_index(op.f("ix_project_visits_project_id"), "project_visits", ["project_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_project_visits_project_id"), table_name="project_visits")
    op.drop_table("project_visits")
