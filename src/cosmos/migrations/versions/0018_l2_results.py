"""L2 results: per-agent values, a run's factors and the chance checks tried on it (spec 11).

- `samples.agent_values`: each agent's scalar values, `{agent: {"<scorer>": value, "<scorer>.<field>":
  value}}`, from the results row and the scores keyed by agent (`cosmos.ingest.values`), and
  `samples.agent_values_incomplete`, `{agent: {key: reason}}` for the values that are null.
- `runs.factors`: the factors the run's variants vary, `[{key, label, values: [{value, label}], source}]`.
- `result_checks`: every Fisher check between two cells of a run's results, by a person or an agent, so the
  run page can say how many checks were tried.

Runs loaded before this revision have no per-agent values or factors until `cosmos reindex`.

Revision ID: 0018
Revises: 0017
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def _jsonb(name: str, default: str) -> sa.Column:
    return sa.Column(
        name, postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text(default), nullable=False
    )


def upgrade() -> None:
    op.add_column("samples", _jsonb("agent_values", "'{}'::jsonb"))
    op.add_column("samples", _jsonb("agent_values_incomplete", "'{}'::jsonb"))
    op.add_column("runs", _jsonb("factors", "'[]'::jsonb"))
    op.create_table(
        "result_checks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("agent_id", sa.Integer(), nullable=True),
        sa.Column("measure", sa.Text(), nullable=False),
        sa.Column("target", sa.Text(), nullable=False),
        sa.Column("a", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("b", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("k_a", sa.Integer(), nullable=False),
        sa.Column("n_a", sa.Integer(), nullable=False),
        sa.Column("k_b", sa.Integer(), nullable=False),
        sa.Column("n_b", sa.Integer(), nullable=False),
        sa.Column("p", sa.Double(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_result_checks_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_result_checks_user_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_result_checks_agent_id_agents"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_result_checks")),
    )
    op.create_index(op.f("ix_result_checks_run_id"), "result_checks", ["run_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_result_checks_run_id"), table_name="result_checks")
    op.drop_table("result_checks")
    op.drop_column("runs", "factors")
    op.drop_column("samples", "agent_values_incomplete")
    op.drop_column("samples", "agent_values")
