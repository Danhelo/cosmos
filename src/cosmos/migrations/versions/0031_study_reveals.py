"""`study_blinds` and `study_reveals`: who is reviewing a study blind, and who has seen its conclusions, and
why (docs/specs/17-study-review.md §4.1).

A study's conclusions show to a member unless that member is reviewing it blind: from the moment they start
blind review (a `study_blinds` row, written once) until they have answered every claim or chosen to see them.
Each member's reveal of a study is recorded once, with its cause in `via` (`answered`, `chose`, or a cause a
later feature adds: an open set, so text without a check). No backfill: a member with no `study_blinds` row
sees every study, and a reveal row is written with a blind reviewer's next answer to the study.

Revision ID: 0031
Revises: 0030
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "study_reveals",
        sa.Column("study_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("revealed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("via", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(
            ["study_id"], ["studies.id"], name=op.f("fk_study_reveals_study_id_studies"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_study_reveals_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("study_id", "user_id", name=op.f("pk_study_reveals")),
    )
    op.create_index(op.f("ix_study_reveals_user_id"), "study_reveals", ["user_id"], unique=False)
    op.create_table(
        "study_blinds",
        sa.Column("study_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["study_id"], ["studies.id"], name=op.f("fk_study_blinds_study_id_studies"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_study_blinds_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("study_id", "user_id", name=op.f("pk_study_blinds")),
    )
    op.create_index(op.f("ix_study_blinds_user_id"), "study_blinds", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_study_blinds_user_id"), table_name="study_blinds")
    op.drop_table("study_blinds")
    op.drop_index(op.f("ix_study_reveals_user_id"), table_name="study_reveals")
    op.drop_table("study_reveals")
