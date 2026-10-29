"""Projects: several teams on one server (docs/specs/01-projects.md).

- `projects`, `project_repos`, `project_members`, `project_invites` and `project_requests`.
- `project_id` on `runs`, `commits` and `comments` (not null) and on `api_tokens` (NULL: every project the
  user can open); `commits.sha` is unique per project instead of globally.
- `users.role` becomes the site role (`user` or `site_admin`). The old enum (`viewer|uploader|admin`) is
  renamed `project_role` and now holds a member's role in a project.
- The first project: its slug is the last part of `COSMOS_ACCESS_REPO` (or `default`), and it is linked to
  that repo. Every existing run, commit and comment moves into it, existing upload tokens are bound to it,
  and every user's old role becomes their role there: as a `repo` member (re-checked against the repo
  like `access_checked_at` was) when ACCESS_REPO is set and the login is not in ALLOWED_LOGINS or
  ADMIN_LOGINS, else as an explicit (`invite`) member. Old admins become site admins.

The downgrade reverses this while the server has exactly one project, and refuses otherwise.

Revision ID: 0005
Revises: 0004
Create Date: 2026-10-29
"""

from __future__ import annotations

import os
import re

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,38}$")
RESERVED = frozenset({"api", "auth", "admin", "settings", "p", "s", "runs", "samples", "new"})
SCOPED = ("runs", "commits", "comments")


def first_project(access_repo: str) -> tuple[str, str]:
    """(slug, name) of the first project: the repo's name when it makes a valid slug, else `default`."""
    name = access_repo.strip().strip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")[:39].rstrip("-")
    if not SLUG.match(slug) or slug in RESERVED:
        return "default", "default"
    return slug, name


def _logins(*variables: str) -> list[str]:
    return sorted(
        {
            item.strip().lower()
            for var in variables
            for item in os.environ.get(var, "").split(",")
            if item.strip()
        }
    )


def upgrade() -> None:
    bind = op.get_bind()
    op.execute("ALTER TYPE user_role RENAME TO project_role")
    project_role = postgresql.ENUM("viewer", "uploader", "admin", name="project_role", create_type=False)

    op.create_table(
        "projects",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("created_by", sa.Integer(), nullable=True),
        sa.Column(
            "settings",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("quota_bytes", sa.BigInteger(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_projects_created_by_users"), ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_projects")),
        sa.UniqueConstraint("slug", name=op.f("uq_projects_slug")),
    )
    op.create_table(
        "project_repos",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("full_name", sa.Text(), nullable=False),
        sa.Column("github_repo_id", sa.BigInteger(), nullable=True),
        sa.Column("default_branch", sa.Text(), nullable=True),
        sa.Column("installation_id", sa.BigInteger(), nullable=True),
        sa.Column("active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("added_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_repos_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_project_repos")),
        sa.UniqueConstraint("project_id", "full_name", name=op.f("uq_project_repos_project_id_full_name")),
    )
    op.create_table(
        "project_members",
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("role", project_role, nullable=False),
        sa.Column("source", sa.Enum("repo", "invite", name="member_source"), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_members_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_project_members_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("project_id", "user_id", name=op.f("pk_project_members")),
    )
    op.create_index(op.f("ix_project_members_user_id"), "project_members", ["user_id"], unique=False)
    op.create_table(
        "project_invites",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=False),
        sa.Column("github_login", sa.Text(), nullable=False),
        sa.Column("role", project_role, nullable=False),
        sa.Column("invited_by", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["invited_by"],
            ["users.id"],
            name=op.f("fk_project_invites_invited_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_invites_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_project_invites")),
        sa.UniqueConstraint(
            "project_id", "github_login", name=op.f("uq_project_invites_project_id_github_login")
        ),
    )
    op.create_table(
        "project_requests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("requested_by", sa.Integer(), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "repos",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("installation_id", sa.BigInteger(), nullable=True),
        sa.Column("reason", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "status",
            sa.Enum("pending", "approved", "declined", name="project_request_status"),
            server_default="pending",
            nullable=False,
        ),
        sa.Column("decided_by", sa.Integer(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("project_id", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            name=op.f("fk_project_requests_decided_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_requests_project_id_projects"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["requested_by"],
            ["users.id"],
            name=op.f("fk_project_requests_requested_by_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_project_requests")),
    )
    op.create_index(
        op.f("ix_project_requests_requested_by"), "project_requests", ["requested_by"], unique=False
    )

    # The first project, and every existing user's role in it.
    access_repo = os.environ.get("COSMOS_ACCESS_REPO", "").strip().strip("/")
    slug, name = first_project(access_repo)
    project_id = bind.execute(
        sa.text("INSERT INTO projects (slug, name) VALUES (:slug, :name) RETURNING id"),
        {"slug": slug, "name": name},
    ).scalar_one()
    if access_repo:
        bind.execute(
            sa.text("INSERT INTO project_repos (project_id, full_name) VALUES (:project, :repo)"),
            {"project": project_id, "repo": access_repo},
        )
    bind.execute(
        sa.text(
            "INSERT INTO project_members (project_id, user_id, role, source, checked_at) "
            "SELECT :project, id, role, "
            "  CASE WHEN :by_repo AND NOT lower(login) = ANY(CAST(:listed AS text[])) "
            "    THEN 'repo'::member_source ELSE 'invite'::member_source END, "
            "  CASE WHEN :by_repo THEN access_checked_at END "
            "FROM users"
        ),
        {
            "project": project_id,
            "by_repo": bool(access_repo),
            "listed": _logins("COSMOS_ALLOWED_LOGINS", "COSMOS_ADMIN_LOGINS"),
        },
    )
    op.execute("CREATE TYPE user_role AS ENUM ('user', 'site_admin')")
    op.execute("ALTER TABLE users ALTER COLUMN role DROP DEFAULT")
    op.execute(
        "ALTER TABLE users ALTER COLUMN role TYPE user_role "
        "USING (CASE WHEN role = 'admin' THEN 'site_admin' ELSE 'user' END)::user_role"
    )
    op.execute("ALTER TABLE users ALTER COLUMN role SET DEFAULT 'user'")

    for table in (*SCOPED, "api_tokens"):
        op.add_column(table, sa.Column("project_id", sa.Integer(), nullable=True))
        if table == "api_tokens":
            bind.execute(
                sa.text("UPDATE api_tokens SET project_id = :project WHERE scope = 'upload'"),
                {"project": project_id},
            )
        else:
            bind.execute(sa.text(f"UPDATE {table} SET project_id = :project"), {"project": project_id})
            op.alter_column(table, "project_id", nullable=False)
        op.create_index(op.f(f"ix_{table}_project_id"), table, ["project_id"], unique=False)
        op.create_foreign_key(
            op.f(f"fk_{table}_project_id_projects"),
            table,
            "projects",
            ["project_id"],
            ["id"],
            ondelete="CASCADE",
        )
    op.drop_constraint(op.f("uq_commits_sha"), "commits", type_="unique")
    op.create_unique_constraint(op.f("uq_commits_project_id_sha"), "commits", ["project_id", "sha"])


def downgrade() -> None:
    bind = op.get_bind()
    projects = bind.execute(sa.text("SELECT count(*) FROM projects")).scalar_one()
    if projects != 1:
        raise RuntimeError(
            f"this server has {projects} projects; only a server with exactly one project can go back "
            "below revision 0005"
        )
    # v1 roles: site admins are admins, everyone else keeps their role in the project.
    op.execute("ALTER TABLE users ALTER COLUMN role DROP DEFAULT")
    op.execute("ALTER TABLE users ALTER COLUMN role TYPE text")
    op.execute(
        "UPDATE users SET role = CASE WHEN role = 'site_admin' THEN 'admin' ELSE coalesce("
        "(SELECT m.role::text FROM project_members m WHERE m.user_id = users.id), 'uploader') END"
    )
    op.execute("DROP TYPE user_role")

    op.drop_constraint(op.f("uq_commits_project_id_sha"), "commits", type_="unique")
    op.create_unique_constraint(op.f("uq_commits_sha"), "commits", ["sha"])
    for table in ("api_tokens", *reversed(SCOPED)):
        op.drop_constraint(op.f(f"fk_{table}_project_id_projects"), table, type_="foreignkey")
        op.drop_index(op.f(f"ix_{table}_project_id"), table_name=table)
        op.drop_column(table, "project_id")

    op.drop_index(op.f("ix_project_requests_requested_by"), table_name="project_requests")
    op.drop_table("project_requests")
    op.drop_table("project_invites")
    op.drop_index(op.f("ix_project_members_user_id"), table_name="project_members")
    op.drop_table("project_members")
    op.drop_table("project_repos")
    op.drop_table("projects")
    op.execute("DROP TYPE project_request_status")
    op.execute("DROP TYPE member_source")

    op.execute("ALTER TYPE project_role RENAME TO user_role")
    op.execute("ALTER TABLE users ALTER COLUMN role TYPE user_role USING role::user_role")
    op.execute("ALTER TABLE users ALTER COLUMN role SET DEFAULT 'uploader'")
