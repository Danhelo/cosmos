"""Threads on studies and claims, thread status and the live feed (docs/specs/15-threads-agents.md §4.2).

- `comment_target` gains `study` and `claim`: a thread on a study (`<study slug>`) or on one of its claims
  (`<study slug>:<idx>`). `comments.study_id` (studies, on delete cascade) is the study such a comment is on.
- `thread_states`: a thread's status (`open` or `resolved`), one row per target once it was first resolved.
- `thread_marks`: each time a thread was resolved or reopened, by whom and with which comment.
- `live_streams` and `live_events`: the live feed's streams and their numbered events. The streams' scope
  columns have no foreign keys: the rows are short-lived, and a later kind may scope by other tables.

The downgrade deletes the comments and tags on studies and claims and drops the two values.

Revision ID: 0025
Revises: 0024
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None

TARGETS = ("run", "sample", "branch", "message", "range", "study", "claim")
OLD_TARGETS = ("run", "sample", "branch", "message", "range")


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def upgrade() -> None:
    op.execute("ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'study'")
    op.execute("ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'claim'")
    target = postgresql.ENUM(*TARGETS, name="comment_target", create_type=False)

    op.add_column("comments", sa.Column("study_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_comments_study_id_studies"), "comments", "studies", ["study_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index(op.f("ix_comments_study_id"), "comments", ["study_id"], unique=False)

    op.create_table(
        "thread_states",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("target_type", target, nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column(
            "status", sa.Enum("open", "resolved", name="thread_status"), server_default="open", nullable=False
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_by_id", sa.Integer(), nullable=True),
        _now("updated_at"),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_thread_states_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["resolved_by_id"],
            ["users.id"],
            name=op.f("fk_thread_states_resolved_by_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_thread_states")),
        sa.UniqueConstraint(
            "project_id",
            "target_type",
            "target_id",
            name=op.f("uq_thread_states_project_id_target_type_target_id"),
        ),
    )
    op.create_index(op.f("ix_thread_states_project_id"), "thread_states", ["project_id"], unique=False)

    op.create_table(
        "thread_marks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("target_type", target, nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("action", sa.Enum("resolved", "reopened", name="thread_mark"), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("comment_id", sa.Integer(), nullable=True),
        _now("created_at"),
        sa.ForeignKeyConstraint(
            ["comment_id"],
            ["comments.id"],
            name=op.f("fk_thread_marks_comment_id_comments"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_thread_marks_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_thread_marks_user_id_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_thread_marks")),
    )
    op.create_index(
        "ix_thread_marks_project_id_target_type_target_id",
        "thread_marks",
        ["project_id", "target_type", "target_id"],
        unique=False,
    )

    op.create_table(
        "live_streams",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=True),
        sa.Column("sample_id", sa.Integer(), nullable=True),
        sa.Column("study_id", sa.Integer(), nullable=True),
        sa.Column("ask_id", sa.Integer(), nullable=True),
        sa.Column("private_user_id", sa.Integer(), nullable=True),
        sa.Column("seq", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("floor", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        _now("updated_at"),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_live_streams_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_live_streams")),
        sa.UniqueConstraint("kind", "key", name=op.f("uq_live_streams_kind_key")),
    )
    op.create_index(op.f("ix_live_streams_project_id"), "live_streams", ["project_id"], unique=False)
    op.create_index(op.f("ix_live_streams_updated_at"), "live_streams", ["updated_at"], unique=False)

    op.create_table(
        "live_events",
        sa.Column("stream_id", sa.BigInteger(), nullable=False),
        sa.Column("seq", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("writer", sa.Text(), server_default="server", nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        _now("created_at"),
        sa.ForeignKeyConstraint(
            ["stream_id"],
            ["live_streams.id"],
            name=op.f("fk_live_events_stream_id_live_streams"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("stream_id", "seq", name=op.f("pk_live_events")),
    )
    op.create_index(op.f("ix_live_events_created_at"), "live_events", ["created_at"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_live_events_created_at"), table_name="live_events")
    op.drop_table("live_events")
    op.drop_index(op.f("ix_live_streams_updated_at"), table_name="live_streams")
    op.drop_index(op.f("ix_live_streams_project_id"), table_name="live_streams")
    op.drop_table("live_streams")
    op.drop_index("ix_thread_marks_project_id_target_type_target_id", table_name="thread_marks")
    op.drop_table("thread_marks")
    op.drop_index(op.f("ix_thread_states_project_id"), table_name="thread_states")
    op.drop_table("thread_states")
    op.execute("DROP TYPE thread_mark")
    op.execute("DROP TYPE thread_status")

    op.execute("DELETE FROM comments WHERE target_type IN ('study', 'claim')")
    op.execute("DELETE FROM tags WHERE target_type IN ('study', 'claim')")
    op.drop_index(op.f("ix_comments_study_id"), table_name="comments")
    op.drop_constraint(op.f("fk_comments_study_id_studies"), "comments", type_="foreignkey")
    op.drop_column("comments", "study_id")

    op.execute("ALTER TYPE comment_target RENAME TO comment_target_old")
    values = ", ".join(f"'{value}'" for value in OLD_TARGETS)
    op.execute(f"CREATE TYPE comment_target AS ENUM ({values})")
    for table in ("comments", "tags"):
        op.execute(
            f"ALTER TABLE {table} ALTER COLUMN target_type TYPE comment_target "
            "USING target_type::text::comment_target"
        )
    op.execute("DROP TYPE comment_target_old")
