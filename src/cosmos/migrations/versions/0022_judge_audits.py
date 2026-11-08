"""Judge audits: one scorer field checked against people's blind labels (spec 12 §12.3).

- `judge_audits`: who asked, the scorer and field, the results cells the sample was drawn from (with the
  count rule that turns the field's value into the judge's yes or no), the items per cell, the question people
  answer, and the seed that makes the draw reproducible.
- `judge_audit_items`: the drawn samples, numbered by `position` (routes use it, never the sample id), each
  with the index of the cell it came from.
- `judge_audit_labels`: one label per person per item (yes, no or can't tell) and the time it took.

Nothing existing changes; no reindex.

Revision ID: 0022
Revises: 0021
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def _created() -> sa.Column:
    return sa.Column(
        "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "judge_audits",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Integer(), nullable=True),
        sa.Column("scorer", sa.Text(), nullable=False),
        sa.Column("field", sa.Text(), nullable=False),
        sa.Column("cells", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("per_cell", sa.Integer(), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("seed", sa.BigInteger(), nullable=False),
        _created(),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_judge_audits_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_judge_audits_created_by_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_judge_audits")),
    )
    op.create_index(op.f("ix_judge_audits_run_id"), "judge_audits", ["run_id"])
    op.create_table(
        "judge_audit_items",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("audit_id", sa.Integer(), nullable=False),
        sa.Column("sample_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("cell", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["audit_id"],
            ["judge_audits.id"],
            name=op.f("fk_judge_audit_items_audit_id_judge_audits"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["sample_id"],
            ["samples.id"],
            name=op.f("fk_judge_audit_items_sample_id_samples"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_judge_audit_items")),
        sa.UniqueConstraint("audit_id", "position", name=op.f("uq_judge_audit_items_audit_id_position")),
    )
    op.create_index(op.f("ix_judge_audit_items_sample_id"), "judge_audit_items", ["sample_id"])
    op.create_table(
        "judge_audit_labels",
        sa.Column("item_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("label", sa.Enum("yes", "no", "cant_tell", name="judge_audit_label"), nullable=False),
        sa.Column("ms_to_answer", sa.Integer(), nullable=True),
        _created(),
        sa.ForeignKeyConstraint(
            ["item_id"],
            ["judge_audit_items.id"],
            name=op.f("fk_judge_audit_labels_item_id_judge_audit_items"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_judge_audit_labels_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("item_id", "user_id", name=op.f("pk_judge_audit_labels")),
    )


def downgrade() -> None:
    op.drop_table("judge_audit_labels")
    op.drop_index(op.f("ix_judge_audit_items_sample_id"), table_name="judge_audit_items")
    op.drop_table("judge_audit_items")
    op.drop_index(op.f("ix_judge_audits_run_id"), table_name="judge_audits")
    op.drop_table("judge_audits")
    op.execute("DROP TYPE judge_audit_label")
