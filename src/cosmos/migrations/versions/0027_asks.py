"""Asks: a person's private conversation with an agent (docs/specs/15-threads-agents.md §4.2, §4.5).

- `comment_target` gains `ask`: the comments of an ask (`<ask id>`), which carry `comments.ask_id` (asks, on
  delete set null).
- `asks`: who asked which agent, about what (`context_type`, `context_id` and the page's `context_url`), and
  where the conversation was moved to when it became a thread (`moved_at`, `moved_target_type`,
  `moved_target_id`).

The downgrade deletes the asks' comments (their mentions, steps and notifications go with them) and drops the
value.

Revision ID: 0027
Revises: 0026
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

TARGETS = ("run", "sample", "branch", "message", "range", "study", "claim", "ask")
OLD_TARGETS = ("run", "sample", "branch", "message", "range", "study", "claim")
CONTEXTS = ("project", "run", "sample", "branch", "message", "range", "study", "claim", "block")


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def upgrade() -> None:
    op.execute("ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'ask'")
    target = postgresql.ENUM(*TARGETS, name="comment_target", create_type=False)

    op.create_table(
        "asks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("agent_id", sa.Integer(), nullable=False),
        sa.Column("context_type", sa.Enum(*CONTEXTS, name="ask_context"), nullable=False),
        sa.Column("context_id", sa.Text(), nullable=False),
        sa.Column("context_url", sa.Text(), nullable=False),
        _now("created_at"),
        _now("updated_at"),
        sa.Column("moved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("moved_target_type", target, nullable=True),
        sa.Column("moved_target_id", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_asks_agent_id_agents"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_asks_project_id_projects"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_asks_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_asks")),
    )
    op.create_index(op.f("ix_asks_agent_id"), "asks", ["agent_id"], unique=False)
    op.create_index(op.f("ix_asks_project_id"), "asks", ["project_id"], unique=False)
    op.create_index(
        "ix_asks_user_id_project_id_context_type_context_id",
        "asks",
        ["user_id", "project_id", "context_type", "context_id"],
        unique=False,
    )

    op.add_column("comments", sa.Column("ask_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_comments_ask_id_asks"), "comments", "asks", ["ask_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index(op.f("ix_comments_ask_id"), "comments", ["ask_id"], unique=False)


def downgrade() -> None:
    op.execute("DELETE FROM comments WHERE target_type = 'ask'")
    op.execute("DELETE FROM tags WHERE target_type = 'ask'")
    op.execute("DELETE FROM thread_states WHERE target_type = 'ask'")
    op.execute("DELETE FROM thread_marks WHERE target_type = 'ask'")
    op.drop_index(op.f("ix_comments_ask_id"), table_name="comments")
    op.drop_constraint(op.f("fk_comments_ask_id_asks"), "comments", type_="foreignkey")
    op.drop_column("comments", "ask_id")

    op.drop_index("ix_asks_user_id_project_id_context_type_context_id", table_name="asks")
    op.drop_index(op.f("ix_asks_project_id"), table_name="asks")
    op.drop_index(op.f("ix_asks_agent_id"), table_name="asks")
    op.drop_table("asks")
    op.execute("DROP TYPE ask_context")

    op.execute("ALTER TYPE comment_target RENAME TO comment_target_old")
    values = ", ".join(f"'{value}'" for value in OLD_TARGETS)
    op.execute(f"CREATE TYPE comment_target AS ENUM ({values})")
    for table in ("comments", "tags", "thread_states", "thread_marks"):
        op.execute(
            f"ALTER TABLE {table} ALTER COLUMN target_type TYPE comment_target "
            "USING target_type::text::comment_target"
        )
    op.execute("DROP TYPE comment_target_old")
