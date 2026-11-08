"""Tags on runs, samples, branches and messages, and L2's annotations imported (docs/specs/13-tags.md).

- `tags`: a short label on one target (`target_type` reuses `comment_target`, without `range`; `target_id`
  follows comments' encoding), by a person (`author_id`) or an agent (`author_agent_id`), once per author
  and target: two partial unique indexes, one per kind of author, so a tag whose author was deleted (both
  NULL) never blocks deleting another user or agent. The vocabulary stays `project_tags`, shared with highlights.
- `annotation_imports`: the records of `annotations.jsonl` imported into a run, keyed by their own id, with
  the comment or tag each became, so a repeated import creates nothing.

Nothing is parsed differently, so no reindex is needed.

Revision ID: 0021
Revises: 0020
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    target = postgresql.ENUM(
        "run", "sample", "branch", "message", "range", name="comment_target", create_type=False
    )
    op.create_table(
        "tags",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("target_type", target, nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("tag", sa.Text(), nullable=False),
        sa.Column("author_id", sa.Integer(), nullable=True),
        sa.Column("author_agent_id", sa.Integer(), nullable=True),
        sa.Column("via", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("target_type::text <> 'range'", name=op.f("ck_tags_no_range")),
        sa.CheckConstraint("author_id IS NULL OR author_agent_id IS NULL", name=op.f("ck_tags_one_author")),
        sa.ForeignKeyConstraint(
            ["author_agent_id"],
            ["agents.id"],
            name=op.f("fk_tags_author_agent_id_agents"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["author_id"], ["users.id"], name=op.f("fk_tags_author_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_tags_project_id_projects"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_tags_run_id_runs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tags")),
    )
    op.create_index(
        "uq_tags_person",
        "tags",
        ["target_type", "target_id", "tag", "author_id"],
        unique=True,
        postgresql_where=sa.text("author_id IS NOT NULL"),
    )
    op.create_index(
        "uq_tags_agent",
        "tags",
        ["target_type", "target_id", "tag", "author_agent_id"],
        unique=True,
        postgresql_where=sa.text("author_agent_id IS NOT NULL"),
    )
    op.create_index("ix_tags_project_id_tag", "tags", ["project_id", "tag"], unique=False)
    op.create_index("ix_tags_run_id", "tags", ["run_id"], unique=False)
    op.create_table(
        "annotation_imports",
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("external_id", sa.Text(), nullable=False),
        sa.Column("comment_id", sa.Integer(), nullable=True),
        sa.Column("tag_id", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["comment_id"],
            ["comments.id"],
            name=op.f("fk_annotation_imports_comment_id_comments"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_annotation_imports_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["tag_id"], ["tags.id"], name=op.f("fk_annotation_imports_tag_id_tags"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("run_id", "external_id", name=op.f("pk_annotation_imports")),
    )


def downgrade() -> None:
    op.drop_table("annotation_imports")
    op.drop_index("ix_tags_run_id", table_name="tags")
    op.drop_index("ix_tags_project_id_tag", table_name="tags")
    op.drop_index("uq_tags_agent", table_name="tags")
    op.drop_index("uq_tags_person", table_name="tags")
    op.drop_table("tags")
