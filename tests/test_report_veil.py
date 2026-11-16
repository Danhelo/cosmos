"""The veil on report reads (spec 16 §4.3, spec 17 §4.1): for a member reviewing the study blind, the write-up
answers 409, a report view of any of its audit runs' files is `{kind, study, veiled: true}`, `?raw=1` answers
409, and shelf items carry kind, title, label and author only. Experiment runs and their pages are not veiled,
a share link never is, and everything is whole after the reveal (and for a member who never started blind
review: test_study_blind.py).

Fixture: tests/fixtures/l2-audit through `test_claims.load_study`, read by vera (a viewer).
"""

from __future__ import annotations

import conftest
import pytest
from sqlalchemy import select
from test_claims import load_study, reveal
from test_studies import copy_audit, parse_all

from cosmos import filetypes
from cosmos.models import Page, Run, Study

VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
WRITEUP = "writeup.md"
FIGURE = "figures/V1-vs-C0-probe.png"
HIDDEN = ("file_url", "size", "counts", "figure", "image", "scripts", "threads")


@pytest.fixture(autouse=True)
def every_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)


@pytest.fixture
def study(uploader_client, upload_run, engine, settings, tmp_path, db) -> dict[str, str]:
    """The study, an earlier audit run and the current one (the fixture's audit uploaded twice), exp-1, and
    a page on the study and one on exp-1."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    earlier = uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]
    exp2 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-2"))
    upload_run(uploader_client, copy_audit(tmp_path / "again", {"exp-2": exp2}))
    parse_all(engine, settings)
    current = uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]
    assert current != earlier
    row = db.scalar(select(Study).where(Study.slug == slug))
    exp1 = db.scalar(select(Run).where(Run.study_experiment == "exp-1"))
    db.add_all(
        [
            Page(project_id=row.project_id, study_id=row.id, title="Study notes", body="# Notes\n\ncall 4"),
            Page(project_id=row.project_id, run_id=exp1.id, title="Run notes", body="# Run\n\ntext"),
        ]
    )
    db.commit()
    return {"slug": slug, "earlier": earlier, "current": current, "exp1": exp1.slug}


def get(client, url: str, status: int = 200, **params):
    response = client.get(url, params=params)
    assert response.status_code == status, (url, response.status_code, response.text[:300])
    return response.json() if "json" in response.headers.get("content-type", "") else response


def test_a_member_who_has_not_seen_the_study(viewer_client, study):
    slug, current, earlier = study["slug"], study["current"], study["earlier"]
    conftest.start_blind(viewer_client, slug)
    assert get(viewer_client, f"/api/studies/{slug}/writeup", 409) == VEILED
    for run in (current, earlier):
        for path, kind in ((WRITEUP, "markdown"), (FIGURE, "image"), ("report.html", "html")):
            view = get(viewer_client, f"/api/runs/{run}/reports/{path}")
            assert set(view) == {"kind", "study", "veiled"} and view["veiled"] is True, (run, path)
            assert view["kind"] == kind and view["study"]["slug"] == slug and view["study"]["seen"] is False
            assert get(viewer_client, f"/api/runs/{run}/reports/{path}", 409, raw=1) == VEILED

    shelf = get(viewer_client, f"/api/studies/{slug}/reports")
    assert [(i["kind"], i["title"], i["label"], i["veiled"]) for i in shelf["items"]] == [
        ("writeup", "Write-up", "by the auditor · text", True),
        ("image", "V1-vs-C0-probe.png", "by the auditor · image", True),
        ("image", "dave-posts.png", "by the auditor · image", True),
        ("html", "report.html", "uploaded · page", True),
        ("page", "Study notes", "someone · page", True),
    ]
    assert all(i[name] is None for i in shelf["items"] for name in HIDDEN)
    assert all(i["author"] is not None for i in shelf["items"])
    assert get(viewer_client, f"/api/runs/{earlier}/reports")["items"][0]["veiled"] is True

    exp1 = get(viewer_client, f"/api/runs/{study['exp1']}/reports")
    assert [(i["title"], i["veiled"]) for i in exp1["items"]] == [
        ("report.html", False),
        ("Run notes", False),
    ]
    assert get(viewer_client, f"/api/runs/{study['exp1']}/reports/report.html")["veiled"] is False


def test_whole_after_the_reveal(viewer_client, study):
    slug, earlier = study["slug"], study["earlier"]
    reveal(viewer_client, slug)
    assert get(viewer_client, f"/api/studies/{slug}/writeup")["summary"]["figures"] == {
        "twins": 1,
        "differ": 1,
    }
    view = get(viewer_client, f"/api/runs/{earlier}/reports/{WRITEUP}")
    assert view["veiled"] is False and view["study"]["seen"] is True and view["study"]["url"] is None
    assert view["doc"]["key"] == f"run:{earlier}:{WRITEUP}"  # an earlier audit run's file keeps its own key
    shelf = get(viewer_client, f"/api/studies/{slug}/reports")
    assert not any(i["veiled"] for i in shelf["items"])
    assert shelf["items"][0]["label"] == "by the auditor · 2 figures"
    assert shelf["items"][4]["counts"] is not None


def test_a_share_link_is_never_veiled(uploader_client, admin_client, client, study):
    admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    made = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": study["exp1"], "include_files": True}
    )
    assert made.status_code == 201, made.text
    shared = f"/api/shared/{made.json()['token']}"
    slug, current = study["slug"], study["current"]
    assert get(client, f"{shared}/studies/{slug}/writeup")["key"] == f"study:{slug}:{WRITEUP}"
    view = get(client, f"{shared}/runs/{current}/reports/{FIGURE}")
    assert view["veiled"] is False and view["twin"]["drawable"]
    assert not any(i["veiled"] for i in get(client, f"{shared}/studies/{slug}/reports")["items"])
    # the share link reaches the current audit run only
    assert get(client, f"{shared}/runs/{study['earlier']}/reports/{WRITEUP}", 404)
