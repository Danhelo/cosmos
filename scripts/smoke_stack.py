"""End-to-end API smoke test against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Expects the two fixtures to be uploaded and ready already (see docs/verification.md):
`tests/fixtures/mockrun` on PR 22 and `tests/fixtures/rollback` on PR 21.

    uv run python scripts/smoke_stack.py --url http://localhost:8000

Every SPEC endpoint is called and its response checked against the SPEC shapes. Side effects on the
stack: a few users, tokens, comments and two small extra runs (one soft-deleted again at the end).
Exits 1 if any check fails.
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
from typing import Any

import httpx

RUN_SUMMARY = {
    "slug", "name", "status", "pr", "sha", "short_sha", "branch", "uploader", "created_at", "ready_at",
    "pinned", "scenarios", "conditions", "samples", "interventions", "bytes", "url",
}  # fmt: skip
SAMPLE_SUMMARY = {
    "id",
    "scenario",
    "condition",
    "epoch",
    "sample_id",
    "task",
    "error",
    "branches",
    "interventions",
}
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
COMMENT = {"id", "author", "target_type", "target_id", "run_slug", "body", "created_at", "edited_at"}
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

    def login(self, login: str, role: str) -> httpx.Client:
        client = self.client()
        r = client.get("/auth/dev-login", params={"login": login, "role": role})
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


def wait_ready(client: httpx.Client, slug: str, seconds: float = 60) -> dict:
    deadline = time.monotonic() + seconds
    while True:
        detail = client.get(f"/api/runs/{slug}").json()
        if detail["status"] in ("ready", "failed") or time.monotonic() > deadline:
            return detail
        time.sleep(1)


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
    smoke.shape(me, {"login", "name", "avatar_url", "role"}, "GET /api/me")
    smoke.check(me["role"] == "admin", "admin role from dev-login")

    r = uploader.post("/api/tokens", json={"name": "smoke-full", "scope": "full"})
    smoke.status(r, 201, "POST /api/tokens (full)")
    full_token = r.json()["token"]
    smoke.check(full_token.startswith("cos_") and len(full_token.split("_")[2]) == 32, "token format")
    r = uploader.post("/api/tokens", json={"name": "smoke-upload", "scope": "upload"})
    upload_token, upload_token_id = r.json()["token"], r.json()["id"]
    tokens = uploader.get("/api/tokens").json()["items"]
    smoke.check({"smoke-full", "smoke-upload"} <= {t["name"] for t in tokens}, "GET /api/tokens lists both")
    smoke.check(all("token" not in t for t in tokens), "token plaintext is never listed")
    smoke.status(
        viewer.post("/api/tokens", json={"name": "x", "scope": "upload"}),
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

    # --- PRs, commits, runs ----------------------------------------------------------------
    prs = admin.get("/api/prs").json()["items"]
    smoke.shapes(prs, {"pr", "commits", "last_run_at", "latest_sha"}, "PR row")
    by_pr = {p["pr"]: p for p in prs}
    smoke.check({21, 22} <= by_pr.keys(), "GET /api/prs lists PRs 21 and 22", sorted(by_pr))
    commits = admin.get("/api/commits", params={"pr": 22}).json()
    smoke.check(commits["total"] >= 1, "GET /api/commits?pr=22 total")
    smoke.shapes(
        commits["items"], {"sha", "short_sha", "branch", "pr", "message", "runs", "last_run_at"}, "commit row"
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
    smoke.shape(
        sample, SAMPLE_SUMMARY | {"agents", "models", "scores", "results", "branches"}, "SampleDetail"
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
        [t["name"] for t in sample.get("timelines") or []] == ["auditor"],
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

    # --- interventions ---------------------------------------------------------------------
    audit = admin.get("/api/interventions", params={"limit": 500}).json()
    smoke.check({"items", "total", "facets"} <= audit.keys(), "interventions shape")
    smoke.shapes(
        audit["items"],
        INTERVENTION | {"run_slug", "sample_id", "scenario", "condition", "epoch"},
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
        {"message", "run_slug", "sample_id", "scenario", "condition", "epoch", "branch_key", "headline"},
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
    first = created[0]["id"]
    r = viewer.patch(f"/api/comments/{first}", json={"body": "edited"})
    smoke.check(r.status_code == 200 and r.json()["edited_at"], "PATCH own comment")
    smoke.status(uploader.patch(f"/api/comments/{first}", json={"body": "x"}), 403, "PATCH someone else's")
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
    smoke.status(viewer.post("/api/uploads", json={"files": []}), 403, "viewer cannot upload")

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

    # --- admin -----------------------------------------------------------------------------
    stats = admin.get("/api/admin/stats").json()
    smoke.shape(stats, {"runs", "blobs_bytes", "disk", "projected_months_to_warn", "per_run"}, "admin stats")
    smoke.shape(stats["disk"], {"total", "used", "free", "pct"}, "admin stats disk")
    smoke.shapes(stats["per_run"], {"slug", "bytes"}, "admin per_run")
    smoke.status(viewer.get("/api/admin/stats"), 403, "viewer cannot read admin stats")
    users = admin.get("/api/admin/users").json()["items"]
    viewer_row = next(u for u in users if u["login"] == "e2e-viewer")
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "uploader"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "uploader", "PATCH user role")
    admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "viewer"})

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


if __name__ == "__main__":
    sys.exit(main())
