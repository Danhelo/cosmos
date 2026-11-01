"""Agents in threads (docs/specs/05-agents.md).

- `agents`: project members you @-mention in comments, each with an owner (who runs it and is responsible
  for it), a runner (`bridge`, `hosted`, `external`), a model label, settings (limits, template, webhook),
  the encrypted secret that signs its webhook calls, and who disabled it (only a project admin undoes an
  admin's disable).
- `agent_tokens`: agent credentials (`cosa_<prefix8>_<secret32>`, hashed) for the inbox API and `/mcp`.
- `agent_keys`: a hosted agent's provider, model and API key (encrypted).
- `mentions`: an agent's inbox: one row per agent @-mentioned in a comment, with its status and its depth in
  a chain of agent-to-agent mentions; `agent_progress`: the latest progress line of each; `agent_usage`: a
  hosted agent's replies and tokens per day.
- `comments`: `author_agent_id` (an agent's comment; at most one of it and `author_id`), `mentions` (the
  resolved @-mentions with their ranges) and `parent_id` (the comment a reply answers).
- `jobs.mention_id`: the mention of an `agent_reply` or `agent_webhook` job.
- `highlights.author_agent_id` (from 0013, spec 08) gets its foreign key to `agents`: a highlight an agent
  proposed. No agent existed before, so any value it held is cleared first.

The downgrade deletes the agents' comments (they have no author once their agent is gone) and drops the
foreign key of `highlights.author_agent_id`, which 0013 owns.

Revision ID: 0016
Revises: 0015
Create Date: 2026-10-30
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

RUNNERS = ("bridge", "hosted", "external")
PROVIDERS = ("anthropic", "openai", "openrouter", "openai_compatible")
STATUSES = ("pending", "delivered", "working", "answered", "acked", "failed", "expired")


def _jsonb(name: str, default: str) -> sa.Column:
    return sa.Column(
        name, postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text(default), nullable=False
    )


def _created() -> sa.Column:
    return sa.Column(
        "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "agents",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("handle", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("avatar_url", sa.Text(), nullable=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("runner", sa.Enum(*RUNNERS, name="agent_runner"), nullable=False),
        sa.Column("model_label", sa.Text(), server_default="", nullable=False),
        _jsonb("settings", "'{}'::jsonb"),
        sa.Column("webhook_secret_enc", sa.Text(), nullable=True),
        _created(),
        sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("disabled_by_id", sa.Integer(), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["disabled_by_id"], ["users.id"], name=op.f("fk_agents_disabled_by_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"], ["users.id"], name=op.f("fk_agents_owner_id_users"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_agents_project_id_projects"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agents")),
        sa.UniqueConstraint("project_id", "handle", name=op.f("uq_agents_project_id_handle")),
    )
    op.create_index(op.f("ix_agents_owner_id"), "agents", ["owner_id"])
    op.create_index(op.f("ix_agents_project_id"), "agents", ["project_id"])
    op.execute("UPDATE highlights SET author_agent_id = NULL WHERE author_agent_id IS NOT NULL")
    op.create_foreign_key(
        op.f("fk_highlights_author_agent_id_agents"),
        "highlights",
        "agents",
        ["author_agent_id"],
        ["id"],
        ondelete="SET NULL",
    )

    op.create_table(
        "agent_tokens",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("agent_id", sa.Integer(), nullable=False),
        sa.Column("prefix", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        _created(),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_agent_tokens_agent_id_agents"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_tokens")),
        sa.UniqueConstraint("prefix", name=op.f("uq_agent_tokens_prefix")),
    )
    op.create_index(op.f("ix_agent_tokens_agent_id"), "agent_tokens", ["agent_id"])

    op.create_table(
        "agent_keys",
        sa.Column("agent_id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.Enum(*PROVIDERS, name="agent_provider"), nullable=False),
        sa.Column("base_url", sa.Text(), nullable=True),
        sa.Column("model", sa.Text(), nullable=False),
        sa.Column("key_enc", sa.Text(), nullable=False),
        _created(),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_agent_keys_agent_id_agents"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("agent_id", name=op.f("pk_agent_keys")),
    )

    op.add_column("comments", sa.Column("author_agent_id", sa.Integer(), nullable=True))
    op.add_column("comments", _jsonb("mentions", "'[]'::jsonb"))
    op.add_column("comments", sa.Column("parent_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_comments_author_agent_id_agents"),
        "comments",
        "agents",
        ["author_agent_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        op.f("fk_comments_parent_id_comments"),
        "comments",
        "comments",
        ["parent_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_comments_author_agent_id"), "comments", ["author_agent_id"])
    op.create_index(op.f("ix_comments_parent_id"), "comments", ["parent_id"])
    op.create_check_constraint(
        "ck_comments_one_author", "comments", "author_id IS NULL OR author_agent_id IS NULL"
    )

    op.create_table(
        "mentions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("comment_id", sa.Integer(), nullable=False),
        sa.Column("agent_id", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.Enum(*STATUSES, name="mention_status"), server_default="pending", nullable=False
        ),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("depth", sa.Integer(), server_default=sa.text("0"), nullable=False),
        _created(),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("answered_comment_id", sa.Integer(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_mentions_agent_id_agents"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["answered_comment_id"],
            ["comments.id"],
            name=op.f("fk_mentions_answered_comment_id_comments"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["comment_id"], ["comments.id"], name=op.f("fk_mentions_comment_id_comments"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], name=op.f("fk_mentions_project_id_projects"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mentions")),
    )
    op.create_index("ix_mentions_agent_id_status", "mentions", ["agent_id", "status"])
    op.create_index(op.f("ix_mentions_comment_id"), "mentions", ["comment_id"])
    op.create_index(op.f("ix_mentions_project_id"), "mentions", ["project_id"])

    op.create_table(
        "agent_progress",
        sa.Column("mention_id", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["mention_id"],
            ["mentions.id"],
            name=op.f("fk_agent_progress_mention_id_mentions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("mention_id", name=op.f("pk_agent_progress")),
    )
    op.create_table(
        "agent_usage",
        sa.Column("agent_id", sa.Integer(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("replies", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("input_tokens", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("output_tokens", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.ForeignKeyConstraint(
            ["agent_id"], ["agents.id"], name=op.f("fk_agent_usage_agent_id_agents"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("agent_id", "day", name=op.f("pk_agent_usage")),
    )

    op.add_column("jobs", sa.Column("mention_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_jobs_mention_id_mentions"), "jobs", "mentions", ["mention_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index(op.f("ix_jobs_mention_id"), "jobs", ["mention_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_jobs_mention_id"), table_name="jobs")
    op.drop_constraint(op.f("fk_jobs_mention_id_mentions"), "jobs", type_="foreignkey")
    op.drop_column("jobs", "mention_id")
    op.drop_table("agent_usage")
    op.drop_table("agent_progress")
    op.drop_table("mentions")
    op.drop_constraint("ck_comments_one_author", "comments", type_="check")
    op.drop_index(op.f("ix_comments_parent_id"), table_name="comments")
    op.drop_index(op.f("ix_comments_author_agent_id"), table_name="comments")
    op.drop_constraint(op.f("fk_comments_parent_id_comments"), "comments", type_="foreignkey")
    op.drop_constraint(op.f("fk_comments_author_agent_id_agents"), "comments", type_="foreignkey")
    # Agents' comments have no author once their agent is gone; they go with it.
    op.execute("DELETE FROM comments WHERE author_agent_id IS NOT NULL")
    op.drop_column("comments", "parent_id")
    op.drop_column("comments", "mentions")
    op.drop_column("comments", "author_agent_id")
    op.drop_table("agent_keys")
    op.drop_table("agent_tokens")
    op.drop_constraint(op.f("fk_highlights_author_agent_id_agents"), "highlights", type_="foreignkey")
    op.drop_table("agents")
    for name in ("mention_status", "agent_provider", "agent_runner"):
        op.execute(f"DROP TYPE IF EXISTS {name}")
