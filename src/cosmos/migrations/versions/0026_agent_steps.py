"""Agent steps, stop and ask again (docs/specs/15-threads-agents.md §4.2, §4.3).

- `mention_status` gains `stopped`: a person stopped the agent's work on a mention.
- `mentions` gains `started_at`, `finished_at`, the turn's `input_tokens` and `output_tokens`,
  `stopped_by_id` (users, on delete set null), `again_of_id` (the mention it asks again; mentions, on delete
  set null) and `reads` (the distinct targets the agent read, by kind).
- `agent_steps`: the steps of an agent's work on a mention, numbered by `idx`, with the runner's `key` unique
  per mention so a retried request is safe.

The downgrade turns stopped mentions into failed ones (their note is kept) and drops the value.

Revision ID: 0026
Revises: 0025
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

OLD_STATUSES = ("pending", "delivered", "working", "answered", "acked", "failed", "expired")


def upgrade() -> None:
    op.execute("ALTER TYPE mention_status ADD VALUE IF NOT EXISTS 'stopped'")

    op.add_column("mentions", sa.Column("started_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("mentions", sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("mentions", sa.Column("input_tokens", sa.BigInteger(), nullable=True))
    op.add_column("mentions", sa.Column("output_tokens", sa.BigInteger(), nullable=True))
    op.add_column("mentions", sa.Column("stopped_by_id", sa.Integer(), nullable=True))
    op.add_column("mentions", sa.Column("again_of_id", sa.Integer(), nullable=True))
    op.add_column(
        "mentions",
        sa.Column(
            "reads",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
    )
    op.create_foreign_key(
        op.f("fk_mentions_stopped_by_id_users"),
        "mentions",
        "users",
        ["stopped_by_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        op.f("fk_mentions_again_of_id_mentions"),
        "mentions",
        "mentions",
        ["again_of_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_mentions_again_of_id"), "mentions", ["again_of_id"], unique=False)

    op.create_table(
        "agent_steps",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("mention_id", sa.Integer(), nullable=False),
        sa.Column("idx", sa.Integer(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column(
            "kind", sa.Enum("read", "write", "think", "tool", "note", name="agent_step_kind"), nullable=False
        ),
        sa.Column("source", sa.Enum("runner", "cosmos", name="agent_step_source"), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("target", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "status",
            sa.Enum("running", "done", "failed", "stopped", name="agent_step_status"),
            nullable=False,
        ),
        sa.Column("input_tokens", sa.Integer(), nullable=True),
        sa.Column("output_tokens", sa.Integer(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["mention_id"],
            ["mentions.id"],
            name=op.f("fk_agent_steps_mention_id_mentions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_steps")),
        sa.UniqueConstraint("mention_id", "idx", name=op.f("uq_agent_steps_mention_id_idx")),
        sa.UniqueConstraint("mention_id", "key", name=op.f("uq_agent_steps_mention_id_key")),
    )


def downgrade() -> None:
    op.execute("UPDATE mentions SET status = 'failed' WHERE status = 'stopped'")
    op.drop_table("agent_steps")
    op.execute("DROP TYPE agent_step_status")
    op.execute("DROP TYPE agent_step_source")
    op.execute("DROP TYPE agent_step_kind")

    op.drop_index(op.f("ix_mentions_again_of_id"), table_name="mentions")
    op.drop_constraint(op.f("fk_mentions_again_of_id_mentions"), "mentions", type_="foreignkey")
    op.drop_constraint(op.f("fk_mentions_stopped_by_id_users"), "mentions", type_="foreignkey")
    for column in (
        "reads",
        "again_of_id",
        "stopped_by_id",
        "output_tokens",
        "input_tokens",
        "finished_at",
        "started_at",
    ):
        op.drop_column("mentions", column)

    op.execute("ALTER TABLE mentions ALTER COLUMN status DROP DEFAULT")
    op.execute("ALTER TYPE mention_status RENAME TO mention_status_old")
    values = ", ".join(f"'{value}'" for value in OLD_STATUSES)
    op.execute(f"CREATE TYPE mention_status AS ENUM ({values})")
    op.execute(
        "ALTER TABLE mentions ALTER COLUMN status TYPE mention_status USING status::text::mention_status"
    )
    op.execute("ALTER TABLE mentions ALTER COLUMN status SET DEFAULT 'pending'")
    op.execute("DROP TYPE mention_status_old")
