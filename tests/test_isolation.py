"""Project isolation (docs/specs/01-projects.md "Access rules"): a caller who can open project A gets a 404
for every row of project B, by id and by slug, through a session and through a token bound to A, and list
endpoints and facet counts never include B.

Like test_read_api.py, the world (two projects with a parsed run each) is built once per module.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from conftest import _truncate, dev_login, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


@dataclass
class World:
    anna: TestClient  # uploader in A ("default") only
    bert: TestClient  # uploader in B ("beta") only
    bo: TestClient  # viewer in both
    ada: TestClient  # site admin
    anon: TestClient
    a_run: str
    b_run: str
    b_uploading: str
    b_blob: str
    a_sample: int
    b_sample: int
    b_comment: int
    a_comment: int
    bo_token: str  # full scope, bound to A


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("isolation")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="isolation-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("anna", "bert", "bo", "ada", "anon")}
    dev_login(clients["ada"], "ada", "admin")
    created = clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"})
    assert created.status_code == 201, created.text
    dev_login(clients["anna"], "anna", "uploader")
    dev_login(clients["bert"], "bert", "uploader", "beta")
    dev_login(clients["bo"], "bo", "viewer")
    dev_login(clients["bo"], "bo", "viewer", "beta")

    manifest = {"sha": SHA, "branch": "feature/rollback", "pr": 7, "message": "Add rollback"}
    a_run = upload(clients["anna"], FIXTURES / "rollback", manifest)
    b_run = upload(clients["bert"], FIXTURES / "rollback", manifest)
    assert run_worker(settings, once=True) == 2
    pending = tmp / "pending"
    pending.mkdir()
    (pending / "results.json").write_text('{"results": []}')
    b_uploading = upload(clients["bert"], pending, {"sha": SHA}, finish=False)

    def l1(client: TestClient, slug: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == "l1")

    a_sample, b_sample = l1(clients["anna"], a_run), l1(clients["bert"], b_run)
    b_comment = clients["bert"].post(
        "/api/comments", json={"target_type": "sample", "target_id": str(b_sample), "body": "beta only"}
    )
    a_comment = clients["anna"].post(
        "/api/comments", json={"target_type": "run", "target_id": a_run, "body": "default only"}
    )
    token = clients["bo"].post("/api/tokens", json={"name": "a-only", "project": "default"})
    assert token.status_code == 201 and token.json()["project"] == "default"
    try:
        yield World(
            anna=clients["anna"],
            bert=clients["bert"],
            bo=clients["bo"],
            ada=clients["ada"],
            anon=clients["anon"],
            a_run=a_run,
            b_run=b_run,
            b_uploading=b_uploading,
            b_blob=hashlib.sha256(b'{"results": []}').hexdigest(),
            a_sample=a_sample,
            b_sample=b_sample,
            b_comment=b_comment.json()["id"],
            a_comment=a_comment.json()["id"],
            bo_token=token.json()["token"],
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


@dataclass
class Caller:
    client: TestClient
    headers: dict[str, str]

    def request(self, method: str, path: str, **kwargs):
        return self.client.request(method, path, headers=self.headers, **kwargs)

    def get(self, path: str, **params):
        return self.request("GET", path, params=params)


@pytest.fixture(params=["session", "bound_token"])
def caller(request: pytest.FixtureRequest, world: World) -> Caller:
    """Someone who can open project A: anna's session, or bo's token bound to A (bo can open B too)."""
    if request.param == "session":
        return Caller(world.anna, {})
    return Caller(world.anon, {"Authorization": f"Bearer {world.bo_token}"})


def reads(w: World) -> list[str]:
    s = w.b_sample
    return [
        f"/api/runs/{w.b_run}",
        f"/api/runs/{w.b_run}/files/results.json",
        f"/api/samples/{s}",
        f"/api/samples/{s}/timelines",
        f"/api/samples/{s}/branches/branch-0/messages",
        f"/api/samples/{s}/branches/branch-0/messages/0",
        f"/api/samples/{s}/branches/branch-0/events",
        f"/api/samples/{s}/diff",
        f"/api/comments?run={w.b_run}",
        f"/api/comments?sample={s}",
        f"/api/comments?target_type=sample&target_id={s}",
        f"/api/comments?target_type=run&target_id={w.b_run}",
        f"/api/comments?target_type=branch&target_id={s}:branch-0",
        f"/api/comments?target_type=message&target_id={s}:branch-0:1",
        "/api/projects/beta",
        "/api/projects/beta/members",
        "/api/runs?project=beta",
        "/api/commits?project=beta",
        "/api/prs?project=beta",
        "/api/interventions?project=beta",
        "/api/search?q=ship&project=beta",
    ]


def writes(w: World) -> list[tuple[str, str, dict | None]]:
    return [
        ("POST", f"/api/runs/{w.b_run}/pin", None),
        ("DELETE", f"/api/runs/{w.b_run}/pin", None),
        ("DELETE", f"/api/runs/{w.b_run}", None),
        ("POST", f"/api/runs/{w.b_run}/restore", None),
        ("POST", "/api/comments", {"target_type": "run", "target_id": w.b_run, "body": "x"}),
        ("POST", "/api/comments", {"target_type": "sample", "target_id": str(w.b_sample), "body": "x"}),
        ("PATCH", f"/api/comments/{w.b_comment}", {"body": "edited"}),
        ("DELETE", f"/api/comments/{w.b_comment}", None),
        ("PATCH", "/api/projects/beta", {"name": "mine now"}),
        ("POST", "/api/projects/beta/invites", {"github_login": "eve", "role": "admin"}),
        ("POST", "/api/projects/beta/repos", {"full_name": "org/beta"}),
        ("POST", "/api/tokens", {"name": "b", "project": "beta"}),
    ]


def test_every_row_of_another_project_is_a_404(world: World, caller: Caller):
    for path in reads(world):
        response = caller.request("GET", path)
        assert response.status_code == 404, (path, response.status_code, response.text)
    for method, path, body in writes(world):
        response = caller.request(method, path, json=body)
        assert response.status_code == 404, (method, path, response.status_code, response.text)


def test_the_404_looks_like_a_missing_row(world: World, caller: Caller):
    """Same status and detail as an id or slug that does not exist, so nothing leaks."""
    deleted = caller.request("DELETE", "/api/projects/beta")
    assert deleted.status_code == 403  # site admins only, whatever the slug
    assert deleted.json() == caller.request("DELETE", "/api/projects/nosuch").json()
    assert caller.get(f"/api/runs/{world.b_run}").json() == caller.get("/api/runs/nosuchrun").json()
    assert caller.get(f"/api/samples/{world.b_sample}").json() == caller.get("/api/samples/999999").json()
    assert caller.get("/api/projects/beta").json() == caller.get("/api/projects/nosuch").json()
    missing = caller.request("PATCH", "/api/comments/999999", json={"body": "x"}).json()
    assert caller.request("PATCH", f"/api/comments/{world.b_comment}", json={"body": "x"}).json() == missing


def test_uploads_of_another_project_are_404(world: World):
    for client, headers in ((world.anna, {}), (world.anon, {"Authorization": f"Bearer {world.bo_token}"})):
        put = client.put(
            f"/api/uploads/{world.b_uploading}/blobs/{world.b_blob}",
            content=b'{"results": []}',
            headers=headers,
        )
        assert put.status_code == 404, put.text
        assert client.post(f"/api/uploads/{world.b_uploading}/finish", headers=headers).status_code == 404


def test_lists_never_include_another_project(world: World, caller: Caller):
    runs = caller.get("/api/runs").json()
    assert [r["slug"] for r in runs["items"]] == [world.a_run] and runs["total"] == 1
    assert {r["project"] for r in runs["items"]} == {"default"}
    assert caller.get("/api/runs", pr=7).json()["total"] == 1
    assert caller.get("/api/runs", sha=SHA[:7]).json()["total"] == 1
    commits = caller.get("/api/commits").json()
    assert commits["total"] == 1 and commits["items"][0]["project"] == "default"
    prs = caller.get("/api/prs").json()["items"]
    assert [(p["project"], p["pr"], p["commits"]) for p in prs] == [("default", 7, 1)]
    hits = caller.get("/api/search", q="ship it").json()["items"]
    assert hits and {h["run_slug"] for h in hits} == {world.a_run}
    assert {h["project"] for h in hits} == {"default"}
    assert caller.get("/api/search", q="ship it", run=world.b_run).json()["items"] == []
    assert [p["slug"] for p in caller.get("/api/projects").json()["items"]] == ["default"]
    me = caller.get("/api/me").json()
    assert [p["slug"] for p in me["projects"]] == ["default"]


def test_intervention_lists_and_facets_exclude_another_project(world: World, caller: Caller):
    mine = caller.get("/api/interventions").json()
    assert mine["total"] > 0 and {i["project"] for i in mine["items"]} == {"default"}
    assert {i["run_slug"] for i in mine["items"]} == {world.a_run}
    assert caller.get("/api/interventions", run=world.b_run).json()["total"] == 0
    everything = world.ada.get("/api/interventions").json()
    only_a = world.ada.get("/api/interventions", params={"project": "default"}).json()
    assert everything["total"] == 2 * mine["total"]
    assert mine["facets"] == only_a["facets"]
    assert sum(everything["facets"]["op"].values()) == 2 * sum(mine["facets"]["op"].values())


def test_framework_views_of_another_project_are_404(world: World, caller: Caller):
    """The Inspect ingest views (docs/specs/03-inspect-ingest.md) follow the same rule: agent conversations
    and store values of B's samples are 404s, and the framework filters on /api/runs never reach B."""
    b_detail = world.ada.get(f"/api/samples/{world.b_sample}").json()
    key = b_detail["store_keys"][0]
    store = f"/api/samples/{world.b_sample}/store"
    agents = f"/api/samples/{world.b_sample}/branches/branch-0/messages"
    assert world.ada.get(store, params={"key": key}).status_code == 200
    assert world.ada.get(agents, params={"kind": "agent"}).status_code == 200
    assert caller.get(store, key=key).status_code == 404
    assert caller.get(agents, kind="agent").status_code == 404
    for agent in b_detail["agents"]:
        assert caller.get(agents, kind="agent", agent=agent["name"]).status_code == 404
    for params in ({"adapter": "orbit_audit"}, {"task": "release_team"}, {"model": "model"}):
        runs = caller.get("/api/runs", **params).json()["items"]
        assert [r["slug"] for r in runs] == [world.a_run], params
    a_store = f"/api/samples/{world.a_sample}/store"
    assert caller.get(a_store, key=key).status_code == 200


def test_own_project_still_works(world: World, caller: Caller):
    run = caller.get(f"/api/runs/{world.a_run}").json()
    assert run["project"] == "default"
    assert all(s["project"] == "default" for s in run["samples"])
    sample = caller.get(f"/api/samples/{world.a_sample}").json()
    assert (sample["run_slug"], sample["project"]) == (world.a_run, "default")
    comments = caller.get("/api/comments", run=world.a_run).json()["items"]
    assert [(c["id"], c["project"]) for c in comments] == [(world.a_comment, "default")]
    assert caller.get(f"/api/runs/{world.a_run}/files/results.json").status_code == 200
    assert caller.get(f"/api/samples/{world.a_sample}/diff").status_code == 200
    assert caller.get(f"/api/samples/{world.a_sample}/branches/branch-0/messages/0").status_code == 200
    # the place B's 404 names exists: it is the project that hides it
    assert world.ada.get(f"/api/samples/{world.b_sample}/branches/branch-0/messages/0").status_code == 200


def test_a_bound_token_sees_only_its_project(world: World):
    both = {p["slug"] for p in world.bo.get("/api/projects").json()["items"]}
    assert both == {"default", "beta"}
    assert world.bo.get(f"/api/runs/{world.b_run}").status_code == 200
    bound = {"Authorization": f"Bearer {world.bo_token}"}
    assert world.anon.get(f"/api/runs/{world.b_run}", headers=bound).status_code == 404
    assert world.anon.get("/api/me", headers=bound).json()["projects"] == [
        {"slug": "default", "name": "default", "role": "viewer"}
    ]


def test_a_bound_token_reaches_nothing_account_wide(world: World):
    """What covers the whole account is refused to a token bound to a project (403): the owner's project
    requests (they name other projects), asking for a project, the GitHub App setup page (it asks GitHub with
    the owner's GitHub access) and the notification settings (every project's, and the email address)."""
    asked = world.bo.post(
        "/api/project-requests", json={"slug": "bo-secret", "name": "Secret", "reason": "not for CI"}
    )
    assert asked.status_code == 201, asked.text
    bound = {"Authorization": f"Bearer {world.bo_token}"}
    try:
        refused = [
            ("GET", "/api/project-requests", None),
            ("POST", "/api/project-requests", {"slug": "made-by-ci", "name": "Made by CI"}),
            ("GET", "/api/github/installations/9", None),
            ("POST", "/api/github/installations/9/link", {"project": "default", "repos": ["org/evals"]}),
            ("GET", "/api/notifications/prefs", None),
            ("PUT", "/api/notifications/prefs", {"email": "ci@example.com"}),
        ]
        for method, path, body in refused:
            response = world.anon.request(method, path, json=body, headers=bound)
            assert response.status_code == 403, (method, path, response.text)
            assert response.json()["detail"].startswith("a token bound to a project cannot"), response.text
        assert [r["slug"] for r in world.bo.get("/api/project-requests").json()["items"]] == ["bo-secret"]
        assert world.bo.get("/api/notifications/prefs").status_code == 200
        assert world.ada.get("/api/project-requests", params={"status": "pending"}).json()["total"] == 1
    finally:
        decided = world.ada.post(f"/api/project-requests/{asked.json()['id']}/decline", json={})
        assert decided.status_code == 200, decided.text


def test_a_bound_token_cannot_make_or_manage_tokens_beyond_its_project(world: World):
    """A token bound to A makes only tokens bound to A, and lists and revokes only those: a leaked CI token
    cannot become the owner's full access, nor a site admin's."""
    bound = {"Authorization": f"Bearer {world.bo_token}"}
    unbound = world.bo.post("/api/tokens", json={"name": "everything"}).json()
    for_beta = world.bo.post("/api/tokens", json={"name": "beta-only", "project": "beta"}).json()
    made = world.anon.post("/api/tokens", json={"name": "escape"}, headers=bound)
    assert made.status_code == 201 and made.json()["project"] == "default", made.text
    escaped = {"Authorization": f"Bearer {made.json()['token']}"}
    assert world.anon.get("/api/projects/beta", headers=escaped).status_code == 404
    assert world.anon.get(f"/api/runs/{world.b_run}", headers=escaped).status_code == 404
    other = world.anon.post("/api/tokens", json={"name": "b", "project": "beta"}, headers=bound)
    assert other.status_code == 404

    listed = world.anon.get("/api/tokens", headers=bound).json()["items"]
    assert {t["project"] for t in listed} == {"default"}
    assert {"everything", "beta-only"}.isdisjoint(t["name"] for t in listed)
    for token in (unbound, for_beta):
        assert world.anon.delete(f"/api/tokens/{token['id']}", headers=bound).status_code == 404
    names = {t["name"] for t in world.bo.get("/api/tokens").json()["items"]}
    assert {"everything", "beta-only", "escape"} <= names  # the session still sees and manages them all
    for token in (unbound, for_beta, made.json()):
        assert world.bo.delete(f"/api/tokens/{token['id']}").status_code == 204

    # a site admin's bound token: no site admin rights, and none for the tokens it makes either
    admin_bound = world.ada.post("/api/tokens", json={"name": "ada-a", "project": "default"}).json()
    as_admin = {"Authorization": f"Bearer {admin_bound['token']}"}
    assert world.anon.get("/api/admin/users", headers=as_admin).status_code == 403
    child = world.anon.post("/api/tokens", json={"name": "ada-escape"}, headers=as_admin).json()
    assert child["project"] == "default"
    as_child = {"Authorization": f"Bearer {child['token']}"}
    assert world.anon.get("/api/admin/users", headers=as_child).status_code == 403
    assert world.anon.get("/api/projects/beta", headers=as_child).status_code == 404
    for token in (child, admin_bound):
        assert world.ada.delete(f"/api/tokens/{token['id']}").status_code == 204


def test_site_admins_see_every_project(world: World):
    runs = world.ada.get("/api/runs", params={"status": "ready"}).json()
    assert {(r["slug"], r["project"]) for r in runs["items"]} == {
        (world.a_run, "default"),
        (world.b_run, "beta"),
    }
    assert world.ada.get("/api/runs", params={"project": "beta", "status": "ready"}).json()["total"] == 1
    commits = world.ada.get("/api/commits").json()["items"]
    assert sorted(c["project"] for c in commits) == ["beta", "default"]  # one sha, a commit per project
    prs = world.ada.get("/api/prs").json()["items"]
    assert sorted((p["project"], p["pr"]) for p in prs) == [("beta", 7), ("default", 7)]
    assert world.ada.get(f"/api/samples/{world.b_sample}").status_code == 200
    me = world.ada.get("/api/me").json()
    assert me["site_role"] == "site_admin" and {p["slug"] for p in me["projects"]} == {"default", "beta"}


def test_beta_members_cannot_see_default(world: World):
    assert world.bert.get(f"/api/runs/{world.a_run}").status_code == 404
    assert world.bert.get(f"/api/samples/{world.a_sample}").status_code == 404
    assert {r["slug"] for r in world.bert.get("/api/runs").json()["items"]} == {
        world.b_run,
        world.b_uploading,
    }
    assert world.bert.get(f"/api/comments/{world.a_comment}").status_code in (404, 405)
    assert world.bert.request("DELETE", f"/api/comments/{world.a_comment}").status_code == 404
