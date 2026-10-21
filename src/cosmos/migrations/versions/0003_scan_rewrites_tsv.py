"""Secret-scan bookkeeping, rewritten channel posts, sample seats, and a bounded full-text document.

- `blobs.scanned_at`: when a blob's bytes passed the secret scan; blobs received before every file
  (including `.eval` logs) was scanned stay NULL and are scanned when an upload or a parse uses them.
- `messages.rewrites`: the auditor's per-recipient rewrites of a canonical channel post.
- `samples.seat`: the agent the auditor plays (resolved at load; off-seat is relative to it).
- `messages.tsv` indexes at most 100k characters (content plus rewrites): Postgres refuses tsvectors
  over 1 MB, which used to fail a whole run on one huge tool output.

Revision ID: 0003
Revises: 0002
Create Date: 2026-10-21
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

NEW_DOCUMENT = (
    "left(coalesce(content, '') || ' ' || "
    "coalesce(jsonb_path_query_array(rewrites, '$[*].content')::text, ''), 100000)"
)
OLD_DOCUMENT = "coalesce(content, '')"


def _replace_tsv(document: str) -> None:
    op.drop_index("ix_messages_tsv", table_name="messages", postgresql_using="gin")
    op.drop_column("messages", "tsv")
    op.add_column(
        "messages",
        sa.Column(
            "tsv", postgresql.TSVECTOR(), sa.Computed(f"to_tsvector('english', {document})", persisted=True)
        ),
    )
    op.create_index("ix_messages_tsv", "messages", ["tsv"], unique=False, postgresql_using="gin")


def upgrade() -> None:
    op.add_column("blobs", sa.Column("scanned_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("samples", sa.Column("seat", sa.Text(), nullable=True))
    op.add_column(
        "messages",
        sa.Column(
            "rewrites",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )
    _replace_tsv(NEW_DOCUMENT)


def downgrade() -> None:
    _replace_tsv(OLD_DOCUMENT)
    op.drop_column("messages", "rewrites")
    op.drop_column("samples", "seat")
    op.drop_column("blobs", "scanned_at")
