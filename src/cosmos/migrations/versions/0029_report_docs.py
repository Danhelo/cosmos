"""`report_docs`: the cache of the reports' documents (docs/specs/16-reports.md §4.4, §4.5).

One row per document, keyed by its document key (`study:{slug}:{path}`, `run:{slug}:{path}` or `page:{id}`):
a run's Markdown file (`run_id`, and `study_id` for a study's document) or a page (`page_id`, whose foreign
key 0030 adds with the `pages` table), never both (`ck_report_docs_one_source`). `source_sha256` and
`study_version` say which version of the source `data` was computed from.

Revision ID: 0029
Revises: 0028
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "report_docs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("doc_key", sa.Text(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=True),
        sa.Column("study_id", sa.Integer(), nullable=True),
        sa.Column("page_id", sa.Integer(), nullable=True),
        sa.Column("source_sha256", sa.Text(), nullable=False),
        sa.Column("study_version", sa.Text(), nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("computed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("(run_id IS NULL) <> (page_id IS NULL)", name=op.f("ck_report_docs_one_source")),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_report_docs_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_report_docs_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["study_id"], ["studies.id"], name=op.f("fk_report_docs_study_id_studies"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_report_docs")),
        sa.UniqueConstraint("doc_key", name=op.f("uq_report_docs_doc_key")),
    )
    op.create_index(op.f("ix_report_docs_page_id"), "report_docs", ["page_id"], unique=False)
    op.create_index(op.f("ix_report_docs_project_id"), "report_docs", ["project_id"], unique=False)
    op.create_index(op.f("ix_report_docs_run_id"), "report_docs", ["run_id"], unique=False)
    op.create_index(op.f("ix_report_docs_study_id"), "report_docs", ["study_id"], unique=False)


def downgrade() -> None:
    op.drop_table("report_docs")
