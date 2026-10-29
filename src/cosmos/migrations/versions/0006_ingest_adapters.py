"""Ingest adapters: generic Inspect samples and framework views.

- `samples.adapters`: the adapters that read the sample ([{name, version}]).
- `samples.facets`: what the sample can be grouped by (task, model, model roles, solver, tags, task args).
- `samples.panels`: framework views for the sample page's side column ([{adapter, key, title, data}]).
- `samples.metrics`: numbers the adapters derive, by dotted name.
- `samples.limit_hit`: the Inspect limit that stopped the sample ({type, limit, used, reason}), or null.
- `samples.store_keys`: the keys of the sample's Inspect store; values are read from the log on demand.
- `message_kind` gains `agent`: one agent's own conversation (`messages.agent` names the agent).

Runs parsed before this revision have the defaults until `cosmos reindex`.

Revision ID: 0006
Revises: 0005 (0004 until spec 01's 0005 lands; see down_revision)
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0006"
# TODO: re-point to "0005" when spec 01's migration (0005) lands; "0004" is the newest revision on main
# while the two specs are built in parallel.
down_revision = "0004"
branch_labels = None
depends_on = None

JSONB_COLUMNS = (
    ("adapters", "'[]'::jsonb"),
    ("facets", "'{}'::jsonb"),
    ("panels", "'[]'::jsonb"),
    ("metrics", "'{}'::jsonb"),
    ("store_keys", "'[]'::jsonb"),
)


def upgrade() -> None:
    for name, default in JSONB_COLUMNS:
        op.add_column(
            "samples",
            sa.Column(
                name, postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text(default), nullable=False
            ),
        )
    op.add_column("samples", sa.Column("limit_hit", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.execute("ALTER TYPE message_kind ADD VALUE IF NOT EXISTS 'agent'")


def downgrade() -> None:
    op.execute("DELETE FROM messages WHERE kind = 'agent'")
    op.execute("ALTER TYPE message_kind RENAME TO message_kind_old")
    op.execute("CREATE TYPE message_kind AS ENUM ('chat', 'channel')")
    op.execute("ALTER TABLE messages ALTER COLUMN kind TYPE message_kind USING kind::text::message_kind")
    op.execute("DROP TYPE message_kind_old")
    op.drop_column("samples", "limit_hit")
    for name, _ in reversed(JSONB_COLUMNS):
        op.drop_column("samples", name)
