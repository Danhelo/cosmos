"""Images and Markdown files of a run (docs/specs/16-reports.md §4.1, §4.5).

- `file_kind` gains `image` and `markdown`: a run's figures and its write-ups, shown on the reports shelf.
- `blobs` gains `image_type` (`png`, `jpeg` or `webp`, checked by `ck_blobs_image_type`), `image_width` and
  `image_height`, set when a run file's blob is validated as an image; NULL otherwise.

The downgrade deletes the run files of the two kinds (their blobs stay, as unreferenced blobs do) and drops
the values and the columns.

Revision ID: 0028
Revises: 0027
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None

OLD_KINDS = ("eval", "results", "findings", "report", "manifest", "other")


def upgrade() -> None:
    op.execute("ALTER TYPE file_kind ADD VALUE IF NOT EXISTS 'image'")
    op.execute("ALTER TYPE file_kind ADD VALUE IF NOT EXISTS 'markdown'")
    op.add_column("blobs", sa.Column("image_type", sa.Text(), nullable=True))
    op.add_column("blobs", sa.Column("image_width", sa.Integer(), nullable=True))
    op.add_column("blobs", sa.Column("image_height", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_blobs_image_type", "blobs", "image_type IS NULL OR image_type IN ('png', 'jpeg', 'webp')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM run_files WHERE kind IN ('image', 'markdown')")
    op.execute("ALTER TYPE file_kind RENAME TO file_kind_old")
    values = ", ".join(f"'{value}'" for value in OLD_KINDS)
    op.execute(f"CREATE TYPE file_kind AS ENUM ({values})")
    op.execute("ALTER TABLE run_files ALTER COLUMN kind TYPE file_kind USING kind::text::file_kind")
    op.execute("DROP TYPE file_kind_old")
    op.drop_constraint("ck_blobs_image_type", "blobs", type_="check")
    op.drop_column("blobs", "image_height")
    op.drop_column("blobs", "image_width")
    op.drop_column("blobs", "image_type")
