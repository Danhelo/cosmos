"""Feedback: bug reports, ideas and questions from the feedback button (docs/specs/07-feedback.md).

- `feedback`: who sent it, from which project (null when none, or once the project is purged), its kind,
  text and page context, an optional screenshot (a PNG in `blobs`), the status site admins give it, their
  note, the GitHub issue made from it, and whether the reporter has seen its latest status.

Revision ID: 0010
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0010"
# TODO(integrator): re-chain after the other wave 2 migrations
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "feedback",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=True),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Enum("bug", "idea", "question", name="feedback_kind"), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "context",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("screenshot_sha256", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.Enum("new", "triaged", "planned", "done", "wontfix", name="feedback_status"),
            server_default="new",
            nullable=False,
        ),
        sa.Column("admin_note", sa.Text(), nullable=True),
        sa.Column("github_issue_url", sa.Text(), nullable=True),
        sa.Column("reporter_unread", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_feedback_project_id_projects"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["screenshot_sha256"], ["blobs.sha256"], name=op.f("fk_feedback_screenshot_sha256_blobs")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_feedback_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_feedback")),
    )
    op.create_index(op.f("ix_feedback_project_id"), "feedback", ["project_id"], unique=False)
    op.create_index("ix_feedback_user_id_created_at", "feedback", ["user_id", "created_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_feedback_user_id_created_at", table_name="feedback")
    op.drop_index(op.f("ix_feedback_project_id"), table_name="feedback")
    op.drop_table("feedback")
    op.execute("DROP TYPE feedback_status")
    op.execute("DROP TYPE feedback_kind")
