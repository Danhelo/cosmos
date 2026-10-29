"""Comments on a range of messages.

- `comment_target` gains `range`: a comment on messages `from` to `to` of one branch, with the target id
  `<sample id>:<branch key>:<from>-<to>` (docs/specs/08-researcher-ux.md, 8.1). The sample's comments
  (`GET /api/comments?sample=`) list them with its message comments.

The downgrade deletes the range comments and drops the value.

Revision ID: 0015
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

from alembic import op

revision = "0015"
# TODO(integrator): re-chain after the other wave 2 migrations
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'range'")


def downgrade() -> None:
    op.execute("DELETE FROM comments WHERE target_type = 'range'")
    op.execute("ALTER TYPE comment_target RENAME TO comment_target_old")
    op.execute("CREATE TYPE comment_target AS ENUM ('run', 'sample', 'branch', 'message')")
    op.execute(
        "ALTER TABLE comments ALTER COLUMN target_type TYPE comment_target "
        "USING target_type::text::comment_target"
    )
    op.execute("DROP TYPE comment_target_old")
