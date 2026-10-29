"""Site secrets: values the server keeps for itself, encrypted with COSMOS_SECRET_KEY.

- `site_secrets(name pk, value_enc, created_at)`: the GitHub App that the first-run setup (`/setup`) registers
  through GitHub's manifest flow (id, slug, private key, client id and secret, webhook secret), the setup code
  and its grant, and the operator's contact address. Environment variables of the same name win over stored
  values; a value stored under another SECRET_KEY reads as missing.

Revision ID: 0014
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014"
# TODO(integrator): re-chain after the other wave 2 migrations
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "site_secrets",
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("value_enc", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("name", name=op.f("pk_site_secrets")),
    )


def downgrade() -> None:
    op.drop_table("site_secrets")
