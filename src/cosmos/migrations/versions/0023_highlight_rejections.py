""" "Not right" on agent-proposed highlights (docs/specs/12-l2-review.md §12.4).

- `highlights.rejected_by` (users, on delete set null) and `highlights.rejected_at`: a member said a proposal
  (from an agent or an MCP client) is not right. It leaves the board's unconfirmed list and stays on record;
  it can no longer be confirmed.
- `highlights.confirmed_at`: when a proposal was confirmed, for the agent's median time to confirm. Existing
  rows stay null (their confirm time is not known), so the median counts only proposals confirmed from now on.

Revision ID: 0023
Revises: 0017
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("highlights", sa.Column("rejected_by", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_highlights_rejected_by_users"),
        "highlights",
        "users",
        ["rejected_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column("highlights", sa.Column("rejected_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("highlights", sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("highlights", "confirmed_at")
    op.drop_column("highlights", "rejected_at")
    op.drop_constraint(op.f("fk_highlights_rejected_by_users"), "highlights", type_="foreignkey")
    op.drop_column("highlights", "rejected_by")
