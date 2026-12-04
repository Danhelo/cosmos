"""The sidebar's data (docs/specs/14 §4.2): `GET /api/projects/{slug}/shell`, its counts, the project's agents
and the pinned runs."""

from __future__ import annotations

from datetime import timedelta

from test_home import T0, add_run, add_study, user_of

from cosmos.models import Agent, Intervention, Sample


def shell(client, slug: str = "default") -> dict:
    response = client.get(f"/api/projects/{slug}/shell")
    assert response.status_code == 200, response.text
    return response.json()


def test_an_empty_project(viewer_client):
    assert shell(viewer_client) == {
        "counts": {"studies": 0, "runs": 0, "agents": 0, "interventions": 0},
        "agents": [],
        "pinned": [],
        "pinned_total": 0,
    }


def test_counts_leave_out_disabled_agents_and_deleted_runs(viewer_client, db, make_project):
    owner = user_of(db, "vera")
    other = make_project("other")
    for handle, name, disabled, project_id in (
        ("zed", "Vera", None, 1),
        ("abe", "Vera", None, 1),
        ("cal", "Anna", None, 1),
        ("off", "Off", T0, 1),
        ("far", "Far", None, other.id),
    ):
        db.add(
            Agent(
                project_id=project_id,
                handle=handle,
                display_name=name,
                owner_id=owner.id,
                runner="external",
                disabled_at=disabled,
                avatar_url="https://example.test/a.png" if handle == "cal" else None,
            )
        )
    db.commit()
    add_run(db)
    add_run(db, status="parsing")
    add_run(db, deleted_at=T0)
    add_run(db, project_id=other.id)
    add_study(db)
    add_study(db, project_id=other.id)
    body = shell(viewer_client)
    assert body["counts"] == {"studies": 1, "runs": 2, "agents": 3, "interventions": 0}
    assert body["agents"] == [
        {
            "handle": "cal",
            "display_name": "Anna",
            "avatar_url": "https://example.test/a.png",
            "activity": "away",
        },
        {"handle": "abe", "display_name": "Vera", "avatar_url": None, "activity": "away"},
        {"handle": "zed", "display_name": "Vera", "avatar_url": None, "activity": "away"},
    ]


def test_pinned_runs_newest_first_capped_at_five(viewer_client, db):
    runs = [
        add_run(db, at=T0 + timedelta(minutes=i), pinned=True, health={"level": "dirty"}) for i in range(6)
    ]
    runs[5].status = "parsing"
    db.commit()
    add_run(db, at=T0 + timedelta(hours=1), pinned=True, deleted_at=T0)
    add_run(db, at=T0 + timedelta(hours=2))
    body = shell(viewer_client)
    assert body["pinned_total"] == 6
    assert [p["slug"] for p in body["pinned"]] == [r.slug for r in runs[5:0:-1]]
    assert body["pinned"][0] == {
        "slug": runs[5].slug,
        "name": runs[5].name,
        "status": "parsing",
        "level": None,
    }
    assert body["pinned"][1]["level"] == "dirty"


def test_only_members_read_the_shell(new_client, make_project):
    make_project("other")
    outsider = new_client("otto", role="viewer", project="other")
    assert outsider.get("/api/projects/default/shell").status_code == 404
    assert outsider.get("/api/projects/other/shell").status_code == 200
    assert new_client().get("/api/projects/default/shell").status_code == 401


def test_interventions_count_those_of_live_runs_only(viewer_client, db, make_project):
    """The Interventions place hides in a project without any: a plain Inspect project records none."""
    other = make_project("other")
    for run in (add_run(db), add_run(db, deleted_at=T0), add_run(db, project_id=other.id)):
        sample = Sample(run_id=run.id, scenario="s", condition="c", epoch=1, sample_id="1", task="t")
        db.add(sample)
        db.flush()
        db.add(
            Intervention(sample_fk=sample.id, branch_key="branch-0", sequence=1, op="halt", outcome="applied")
        )
    db.commit()
    assert shell(viewer_client)["counts"]["interventions"] == 1
