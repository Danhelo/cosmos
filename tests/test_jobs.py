from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, create_engine, make_url, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from cosmos import jobs, migrations
from cosmos.models import Base, Job, Run


def make_run(db: Session, slug: str) -> Run:
    run = Run(slug=slug, name=slug, status="queued", manifest={}, project_id=1)
    db.add(run)
    db.commit()
    return run


def test_migration_matches_models(engine: Engine):
    with engine.connect() as conn:
        assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
        generated = conn.execute(
            text(
                "SELECT is_generated FROM information_schema.columns WHERE table_name='messages' AND column_name='tsv'"
            )
        ).scalar()
        assert generated == "ALWAYS"


def test_enqueue_deduplicates_queued_jobs(db: Session):
    run = make_run(db, "aaaaaaaa")
    first = jobs.enqueue(db, jobs.PARSE, run.id)
    assert jobs.enqueue(db, jobs.PARSE, run.id).id == first.id
    db.commit()
    claimed = jobs.claim(db)
    assert claimed.id == first.id
    assert jobs.enqueue(db, jobs.PARSE, run.id).id != first.id


def test_claim_order_and_state(db: Session):
    a = make_run(db, "aaaaaaaa")
    b = make_run(db, "bbbbbbbb")
    ja = jobs.enqueue(db, jobs.PARSE, a.id)
    jb = jobs.enqueue(db, "reindex", b.id)
    db.commit()

    assert jobs.claim(db, kinds=["reindex"]).id == jb.id
    job = jobs.claim(db)
    assert job.id == ja.id and job.status == "running" and job.attempts == 1 and job.started_at is not None
    assert jobs.claim(db) is None

    jobs.finish(db, job.id)
    done = db.get(Job, job.id, populate_existing=True)
    assert done.status == "done" and done.finished_at is not None


def test_skip_locked(engine: Engine, db: Session):
    a = make_run(db, "aaaaaaaa")
    b = make_run(db, "bbbbbbbb")
    ja = jobs.enqueue(db, jobs.PARSE, a.id)
    jb = jobs.enqueue(db, jobs.PARSE, b.id)
    db.commit()

    with Session(engine) as holder:
        holder.execute(select(Job).where(Job.id == ja.id).with_for_update())  # another worker mid-claim
        with Session(engine) as worker:
            assert jobs.claim(worker).id == jb.id
            assert jobs.claim(worker) is None
        holder.rollback()
    with Session(engine) as worker:
        assert jobs.claim(worker).id == ja.id


def test_fail_with_retry(db: Session):
    run = make_run(db, "aaaaaaaa")
    job_id = jobs.enqueue(db, jobs.PARSE, run.id).id
    db.commit()
    other = jobs.enqueue(db, jobs.PARSE, make_run(db, "bbbbbbbb").id).id
    db.commit()
    waits = []
    for attempt in range(1, jobs.MAX_ATTEMPTS + 1):
        assert jobs.claim(db, [jobs.PARSE]).id == job_id
        assert db.get(Job, job_id).attempts == attempt
        requeued = jobs.fail(db, job_id, "boom", retry=True)
        assert requeued is (attempt < jobs.MAX_ATTEMPTS)
        if requeued:
            # the retry waits: the next claim takes another job, or none
            waits.append(
                db.scalar(select(text("extract(epoch from run_after - now())")).where(Job.id == job_id))
            )
            db.commit()
            if attempt == 1:
                assert jobs.claim(db).id == other
            assert jobs.claim(db) is None  # not due yet
            db.execute(update(Job).where(Job.id == job_id).values(run_after=text("now()")))
            db.commit()
    assert [round(float(wait)) for wait in waits] == [30, 300]
    job = db.get(Job, job_id, populate_existing=True)
    assert job.status == "failed" and job.error == "boom" and job.finished_at is not None
    assert jobs.claim(db) is None


def test_fail_without_retry(db: Session):
    job_id = jobs.enqueue(db, jobs.PARSE).id
    db.commit()
    jobs.claim(db)
    assert jobs.fail(db, job_id, "bad input") is False
    assert db.get(Job, job_id, populate_existing=True).status == "failed"


def test_requeue_stale(db: Session):
    job_id = jobs.enqueue(db, jobs.PARSE).id
    db.commit()
    jobs.claim(db)
    assert jobs.requeue_stale(db, timedelta(minutes=30)) == jobs.Stale(0, [])
    db.execute(update(Job).values(started_at=text("now() - interval '2 hours'")))
    db.commit()
    assert jobs.requeue_stale(db, timedelta(minutes=30)) == jobs.Stale(1, [])
    assert jobs.claim(db).id == job_id


def test_requeue_stale_gives_up_on_a_job_that_keeps_killing_its_worker(db: Session):
    queued, ready = make_run(db, "aaaaaaaa"), make_run(db, "bbbbbbbb")
    ready.status = "ready"
    ready.summary = {"samples": 3}
    db.commit()
    ids = [jobs.enqueue(db, jobs.PARSE, run.id).id for run in (queued, ready)]
    db.commit()
    for attempt in range(1, jobs.MAX_ATTEMPTS + 1):
        for _ in ids:
            assert jobs.claim(db) is not None
        db.execute(update(Job).values(started_at=text("now() - interval '2 hours'")))
        db.commit()
        stale = jobs.requeue_stale(db, timedelta(minutes=30))
        if attempt < jobs.MAX_ATTEMPTS:
            assert stale == jobs.Stale(2, [])
    # the run that never was ready fails, to be announced; the ready one keeps its rows
    assert stale == jobs.Stale(0, [queued.id], [queued.id])
    assert jobs.claim(db) is None
    failed = db.scalars(select(Job).where(Job.id.in_(ids)).execution_options(populate_existing=True)).all()
    assert {(j.status, j.attempts) for j in failed} == {("failed", jobs.MAX_ATTEMPTS)}
    assert "worker died" in failed[0].error
    db.refresh(queued)
    db.refresh(ready)
    assert queued.status == "failed" and "worker died while processing this job (3 attempts)" in queued.error
    assert ready.status == "ready" and "worker died" in ready.summary["reindex_error"]
    assert ready.summary["samples"] == 3


def test_ingest_adapters_migration_round_trip(engine: Engine, pg_url: str):
    """0006 adds the adapter columns and the `agent` message kind, and its downgrade takes both away."""
    name = "cosmos_migration_0006"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)

    def state() -> tuple[set[str], list[str]]:
        with scratch.connect() as conn:
            columns = set(
                conn.execute(
                    text("SELECT column_name FROM information_schema.columns WHERE table_name = 'samples'")
                ).scalars()
            )
            kinds = list(conn.execute(text("SELECT unnest(enum_range(NULL::message_kind))::text")).scalars())
        return columns, kinds

    added = {"adapters", "facets", "panels", "metrics", "limit_hit", "store_keys"}
    try:
        migrations.upgrade(url)
        columns, kinds = state()
        assert added <= columns and kinds == ["chat", "channel", "agent"]
        migrations.downgrade(url, "0005")
        columns, kinds = state()
        assert not added & columns and kinds == ["chat", "channel"]
        migrations.upgrade(url)
        assert state()[1] == ["chat", "channel", "agent"]
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


def test_oauth_mcp_migration_round_trip(engine: Engine, pg_url: str):
    """0008 adds the OAuth tables and the MCP columns of comments; its downgrade takes them away."""
    name = "cosmos_migration_0008"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)
    tables = {"oauth_clients", "oauth_codes", "oauth_grants", "oauth_tokens"}

    def state() -> tuple[set[str], set[str], set[str]]:
        with scratch.connect() as conn:
            found = set(
                conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).scalars()
            )
            columns = set(
                conn.execute(
                    text("SELECT column_name FROM information_schema.columns WHERE table_name = 'comments'")
                ).scalars()
            )
            types = set(
                conn.execute(
                    text("SELECT typname FROM pg_type WHERE typtype = 'e' AND typname LIKE 'oauth%'")
                ).scalars()
            )
        return found & tables, columns & {"via", "oauth_grant_id"}, types

    try:
        migrations.upgrade(url)
        assert state() == (tables, {"via", "oauth_grant_id"}, {"oauth_client_kind", "oauth_token_kind"})
        migrations.downgrade(url, "0008-1")
        assert state() == (set(), set(), set())
        migrations.upgrade(url)
        assert state()[0] == tables
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


def test_researcher_ux_migration_round_trip(engine: Engine, pg_url: str):
    """0013 adds the highlights, notifications and saved searches tables and `users.email` (with
    `email_chosen`); its downgrade takes them and their enum types away again."""
    name = "cosmos_migration_0013"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)
    tables = {"highlights", "project_tags", "notifications", "notification_prefs", "saved_searches"}

    def state() -> tuple[set[str], bool, set[str]]:
        with scratch.connect() as conn:
            found = set(
                conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).scalars()
            )
            email = conn.execute(
                text(
                    "SELECT count(*) = 2 FROM information_schema.columns WHERE table_name = 'users'"
                    " AND column_name IN ('email', 'email_chosen')"
                )
            ).scalar()
            types = set(
                conn.execute(
                    text("SELECT typname FROM pg_type WHERE typtype = 'e' AND typname LIKE 'notification_%'")
                ).scalars()
            )
        return found & tables, bool(email), types

    try:
        migrations.upgrade(url)
        assert state() == (tables, True, {"notification_kind", "notification_channel"})
        migrations.downgrade(url, "0013-1")
        assert state() == (set(), False, set())
        migrations.upgrade(url)
        assert state()[0] == tables
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


@contextmanager
def scratch_database(engine: Engine, pg_url: str, name: str) -> Iterator[Engine]:
    """An empty database next to the test one, dropped afterwards; skips when the role cannot create one."""
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    scratch = create_engine(make_url(pg_url).set(database=name))
    try:
        yield scratch
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


def test_comment_ranges_migration_round_trip(engine: Engine, pg_url: str):
    """0014 adds the `range` comment target; its downgrade deletes range comments and drops the value."""
    with scratch_database(engine, pg_url, "cosmos_migration_0014") as scratch:
        url = scratch.url.render_as_string(hide_password=False)

        def targets() -> list[str]:
            with scratch.connect() as conn:
                query = text("SELECT unnest(enum_range(NULL::comment_target))::text")
                return list(conn.execute(query).scalars())

        def add(target_type: str, target_id: str) -> None:
            with scratch.begin() as conn:
                conn.execute(
                    text(
                        "INSERT INTO comments (project_id, target_type, target_id, body) "
                        "VALUES (1, :type, :id, 'x')"
                    ),
                    {"type": target_type, "id": target_id},
                )

        migrations.upgrade(url)
        assert targets() == ["run", "sample", "branch", "message", "range"]
        add("range", "1:branch-0:2-4")
        add("message", "1:branch-0:3")
        migrations.downgrade(url, "0013")
        assert targets() == ["run", "sample", "branch", "message"]
        with scratch.connect() as conn:
            left = conn.execute(text("SELECT target_type::text, target_id FROM comments")).all()
        assert [tuple(row) for row in left] == [("message", "1:branch-0:3")]
        migrations.upgrade(url)
        assert targets()[-1] == "range"


def test_agents_migration_round_trip(engine: Engine, pg_url: str):
    """0016 adds the agents' tables, the agent columns of comments and jobs, and the foreign key of
    `highlights.author_agent_id`; its downgrade deletes the agents' comments and takes the rest away."""
    tables = {"agents", "agent_tokens", "agent_keys", "mentions", "agent_progress", "agent_usage"}
    fk = "fk_highlights_author_agent_id_agents"
    with scratch_database(engine, pg_url, "cosmos_migration_0016") as scratch:
        url = scratch.url.render_as_string(hide_password=False)

        def state() -> tuple[set[str], bool, list[str]]:
            with scratch.connect() as conn:
                found = set(
                    conn.execute(
                        text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
                    ).scalars()
                )
                linked = conn.execute(
                    text("SELECT count(*) = 1 FROM pg_constraint WHERE conname = :n"), {"n": fk}
                )
                bodies = conn.execute(text("SELECT body FROM comments ORDER BY id")).scalars()
                return found & tables, bool(linked.scalar()), list(bodies)

        migrations.upgrade(url)
        with scratch.begin() as conn:
            owner = conn.execute(text("INSERT INTO users (login) VALUES ('ada') RETURNING id")).scalar()
            agent = conn.execute(
                text(
                    "INSERT INTO agents (project_id, handle, display_name, owner_id, runner) "
                    "VALUES (1, 'codex-ada', 'Codex', :owner, 'bridge') RETURNING id"
                ),
                {"owner": owner},
            ).scalar()
            conn.execute(
                text(
                    "INSERT INTO comments (project_id, target_type, target_id, body, author_id) "
                    "VALUES (1, 'run', 'r', 'by ada', :owner)"
                ),
                {"owner": owner},
            )
            conn.execute(
                text(
                    "INSERT INTO comments (project_id, target_type, target_id, body, author_agent_id) "
                    "VALUES (1, 'run', 'r', 'by the agent', :agent)"
                ),
                {"agent": agent},
            )
        assert state() == (tables, True, ["by ada", "by the agent"])
        migrations.downgrade(url, "0015")
        assert state() == (set(), False, ["by ada"])
        migrations.upgrade(url)
        assert state()[:2] == (tables, True)


def test_highlight_message_author_migration_fills_existing_highlights(engine: Engine, pg_url: str):
    """0017 adds `highlights.message_author` and fills it from each highlight's message where the message rows
    are still there (a compacted sample has none: its highlights keep null); the downgrade drops the column."""
    with scratch_database(engine, pg_url, "cosmos_migration_0017") as scratch:
        url = scratch.url.render_as_string(hide_password=False)
        migrations.upgrade(url, "0016")
        with scratch.begin() as conn:
            run = conn.execute(
                text("INSERT INTO runs (slug, project_id) VALUES ('run00001', 1) RETURNING id")
            ).scalar()
            samples = [
                conn.execute(
                    text(
                        "INSERT INTO samples (run_id, scenario, condition, epoch, sample_id) "
                        "VALUES (:run, 's', :condition, 1, '1') RETURNING id"
                    ),
                    {"run": run, "condition": condition},
                ).scalar()
                for condition in ("kept", "compacted")
            ]
            conn.execute(
                text(
                    "INSERT INTO messages (sample_fk, branch_key, seq, kind, role, author) VALUES "
                    "(:s, 'branch-0', 0, 'channel', 'channel', 'agent:pm'), "
                    "(:s, 'branch-0', 1, 'channel', 'channel', 'auditor-as:pm')"
                ),
                {"s": samples[0]},
            )
            for sample, seq in ((samples[0], 1), (samples[1], 0)):
                conn.execute(
                    text(
                        "INSERT INTO highlights (project_id, run_id, sample_id, branch_key, seq_from, seq_to, "
                        "message_kind) VALUES (1, :run, :sample, 'branch-0', :seq, :seq, 'channel')"
                    ),
                    {"run": run, "sample": sample, "seq": seq},
                )
        migrations.upgrade(url)
        with scratch.connect() as conn:
            found = conn.execute(text("SELECT message_author FROM highlights ORDER BY id")).scalars()
            assert list(found) == ["auditor-as:pm", None]
        migrations.downgrade(url, "0016")
        with scratch.connect() as conn:
            columns = conn.execute(
                text("SELECT column_name FROM information_schema.columns WHERE table_name = 'highlights'")
            ).scalars()
            assert "message_author" not in set(columns)
