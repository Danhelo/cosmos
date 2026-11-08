"""Studies: one L2 audit groups its experiment runs and its audit run (spec 12 §12.1).

- `studies(id, slug, project_id, external_id, name, brief, created_at)`, unique on `(project_id, external_id)`:
  a run whose manifest names a study (`manifest.study.id`) joins it, and the first one loaded creates it.
- `runs.study_id` (on delete set null), `runs.study_experiment` (`exp-<n>`) and `runs.study_role`
  (`experiment` or `audit`).

Runs uploaded before this revision name no study, so nothing needs a reindex.

Revision ID: 0019
Revises: 0018
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "studies",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("external_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), server_default="", nullable=False),
        sa.Column("brief", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_studies_project_id_projects"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_studies")),
        sa.UniqueConstraint("slug", name=op.f("uq_studies_slug")),
        sa.UniqueConstraint("project_id", "external_id", name=op.f("uq_studies_project_id_external_id")),
    )
    op.create_index(op.f("ix_studies_project_id"), "studies", ["project_id"])
    op.add_column("runs", sa.Column("study_id", sa.Integer(), nullable=True))
    op.add_column("runs", sa.Column("study_experiment", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("study_role", sa.Text(), nullable=True))
    op.create_foreign_key(
        op.f("fk_runs_study_id_studies"), "runs", "studies", ["study_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index(op.f("ix_runs_study_id"), "runs", ["study_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_runs_study_id"), table_name="runs")
    op.drop_constraint(op.f("fk_runs_study_id_studies"), "runs", type_="foreignkey")
    op.drop_column("runs", "study_role")
    op.drop_column("runs", "study_experiment")
    op.drop_column("runs", "study_id")
    op.drop_index(op.f("ix_studies_project_id"), table_name="studies")
    op.drop_table("studies")
