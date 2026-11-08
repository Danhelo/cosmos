"""Claims: an L2 study's claims with cosmos's recount, and people's answers to them (spec 12 §12.2).

- `claims(id, study_id, idx, kind, text, fields, verdict, reasons, citations, recount, created_at)`, unique on
  `(study_id, idx)`: the audit run's `study/claims.json`, rebuilt in place whenever a run of the study is
  loaded, with each citation resolved and the count claims recounted.
- `claim_reviews(id, claim_id, user_id, judgement, blind, ms_to_answer, revision_of, created_at)`, indexed on
  `(claim_id, user_id)`: a changed answer is a new row pointing at the first.
- `users.review_blind`: open a study in blind review by default.
- `messages.sequence`: a channel post's `sequence` in Orbit's store, which L2 cites as `post N`.

Claims appear for an audit run once a run of its study is loaded again; post citations resolve once the
experiment runs are reindexed (their posts gain `sequence`).

Revision ID: 0020
Revises: 0019
Create Date: 2026-11-07
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "claims",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("study_id", sa.Integer(), nullable=False),
        sa.Column("idx", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), server_default="", nullable=False),
        sa.Column("fields", postgresql.JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("verdict", sa.Text(), nullable=False),
        sa.Column("reasons", postgresql.JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("citations", postgresql.JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("recount", postgresql.JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["study_id"], ["studies.id"], name=op.f("fk_claims_study_id_studies"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_claims")),
        sa.UniqueConstraint("study_id", "idx", name=op.f("uq_claims_study_id_idx")),
    )
    op.create_table(
        "claim_reviews",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("claim_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("judgement", sa.Text(), nullable=False),
        sa.Column("blind", sa.Boolean(), nullable=False),
        sa.Column("ms_to_answer", sa.Integer(), nullable=True),
        sa.Column("revision_of", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["claim_id"], ["claims.id"], name=op.f("fk_claim_reviews_claim_id_claims"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_claim_reviews_user_id_users"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["revision_of"],
            ["claim_reviews.id"],
            name=op.f("fk_claim_reviews_revision_of_claim_reviews"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_claim_reviews")),
    )
    op.create_index("ix_claim_reviews_claim_id_user_id", "claim_reviews", ["claim_id", "user_id"])
    op.add_column(
        "users", sa.Column("review_blind", sa.Boolean(), server_default=sa.text("false"), nullable=False)
    )
    op.add_column("messages", sa.Column("sequence", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "sequence")
    op.drop_column("users", "review_blind")
    op.drop_index("ix_claim_reviews_claim_id_user_id", table_name="claim_reviews")
    op.drop_table("claim_reviews")
    op.drop_table("claims")
