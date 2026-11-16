"""Pages, and threads on the blocks of a report (docs/specs/16-reports.md §4.5, §4.7, §4.8).

- `comment_target` gains `block`: a thread on one block of a document (`{doc key}#{anchor}`), with
  `comments.anchor` (`{doc, key, kind, heading, excerpt}`, written when the comment is created) to find the
  block again in a later version of the document.
- `pages`: a Markdown page on a study or a run (`ck_pages_one_target`), by a person or an agent
  (`ck_pages_one_author`), edited in place: `version` counts the saves, with no history; `deleted_at` is a
  soft delete.
- `report_docs.page_id` gets its foreign key to `pages` (on delete cascade).

The downgrade deletes the block comments (their mentions and steps go with them; replies' `parent_id` is set
null), the tags and thread rows on blocks and the cached documents of pages, clears asks moved to a block,
and drops the value.

Revision ID: 0030
Revises: 0029
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

OLD_TARGETS = ("run", "sample", "branch", "message", "range", "study", "claim", "ask")


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def upgrade() -> None:
    op.execute("ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'block'")

    op.create_table(
        "pages",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("study_id", sa.Integer(), nullable=True),
        sa.Column("run_id", sa.Integer(), nullable=True),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("author_id", sa.Integer(), nullable=True),
        sa.Column("author_agent_id", sa.Integer(), nullable=True),
        sa.Column("edited_by_id", sa.Integer(), nullable=True),
        sa.Column("via", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        _now("created_at"),
        _now("updated_at"),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("(study_id IS NULL) <> (run_id IS NULL)", name=op.f("ck_pages_one_target")),
        sa.CheckConstraint("author_id IS NULL OR author_agent_id IS NULL", name=op.f("ck_pages_one_author")),
        sa.ForeignKeyConstraint(
            ["author_agent_id"],
            ["agents.id"],
            name=op.f("fk_pages_author_agent_id_agents"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["author_id"], ["users.id"], name=op.f("fk_pages_author_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["edited_by_id"], ["users.id"], name=op.f("fk_pages_edited_by_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_pages_project_id_projects"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_pages_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["study_id"], ["studies.id"], name=op.f("fk_pages_study_id_studies"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_pages")),
    )
    op.create_index(op.f("ix_pages_project_id"), "pages", ["project_id"], unique=False)
    op.create_index(op.f("ix_pages_run_id"), "pages", ["run_id"], unique=False)
    op.create_index(op.f("ix_pages_study_id"), "pages", ["study_id"], unique=False)

    op.create_foreign_key(
        op.f("fk_report_docs_page_id_pages"), "report_docs", "pages", ["page_id"], ["id"], ondelete="CASCADE"
    )
    op.add_column("comments", sa.Column("anchor", postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    op.execute("DELETE FROM comments WHERE target_type = 'block'")
    op.execute("DELETE FROM tags WHERE target_type = 'block'")
    op.execute("DELETE FROM thread_states WHERE target_type = 'block'")
    op.execute("DELETE FROM thread_marks WHERE target_type = 'block'")
    op.execute(
        "UPDATE asks SET moved_target_type = NULL, moved_target_id = NULL WHERE moved_target_type = 'block'"
    )
    op.drop_column("comments", "anchor")
    op.drop_constraint(op.f("fk_report_docs_page_id_pages"), "report_docs", type_="foreignkey")
    op.execute("DELETE FROM report_docs WHERE page_id IS NOT NULL")
    op.drop_index(op.f("ix_pages_study_id"), table_name="pages")
    op.drop_index(op.f("ix_pages_run_id"), table_name="pages")
    op.drop_index(op.f("ix_pages_project_id"), table_name="pages")
    op.drop_table("pages")

    op.execute("ALTER TYPE comment_target RENAME TO comment_target_old")
    values = ", ".join(f"'{value}'" for value in OLD_TARGETS)
    op.execute(f"CREATE TYPE comment_target AS ENUM ({values})")
    for table, column in (
        ("comments", "target_type"),
        ("tags", "target_type"),
        ("thread_states", "target_type"),
        ("thread_marks", "target_type"),
        ("asks", "moved_target_type"),
    ):
        op.execute(
            f"ALTER TABLE {table} ALTER COLUMN {column} TYPE comment_target "
            f"USING {column}::text::comment_target"
        )
    op.execute("DROP TYPE comment_target_old")
