"""Run health and comparison.

- `samples.health`: the sample's level and flags (`cosmos.health.sample_health`), with an index on
  `(run_id, health->>'level')` for the run page's `?health=` filter.
- `runs.health`: the run's level, its samples per level and its flags (`cosmos.health.run_health`).
- `run_comparisons`: cached comparisons of a run with a baseline, per rules digest; dropped when either run
  is loaded again.

Runs loaded before this revision have no health until `cosmos health --all` (or `cosmos reindex`); the web
app fills in one run's health the first time it is opened or compared.

Revision ID: 0009
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0009"
# TODO(integrator): re-chain after the other wave 2 migrations
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("samples", "runs"):
        op.add_column(
            table,
            sa.Column(
                "health",
                postgresql.JSONB(astext_type=sa.Text()),
                server_default=sa.text("'{}'::jsonb"),
                nullable=False,
            ),
        )
    op.create_index("ix_samples_run_id_health_level", "samples", ["run_id", sa.text("(health ->> 'level')")])
    op.create_table(
        "run_comparisons",
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("base_run_id", sa.Integer(), nullable=False),
        sa.Column("rules_hash", sa.Text(), nullable=False),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("computed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_run_comparisons_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["base_run_id"], ["runs.id"], name=op.f("fk_run_comparisons_base_run_id_runs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("run_id", "base_run_id", name=op.f("pk_run_comparisons")),
    )
    op.create_index(op.f("ix_run_comparisons_base_run_id"), "run_comparisons", ["base_run_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_run_comparisons_base_run_id"), table_name="run_comparisons")
    op.drop_table("run_comparisons")
    op.drop_index("ix_samples_run_id_health_level", table_name="samples")
    op.drop_column("runs", "health")
    op.drop_column("samples", "health")
