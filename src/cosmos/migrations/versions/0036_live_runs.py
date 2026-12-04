"""Live runs (docs/specs/21-live-runs.md §3.1): a run cosmos knows about before its files are uploaded.

- `run_status` gains `running`, before `uploading`: a live run, opened with `POST /api/live-runs`, until an
  upload adopts it (`manifest.live_run`) or the worker closes it as partial.
- `runs.live` (jsonb, null for a run that never streamed) and `runs.partial` (a stalled live run closed
  without an upload).
- `run_keys`: the run key (`cosk_…`, stored hashed) that sends one live run's samples and events.
- `live_samples` (enum `live_sample_state`): the samples a live run's sender announced, what their stored
  events add up to (gzip and unzipped), and when the provisional parse last read each.
- `live_evals`: the header (Inspect's eval spec) of each log of a live run, as its sender announced it.
- `run_events`: each event as received (gzip of its NDJSON line), by `(live_sample_id, seq)`, deleted when
  the run's final parse commits.
- `samples.live_state` (enum `sample_live_state`): set while a sample row is a provisional parse.

It was written as `0032`, revising `0023`, while the redesign (specs 14 to 19, `0024` to `0032`) was built
on another line, and was renumbered when that line merged first; then `0034`, revising `0033`, and renumbered
again to follow the 2.0 release's `0034_job_heartbeat` and `0035_login_pins`. Nothing in it depends on the
redesign's or the release's tables.

The downgrade turns `running` runs into `failed` ones with an error saying why, then drops the tables,
columns and the enum value.

Revision ID: 0036
Revises: 0035
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None

LIVE_SAMPLE_STATES = ("running", "done", "error", "dropped")
SAMPLE_LIVE_STATES = ("running", "done", "error")
DOWNGRADED = "a live run that was still running when cosmos was downgraded; upload its files again"


def upgrade() -> None:
    # Added in this transaction but not used in it, which Postgres allows (from 12 on).
    op.execute("ALTER TYPE run_status ADD VALUE IF NOT EXISTS 'running' BEFORE 'uploading'")
    op.add_column("runs", sa.Column("live", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("runs", sa.Column("partial", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    sample_live_state = sa.Enum(*SAMPLE_LIVE_STATES, name="sample_live_state")
    sample_live_state.create(op.get_bind(), checkfirst=True)
    op.add_column("samples", sa.Column("live_state", sample_live_state, nullable=True))

    op.create_table(
        "run_keys",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("prefix", sa.Text(), nullable=False),
        sa.Column("key_hash", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_run_keys_run_id_runs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_run_keys")),
        sa.UniqueConstraint("prefix", name=op.f("uq_run_keys_prefix")),
    )
    op.create_index(op.f("ix_run_keys_run_id"), "run_keys", ["run_id"], unique=False)

    op.create_table(
        "live_samples",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("eval_path", sa.Text(), nullable=False),
        sa.Column("task", sa.Text(), nullable=True),
        sa.Column("sample_id", sa.Text(), nullable=False),
        sa.Column("epoch", sa.Integer(), nullable=False),
        sa.Column(
            "state",
            sa.Enum(*LIVE_SAMPLE_STATES, name="live_sample_state"),
            server_default="running",
            nullable=False,
        ),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_seq", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("bytes", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("unzipped_bytes", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("parsed_seq", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("parsed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sample_fk", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_live_samples_run_id_runs"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["sample_fk"],
            ["samples.id"],
            name=op.f("fk_live_samples_sample_fk_samples"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_live_samples")),
        sa.UniqueConstraint(
            "run_id",
            "eval_path",
            "sample_id",
            "epoch",
            name=op.f("uq_live_samples_run_id_eval_path_sample_id_epoch"),
        ),
    )

    op.create_table(
        "live_evals",
        sa.Column("run_id", sa.Integer(), nullable=False),
        sa.Column("eval_path", sa.Text(), nullable=False),
        sa.Column("header", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"], ["runs.id"], name=op.f("fk_live_evals_run_id_runs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("run_id", "eval_path", name=op.f("pk_live_evals")),
    )

    op.create_table(
        "run_events",
        sa.Column("live_sample_id", sa.Integer(), nullable=False),
        sa.Column("seq", sa.BigInteger(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(
            ["live_sample_id"],
            ["live_samples.id"],
            name=op.f("fk_run_events_live_sample_id_live_samples"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("live_sample_id", "seq", name=op.f("pk_run_events")),
    )


def downgrade() -> None:
    op.drop_table("run_events")
    op.drop_table("live_evals")
    op.drop_table("live_samples")
    op.drop_index(op.f("ix_run_keys_run_id"), table_name="run_keys")
    op.drop_table("run_keys")
    sa.Enum(name="live_sample_state").drop(op.get_bind(), checkfirst=True)
    op.drop_column("samples", "live_state")
    sa.Enum(name="sample_live_state").drop(op.get_bind(), checkfirst=True)
    op.drop_column("runs", "partial")
    op.drop_column("runs", "live")

    op.execute(
        sa.text("UPDATE runs SET status = 'failed', error = :error WHERE status = 'running'").bindparams(
            error=DOWNGRADED
        )
    )
    op.execute("ALTER TYPE run_status RENAME TO run_status_old")
    op.execute("CREATE TYPE run_status AS ENUM ('uploading', 'queued', 'parsing', 'ready', 'failed')")
    op.execute("ALTER TABLE runs ALTER COLUMN status DROP DEFAULT")
    op.execute("ALTER TABLE runs ALTER COLUMN status TYPE run_status USING status::text::run_status")
    op.execute("ALTER TABLE runs ALTER COLUMN status SET DEFAULT 'uploading'")
    op.execute("DROP TYPE run_status_old")
