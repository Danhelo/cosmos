"""GitHub App: narrow login, CI uploads with OIDC, check runs and webhooks (docs/specs/02-github-app.md).

- `github_installations`: the App's installations (account, all or selected repos, suspended), kept in step
  by its webhooks.
- `users` keeps the App's refresh token next to the access token, both encrypted, with their expiry times.
- `project_repos.ci`: what the App does for a linked repo's CI (`upload`, `check_run`, `comment`,
  `pin_on_merge`; defaults in code), and an index on `github_repo_id`, which CI uploads are matched by.
- `runs.source`: how a run arrived (`{via: "cli"}`, or the workflow run of a CI upload).
- `check_runs`: the `cosmos` check run kept on a CI run's commit.
- `github_deliveries`: webhook deliveries, to drop redelivered ones and to queue their work.

Revision ID: 0007
Revises: 0006
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0007"
# TODO(integrator): re-chain after the other wave 2 migrations
down_revision = "0006"
branch_labels = None
depends_on = None

JSONB = postgresql.JSONB(astext_type=sa.Text())


def upgrade() -> None:
    targets = postgresql.ENUM("all", "selected", name="github_target_repos")
    op.create_table(
        "github_installations",
        sa.Column("id", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("account_login", sa.Text(), nullable=False),
        sa.Column("account_type", sa.Text(), server_default="User", nullable=False),
        sa.Column("target_repos", targets, server_default="selected", nullable=False),
        sa.Column("suspended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_github_installations")),
    )

    op.add_column("users", sa.Column("gh_refresh_enc", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("gh_token_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("gh_refresh_expires_at", sa.DateTime(timezone=True), nullable=True))

    op.add_column(
        "project_repos", sa.Column("ci", JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False)
    )
    op.create_index("ix_project_repos_github_repo_id", "project_repos", ["github_repo_id"])
    op.add_column("runs", sa.Column("source", JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False))

    op.create_table(
        "check_runs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("repo", sa.Text(), nullable=False),
        sa.Column("head_sha", sa.Text(), nullable=False),
        sa.Column("github_check_id", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("conclusion", sa.Text(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_check_runs_run_id_runs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_check_runs")),
        sa.UniqueConstraint("run_id", name=op.f("uq_check_runs_run_id")),
    )
    op.create_index(op.f("ix_check_runs_github_check_id"), "check_runs", ["github_check_id"])

    op.create_table(
        "github_deliveries",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("seq", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("event", sa.Text(), nullable=False),
        sa.Column("action", sa.Text(), nullable=True),
        sa.Column("payload", JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_github_deliveries")),
        sa.UniqueConstraint("seq", name=op.f("uq_github_deliveries_seq")),
    )
    op.create_index(
        "ix_github_deliveries_pending",
        "github_deliveries",
        ["seq"],
        postgresql_where=sa.text("processed_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_github_deliveries_pending", table_name="github_deliveries")
    op.drop_table("github_deliveries")
    op.drop_index(op.f("ix_check_runs_github_check_id"), table_name="check_runs")
    op.drop_table("check_runs")
    op.drop_column("runs", "source")
    op.drop_index("ix_project_repos_github_repo_id", table_name="project_repos")
    op.drop_column("project_repos", "ci")
    op.drop_column("users", "gh_refresh_expires_at")
    op.drop_column("users", "gh_token_expires_at")
    op.drop_column("users", "gh_refresh_enc")
    op.drop_table("github_installations")
    op.execute("DROP TYPE github_target_repos")
