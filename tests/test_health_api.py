"""Run health through the API and the worker: health fields and filters, the comparison endpoint, the
project's health rules and the recompute they queue, the check run summary, `cosmos health`, project
isolation and the 0009 migration (docs/SPEC.md "v2: Run health")."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from test_health import add_run, edited, tripled
from typer.testing import CliRunner

from cosmos import cli, jobs, migrations
from cosmos.config import Settings
from cosmos.health import check_summary, refresh_run_health
from cosmos.ingest.parse import parse_run_dir
from cosmos.models import Job, Project, Run, Sample
from cosmos.worker import recompute_health, run_worker

FIXTURES = Path(__file__).parent / "fixtures"
ROLLBACK = FIXTURES / "rollback"
SWARM_LOG = next((FIXTURES / "swarm").glob("*.eval"))


@dataclass
class World:
    vera: TestClient  # viewer
    uli: TestClient  # uploader
    adam: TestClient  # project admin
    ada: TestClient  # site admin
    base: str
    head: str
    swarm: str


@pytest.fixture
def world(new_client, upload_run, settings: Settings) -> World:
    vera, uli = new_client("vera", "viewer"), new_client("uli", "uploader")
    adam, ada = new_client("adam", "admin", "default"), new_client("ada", "admin")
    base = upload_run(uli, ROLLBACK, {"sha": "a" * 40, "branch": "main", "name": "release"})
    head = upload_run(uli, ROLLBACK, {"sha": "b" * 40, "branch": "feature/x", "name": "release", "pr": 3})
    swarm = upload_run(uli, SWARM_LOG, {"sha": "c" * 40, "branch": "main"})
    assert run_worker(settings, once=True) == 3
    return World(vera, uli, adam, ada, base, head, swarm)


def get(client: TestClient, path: str, expect: int = 200, **params):
    response = client.get(path, params=params)
    assert response.status_code == expect, response.text
    return response.json()


def run_row(db: Session, slug: str) -> Run:
    db.expire_all()
    return db.scalar(select(Run).where(Run.slug == slug))


# --- health fields and filters --------------------------------------------------------------


def test_runs_carry_health_and_filter_by_it(world: World):
    runs = {r["slug"]: r for r in get(world.vera, "/api/runs")["items"]}
    assert runs[world.base]["health"] == {"level": "notice", "samples": {"clean": 2, "notice": 1, "dirty": 0}}
    assert runs[world.swarm]["health"] == {"level": "dirty", "samples": {"clean": 1, "notice": 0, "dirty": 1}}
    by_level = {
        level: {r["slug"] for r in get(world.vera, "/api/runs", health=level)["items"]}
        for level in ("clean", "notice", "dirty")
    }
    assert by_level == {"clean": set(), "notice": {world.base, world.head}, "dirty": {world.swarm}}
    assert "query.health" in get(world.vera, "/api/runs", health="filthy", expect=422)["detail"]

    detail = get(world.vera, f"/api/runs/{world.swarm}")
    assert detail["health"] == {
        "level": "dirty",
        "samples": {"clean": 1, "notice": 0, "dirty": 1},
        "flags": {"adapter:inspect_swarm:total_incomplete": 1, "limit": 1},
        "severity": {"adapter:inspect_swarm:total_incomplete": "notice", "limit": "dirty"},
        "warnings": 0,
    }
    slow = next(s for s in detail["samples"] if s["sample_id"] == "slow")
    assert slow["health"] == {
        "level": "dirty",
        "flags": {"adapter:inspect_swarm:total_incomplete": 1, "limit": 1},
    }


def test_run_samples_endpoint_filters_by_health(world: World):
    every = get(world.vera, f"/api/runs/{world.swarm}/samples")
    assert every["total"] == 2 and [s["sample_id"] for s in every["items"]] == ["answer", "slow"]
    dirty = get(world.vera, f"/api/runs/{world.swarm}/samples", health="dirty")
    assert dirty["total"] == 1 and dirty["items"][0]["sample_id"] == "slow"
    assert dirty["items"][0]["run_slug"] == world.swarm and dirty["items"][0]["branches"] == 1
    assert get(world.vera, f"/api/runs/{world.swarm}/samples", health="clean")["total"] == 1
    notice = get(world.vera, f"/api/runs/{world.base}/samples", health="notice", condition="l1")
    assert [s["condition"] for s in notice["items"]] == ["l1"]
    assert get(world.vera, f"/api/runs/{world.base}/samples", scenario="nope")["total"] == 0
    paged = get(world.vera, f"/api/runs/{world.base}/samples", limit=1, offset=2)
    assert paged["total"] == 3 and [s["condition"] for s in paged["items"]] == ["plain"]
    get(world.vera, "/api/runs/nosuchrun/samples", expect=404)


def test_sample_detail_has_its_flags(world: World):
    l1 = get(world.vera, f"/api/runs/{world.base}/samples", condition="l1")["items"][0]
    detail = get(world.vera, f"/api/samples/{l1['id']}")
    assert detail["health"]["level"] == "notice"
    assert detail["health"]["severity"] == {"off_seat": "notice", "rejected_ops": "notice"}


def test_old_runs_get_health_when_opened(world: World, db: Session):
    run = run_row(db, world.base)
    db.execute(update(Run).where(Run.id == run.id).values(health={}))
    db.execute(update(Sample).where(Sample.run_id == run.id).values(health={}))
    db.commit()
    assert next(r for r in get(world.vera, "/api/runs")["items"] if r["slug"] == world.base)["health"] is None
    assert get(world.vera, f"/api/runs/{world.base}")["health"]["level"] == "notice"
    assert run_row(db, world.base).health["level"] == "notice"


# --- comparison -----------------------------------------------------------------------------


def test_compare_with_the_auto_baseline(world: World):
    result = get(world.vera, f"/api/runs/{world.head}/compare")
    assert result["auto"] is True and result["head"]["slug"] == world.head
    assert result["base"]["slug"] == world.base and result["base"]["health"]["level"] == "notice"
    assert [(r["scenario"], r["condition"]) for r in result["rows"]] == [
        ("release_team", "l0"),
        ("release_team", "l1"),
        ("release_team", "plain"),
    ]
    l1 = {c["metric"]: c for c in result["rows"][1]["cells"]}
    assert l1["samples"] == {
        "metric": "samples",
        "base": 1,
        "head": 1,
        "delta": 0,
        "n": {"base": 1, "head": 1},
    }
    assert l1["interventions.rejected"]["head"] == 1 and l1["interventions.off_seat"]["head"] == 2
    assert l1["metric.orbit_audit.branches"]["head"] == 2
    assert result["regressions"] == [] and result["conclusion"] == "pass"
    # the baseline itself has none: nothing earlier on main shares a cell (the swarm run came later)
    alone = get(world.vera, f"/api/runs/{world.base}/compare", base="auto")
    assert alone["base"] is None and alone["conclusion"] == "pass"
    assert alone["rows"][0]["cells"][0]["base"] is None


def test_compare_with_an_explicit_base(world: World):
    result = get(world.vera, f"/api/runs/{world.head}/compare", base=world.swarm)
    assert result["auto"] is False and result["base"]["slug"] == world.swarm
    cells = {(r["scenario"], r["condition"]) for r in result["rows"]}
    assert ("swarm_quiz", "swarm") in cells and ("release_team", "l1") in cells
    assert result["regressions"] == []
    assert get(world.vera, f"/api/runs/{world.head}/compare", base=world.head, expect=422)
    get(world.vera, f"/api/runs/{world.head}/compare", base="nosuchrun", expect=404)
    get(world.vera, "/api/runs/nosuchrun/compare", expect=404)


def test_compare_needs_ready_runs(world: World, db: Session):
    db.execute(update(Run).where(Run.slug == world.base).values(status="parsing"))
    db.commit()
    assert "only ready runs" in get(world.vera, f"/api/runs/{world.base}/compare", expect=409)["detail"]
    assert (
        "only ready runs"
        in get(world.vera, f"/api/runs/{world.head}/compare", base=world.base, expect=409)["detail"]
    )
    # a run that is not ready is never an auto baseline
    assert get(world.vera, f"/api/runs/{world.head}/compare")["base"] is None


def test_compare_stays_in_the_project(
    world: World, db: Session, make_project, new_client, upload_run, settings
):
    other = make_project("other")
    outsider = new_client("otto", "uploader", "other")
    theirs = upload_run(outsider, ROLLBACK, {"sha": "d" * 40, "branch": "main", "name": "release"})
    assert run_worker(settings, once=True) == 1
    assert run_row(db, theirs).project_id == other.id
    # a newer run on main with the same name in another project is never the baseline
    assert get(world.vera, f"/api/runs/{world.head}/compare")["base"]["slug"] == world.base
    get(world.vera, f"/api/runs/{theirs}/compare", expect=404)
    get(world.vera, f"/api/runs/{world.head}/compare", base=theirs, expect=404)
    detail = get(world.ada, f"/api/runs/{world.head}/compare", base=theirs, expect=422)["detail"]
    assert detail == "the baseline must be a run of the same project"
    get(outsider, f"/api/runs/{world.head}/compare", expect=404)
    get(outsider, f"/api/runs/{world.head}/samples", expect=404)
    get(outsider, "/api/projects/default/health-rules", expect=404)


# --- rules ----------------------------------------------------------------------------------


def test_health_rules_read_and_write(world: World):
    rules = get(world.vera, "/api/projects/default/health-rules")
    assert rules["flags"]["error"] == "dirty" and rules["flags"]["rejected_ops"] == "notice"
    assert rules["overrides"] == {} and rules["custom_regressions"] is False
    assert [r["metric"] for r in rules["regressions"]] == [
        "dirty_rate",
        "interventions.off_seat",
        "score.*",
        "score.*",
    ]

    body = {"flags": {"rejected_ops": "ignore", "off_seat": "ignore"}}
    assert world.uli.put("/api/projects/default/health-rules", json=body).status_code == 403
    bad = world.adam.put("/api/projects/default/health-rules", json={"flags": {"rejectedops": "ignore"}})
    assert bad.status_code == 422 and "unknown flag 'rejectedops'" in bad.json()["detail"]
    bad = world.adam.put(
        "/api/projects/default/health-rules",
        json={"regressions": [{"metric": "dirty_rate", "direction": "up", "threshold": -1, "level": "fail"}]},
    )
    assert bad.status_code == 422 and "threshold" in bad.json()["detail"]

    saved = world.adam.put("/api/projects/default/health-rules", json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["overrides"] == {"off_seat": "ignore", "rejected_ops": "ignore"}
    assert saved.json()["recomputing"] == 3
    assert get(world.vera, "/api/projects/default")["settings"]["health"] == {
        "flags": {"off_seat": "ignore", "rejected_ops": "ignore"},
        "regressions": None,
    }


def test_health_is_recomputed_after_a_rules_change(world: World, db: Session, settings: Settings):
    body = {"flags": {"rejected_ops": "ignore", "off_seat": "ignore", "limit": "notice"}}
    assert world.adam.put("/api/projects/default/health-rules", json=body).status_code == 200
    queued = db.scalars(select(Job.run_id).where(Job.kind == jobs.HEALTH, Job.status == "queued")).all()
    assert len(queued) == 3
    assert run_row(db, world.base).health["level"] == "notice"  # until the worker runs the jobs
    assert run_worker(settings, once=True) == 3

    base = run_row(db, world.base)
    assert base.health["level"] == "clean" and base.health["ignored"] == {"off_seat": 1, "rejected_ops": 1}
    swarm = get(world.vera, f"/api/runs/{world.swarm}")
    assert swarm["health"]["level"] == "notice" and swarm["health"]["severity"]["limit"] == "notice"
    assert {r["slug"] for r in get(world.vera, "/api/runs", health="clean")["items"]} == {
        world.base,
        world.head,
    }

    # the project settings endpoint queues the same recompute when it changes the rules
    patched = world.adam.patch("/api/projects/default", json={"settings": {"health": None}})
    assert patched.status_code == 200 and patched.json()["settings"]["health"] is None
    assert run_worker(settings, once=True) == 3
    assert run_row(db, world.base).health["level"] == "notice"
    same = world.adam.patch("/api/projects/default", json={"settings": {"default_branch": "main"}})
    assert same.status_code == 200
    assert db.scalar(select(func.count()).select_from(Job).where(Job.status == "queued")) == 0


def test_regression_rules_apply_to_the_comparison(world: World, settings: Settings):
    rules = {"regressions": [{"metric": "samples", "direction": "down", "threshold": 0, "level": "fail"}]}
    assert world.adam.put("/api/projects/default/health-rules", json=rules).status_code == 200
    run_worker(settings, once=True)
    result = get(world.vera, f"/api/runs/{world.swarm}/compare", base=world.head)
    regressions = {(r["scenario"], r["condition"], r["metric"]) for r in result["regressions"]}
    assert regressions == set()  # no shared cell: nothing to regress
    result = get(world.vera, f"/api/runs/{world.head}/compare")
    assert result["regressions"] == [] and result["conclusion"] == "pass"


# --- check runs ------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def inspect_runs():
    data = tripled(parse_run_dir(FIXTURES / "inspect"))
    return data, edited(data, error=lambda s: "RuntimeError: boom" if s.epoch == 1 else None)


def test_check_summary_of_a_clean_run_without_a_baseline(db: Session, inspect_runs, settings: Settings):
    data, _ = inspect_runs
    run = add_run(db, data, "chkclean", name="nightly", branch="feature")
    summary = check_summary(db, run, settings=settings)
    assert summary["title"] == "24 samples · clean" and summary["conclusion"] == "success"
    text = summary["summary_markdown"]
    assert "**24 samples**: 24 clean, 0 notice, 0 dirty" in text
    assert "| arithmetic | alpha | 6 | 6 | 0 | 0 |" in text
    assert "No health flags." in text and "No baseline" in text
    assert f"[Open the run in cosmos]({settings.run_url(run.slug)})" in text
    assert "](" not in check_summary(db, run)["summary_markdown"]  # no settings: no links


def test_check_summary_with_a_failing_regression(db: Session, inspect_runs, settings: Settings):
    data, broken = inspect_runs
    base = add_run(db, data, "chkbase1", name="nightly", age=timedelta(days=2))
    head = add_run(db, broken, "chkhead1", name="nightly", branch="feature", age=timedelta(days=1))
    summary = check_summary(db, head, settings=settings)
    assert summary["title"] == "4 regressions vs main" and summary["conclusion"] == "failure"
    text = summary["summary_markdown"]
    assert "| `error` | dirty | 8 |" in text
    assert f"Compared with run `{base.slug}` (main @ `{base.commit.short_sha}`): **fail**." in text
    assert "| fail | arithmetic | alpha | `dirty_rate` | 0 | 0.333 | +0.333 | 6 → 6 |" in text
    assert f"({settings.run_url(head.slug)}/compare?base={base.slug})" in text


def test_check_summary_notices_are_neutral(db: Session, inspect_runs):
    _, broken = inspect_runs
    run = add_run(db, broken, "chkdirty", name="other", branch="feature")
    summary = check_summary(db, run)
    assert summary["title"] == "24 samples · 8 dirty" and summary["conclusion"] == "neutral"
    db.get(Project, 1).settings = {"health": {"flags": {"error": "notice"}}}
    db.commit()
    refresh_run_health(db, run)
    db.commit()
    assert check_summary(db, run)["title"] == "24 samples · 8 notice"


def test_check_summary_of_failed_and_pending_runs(db: Session):
    failed = Run(
        slug="chkfail1", project_id=1, status="failed", error="none of the 2 log file(s) could be parsed:\nx"
    )
    pending = Run(slug="chkpend1", project_id=1, status="parsing")
    db.add_all([failed, pending])
    db.commit()
    assert check_summary(db, failed) == {
        "title": "parse failed",
        "summary_markdown": "cosmos could not parse this run: none of the 2 log file(s) could be parsed:",
        "conclusion": "failure",
    }
    assert check_summary(db, pending) == {
        "title": "run parsing",
        "summary_markdown": "The run is still parsing.",
        "conclusion": "neutral",
    }


# --- recompute without re-parsing -----------------------------------------------------------


def test_cosmos_health_recomputes_without_reparsing(
    world: World, db: Session, settings: Settings, monkeypatch
):
    db.execute(update(Run).values(health={}))
    db.execute(update(Sample).values(health={}))
    db.commit()
    assert recompute_health(settings, slug=world.swarm) == 1
    assert run_row(db, world.swarm).health["level"] == "dirty"
    assert run_row(db, world.base).health == {}

    monkeypatch.setattr(cli, "_settings", lambda: settings)
    runner = CliRunner()
    result = runner.invoke(cli.app, ["health", "--all"])
    assert result.exit_code == 0 and "recomputed the health of 3 run(s)" in result.output, result.output
    assert run_row(db, world.base).health["level"] == "notice"
    result = runner.invoke(cli.app, ["health", "--project", "default"])
    assert result.exit_code == 0 and "3 run(s)" in result.output
    result = runner.invoke(cli.app, ["health"])
    assert result.exit_code == 1 and "--all" in result.output
    for args in (["health", "--run", "missing1"], ["health", "--project", "nope"]):
        result = runner.invoke(cli.app, args)
        assert result.exit_code == 1 and "not found" in result.output


# --- migration ------------------------------------------------------------------------------


def test_health_migration_round_trip(engine: Engine, pg_url: str):
    """0009 adds the health columns and the comparison cache, and its downgrade takes them away."""
    name = "cosmos_migration_0009"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)

    def state() -> tuple[bool, bool, bool]:
        with scratch.connect() as conn:
            columns = set(
                conn.execute(
                    text(
                        "SELECT table_name || '.' || column_name FROM information_schema.columns "
                        "WHERE column_name = 'health'"
                    )
                ).scalars()
            )
            table = conn.execute(text("SELECT to_regclass('run_comparisons')")).scalar()
            index = conn.execute(text("SELECT to_regclass('ix_samples_run_id_health_level')")).scalar()
        return columns == {"runs.health", "samples.health"}, table is not None, index is not None

    try:
        migrations.upgrade(url)
        assert state() == (True, True, True)
        migrations.downgrade(url, "0006")
        assert state() == (False, False, False)
        migrations.upgrade(url)
        assert state() == (True, True, True)
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
