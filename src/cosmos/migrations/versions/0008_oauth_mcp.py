"""OAuth for the MCP server (docs/specs/04-mcp-server.md).

- `oauth_clients`: apps that asked for access to `/mcp`, by Client ID Metadata Document (`cimd`, the row
  caches the document) or dynamic registration (`dcr`).
- `oauth_codes`: authorization codes (single use, 10 minutes; a used code is kept until it expires so a
  replay revokes the grant it gave).
- `oauth_grants`: what a user allowed an app (scopes on the `{PUBLIC_URL}/mcp` resource).
- `oauth_tokens`: access and refresh tokens of a grant, hashed; refresh tokens rotate (`replaced_by`); an
  access token from a refresh that asked for fewer scopes keeps them (`scope`).
- `comments.via` (the app that posted a comment over MCP), and `comments.oauth_grant_id` and
  `comments.api_token_id` (comments posted over MCP are rate-limited per grant or API token).

Revision ID: 0008
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008"
# TODO(integrator): point at "0007" once 0007 (spec 02, GitHub App) is merged; until then 0006 is the head
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "oauth_clients",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("client_id", sa.Text(), nullable=False),
        sa.Column("kind", sa.Enum("cimd", "dcr", name="oauth_client_kind"), nullable=False),
        sa.Column("name", sa.Text(), server_default="", nullable=False),
        sa.Column("logo_uri", sa.Text(), nullable=True),
        sa.Column(
            "redirect_uris",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("application_type", sa.Text(), server_default="web", nullable=False),
        sa.Column(
            "metadata",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("secret_hash", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_oauth_clients")),
        sa.UniqueConstraint("client_id", name=op.f("uq_oauth_clients_client_id")),
    )
    op.create_table(
        "oauth_grants",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("client_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("scope", sa.Text(), nullable=False),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["client_id"],
            ["oauth_clients.id"],
            name=op.f("fk_oauth_grants_client_id_oauth_clients"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_oauth_grants_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_oauth_grants")),
    )
    op.create_index(op.f("ix_oauth_grants_client_id"), "oauth_grants", ["client_id"], unique=False)
    op.create_index(op.f("ix_oauth_grants_user_id"), "oauth_grants", ["user_id"], unique=False)
    op.create_table(
        "oauth_codes",
        sa.Column("code_hash", sa.Text(), nullable=False),
        sa.Column("client_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("redirect_uri", sa.Text(), nullable=True),
        sa.Column("code_challenge", sa.Text(), nullable=False),
        sa.Column("scope", sa.Text(), nullable=False),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("grant_id", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(
            ["client_id"],
            ["oauth_clients.id"],
            name=op.f("fk_oauth_codes_client_id_oauth_clients"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["grant_id"],
            ["oauth_grants.id"],
            name=op.f("fk_oauth_codes_grant_id_oauth_grants"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_oauth_codes_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("code_hash", name=op.f("pk_oauth_codes")),
    )
    op.create_index(op.f("ix_oauth_codes_client_id"), "oauth_codes", ["client_id"], unique=False)
    op.create_index(op.f("ix_oauth_codes_user_id"), "oauth_codes", ["user_id"], unique=False)
    op.create_table(
        "oauth_tokens",
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("grant_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Enum("access", "refresh", name="oauth_token_kind"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("replaced_by", sa.Text(), nullable=True),
        sa.Column("scope", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["grant_id"],
            ["oauth_grants.id"],
            name=op.f("fk_oauth_tokens_grant_id_oauth_grants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("token_hash", name=op.f("pk_oauth_tokens")),
    )
    op.create_index(op.f("ix_oauth_tokens_grant_id"), "oauth_tokens", ["grant_id"], unique=False)

    op.add_column("comments", sa.Column("via", sa.Text(), nullable=True))
    op.add_column("comments", sa.Column("oauth_grant_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_comments_oauth_grant_id_oauth_grants"),
        "comments",
        "oauth_grants",
        ["oauth_grant_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_comments_oauth_grant_id"), "comments", ["oauth_grant_id"], unique=False)
    op.add_column("comments", sa.Column("api_token_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_comments_api_token_id_api_tokens"),
        "comments",
        "api_tokens",
        ["api_token_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_comments_api_token_id"), "comments", ["api_token_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_comments_api_token_id"), table_name="comments")
    op.drop_constraint(op.f("fk_comments_api_token_id_api_tokens"), "comments", type_="foreignkey")
    op.drop_column("comments", "api_token_id")
    op.drop_index(op.f("ix_comments_oauth_grant_id"), table_name="comments")
    op.drop_constraint(op.f("fk_comments_oauth_grant_id_oauth_grants"), "comments", type_="foreignkey")
    op.drop_column("comments", "oauth_grant_id")
    op.drop_column("comments", "via")
    op.drop_index(op.f("ix_oauth_tokens_grant_id"), table_name="oauth_tokens")
    op.drop_table("oauth_tokens")
    op.drop_index(op.f("ix_oauth_codes_user_id"), table_name="oauth_codes")
    op.drop_index(op.f("ix_oauth_codes_client_id"), table_name="oauth_codes")
    op.drop_table("oauth_codes")
    op.drop_index(op.f("ix_oauth_grants_user_id"), table_name="oauth_grants")
    op.drop_index(op.f("ix_oauth_grants_client_id"), table_name="oauth_grants")
    op.drop_table("oauth_grants")
    op.drop_table("oauth_clients")
    op.execute("DROP TYPE IF EXISTS oauth_token_kind")
    op.execute("DROP TYPE IF EXISTS oauth_client_kind")
