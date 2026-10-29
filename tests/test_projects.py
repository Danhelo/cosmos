"""Projects (docs/specs/01-projects.md): creating and changing projects, members, invites, repo links,
project requests in each PROJECT_CREATION mode, how an upload picks its project, quotas, repo-based
membership and the migration from a single-repo server."""

from __future__ import annotations

import hashlib
import json
from datetime import timedelta

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.pool import NullPool

from cosmos import auth, projects
from cosmos.github import RepoAccess
from cosmos.migrations import downgrade, upgrade
from cosmos.models import (
    Comment,
    Commit,
    Project,
    ProjectInvite,
    ProjectMember,
    ProjectRepo,
    Run,
    User,
)
from cosmos.worker import compact

API = "https://api.github.com"


def body_for(data: bytes, manifest: dict | None = None) -> dict:
    sha = hashlib.sha256(data).hexdigest()
    return {"manifest": manifest or {}, "files": [{"path": "results.json", "sha256": sha, "size": len(data)}]}


def announce(client: TestClient, data: bytes, manifest: dict | None = None, headers: dict | None = None):
    return client.post("/api/uploads", json=body_for(data, manifest), headers=headers)


def uploaded_to(db, response) -> str:
    assert response.status_code == 201, response.text
    run = db.scalar(select(Run).where(Run.slug == response.json()["run_slug"]))
    db.refresh(run)
    return db.get(Project, run.project_id).slug


# --- creating and changing projects ---------------------------------------------------------


def test_site_admins_create_projects(admin_client: TestClient, uploader_client: TestClient):
    body = {"slug": "lab", "name": "Lab", "description": "evals", "repos": ["https://github.com/Org/Lab.git"]}
    assert uploader_client.post("/api/projects", json=body).status_code == 403
    created = admin_client.post("/api/projects", json=body)
    assert created.status_code == 201, created.text
    project = created.json()
    assert project == {
        "slug": "lab",
        "name": "Lab",
        "description": "evals",
        "role": "admin",
        "runs": 0,
        "last_run_at": None,
        "bytes": 0,
        "url": "http://testserver/p/lab",
        "repos": [
            {
                "full_name": "Org/Lab",
                "default_branch": None,
                "active": True,
                "app_installed": False,
                "added_at": project["repos"][0]["added_at"],
            }
        ],
        "settings": {"repo_role": "uploader", "repo_admins_are_admins": False, "default_branch": None},
        "quota_bytes": None,
        "effective_quota_bytes": 20 * 1024**3,
        "created_at": project["created_at"],
    }
    assert admin_client.post("/api/projects", json=body).status_code == 409
    for slug in ("admin", "new", "-x", "UPPER", "a", "x" * 40):
        response = admin_client.post("/api/projects", json={**body, "slug": slug, "repos": []})
        assert response.status_code == 422, slug
    clash = admin_client.post("/api/projects", json={"slug": "lab2", "name": "x", "repos": ["org/lab"]})
    assert clash.status_code == 422 and "already linked to project lab" in clash.json()["detail"]


def test_project_list_and_detail(uploader_client: TestClient, admin_client: TestClient, make_project):
    make_project("hidden")
    items = uploader_client.get("/api/projects").json()["items"]
    assert [(p["slug"], p["role"]) for p in items] == [("default", "uploader")]
    assert uploader_client.get("/api/projects/default").json()["role"] == "uploader"
    assert uploader_client.get("/api/projects/hidden").status_code == 404
    assert {p["slug"] for p in admin_client.get("/api/projects").json()["items"]} == {"default", "hidden"}


def test_project_settings(new_client, admin_client: TestClient):
    boss = new_client("boss", "admin", "default")
    member = new_client("mia", "uploader", "default")
    assert member.patch("/api/projects/default", json={"name": "x"}).status_code == 403
    changed = boss.patch(
        "/api/projects/default",
        json={"name": "Default team", "description": "ours", "settings": {"repo_role": "viewer"}},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["name"] == "Default team" and changed.json()["settings"]["repo_role"] == "viewer"
    more = boss.patch("/api/projects/default", json={"settings": {"repo_admins_are_admins": True}}).json()
    assert more["settings"] == {"repo_role": "viewer", "repo_admins_are_admins": True, "default_branch": None}
    typo = boss.patch("/api/projects/default", json={"settings": {"repo_rol": "viewer"}})
    assert typo.status_code == 422 and "repo_rol" in typo.json()["detail"]
    bad = boss.patch("/api/projects/default", json={"settings": {"repo_role": "admin"}})
    assert bad.status_code == 422
    assert boss.patch("/api/projects/default", json={"quota_bytes": 5}).status_code == 403
    quota = admin_client.patch("/api/projects/default", json={"quota_bytes": 5}).json()
    assert quota["quota_bytes"] == 5 and quota["effective_quota_bytes"] == 5
    unlimited = admin_client.patch("/api/projects/default", json={"quota_bytes": 0}).json()
    assert unlimited["effective_quota_bytes"] is None
    reset = admin_client.patch("/api/projects/default", json={"quota_bytes": None}).json()
    assert reset["quota_bytes"] is None and reset["effective_quota_bytes"] == 20 * 1024**3


def test_deleting_a_project_hides_it_and_compact_purges_it(
    admin_client: TestClient, new_client, settings, db, make_project
):
    make_project("gone")
    boss = new_client("boss", "admin", "gone")
    slug = announce(boss, b'{"results": []}').json()["run_slug"]
    assert boss.delete("/api/projects/gone").status_code == 403
    assert admin_client.delete("/api/projects/gone").status_code == 204
    assert boss.get("/api/projects/gone").status_code == 404
    assert admin_client.get("/api/projects/gone").status_code == 404
    assert admin_client.get(f"/api/runs/{slug}").status_code == 404
    assert [p["slug"] for p in boss.get("/api/me").json()["projects"]] == []

    assert compact(settings).projects_purged == 0
    db.execute(text("UPDATE projects SET deleted_at = now() - interval '31 days' WHERE slug = 'gone'"))
    db.commit()
    assert compact(settings).projects_purged == 1
    assert db.scalar(select(Project).where(Project.slug == "gone")) is None
    assert db.scalar(select(Run).where(Run.slug == slug)) is None


# --- members and invites --------------------------------------------------------------------


def test_invites_and_members(new_client, make_user, db):
    boss = new_client("boss", "admin", "default")
    viewer = new_client("vic", "viewer", "default")
    assert viewer.post("/api/projects/default/invites", json={"github_login": "x"}).status_code == 403
    invited = boss.post("/api/projects/default/invites", json={"github_login": "NewBie", "role": "uploader"})
    assert invited.status_code == 201
    assert invited.json()["github_login"] == "newbie" and invited.json()["accepted_at"] is None
    listed = viewer.get("/api/projects/default/members").json()
    assert [i["github_login"] for i in listed["invites"]] == ["newbie"]
    assert {(m["user"]["login"], m["role"], m["source"]) for m in listed["items"]} == {
        ("boss", "admin", "invite"),
        ("vic", "viewer", "invite"),
    }
    # the invited login signs in for the first time
    newbie = new_client("newbie", None)
    me = newbie.get("/api/me").json()
    assert {(p["slug"], p["role"]) for p in me["projects"]} == {("default", "uploader")}
    assert boss.get("/api/projects/default/members").json()["invites"] == []

    # someone who signed in before becomes a member at once
    make_user("olga", "user")
    now = boss.post("/api/projects/default/invites", json={"github_login": "olga", "role": "viewer"}).json()
    assert now["accepted_at"] is not None
    olga = db.scalar(select(User).where(User.login == "olga"))
    assert db.get(ProjectMember, (1, olga.id)).role == "viewer"

    patched = boss.patch(f"/api/projects/default/members/{olga.id}", json={"role": "uploader"})
    assert patched.status_code == 200 and patched.json()["role"] == "uploader"
    boss_id = db.scalar(select(User.id).where(User.login == "boss"))
    assert boss.patch(f"/api/projects/default/members/{boss_id}", json={"role": "viewer"}).status_code == 400
    assert boss.delete(f"/api/projects/default/members/{boss_id}").status_code == 400
    assert boss.patch("/api/projects/default/members/9999", json={"role": "viewer"}).status_code == 404
    assert boss.delete(f"/api/projects/default/members/{olga.id}").status_code == 204
    db.expire_all()
    assert db.get(ProjectMember, (1, olga.id)) is None
    assert db.scalar(select(ProjectInvite).where(ProjectInvite.github_login == "olga")) is None

    pending = boss.post("/api/projects/default/invites", json={"github_login": "later"}).json()
    assert boss.delete(f"/api/projects/default/invites/{pending['id']}").status_code == 204
    assert boss.delete(f"/api/projects/default/invites/{pending['id']}").status_code == 404
    assert boss.post("/api/projects/default/invites", json={"github_login": "bad login!"}).status_code == 422


def test_repo_members_can_be_reroled_but_not_removed(new_client, make_user, db):
    boss = new_client("boss", "admin", "default")
    rex = make_user("rex", "user")
    db.add(ProjectMember(project_id=1, user_id=rex.id, role="uploader", source="repo"))
    db.commit()
    assert boss.delete(f"/api/projects/default/members/{rex.id}").status_code == 409
    assert boss.patch(f"/api/projects/default/members/{rex.id}", json={"role": "viewer"}).status_code == 200
    db.expire_all()
    member = db.get(ProjectMember, (1, rex.id))
    assert (member.role, member.source) == ("viewer", "repo")


def test_dev_login_roles(new_client, make_project):
    make_project("lab")
    site = new_client("sam", "admin").get("/api/me").json()
    assert site["site_role"] == "site_admin" and site["role"] == "admin"
    lab_admin = new_client("lea", "admin", "lab").get("/api/me").json()
    assert lab_admin["site_role"] == "user" and lab_admin["projects"] == [
        {"slug": "lab", "name": "lab", "role": "admin"}
    ]
    fresh = new_client("fred", None).get("/api/me").json()
    assert fresh["projects"] == [{"slug": "default", "name": "default", "role": "uploader"}]
    with TestClient(new_client().app) as client:
        response = client.get(
            "/auth/dev-login", params={"login": "x", "project": "nope"}, follow_redirects=False
        )
        assert response.status_code == 400


def test_me_role_for_a_project(new_client, make_project):
    make_project("lab")
    client = new_client("mo", "viewer", "lab")
    new_client("mo", "uploader", "default")
    assert client.get("/api/me").json()["role"] == "uploader"
    assert client.get("/api/me", params={"project": "lab"}).json()["role"] == "viewer"
    assert client.get("/api/me", params={"project": "nope"}).json()["role"] is None


# --- repo links -----------------------------------------------------------------------------


def test_repo_links(new_client, make_user, make_project, db, settings):
    make_project("other", repos=("org/taken",))
    boss = new_client("boss", "admin", "default")
    added = boss.post("/api/projects/default/repos", json={"full_name": "github.com/org/one"})
    assert added.status_code == 201
    assert [r["full_name"] for r in added.json()["items"]] == ["org/one"]
    assert boss.post("/api/projects/default/repos", json={"full_name": "ORG/one"}).status_code == 409
    taken = boss.post("/api/projects/default/repos", json={"full_name": "org/taken"})
    assert (
        taken.status_code == 422
        and taken.json()["detail"] == "org/taken is already linked to another project"
    )
    assert boss.post("/api/projects/default/repos", json={"full_name": "not a repo"}).status_code == 422

    reader = make_user("rita", "user", access_checked_at=auth.utcnow())
    db.add(ProjectMember(project_id=1, user_id=reader.id, role="uploader", source="repo"))
    db.commit()
    removed = boss.request("DELETE", "/api/projects/default/repos", json={"full_name": "org/one"})
    assert removed.status_code == 200 and removed.json()["items"] == []
    db.expire_all()
    assert db.get(ProjectMember, (1, reader.id)) is None
    assert db.get(User, reader.id).access_checked_at is None
    missing = boss.request("DELETE", "/api/projects/default/repos", json={"full_name": "org/one"})
    assert missing.status_code == 404


def test_adding_a_repo_checks_that_the_caller_can_read_it(make_app, settings, make_user, db):
    custom = settings.model_copy(update={"dev_login": False})
    boss = make_user("boss", "admin", "default", gh_token_enc=auth.encrypt_token(custom, "gho_boss"))
    boss.access_checked_at = auth.utcnow()
    db.commit()
    with TestClient(make_app(custom)) as client, respx.mock() as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, boss))
        db.commit()
        router.get(f"{API}/repos/org/secret").respond(404)
        router.get(f"{API}/repos/org/open").respond(
            200,
            json={
                "full_name": "Org/Open",
                "id": 77,
                "default_branch": "trunk",
                "permissions": {"admin": False},
            },
        )
        refused = client.post("/api/projects/default/repos", json={"full_name": "org/secret"})
        assert refused.status_code == 422 and "cannot read org/secret" in refused.json()["detail"]
        ok = client.post("/api/projects/default/repos", json={"full_name": "org/open"})
        assert ok.status_code == 201, ok.text
        assert ok.json()["items"][0] | {"added_at": None} == {
            "full_name": "Org/Open",
            "default_branch": "trunk",
            "active": True,
            "app_installed": False,
            "added_at": None,
        }
    link = db.scalar(select(ProjectRepo).where(ProjectRepo.full_name == "Org/Open"))
    assert link.github_repo_id == 77


# --- repo-based membership ------------------------------------------------------------------


def test_repo_role_and_repo_admins(db, make_user, make_project):
    project = make_project("lab", repos=("org/lab",))
    user = make_user("rae", "user")
    projects.apply_repo_access(db, user, {project.id: RepoAccess("org/lab", admin=True)})
    db.commit()
    assert db.get(ProjectMember, (project.id, user.id)).role == "uploader"

    db.delete(db.get(ProjectMember, (project.id, user.id)))
    project.settings = {"repo_role": "viewer", "repo_admins_are_admins": True}
    db.commit()
    projects.apply_repo_access(db, user, {project.id: RepoAccess("org/lab", admin=True)})
    db.commit()
    assert db.get(ProjectMember, (project.id, user.id)).role == "admin"

    projects.grant(db, project.id, user.id, "viewer")  # an invite wins over the repo-derived role
    projects.apply_repo_access(db, user, {})
    db.commit()
    member = db.get(ProjectMember, (project.id, user.id))
    assert (member.role, member.source) == ("viewer", "invite")


@pytest.mark.parametrize(("minutes", "rechecked"), [(5, True), (60, False)])
def test_access_is_rechecked_after_access_check_minutes(
    make_app, settings, make_user, db, minutes, rechecked
):
    custom = settings.model_copy(update={"access_check_minutes": minutes})
    db.add(ProjectRepo(project_id=1, full_name="org/repo"))
    user = make_user("rob", "user", gh_token_enc=auth.encrypt_token(custom, "gho_rob"))
    db.add(ProjectMember(project_id=1, user_id=user.id, role="uploader", source="repo"))
    user.access_checked_at = auth.utcnow() - timedelta(minutes=10)
    db.commit()
    with TestClient(make_app(custom)) as client, respx.mock(assert_all_called=False) as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, user))
        db.commit()
        route = router.get(f"{API}/repos/org/repo").respond(200, json={"full_name": "org/repo"})
        assert client.get("/api/me").status_code == 200
    assert route.called is rechecked


def test_new_repo_access_is_found_at_the_next_check(make_app, settings, make_user, make_project, db):
    lab = make_project("lab", repos=("org/lab",))
    user = make_user("ria", "user", gh_token_enc=auth.encrypt_token(settings, "gho_ria"))
    with TestClient(make_app(settings)) as client, respx.mock() as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, settings, user))
        db.commit()
        router.get(f"{API}/repos/org/lab").respond(200, json={"full_name": "org/lab"})
        me = client.get("/api/me").json()
    assert me["projects"] == [{"slug": "lab", "name": "lab", "role": "uploader"}]
    assert db.get(ProjectMember, (lab.id, user.id)).source == "repo"


# --- project requests -----------------------------------------------------------------------

REQUEST = {"slug": "team-x", "name": "Team X", "repos": ["org/x"], "reason": "our evals"}


def test_request_and_approve(new_client, admin_client: TestClient, db):
    uli = new_client("uli", "uploader")
    olga = new_client("olga", "uploader")
    created = uli.post("/api/project-requests", json=REQUEST)
    assert created.status_code == 201, created.text
    request = created.json()
    assert (request["status"], request["slug"], request["repos"], request["project"]) == (
        "pending",
        "team-x",
        ["org/x"],
        None,
    )
    assert request["requested_by"]["login"] == "uli"
    assert [r["id"] for r in uli.get("/api/project-requests").json()["items"]] == [request["id"]]
    assert olga.get("/api/project-requests").json()["items"] == []
    assert [r["id"] for r in admin_client.get("/api/project-requests").json()["items"]] == [request["id"]]
    assert admin_client.get("/api/project-requests", params={"status": "declined"}).json()["items"] == []
    assert admin_client.get("/api/me").json()["pending_requests"] == 1
    assert uli.get("/api/me").json()["pending_requests"] is None

    assert uli.post(f"/api/project-requests/{request['id']}/approve", json={}).status_code == 403
    assert olga.post(f"/api/project-requests/{request['id']}/decline", json={}).status_code == 403
    assert uli.post("/api/project-requests", json=REQUEST).status_code == 409  # one pending per slug

    approved = admin_client.post(f"/api/project-requests/{request['id']}/approve", json={"name": "Team X!"})
    assert approved.status_code == 201, approved.text
    project = approved.json()
    assert (project["slug"], project["name"], [r["full_name"] for r in project["repos"]]) == (
        "team-x",
        "Team X!",
        ["org/x"],
    )
    assert uli.get("/api/projects/team-x").json()["role"] == "admin"
    mine = uli.get("/api/project-requests").json()["items"][0]
    assert (mine["status"], mine["project"], mine["decided_by"]["login"]) == ("approved", "team-x", "ada")
    assert admin_client.post(f"/api/project-requests/{request['id']}/approve", json={}).status_code == 409
    assert admin_client.get("/api/me").json()["pending_requests"] == 0
    assert uli.post("/api/project-requests", json=REQUEST).status_code == 409  # the slug is taken now
    assert admin_client.post("/api/project-requests/9999/approve", json={}).status_code == 404


def test_decline_and_ask_again(uploader_client: TestClient, admin_client: TestClient):
    first = uploader_client.post("/api/project-requests", json=REQUEST).json()
    declined = admin_client.post(f"/api/project-requests/{first['id']}/decline", json={"note": " too big "})
    assert declined.status_code == 200
    assert (declined.json()["status"], declined.json()["note"]) == ("declined", "too big")
    assert admin_client.post(f"/api/project-requests/{first['id']}/decline", json={}).status_code == 409
    again = uploader_client.post("/api/project-requests", json=REQUEST)
    assert again.status_code == 201 and again.json()["status"] == "pending"
    statuses = [r["status"] for r in uploader_client.get("/api/project-requests").json()["items"]]
    assert statuses == ["pending", "declined"]


def test_request_validation(uploader_client: TestClient, new_client, make_project, db):
    make_project("other", repos=("org/taken",))
    assert uploader_client.post("/api/project-requests", json={**REQUEST, "slug": "api"}).status_code == 422
    assert uploader_client.post("/api/project-requests", json={**REQUEST, "slug": "other"}).status_code == 409
    assert (
        uploader_client.post("/api/project-requests", json={**REQUEST, "reason": "x" * 2001}).status_code
        == 422
    )
    hidden = uploader_client.post("/api/project-requests", json={**REQUEST, "repos": ["org/taken"]})
    assert (
        hidden.status_code == 422
        and hidden.json()["detail"] == "org/taken is already linked to another project"
    )
    member = new_client("oz", "viewer", "other")
    named = member.post("/api/project-requests", json={**REQUEST, "repos": ["org/taken"]})
    assert (
        named.status_code == 422 and named.json()["detail"] == "org/taken is already linked to project other"
    )


def test_request_repos_must_be_readable(make_app, settings, make_user, db):
    custom = settings.model_copy(update={"dev_login": False})
    user = make_user("gina", "user", gh_token_enc=auth.encrypt_token(custom, "gho_gina"))
    user.access_checked_at = auth.utcnow()
    db.commit()
    with TestClient(make_app(custom)) as client, respx.mock() as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, user))
        db.commit()
        router.get(f"{API}/repos/org/x").respond(404)
        router.get(f"{API}/repos/org/y").respond(200, json={"full_name": "Org/Y"})
        refused = client.post("/api/project-requests", json=REQUEST)
        assert refused.status_code == 422 and "cannot read org/x" in refused.json()["detail"]
        ok = client.post("/api/project-requests", json={**REQUEST, "repos": ["org/y"]})
        assert ok.status_code == 201 and ok.json()["repos"] == ["Org/Y"]
        router.get(f"{API}/repos/org/z").mock(side_effect=httpx.ConnectError("down"))
        down = client.post("/api/project-requests", json={**REQUEST, "slug": "team-z", "repos": ["org/z"]})
        assert down.status_code == 502


def test_request_modes(make_app, settings, db):
    with TestClient(make_app(settings.model_copy(update={"project_creation": "admin"}))) as client:
        client.get("/auth/dev-login", params={"login": "uli", "role": "uploader"}, follow_redirects=False)
        refused = client.post("/api/project-requests", json=REQUEST)
        assert refused.status_code == 403 and "only site admins" in refused.json()["detail"]
        assert client.get("/api/me").json()["project_creation"] == "admin"
    with TestClient(make_app(settings.model_copy(update={"project_creation": "open"}))) as client:
        client.get("/auth/dev-login", params={"login": "uli", "role": "uploader"}, follow_redirects=False)
        opened = client.post("/api/project-requests", json=REQUEST)
        assert opened.status_code == 201
        assert (opened.json()["status"], opened.json()["project"]) == ("approved", "team-x")
        assert opened.json()["note"] == "approved automatically"
        assert client.get("/api/projects/team-x").json()["role"] == "admin"


def test_request_notifies_the_admin_webhook(make_app, settings):
    custom = settings.model_copy(update={"admin_webhook_url": "https://hooks.example/cosmos"})
    with TestClient(make_app(custom)) as client, respx.mock() as router:
        hook = router.post("https://hooks.example/cosmos").respond(200)
        client.get("/auth/dev-login", params={"login": "uli", "role": "uploader"}, follow_redirects=False)
        assert (
            client.post("/api/project-requests", json={**REQUEST, "name": "<!channel> X"}).status_code == 201
        )
    assert hook.call_count == 1
    sent = json.loads(hook.calls[0].request.content)
    assert sent["event"] == "project_request" and sent["slug"] == "team-x"
    assert "uli asks for the project team-x" in sent["text"] and "<!channel>" not in sent["text"]
    assert "http://testserver/admin/projects" in sent["text"]


def test_a_failing_webhook_does_not_fail_the_request(make_app, settings):
    custom = settings.model_copy(update={"admin_webhook_url": "https://hooks.example/cosmos"})
    with TestClient(make_app(custom)) as client, respx.mock() as router:
        router.post("https://hooks.example/cosmos").mock(side_effect=httpx.ConnectError("down"))
        client.get("/auth/dev-login", params={"login": "uli", "role": "uploader"}, follow_redirects=False)
        assert client.post("/api/project-requests", json=REQUEST).status_code == 201


# --- uploads: which project, and quotas -----------------------------------------------------


def test_upload_picks_the_project(new_client, make_project, make_user, make_token, bearer, db):
    make_project("beta")
    make_project("gamma")
    uli = new_client("uli", "uploader")
    data = b'{"results": []}'
    assert uploaded_to(db, announce(uli, data)) == "default"  # the only project uli can upload to

    new_client("uli", "uploader", "beta")
    new_client("uli", "viewer", "gamma")
    ambiguous = announce(uli, data)
    assert ambiguous.status_code == 422
    assert ambiguous.json()["detail"] == "say which project: --project (you can upload to default, beta)"
    assert uploaded_to(db, announce(uli, data, {"project": "beta"})) == "beta"
    assert announce(uli, data, {"project": "gamma"}).status_code == 403
    assert announce(uli, data, {"project": "nope"}).status_code == 404

    user = db.scalar(select(User).where(User.login == "uli"))
    token = make_token(user, "upload", project="beta")
    assert uploaded_to(db, announce(new_client(), data, headers=bearer(token))) == "beta"
    mismatch = announce(new_client(), data, {"project": "default"}, headers=bearer(token))
    assert mismatch.status_code == 422 and "bound to project beta" in mismatch.json()["detail"]

    nobody = new_client("vic", "viewer")
    assert announce(nobody, data).status_code == 403


def test_upload_tokens_must_be_bound(uploader_client: TestClient, db):
    unbound = uploader_client.post("/api/tokens", json={"name": "ci", "scope": "upload"})
    assert unbound.status_code == 422 and "project" in unbound.json()["detail"]
    bound = uploader_client.post("/api/tokens", json={"name": "ci", "scope": "upload", "project": "default"})
    assert bound.status_code == 201 and bound.json()["project"] == "default"
    assert uploader_client.post("/api/tokens", json={"name": "x", "project": "nope"}).status_code == 404
    listed = uploader_client.get("/api/tokens").json()["items"]
    assert [(t["name"], t["project"]) for t in listed] == [("ci", "default")]


def test_quota(new_client, admin_client: TestClient, make_project, db):
    make_project("tiny", quota_bytes=20)
    uli = new_client("uli", "uploader", "tiny")
    first = announce(uli, b"x" * 15, {"project": "tiny"})
    assert first.status_code == 201
    over = announce(uli, b"y" * 15, {"project": "tiny"})
    assert over.status_code == 507 and over.json()["detail"] == "project tiny is over its storage quota"
    again = announce(uli, b"x" * 15, {"project": "tiny", "name": "again"})  # the same blob counts once
    assert again.status_code == 201
    assert uli.get("/api/projects/tiny").json()["bytes"] == 15

    # a PUT is refused too once the project is over its (lowered) quota
    slug, sha = again.json()["run_slug"], hashlib.sha256(b"x" * 15).hexdigest()
    admin_client.patch("/api/projects/tiny", json={"quota_bytes": 10})
    put = uli.put(f"/api/uploads/{slug}/blobs/{sha}", content=b"x" * 15)
    assert put.status_code == 507
    admin_client.patch("/api/projects/tiny", json={"quota_bytes": 0})
    assert uli.put(f"/api/uploads/{slug}/blobs/{sha}", content=b"x" * 15).status_code == 204


def test_blobs_count_once_per_project_that_references_them(new_client, make_project, upload_run, mockrun_dir):
    make_project("beta")
    uli = new_client("uli", "uploader")
    new_client("uli", "uploader", "beta")
    upload_run(uli, mockrun_dir, {"sha": "abcdef1", "project": "default"})
    upload_run(uli, mockrun_dir, {"sha": "abcdef1", "project": "default"})
    upload_run(uli, mockrun_dir, {"sha": "abcdef1", "project": "beta"})
    total = sum(p.stat().st_size for p in mockrun_dir.rglob("*") if p.is_file())
    sizes = {p["slug"]: p["bytes"] for p in uli.get("/api/projects").json()["items"]}
    assert sizes == {"default": total, "beta": total}


# --- the migration --------------------------------------------------------------------------


@pytest.fixture
def scratch_url(pg_url: str):
    url = make_url(pg_url)
    admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT", poolclass=NullPool)
    name = "cosmos_migration_test"
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError:
        pytest.skip("cannot create a scratch database")
    yield url.set(database=name).render_as_string(hide_password=False)
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)"))


V1_ROWS = """
INSERT INTO users (login, role, access_checked_at) VALUES
  ('ada', 'admin', now()), ('uli', 'uploader', now()), ('vera', 'viewer', NULL), ('friend', 'uploader', NULL);
INSERT INTO commits (sha, short_sha, pr) VALUES ('abc1234def', 'abc1234', 22);
INSERT INTO runs (slug, name, status, commit_id, uploader_id) VALUES ('run00001', 'r', 'ready', 1, 2);
INSERT INTO comments (author_id, target_type, target_id, run_id, body) VALUES (2, 'run', 'run00001', 1, 'hi');
INSERT INTO api_tokens (user_id, name, prefix, token_hash, scope) VALUES
  (2, 'ci', 'aaaaaaaa', 'h1', 'upload'), (2, 'laptop', 'bbbbbbbb', 'h2', 'full');
"""


def test_migration_moves_a_v1_server_into_its_first_project(scratch_url: str, monkeypatch):
    monkeypatch.setenv("COSMOS_ACCESS_REPO", "Danhelo/ma-auto-evals")
    monkeypatch.setenv("COSMOS_ALLOWED_LOGINS", "friend")
    monkeypatch.delenv("COSMOS_ADMIN_LOGINS", raising=False)
    upgrade(scratch_url, "0004")
    engine = create_engine(scratch_url, poolclass=NullPool)
    with engine.begin() as conn:
        for statement in V1_ROWS.strip().split(";"):
            if statement.strip():
                conn.execute(text(statement))

    upgrade(scratch_url)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT id, slug, name FROM projects")).all() == [
            (1, "ma-auto-evals", "ma-auto-evals")
        ]
        assert conn.execute(text("SELECT project_id, full_name FROM project_repos")).all() == [
            (1, "Danhelo/ma-auto-evals")
        ]
        roles = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
        assert roles == {"ada": "site_admin", "uli": "user", "vera": "user", "friend": "user"}
        members = conn.execute(
            text(
                "SELECT u.login, m.role::text, m.source::text, m.checked_at IS NOT NULL FROM project_members m "
                "JOIN users u ON u.id = m.user_id ORDER BY u.login"
            )
        ).all()
        assert members == [
            ("ada", "admin", "repo", True),
            ("friend", "uploader", "invite", False),
            ("uli", "uploader", "repo", True),
            ("vera", "viewer", "repo", False),
        ]
        for table in ("runs", "commits", "comments"):
            assert conn.execute(text(f"SELECT DISTINCT project_id FROM {table}")).scalars().all() == [1]
        tokens = dict(conn.execute(text("SELECT name, project_id FROM api_tokens")).all())
        assert tokens == {"ci": 1, "laptop": None}

    downgrade(scratch_url, "0004")
    with engine.connect() as conn:
        roles = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
        assert roles == {"ada": "admin", "uli": "uploader", "vera": "viewer", "friend": "uploader"}
        assert conn.execute(text("SELECT to_regclass('projects')")).scalar() is None
        assert conn.execute(text("SELECT count(*) FROM runs")).scalar() == 1

    upgrade(scratch_url)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO projects (slug, name) VALUES ('second', 'second')"))
    with pytest.raises(RuntimeError, match="exactly one project"):
        downgrade(scratch_url, "0004")
    engine.dispose()


def test_migration_without_access_repo_names_the_first_project_default(scratch_url: str, monkeypatch):
    monkeypatch.delenv("COSMOS_ACCESS_REPO", raising=False)
    upgrade(scratch_url)
    engine = create_engine(scratch_url, poolclass=NullPool)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT slug FROM projects")).scalars().all() == ["default"]
        assert conn.execute(text("SELECT count(*) FROM project_repos")).scalar() == 0
    engine.dispose()


def test_ensure_first_project(db, settings):
    db.execute(text("DELETE FROM projects"))
    db.commit()
    created = projects.ensure_first_project(db, settings.model_copy(update={"access_repo": "org/My_Evals"}))
    assert (created.slug, created.name, [r.full_name for r in created.repos]) == (
        "my-evals",
        "My_Evals",
        ["org/My_Evals"],
    )
    assert projects.ensure_first_project(db, settings) is None


def test_rows_carry_their_project(db, uploader_client: TestClient):
    slug = announce(uploader_client, b"{}", {"sha": "abc1234"}).json()["run_slug"]
    assert db.scalar(select(Run.project_id).where(Run.slug == slug)) == 1
    assert db.scalar(select(Commit.project_id).where(Commit.sha == "abc1234")) == 1
    comment = uploader_client.post(
        "/api/comments", json={"target_type": "run", "target_id": slug, "body": "x"}
    )
    assert comment.status_code == 201 and comment.json()["project"] == "default"
    assert db.scalar(select(Comment.project_id).where(Comment.id == comment.json()["id"])) == 1


def test_project_admins_manage_their_runs_and_comments(new_client, make_project):
    make_project("beta")
    uli = new_client("uli", "uploader")
    boss = new_client("boss", "admin", "default")
    outsider = new_client("otto", "admin", "beta")
    slug = announce(uli, b"{}").json()["run_slug"]
    comment = uli.post("/api/comments", json={"target_type": "run", "target_id": slug, "body": "mine"}).json()

    assert uli.delete(f"/api/runs/{slug}").status_code == 403
    assert uli.post(f"/api/runs/{slug}/pin").status_code == 200
    assert outsider.delete(f"/api/runs/{slug}").status_code == 404
    edited = boss.patch(f"/api/comments/{comment['id']}", json={"body": "moderated"})
    assert edited.status_code == 200 and edited.json()["body"] == "moderated"
    assert outsider.patch(f"/api/comments/{comment['id']}", json={"body": "x"}).status_code == 404

    assert boss.delete(f"/api/runs/{slug}").status_code == 204
    assert uli.get(f"/api/runs/{slug}").status_code == 404
    assert [r["slug"] for r in boss.get("/api/runs", params={"deleted": "true"}).json()["items"]] == [slug]
    assert uli.get("/api/runs", params={"deleted": "true"}).status_code == 403
    assert outsider.get("/api/runs", params={"deleted": "true"}).json()["items"] == []
    assert boss.post(f"/api/runs/{slug}/restore").status_code == 200
    assert uli.get(f"/api/runs/{slug}").status_code == 200
