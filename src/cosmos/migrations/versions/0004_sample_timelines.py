"""Inspect timelines per sample.

- `samples.timelines`: the timelines saved on the sample (ma-auto-evals registers `auditor`), reduced by
  the parser to a tree of spans and event references, for the sample page's Timeline tab. Runs parsed
  before this revision have `[]` until `cosmos reindex`.

Revision ID: 0004
Revises: 0003
Create Date: 2026-10-21
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "samples",
        sa.Column(
            "timelines",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("samples", "timelines")
