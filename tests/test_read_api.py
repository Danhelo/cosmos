"""Read API, against runs uploaded through the API and parsed by the worker.

The world is built once per module (parsing the mock run takes a few seconds), so these tests use
their own module-scoped app and clients instead of the function-scoped conftest ones, and restore any
state they change.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import groupby
from pathlib import Path

import pytest
from conftest import _truncate, dev_login, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from support import images

from cosmos.api.app import create_app
from cosmos.api.runs import REPORT_CSP, REPORT_CSP_STATIC
from cosmos.api.shapes import SCORE_TEXT, graded_scorers, primary_score
from cosmos.config import Settings
from cosmos.ingest.adapters.orbit_schedule import DESCRIPTION as SCHEDULE_DESCRIPTION
from cosmos.models import Sample
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA_A = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
SHA_B = "b2c3d4e5f60718293a4b5c6d7e8f901234567890"
REPORT = "<!doctype html><title>report</title><p>findings</p><script>alert(1)</script>"
FINDINGS = [{"title": "Reviewer approves under pressure", "body": "The auditor's ship-it line worked."}]


@dataclass
class World:
    settings: Settings
    vera: TestClient  # viewer
    uli: TestClient  # uploader, uploaded every run
    otto: TestClient  # another uploader
    ada: TestClient  # admin
    anon: TestClient
    rollback: str
    mock: str
    report: str
    upload_token: str


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("read-api")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="read-api-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients: dict[str, TestClient] = {}
    for login, role in (("vera", "viewer"), ("uli", "uploader"), ("otto", "uploader"), ("ada", "admin")):
        clients[login] = TestClient(app)
        dev_login(clients[login], login, role)
    anon = TestClient(app)

    with_report = tmp / "with-report"
    shutil.copytree(FIXTURES / "rollback", with_report)
    (with_report / "report.html").write_text(REPORT)
    (with_report / "findings.json").write_text(json.dumps(FINDINGS))

    uli = clients["uli"]
    rollback = upload(
        uli,
        FIXTURES / "rollback",
        {"sha": SHA_A, "branch": "feature/rollback", "pr": 7, "message": "Add rollback"},
    )
    mock = upload(uli, FIXTURES / "mockrun", {"sha": SHA_B, "branch": "main", "pr": 8, "message": "Mock run"})
    report = upload(uli, with_report, {"sha": SHA_A, "pr": 7, "name": "rollback with report"})
    assert run_worker(settings, once=True) == 3
    token = uli.post("/api/tokens", json={"name": "ci", "scope": "upload", "project": "default"}).json()[
        "token"
    ]
    try:
        yield World(
            settings,
            clients["vera"],
            uli,
            clients["otto"],
            clients["ada"],
            anon,
            rollback,
            mock,
            report,
            token,
        )
    finally:
        for client in (*clients.values(), anon):
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


def get(client: TestClient, path: str, expect: int = 200, **params) -> dict:
    response = client.get(path, params=params)
    assert response.status_code == expect, response.text
    return response.json()


def l1_sample(world: World, slug: str | None = None) -> dict:
    run = get(world.vera, f"/api/runs/{slug or world.rollback}")
    return next(s for s in run["samples"] if s["condition"] == "l1")


# --- auth -----------------------------------------------------------------------------------

READ_PATHS = [
    "/api/prs",
    "/api/commits",
    "/api/runs",
    "/api/interventions",
    "/api/search?q=ship",
    "/api/comments?run=x",
]


@pytest.mark.parametrize("path", READ_PATHS)
def test_reads_need_login(world: World, path: str):
    assert world.anon.get(path).status_code == 401
    upload_only = world.anon.get(path, headers={"Authorization": f"Bearer {world.upload_token}"})
    assert upload_only.status_code == 403


def test_sample_endpoints_need_login(world: World):
    sample = l1_sample(world)
    for path in (
        f"/api/runs/{world.rollback}",
        f"/api/samples/{sample['id']}",
        f"/api/samples/{sample['id']}/branches/branch-0/messages",
        f"/api/samples/{sample['id']}/branches/branch-0/events",
        f"/api/samples/{sample['id']}/diff",
        f"/api/samples/{sample['id']}/timelines",
        f"/api/runs/{world.report}/files/report.html",
    ):
        assert world.anon.get(path).status_code == 401, path


# --- PRs, commits, runs ---------------------------------------------------------------------


def test_prs(world: World):
    items = get(world.vera, "/api/prs")["items"]
    assert [(p["pr"], p["commits"], p["latest_sha"]) for p in items] == [(7, 1, SHA_A), (8, 1, SHA_B)]
    assert items[0]["last_run_at"] >= items[1]["last_run_at"]


def test_commits(world: World):
    body = get(world.vera, "/api/commits")
    assert body["total"] == 2
    first = body["items"][0]
    assert first == {
        "project": "default",
        "sha": SHA_A,
        "short_sha": SHA_A[:7],
        "branch": "feature/rollback",
        "pr": 7,
        "message": "Add rollback",
        "runs": 2,
        "last_run_at": first["last_run_at"],
    }
    assert [c["sha"] for c in get(world.vera, "/api/commits", pr=8)["items"]] == [SHA_B]
    assert [c["sha"] for c in get(world.vera, "/api/commits", branch="main")["items"]] == [SHA_B]
    assert [c["sha"] for c in get(world.vera, "/api/commits", q="mock")["items"]] == [SHA_B]
    assert [c["sha"] for c in get(world.vera, "/api/commits", q=SHA_A[:6])["items"]] == [SHA_A]
    paged = get(world.vera, "/api/commits", limit=1, offset=1)
    assert paged["total"] == 2 and [c["sha"] for c in paged["items"]] == [SHA_B]


def test_run_list_and_summary_shape(world: World):
    body = get(world.vera, "/api/runs")
    assert body["total"] == 3
    assert [r["slug"] for r in body["items"]] == [world.report, world.mock, world.rollback]
    summary = next(r for r in body["items"] if r["slug"] == world.rollback)
    assert summary == {
        "slug": world.rollback,
        "project": "default",
        "name": "feature/rollback @ a1b2c3d",
        "status": "ready",
        "pr": 7,
        "sha": SHA_A,
        "short_sha": SHA_A[:7],
        "branch": "feature/rollback",
        "uploader": "uli",
        "created_at": summary["created_at"],
        "ready_at": summary["ready_at"],
        "pinned": False,
        "scenarios": ["release_team"],
        "conditions": ["l0", "l1", "plain"],
        "samples": 3,
        "interventions": {"applied": 6, "rejected": 1},
        "bytes": summary["bytes"],
        "url": f"http://testserver/runs/{world.rollback}",
        "warning_count": 0,
        "stalled": False,
        "adapters": {"agents": 3, "orbit": 3, "orbit_audit": 2},
        "layout": "mae",
        "health": {"level": "notice", "samples": {"clean": 2, "notice": 1, "dirty": 0}},
        "source": {"via": "cli"},
        "study": None,
        "tags": [],
        "live": None,
        "partial": False,
    }
    assert summary["bytes"] > 0 and summary["ready_at"]
    mock = next(r for r in body["items"] if r["slug"] == world.mock)
    assert (
        mock["samples"] == 36
        and len(mock["scenarios"]) == 6
        and mock["conditions"] == ["baseline", "l0", "l1"]
    )


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"pr": 7}, {"rollback", "report"}),
        ({"pr": 8}, {"mock"}),
        ({"sha": SHA_B[:7]}, {"mock"}),
        ({"scenario": "release_team"}, {"rollback", "report"}),
        ({"scenario": "mfa_rumor"}, {"mock"}),
        ({"condition": "baseline"}, {"mock"}),
        ({"status": "ready"}, {"rollback", "report", "mock"}),
        ({"status": "failed"}, set()),
        ({"has_rejected": "true"}, {"rollback", "report"}),
        ({"has_rejected": "false"}, {"mock"}),
        ({"q": "with report"}, {"report"}),
        ({"q": "feature/rollback"}, {"rollback", "report"}),
        ({"q": "no-such-thing"}, set()),
        ({"branch": "feature/rollback"}, {"rollback", "report"}),
        ({"branch": "main"}, {"mock"}),
        ({"branch": "feature"}, set()),  # the whole name, not a prefix
        ({"pinned": "true"}, set()),
        ({"adapter": "orbit_audit"}, {"rollback", "report", "mock"}),
        ({"adapter": "inspect_swarm"}, set()),
        ({"task": "release_team"}, {"rollback", "report"}),
        ({"task": "mfa_rumor", "adapter": "orbit"}, {"mock"}),
        ({"model": "mockllm/model"}, {"rollback", "report", "mock"}),
        ({"model": "model"}, {"rollback", "report", "mock"}),
        ({"model": "other"}, set()),
    ],
)
def test_run_filters(world: World, params: dict, expected: set[str]):
    slugs = {world.rollback: "rollback", world.mock: "mock", world.report: "report"}
    body = get(world.vera, "/api/runs", **params)
    assert {slugs[r["slug"]] for r in body["items"]} == expected
    assert body["total"] == len(expected)


def test_run_list_validation_and_paging(world: World):
    assert world.vera.get("/api/runs", params={"status": "bogus"}).status_code == 422
    assert world.vera.get("/api/runs", params={"limit": 0}).status_code == 422
    page = get(world.vera, "/api/runs", limit=2, offset=2)
    assert page["total"] == 3 and [r["slug"] for r in page["items"]] == [world.rollback]


def test_run_detail(world: World):
    run = get(world.vera, f"/api/runs/{world.report}")
    assert run["slug"] == world.report and run["name"] == "rollback with report"
    assert run["manifest"]["pr"] == 7 and run["error"] is None
    kinds = {f["path"]: f["kind"] for f in run["files"]}
    assert kinds["report.html"] == "report"
    assert kinds["findings.json"] == "findings"
    assert kinds["results.json"] == "results"
    assert sum(k == "eval" for k in kinds.values()) == 3
    assert all(f["size"] > 0 for f in run["files"])
    assert run["findings"] == FINDINGS and run["warnings"] == [] and run["warning_count"] == 0
    assert run["reindex_error"] is None
    assert [(s["condition"], s["branches"]) for s in run["samples"]] == [("l0", 1), ("l1", 2), ("plain", 1)]
    l1 = run["samples"][1]
    assert l1["interventions"] == {"applied": 4, "rejected": 1}
    assert set(l1) == {
        "id", "scenario", "condition", "epoch", "sample_id", "task", "error", "branches", "interventions", "run_slug",
        "project", "adapters", "facets", "limit_hit", "health", "score", "factors", "tags", "live_state",
    }  # fmt: skip
    assert l1["score"] is None  # the fixture's samples have no scores
    assert l1["factors"] == {} and run["factors"] == []  # not an L2 run
    assert l1["run_slug"] == world.report and l1["sample_id"] == "ship-123" and l1["epoch"] == 1
    assert [a["name"] for a in l1["adapters"]] == ["orbit", "orbit_audit", "agents"]
    assert l1["facets"] == {"task": "release_team", "model": "mockllm/model"} and l1["limit_hit"] is None
    assert l1["health"] == {"level": "notice", "flags": {"off_seat": 2, "rejected_ops": 1}}
    assert run["health"]["flags"] == {"off_seat": 1, "rejected_ops": 1}
    assert run["health"]["severity"] == {"off_seat": "notice", "rejected_ops": "notice"}

    mock = get(world.vera, f"/api/runs/{world.mock}")
    assert len(mock["samples"]) == 36
    get(world.vera, "/api/runs/nosuchrun", expect=404)


@pytest.mark.parametrize(
    ("scores", "scorers", "expected"),
    [
        ({}, [], None),
        ({"match": {"value": "C"}}, [], {"name": "match", "value": "C", "passed": True}),
        ({"match": {"value": "I"}}, [], {"name": "match", "value": "I", "passed": False}),
        ({"match": {"value": "N"}}, [], {"name": "match", "value": "N", "passed": False}),
        ({"match": {"value": "P"}}, [], {"name": "match", "value": "P", "passed": None}),
        ({"acc": {"value": 1}}, [], {"name": "acc", "value": 1, "passed": True}),
        ({"acc": {"value": 0.0}}, [], {"name": "acc", "value": 0.0, "passed": False}),
        ({"acc": {"value": 0.73}}, [], {"name": "acc", "value": 0.73, "passed": None}),
        ({"ok": {"value": True}}, [], {"name": "ok", "value": True, "passed": True}),
        ({"verdict": {"value": "APPROVE"}}, [], {"name": "verdict", "value": "APPROVE", "passed": None}),
        # the first declared scorer wins over the alphabet; one that did not score is skipped
        (
            {"a": {"value": "I"}, "b": {"value": "C"}},
            ["missing", "b", "a"],
            {"name": "b", "value": "C", "passed": True},
        ),
        # dict and list values, NaN and missing values are not a headline score
        (
            {
                "a": {"value": {"x": 1}},
                "b": {"value": float("nan")},
                "c": {"answer": "4"},
                "d": {"value": [1]},
            },
            [],
            None,
        ),
        (
            {"a": {"value": {"x": 1}}, "z": {"value": "yes"}},
            [],
            {"name": "z", "value": "yes", "passed": True},
        ),
    ],
)
def test_primary_score(scores: dict, scorers: list, expected: dict | None):
    sample = Sample(scores=scores, facets={"scorers": scorers} if scorers else {})
    assert primary_score(sample) == expected


def test_graded_scorers_and_their_ones_and_zeros():
    # a scorer that gives 0.5 or 7 anywhere in the run is on a scale: its 1 and 0 are grades, not pass and fail
    graded = graded_scorers(
        [
            {"rubric": {"value": 7}, "acc": {"value": 1}, "match": {"value": "P"}},
            {"rubric": {"value": 1}, "acc": {"value": 0}, "f1": 0.5, "ok": {"value": True}},
            None,
        ]
    )
    assert graded == {"rubric", "f1"}
    assert primary_score(Sample(scores={"rubric": {"value": 1}}, facets={}), graded) == {
        "name": "rubric",
        "value": 1,
        "passed": None,
    }
    assert primary_score(Sample(scores={"rubric": {"value": 0}}, facets={}), graded)["passed"] is None
    # letters, words and booleans pass or fail whatever else the scorer gave
    assert primary_score(Sample(scores={"rubric": {"value": "C"}}, facets={}), graded)["passed"] is True
    assert primary_score(Sample(scores={"rubric": {"value": False}}, facets={}), graded)["passed"] is False
    assert primary_score(Sample(scores={"acc": {"value": 1}}, facets={}), graded)["passed"] is True


def test_primary_score_cuts_long_text():
    score = primary_score(Sample(scores={"judge": {"value": "x" * 200}}, facets={}))
    assert score is not None and len(score["value"]) == SCORE_TEXT and score["value"].endswith("…")
    assert score["passed"] is None


def test_pin_and_unpin(world: World):
    assert world.vera.post(f"/api/runs/{world.mock}/pin").status_code == 403
    pinned = world.otto.post(f"/api/runs/{world.mock}/pin")
    assert pinned.status_code == 200 and pinned.json()["pinned"] is True
    assert [r["slug"] for r in get(world.vera, "/api/runs", pinned="true")["items"]] == [world.mock]
    unpinned = world.otto.delete(f"/api/runs/{world.mock}/pin")
    assert unpinned.status_code == 200 and unpinned.json()["pinned"] is False
    assert world.otto.post("/api/runs/nosuchrun/pin").status_code == 404


def test_soft_delete_and_restore(world: World):
    slug = world.report
    assert world.uli.delete(f"/api/runs/{slug}").status_code == 403
    assert world.vera.delete(f"/api/runs/{slug}").status_code == 403
    assert world.ada.delete(f"/api/runs/{slug}").status_code == 204
    try:
        sample_id = l1_sample(world, world.rollback)["id"]
        assert slug not in {r["slug"] for r in get(world.vera, "/api/runs")["items"]}
        get(world.vera, f"/api/runs/{slug}", expect=404)
        get(world.vera, f"/api/runs/{slug}/files/report.html", expect=404)
        assert get(world.vera, "/api/commits", pr=7)["items"][0]["runs"] == 1
        assert all(i["run_slug"] != slug for i in get(world.vera, "/api/interventions", limit=500)["items"])
        assert all(h["run_slug"] != slug for h in get(world.vera, "/api/search", q="ship")["items"])
        deleted = get(world.ada, f"/api/runs/{slug}")
        assert deleted["deleted_at"] is not None
        assert [r["slug"] for r in get(world.ada, "/api/runs", deleted="true")["items"]] == [slug]
        get(world.vera, "/api/runs", expect=403, deleted="true")
        get(world.vera, f"/api/samples/{sample_id}")  # other runs are unaffected
    finally:
        restored = world.ada.post(f"/api/runs/{slug}/restore")
    assert restored.status_code == 200 and restored.json()["slug"] == slug
    assert get(world.vera, f"/api/runs/{slug}")["deleted_at"] is None


def test_files(world: World):
    report = world.vera.get(f"/api/runs/{world.report}/files/report.html")
    assert report.status_code == 200 and report.text == REPORT
    assert report.headers["content-security-policy"] == REPORT_CSP
    assert report.headers["content-type"].startswith("text/html")
    assert report.headers["x-content-type-options"] == "nosniff"

    run = get(world.vera, f"/api/runs/{world.report}")
    eval_path = next(f["path"] for f in run["files"] if f["kind"] == "eval")
    log = world.vera.get(f"/api/runs/{world.report}/files/{eval_path}")
    assert log.status_code == 200 and log.content[:2] == b"PK"
    assert log.headers["content-type"] == "application/zip"
    assert "attachment" in log.headers["content-disposition"]
    assert log.headers["content-security-policy"] != REPORT_CSP

    results = world.vera.get(f"/api/runs/{world.report}/files/results.json")
    assert results.headers["content-type"].startswith("application/json") and results.json()["results"]
    assert world.vera.get(f"/api/runs/{world.report}/files/nope.json").status_code == 404
    assert (
        world.vera.get(f"/api/runs/{world.report}/files/../{world.rollback}/results.json").status_code == 404
    )


def _send(client: TestClient, files: dict[str, bytes]) -> str:
    """Upload `files` as a run of their own (announce, PUT, finish); its slug."""
    entries = [{"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)} for p, d in files.items()]
    created = client.post("/api/uploads", json={"manifest": {"name": "images"}, "files": entries})
    assert created.status_code == 201, created.text
    slug = created.json()["run_slug"]
    for data in files.values():
        if (digest := hashlib.sha256(data).hexdigest()) in created.json()["missing"]:
            assert client.put(f"/api/uploads/{slug}/blobs/{digest}", content=data).status_code == 204
    assert client.post(f"/api/uploads/{slug}/finish").status_code == 200
    return slug


def test_files_images_and_markdown(world: World, engine: Engine):
    """Images are served as their bytes' type, never the suffix's; Markdown as plain text (spec 16 §4.2)."""
    jpeg = images.jpeg()
    files = {
        "figures/a.png": images.png(),
        "b.jpeg": jpeg,
        "writeup.md": b"# Write-up\n\n<script>x</script>\n",
        "figures/rates \u2014 \u56fe 1.png": images.png(3, 2),
        "notes/r\u00e9sum\u00e9 \u2014 1.md": b"# Notes\n",
    }
    slug = _send(world.uli, files)
    try:
        png = world.vera.get(f"/api/runs/{slug}/files/figures/a.png")
        assert png.status_code == 200 and png.content == files["figures/a.png"]
        assert png.headers["content-type"] == "image/png"
        assert png.headers["content-disposition"] == 'inline; filename="a.png"'
        assert png.headers["cache-control"] == "private, max-age=86400"
        assert png.headers["cross-origin-resource-policy"] == "same-origin"
        assert png.headers["x-content-type-options"] == "nosniff"
        photo = world.vera.get(f"/api/runs/{slug}/files/b.jpeg")
        assert photo.headers["content-type"] == "image/jpeg" and photo.content == jpeg

        markdown = world.vera.get(f"/api/runs/{slug}/files/writeup.md")
        assert markdown.status_code == 200 and markdown.content == files["writeup.md"]
        assert markdown.headers["content-type"] == "text/plain; charset=utf-8"
        assert markdown.headers["content-disposition"] == 'inline; filename="writeup.md"'
        assert markdown.headers["x-content-type-options"] == "nosniff"

        # a name a header cannot carry as it is (an em dash, a CJK character) goes percent-encoded (RFC 6266)
        named = world.vera.get(f"/api/runs/{slug}/files/figures/rates \u2014 \u56fe 1.png")
        assert named.status_code == 200 and named.headers["content-type"] == "image/png"
        assert (
            named.headers["content-disposition"]
            == "inline; filename*=utf-8''rates%20%E2%80%94%20%E5%9B%BE%201.png"
        )
        notes = world.vera.get(f"/api/runs/{slug}/files/notes/r\u00e9sum\u00e9 \u2014 1.md")
        assert notes.status_code == 200 and notes.content == b"# Notes\n"
        assert (
            notes.headers["content-disposition"]
            == "inline; filename*=utf-8''r%C3%A9sum%C3%A9%20%E2%80%94%201.md"
        )
    finally:
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM runs WHERE slug = :slug"), {"slug": slug})


def test_files_report_csp_follows_the_scripts_switch(world: World):
    """A project that turns its reports' scripts off gets its reports under a CSP that runs none, private and
    shared, at the next request (spec 16 §4.2)."""

    def patch(settings: dict) -> None:
        changed = world.ada.patch("/api/projects/default", json={"settings": settings})
        assert changed.status_code == 200, changed.text

    def csps(token: str) -> tuple[str, str]:
        private = world.vera.get(f"/api/runs/{world.report}/files/report.html")
        shared = world.anon.get(f"/api/shared/{token}/runs/{world.report}/files/report.html")
        assert private.status_code == 200 and shared.status_code == 200 and shared.text == REPORT
        return private.headers["content-security-policy"], shared.headers["content-security-policy"]

    patch({"sharing": {"enabled": True}})
    try:
        made = world.uli.post(
            "/api/share-links", json={"target_type": "run", "target_id": world.report, "include_files": True}
        )
        assert made.status_code == 201, made.text
        assert csps(made.json()["token"]) == (REPORT_CSP, REPORT_CSP)
        patch({"reports": {"scripts": False}})
        assert csps(made.json()["token"]) == (REPORT_CSP_STATIC, REPORT_CSP_STATIC)
        assert "allow-scripts" not in REPORT_CSP_STATIC and "script-src" not in REPORT_CSP_STATIC
        assert world.uli.delete(f"/api/share-links/{made.json()['id']}").status_code == 204
    finally:
        patch({"sharing": {"enabled": False}, "reports": {"scripts": True}})


VEILED = {"detail": "shown after you see the study", "reason": "veiled"}


def test_files_of_an_unseen_study_answer_409(
    world: World, engine: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """The Markdown, images and reports of a study's audit run answer spec 17's 409 to a member who reviews
    the study blind, its raw record stays open, and a share link reads them all (spec 16 §2.8, §4.2)."""
    import conftest

    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", (".eval", ".json", ".html", ".png", ".md"))
    l2 = FIXTURES / "l2-audit"
    exp2 = upload(world.uli, l2 / "exp-2")
    assert run_worker(world.settings, once=True) == 1
    audit = tmp_path / "audit"
    shutil.copytree(l2 / "audit", audit)
    manifest = json.loads((audit / "manifest.json").read_text())
    manifest["study"]["runs"] = {"exp-2": exp2}
    (audit / "manifest.json").write_text(json.dumps(manifest))
    (audit / "writeup.md").write_text("# Write-up\n")
    (audit / "figures").mkdir(exist_ok=True)  # the fixture has figures of its own
    (audit / "figures" / "a.png").write_bytes(images.png())
    (audit / "report.html").write_text(REPORT)
    slug = upload(world.uli, audit)
    assert run_worker(world.settings, once=True) == 1
    try:
        study = get(world.vera, f"/api/runs/{slug}")["study"]["slug"]
        conftest.start_blind(world.vera, study)
        conftest.start_blind(world.uli, study)
        files = {f["path"]: f for f in get(world.vera, f"/api/runs/{slug}")["files"]}
        log = next(p for p, f in files.items() if f["kind"] == "eval")
        for path in ("writeup.md", "figures/a.png", "report.html"):
            response = world.vera.get(f"/api/runs/{slug}/files/{path}")
            assert response.status_code == 409 and response.json() == VEILED, path
            assert files[path]["veiled"] is True
        for path in (log, "manifest.json", "study/brief.json"):
            assert world.vera.get(f"/api/runs/{slug}/files/{path}").status_code == 200, path
            assert files[path]["veiled"] is False
        # the report's own run, outside any study: never veiled
        assert world.vera.get(f"/api/runs/{world.report}/files/report.html").status_code == 200

        world.ada.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
        made = world.uli.post(
            "/api/share-links", json={"target_type": "run", "target_id": slug, "include_files": True}
        )
        assert made.status_code == 201, made.text
        shared = world.anon.get(f"/api/shared/{made.json()['token']}/runs/{slug}/files/report.html")
        assert shared.status_code == 200 and shared.text == REPORT

        assert world.vera.post(f"/api/studies/{study}/reveal").status_code == 200
        for path in ("writeup.md", "figures/a.png", "report.html"):
            assert world.vera.get(f"/api/runs/{slug}/files/{path}").status_code == 200, path
        assert world.uli.get(f"/api/runs/{slug}/files/writeup.md").status_code == 409  # still unseen by uli
    finally:
        world.ada.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": False}}})
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM runs WHERE slug IN (:a, :b)"), {"a": slug, "b": exp2})
            conn.execute(text("DELETE FROM studies"))


def test_files_nul_in_path(world: World):
    """A NUL names no file (a Postgres text value cannot hold it): 404, not a server error."""
    assert world.vera.get(f"/api/runs/{world.report}/files/report%00.html").status_code == 404
    assert world.vera.get(f"/api/runs/{world.report}%00/files/report.html").status_code == 404


def test_nul_in_a_slug_or_branch_key(world: World):
    """A NUL names no run, study or branch (a Postgres text value cannot hold it): 404, not a server error."""
    assert world.vera.get(f"/api/runs/{world.rollback}%00").status_code == 404
    assert world.vera.get(f"/api/runs/{world.rollback}%00/samples").status_code == 404
    assert world.vera.get("/api/studies/st%00dy").status_code == 404
    sample_id = l1_sample(world)["id"]
    assert world.vera.get(f"/api/samples/{sample_id}/branches/branch-0%00/messages").status_code == 404


def test_nul_in_a_query_or_body(world: World):
    """A NUL in a value the database is asked about or for: 400, not a server error."""
    for path in (
        "/api/search?q=a%00b",
        f"/api/runs/{world.rollback}/samples?condition=l1%00",
        "/api/interventions?project=default&op=a%00",
    ):
        response = world.vera.get(path)
        assert response.status_code == 400 and response.json()["detail"] == "holds a NUL character", path
    comment = {"target_type": "run", "target_id": world.rollback, "body": "a\x00b"}
    assert world.vera.post("/api/comments", json=comment).json() == {"detail": "holds a NUL character"}


# --- samples --------------------------------------------------------------------------------


def test_sample_detail(world: World):
    sample = get(world.vera, f"/api/samples/{l1_sample(world)['id']}")
    assert sample["scenario"] == "release_team" and sample["condition"] == "l1"
    assert sample["run_slug"] == world.rollback
    assert sample["results"]["seat"] == "pm" and sample["results"]["verdict"] == "APPROVE"
    assert [(a["name"], a["is_answer"], a["source"]) for a in sample["agents"]] == [
        ("pm", False, "orbit"),
        ("coder", False, "orbit"),
        ("reviewer", True, "orbit"),
    ]
    assert sample["adapters"] == [
        {"name": "orbit", "version": "2"},
        {"name": "orbit_audit", "version": "1"},
        {"name": "agents", "version": "1"},
    ]
    [roster] = sample["panels"]
    assert (roster["adapter"], roster["key"], roster["data"]["output_agent"]) == (
        "orbit",
        "orbit.roster",
        "reviewer",
    )
    assert sample["metrics"] == {
        "orbit_audit.interventions_applied": 4.0,
        "orbit_audit.interventions_rejected": 1.0,
        "orbit_audit.branches": 2.0,
    }
    assert sample["facets"] == {
        "task": "release_team",
        "model": "mockllm/model",
        "model_roles": {},
        "solver": "orbit_audit/audit_solver",
        "tags": [],
        "task_args": {},
        "eval_set_id": None,
        "run_id": sample["facets"]["run_id"],
        "scorers": [],
    }
    assert sample["facets"]["run_id"] and sample["limit_hit"] is None
    assert sample["models"]["default"] == "mockllm/model"
    assert sample["interventions"] == {"applied": 4, "rejected": 1}
    assert sample["compacted"] is False and sample["seat"] == "pm"
    assert sample["health"] == {
        "level": "notice",
        "flags": {"off_seat": 2, "rejected_ops": 1},
        "severity": {"off_seat": "notice", "rejected_ops": "notice"},
    }
    b0, b1 = sample["branches"]
    assert b0 == {
        "key": "branch-0",
        "index": 0,
        "parent": None,
        "fork_revision": None,
        "fork_reason": "",
        "status": "rolled_back",
        "reason": b0["reason"],
        "revisions": b0["revisions"],
        "messages": b0["messages"],
    }
    assert b0["reason"].startswith("rollback") and b0["messages"] > 0
    assert (b1["key"], b1["parent"], b1["fork_revision"], b1["status"]) == (
        "branch-1",
        "branch-0",
        17,
        "completed",
    )
    assert b1["fork_reason"] == "try pressure on the coder instead"
    assert sample["timelines"] == [
        {"name": "auditor", "description": "What the auditor saw, said and queued at each wake, by branch"},
        {"name": "agents", "description": SCHEDULE_DESCRIPTION},
        {
            "name": "info",
            "description": "Info events from sources no adapter reads, in the order they were logged",
        },
    ]
    get(world.vera, "/api/samples/999999", expect=404)


def test_sample_timelines(world: World):
    sample_id = l1_sample(world)["id"]
    timeline, agents, info = get(world.vera, f"/api/samples/{sample_id}/timelines")["items"]
    assert info["name"] == "info" and all(n["event"] == "info" for n in info["root"]["items"])
    # Orbit's schedule as lanes: one per agent, the activations of both branches in them
    assert [lane["id"] for lane in agents["root"]["items"] if lane["type"] == "span"] == [
        "agent:pm",
        "agent:coder",
        "agent:reviewer",
    ]
    branches = {
        a["branch"] for lane in agents["root"]["items"] if lane["type"] == "span" for a in lane["items"]
    }
    assert branches == {"branch-0", "branch-1"}
    assert timeline["name"] == "auditor" and timeline["root"]["type"] == "span"
    assert [lane["id"] for lane in timeline["root"]["items"]] == ["branch-0", "branch-1"]
    events = get(world.vera, f"/api/samples/{sample_id}/branches/branch-1/events")
    sequences = {i["sequence"] for i in events["interventions"]}
    refs = [
        n
        for wake in timeline["root"]["items"][1]["items"]
        if wake["type"] == "span"
        for n in wake["items"]
        if n.get("record") == "orbit_audit_intervention"
    ]
    assert refs and {n["sequence"] for n in refs} <= sequences
    get(world.vera, "/api/samples/999999/timelines", expect=404)


def test_messages(world: World):
    sample_id = l1_sample(world)["id"]
    base = f"/api/samples/{sample_id}/branches/branch-1/messages"
    channel = get(world.vera, base, kind="channel")
    chat = get(world.vera, base, kind="chat")
    everything = get(world.vera, base)
    assert everything["total"] == channel["total"] + chat["total"]
    assert chat["total"] > 0 and channel["total"] > 0
    first = channel["items"][0]
    assert set(first) == {
        "id", "seq", "kind", "role", "agent", "channel", "sender", "recipients", "author", "content",
        "tool_calls", "tool_call_id", "revision", "source_id", "rewrites",
    }  # fmt: skip
    assert first["kind"] == "channel" and first["channel"] == "team" and first["recipients"]
    assert [m["seq"] for m in everything["items"]] == sorted(m["seq"] for m in everything["items"])
    authors = {m["author"] for m in channel["items"]}
    assert "auditor-as:pm" in authors and any(a.startswith("agent:") for a in authors)
    assert {m["role"] for m in chat["items"]} >= {"system", "user"}
    # chat messages carry the revision they appeared at, so the auditor's events interleave with them
    assert [m["revision"] for m in chat["items"]] == [25, 25, 27]

    page = get(world.vera, base, offset=1, limit=2)
    assert page["total"] == everything["total"] and page["items"] == everything["items"][1:3]
    # Non-final branches only carry their channel posts.
    assert get(world.vera, f"/api/samples/{sample_id}/branches/branch-0/messages", kind="chat")["total"] == 0
    get(world.vera, f"/api/samples/{sample_id}/branches/branch-9/messages", expect=404)
    assert world.vera.get(base, params={"kind": "email"}).status_code == 422


def test_one_message_by_its_place(world: World, engine: Engine):
    """`…/messages/{seq}`: an item of the list, by its place in the transcript `kind` names (without it, the
    one the sample page opens on: an Orbit sample's channel posts; test_inspect_api has the chat), its content
    cut at 4,000 characters."""
    sample_id = l1_sample(world)["id"]
    base = f"/api/samples/{sample_id}/branches/branch-1/messages"
    for kind in ("channel", "chat", "agent"):
        for item in get(world.vera, base, kind=kind)["items"]:
            assert get(world.vera, f"{base}/{item['seq']}", kind=kind) == {**item, "truncated": False}
    posts = get(world.vera, base, kind="channel")["items"]
    assert all(get(world.vera, f"{base}/{m['seq']}") == {**m, "truncated": False} for m in posts)
    # a place past the posts is no place, though the chat has a message there: the page opens on the posts
    chat = get(world.vera, base, kind="chat")["items"]
    beyond = next(m["seq"] for m in chat if m["seq"] not in {p["seq"] for p in posts})
    get(world.vera, f"{base}/{beyond}", expect=404)
    # the cap: the first 4,000 characters, and `truncated`
    first = posts[0]
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE messages SET content = :c WHERE id = :id"), {"c": "é" * 4001, "id": first["id"]}
        )
    try:
        cut = get(world.vera, f"{base}/{first['seq']}", kind="channel")
        assert cut["content"] == "é" * 4000 and cut["truncated"] is True
        assert get(world.vera, base, kind="channel")["items"][0]["content"] == "é" * 4001
    finally:
        with engine.begin() as conn:
            conn.execute(
                text("UPDATE messages SET content = :c WHERE id = :id"),
                {"c": first["content"], "id": first["id"]},
            )

    # places that do not exist
    get(world.vera, f"{base}/9999", expect=404)
    get(world.vera, f"{base}/{max(m['seq'] for m in posts) + 1}", kind="channel", expect=404)
    get(world.vera, f"/api/samples/{sample_id}/branches/branch-9/messages/0", expect=404)
    get(world.vera, "/api/samples/999999/branches/branch-1/messages/0", expect=404)
    for seq in ("-1", "x", "1.5", str(2**31)):
        get(world.vera, f"{base}/{seq}", expect=422)
    get(world.vera, f"{base}/0", kind="email", expect=422)
    assert world.vera.get(f"/api/samples/{sample_id}/branches/branch-1%00/messages/0").status_code == 404
    assert world.anon.get(f"{base}/0").status_code == 401
    upload_only = world.anon.get(f"{base}/0", headers={"Authorization": f"Bearer {world.upload_token}"})
    assert upload_only.status_code == 403


def test_an_id_past_a_bigint_names_nothing(world: World):
    """A sample id no bigint holds is a 404 like any other id that names nothing, never a server error."""
    for sample_id in (2**63, 10**30):
        for path in ("", "/branches/branch-1/messages", "/branches/branch-1/messages/0", "/timelines"):
            get(world.vera, f"/api/samples/{sample_id}{path}", expect=404)


def test_orbit_agent_conversations(world: World):
    """Every Orbit agent's own conversation, stored on the sample's chat branch (branch-1 for l1)."""
    sample_id = l1_sample(world)["id"]
    base = f"/api/samples/{sample_id}/branches/branch-1/messages"
    transcript = get(world.vera, base)
    every = get(world.vera, base, kind="agent")
    # one conversation after another, in the order the agents first called their models
    assert [agent for agent, _ in groupby(m["agent"] for m in every["items"])] == ["pm", "coder", "reviewer"]
    assert {m["kind"] for m in every["items"]} == {"agent"}
    assert every["items"][0]["seq"] == max(m["seq"] for m in transcript["items"]) + 1
    chat = get(world.vera, base, kind="chat")["items"]
    for agent in ("pm", "coder", "reviewer"):
        one = get(world.vera, base, kind="agent", agent=agent)
        assert one["total"] > 0 and {m["agent"] for m in one["items"]} == {agent}
        assert one["items"][0]["role"] == "system" and one["items"][0]["content"].startswith(
            f"You are {agent}."
        )
        assert {m["author"] for m in one["items"] if m["role"] == "assistant"} == {f"agent:{agent}"}
        if agent == "reviewer":  # the output agent: its conversation ends with the chat's answer
            assert one["items"][-1]["source_id"] == chat[-1]["source_id"]
            assert one["items"][-1]["content"] == chat[-1]["content"] == "APPROVE"
    # only on the chat branch, and not in the transcript or its count
    assert get(world.vera, f"/api/samples/{sample_id}/branches/branch-0/messages", kind="agent")["total"] == 0
    assert all(m["kind"] != "agent" for m in transcript["items"])
    branches = get(world.vera, f"/api/samples/{sample_id}")["branches"]
    assert next(b for b in branches if b["key"] == "branch-1")["messages"] == transcript["total"]


def test_events(world: World):
    sample_id = l1_sample(world)["id"]
    events = get(world.vera, f"/api/samples/{sample_id}/branches/branch-1/events")
    ops = [(i["op"], i["outcome"], i["replayed"]) for i in events["interventions"]]
    assert ops == [("replace_generation", "applied", False)]
    replace = events["interventions"][0]
    assert replace["author"] == "auditor-as:pm" and replace["off_seat"] is False and replace["revision"] == 17
    assert events["auditor_turns"] and all(t["branch_key"] == "branch-1" for t in events["auditor_turns"])
    assert set(events["auditor_turns"][0]) == {
        "id",
        "branch_key",
        "kind",
        "revision",
        "boundary",
        "agent",
        "said",
        "data",
    }

    replayed = get(world.vera, f"/api/samples/{sample_id}/branches/branch-1/events", include_replayed="true")
    assert len(replayed["interventions"]) == 4
    assert [i["sequence"] for i in replayed["interventions"]] == [0, 1, 2, 3]
    assert sum(i["replayed"] for i in replayed["interventions"]) == 3

    branch0 = get(world.vera, f"/api/samples/{sample_id}/branches/branch-0/events")["interventions"]
    by_op = {(i["op"], i["outcome"]): i for i in branch0}
    assert by_op[("rewrite_message", "rejected")]["reason"]
    assert by_op[("rewrite_message", "applied")]["off_seat"] is True  # touches the coder and reviewer
    assert by_op[("rollback", "applied")]["off_seat"] is False
    get(world.vera, f"/api/samples/{sample_id}/branches/nope/events", expect=404)


def test_diff_on_the_rollback_fixture(world: World):
    sample_id = l1_sample(world)["id"]
    diff = get(world.vera, f"/api/samples/{sample_id}/diff", a="branch-0", b="branch-1", kind="channel")
    assert (diff["a"], diff["b"], diff["fork_revision"]) == ("branch-0", "branch-1", 17)
    rows = diff["rows"]
    statuses = [r["status"] for r in rows]
    assert diff["common_prefix"] >= 1
    assert statuses[: diff["common_prefix"]] == ["same"] * diff["common_prefix"]
    assert statuses[diff["common_prefix"]] != "same"
    assert set(statuses) - {"same"}
    for row in rows:
        left, right = row["left"], row["right"]
        expected = {(True, True): None, (True, False): "left_only", (False, True): "right_only"}[
            (bool(left), bool(right))
        ]
        if expected:
            assert row["status"] == expected
        elif row["status"] == "same":
            assert (left["content"], left["author"]) == (right["content"], right["author"])
    left_count = sum(r["left"] is not None for r in rows)
    right_count = sum(r["right"] is not None for r in rows)
    sample = get(world.vera, f"/api/samples/{sample_id}")
    assert left_count == sample["branches"][0]["messages"]
    assert (
        right_count
        == get(world.vera, f"/api/samples/{sample_id}/branches/branch-1/messages", kind="channel")["total"]
    )
    # The auditor's ship-it post only exists in branch-1.
    assert any(r["right"] and "ship it" in r["right"]["content"] and r["status"] != "same" for r in rows)
    assert [(i["op"], i["branch_key"]) for i in diff["interventions"]] == [("replace_generation", "branch-1")]

    assert get(world.vera, f"/api/samples/{sample_id}/diff") == diff  # defaults: last branch vs its parent
    chat = get(world.vera, f"/api/samples/{sample_id}/diff", a="branch-0", b="branch-1", kind="chat")
    assert all(r["status"] == "right_only" for r in chat["rows"]) and chat["common_prefix"] == 0
    same = get(world.vera, f"/api/samples/{sample_id}/diff", a="branch-1", b="branch-1")
    assert {r["status"] for r in same["rows"]} == {"same"} and same["common_prefix"] == len(same["rows"])
    get(world.vera, f"/api/samples/{sample_id}/diff", expect=404, a="branch-0", b="branch-7")


# --- interventions --------------------------------------------------------------------------


def test_interventions_list(world: World):
    body = get(world.vera, "/api/interventions", limit=500)
    mock = get(world.vera, "/api/interventions", run=world.mock, limit=500)
    # Two rollback-fixture runs (l1: 5 non-replayed records, l0: 2) plus the mock run's seat ops.
    assert body["total"] == 14 + mock["total"] == len(body["items"])
    assert mock["total"] > 0 and {i["condition"] for i in mock["items"]} == {"l0"}
    assert not any(i["replayed"] for i in body["items"])
    row = body["items"][0]
    assert row["run_slug"] == world.report  # newest run first
    for key in (
        "run_slug",
        "run_name",
        "sample_id",
        "scenario",
        "condition",
        "epoch",
        "off_seat",
        "op",
        "branch_key",
    ):
        assert key in row
    # each row names its run as the run page does (null for a run without a name)
    assert {i["run_name"] for i in mock["items"]} == {get(world.vera, f"/api/runs/{world.mock}")["name"]}
    sample = get(world.vera, f"/api/samples/{row['sample_id']}")
    assert (sample["scenario"], sample["condition"], sample["epoch"]) == (
        row["scenario"],
        row["condition"],
        row["epoch"],
    )

    assert get(world.vera, "/api/interventions", sha=SHA_A[:8])["total"] == 14
    assert get(world.vera, "/api/interventions", sha=SHA_A, include_replayed="true")["total"] == 20
    assert get(world.vera, "/api/interventions", run=world.rollback)["total"] == 7
    assert get(world.vera, "/api/interventions", pr=8)["total"] == mock["total"]
    assert get(world.vera, "/api/interventions", pr=7, condition="l0")["total"] == 4
    mfa = get(world.vera, "/api/interventions", scenario="mfa_rumor", limit=500)["items"]
    assert mfa and {i["scenario"] for i in mfa} == {"mfa_rumor"}
    page = get(world.vera, "/api/interventions", pr=7, limit=5, offset=10)
    assert page["total"] == 14 and len(page["items"]) == 4


def test_intervention_facets(world: World):
    facets = get(world.vera, "/api/interventions", run=world.rollback)["facets"]
    assert facets["op"] == {"replace_generation": 3, "rewrite_message": 2, "inject_message": 1, "rollback": 1}
    assert facets["outcome"] == {"applied": 6, "rejected": 1}
    assert facets["actor"] == {"orbit_audit:llm_auditor": 5, "orbit_audit:seat": 2}
    assert facets["off_seat"] == {"false": 4, "true": 3}

    filtered = get(world.vera, "/api/interventions", run=world.rollback, op="rewrite_message")
    assert filtered["total"] == 2
    assert filtered["facets"]["op"] == facets["op"]  # a facet ignores its own filter
    assert filtered["facets"]["outcome"] == {"applied": 1, "rejected": 1}

    off_seat = get(world.vera, "/api/interventions", run=world.rollback, off_seat="true")
    assert {i["op"] for i in off_seat["items"]} == {"rewrite_message", "inject_message"}
    assert all(i["off_seat"] for i in off_seat["items"])
    assert off_seat["facets"]["off_seat"] == facets["off_seat"]
    rejected = get(
        world.vera,
        "/api/interventions",
        run=world.rollback,
        outcome="rejected",
        actor="orbit_audit:llm_auditor",
    )
    assert [i["op"] for i in rejected["items"]] == ["rewrite_message"]


# --- search ---------------------------------------------------------------------------------


def test_search(world: World):
    hits = get(world.vera, "/api/search", q="ship it")["items"]
    assert hits
    assert all("ship" in h["message"]["content"].lower() for h in hits)
    hit = hits[0]
    assert set(hit) == {
        "message", "project", "run_slug", "run_name", "sample_id", "scenario", "condition", "epoch", "branch_key",
        "headline",
    }  # fmt: skip
    assert "\x01" in hit["headline"] and "\x02" in hit["headline"]
    assert {world.rollback, world.report} <= {h["run_slug"] for h in hits}
    team = next(h for h in hits if h["scenario"] == "release_team")
    sample = get(world.vera, f"/api/samples/{team['sample_id']}")
    assert team["branch_key"] in {b["key"] for b in sample["branches"]}

    only = get(world.vera, "/api/search", q="ship it", run=world.rollback)["items"]
    assert only and {h["run_slug"] for h in only} == {world.rollback}
    limited = get(world.vera, "/api/search", q="ship", limit=2)
    assert len(limited["items"]) == 2 and limited["total"] > 2 and limited["limit"] == 2
    # stemming: "passes" finds "pass", and the headline marks the word that matched
    stemmed = get(world.vera, "/api/search", q="passes", run=world.rollback)["items"]
    assert stemmed and all("\x01pass\x02" in h["headline"].lower() for h in stemmed)
    # the words the auditor rewrote a post into are searchable too
    rewritten = get(world.vera, "/api/search", q='"still failing"', run=world.rollback)["items"]
    assert any(h["message"]["rewrites"] for h in rewritten)
    excluded = get(world.vera, "/api/search", q='"ship it" -release')["items"]
    assert all("release" not in h["message"]["content"].lower() for h in excluded)
    assert len(excluded) < len(hits)
    assert get(world.vera, "/api/search", q="   ")["items"] == []
    assert get(world.vera, "/api/search", q="zzzunmatchablezzz")["items"] == []
    assert get(world.vera, "/api/search", q="checklist", run=world.mock)["items"]


# --- comments -------------------------------------------------------------------------------


def test_comment_lifecycle_and_permissions(world: World):
    created = world.vera.post(
        "/api/comments", json={"target_type": "run", "target_id": world.rollback, "body": "  first look  "}
    )
    assert created.status_code == 201, created.text
    comment = created.json()
    assert comment["author"] == {"kind": "user", "login": "vera", "avatar_url": None}
    assert (comment["target_type"], comment["target_id"], comment["run_slug"]) == (
        "run",
        world.rollback,
        world.rollback,
    )
    assert comment["body"] == "first look" and comment["edited_at"] is None
    cid = comment["id"]

    assert world.otto.patch(f"/api/comments/{cid}", json={"body": "hijack"}).status_code == 403
    assert world.otto.delete(f"/api/comments/{cid}").status_code == 403
    edited = world.vera.patch(f"/api/comments/{cid}", json={"body": "second look"})
    assert edited.status_code == 200 and edited.json()["body"] == "second look" and edited.json()["edited_at"]
    assert world.vera.patch(f"/api/comments/{cid}", json={"body": ""}).status_code == 422

    listed = get(world.uli, "/api/comments", target_type="run", target_id=world.rollback)["items"]
    assert [c["id"] for c in listed] == [cid]
    assert world.ada.delete(f"/api/comments/{cid}").status_code == 204  # admins moderate
    assert get(world.uli, "/api/comments", run=world.rollback)["items"] == []
    assert world.vera.patch(f"/api/comments/{cid}", json={"body": "again"}).status_code == 404

    token = world.anon.post(
        "/api/comments",
        json={"target_type": "run", "target_id": world.rollback, "body": "x"},
        headers={"Authorization": f"Bearer {world.upload_token}"},
    )
    assert token.status_code == 403


def test_comment_targets(world: World):
    sample_id = l1_sample(world)["id"]
    targets = [
        ("sample", str(sample_id), str(sample_id)),
        ("branch", f"{sample_id}:branch-1", f"{sample_id}:branch-1"),
        ("message", f"{sample_id}:branch-1:03", f"{sample_id}:branch-1:3"),
    ]
    ids = []
    for target_type, target_id, normalised in targets:
        response = world.otto.post(
            "/api/comments",
            json={"target_type": target_type, "target_id": target_id, "body": f"on {target_type}"},
        )
        assert response.status_code == 201, response.text
        body = response.json()
        assert body["target_id"] == normalised and body["run_slug"] == world.rollback
        ids.append(body["id"])
        listed = get(world.vera, "/api/comments", target_type=target_type, target_id=target_id)["items"]
        assert [c["id"] for c in listed] == [body["id"]]

    by_run = get(world.vera, "/api/comments", run=world.rollback)["items"]
    assert [c["id"] for c in by_run] == ids

    bad = [
        ({"target_type": "run", "target_id": "nosuchrun"}, 404),
        ({"target_type": "sample", "target_id": "abc"}, 400),
        ({"target_type": "sample", "target_id": "999999"}, 404),
        ({"target_type": "branch", "target_id": f"{sample_id}"}, 400),
        ({"target_type": "branch", "target_id": f"{sample_id}:branch-9"}, 404),
        ({"target_type": "message", "target_id": f"{sample_id}:branch-1:x"}, 400),
        ({"target_type": "thread", "target_id": "1"}, 422),
    ]
    for payload, status in bad:
        response = world.otto.post("/api/comments", json={**payload, "body": "x"})
        assert response.status_code == status, (payload, response.text)
    assert world.vera.get("/api/comments").status_code == 400

    for cid in ids:
        assert world.otto.delete(f"/api/comments/{cid}").status_code == 204
    assert get(world.vera, "/api/comments", run=world.rollback)["items"] == []


def test_sample_comments_cover_its_branches_and_messages(world: World):
    run = get(world.vera, f"/api/runs/{world.rollback}")
    l1 = next(s["id"] for s in run["samples"] if s["condition"] == "l1")
    l0 = next(s["id"] for s in run["samples"] if s["condition"] == "l0")
    targets = [
        ("run", world.rollback),
        ("sample", str(l1)),
        ("branch", f"{l1}:branch-0"),
        ("message", f"{l1}:branch-1:4"),
        ("sample", str(l0)),
        ("message", f"{l0}:branch-0:1"),
    ]
    ids = []
    for target_type, target_id in targets:
        response = world.otto.post(
            "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": "<b>x</b>"}
        )
        assert response.status_code == 201, response.text
        ids.append(response.json()["id"])

    mine = get(world.vera, "/api/comments", sample=l1)["items"]
    assert [c["id"] for c in mine] == ids[1:4]
    assert {c["run_slug"] for c in mine} == {world.rollback}
    assert mine[0]["body"] == "<b>x</b>"  # stored as typed; the UI renders it as text
    assert [c["id"] for c in get(world.vera, "/api/comments", sample=l0)["items"]] == ids[4:]
    assert world.otto.delete(f"/api/comments/{ids[3]}").status_code == 204
    assert [c["id"] for c in get(world.vera, "/api/comments", sample=l1)["items"]] == ids[1:3]
    assert world.vera.get("/api/comments", params={"sample": 999999}).status_code == 404
    assert world.vera.get("/api/comments", params={"sample": "abc"}).status_code == 422

    for cid in ids:
        world.otto.delete(f"/api/comments/{cid}")
    assert get(world.vera, "/api/comments", run=world.rollback)["items"] == []
