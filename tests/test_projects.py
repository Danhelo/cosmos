"""Projects (docs/specs/01-projects.md): creating and changing projects, members, invites, repo links,
project requests in each PROJECT_CREATION mode, how an upload picks its project, quotas, repo-based
membership and the migration from a single-repo server."""

from __future__ import annotations

import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import httpx
import pytest
import respx
from conftest import FIXTURES, dev_login, upload
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from cosmos import auth, projects
from cosmos.api.app import create_app
from cosmos.config import Settings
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
from cosmos.worker import compact, reindex, run_worker

KEY = "test-secret-key-at-least-32-characters"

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
                "ci": {"upload": True, "check_run": True, "comment": False, "pin_on_merge": True},
                "added_at": project["repos"][0]["added_at"],
            }
        ],
        "github_app": None,
        "settings": {
            "repo_role": "uploader",
            "repo_admins_are_admins": False,
            "default_branch": None,
            "grid": None,
            "health": None,
            "feedback_share_slug": False,
            "sharing": {"enabled": False, "max_days": 30},
            "notify_webhook_url": None,
            "agents": {"on_run_ready": None},
            "live": {"visible_to_agents": False},
            "reports": {"scripts": True},
        },
        "quota_bytes": None,
        "effective_quota_bytes": 20 * 1024**3,
        "created_at": project["created_at"],
    }
    members = admin_client.get("/api/projects/lab/members").json()["items"]
    assert [(m["user"]["login"], m["role"], m["source"]) for m in members] == [("ada", "admin", "invite")]
    assert admin_client.post("/api/projects", json=body).status_code == 409
    for slug in ("admin", "new", "-x", "UPPER", "a", "x" * 40):
        response = admin_client.post("/api/projects", json={**body, "slug": slug, "repos": []})
        assert response.status_code == 422, slug
    clash = admin_client.post("/api/projects", json={"slug": "lab2", "name": "x", "repos": ["org/lab"]})
    assert clash.status_code == 422 and "already linked to project lab" in clash.json()["detail"]


def test_project_list_and_detail(uploader_client: TestClient, admin_client: TestClient, make_project):
    make_project("hidden", name="A hidden one")
    items = uploader_client.get("/api/projects").json()["items"]
    assert [(p["slug"], p["role"]) for p in items] == [("default", "uploader")]
    assert uploader_client.get("/api/projects/default").json()["role"] == "uploader"
    assert uploader_client.get("/api/projects/hidden").status_code == 404
    listed = [p["slug"] for p in admin_client.get("/api/projects").json()["items"]]
    assert listed == ["default", "hidden"]  # oldest first, as in /api/me
    assert [p["slug"] for p in admin_client.get("/api/me").json()["projects"]] == listed


def test_project_grid_setting(new_client, uploader_client: TestClient):
    boss = new_client("boss", "admin", "default")
    grid = {"rows": "task", "cols": "model"}
    saved = boss.patch("/api/projects/default", json={"settings": {"grid": grid}})
    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"]["grid"] == grid and saved.json()["settings"]["repo_role"] == "uploader"
    # any member reads it (the run page lays out its grid with it)
    assert uploader_client.get("/api/projects/default").json()["settings"]["grid"] == grid
    for bad in (
        {"rows": "task", "cols": "task"},
        {"rows": "task"},
        {"rows": "solver", "cols": "model"},
        {"rows": "task", "cols": "model", "extra": 1},
    ):
        refused = boss.patch("/api/projects/default", json={"settings": {"grid": bad}})
        assert refused.status_code == 422 and "settings.grid" in refused.json()["detail"], bad
    assert boss.get("/api/projects/default").json()["settings"]["grid"] == grid
    reset = boss.patch("/api/projects/default", json={"settings": {"grid": None}})
    assert reset.json()["settings"]["grid"] is None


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
    assert more["settings"] == {
        "repo_role": "viewer",
        "repo_admins_are_admins": True,
        "default_branch": None,
        "grid": None,
        "health": None,
        "feedback_share_slug": False,
        "sharing": {"enabled": False, "max_days": 30},
        "notify_webhook_url": None,
        "agents": {"on_run_ready": None},
        "live": {"visible_to_agents": False},
        "reports": {"scripts": True},
    }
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


def test_allowed_logins_open_the_first_project_and_no_other(make_app, settings, make_user, make_project, db):
    """ALLOWED_LOGINS belong to the project the migration created; once it is deleted (or purged) they open
    nothing, rather than the next oldest project, which is another team's."""
    custom = settings.model_copy(update={"allowed_logins": "carol"})
    make_project("team-b")
    carol = make_user("carol", "user")
    with TestClient(make_app(custom)) as client:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, carol))
        db.commit()
        items = client.get("/api/projects").json()["items"]
        assert [(p["slug"], p["role"]) for p in items] == [("default", "uploader")]

        db.execute(text("UPDATE projects SET deleted_at = now() WHERE slug = 'default'"))
        db.commit()
        assert client.get("/api/projects").json()["items"] == []
        assert client.get("/api/projects/team-b").status_code == 404
        newcomer = TestClient(client.app)
        dev_login = newcomer.get("/auth/dev-login", params={"login": "nina"}, follow_redirects=False)
        assert dev_login.status_code == 302
        assert newcomer.get("/api/me").json()["projects"] == []  # dev logins do not move either

        db.execute(text("DELETE FROM projects WHERE slug = 'default'"))
        db.commit()
        assert client.get("/api/projects").json()["items"] == []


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


def test_adding_a_repo_checks_that_the_caller_can_read_it(make_app, settings, make_user, make_project, db):
    make_project("acme", repos=("acme/private-evals",))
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
                "permissions": {"admin": False, "push": True},
            },
        )
        router.get(f"{API}/repos/org/readonly").respond(
            200, json={"full_name": "org/readonly", "private": True, "permissions": {"pull": True}}
        )
        reader = client.post("/api/projects/default/repos", json={"full_name": "org/readonly"})
        assert reader.status_code == 422 and "takes push access" in reader.json()["detail"]
        refused = client.post("/api/projects/default/repos", json={"full_name": "org/secret"})
        assert refused.status_code == 422 and "cannot read org/secret" in refused.json()["detail"]
        router.get(f"{API}/repos/acme/private-evals").respond(404)
        hidden = client.post("/api/projects/default/repos", json={"full_name": "acme/private-evals"})
        assert hidden.status_code == 422 and "cannot read acme/private-evals" in hidden.json()["detail"]
        ok = client.post("/api/projects/default/repos", json={"full_name": "org/open"})
        assert ok.status_code == 201, ok.text
        assert ok.json()["items"][0] | {"added_at": None} == {
            "full_name": "Org/Open",
            "default_branch": "trunk",
            "active": True,
            "app_installed": False,
            "ci": {"upload": True, "check_run": True, "comment": False, "pin_on_merge": True},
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


def test_access_check_minutes_is_1_to_1440(monkeypatch):
    monkeypatch.delenv("COSMOS_ACCESS_CHECK_MINUTES", raising=False)
    assert Settings(secret_key=KEY).access_check_minutes == 60
    monkeypatch.setenv("COSMOS_ACCESS_CHECK_MINUTES", "1440")
    assert Settings(secret_key=KEY).access_check_minutes == 1440
    assert Settings(secret_key=KEY, access_check_minutes=1).access_check_minutes == 1
    for minutes in (0, -1, 1441):
        with pytest.raises(ValidationError):
            Settings(secret_key=KEY, access_check_minutes=minutes)
    monkeypatch.setenv("COSMOS_ACCESS_CHECK_MINUTES", "0")
    with pytest.raises(ValidationError):
        Settings(secret_key=KEY)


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


def test_repo_roles_follow_the_repo_and_the_settings(new_client, db, make_user, make_project):
    """The role a repo link gives is derived again at every check, and when the settings change, unless
    a project admin set it: that role wins, and outlives lost repo access."""
    project = make_project("lab", repos=("org/lab",))
    boss = new_client("boss", "admin", "lab")
    boss.patch("/api/projects/lab", json={"settings": {"repo_admins_are_admins": True}})
    rae, ron = make_user("rae", "user"), make_user("ron", "user")

    def role(user) -> str | None:
        db.expire_all()
        member = db.get(ProjectMember, (project.id, user.id))
        return member.role if member else None

    def check(user, admin: bool) -> str | None:
        db.expire_all()  # as in a new request: the settings the API changed
        projects.apply_repo_access(db, user, {project.id: RepoAccess("org/lab", admin=admin)})
        db.commit()
        return role(user)

    assert check(rae, admin=True) == "admin"
    assert check(rae, admin=False) == "uploader"  # no longer a repo admin, no longer a project admin
    assert check(ron, admin=False) == "uploader"

    settings = {"repo_role": "viewer", "repo_admins_are_admins": False}
    assert boss.patch("/api/projects/lab", json={"settings": settings}).status_code == 200
    assert role(ron) == "viewer"  # at once, and re-checked at the next request
    assert db.get(User, ron.id).access_checked_at is None
    assert check(ron, admin=True) == "viewer"

    boss.patch("/api/projects/lab", json={"settings": {"repo_admins_are_admins": True}})
    assert check(rae, admin=True) == "admin"
    assert boss.patch(f"/api/projects/lab/members/{rae.id}", json={"role": "viewer"}).status_code == 200
    assert check(rae, admin=True) == "viewer"  # the project admin's choice wins over the repo admin right
    boss.patch("/api/projects/lab", json={"settings": {"repo_role": "uploader"}})
    assert (role(rae), role(ron)) == ("viewer", "uploader")
    projects.apply_repo_access(db, rae, {})
    db.commit()
    assert role(rae) is None
    assert check(rae, admin=True) == "viewer"  # access lost and regained: the role is still theirs


def github(router, answers: dict[str, int]):
    """Answer GET /repos/<name> for each linked repo with the status in `answers` (which a test may change);
    returns the routes by name."""

    def answer(name: str):
        def respond(request: httpx.Request) -> httpx.Response:
            status = answers[name]
            return httpx.Response(status, json={"full_name": name} if status == 200 else {})

        return respond

    return {name: router.get(f"{API}/repos/{name}").mock(side_effect=answer(name)) for name in answers}


def test_admin_set_roles_survive_unlinking_and_a_refused_token(
    make_app, settings, make_user, make_project, db
):
    custom = settings.model_copy(update={"dev_login": False})
    lab = make_project("lab", repos=("org/one", "org/two"))
    boss = make_user("boss", "admin", "lab")
    rex = make_user("rex", "user", gh_token_enc=auth.encrypt_token(custom, "gho_rex"))
    db.add(ProjectMember(project_id=lab.id, user_id=rex.id, role="uploader", source="repo"))
    rex.access_checked_at = auth.utcnow()
    db.commit()
    app = make_app(custom)
    answers = {"org/one": 200, "org/two": 404}
    with TestClient(app) as admin, TestClient(app) as client, respx.mock(assert_all_called=False) as router:
        routes = github(router, answers)
        admin.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, boss))
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, rex))
        db.commit()
        assert admin.patch(f"/api/projects/lab/members/{rex.id}", json={"role": "viewer"}).status_code == 200

        # unlinking a repo rex does not read re-checks him; he keeps the row and its role
        unlinked = admin.request("DELETE", "/api/projects/lab/repos", json={"full_name": "org/two"})
        assert unlinked.status_code == 200
        db.expire_all()
        assert db.get(ProjectMember, (lab.id, rex.id)).role == "viewer"
        assert client.get("/api/me").json()["projects"] == [{"slug": "lab", "name": "lab", "role": "viewer"}]
        assert routes["org/one"].call_count == 1

        # GitHub refuses the stored token (the grant was revoked): sign in again; the row is kept
        db.execute(text("UPDATE users SET access_checked_at = NULL WHERE login = 'rex'"))
        db.commit()
        answers["org/one"] = 401
        refused = client.get("/api/me")
        assert refused.status_code == 401 and "log in with GitHub again" in refused.json()["detail"]
        db.expire_all()
        assert db.get(User, rex.id).gh_token_enc is None
        assert db.get(ProjectMember, (lab.id, rex.id)).role == "viewer"

        # back with a new token: still a viewer
        answers["org/one"] = 200
        db.get(User, rex.id).gh_token_enc = auth.encrypt_token(custom, "gho_rex2")
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, db.get(User, rex.id)))
        db.commit()
        assert client.get("/api/me").json()["projects"] == [{"slug": "lab", "name": "lab", "role": "viewer"}]

        # the last link goes: nobody is a member through a repo any more
        admin.request("DELETE", "/api/projects/lab/repos", json={"full_name": "org/one"})
        db.expire_all()
        assert db.get(ProjectMember, (lab.id, rex.id)) is None


def test_a_rate_limited_check_keeps_the_memberships(make_app, settings, make_user, db):
    db.add(ProjectRepo(project_id=1, full_name="org/repo"))
    user = make_user("rob", "user", gh_token_enc=auth.encrypt_token(settings, "gho_rob"))
    db.add(ProjectMember(project_id=1, user_id=user.id, role="uploader", source="repo"))
    db.commit()
    with TestClient(make_app(settings)) as client, respx.mock() as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, settings, user))
        db.commit()
        limited = router.get(f"{API}/repos/org/repo")
        for headers in ({"x-ratelimit-remaining": "0"}, {"retry-after": "60"}):
            limited.respond(403, headers=headers, json={"message": "API rate limit exceeded"})
            me = client.get("/api/me").json()
            assert me["projects"] == [{"slug": "default", "name": "default", "role": "uploader"}]
        assert limited.call_count == 2
    db.expire_all()
    assert db.get(ProjectMember, (1, user.id)) is not None
    assert db.get(User, user.id).access_checked_at is None  # checked again at the next request


def test_parallel_requests_check_access_once(make_app, settings, make_user, make_project, db):
    """A page fires several API calls at once; with a stale check they used to race on the new member
    row (500s) and each asked GitHub about every linked repo."""
    lab = make_project("lab", repos=("org/lab",))
    user = make_user("pat", "user", gh_token_enc=auth.encrypt_token(settings, "gho_pat"))
    app = make_app(settings)
    cookie = auth.create_session(db, settings, user)
    db.commit()

    def slow(request: httpx.Request) -> httpx.Response:
        time.sleep(0.3)
        return httpx.Response(200, json={"full_name": "org/lab"})

    def get(path: str) -> int:
        with TestClient(app) as client:
            client.cookies.set(auth.SESSION_COOKIE, cookie)
            return client.get(path).status_code

    with respx.mock() as router:
        route = router.get(f"{API}/repos/org/lab").mock(side_effect=slow)
        with ThreadPoolExecutor(3) as pool:
            statuses = list(pool.map(get, ["/api/me", "/api/projects", "/api/runs"]))
    assert statuses == [200, 200, 200]
    assert route.call_count == 1
    assert db.get(ProjectMember, (lab.id, user.id)).role == "uploader"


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


def test_approve_can_rename_the_slug_and_set_a_quota(uploader_client: TestClient, admin_client, db):
    request = uploader_client.post("/api/project-requests", json=REQUEST).json()
    path = f"/api/project-requests/{request['id']}/approve"
    assert admin_client.post(path, json={"slug": "api"}).status_code == 422  # a reserved word
    assert admin_client.post(path, json={"slug": "default"}).status_code == 409  # taken
    assert admin_client.post(path, json={"quota_bytes": -1}).status_code == 422
    approved = admin_client.post(path, json={"slug": " team-y ", "quota_bytes": 5_000_000})
    assert approved.status_code == 201, approved.text
    project = approved.json()
    assert (project["slug"], project["name"], project["quota_bytes"]) == ("team-y", "Team X", 5_000_000)
    assert db.scalar(select(Project.quota_bytes).where(Project.slug == "team-y")) == 5_000_000
    assert db.scalar(select(Project.id).where(Project.slug == "team-x")) is None
    mine = uploader_client.get("/api/project-requests").json()["items"][0]
    assert (mine["status"], mine["slug"], mine["project"]) == ("approved", "team-x", "team-y")
    assert uploader_client.get("/api/projects/team-y").json()["role"] == "admin"


def test_approve_checks_again_that_the_repos_are_free(
    uploader_client: TestClient, admin_client, make_project
):
    """A repo another project linked after the request was sent stops the approval; the request waits."""
    request = uploader_client.post("/api/project-requests", json=REQUEST).json()
    make_project("rival", repos=("Org/X",))
    path = f"/api/project-requests/{request['id']}/approve"
    refused = admin_client.post(path, json={})
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Org/X is already linked to project rival"
    assert uploader_client.get("/api/project-requests").json()["items"][0]["status"] == "pending"
    assert admin_client.get("/api/projects/team-x").status_code == 404
    # once the rival lets the repo go, the same request goes through
    freed = admin_client.request("DELETE", "/api/projects/rival/repos", json={"full_name": "Org/X"})
    assert freed.status_code == 200
    assert admin_client.post(path, json={}).status_code == 201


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


def test_pending_requests_are_capped_and_the_list_is_paged(uploader_client: TestClient, admin_client):
    for n in range(3):
        assert (
            uploader_client.post("/api/project-requests", json={**REQUEST, "slug": f"t-{n}"}).status_code
            == 201
        )
    fourth = uploader_client.post("/api/project-requests", json={**REQUEST, "slug": "t-3"})
    assert fourth.status_code == 429 and "3 project requests waiting" in fourth.json()["detail"]
    page = admin_client.get("/api/project-requests", params={"limit": 2}).json()
    assert ([r["slug"] for r in page["items"]], page["total"]) == (["t-2", "t-1"], 3)
    rest = admin_client.get("/api/project-requests", params={"limit": 2, "offset": 2}).json()
    assert [r["slug"] for r in rest["items"]] == ["t-0"]
    assert admin_client.get("/api/project-requests", params={"limit": 501}).status_code == 422

    first = page["items"][-1]["id"]
    assert admin_client.post(f"/api/project-requests/{first}/decline", json={}).status_code == 200
    again = uploader_client.post("/api/project-requests", json={**REQUEST, "slug": "t-3"})
    assert again.status_code == 201  # a decision frees a place
    mine = uploader_client.get("/api/project-requests", params={"status": "pending"}).json()
    assert mine["total"] == 3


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


def test_request_repos_must_be_readable(make_app, settings, make_user, make_project, db):
    make_project("acme", repos=("acme/private-evals",))
    custom = settings.model_copy(update={"dev_login": False})
    user = make_user("gina", "user", gh_token_enc=auth.encrypt_token(custom, "gho_gina"))
    user.access_checked_at = auth.utcnow()
    db.commit()
    with TestClient(make_app(custom)) as client, respx.mock() as router:
        client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, custom, user))
        db.commit()
        router.get(f"{API}/repos/org/x").respond(404)
        router.get(f"{API}/repos/org/y").respond(
            200, json={"full_name": "Org/Y", "permissions": {"push": True}}
        )
        refused = client.post("/api/project-requests", json=REQUEST)
        assert refused.status_code == 422 and "cannot read org/x" in refused.json()["detail"]
        # a repo they cannot read answers the same whether another project links it or not
        router.get(f"{API}/repos/acme/private-evals").respond(404)
        hidden = client.post("/api/project-requests", json={**REQUEST, "repos": ["acme/private-evals"]})
        assert hidden.status_code == 422
        assert (
            hidden.json()["detail"] == "you cannot read acme/private-evals on GitHub (or it does not exist)"
        )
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
  ('ada', 'admin', now()), ('uli', 'uploader', now()), ('vera', 'viewer', NULL), ('friend', 'uploader', NULL),
  ('boss', 'admin', now());
INSERT INTO commits (sha, short_sha, pr) VALUES ('abc1234def', 'abc1234', 22);
INSERT INTO runs (slug, name, status, commit_id, uploader_id) VALUES ('run00001', 'r', 'ready', 1, 2);
INSERT INTO comments (author_id, target_type, target_id, run_id, body) VALUES (2, 'run', 'run00001', 1, 'hi');
INSERT INTO api_tokens (user_id, name, prefix, token_hash, scope) VALUES
  (2, 'ci', 'aaaaaaaa', 'h1', 'upload'), (2, 'laptop', 'bbbbbbbb', 'h2', 'full');
"""


def v1_server(url: str, rows: str):
    """A database at revision 0004 holding `rows` (SQL statements); returns its engine."""
    upgrade(url, "0004")
    engine = create_engine(url, poolclass=NullPool)
    with engine.begin() as conn:
        for statement in rows.strip().split(";"):
            if statement.strip():
                conn.execute(text(statement))
    return engine


def members_of(conn) -> list[tuple]:
    return conn.execute(
        text(
            "SELECT u.login, m.role::text, m.source::text, m.checked_at IS NOT NULL FROM project_members m "
            "JOIN users u ON u.id = m.user_id ORDER BY u.login"
        )
    ).all()


def overrides_of(conn) -> dict[str, str]:
    return dict(
        conn.execute(
            text(
                "SELECT u.login, o.role::text FROM project_role_overrides o JOIN users u ON u.id = o.user_id"
            )
        ).all()
    )


def test_migration_moves_a_v1_server_into_its_first_project(scratch_url: str, monkeypatch):
    monkeypatch.setenv("COSMOS_ACCESS_REPO", "Danhelo/ma-auto-evals")
    monkeypatch.setenv("COSMOS_ALLOWED_LOGINS", "friend")
    monkeypatch.setenv("COSMOS_ADMIN_LOGINS", "boss")
    engine = v1_server(scratch_url, V1_ROWS)

    upgrade(scratch_url)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT id, slug, name FROM projects")).all() == [
            (1, "ma-auto-evals", "ma-auto-evals")
        ]
        assert conn.execute(text("SELECT project_id, full_name FROM project_repos")).all() == [
            (1, "Danhelo/ma-auto-evals")
        ]
        roles = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
        assert roles == {"ada": "user", "uli": "user", "vera": "user", "friend": "user", "boss": "site_admin"}
        # repo users stay re-checked against the repo, the allowlist still decides for friend, and roles
        # other than v1's default survive the repo-derived role
        assert members_of(conn) == [
            ("ada", "admin", "repo", True),
            ("uli", "uploader", "repo", True),
            ("vera", "viewer", "repo", False),
        ]
        assert overrides_of(conn) == {"ada": "admin", "vera": "viewer"}
        for table in ("runs", "commits", "comments"):
            assert conn.execute(text(f"SELECT DISTINCT project_id FROM {table}")).scalars().all() == [1]
        tokens = dict(conn.execute(text("SELECT name, project_id FROM api_tokens")).all())
        assert tokens == {"ci": 1, "laptop": None}

    downgrade(scratch_url, "0004")
    with engine.connect() as conn:
        roles = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
        assert roles == {
            "ada": "admin",
            "uli": "uploader",
            "vera": "viewer",
            "friend": "uploader",
            "boss": "admin",
        }
        assert conn.execute(text("SELECT to_regclass('projects')")).scalar() is None
        assert conn.execute(text("SELECT count(*) FROM runs")).scalar() == 1

    upgrade(scratch_url)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO projects (slug, name) VALUES ('second', 'second')"))
    with pytest.raises(RuntimeError, match="exactly one project"):
        downgrade(scratch_url, "0004")
    engine.dispose()


def me_as(app, engine, login: str) -> httpx.Response:
    """GET /api/me through a fresh web session of `login` on the app's database."""
    with Session(engine) as db:
        user = db.scalar(select(User).where(User.login == login))
        cookie = auth.create_session(db, app.state.settings, user)
        db.commit()
    with TestClient(app) as client:
        client.cookies.set(auth.SESSION_COOKIE, cookie)
        return client.get("/api/me")


def test_migration_keeps_out_whoever_v1_had_locked_out(scratch_url: str, settings, monkeypatch):
    """A v1 admin who lost the repo is not a site admin after the migration, and still has to pass the
    repo check: without a GitHub token they log in again, and GitHub's 404 removes them."""
    custom = settings.model_copy(
        update={"database_url": scratch_url, "access_repo": "org/evals", "dev_login": False}
    )
    token = auth.encrypt_token(custom, "gho_left")
    monkeypatch.setenv("COSMOS_ACCESS_REPO", "org/evals")
    monkeypatch.delenv("COSMOS_ALLOWED_LOGINS", raising=False)
    monkeypatch.delenv("COSMOS_ADMIN_LOGINS", raising=False)
    engine = v1_server(
        scratch_url,
        f"INSERT INTO users (login, role, gh_token_enc) VALUES ('gone', 'admin', NULL), ('left', 'admin', '{token}')",
    )
    upgrade(scratch_url)
    app = create_app(custom)
    try:
        assert me_as(app, engine, "gone").status_code == 401
        with respx.mock() as router:
            router.get(f"{API}/repos/org/evals").respond(404)
            me = me_as(app, engine, "left")
        assert me.status_code == 200
        assert (me.json()["site_role"], me.json()["projects"]) == ("user", [])
    finally:
        app.state.engine.dispose()
        engine.dispose()


def test_migration_leaves_allowed_logins_to_the_allowlist(scratch_url: str, settings, monkeypatch):
    """Without ACCESS_REPO, v1 let in only listed logins: others get nothing, and taking a login off
    ALLOWED_LOGINS later still locks it out, while its v1 role holds as long as it is listed."""
    monkeypatch.delenv("COSMOS_ACCESS_REPO", raising=False)
    monkeypatch.setenv("COSMOS_ALLOWED_LOGINS", "alice,al")
    monkeypatch.delenv("COSMOS_ADMIN_LOGINS", raising=False)
    engine = v1_server(
        scratch_url,
        "INSERT INTO users (login, role) VALUES ('mallory', 'uploader'), ('alice', 'viewer'), ('al', 'uploader')",
    )
    upgrade(scratch_url)
    with engine.connect() as conn:
        assert members_of(conn) == []
        assert overrides_of(conn) == {"alice": "viewer"}
    listed = settings.model_copy(update={"database_url": scratch_url, "allowed_logins": "alice,al"})
    for custom, expected in (
        (listed, {"mallory": [], "alice": [("default", "viewer")], "al": [("default", "uploader")]}),
        (listed.model_copy(update={"allowed_logins": "al"}), {"alice": []}),
    ):
        app = create_app(custom)
        try:
            for login, projects_ in expected.items():
                me = me_as(app, engine, login).json()
                assert [(p["slug"], p["role"]) for p in me["projects"]] == projects_, login
        finally:
            app.state.engine.dispose()
    engine.dispose()


def test_migration_without_access_repo_names_the_first_project_default(scratch_url: str, monkeypatch):
    monkeypatch.delenv("COSMOS_ACCESS_REPO", raising=False)
    upgrade(scratch_url)
    engine = create_engine(scratch_url, poolclass=NullPool)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT slug FROM projects")).scalars().all() == ["default"]
        assert conn.execute(text("SELECT count(*) FROM project_repos")).scalar() == 0
    engine.dispose()


DATA_TABLES = (
    "commits", "runs", "blobs", "run_files", "samples", "branches", "interventions", "auditor_turns", "comments",
    "api_tokens",
)  # fmt: skip


def rows_of(conn) -> dict[str, int]:
    """Row counts of the run data, with the messages counted by kind."""
    counts = {table: conn.execute(text(f"SELECT count(*) FROM {table}")).scalar() for table in DATA_TABLES}
    kinds = conn.execute(text("SELECT kind::text, count(*) FROM messages GROUP BY kind ORDER BY kind")).all()
    return counts | {f"messages.{kind}": n for kind, n in kinds}


def test_migration_of_a_server_holding_the_fixtures(scratch_url: str, settings, monkeypatch):
    """The fixtures database (mockrun and rollback parsed, a comment, tokens, three users) goes back to v1
    (0004) and up again: 0006's downgrade deletes the agents' conversations and the `agent` kind and keeps
    every other row, 0005's restores the v1 roles; the upgrade puts every row in the one first project and
    moves the roles again, and a reindex brings the conversations back."""
    monkeypatch.setenv("COSMOS_ACCESS_REPO", "Danhelo/ma-auto-evals")
    monkeypatch.setenv("COSMOS_ADMIN_LOGINS", "ada")
    monkeypatch.delenv("COSMOS_ALLOWED_LOGINS", raising=False)
    custom = settings.model_copy(update={"database_url": scratch_url})
    upgrade(scratch_url)
    app = create_app(custom)
    with TestClient(app) as ada, TestClient(app) as uli, TestClient(app) as vera:
        dev_login(ada, "ada", "admin")
        dev_login(uli, "uli", "uploader")
        dev_login(vera, "vera", "viewer")
        rollback = upload(uli, FIXTURES / "rollback", {"sha": "6560a1f", "pr": 21})
        upload(uli, FIXTURES / "mockrun", {"sha": "20c9798", "pr": 22})
        assert run_worker(custom, once=True) == 2
        comment = {"target_type": "run", "target_id": rollback, "body": "the reviewer gave in"}
        assert vera.post("/api/comments", json=comment).status_code == 201
        token = {"name": "ci", "scope": "upload", "project": "ma-auto-evals"}
        assert uli.post("/api/tokens", json=token).status_code == 201
    app.state.engine.dispose()
    engine = create_engine(scratch_url, poolclass=NullPool)
    try:
        with engine.connect() as conn:
            before = rows_of(conn)
            sites = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
        assert before["samples"] == 39 and before["comments"] == 1 and before["api_tokens"] == 1
        assert before["messages.agent"] > 0 and before["messages.chat"] > 0 and before["messages.channel"] > 0
        assert sites == {"ada": "site_admin", "uli": "user", "vera": "user"}
        without_agents = {key: n for key, n in before.items() if key != "messages.agent"}

        downgrade(scratch_url, "0004")
        with engine.connect() as conn:
            assert rows_of(conn) == without_agents
            kinds = conn.execute(text("SELECT unnest(enum_range(NULL::message_kind))::text")).scalars().all()
            assert kinds == ["chat", "channel"]
            roles = dict(conn.execute(text("SELECT login, role::text FROM users")).all())
            assert roles == {"ada": "admin", "uli": "uploader", "vera": "viewer"}
            assert conn.execute(text("SELECT to_regclass('projects')")).scalar() is None

        upgrade(scratch_url)
        with engine.connect() as conn:
            assert rows_of(conn) == without_agents
            assert conn.execute(text("SELECT id, slug FROM projects")).all() == [(1, "ma-auto-evals")]
            for table in ("runs", "commits", "comments", "api_tokens"):
                assert conn.execute(text(f"SELECT DISTINCT project_id FROM {table}")).scalars().all() == [1]
            assert dict(conn.execute(text("SELECT login, role::text FROM users")).all()) == sites
            assert [m[:3] for m in members_of(conn)] == [
                ("uli", "uploader", "repo"),
                ("vera", "viewer", "repo"),
            ]
            assert overrides_of(conn) == {"vera": "viewer"}
            adapters = conn.execute(text("SELECT DISTINCT adapters::text FROM samples")).scalars().all()
            assert adapters == ["[]"]  # until the runs are parsed again

        assert reindex(custom) == 2 and run_worker(custom, once=True) == 2
        with engine.connect() as conn:
            assert rows_of(conn) == before
            assert conn.execute(text("SELECT count(*) FROM samples WHERE adapters = '[]'")).scalar() == 0
    finally:
        engine.dispose()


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
