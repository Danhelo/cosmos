"""Project visits (docs/specs/14 §4.2): the rule `cosmos.visits.record` applies, and `POST
/api/projects/{slug}/visit`, which records them for session callers only."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from cosmos import visits
from cosmos.models import Project, ProjectVisit, User

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)


def row(db: Session) -> ProjectVisit | None:
    db.expire_all()
    return db.scalar(select(ProjectVisit))


def count(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(ProjectVisit)) or 0


def test_a_first_visit_has_no_since(db, make_user):
    user = make_user("vera", role="viewer")
    visits.record(db, user.id, 1, T0)
    assert (row(db).seen_at, row(db).since) == (T0, None)
    assert visits.since_at(None, T0) is None


@pytest.mark.parametrize(
    ("gap", "seen_at", "since"),
    [
        (timedelta(seconds=59), T0, None),  # too soon: no write
        (timedelta(seconds=60), T0 + timedelta(seconds=60), None),
        (timedelta(minutes=30), T0 + timedelta(minutes=30), None),  # a tab left open keeps its since
        (timedelta(minutes=30, seconds=1), T0 + timedelta(minutes=30, seconds=1), T0),
    ],
)
def test_the_rule(db, make_user, gap, seen_at, since):
    user = make_user("vera", role="viewer")
    visits.record(db, user.id, 1, T0)
    visits.record(db, user.id, 1, T0 + gap)
    assert (row(db).seen_at, row(db).since) == (seen_at, since)


def test_since_stays_while_the_tab_stays_open(db, make_user):
    user = make_user("vera", role="viewer")
    visits.record(db, user.id, 1, T0)
    visits.record(db, user.id, 1, T0 + timedelta(hours=2))
    for minutes in (5, 10, 15):
        visits.record(db, user.id, 1, T0 + timedelta(hours=2, minutes=minutes))
    assert (row(db).seen_at, row(db).since) == (T0 + timedelta(hours=2, minutes=15), T0)
    assert visits.since_at(row(db), T0 + timedelta(hours=2, minutes=20)) == T0
    assert visits.since_at(row(db), T0 + timedelta(hours=3)) == T0 + timedelta(hours=2, minutes=15)


def test_the_endpoint_records_for_sessions(viewer_client, db):
    assert viewer_client.post("/api/projects/default/visit").status_code == 204
    visit = row(db)
    assert visit is not None and visit.since is None
    assert db.get(User, visit.user_id).login == "vera" and visit.project_id == 1


def test_a_token_caller_writes_nothing(db, make_user, make_token, bearer, client):
    user = make_user("tom", role="viewer")
    for token in (make_token(user), make_token(user, project="default")):
        response = client.post("/api/projects/default/visit", headers=bearer(token))
        assert response.status_code == 204
    assert count(db) == 0


def test_who_may_visit(new_client, db, make_project):
    make_project("other")
    outsider = new_client("otto", role="viewer", project="other")
    assert outsider.post("/api/projects/default/visit").status_code == 404
    assert new_client().post("/api/projects/default/visit").status_code == 401
    assert count(db) == 0


def test_a_soft_deleted_project_is_404(new_client, db, make_project):
    project = make_project("gone")
    client = new_client("gil", role="viewer", project="gone")
    assert client.post("/api/projects/gone/visit").status_code == 204
    project.deleted_at = T0
    db.commit()
    for method, path in (
        ("POST", "visit"),
        ("GET", "home"),
        ("GET", "shell"),
        ("GET", "find?q=ab"),
    ):
        assert client.request(method, f"/api/projects/gone/{path}").status_code == 404, path


def test_rows_go_with_their_user_and_project(db, make_user, make_project):
    vera, otto = make_user("vera", role="viewer"), make_user("otto", role="viewer")
    other = make_project("other")
    for user in (vera, otto):
        for project_id in (1, other.id):
            visits.record(db, user.id, project_id, T0)
    assert count(db) == 4
    db.execute(delete(User).where(User.id == vera.id))
    db.commit()
    assert count(db) == 2
    db.execute(delete(Project).where(Project.id == other.id))
    db.commit()
    assert [(v.user_id, v.project_id) for v in db.scalars(select(ProjectVisit))] == [(otto.id, 1)]
