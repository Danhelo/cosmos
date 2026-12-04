"""`login_pins`: the GitHub account first seen with each login.

COSMOS_ADMIN_LOGINS and COSMOS_ALLOWED_LOGINS name GitHub logins, and GitHub frees a renamed or deleted
account's login for anyone to register. A bare login in either list now grants only to the account first seen
with it, so a stranger who registers a freed login does not become a site admin. The table is filled from the
users already here: first from the rows a later account pushed out of the way (`<login>~<github id>`, the
login's earlier holder), then from every row's current login.

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-04
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "login_pins",
        sa.Column("login", sa.Text(), nullable=False),
        sa.Column("github_id", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("login", name=op.f("pk_login_pins")),
    )
    op.execute(
        """
        INSERT INTO login_pins (login, github_id)
        SELECT DISTINCT ON (lower(split_part(login, '~', 1))) lower(split_part(login, '~', 1)), github_id
        FROM users WHERE github_id IS NOT NULL AND login LIKE '%~%'
        ORDER BY lower(split_part(login, '~', 1)), id
        ON CONFLICT DO NOTHING
        """
    )
    op.execute(
        """
        INSERT INTO login_pins (login, github_id)
        SELECT lower(login), github_id FROM users WHERE github_id IS NOT NULL AND login NOT LIKE '%~%'
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_table("login_pins")
