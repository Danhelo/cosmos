from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import CheckConstraint, Engine, Enum, create_engine, make_url, select, text, update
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


def test_migration_enums_and_checks_match_models(engine: Engine):
    """What compare_metadata leaves out: each enum's values in order, and the check constraints by name."""
    enums = {
        column.type.name: list(column.type.enums)
        for table in Base.metadata.tables.values()
        for column in table.columns
        if isinstance(column.type, Enum)
    }
    checks = {
        constraint.name
        for table in Base.metadata.tables.values()
        for constraint in table.constraints
        if isinstance(constraint, CheckConstraint)
    }
    with engine.connect() as conn:
        for name, values in enums.items():
            found = conn.execute(text(f"SELECT unnest(enum_range(NULL::{name}))::text")).scalars()
            assert list(found) == values, name
        query = text(
            "SELECT conname FROM pg_constraint JOIN pg_namespace ON pg_namespace.oid = connamespace "
            "WHERE contype = 'c' AND nspname = 'public'"
        )
        assert set(conn.execute(query).scalars()) == checks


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

    assert jobs.finish(db, jobs.Claim.of(job))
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
        claim = jobs.Claim.of(jobs.claim(db, [jobs.PARSE]))
        assert claim.id == job_id and claim.attempts == attempt
        requeued = jobs.fail(db, claim, "boom", retry=True)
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
    claim = jobs.Claim.of(jobs.claim(db))
    assert jobs.fail(db, claim, "bad input") is False
    assert db.get(Job, job_id, populate_existing=True).status == "failed"


def test_requeue_stale(db: Session):
    """A running job goes back to the queue once its heartbeat is older than the lease, however long ago it
    started; one without a heartbeat (an older worker's) half an hour after it started."""
    job_id = jobs.enqueue(db, jobs.GITHUB_EVENT).id
    db.commit()
    job = jobs.claim(db)
    assert job.heartbeat_at is not None
    assert jobs.requeue_stale(db) == jobs.Stale(0, [])
    # a long parse whose worker keeps touching it is not taken for a dead one
    db.execute(update(Job).values(started_at=text("now() - interval '2 hours'")))
    db.commit()
    claim = jobs.Claim.of(db.get(Job, job_id, populate_existing=True))
    assert jobs.heartbeat(db, [claim]) == {job_id}
    assert jobs.requeue_stale(db) == jobs.Stale(0, [])
    db.execute(update(Job).values(heartbeat_at=text("now() - interval '3 minutes'")))
    db.commit()
    assert jobs.requeue_stale(db) == jobs.Stale(1, [])
    assert db.get(Job, job_id, populate_existing=True).heartbeat_at is None  # requeued: no heartbeat left
    assert jobs.heartbeat(db, [claim]) == set()  # queued: nothing to touch
    assert jobs.claim(db).id == job_id
    db.execute(update(Job).values(heartbeat_at=None, started_at=text("now() - interval '10 minutes'")))
    db.commit()
    assert jobs.requeue_stale(db) == jobs.Stale(0, [])
    db.execute(update(Job).values(started_at=text("now() - interval '2 hours'")))
    db.commit()
    assert jobs.requeue_stale(db) == jobs.Stale(1, [])


def test_requeue_stale_gives_up_on_a_job_that_keeps_killing_its_worker(db: Session):
    queued, ready = make_run(db, "aaaaaaaa"), make_run(db, "bbbbbbbb")
    ready.status = "ready"
    ready.summary = {"samples": 3}
    db.commit()
    ids = [jobs.enqueue(db, jobs.PARSE, run.id).id for run in (queued, ready)]
    db.commit()
    for attempt in range(1, jobs.LOST_PARSE_ATTEMPTS + 1):
        for _ in ids:
            assert jobs.claim(db) is not None
        db.execute(
            update(Job).values(
                started_at=text("now() - interval '2 hours'"), heartbeat_at=text("now() - interval '1 hour'")
            )
        )
        db.commit()
        stale = jobs.requeue_stale(db)
        if attempt < jobs.LOST_PARSE_ATTEMPTS:  # a parse that killed its worker twice fails at once
            assert stale == jobs.Stale(2, [])
    # the run that never was ready fails, to be announced; the ready one keeps its rows
    assert stale == jobs.Stale(0, [queued.id], [queued.id])
    assert jobs.claim(db) is None
    failed = db.scalars(select(Job).where(Job.id.in_(ids)).execution_options(populate_existing=True)).all()
    assert {(j.status, j.attempts) for j in failed} == {("failed", jobs.LOST_PARSE_ATTEMPTS)}
    assert "worker died" in failed[0].error
    db.refresh(queued)
    db.refresh(ready)
    assert queued.status == "failed" and "worker died while processing this job (2 attempts)" in queued.error
    assert "more memory" in queued.error
    assert ready.status == "ready" and "worker died" in ready.summary["reindex_error"]
    assert ready.summary["samples"] == 3


def test_a_worker_that_lost_its_lease_cannot_touch_the_job_again(db: Session):
    """Worker A's lease runs out, the job is requeued and worker B claims it: A's heartbeat, finish, fail
    and release all change nothing, and B's claim carries on."""
    job_id = jobs.enqueue(db, jobs.GITHUB_EVENT).id
    db.commit()
    a = jobs.Claim.of(jobs.claim(db))
    assert jobs.requeue_stale(db, lease=timedelta(0)).requeued == 1  # A's lease ran out
    assert jobs.finish(db, a) is False  # requeued, nobody holds it: A cannot complete it either
    b = jobs.Claim.of(jobs.claim(db))
    assert (b.id, b.attempts) == (job_id, 2)
    assert jobs.heartbeat(db, [a, b]) == {job_id}
    assert jobs.finish(db, a) is False
    assert jobs.fail(db, a, "late", retry=True) is None
    assert jobs.release(db, a) is False
    job = db.get(Job, job_id, populate_existing=True)
    assert (job.status, job.attempts, job.error) == ("running", 2, None)
    assert jobs.finish(db, b) is True
    assert db.get(Job, job_id, populate_existing=True).status == "done"


def test_a_released_job_claimed_again_is_not_the_old_claim(db: Session):
    """`release` does not count the attempt, so the next claim has the same attempt number: the claim time
    still tells the two apart."""
    job_id = jobs.enqueue(db, jobs.GITHUB_EVENT).id
    db.commit()
    a = jobs.Claim.of(jobs.claim(db))
    assert jobs.release(db, a) is True
    assert db.get(Job, job_id, populate_existing=True).heartbeat_at is None
    b = jobs.Claim.of(jobs.claim(db))
    assert b.attempts == a.attempts and b.started_at != a.started_at
    assert jobs.finish(db, a) is False and jobs.heartbeat(db, [a]) == set()
    assert jobs.finish(db, b) is True


def test_fail_with_retry_clears_the_heartbeat(db: Session):
    job_id = jobs.enqueue(db, jobs.GITHUB_EVENT).id
    db.commit()
    assert jobs.fail(db, jobs.Claim.of(jobs.claim(db)), "later", retry=True) is True
    assert db.get(Job, job_id, populate_existing=True).heartbeat_at is None


def test_an_older_worker_keeps_the_old_timeout(db: Session):
    """A worker of a version without heartbeats claims a job that still has a heartbeat from an earlier
    attempt (an older worker never clears or sets it): the job is judged by when it started, not taken for
    lost at once."""
    job_id = jobs.enqueue(db, jobs.GITHUB_EVENT).id
    db.commit()
    jobs.claim(db)
    # the older worker's claim: status, started_at and attempts, heartbeat_at left from before
    db.execute(
        update(Job).values(
            heartbeat_at=text("now() - interval '1 hour'"), started_at=text("now() - interval '10 minutes'")
        )
    )
    db.commit()
    assert jobs.requeue_stale(db).requeued == 0
    db.execute(update(Job).values(started_at=text("now() - interval '31 minutes'")))
    db.commit()
    assert jobs.requeue_stale(db).requeued == 1
    assert db.get(Job, job_id, populate_existing=True).heartbeat_at is None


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
        assert targets()[:5] == ["run", "sample", "branch", "message", "range"]
        add("range", "1:branch-0:2-4")
        add("message", "1:branch-0:3")
        migrations.downgrade(url, "0013")
        assert targets() == ["run", "sample", "branch", "message"]
        with scratch.connect() as conn:
            left = conn.execute(text("SELECT target_type::text, target_id FROM comments")).all()
        assert [tuple(row) for row in left] == [("message", "1:branch-0:3")]
        migrations.upgrade(url, "0014")
        assert targets()[-1] == "range"
        migrations.upgrade(url)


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


def test_redesign_migrations_round_trip(engine: Engine, pg_url: str):
    """0024 to 0031 (docs/specs 14 to 17): the downgrade to 0023 deletes what is on the new targets, kinds
    and statuses, keeps the rest and takes the tables, columns and enum values away; the upgrade after it
    matches the models again."""
    tables = {
        "project_visits",
        "thread_states",
        "thread_marks",
        "live_streams",
        "live_events",
        "agent_steps",
        "asks",
        "report_docs",
        "pages",
        "study_reveals",
    }
    new_targets = ("study", "claim", "ask", "block")
    old_targets = ["run", "sample", "branch", "message", "range"]
    with scratch_database(engine, pg_url, "cosmos_migration_0031") as scratch:
        url = scratch.url.render_as_string(hide_password=False)

        def enum(name: str) -> list[str]:
            with scratch.connect() as conn:
                return list(conn.execute(text(f"SELECT unnest(enum_range(NULL::{name}))::text")).scalars())

        def found() -> set[str]:
            with scratch.connect() as conn:
                query = text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
                return set(conn.execute(query).scalars()) & tables

        migrations.upgrade(url)
        assert found() == tables
        assert enum("comment_target") == [*old_targets, *new_targets]
        assert enum("mention_status")[-1] == "stopped"
        assert enum("file_kind")[-2:] == ["image", "markdown"]
        with scratch.begin() as conn:

            def one(sql: str, **params: object) -> int:
                return conn.execute(text(sql + " RETURNING id"), params).scalar()

            user = one("INSERT INTO users (login) VALUES ('ada')")
            agent = one(
                "INSERT INTO agents (project_id, handle, display_name, owner_id, runner) "
                "VALUES (1, 'codex-ada', 'Codex', :u, 'bridge')",
                u=user,
            )
            run = one("INSERT INTO runs (slug, project_id) VALUES ('run00001', 1)")
            study = one("INSERT INTO studies (slug, project_id, external_id) VALUES ('st000001', 1, 'x')")
            ask = one(
                "INSERT INTO asks (project_id, user_id, agent_id, context_type, context_id, context_url, "
                "moved_target_type, moved_target_id) VALUES (1, :u, :a, 'block', 'page:1#p-x', '/pages/1', "
                "'block', 'page:1#p-x')",
                u=user,
                a=agent,
            )
            for target in [*old_targets, *new_targets]:
                comment = one(
                    "INSERT INTO comments (project_id, target_type, target_id, body, author_id, study_id, "
                    "ask_id) VALUES (1, :t, 'x', 'text', :u, :s, :ask)",
                    t=target,
                    u=user,
                    s=study if target in ("study", "claim") else None,
                    ask=ask if target == "ask" else None,
                )
                mention = one(
                    "INSERT INTO mentions (project_id, comment_id, agent_id, status) "
                    "VALUES (1, :c, :a, 'stopped')",
                    c=comment,
                    a=agent,
                )
                conn.execute(
                    text(
                        "INSERT INTO agent_steps (mention_id, idx, key, kind, source, label, status) "
                        "VALUES (:m, 1, 'k', 'read', 'cosmos', 'Read', 'done')"
                    ),
                    {"m": mention},
                )
                if target != "range":
                    conn.execute(
                        text(
                            "INSERT INTO tags (project_id, run_id, target_type, target_id, tag, author_id) "
                            "VALUES (1, :r, :t, 'x', 'odd', :u)"
                        ),
                        {"r": run, "t": target, "u": user},
                    )
                for table, extra in (("thread_states", "status"), ("thread_marks", "action")):
                    conn.execute(
                        text(
                            f"INSERT INTO {table} (project_id, target_type, target_id, {extra}) "
                            "VALUES (1, :t, 'x', 'resolved')"
                        ),
                        {"t": target},
                    )
            page = one(
                "INSERT INTO pages (project_id, study_id, title, body, author_agent_id) "
                "VALUES (1, :s, 'Notes', 'Body', :a)",
                s=study,
                a=agent,
            )
            for key, run_id, page_id in (("run:run00001:a.md", run, None), ("page:1", None, page)):
                conn.execute(
                    text(
                        "INSERT INTO report_docs (doc_key, project_id, run_id, page_id, source_sha256, "
                        "study_version, data) VALUES (:k, 1, :r, :p, 'sha', 'none', '{}')"
                    ),
                    {"k": key, "r": run_id, "p": page_id},
                )
            conn.execute(
                text(
                    "INSERT INTO blobs (sha256, size, image_type, image_width, image_height) "
                    "VALUES ('b1', 1, 'png', 2, 3), ('b2', 1, NULL, NULL, NULL)"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO run_files (run_id, path, sha256, kind) "
                    "VALUES (:r, 'fig.png', 'b1', 'image'), (:r, 'a.eval', 'b2', 'eval')"
                ),
                {"r": run},
            )
            conn.execute(
                text("INSERT INTO study_reveals (study_id, user_id, via) VALUES (:s, :u, 'chose')"),
                {"s": study, "u": user},
            )
            conn.execute(
                text("INSERT INTO project_visits (user_id, project_id, seen_at) VALUES (:u, 1, now())"),
                {"u": user},
            )
            stream = one("INSERT INTO live_streams (kind, key, project_id) VALUES ('agent', 'm1', 1)")
            conn.execute(
                text("INSERT INTO live_events (stream_id, seq, data) VALUES (:s, 1, '{}')"), {"s": stream}
            )

        migrations.downgrade(url, "0023")
        assert found() == set()
        assert enum("comment_target") == old_targets
        assert enum("mention_status")[-1] == "expired"
        assert enum("file_kind")[-1] == "other"
        with scratch.connect() as conn:
            comments = conn.execute(text("SELECT target_type::text FROM comments ORDER BY id")).scalars()
            assert list(comments) == old_targets
            tagged = conn.execute(text("SELECT target_type::text FROM tags ORDER BY id")).scalars()
            assert list(tagged) == ["run", "sample", "branch", "message"]
            statuses = conn.execute(text("SELECT DISTINCT status::text FROM mentions")).scalars()
            assert list(statuses) == ["failed"]
            files = conn.execute(text("SELECT path FROM run_files")).scalars()
            assert list(files) == ["a.eval"]
            types = conn.execute(
                text(
                    "SELECT typname FROM pg_type WHERE typname IN ('thread_status', 'thread_mark', "
                    "'agent_step_kind', 'agent_step_source', 'agent_step_status', 'ask_context') "
                    "OR typname LIKE '%\\_old'"
                )
            ).scalars()
            assert list(types) == []

        migrations.upgrade(url)
        assert found() == tables
        assert enum("comment_target") == [*old_targets, *new_targets]
        with scratch.connect() as conn:
            assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []


def test_upgrade_reports_the_migrations_it_applied(engine: Engine, pg_url: str):
    name = "cosmos_migration_count"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    try:
        first = migrations.upgrade(url, "0032")
        assert len(first) == 32 and first[0] == "0001" and first[-1] == "0032"
        rest = migrations.upgrade(url)
        assert rest[0] == "0033" and rest[-1] == migrations.current_revision(url)
        assert migrations.upgrade(url) == []
    finally:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)"))
