"""The author of a highlight's quoted message.

- `highlights.message_author`: the `messages.author` label (`agent:<id>`, `auditor-as:<id>`, `auditor`, or
  the role of a plain Inspect message) of message `seq_from`, so the highlights board names who wrote the
  quote as the transcript does, also once the run's messages are compacted. Existing highlights take it from
  their message where its rows are still there; on a compacted sample it stays null until the sample's
  messages are loaded again (opening the sample restores them, `cosmos reindex` reloads them).

Revision ID: 0017
Revises: 0016
Create Date: 2026-11-02
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("highlights", sa.Column("message_author", sa.Text(), nullable=True))
    op.execute(
        """
        UPDATE highlights AS h SET message_author = m.author
        FROM messages AS m
        WHERE m.sample_fk = h.sample_id AND m.branch_key = h.branch_key AND m.kind = h.message_kind
          AND m.seq = h.seq_from AND m.author <> ''
        """
    )


def downgrade() -> None:
    op.drop_column("highlights", "message_author")
