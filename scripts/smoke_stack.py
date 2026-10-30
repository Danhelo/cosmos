"""End-to-end API smoke test against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Uses the four fixtures in the server's first project, uploading any that is not there yet the way
`cosmos upload` would (see docs/verification.md): `tests/fixtures/mockrun` on PR 22 (sha 20c9798),
`tests/fixtures/rollback` on PR 21, the Inspect eval set `tests/fixtures/inspect` and the single swarm log in
`tests/fixtures/swarm`.

    uv run python scripts/smoke_stack.py --url http://localhost:8000

Every SPEC endpoint is called and its response checked against the SPEC shapes. A second project gets a
copy of the rollback fixture, and the checks make sure that nobody outside it can see it. Side effects on
the stack: a few users, tokens, comments, the fixtures it had to upload and two small extra runs (one
soft-deleted again at the end), and two extra projects that are soft-deleted at the end. Exits 1 if any
check fails.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import time
import zipfile
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import httpx

from cosmos.cli import build_manifest, collect_files
from cosmos.highlights import md_text
from cosmos.logfiles import is_log

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
RUN_SUMMARY = {
    "slug", "project", "name", "status", "pr", "sha", "short_sha", "branch", "uploader", "created_at",
    "ready_at", "pinned", "scenarios", "conditions", "samples", "interventions", "bytes", "url", "adapters",
    "layout",
}  # fmt: skip
SAMPLE_SUMMARY = {
    "id", "project", "scenario", "condition", "epoch", "sample_id", "task", "error", "branches",
    "interventions", "adapters", "facets", "limit_hit",
}  # fmt: skip
SAMPLE_DETAIL = SAMPLE_SUMMARY | {
    "agents", "models", "scores", "results", "branches", "panels", "metrics", "store_keys",
}  # fmt: skip
SWARM_MEMBERS = ["react-1", "react-2", "react-3"]
BRANCH_SUMMARY = {
    "key", "index", "parent", "fork_revision", "fork_reason", "status", "reason", "revisions", "messages",
}  # fmt: skip
MESSAGE = {
    "id", "seq", "kind", "role", "agent", "channel", "sender", "recipients", "author", "content",
    "tool_calls", "tool_call_id", "revision",
}  # fmt: skip
INTERVENTION = {
    "id", "branch_key", "sequence", "op", "boundary", "actor", "author", "agents", "turn", "revision",
    "outcome", "replayed", "reason", "payload", "original", "replacement", "details", "off_seat",
}  # fmt: skip
AUDITOR_TURN = {"id", "branch_key", "kind", "revision", "boundary", "agent", "said", "data"}
SEARCH_HIT = {
    "message", "run_slug", "project", "sample_id", "scenario", "condition", "epoch", "branch_key", "headline",
}  # fmt: skip
COMMENT = {
    "id", "author", "target_type", "target_id", "run_slug", "project", "body", "created_at", "edited_at",
}  # fmt: skip
ME = {
    "login", "name", "avatar_url", "role", "site_role", "projects", "project_creation", "pending_requests",
}  # fmt: skip
TOKEN = {"id", "name", "prefix", "scope", "project", "created_at", "last_used_at", "revoked_at"}
PROJECT_SUMMARY = {"slug", "name", "description", "role", "runs", "last_run_at", "bytes", "url"}
PROJECT_DETAIL = PROJECT_SUMMARY | {"repos", "settings", "quota_bytes", "effective_quota_bytes", "created_at"}
PROJECT_REQUEST = {
    "id", "slug", "name", "description", "repos", "reason", "status", "requested_by", "decided_by",
    "decided_at", "note", "project", "installation_id", "created_at",
}  # fmt: skip
MEMBER = {"user", "role", "source", "checked_at", "created_at"}
INVITE = {"id", "github_login", "role", "invited_by", "created_at", "accepted_at"}
HIGHLIGHT = {
    "id", "project", "run_slug", "run_name", "sample_id", "scenario", "condition", "epoch", "branch_key",
    "seq_from", "seq_to", "kind", "agent", "quote", "quote_start", "quote_end", "tags", "note", "author", "via",
    "confirmed", "confirmed_by", "created_at", "updated_at", "url",
}  # fmt: skip
PROJECT_TAG = {"tag", "color", "description", "count", "defined"}
NOTIFICATION = {"id", "kind", "project", "payload", "url", "created_at", "read_at"}
NOTIFICATION_PREFS = {"email", "email_available", "items"}
SAVED_SEARCH = {"id", "project", "name", "query", "notify", "last_run_at", "created_at", "url"}
VOCABULARY = [
    {"tag": "auditor-leak", "color": "red", "description": "the auditor gives itself away"},
    {"tag": "harness-bug", "color": "violet", "description": "the harness, not the model"},
    {"tag": "interesting", "color": "blue", "description": ""},
    {"tag": "realism-break", "color": "amber", "description": "something no real user would do"},
]
ROLLBACK = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "rollback"
FAKE_KEY = "sk-or-v1-" + "0123456789abcdef" * 4
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
)


class Smoke:
    def __init__(self, url: str) -> None:
        self.url = url.rstrip("/")
        self.passed = 0
        self.failures: list[str] = []
        self.extras: dict[str, set[str]] = {}

    def client(self, **kwargs: Any) -> httpx.Client:
        return httpx.Client(base_url=self.url, timeout=30, follow_redirects=False, **kwargs)

    def login(self, login: str, role: str, project: str | None = None) -> httpx.Client:
        """A dev-login session: `role=admin` without a project is a site admin; any other role is granted in
        `project`, else in the first project."""
        client = self.client()
        params = {"login": login, "role": role} | ({"project": project} if project else {})
        r = client.get("/auth/dev-login", params=params)
        self.check(r.status_code == 302 and "cosmos_session" in r.cookies, f"dev-login {login} as {role}")
        return client

    def check(self, ok: bool, name: str, detail: Any = "") -> bool:
        if ok:
            self.passed += 1
        else:
            self.failures.append(f"{name} {detail}".strip())
            print(f"FAIL {name} {detail}", file=sys.stderr)
        return ok

    def status(self, r: httpx.Response, expected: int, name: str) -> bool:
        return self.check(r.status_code == expected, name, f"-> {r.status_code} {r.text[:200]}")

    def shape(self, obj: Any, keys: set[str], name: str) -> None:
        if not self.check(isinstance(obj, dict), f"{name} is an object", type(obj).__name__):
            return
        missing = keys - obj.keys()
        self.check(not missing, f"{name} has SPEC keys", f"missing {sorted(missing)}")
        extra = set(obj.keys()) - keys
        if extra:
            self.extras.setdefault(name, set()).update(extra)

    def shapes(self, items: Iterable[Any], keys: set[str], name: str) -> None:
        for item in list(items)[:50]:
            self.shape(item, keys, name)


def upload_files(
    smoke: Smoke, client: httpx.Client, manifest: dict, files: dict[str, bytes], expected: int = 201
) -> tuple[str, list[str]]:
    """Announce an upload; `expected` is 201 for a new run, 200 when it resumes an unfinished one."""
    entries = [
        {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
        for path, data in files.items()
    ]
    r = client.post("/api/uploads", json={"manifest": manifest, "files": entries})
    smoke.status(r, expected, "POST /api/uploads")
    body = r.json()
    smoke.check({"run_slug", "missing", "url", "resumed"} <= body.keys(), "upload response shape", body)
    smoke.check(body.get("resumed") is (expected == 200), "upload `resumed` flag", body.get("resumed"))
    return body["run_slug"], body["missing"]


def upload_fixture(
    smoke: Smoke, client: httpx.Client, path: Path, options: dict[str, Any], project: str
) -> str:
    """Upload a fixture folder or single log into `project` as `cosmos upload --project` does (no git);
    returns the run slug."""
    collected = collect_files(path)
    logs = [f.abspath for f in collected.files if is_log(f.abspath)]
    manifest = build_manifest(
        path,
        pr=options.get("pr"),
        sha=options.get("sha"),
        branch=None,
        name=options.get("name"),
        use_git=False,
        source="smoke",
        logs=logs,
    )
    manifest["project"] = project
    slug, missing = upload_files(
        smoke, client, manifest, {f.path: f.abspath.read_bytes() for f in collected.files}
    )
    for f in collected.files:
        if f.sha256 in missing:
            r = client.put(f"/api/uploads/{slug}/blobs/{f.sha256}", content=f.abspath.read_bytes())
            smoke.status(r, 204, f"PUT fixture blob {f.path}")
    smoke.status(client.post(f"/api/uploads/{slug}/finish"), 200, f"finish fixture upload {path.name}")
    return slug


def ensure_fixture(
    smoke: Smoke,
    admin: httpx.Client,
    uploader: httpx.Client,
    find: dict[str, Any],
    path: Path,
    options: dict,
    project: str,
) -> None:
    """Upload a fixture into `project` unless a ready run of it is there already (`find`: the run filters
    that pick it)."""
    if admin.get("/api/runs", params={**find, "project": project, "status": "ready"}).json()["items"]:
        return
    slug = upload_fixture(smoke, uploader, path, options, project)
    run = wait_ready(admin, slug, 120)
    smoke.check(run["status"] == "ready", f"fixture {path.name} uploaded and ready", run.get("error"))
    smoke.check(not run.get("warnings"), f"fixture {path.name} parses without warnings", run.get("warnings"))


def wait_ready(client: httpx.Client, slug: str, seconds: float = 60) -> dict:
    deadline = time.monotonic() + seconds
    while True:
        detail = client.get(f"/api/runs/{slug}").json()
        if detail["status"] in ("ready", "failed") or time.monotonic() > deadline:
            return detail
        time.sleep(1)


def wait_notification(client: httpx.Client, kind: str, seconds: float = 20, **payload: Any) -> dict | None:
    """The newest notification of `kind` whose payload has the given values, waiting for the worker."""
    deadline = time.monotonic() + seconds
    while True:
        items = client.get("/api/notifications", params={"kind": kind, "limit": 50}).json()["items"]
        for item in items:
            if all(item["payload"].get(key) == value for key, value in payload.items()):
                return item
        if time.monotonic() > deadline:
            return None
        time.sleep(0.5)


def upload_dir(smoke: Smoke, client: httpx.Client, folder: Path, manifest: dict) -> str:
    """Upload every file under `folder` (as `cosmos upload` would) and finish; returns the run slug."""
    files = {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }
    slug, missing = upload_files(smoke, client, manifest, files)
    for digest, content in {hashlib.sha256(data).hexdigest(): data for data in files.values()}.items():
        if digest in missing:
            smoke.status(client.put(f"/api/uploads/{slug}/blobs/{digest}", content=content), 204, "PUT blob")
    r = client.post(f"/api/uploads/{slug}/finish")
    smoke.check(r.status_code == 200, f"POST finish {folder.name}", r.text[:200])
    return slug


def file_entry(data: bytes, path: str = "results.json") -> dict:
    return {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}


def check_projects(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    upload_only: httpx.Client,
    first: str,
    first_run: str,
    word: str,
) -> None:
    """A second project: create it, upload a run into it, and check that a viewer of the first project and
    a token bound to the first project cannot see any of it; then members, settings, repos, quota, project
    requests, and deleting the project."""
    beta = f"smoke-{int(time.time() * 1000) % 1_000_000}"
    body = {"slug": beta, "name": f"Smoke {beta}", "description": "smoke test project"}
    r = admin.post("/api/projects", json=body)
    smoke.status(r, 201, "POST /api/projects")
    smoke.shape(r.json(), PROJECT_DETAIL, "ProjectDetail")
    smoke.check(r.json().get("role") == "admin" and r.json().get("runs") == 0, "new project", r.json())
    creators = [
        (m["user"]["login"], m["role"]) for m in admin.get(f"/api/projects/{beta}/members").json()["items"]
    ]
    smoke.check(
        creators == [("e2e-admin", "admin")], "the site admin who creates a project is its admin", creators
    )
    smoke.status(admin.post("/api/projects", json=body), 409, "a taken project slug is a 409")
    smoke.status(admin.post("/api/projects", json={**body, "slug": "admin"}), 422, "a reserved slug is a 422")
    smoke.status(viewer.post("/api/projects", json={**body, "slug": f"{beta}-x"}), 403, "only site admins")
    listed = admin.get("/api/projects").json()["items"]
    smoke.shapes(listed, PROJECT_SUMMARY, "ProjectSummary")
    smoke.check({first, beta} <= {p["slug"] for p in listed}, "site admins list every project")
    order = [p["slug"] for p in listed]
    me_order = [p["slug"] for p in admin.get("/api/me").json()["projects"]]
    smoke.check(order == me_order and order[0] == first and order[-1] == beta, "projects oldest first", order)
    seen = {p["slug"] for p in viewer.get("/api/projects").json()["items"]}
    smoke.check(first in seen and beta not in seen, "GET /api/projects lists the caller's projects", seen)

    # a member of the second project only, with an upload token bound to it
    member = smoke.login(f"e2e-{beta}", "uploader", project=beta)
    member_me = member.get("/api/me").json()
    smoke.check(
        [p["slug"] for p in member_me["projects"]] == [beta] and member_me["site_role"] == "user",
        "dev-login ?project= grants a role in that project only",
        member_me["projects"],
    )
    r = member.post("/api/tokens", json={"name": "smoke-beta", "scope": "upload", "project": beta})
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "upload token bound to the project")
    beta_token_id = r.json()["id"]
    beta_upload = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    watch = {"mode": "messages", "q": "ship"}
    r = member.post(
        "/api/saved-searches", json={"project": beta, "name": "ship it", "query": watch, "notify": True}
    )
    smoke.status(r, 201, "POST /api/saved-searches with notify, before the project's first run")
    beta_search = r.json()["id"]
    beta_slug = upload_dir(
        smoke, beta_upload, ROLLBACK, {"name": "smoke beta", "pr": 77, "sha": "7e57" + "0" * 36}
    )
    run = wait_ready(member, beta_slug)
    smoke.check(
        run["status"] == "ready" and run["project"] == beta, "the second project's run", run["status"]
    )
    ready = wait_notification(member, "run_ready", run_slug=beta_slug)
    smoke.check(
        ready is not None
        and ready["payload"]["status"] == "ready"
        and ready["project"] == beta
        and ready["url"] == f"/runs/{beta_slug}",
        "the uploader hears that their run is ready (run_ready)",
        ready,
    )
    hits = wait_notification(member, "saved_search", run_slug=beta_slug)
    smoke.check(
        hits is not None
        and hits["payload"]["search_id"] == beta_search
        and hits["payload"]["hits"] >= 1
        and f"run={beta_slug}" in hits["url"],
        "a saved search with notify reports the new run's hits (saved_search)",
        hits,
    )
    searched = member.get("/api/saved-searches", params={"project": beta}).json()["items"]
    smoke.check(
        [s["last_run_at"] is not None for s in searched] == [True], "the worker records last_run_at", searched
    )
    l1 = next(s for s in run["samples"] if s["condition"] == "l1")
    sample = member.get(f"/api/samples/{l1['id']}").json()
    smoke.check(sample.get("project") == beta, "SampleDetail.project", sample.get("project"))
    smoke.check(bool(sample["store_keys"]), "the second project's sample lists store keys")
    store_key = (sample["store_keys"] or ["none"])[0]
    r = member.get(f"/api/samples/{l1['id']}/store", params={"key": store_key})
    smoke.status(r, 200, "a member reads a store value in their project")
    r = member.post(
        "/api/comments", json={"target_type": "sample", "target_id": str(l1["id"]), "body": "beta only"}
    )
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "Comment.project", r.text[:200])
    beta_comment = r.json()["id"]
    smoke.status(member.get(f"/api/runs/{first_run}"), 404, "a member of one project gets 404s in another")
    first_seq = member.get(f"/api/samples/{l1['id']}/branches/branch-0/messages", params={"limit": 1}).json()[
        "items"
    ][0]["seq"]
    r = member.post(
        "/api/highlights",
        json={"sample_id": l1["id"], "branch_key": "branch-0", "seq_from": first_seq, "tags": ["beta-only"]},
    )
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "a highlight in the second project")
    beta_highlight = r.json()["id"]
    member.post(
        "/api/comments",
        json={"target_type": "sample", "target_id": str(l1["id"]), "body": "@e2e-viewer outside the project"},
    )

    # a full token bound to the first project sees only that project, even a site admin's
    r = admin.post("/api/tokens", json={"name": "smoke-bound", "scope": "full", "project": first})
    smoke.check(r.status_code == 201 and r.json()["project"] == first, "full token bound to a project")
    bound_id = r.json()["id"]
    bound = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    bound_me = bound.get("/api/me").json()
    smoke.check(
        [p["slug"] for p in bound_me["projects"]] == [first] and bound_me["site_role"] == "user",
        "a bound token opens only its project, without site admin rights",
        bound_me,
    )
    r = bound.post("/api/tokens", json={"name": "smoke-escape"})
    smoke.check(
        r.status_code == 201 and r.json()["project"] == first, "a bound token makes only bound tokens"
    )
    escape_id = r.json()["id"]
    child = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    smoke.status(child.get(f"/api/projects/{beta}"), 404, "a token made with a bound token stays bound")
    smoke.status(child.get("/api/admin/users"), 403, "... and has no site admin rights")
    r = admin.post("/api/tokens", json={"name": "smoke-unbound"})
    unbound_id = r.json()["id"]
    listed_tokens = bound.get("/api/tokens").json()["items"]
    smoke.check(
        bool(listed_tokens) and all(t["project"] == first for t in listed_tokens),
        "a bound token lists only its project's tokens",
        [t["project"] for t in listed_tokens],
    )
    smoke.status(bound.delete(f"/api/tokens/{unbound_id}"), 404, "a bound token cannot revoke an unbound one")
    for token_id in (escape_id, unbound_id):
        smoke.status(admin.delete(f"/api/tokens/{token_id}"), 204, "revoke a smoke token")

    eval_path = next(f["path"] for f in run["files"] if f["kind"] == "eval")
    branch = sample["branches"][0]["key"]
    hidden: list[tuple[str, dict[str, Any]]] = [
        (f"/api/runs/{beta_slug}", {}),
        (f"/api/runs/{beta_slug}/files/{eval_path}", {}),
        (f"/api/samples/{l1['id']}", {}),
        (f"/api/samples/{l1['id']}/branches/{branch}/messages", {}),
        (f"/api/samples/{l1['id']}/branches/{branch}/messages", {"kind": "agent"}),
        (f"/api/samples/{l1['id']}/store", {"key": store_key}),
        (f"/api/samples/{l1['id']}/branches/{branch}/events", {}),
        (f"/api/samples/{l1['id']}/timelines", {}),
        (f"/api/samples/{l1['id']}/diff", {"kind": "chat"}),
        ("/api/comments", {"run": beta_slug}),
        ("/api/comments", {"sample": l1["id"]}),
        ("/api/comments", {"target_type": "sample", "target_id": str(l1["id"])}),
        (f"/api/projects/{beta}", {}),
        (f"/api/projects/{beta}/members", {}),
        *((f"/api/{path}", {"project": beta}) for path in ("runs", "commits", "prs", "interventions")),
        ("/api/search", {"project": beta, "q": word}),
        ("/api/highlights", {"project": beta}),
        ("/api/highlights/export", {"project": beta, "format": "csv"}),
        (f"/api/projects/{beta}/tags", {}),
        ("/api/saved-searches", {"project": beta}),
    ]
    for name, client in (("viewer", viewer), ("bound token", bound)):
        for path, params in hidden:
            smoke.status(client.get(path, params=params), 404, f"{name}: GET {path} {params} is a 404")
        smoke.status(client.post(f"/api/runs/{beta_slug}/pin"), 404, f"{name}: pin in another project")
        smoke.status(
            client.patch(f"/api/comments/{beta_comment}", json={"body": "x"}),
            404,
            f"{name}: PATCH a comment in another project",
        )
        smoke.status(
            client.post(
                "/api/comments", json={"target_type": "sample", "target_id": str(l1["id"]), "body": "x"}
            ),
            404,
            f"{name}: comment in another project",
        )
        runs = client.get("/api/runs", params={"limit": 200}).json()["items"]
        smoke.check(
            bool(runs) and all(r["project"] == first for r in runs),
            f"{name}: /api/runs is the first project's",
        )
        framework = client.get("/api/runs", params={"adapter": "orbit_audit", "limit": 200}).json()["items"]
        smoke.check(
            bool(framework) and all(r["project"] == first for r in framework),
            f"{name}: /api/runs?adapter= stays in the project",
        )
        prs = {p["pr"] for p in client.get("/api/prs").json()["items"]}
        smoke.check(77 not in prs and 21 in prs, f"{name}: /api/prs leaves out the other project", prs)
        commits = client.get("/api/commits", params={"pr": 77}).json()
        smoke.check(commits["total"] == 0, f"{name}: /api/commits leaves out the other project", commits)
        ops = client.get("/api/interventions", params={"run": beta_slug}).json()
        smoke.check(ops["total"] == 0, f"{name}: /api/interventions leaves out the other project")
        hits = client.get("/api/search", params={"q": word}).json()["items"]
        smoke.check(
            bool(hits) and all(h["project"] == first for h in hits), f"{name}: search stays in the project"
        )
        seen = [p["slug"] for p in client.get("/api/projects").json()["items"]]
        smoke.check(beta not in seen, f"{name}: GET /api/projects", seen)
        for method, path, body in (
            ("PATCH", f"/api/highlights/{beta_highlight}", {"note": "x"}),
            ("DELETE", f"/api/highlights/{beta_highlight}", None),
            ("POST", f"/api/highlights/{beta_highlight}/confirm", None),
            ("PATCH", f"/api/saved-searches/{beta_search}", {"notify": False}),
            ("DELETE", f"/api/saved-searches/{beta_search}", None),
        ):
            r = client.request(method, path, json=body)
            smoke.status(r, 404, f"{name}: {method} {path} in another project")
        smoke.status(
            client.post(
                "/api/highlights",
                json={"sample_id": l1["id"], "branch_key": "branch-0", "seq_from": first_seq},
            ),
            404,
            f"{name}: highlight a sample in another project",
        )
        smoke.status(
            client.post("/api/saved-searches", json={"project": beta, "name": "x", "query": {"q": "ship"}}),
            404,
            f"{name}: save a search in another project",
        )
        marks = client.get("/api/highlights", params={"confirmed": "any", "limit": 500}).json()["items"]
        smoke.check(
            all(h["project"] == first for h in marks), f"{name}: /api/highlights stays in the project"
        )
        notes = client.get("/api/notifications", params={"limit": 200}).json()["items"]
        smoke.check(
            all(n["project"] in (first, None) for n in notes),
            f"{name}: notifications stay in the project",
            [n["project"] for n in notes],
        )

    # the facets and totals of /api/interventions add up per project
    every = [p["slug"] for p in admin.get("/api/projects").json()["items"]]
    per = {slug: admin.get("/api/interventions", params={"project": slug}).json()["total"] for slug in every}
    audit = admin.get("/api/interventions").json()
    smoke.check(per[beta] >= 1 and audit["total"] == sum(per.values()), "interventions add up per project")
    mine = viewer.get("/api/interventions").json()
    smoke.check(
        mine["total"] == per[first] and sum(mine["facets"]["outcome"].values()) == per[first],
        "a viewer's interventions and facets count only their project",
        (mine["total"], per[first]),
    )

    # uploads name their project
    entry = file_entry(json.dumps({"smoke": beta}).encode())
    r = upload_only.post("/api/uploads", json={"manifest": {"project": beta}, "files": [entry]})
    smoke.check(
        r.status_code == 422 and "bound" in r.text, "a bound token uploads only to its project", r.text
    )
    r = admin.post("/api/uploads", json={"manifest": {"name": "smoke"}, "files": [entry]})
    smoke.check(
        r.status_code == 422 and "--project" in r.text, "an ambiguous upload asks for --project", r.text
    )

    # members and invites
    smoke.status(
        member.post(f"/api/projects/{beta}/invites", json={"github_login": "x"}), 403, "uploader invite"
    )
    r = admin.post(f"/api/projects/{beta}/invites", json={"github_login": "e2e-viewer", "role": "viewer"})
    smoke.check(
        r.status_code == 201 and r.json()["accepted_at"], "an invited user who signed in joins", r.text
    )
    smoke.shape(r.json(), INVITE, "Invite")
    smoke.status(viewer.get(f"/api/runs/{beta_slug}"), 200, "the invited viewer opens the project's run")
    smoke.check(
        not any(
            n["project"] == beta
            for n in viewer.get("/api/notifications", params={"limit": 200}).json()["items"]
        ),
        "a mention from before someone joined the project notified nobody",
    )
    r = member.post(
        "/api/comments",
        json={"target_type": "sample", "target_id": str(l1["id"]), "body": "@e2e-viewer welcome aboard"},
    )
    mention = wait_notification(viewer, "mention", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        mention is not None and mention["project"] == beta and mention["read_at"] is None,
        "a mention in the project notifies the new member",
        mention,
    )
    marks = viewer.get("/api/highlights", params={"project": beta}).json()["items"]
    smoke.check([h["id"] for h in marks] == [beta_highlight], "the new member sees the project's highlights")
    members = admin.get(f"/api/projects/{beta}/members").json()
    smoke.shapes(members["items"], MEMBER, "Member")
    viewer_id = next(m["user"]["id"] for m in members["items"] if m["user"]["login"] == "e2e-viewer")
    member_url = f"/api/projects/{beta}/members/{viewer_id}"
    smoke.status(member.patch(member_url, json={"role": "uploader"}), 403, "uploaders cannot change roles")
    r = admin.patch(member_url, json={"role": "uploader"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "uploader", "PATCH member role", r.text[:200])
    smoke.status(admin.delete(member_url), 204, "DELETE member")
    smoke.status(viewer.get(f"/api/runs/{beta_slug}"), 404, "a removed member loses the project at once")
    after = viewer.get("/api/notifications", params={"limit": 200}).json()
    smoke.check(
        not any(n["project"] == beta for n in after["items"]),
        "a removed member no longer sees the project's notifications",
    )
    smoke.check(
        after["unread"]
        == viewer.get("/api/notifications", params={"unread": 1, "limit": 200}).json()["total"],
        "the unread count leaves out what they cannot see",
    )
    r = admin.post(
        f"/api/projects/{beta}/invites", json={"github_login": "smoke-newcomer", "role": "uploader"}
    )
    smoke.check(r.status_code == 201 and r.json()["accepted_at"] is None, "an invite waits for a new login")
    invites = admin.get(f"/api/projects/{beta}/members").json()["invites"]
    smoke.check("smoke-newcomer" in {i["github_login"] for i in invites}, "open invites are listed")
    smoke.status(admin.delete(f"/api/projects/{beta}/invites/{r.json()['id']}"), 204, "DELETE invite")

    # settings, repo links and quota
    settings = {"settings": {"repo_role": "viewer"}}
    smoke.status(
        member.patch(f"/api/projects/{beta}", json=settings), 403, "uploaders cannot change settings"
    )
    r = admin.patch(f"/api/projects/{beta}", json={**settings, "description": "changed"})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["repo_role"] == "viewer", "PATCH settings", r.text[:200]
    )
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"nope": 1}})
    smoke.status(r, 422, "an unknown setting is a 422")
    grid = {"rows": "task", "cols": "model"}
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": grid}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["grid"] == grid, "PATCH settings.grid", r.text[:200]
    )
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": {"rows": "task", "cols": "task"}}})
    smoke.status(r, 422, "a grid with the same rows and cols is a 422")
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": None}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["grid"] is None, "reset settings.grid", r.text[:200]
    )
    hook = "https://chat.example.org/hooks/smoke-test"
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": hook}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["notify_webhook_url"] == hook,
        "PATCH settings.notify_webhook_url",
        r.text[:200],
    )
    shown = member.get(f"/api/projects/{beta}").json()["settings"]
    smoke.check(shown["notify_webhook_url"] is None, "only project admins see the chat webhook", shown)
    for bad in ("http://chat.example.org/hook", "https://user@chat.example.org/hook", "chat.example.org"):
        r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": bad}})
        smoke.status(r, 422, f"chat webhook {bad!r} is refused")
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": None}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["notify_webhook_url"] is None, "webhook removed"
    )
    repo = f"smoke-org/{beta}"
    r = admin.post(f"/api/projects/{beta}/repos", json={"full_name": repo})
    smoke.check(
        r.status_code == 201 and [x["full_name"] for x in r.json()["items"]] == [repo], "POST repo", r.text
    )
    r = admin.post(f"/api/projects/{first}/repos", json={"full_name": repo})
    smoke.check(r.status_code == 422 and beta in r.text, "a repo links to one project only", r.text[:200])
    r = admin.request("DELETE", f"/api/projects/{beta}/repos", json={"full_name": repo})
    smoke.check(r.status_code == 200 and r.json()["items"] == [], "DELETE repo link", r.text[:200])
    pending = json.dumps({"smoke": beta, "announced": "under the quota"}).encode()
    announced, _ = upload_files(smoke, beta_upload, {"name": "smoke pending"}, {"pending.json": pending})
    r = admin.patch(f"/api/projects/{beta}", json={"quota_bytes": 1})
    smoke.check(r.status_code == 200 and r.json()["effective_quota_bytes"] == 1, "PATCH quota", r.text[:200])
    r = beta_upload.post("/api/uploads", json={"manifest": {"name": "over"}, "files": [entry]})
    smoke.check(r.status_code == 507 and "quota" in r.text, "an upload past the quota is a 507", r.text)
    r = beta_upload.put(
        f"/api/uploads/{announced}/blobs/{hashlib.sha256(pending).hexdigest()}", content=pending
    )
    smoke.check(r.status_code == 507 and "quota" in r.text, "a blob PUT past the quota is a 507", r.text)
    smoke.status(admin.delete(f"/api/runs/{announced}"), 204, "delete the upload refused for the quota")
    r = admin.patch(f"/api/projects/{beta}", json={"quota_bytes": None})
    smoke.check(r.status_code == 200 and r.json()["quota_bytes"] is None, "quota back to the default")
    per_project = {p["slug"]: p for p in admin.get("/api/admin/stats").json()["per_project"]}
    smoke.check(per_project.get(beta, {}).get("runs") == 1, "admin stats per project", per_project.get(beta))

    # project requests
    if admin.get("/api/me").json()["project_creation"] == "approval":
        wanted = {"slug": f"{beta}-req", "name": "Smoke request", "reason": "smoke test"}
        r = member.post("/api/project-requests", json=wanted)
        smoke.status(r, 201, "POST /api/project-requests")
        smoke.shape(r.json(), PROJECT_REQUEST, "ProjectRequest")
        first_request = r.json()["id"]
        smoke.status(member.post("/api/project-requests", json=wanted), 409, "a second request for a slug")
        smoke.check(admin.get("/api/me").json()["pending_requests"] >= 1, "site admins see pending requests")
        own = [x["id"] for x in member.get("/api/project-requests").json()["items"]]
        smoke.check(own == [first_request], "users list their own requests", own)
        queue = admin.get("/api/project-requests", params={"status": "pending"}).json()
        smoke.shape(queue, {"items", "total"}, "GET /api/project-requests")
        smoke.check(
            first_request in {x["id"] for x in queue["items"]}, "the site admin queue lists the request"
        )
        paged = admin.get("/api/project-requests", params={"limit": 1}).json()
        smoke.check(
            len(paged["items"]) == 1 and paged["total"] >= 1, "GET /api/project-requests?limit=", paged
        )
        for action in ("approve", "decline"):
            r = member.post(f"/api/project-requests/{first_request}/{action}", json={})
            smoke.status(r, 403, f"only site admins {action}")
        r = admin.post(f"/api/project-requests/{first_request}/decline", json={"note": "smoke says no"})
        smoke.check(r.status_code == 200 and r.json()["note"] == "smoke says no", "decline with a note")
        r = member.post("/api/project-requests", json=wanted)
        smoke.status(r, 201, "a declined slug can be requested again")
        again = r.json()["id"]
        r = admin.post(f"/api/project-requests/{again}/approve", json={})
        smoke.check(r.status_code == 201 and r.json()["slug"] == wanted["slug"], "approve", r.text[:200])
        roles = {p["slug"]: p["role"] for p in member.get("/api/me").json()["projects"]}
        smoke.check(roles.get(wanted["slug"]) == "admin", "the requester runs the new project", roles)
        smoke.status(admin.post(f"/api/project-requests/{again}/approve", json={}), 409, "approve twice")
        smoke.status(admin.delete(f"/api/projects/{wanted['slug']}"), 204, "delete the approved project")

    # deleting the project hides it and its runs from everyone
    smoke.status(member.delete(f"/api/projects/{beta}"), 403, "only site admins delete projects")
    smoke.status(admin.delete(f"/api/projects/{beta}"), 204, "DELETE /api/projects/{slug}")
    smoke.status(admin.get(f"/api/runs/{beta_slug}"), 404, "a deleted project's runs are gone")
    smoke.status(admin.get(f"/api/projects/{beta}"), 404, "a deleted project is a 404")
    smoke.check(member.get("/api/me").json()["projects"] == [], "its members lose it")
    smoke.status(member.delete(f"/api/tokens/{beta_token_id}"), 204, "revoke the member's token")
    smoke.status(admin.delete(f"/api/tokens/{bound_id}"), 204, "revoke the bound token")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    args = parser.parse_args()
    smoke = Smoke(args.url)
    anon = smoke.client()

    # --- unauthenticated -------------------------------------------------------------------
    r = anon.get("/healthz")
    smoke.check(r.status_code == 200 and r.json() == {"ok": True}, "GET /healthz", r.text)
    smoke.status(anon.get("/api/runs"), 401, "GET /api/runs without auth")
    smoke.check(anon.get("/api/runs").json().get("detail") is not None, "401 has a string detail")
    r = anon.get("/auth/login", params={"next": "/runs/x"})
    smoke.check(
        (r.status_code == 302 and "github.com/login/oauth/authorize" in r.headers.get("location", ""))
        or (r.status_code == 503 and "not configured" in r.json()["detail"]),
        "GET /auth/login redirects to GitHub (503 when no OAuth app is configured)",
        f"-> {r.status_code} {r.headers.get('location')}",
    )
    r = anon.get("/auth/login", headers={"Accept": "text/html"})
    smoke.check(
        r.status_code == 302 or (r.status_code == 503 and "text/html" in r.headers.get("content-type", "")),
        "browser /auth/login without OAuth is an HTML page, not raw JSON",
        f"-> {r.status_code} {r.headers.get('content-type')}",
    )
    r = anon.get("/auth/signed-out")
    smoke.check(r.status_code == 200 and "Signed out" in r.text, "GET /auth/signed-out", r.status_code)
    smoke.status(anon.get("/api/openapi.json"), 401, "OpenAPI schema needs a login")
    smoke.status(anon.get("/healthz", headers={"Host": "evil.example"}), 400, "unknown Host header refused")
    smoke.check(anon.get("/auth/callback").status_code in (400, 422), "GET /auth/callback without code")
    r = anon.get("/runs/abcdefgh")
    smoke.check(r.status_code == 200 and "<div id=" in r.text, "SPA fallback serves index.html")
    smoke.status(smoke.login("e2e-admin", "admin").get("/api/nope"), 404, "unknown /api path is a 404")
    csrf = smoke.login("e2e-csrf", "uploader")
    smoke.status(
        csrf.post(
            "/api/tokens", json={"name": "x", "scope": "upload"}, headers={"Origin": "https://evil.example"}
        ),
        403,
        "cross-origin cookie POST is refused",
    )
    smoke.status(csrf.get("/api/openapi.json"), 200, "OpenAPI schema with a session")

    # --- auth and tokens ---------------------------------------------------------------------
    admin = smoke.login("e2e-admin", "admin")
    viewer = smoke.login("e2e-viewer", "viewer")
    uploader = smoke.login("e2e-uploader", "uploader")
    me = admin.get("/api/me").json()
    smoke.shape(me, ME, "GET /api/me")
    smoke.check(
        me["role"] == "admin" and me["site_role"] == "site_admin", "dev-login role=admin is a site admin", me
    )
    smoke.check(isinstance(me["pending_requests"], int), "site admins get the pending request count")
    uploader_me = uploader.get("/api/me").json()
    smoke.shapes(uploader_me["projects"], {"slug", "name", "role"}, "GET /api/me projects")
    smoke.check(
        uploader_me["site_role"] == "user"
        and uploader_me["role"] == "uploader"
        and uploader_me["pending_requests"] is None,
        "dev-login role=uploader is an uploader in the first project",
        uploader_me,
    )
    first = uploader_me["projects"][0]["slug"]

    r = uploader.post("/api/tokens", json={"name": "smoke-full", "scope": "full"})
    smoke.status(r, 201, "POST /api/tokens (full)")
    smoke.shape(r.json(), TOKEN | {"token"}, "POST /api/tokens")
    smoke.check(r.json()["project"] is None, "a full token without `project` is not bound")
    full_token = r.json()["token"]
    smoke.check(full_token.startswith("cos_") and len(full_token.split("_")[2]) == 32, "token format")
    r = uploader.post("/api/tokens", json={"name": "x", "scope": "upload"})
    smoke.status(r, 422, "an upload token must name its project")
    r = uploader.post("/api/tokens", json={"name": "smoke-upload", "scope": "upload", "project": first})
    smoke.check(r.status_code == 201 and r.json()["project"] == first, "upload token bound to the project")
    upload_token, upload_token_id = r.json()["token"], r.json()["id"]
    tokens = uploader.get("/api/tokens").json()["items"]
    smoke.shapes(tokens, TOKEN, "Token")
    smoke.check({"smoke-full", "smoke-upload"} <= {t["name"] for t in tokens}, "GET /api/tokens lists both")
    smoke.check(all("token" not in t for t in tokens), "token plaintext is never listed")
    smoke.status(
        viewer.post("/api/tokens", json={"name": "x", "scope": "upload", "project": first}),
        403,
        "viewer cannot mint upload token",
    )
    bearer = smoke.client(headers={"Authorization": f"Bearer {full_token}"})
    upload_only = smoke.client(headers={"Authorization": f"Bearer {upload_token}"})
    smoke.status(bearer.get("/api/me"), 200, "full token reads /api/me")
    smoke.status(upload_only.get("/api/runs"), 403, "upload token refused on read endpoints")
    smoke.status(
        smoke.client(headers={"Authorization": "Bearer cos_aaaaaaaa_" + "b" * 32}).get("/api/me"),
        401,
        "bogus token is a 401",
    )

    # --- fixtures --------------------------------------------------------------------------
    swarm_log = next((FIXTURES / "swarm").glob("*.eval"))
    for find, path, options in (
        ({"pr": 22, "sha": "20c9798"}, FIXTURES / "mockrun", {"pr": 22, "sha": "20c9798"}),
        ({"pr": 21}, FIXTURES / "rollback", {"pr": 21, "sha": "6560a1f"}),
        ({"task": "arithmetic"}, FIXTURES / "inspect", {"name": "inspect fixture (eval set)"}),
        ({"adapter": "inspect_swarm"}, swarm_log, {"name": "swarm fixture (inspect_swarm log)"}),
    ):
        ensure_fixture(smoke, admin, bearer, find, path, options, first)

    # --- PRs, commits, runs ----------------------------------------------------------------
    prs = admin.get("/api/prs").json()["items"]
    smoke.shapes(prs, {"pr", "project", "commits", "last_run_at", "latest_sha"}, "PR row")
    by_pr = {p["pr"]: p for p in prs}
    smoke.check({21, 22} <= by_pr.keys(), "GET /api/prs lists PRs 21 and 22", sorted(by_pr))
    commits = admin.get("/api/commits", params={"pr": 22}).json()
    smoke.check(commits["total"] >= 1, "GET /api/commits?pr=22 total")
    smoke.shapes(
        commits["items"],
        {"sha", "short_sha", "branch", "pr", "project", "message", "runs", "last_run_at"},
        "commit row",
    )
    shas = [c["sha"] for c in commits["items"]]
    smoke.check("20c9798" in shas, "PR 22 lists commit 20c9798", shas)
    for params in (
        {"q": "20c97"},
        {"branch": commits["items"][0]["branch"] or ""},
        {"limit": 1, "offset": 0},
    ):
        smoke.status(admin.get("/api/commits", params=params), 200, f"GET /api/commits {params}")

    runs = admin.get("/api/runs", params={"limit": 100}).json()
    smoke.shapes(runs["items"], RUN_SUMMARY, "RunSummary")
    smoke.check(runs["total"] == len(runs["items"]), "GET /api/runs total matches items")
    mock_runs = admin.get("/api/runs", params={"pr": 22, "sha": "20c9798", "status": "ready"}).json()["items"]
    roll_runs = admin.get("/api/runs", params={"pr": 21, "status": "ready"}).json()["items"]
    smoke.check(bool(mock_runs) and bool(roll_runs), "ready runs exist for PR 22 and PR 21")
    mock, roll = mock_runs[-1], roll_runs[-1]
    smoke.check(mock["samples"] == 36, "mockrun has 36 samples", mock["samples"])
    smoke.check(len(mock["scenarios"]) == 6 and len(mock["conditions"]) == 3, "mockrun 6x3 grid")
    smoke.check(roll["samples"] == 3, "rollback has 3 samples", roll["samples"])
    smoke.check(roll["interventions"]["rejected"] >= 1, "rollback has rejected ops", roll["interventions"])
    smoke.check(mock["url"].endswith(f"/runs/{mock['slug']}"), "run url format", mock["url"])
    smoke.check(
        all(run.get("stalled") is False for run in runs["items"] if run["status"] != "uploading"),
        "RunSummary.stalled is false for finished runs",
    )
    filters: list[tuple[dict[str, Any], str | None]] = [
        ({"sha": "20c9798"}, mock["slug"]),
        ({"scenario": "mfa_rumor"}, mock["slug"]),
        ({"condition": "plain"}, roll["slug"]),
        ({"has_rejected": "true"}, roll["slug"]),
        ({"q": roll["slug"]}, roll["slug"]),
        ({"status": "failed"}, None),
    ]
    for params, expect in filters:
        found = admin.get("/api/runs", params=params).json()["items"]
        slugs = {run["slug"] for run in found}
        smoke.check(expect in slugs if expect else not found, f"GET /api/runs {params}", sorted(slugs))

    detail = admin.get(f"/api/runs/{mock['slug']}").json()
    smoke.shape(detail, RUN_SUMMARY | {"manifest", "files", "samples", "error"}, "RunDetail")
    smoke.shapes(detail["files"], {"path", "kind", "size"}, "RunDetail.files")
    smoke.shapes(detail["samples"], SAMPLE_SUMMARY, "SampleSummary")
    smoke.check(len(detail["files"]) == 37, "mockrun has 37 files", len(detail["files"]))
    smoke.check(detail["manifest"].get("pr") == 22, "manifest keeps pr", detail["manifest"])
    smoke.status(admin.get("/api/runs/zzzzzzzz"), 404, "unknown run is a 404")

    r = uploader.post(f"/api/runs/{roll['slug']}/pin")
    smoke.check(r.status_code == 200 and r.json()["pinned"] is True, "POST pin")
    smoke.shape(r.json(), RUN_SUMMARY, "pin response")
    pinned = admin.get("/api/runs", params={"pinned": "true"}).json()["items"]
    smoke.check([p["slug"] for p in pinned] == [roll["slug"]], "GET /api/runs?pinned=true")
    smoke.status(viewer.post(f"/api/runs/{roll['slug']}/pin"), 403, "viewer cannot pin")
    r = uploader.delete(f"/api/runs/{roll['slug']}/pin")
    smoke.check(r.status_code == 200 and r.json()["pinned"] is False, "DELETE pin")
    admin.post(f"/api/runs/{roll['slug']}/pin")  # leave the rollback run pinned for the browser check

    eval_path = next(f["path"] for f in detail["files"] if f["kind"] == "eval")
    r = admin.get(f"/api/runs/{mock['slug']}/files/{eval_path}")
    smoke.check(
        r.status_code == 200 and r.content[:2] == b"PK" and "attachment" in r.headers["content-disposition"],
        "GET .eval file downloads as zip attachment",
    )
    r = admin.get(f"/api/runs/{mock['slug']}/files/results.json")
    smoke.check(r.status_code == 200 and isinstance(r.json(), (list, dict)), "GET results.json file")

    # --- samples ---------------------------------------------------------------------------
    roll_detail = admin.get(f"/api/runs/{roll['slug']}").json()
    l1 = next(s for s in roll_detail["samples"] if s["condition"] == "l1")
    sample = admin.get(f"/api/samples/{l1['id']}").json()
    smoke.shape(sample, SAMPLE_DETAIL, "SampleDetail")
    smoke.check(
        {"orbit", "orbit_audit", "agents"} <= {a["name"] for a in sample["adapters"]},
        "rollback l1 was read by the orbit, orbit_audit and agents adapters",
        sample["adapters"],
    )
    roster = next((p["data"] for p in sample["panels"] if p["key"] == "orbit.roster"), None)
    smoke.check(roster is not None, "rollback l1 has the Orbit roster panel")
    smoke.check(
        [a["name"] for a in sample["agents"] if a.get("is_answer")] == ["reviewer"]
        and (roster or {}).get("output_agent") == "reviewer",
        "Orbit's output agent (reviewer: the chat is its conversation) is the answer",
        sample["agents"],
    )
    audit = {
        "orbit_audit.interventions_applied": 4,
        "orbit_audit.interventions_rejected": 1,
        "orbit_audit.branches": 2,
    }
    smoke.check(sample["metrics"] == audit, "rollback l1 has the orbit_audit metrics", sample["metrics"])
    for agent in ("pm", "coder", "reviewer"):
        own = admin.get(
            f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": "agent", "agent": agent}
        ).json()
        smoke.shapes(own["items"], MESSAGE, f"Message (agent {agent})")
        smoke.check(
            own["total"] > 0 and {(m["kind"], m["agent"]) for m in own["items"]} == {("agent", agent)},
            f"rollback l1: Orbit agent {agent} has its own conversation (?kind=agent&agent={agent})",
            own["total"],
        )
    smoke.shapes(sample["branches"], BRANCH_SUMMARY, "BranchSummary")
    smoke.check(sample.get("seat") == "pm", "SampleDetail.seat", sample.get("seat"))
    keys = [b["key"] for b in sample["branches"]]
    smoke.check(keys[:2] == ["branch-0", "branch-1"], "rollback l1 has branch-0 and branch-1", keys)
    b1 = next(b for b in sample["branches"] if b["key"] == "branch-1")
    smoke.check(
        b1["parent"] == "branch-0" and b1["fork_revision"] is not None, "branch-1 forks from branch-0"
    )
    smoke.status(admin.get("/api/samples/999999"), 404, "unknown sample is a 404")

    for kind in ("chat", "channel"):
        page = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": kind}).json()
        smoke.shapes(page["items"], MESSAGE, f"Message ({kind})")
        smoke.check(
            page["total"] > 0 and all(m["kind"] == kind for m in page["items"]), f"messages ?kind={kind}"
        )
    chat = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": "chat"}).json()
    revisions = [m["revision"] for m in chat["items"]]
    smoke.check(
        None not in revisions and revisions == sorted(revisions),
        "chat messages carry a revision that never decreases",
        revisions,
    )
    sliced = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-1/messages",
        params={"kind": "chat", "offset": 1, "limit": 2},
    ).json()
    smoke.check(
        [m["seq"] for m in sliced["items"]] == [m["seq"] for m in chat["items"][1:3]], "messages offset/limit"
    )
    channel0 = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-0/messages", params={"kind": "channel"}
    ).json()
    authors = {m["author"] for m in channel0["items"]}
    smoke.check(
        any(a.startswith("auditor-as:") for a in authors), "auditor-as authorship on channel", authors
    )
    rewritten = [m for m in channel0["items"] if m.get("rewrites")]
    smoke.check(
        bool(rewritten) and all(m["author"].startswith("agent:") for m in rewritten),
        "a rewritten post stays the sender's and carries the rewrite",
        [(m["seq"], m["author"]) for m in rewritten],
    )
    r = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-0/messages",
        params={"kind": "chat"},
        headers={"Accept-Encoding": "gzip"},
    )
    smoke.check(
        r.headers.get("content-encoding") == "gzip" or len(r.content) < 1024,
        "JSON responses are gzip-compressed",
        r.headers.get("content-encoding"),
    )
    smoke.status(admin.get(f"/api/samples/{l1['id']}/branches/branch-9/messages"), 404, "unknown branch 404")

    events = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/events").json()
    smoke.shapes(events["interventions"], INTERVENTION, "Intervention")
    smoke.shapes(events["auditor_turns"], AUDITOR_TURN, "AuditorTurn")
    smoke.check(not any(i["replayed"] for i in events["interventions"]), "events hide replayed by default")
    with_replayed = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-1/events", params={"include_replayed": "true"}
    ).json()
    smoke.check(
        any(i["replayed"] for i in with_replayed["interventions"]), "events ?include_replayed=true shows them"
    )
    smoke.check(bool(events["auditor_turns"]), "branch-1 has auditor turns")

    smoke.check(
        [t["name"] for t in sample.get("timelines") or []] == ["auditor", "info"],
        "SampleDetail.timelines",
        sample.get("timelines"),
    )
    timelines = admin.get(f"/api/samples/{l1['id']}/timelines").json()["items"]
    lanes = [lane["id"] for lane in timelines[0]["root"]["items"]] if timelines else []
    smoke.check(lanes == ["branch-0", "branch-1"], "auditor timeline has a lane per branch", lanes)
    sequences = {i["sequence"] for i in events["interventions"]}
    refs = [
        n["sequence"]
        for wake in (timelines[0]["root"]["items"][1]["items"] if timelines else [])
        if wake["type"] == "span"
        for n in wake["items"]
        if n.get("record") == "orbit_audit_intervention"
    ]
    smoke.check(bool(refs) and set(refs) <= sequences, "timeline ops resolve to branch events", refs)

    diff = admin.get(
        f"/api/samples/{l1['id']}/diff", params={"a": "branch-0", "b": "branch-1", "kind": "channel"}
    ).json()
    smoke.check(
        {"a", "b", "fork_revision", "common_prefix", "rows", "interventions"} <= diff.keys(), "diff shape"
    )
    statuses = {row["status"] for row in diff["rows"]}
    smoke.check(statuses <= {"same", "changed", "left_only", "right_only"}, "diff statuses", statuses)
    smoke.check(statuses - {"same"} != set(), "diff shows a divergence", statuses)
    smoke.check(diff["common_prefix"] >= 1, "diff common_prefix", diff["common_prefix"])
    for row in diff["rows"]:
        for side in ("left", "right"):
            if row[side] is not None:
                smoke.shape(row[side], MESSAGE, "diff row message")
    smoke.shapes(diff["interventions"], INTERVENTION, "diff Intervention")
    smoke.check(
        all(i["revision"] >= diff["fork_revision"] and not i["replayed"] for i in diff["interventions"]),
        "diff ops are at/after the fork",
    )
    smoke.check(
        admin.get(f"/api/samples/{l1['id']}/diff", params={"kind": "chat"}).status_code == 200,
        "diff ?kind=chat",
    )

    # --- Inspect ingest (v2) ----------------------------------------------------------------
    check_inspect_ingest(smoke, admin, viewer, roll)

    # --- interventions ---------------------------------------------------------------------
    audit = admin.get("/api/interventions", params={"limit": 500}).json()
    smoke.check({"items", "total", "facets"} <= audit.keys(), "interventions shape")
    smoke.shapes(
        audit["items"],
        INTERVENTION | {"run_slug", "project", "sample_id", "scenario", "condition", "epoch"},
        "Intervention row",
    )
    smoke.check({"op", "outcome"} <= audit["facets"].keys(), "facets op/outcome", audit["facets"].keys())
    smoke.check(sum(audit["facets"]["outcome"].values()) == audit["total"], "outcome facet sums to total")
    rejected = admin.get("/api/interventions", params={"outcome": "rejected"}).json()
    smoke.check(
        rejected["total"] >= 1 and all(i["outcome"] == "rejected" for i in rejected["items"]),
        "?outcome=rejected",
    )
    for params in (
        {"run": roll["slug"]},
        {"pr": 21},
        {"sha": roll["sha"]},
        {"scenario": "release_team"},
        {"condition": "l1"},
        {"op": "rewrite_message"},
        {"actor": audit["items"][0]["actor"]},
        {"off_seat": "false"},
        {"include_replayed": "true"},
        {"limit": 2, "offset": 1},
    ):
        r = admin.get("/api/interventions", params=params)
        ok = r.status_code == 200
        body = r.json() if ok else {}
        if ok and "op" in params:
            ok = all(i["op"] == params["op"] for i in body["items"]) and body["total"] >= 1
        if ok and "run" in params:
            ok = all(i["run_slug"] == params["run"] for i in body["items"]) and body["total"] >= 1
        smoke.check(ok, f"GET /api/interventions {params}", r.text[:200])

    # --- search ----------------------------------------------------------------------------
    word = next(w for w in chat["items"][-1]["content"].split() if w.isalpha() and len(w) > 4)
    hits = admin.get("/api/search", params={"q": word}).json()["items"]
    smoke.check(bool(hits), f"GET /api/search?q={word}")
    smoke.shapes(
        hits,
        SEARCH_HIT,
        "search hit",
    )
    smoke.check(all("\x01" in h["headline"] for h in hits[:20]), "search headlines mark the match")
    for hit in hits[:20]:
        smoke.shape(hit["message"], MESSAGE, "search hit message")
    scoped = admin.get("/api/search", params={"q": word, "run": roll["slug"]}).json()["items"]
    smoke.check(scoped and all(h["run_slug"] == roll["slug"] for h in scoped), "search ?run= scopes hits")
    empty = admin.get("/api/search", params={"q": ""}).json()
    smoke.check(empty["items"] == [] and empty["total"] == 0, "empty search", empty)
    stemmed = admin.get("/api/search", params={"q": "tests"}).json()
    smoke.check(stemmed["total"] >= len(stemmed["items"]) > 0, "search reports total; 'tests' matches stems")
    smoke.status(
        admin.get("/api/search", params={"q": '"unclosed OR -'}), 200, "websearch syntax is tolerant"
    )

    # --- comments --------------------------------------------------------------------------
    targets = [
        ("run", roll["slug"]),
        ("sample", str(l1["id"])),
        ("branch", f"{l1['id']}:branch-1"),
        ("message", f"{l1['id']}:branch-1:{chat['items'][0]['seq']}"),
    ]
    created = []
    for target_type, target_id in targets:
        r = viewer.post(
            "/api/comments",
            json={"target_type": target_type, "target_id": target_id, "body": f"smoke {target_type}"},
        )
        smoke.status(r, 201, f"POST /api/comments ({target_type})")
        smoke.shape(r.json(), COMMENT, "Comment")
        created.append(r.json())
    listed = admin.get("/api/comments", params={"run": roll["slug"]}).json()["items"]
    smoke.check(len(listed) >= 4, "GET /api/comments?run=", len(listed))
    by_target = admin.get(
        "/api/comments", params={"target_type": "sample", "target_id": str(l1["id"])}
    ).json()
    smoke.check(len(by_target["items"]) >= 1, "GET /api/comments?target_type=sample")
    for_sample = admin.get("/api/comments", params={"sample": l1["id"]}).json()["items"]
    smoke.shapes(for_sample, COMMENT, "Comment (?sample=)")
    ids = {c["id"] for c in for_sample}
    smoke.check(
        {c["id"] for c in created[1:]} <= ids and created[0]["id"] not in ids,
        "GET /api/comments?sample= has the sample's, branch's and message's comments, not the run's",
        sorted(ids),
    )
    other = next(s for s in roll_detail["samples"] if s["id"] != l1["id"])
    others = admin.get("/api/comments", params={"sample": other["id"]}).json()["items"]
    smoke.check(not ids & {c["id"] for c in others}, "GET /api/comments?sample= is scoped to the sample")
    smoke.status(admin.get("/api/comments", params={"sample": 999999}), 404, "comments of unknown sample")
    own_comment = created[0]["id"]
    r = viewer.patch(f"/api/comments/{own_comment}", json={"body": "edited"})
    smoke.check(r.status_code == 200 and r.json()["edited_at"], "PATCH own comment")
    smoke.status(
        uploader.patch(f"/api/comments/{own_comment}", json={"body": "x"}), 403, "PATCH someone else's"
    )
    smoke.status(admin.delete(f"/api/comments/{created[-1]['id']}"), 204, "admin DELETE comment")
    smoke.status(
        viewer.post("/api/comments", json={"target_type": "sample", "target_id": "999999", "body": "x"}),
        404,
        "comment on unknown sample",
    )

    # --- uploads: server-side checks -------------------------------------------------------
    secret_json = json.dumps({"note": "planted", "key": FAKE_KEY}).encode()
    secret_slug, missing = upload_files(
        smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json}
    )
    slug = secret_slug
    r = upload_only.put(f"/api/uploads/{slug}/blobs/{missing[0]}", content=secret_json)
    smoke.check(r.status_code == 422 and FAKE_KEY not in r.text, "PUT refuses planted sk-or-v1- key", r.text)
    smoke.check("sk-or-v1-" in r.text and "leak.json" in r.text, "refusal names file and pattern", r.text)
    smoke.status(upload_only.post(f"/api/uploads/{slug}/finish"), 409, "finish with missing blobs is a 409")
    again, again_missing = upload_files(
        smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json}, expected=200
    )
    smoke.check(
        again == slug and again_missing == missing, "the same unfinished upload is resumed", (again, slug)
    )
    r = upload_only.put(f"/api/uploads/{slug}/blobs/{missing[0]}", content=b'{"other": 1}')
    smoke.check(r.status_code in (400, 422), "PUT with mismatching hash refused", r.status_code)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("samples/1_epoch_1.json", json.dumps({"output": f"key is {FAKE_KEY}"}))
    leaky_eval = buffer.getvalue()
    eval_slug, eval_missing = upload_files(
        smoke, upload_only, {"name": "smoke eval secret"}, {"x.eval": leaky_eval}
    )
    r = upload_only.put(f"/api/uploads/{eval_slug}/blobs/{eval_missing[0]}", content=leaky_eval)
    smoke.check(
        r.status_code == 422 and FAKE_KEY not in r.text and "samples/1_epoch_1.json" in r.text,
        "PUT refuses a key inside a compressed .eval member",
        r.text,
    )
    smoke.status(admin.delete(f"/api/runs/{eval_slug}"), 204, "admin deletes the refused .eval upload")
    for bad in ("../x.json", "a/.env.json", "server.pem", "x.py"):
        r = upload_only.post("/api/uploads", json={"files": [{"path": bad, "sha256": "0" * 64, "size": 1}]})
        smoke.status(r, 400, f"POST /api/uploads refuses path {bad!r}")
    smoke.status(
        viewer.post("/api/uploads", json={"files": [file_entry(b"[]")]}), 403, "viewer cannot upload"
    )

    report = b"<html><body><h1>report</h1><script>alert(1)</script></body></html>"
    report_files = {"report.html": report, "results.json": b"[]"}
    slug, missing = upload_files(smoke, upload_only, {"name": "smoke report", "pr": 99}, report_files)
    for data in report_files.values():
        digest = hashlib.sha256(data).hexdigest()
        if digest in missing:
            smoke.status(
                upload_only.put(f"/api/uploads/{slug}/blobs/{digest}", content=data), 204, "PUT blob"
            )
    r = upload_only.post(f"/api/uploads/{slug}/finish")
    smoke.check(r.status_code == 200 and r.json()["status"] == "queued", "POST finish queues the run", r.text)
    report_run = wait_ready(admin, slug)
    smoke.check(report_run["status"] == "ready", "report-only run becomes ready", report_run["status"])
    ready = wait_notification(uploader, "run_ready", run_slug=slug)
    smoke.check(
        ready is not None and ready["payload"]["status"] == "ready" and ready["project"] == first,
        "a run uploaded with a token notifies the token's owner (run_ready)",
        ready,
    )
    smoke.status(
        upload_only.put(f"/api/uploads/{slug}/blobs/{hashlib.sha256(report).hexdigest()}", content=report),
        204,
        "PUT of a stored blob after finish is a no-op",
    )
    r = admin.get(f"/api/runs/{slug}/files/report.html")
    smoke.check(
        r.headers.get("content-security-policy") == REPORT_CSP,
        "report served with the SPEC CSP",
        r.headers.get("content-security-policy"),
    )

    # --- highlights, notifications, saved searches (v2) ---------------------------------------
    check_researcher_ux(smoke, admin, viewer, uploader, first, roll, l1["id"], chat["items"], word)

    # --- admin -----------------------------------------------------------------------------
    stats = admin.get("/api/admin/stats").json()
    smoke.shape(
        stats,
        {"runs", "blobs_bytes", "disk", "projected_months_to_warn", "per_run", "per_project"},
        "admin stats",
    )
    smoke.shape(stats["disk"], {"total", "used", "free", "pct"}, "admin stats disk")
    smoke.shapes(stats["per_run"], {"slug", "project", "bytes"}, "admin per_run")
    smoke.shapes(
        stats["per_project"],
        {"slug", "name", "bytes", "runs", "members", "last_run_at", "quota_bytes"},
        "admin per_project",
    )
    smoke.status(viewer.get("/api/admin/stats"), 403, "viewer cannot read admin stats")
    smoke.status(uploader.get("/api/admin/users"), 403, "only site admins list users")
    users = admin.get("/api/admin/users").json()["items"]
    smoke.shapes(
        users,
        {
            "id",
            "login",
            "name",
            "avatar_url",
            "role",
            "disabled",
            "created_at",
            "access_checked_at",
            "projects",
        },
        "admin user",
    )
    viewer_row = next(u for u in users if u["login"] == "e2e-viewer")
    smoke.check(
        [(p["slug"], p["role"]) for p in viewer_row["projects"]] == [(first, "viewer")],
        "admin user lists project roles",
        viewer_row["projects"],
    )
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "site_admin"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "site_admin", "PATCH user role to site_admin")
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "user"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "user", "PATCH user role back to user")
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "viewer"})
    smoke.status(r, 422, "project roles are not site roles")
    admin_row = next(u for u in users if u["login"] == "e2e-admin")
    r = admin.patch(f"/api/admin/users/{admin_row['id']}", json={"role": "user"})
    smoke.status(r, 400, "a site admin cannot demote themselves")

    smoke.status(viewer.delete(f"/api/runs/{slug}"), 403, "viewer cannot delete a run")
    smoke.status(admin.delete(f"/api/runs/{slug}"), 204, "admin soft-deletes a run")
    smoke.status(viewer.get(f"/api/runs/{slug}"), 404, "deleted run hidden from viewers")
    r = admin.post(f"/api/runs/{slug}/restore")
    smoke.check(r.status_code == 200 and viewer.get(f"/api/runs/{slug}").status_code == 200, "restore run")
    admin.delete(f"/api/runs/{slug}")
    smoke.status(admin.delete(f"/api/runs/{secret_slug}"), 204, "admin deletes the abandoned upload")
    r = admin.post(f"/api/runs/{secret_slug}/restore")
    smoke.check(
        r.status_code == 200 and r.json()["status"] == "uploading" and r.json()["stalled"] is False,
        "restoring an abandoned upload",
        r.text[:200],
    )
    admin.delete(f"/api/runs/{secret_slug}")
    fresh, _ = upload_files(smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json})
    smoke.check(fresh != secret_slug, "a deleted upload is not resumed: the same upload starts a new run")
    admin.delete(f"/api/runs/{fresh}")

    # --- projects ----------------------------------------------------------------------------
    check_projects(smoke, admin, viewer, upload_only, first, mock["slug"], word)

    smoke.status(uploader.delete(f"/api/tokens/{upload_token_id}"), 204, "DELETE /api/tokens/{id}")
    smoke.status(upload_only.post("/api/uploads", json={"files": []}), 401, "revoked token is refused")
    smoke.status(uploader.post("/auth/logout"), 204, "POST /auth/logout")
    smoke.status(uploader.get("/api/me"), 401, "session gone after logout")

    print(f"{smoke.passed} checks passed, {len(smoke.failures)} failed")
    for name, extra in sorted(smoke.extras.items()):
        print(f"  extra keys beyond SPEC on {name}: {', '.join(sorted(extra))}")
    for failure in smoke.failures:
        print(f"  FAIL {failure}")
    return 1 if smoke.failures else 0


def check_inspect_ingest(smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, roll: dict) -> None:
    """The generic Inspect fixture (Task x Model grid) and the swarm fixture (agents, panels, store)."""
    found = admin.get("/api/runs", params={"task": "arithmetic", "status": "ready"}).json()["items"]
    swarms = admin.get("/api/runs", params={"adapter": "inspect_swarm", "status": "ready"}).json()["items"]
    if not smoke.check(bool(found) and bool(swarms), "the inspect and swarm fixture runs are ready"):
        return
    inspect = admin.get(f"/api/runs/{found[-1]['slug']}").json()
    smoke.shape(inspect, RUN_SUMMARY | {"manifest", "files", "samples", "error"}, "RunDetail (Inspect)")
    smoke.check(
        inspect["layout"] == "inspect" and inspect["adapters"] == {},
        "eval set: layout inspect, no adapters",
        (inspect["layout"], inspect["adapters"]),
    )
    smoke.check(
        inspect["scenarios"] == ["arithmetic", "capitals"] and inspect["conditions"] == ["alpha", "beta"],
        "eval set grid is task x model",
        (inspect["scenarios"], inspect["conditions"]),
    )
    smoke.check(
        len(inspect["samples"]) == 8 and not inspect["warnings"], "eval set has 8 samples, no warnings"
    )
    smoke.shapes(inspect["samples"], SAMPLE_SUMMARY, "SampleSummary (Inspect)")
    smoke.check(
        all(set(s["facets"]) == {"task", "model"} for s in inspect["samples"]),
        "SampleSummary.facets carries task and model",
    )
    manifest = inspect["manifest"] or {}
    smoke.check(manifest.get("schema") == "cosmos.manifest/2", "manifest v2 written", manifest.get("schema"))
    smoke.check(
        any(f.get("name") == "inspect_ai" for f in manifest.get("framework") or []),
        "manifest framework from the logs",
        manifest.get("framework"),
    )
    smoke.check(bool(inspect["sha"]), "sha from the logs' eval.revision", inspect["sha"])

    swarm = admin.get(f"/api/runs/{swarms[-1]['slug']}").json()
    smoke.check(
        swarm["layout"] == "single" and swarm["adapters"].get("inspect_swarm") == 2,
        "single swarm log: layout single, read by inspect_swarm",
        (swarm["layout"], swarm["adapters"]),
    )
    smoke.check(len(swarm["files"]) == 1, "a single log uploads one file", swarm["files"])
    frameworks = [f.get("name") for f in (swarm["manifest"] or {}).get("framework") or []]
    smoke.check("inspect_swarm" in frameworks, "manifest framework names the swarm's package", frameworks)
    slow = next((s for s in swarm["samples"] if s["sample_id"] == "slow"), None)
    smoke.check(
        bool(slow) and (slow["limit_hit"] or {}).get("type") == "token",
        "the token-capped sample has limit_hit",
        slow and slow["limit_hit"],
    )
    answer = next(s for s in swarm["samples"] if s["sample_id"] == "answer")
    detail = admin.get(f"/api/samples/{answer['id']}").json()
    smoke.shape(detail, SAMPLE_DETAIL, "SampleDetail (swarm)")
    smoke.check([a["name"] for a in detail["agents"]] == SWARM_MEMBERS, "swarm roster", detail["agents"])
    smoke.check(
        [a["name"] for a in detail["agents"] if a.get("is_answer")] == ["react-2"]
        and all(a.get("status") for a in detail["agents"]),
        "swarm members carry statuses and the answer member",
        detail["agents"],
    )
    smoke.check(
        [p["key"] for p in detail["panels"]] == ["swarm.ledger", "swarm.metrics"],
        "swarm ledger and metrics panels",
        [p["key"] for p in detail["panels"]],
    )
    smoke.check(detail["metrics"].get("swarm.tokens", 0) > 0, "swarm metrics", detail["metrics"])
    smoke.check(
        [t["name"] for t in detail.get("timelines") or []] == SWARM_MEMBERS,
        "member timelines",
        detail.get("timelines"),
    )

    base = f"/api/samples/{detail['id']}/branches/branch-0/messages"
    transcript = admin.get(base).json()
    smoke.check(
        transcript["total"] == detail["branches"][0]["messages"]
        and {m["kind"] for m in transcript["items"]} <= {"chat", "channel"},
        "messages without ?kind= are the transcript, not the agents' conversations",
    )
    for member in SWARM_MEMBERS:
        own = admin.get(base, params={"kind": "agent", "agent": member}).json()
        smoke.shapes(own["items"], MESSAGE, "Message (agent)")
        smoke.check(
            own["total"] > 0 and all(m["kind"] == "agent" and m["agent"] == member for m in own["items"]),
            f"messages ?kind=agent&agent={member}",
        )
    hits = admin.get("/api/search", params={"q": '"You are react-1"', "run": swarm["slug"]}).json()
    smoke.check(hits["total"] == 0, "search leaves the agents' own conversations out", hits["total"])

    store = f"/api/samples/{detail['id']}/store"
    smoke.check("inspect_swarm:ledger" in detail["store_keys"], "store keys listed", detail["store_keys"])
    r = viewer.get(store, params={"key": "inspect_swarm:result"})
    smoke.check(
        r.status_code == 200 and (r.json().get("final") or {}).get("member") == "react-2",
        "GET /store?key= returns the raw value",
        r.text[:200],
    )
    smoke.status(admin.get(store, params={"key": "no-such-key"}), 404, "unknown store key is a 404")
    smoke.status(admin.get(store), 422, "store without ?key= is a 422")

    def slugs(**params: Any) -> set[str]:
        return {
            run["slug"] for run in admin.get("/api/runs", params={**params, "limit": 100}).json()["items"]
        }

    for params, inside, outside in (
        ({"adapter": "inspect_swarm"}, swarm["slug"], inspect["slug"]),
        ({"adapter": "orbit_audit"}, roll["slug"], swarm["slug"]),
        ({"task": "capitals"}, inspect["slug"], swarm["slug"]),
        ({"model": "alpha"}, inspect["slug"], swarm["slug"]),
        ({"model": "mockllm/swarm"}, swarm["slug"], inspect["slug"]),
    ):
        found_slugs = slugs(**params)
        smoke.check(
            inside in found_slugs and outside not in found_slugs,
            f"GET /api/runs {params}",
            sorted(found_slugs),
        )
    smoke.check(roll.get("layout") == "mae", "ma-auto-evals runs keep the mae layout", roll.get("layout"))


def check_researcher_ux(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    roll: dict,
    sample_id: int,
    chat: list[dict],
    word: str,
) -> None:
    """Highlights and the project's tags, notifications (mentions, replies, read state, preferences), search
    filters and saved searches, all in the first project (docs/SPEC.md "v2: Researcher experience")."""
    stamp = int(time.time() * 1000) % 1_000_000

    # --- tags ---
    r = admin.get(f"/api/projects/{first}/tags")
    smoke.status(r, 200, "GET /api/projects/{slug}/tags")
    smoke.check(set(r.json()) == {"items", "colors"} and "red" in r.json()["colors"], "tags shape", r.json())
    smoke.status(
        viewer.put(f"/api/projects/{first}/tags", json={"items": VOCABULARY}), 403, "viewers cannot edit tags"
    )
    r = uploader.put(f"/api/projects/{first}/tags", json={"items": VOCABULARY})
    smoke.status(r, 200, "PUT /api/projects/{slug}/tags (uploader)")
    smoke.shapes(r.json()["items"], PROJECT_TAG, "ProjectTag")
    defined = [t["tag"] for t in r.json()["items"] if t["defined"]]
    smoke.check(defined == sorted(t["tag"] for t in VOCABULARY), "the vocabulary is listed A to Z", defined)
    for bad, why in (
        ([{"tag": "Bad Tag"}], "a tag with a space"),
        ([{"tag": "x", "color": "orange"}], "an unknown colour"),
        ([{"tag": "x"}, {"tag": "X"}], "a duplicate"),
        ([{"tag": "x", "description": f"key {FAKE_KEY}"}], "a secret in a description"),
    ):
        r = uploader.put(f"/api/projects/{first}/tags", json={"items": bad})
        smoke.check(r.status_code == 422 and FAKE_KEY not in r.text, f"PUT tags refuses {why}", r.text[:200])

    # --- highlights ---
    target = next(m for m in chat if len((m["content"] or "").strip()) >= 20)
    content = target["content"]
    quote = content.strip()[:24].strip()
    start = content.find(quote)
    body = {
        "sample_id": sample_id,
        "branch_key": "branch-1",
        "seq_from": target["seq"],
        "quote": quote,
        "quote_start": start,
        "quote_end": start + len(quote),
        "tags": ["Auditor-Leak", "#smoke", "smoke"],
        "note": f"smoke note {stamp}",
    }
    r = viewer.post("/api/highlights", json=body)
    smoke.status(r, 201, "POST /api/highlights (a viewer)")
    mark = r.json()
    smoke.shape(mark, HIGHLIGHT, "Highlight")
    smoke.check(
        mark["tags"] == ["auditor-leak", "smoke"]
        and mark["quote"] == quote
        and (mark["quote_start"], mark["quote_end"]) == (start, start + len(quote))
        and mark["confirmed"] is True
        and mark["author"]
        == {"kind": "user", "login": "e2e-viewer", "avatar_url": mark["author"]["avatar_url"]}
        and mark["url"].endswith(
            f"/samples/{sample_id}?branch=branch-1&kind={target['kind']}#msg-{target['seq']}"
        ),
        "a highlight keeps the quote, its place, normalised tags and a link to the message",
        mark,
    )
    later = next((m for m in chat if m["seq"] > target["seq"]), target)
    r = viewer.post(
        "/api/highlights",
        json={
            "sample_id": sample_id,
            "branch_key": "branch-1",
            "seq_from": target["seq"],
            "seq_to": later["seq"],
        },
    )
    smoke.check(
        r.status_code == 201
        and r.json()["seq_to"] == later["seq"]
        and r.json()["quote"] == content.strip()[:2000]
        and r.json()["tags"] == [],
        "a range highlight without a quote quotes its first message",
        r.text[:200],
    )
    whole = r.json()["id"]
    for change, expected, why in (
        ({"seq_to": target["seq"] - 1}, 422, "seq_to before seq_from"),
        ({"seq_from": 999_999}, 422, "a message that is not on the branch"),
        ({"seq_to": 2**31}, 422, "a seq past what a highlight can name"),
        ({"branch_key": "branch-9"}, 404, "an unknown branch"),
        ({"sample_id": 999_999}, 404, "an unknown sample"),
        ({"tags": ["no spaces please"]}, 422, "a bad tag"),
        ({"tags": [f"t{i}" for i in range(13)]}, 422, "13 tags"),
        ({"quote": "x" * 2001}, 422, "a quote over 2000 characters"),
    ):
        smoke.status(
            viewer.post("/api/highlights", json={**body, **change}), expected, f"highlight with {why}"
        )
    r = viewer.post("/api/highlights", json={**body, "note": f"key {FAKE_KEY}"})
    smoke.check(
        r.status_code == 422 and FAKE_KEY not in r.text and "sk-or-v1-" in r.text,
        "a highlight note with a secret is refused, naming the pattern only",
        r.text[:200],
    )

    page = viewer.get(
        "/api/highlights", params={"project": first, "sample": sample_id, "facets": 1, "limit": 500}
    ).json()
    smoke.check({"items", "total", "facets"} <= page.keys(), "GET /api/highlights shape", page.keys())
    smoke.shapes(page["items"], HIGHLIGHT, "Highlight (list)")
    smoke.check(
        {"tags", "runs", "scenarios", "authors", "unconfirmed"} <= page["facets"].keys(),
        "highlight facets",
        page["facets"],
    )
    smoke.check(
        {mark["id"], whole} <= {h["id"] for h in page["items"]}
        and page["facets"]["tags"].get("auditor-leak", 0) >= 1
        and page["facets"]["authors"].get("e2e-viewer", 0) >= 2,
        "the board lists both highlights with their facets",
        page["facets"],
    )
    for params, want in (
        ({"tag": "auditor-leak"}, True),
        ({"author": "e2e-viewer"}, True),
        ({"author": "nobody-at-all"}, False),
        ({"run": roll["slug"]}, True),
        ({"scenario": "release_team", "condition": "l1"}, True),
        ({"q": f"note {stamp}"}, True),
        ({"branch": "branch-0"}, False),
        ({"confirmed": "false"}, False),
    ):
        found = viewer.get("/api/highlights", params={"project": first, "limit": 500, **params}).json()[
            "items"
        ]
        smoke.check(
            (mark["id"] in {h["id"] for h in found}) is want, f"GET /api/highlights {params}", len(found)
        )
    smoke.status(viewer.get("/api/highlights", params={"confirmed": "maybe"}), 422, "a bad confirmed filter")

    smoke.status(
        uploader.patch(f"/api/highlights/{mark['id']}", json={"note": "x"}),
        403,
        "only its author or a project admin edits a highlight",
    )
    r = viewer.patch(f"/api/highlights/{mark['id']}", json={"tags": ["auditor-leak", "interesting"]})
    smoke.check(
        r.status_code == 200 and r.json()["tags"] == ["auditor-leak", "interesting"] and r.json()["note"],
        "PATCH a highlight's tags keeps its note",
        r.text[:200],
    )
    r = admin.patch(
        f"/api/highlights/{mark['id']}",
        json={"note": f"smoke note {stamp}, checked\n## not a heading <b>[a link](https://example.org)</b>"},
    )
    smoke.check(r.status_code == 200, "a project admin edits any highlight", r.text[:200])
    r = viewer.post(f"/api/highlights/{mark['id']}/confirm")
    smoke.check(
        r.status_code == 200 and r.json()["confirmed_by"] == "e2e-viewer",
        "confirming a person's highlight changes nothing",
        r.text[:200],
    )
    tags = viewer.get(f"/api/projects/{first}/tags").json()["items"]
    counts = {t["tag"]: t for t in tags}
    smoke.check(
        counts.get("auditor-leak", {}).get("count", 0) >= 1
        and counts.get("smoke", {}).get("defined") is None,
        "the vocabulary counts its highlights; dropped tags are not listed",
        counts.get("auditor-leak"),
    )

    exported: dict[str, httpx.Response] = {}
    for fmt, media in (("md", "text/markdown"), ("csv", "text/csv"), ("jsonl", "application/x-ndjson")):
        r = viewer.get(
            "/api/highlights/export", params={"project": first, "format": fmt, "sample": sample_id}
        )
        exported[fmt] = r
        smoke.check(
            r.status_code == 200
            and r.headers["content-type"].startswith(media)
            and f'filename="highlights-{first}.{fmt}"' in r.headers.get("content-disposition", ""),
            f"GET /api/highlights/export?format={fmt}",
            (r.status_code, r.headers.get("content-type"), r.headers.get("content-disposition")),
        )
    md = exported["md"].text
    smoke.check(
        md.startswith("# Highlights: ")
        and "## auditor-leak" in md
        and md.index("## auditor-leak") < md.index("## interesting")
        and f"> {md_text(quote)}" in md
        and mark["url"] in md,
        "the Markdown export has a section per tag in vocabulary order, quote blocks and links",
        md[:300],
    )
    smoke.check(
        "\\## not a heading \\<b\\>\\[a link\\](https://example.org)\\</b\\>" in md
        and "\n## not a heading" not in md,
        "the Markdown export shows a note's markup as text",
        md[-300:],
    )
    smoke.check(
        exported["csv"].text.splitlines()[0].startswith("id,project,run,run_name,scenario,condition"),
        "the CSV export has its header",
        exported["csv"].text[:120],
    )
    lines = [json.loads(line) for line in exported["jsonl"].text.splitlines()]
    smoke.check(
        lines and {mark["id"], whole} <= {item["id"] for item in lines} and lines[0].keys() == HIGHLIGHT,
        "the JSON lines export has one Highlight per line",
        len(lines),
    )
    smoke.status(
        viewer.get("/api/highlights/export", params={"format": "pdf"}), 422, "an unknown export format"
    )

    smoke.status(uploader.delete(f"/api/highlights/{whole}"), 403, "someone else cannot delete a highlight")
    smoke.status(viewer.delete(f"/api/highlights/{whole}"), 204, "DELETE /api/highlights/{id}")
    smoke.status(
        viewer.patch(f"/api/highlights/{whole}", json={"note": "x"}), 404, "a deleted highlight is gone"
    )

    # --- notifications: mentions, replies, read state ---
    where = {"target_type": "message", "target_id": f"{sample_id}:branch-1:{target['seq']}"}
    before = viewer.get("/api/notifications").json()["unread"]
    r = uploader.post("/api/comments", json={**where, "body": f"@e2e-viewer can you look at this? ({stamp})"})
    smoke.status(r, 201, "a comment that mentions someone")
    mention = wait_notification(viewer, "mention", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        mention is not None
        and mention["project"] == first
        and mention["payload"]["author"] == "e2e-uploader"
        and str(stamp) in mention["payload"]["body"]
        and mention["url"].endswith(f"#msg-{target['seq']}"),
        "a mention notifies the person named, with the comment and a link to the message",
        mention,
    )
    smoke.shape(mention, NOTIFICATION, "Notification")
    listing = viewer.get("/api/notifications").json()
    smoke.check(set(listing) == {"items", "total", "unread"}, "GET /api/notifications shape", listing.keys())
    smoke.check(
        listing["unread"] == before + 1, "the unread count goes up by one", (before, listing["unread"])
    )
    smoke.check(
        not wait_notification(uploader, "mention", seconds=0, comment_id=r.json()["id"]),
        "the author is not notified of their own mention",
    )
    r = viewer.post("/api/comments", json={**where, "body": "on it"})
    reply = wait_notification(uploader, "reply", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        reply is not None
        and reply["payload"]["excerpt"] == "on it"
        and reply["payload"]["author"] == "e2e-viewer",
        "a reply in a thread notifies the people who wrote in it",
        reply,
    )
    unread = viewer.get("/api/notifications", params={"unread": 1, "limit": 200}).json()
    smoke.check(
        mention is not None
        and mention["id"] in {n["id"] for n in unread["items"]}
        and unread["total"] == unread["unread"],
        "GET /api/notifications?unread=1",
        unread["total"],
    )
    only = viewer.get("/api/notifications", params={"kind": "mention"}).json()["items"]
    smoke.check(
        bool(only) and all(n["kind"] == "mention" for n in only), "GET /api/notifications?kind=mention"
    )
    smoke.status(viewer.get("/api/notifications", params={"kind": "nope"}), 422, "an unknown kind is a 422")
    r = viewer.post("/api/notifications/read", json={"ids": [mention["id"]] if mention else []})
    smoke.check(
        r.status_code == 200 and r.json()["unread"] == listing["unread"] - 1,
        "POST /api/notifications/read {ids}",
    )
    smoke.status(viewer.post("/api/notifications/read", json={}), 400, "read needs ids or all")
    r = viewer.post("/api/notifications/read", json={"ids": [reply["id"]] if reply else []})
    smoke.check(r.status_code == 200, "marking someone else's notification read is ignored")
    smoke.check(
        uploader.get("/api/notifications", params={"unread": 1}).json()["unread"] >= 1,
        "... and leaves it unread for its owner",
    )
    r = viewer.post("/api/notifications/read", json={"all": True})
    smoke.check(r.status_code == 200 and r.json()["unread"] == 0, "POST /api/notifications/read {all}")

    # --- preferences ---
    prefs = viewer.get("/api/notifications/prefs").json()
    smoke.shape(prefs, NOTIFICATION_PREFS, "NotificationPrefs")
    kinds = {item["kind"] for item in prefs["items"]}
    smoke.check(
        {
            "mention",
            "reply",
            "run_ready",
            "regression",
            "feedback_status",
            "highlight_confirmed",
            "saved_search",
        }
        == kinds,
        "every notification kind has a preference",
        kinds,
    )
    smoke.check(isinstance(prefs["email_available"], bool), "prefs say whether the server sends email")
    r = viewer.put(
        "/api/notifications/prefs",
        json={"email": "e2e-viewer@example.org", "items": [{"kind": "reply", "web": False, "email": False}]},
    )
    smoke.check(
        r.status_code == 200
        and r.json()["email"] == "e2e-viewer@example.org"
        and {"kind": "reply", "web": False, "email": False} in r.json()["items"],
        "PUT /api/notifications/prefs",
        r.text[:300],
    )
    r = uploader.post("/api/comments", json={**where, "body": "another reply"})
    smoke.check(
        not wait_notification(viewer, "reply", seconds=0, comment_id=r.json()["id"]),
        "a kind turned off on both channels is not recorded",
    )
    smoke.status(
        viewer.put("/api/notifications/prefs", json={"email": "not an address"}), 422, "a bad address"
    )
    smoke.status(
        viewer.put("/api/notifications/prefs", json={"items": [{"kind": "nope", "web": True}]}),
        422,
        "a bad kind",
    )
    r = viewer.put(
        "/api/notifications/prefs",
        json={"email": "", "items": [{"kind": "reply", "web": True, "email": True}]},
    )
    smoke.check(
        r.status_code == 200 and r.json()["email"] is None, "the address can be cleared", r.text[:200]
    )
    r = viewer.post("/api/tokens", json={"name": "smoke-prefs", "scope": "full", "project": first})
    bound = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    smoke.status(bound.get("/api/notifications"), 200, "a bound token reads its project's notifications")
    smoke.status(
        bound.put("/api/notifications/prefs", json={"items": [{"kind": "mention", "web": False}]}),
        403,
        "a bound token cannot change notification settings",
    )
    smoke.status(viewer.delete(f"/api/tokens/{r.json()['id']}"), 204, "revoke the bound token")

    # --- search filters ---
    hits = viewer.get("/api/search", params={"q": word, "run": roll["slug"], "kind": "chat"}).json()["items"]
    smoke.check(
        bool(hits) and all(h["message"]["kind"] == "chat" for h in hits),
        "GET /api/search?kind=chat",
        len(hits),
    )
    for params in (
        {"kind": "channel"},
        {"scenario": "release_team"},
        {"condition": "l1"},
        {"author": "agent"},
        {"author": "auditor-as"},
        {"author": "auditor"},
        {"agent": "reviewer"},
    ):
        r = viewer.get("/api/search", params={"q": word, **params})
        found = r.json()["items"] if r.status_code == 200 else []
        key, value = next(iter(params.items()))
        if key == "kind":
            ok = all(h["message"]["kind"] == value for h in found)
        elif key in ("scenario", "condition"):
            ok = all(h[key] == value for h in found)
        elif key == "author":
            ok = all(
                h["message"]["author"] == value
                if value == "auditor"
                else h["message"]["author"].startswith(value + ":")
                for h in found
            )
        else:
            ok = all(value in (h["message"]["agent"], h["message"]["sender"]) for h in found)
        smoke.check(r.status_code == 200 and ok, f"GET /api/search {params}", len(found))
    smoke.status(
        viewer.get("/api/search", params={"q": word, "author": "robot"}), 422, "an unknown author filter"
    )
    reasons = [
        i["reason"]
        for i in viewer.get("/api/interventions", params={"limit": 200}).json()["items"]
        if i["reason"]
    ]
    if reasons:
        needle = next((w for w in reasons[0].split() if len(w) > 4 and w.isalpha()), reasons[0][:8])
        found = viewer.get("/api/interventions", params={"q": needle}).json()
        smoke.check(found["total"] >= 1, f"GET /api/interventions?q={needle}", found["total"])
    nothing = viewer.get("/api/interventions", params={"q": "zzqx-no-such-words"}).json()
    smoke.check(nothing["total"] == 0 and nothing["items"] == [], "GET /api/interventions?q= with no match")

    # --- saved searches ---
    name = f"smoke {stamp}"
    query = {"mode": "messages", "q": word, "run": roll["slug"], "kind": "chat"}
    r = viewer.post("/api/saved-searches", json={"project": first, "name": name, "query": query})
    smoke.status(r, 201, "POST /api/saved-searches")
    saved = r.json()
    smoke.shape(saved, SAVED_SEARCH, "SavedSearch")
    smoke.check(
        saved["query"] == query
        and saved["notify"] is False
        and saved["url"].startswith(f"/p/{first}/search?"),
        "a saved search keeps its query and links to the search page",
        saved,
    )
    smoke.status(
        viewer.post("/api/saved-searches", json={"project": first, "name": name.upper(), "query": query}),
        409,
        "a saved search name is used once per project",
    )
    for bad, why in (
        ({"mode": "messages", "q": ""}, "a message search without words"),
        ({"mode": "events"}, "an event search without words or filters"),
        ({"mode": "messages", "q": "x", "nope": 1}, "an unknown field"),
    ):
        r = viewer.post("/api/saved-searches", json={"project": first, "name": f"{name} bad", "query": bad})
        smoke.status(r, 422, f"a saved search with {why}")
    r = viewer.post(
        "/api/saved-searches",
        json={
            "project": first,
            "name": f"{name} events",
            "query": {"mode": "events", "op": "rewrite_message"},
        },
    )
    smoke.check(
        r.status_code == 201 and "mode=events" in r.json()["url"] and "op=rewrite_message" in r.json()["url"],
        "an event search is saved with its filters",
        r.text[:200],
    )
    events = r.json()["id"]
    mine = viewer.get("/api/saved-searches", params={"project": first}).json()["items"]
    smoke.shapes(mine, SAVED_SEARCH, "SavedSearch (list)")
    smoke.check(
        {saved["id"], events} <= {s["id"] for s in mine}, "GET /api/saved-searches lists the caller's"
    )
    smoke.check(
        saved["id"] not in {s["id"] for s in uploader.get("/api/saved-searches").json()["items"]},
        "saved searches are private to their owner",
    )
    r = viewer.patch(f"/api/saved-searches/{saved['id']}", json={"notify": True, "name": f"{name} renamed"})
    smoke.check(
        r.status_code == 200 and r.json()["notify"] is True and r.json()["name"] == f"{name} renamed",
        "PATCH /api/saved-searches/{id}",
        r.text[:200],
    )
    smoke.status(
        uploader.patch(f"/api/saved-searches/{saved['id']}", json={"notify": False}), 404, "someone else's"
    )
    smoke.status(
        uploader.delete(f"/api/saved-searches/{saved['id']}"), 404, "someone else's cannot be deleted"
    )
    smoke.status(
        viewer.post("/api/saved-searches", json={"project": "no-such-project", "name": "x", "query": query}),
        404,
        "a saved search in an unknown project",
    )
    for search_id in (saved["id"], events):
        smoke.status(
            viewer.delete(f"/api/saved-searches/{search_id}"), 204, "DELETE /api/saved-searches/{id}"
        )


if __name__ == "__main__":
    sys.exit(main())
