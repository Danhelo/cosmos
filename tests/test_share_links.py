"""Share links (docs/specs/09-share-links.md): who creates and revokes them, and that a link reaches its target
and nothing else, for anyone holding it.

Like test_isolation.py, the world (two runs in the first project, one in "beta", all parsed) is built once per
module; tests that change it (sharing turned off, a run deleted) put it back.
"""

from __future__ import annotations

import hashlib
import logging
import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import _truncate, dev_login, upload
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from cosmos import migrations
from cosmos.api import runs as runs_api
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.ingest.load import compact_samples
from cosmos.logs import RedactSecrets
from cosmos.models import Message, Run, Sample, ShareLink
from cosmos.projects import ShareScope, share_caller
from cosmos.scan import scan_text
from cosmos.sharing import (
    GONE,
    RateLimiter,
    ViewCounter,
    parse_target,
    redact,
    utcnow,
)
from cosmos.worker import remove_stale_uploads, run_worker

FIXTURES = Path(__file__).parent / "fixtures"
TOKEN = re.compile(r"css_[a-z0-9]{8}_[a-z0-9]{32}")
SHARED_HEADERS = {
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
}


@dataclass
class World:
    settings: Settings
    app: FastAPI
    engine: Engine
    anna: TestClient  # uploader in "default"
    ivo: TestClient  # another uploader in "default"
    boss: TestClient  # admin of "default"
    vic: TestClient  # viewer in "default"
    bert: TestClient  # uploader in "beta" only
    ada: TestClient  # site admin
    anon: TestClient
    run: str
    other_run: str  # another run of "default"
    beta_run: str
    sample: int  # the l1 sample of `run`: branch-0 and branch-1
    sibling: int  # the l0 sample of `run`
    other_sample: int  # the l1 sample of `other_run`
    beta_sample: int

    def share(self, client: TestClient | None = None, **body) -> dict:
        created = (client or self.anna).post("/api/share-links", json=body)
        assert created.status_code == 201, created.text
        return created.json()

    def db(self) -> Session:
        return Session(self.engine)


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("share")
    dist = tmp / "web"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>cosmos</title><div id=root></div>")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="share-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=dist,
        share_rate_per_minute=100_000,
    )
    app = create_app(settings)
    names = ("anna", "ivo", "boss", "vic", "bert", "ada", "anon")
    clients = {name: TestClient(app) for name in names}
    dev_login(clients["ada"], "ada", "admin")
    assert clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    dev_login(clients["anna"], "anna", "uploader")
    dev_login(clients["ivo"], "ivo", "uploader")
    dev_login(clients["boss"], "boss", "admin", "default")
    dev_login(clients["vic"], "vic", "viewer")
    dev_login(clients["bert"], "bert", "uploader", "beta")

    run = upload(clients["anna"], FIXTURES / "rollback", {"sha": "a" * 40, "branch": "one"})
    other_run = upload(clients["anna"], FIXTURES / "rollback", {"sha": "b" * 40, "branch": "two"})
    beta_run = upload(clients["bert"], FIXTURES / "rollback", {"sha": "c" * 40})
    assert run_worker(settings, once=True) == 3

    def sample(client: TestClient, slug: str, condition: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == condition)

    on = clients["boss"].patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200 and on.json()["settings"]["sharing"] == {"enabled": True, "max_days": 30}
    try:
        yield World(
            settings=settings,
            app=app,
            engine=engine,
            **clients,
            run=run,
            other_run=other_run,
            beta_run=beta_run,
            sample=sample(clients["anna"], run, "l1"),
            sibling=sample(clients["anna"], run, "l0"),
            other_sample=sample(clients["anna"], other_run, "l1"),
            beta_sample=sample(clients["bert"], beta_run, "l1"),
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


def shared(world: World, token: str, path: str = "", client: TestClient | None = None, **params):
    return (client or world.anon).get(f"/api/shared/{token}{path}", params=params)


def ok(response) -> dict:
    assert response.status_code == 200, response.text
    return response.json()


def gone(response) -> None:
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == GONE


def missing(response) -> None:
    """A 404 of something outside the link's target: the link itself still opens."""
    assert response.status_code == 404, response.text
    assert response.json()["detail"] != GONE


# --- creating, listing, revoking ----------------------------------------------------------------


def test_creating_a_link(world: World):
    made = world.share(target_type="run", target_id=world.run, note="for the review")
    token = made["token"]
    assert TOKEN.fullmatch(token) and made["url"] == f"http://testserver/s/{token}"
    assert made["prefix"] == token[4:12] and made["status"] == "live" and made["views"] == 0
    assert made["project"] == "default" and made["run_slug"] == world.run and made["sample"] is None
    assert made["created_by"]["login"] == "anna" and made["can_revoke"] is True
    assert made["include_comments"] is False and made["include_files"] is False
    life = made["expires_at"]
    assert life is not None
    # the default life is 7 days
    with world.db() as db:
        row = db.get(ShareLink, made["id"])
        assert row is not None and abs(row.expires_at - (utcnow() + timedelta(days=7))) < timedelta(minutes=5)
        # only the token's hash is stored, in no column at all in clear
        assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
        dump = db.execute(text("SELECT share_links::text FROM share_links")).scalars().all()
        assert dump and not any(token in line or token[13:] in line for line in dump)

    branch = world.share(target_type="branch", target_id=f" {world.sample}:branch-1 ", expires_in_days=30)
    assert branch["target_id"] == f"{world.sample}:branch-1"
    assert branch["sample"]["id"] == world.sample and branch["sample"]["condition"] == "l1"
    ranged = world.share(target_type="range", target_id=f"{world.sample}:branch-1:2-5", include_files=True)
    assert ranged["target_id"] == f"{world.sample}:branch-1:2-5" and ranged["include_files"] is True


def test_creation_rules(world: World):
    def create(client: TestClient, **body):
        return client.post("/api/share-links", json={"target_type": "run", "target_id": world.run, **body})

    # viewers cannot share; people outside the project do not see the run
    assert create(world.vic).status_code == 403
    assert create(world.bert).status_code == 404
    assert create(world.anon).status_code == 401
    # admins can
    assert create(world.boss).status_code == 201
    # sharing is off in "beta"
    off = world.bert.post("/api/share-links", json={"target_type": "run", "target_id": world.beta_run})
    assert off.status_code == 403 and "turned off" in off.json()["detail"]
    # the project's max_days caps a link's life; no expiry only where max_days is null
    long = create(world.anna, expires_in_days=31)
    assert long.status_code == 422 and "within 30 days" in long.json()["detail"]
    assert create(world.anna, expires_in_days=None).status_code == 422
    assert create(world.anna, expires_in_days=366).status_code == 422
    assert create(world.anna, expires_in_days=0).status_code == 422
    try:
        assert world.boss.patch(
            "/api/projects/default", json={"settings": {"sharing": {"enabled": True, "max_days": None}}}
        ).json()["settings"]["sharing"] == {"enabled": True, "max_days": None}
        forever = create(world.anna, expires_in_days=None)
        assert forever.status_code == 201 and forever.json()["expires_at"] is None
        assert create(world.anna, expires_in_days=365).status_code == 201
        world.boss.patch(
            "/api/projects/default", json={"settings": {"sharing": {"enabled": True, "max_days": 3}}}
        )
        # the default 7 days shortened to the project's 3
        short = create(world.anna).json()
        with world.db() as db:
            row = db.get(ShareLink, short["id"])
            assert abs(row.expires_at - (utcnow() + timedelta(days=3))) < timedelta(minutes=5)
    finally:
        world.boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})

    # targets the caller cannot see, or that do not exist, are 404; malformed ids 422
    with world.db() as db:
        # the branch's last message of any kind (an agent's own conversation numbers on from the transcript)
        last = db.scalar(
            select(func.max(Message.seq)).where(
                Message.sample_fk == world.sample, Message.branch_key == "branch-1"
            )
        )
    for target_type, target_id, status in [
        ("sample", str(world.beta_sample), 404),
        ("run", world.beta_run, 404),
        ("run", "no-such-run", 404),
        ("sample", "999999", 404),
        ("branch", f"{world.sample}:branch-9", 404),
        ("range", f"{world.sample}:branch-9:1-2", 404),
        ("sample", "abc", 422),
        ("branch", str(world.sample), 422),
        ("range", f"{world.sample}:branch-1:5-2", 422),
        ("range", f"{world.sample}:branch-1:5", 422),
        ("thread", str(world.sample), 422),
        # a range holds at least one of its branch's messages
        ("range", f"{world.sample}:branch-1:{last + 1}-{last + 400}", 422),
        ("range", f"{world.sample}:branch-1:{last}-{last + 400}", 201),
    ]:
        made = world.anna.post("/api/share-links", json={"target_type": target_type, "target_id": target_id})
        assert made.status_code == status, (target_type, target_id, made.text)
    empty = world.anna.post(
        "/api/share-links",
        json={"target_type": "range", "target_id": f"{world.sample}:branch-1:{last + 1}-{last + 400}"},
    )
    assert "holds none of branch-1's messages" in empty.json()["detail"]
    # the role is checked first: a viewer gets the 403, not the range's 422
    viewer = world.vic.post(
        "/api/share-links",
        json={"target_type": "range", "target_id": f"{world.sample}:branch-1:{last + 1}-{last + 400}"},
    )
    assert viewer.status_code == 403


def test_range_of_a_compacted_sample(world: World):
    """A compacted sample's messages are restored to check the range, as opening its transcript would."""
    with world.db() as db:
        run_id = db.scalar(select(Run.id).where(Run.slug == world.other_run))
        assert compact_samples(db, [run_id]) == 3
        db.commit()
    made = world.anna.post(
        "/api/share-links", json={"target_type": "range", "target_id": f"{world.other_sample}:branch-1:2-5"}
    )
    assert made.status_code == 201, made.text
    with world.db() as db:
        assert db.get(Sample, world.other_sample).compacted is False
    outside = world.anna.post(
        "/api/share-links",
        json={"target_type": "range", "target_id": f"{world.other_sample}:branch-1:900-901"},
    )
    assert outside.status_code == 422


def test_lowering_max_days_shortens_live_links(world: World):
    """`max_days` caps every link's life from its creation: lowering it (or ending links that never expire)
    shortens the live links at once; raising it again does not lengthen them."""

    def sharing(max_days: int | None) -> None:
        patched = world.boss.patch(
            "/api/projects/default", json={"settings": {"sharing": {"enabled": True, "max_days": max_days}}}
        )
        assert patched.status_code == 200, patched.text

    def row(link: dict) -> ShareLink:
        with world.db() as db:
            found = db.get(ShareLink, link["id"])
            assert found is not None
            return found

    def made_days_ago(link: dict, days: int) -> None:
        with world.db() as db:
            db.execute(
                update(ShareLink)
                .where(ShareLink.id == link["id"])
                .values(created_at=ShareLink.created_at - timedelta(days=days))
            )
            db.commit()

    target = {"target_type": "sample", "target_id": str(world.sample)}
    try:
        sharing(None)
        forever = world.share(**target, expires_in_days=None)
        year = world.share(**target, expires_in_days=365)
        old = world.share(**target, expires_in_days=None)
        made_days_ago(old, 10)
        expired = world.share(**target, expires_in_days=30)
        with world.db() as db:
            db.execute(
                update(ShareLink)
                .where(ShareLink.id == expired["id"])
                .values(expires_at=utcnow() - timedelta(days=1))
            )
            db.commit()
        was_expired = row(expired).expires_at
        revoked = world.share(**target, expires_in_days=None)
        assert world.anna.delete(f"/api/share-links/{revoked['id']}").status_code == 204
        assert ok(shared(world, forever["token"]))["expires_at"] is None

        sharing(7)
        for link in (forever, year):
            capped = row(link)
            assert capped.expires_at == capped.created_at + timedelta(days=7)
            info = ok(shared(world, link["token"]))
            assert info["expires_at"] is not None
        # older than the new cap: no longer available
        assert row(old).expires_at == row(old).created_at + timedelta(days=7)
        gone(shared(world, old["token"]))
        gone(shared(world, old["token"], f"/samples/{world.sample}"))
        listed = ok(world.boss.get("/api/share-links", params={"project": "default", "status": "all"}))
        states = {item["id"]: item["status"] for item in listed["items"]}
        assert states[old["id"]] == "expired" and states[forever["id"]] == "live"
        live = ok(world.boss.get("/api/share-links", params={"project": "default"}))["items"]
        assert old["id"] not in {item["id"] for item in live}
        # links that already ended keep their own state
        assert row(expired).expires_at == was_expired and states[expired["id"]] == "expired"
        assert row(revoked).expires_at is None and states[revoked["id"]] == "revoked"

        # raising the cap again does not lengthen them
        sharing(30)
        capped = row(forever)
        assert capped.expires_at == capped.created_at + timedelta(days=7)
        gone(shared(world, old["token"]))
    finally:
        world.boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})


def test_project_sharing_settings(world: World):
    for bad in ({"max_days": 0}, {"max_days": 366}, {"enabled": "maybe"}, {"enabled": True, "extra": 1}):
        refused = world.boss.patch("/api/projects/default", json={"settings": {"sharing": bad}})
        assert refused.status_code == 422 and "settings.sharing" in refused.json()["detail"], bad
    assert (
        world.anna.patch(
            "/api/projects/default", json={"settings": {"sharing": {"enabled": False}}}
        ).status_code
        == 403
    )
    # every member reads it (the Share button hides itself when sharing is off)
    assert world.vic.get("/api/projects/default").json()["settings"]["sharing"]["enabled"] is True


def test_listing_links(world: World):
    mine = world.share(target_type="sample", target_id=str(world.sample), note="keep")
    boss = world.share(world.boss, target_type="sample", target_id=str(world.sample))
    listed = ok(
        world.anna.get("/api/share-links", params={"target_type": "sample", "target_id": world.sample})
    )
    ids = [item["id"] for item in listed["items"]]
    assert ids[:2] == [boss["id"], mine["id"]]
    assert all("token" not in item and "url" not in item for item in listed["items"])
    assert not any(TOKEN.search(str(item)) for item in listed["items"])
    first = next(item for item in listed["items"] if item["id"] == mine["id"])
    assert first["note"] == "keep" and first["sample"]["id"] == world.sample
    # anna may not revoke the admin's link; the admin may revoke hers
    assert next(item for item in listed["items"] if item["id"] == boss["id"])["can_revoke"] is False
    as_admin = ok(world.boss.get("/api/share-links", params={"project": "default"}))["items"]
    assert all(item["can_revoke"] for item in as_admin)
    # viewers and other projects' members do not list them
    assert world.vic.get("/api/share-links", params={"project": "default"}).status_code == 403
    assert world.vic.get("/api/share-links").json()["items"] == []
    assert world.bert.get("/api/share-links", params={"project": "default"}).status_code == 404
    assert world.bert.get("/api/share-links").json()["items"] == []
    assert world.anon.get("/api/share-links").status_code == 401
    assert world.anna.get("/api/share-links", params={"target_type": "sample"}).status_code == 422


def test_revoking_a_link(world: World):
    made = world.share(target_type="run", target_id=world.run)
    token, path = made["token"], f"/api/share-links/{made['id']}"
    ok(shared(world, token))
    # not the viewer, not another uploader, not another project
    assert world.vic.delete(path).status_code == 403
    assert world.ivo.delete(path).status_code == 403
    assert world.bert.delete(path).status_code == 404
    assert world.anon.delete(path).status_code == 401
    assert world.anna.delete("/api/share-links/999999").status_code == 404
    assert world.anna.delete(path).status_code == 204
    gone(shared(world, token))
    gone(shared(world, token, f"/runs/{world.run}"))
    assert world.anna.delete(path).status_code == 204  # again: nothing changes
    listed = world.anna.get("/api/share-links", params={"status": "all", "project": "default"}).json()
    row = next(item for item in listed["items"] if item["id"] == made["id"])
    assert row["status"] == "revoked" and row["revoked_at"] and row["can_revoke"] is False
    assert made["id"] not in [i["id"] for i in world.anna.get("/api/share-links").json()["items"]]
    # a project admin revokes anyone's link
    other = world.share(target_type="run", target_id=world.run)
    assert world.boss.delete(f"/api/share-links/{other['id']}").status_code == 204
    gone(shared(world, other["token"]))


# --- what a link reaches -------------------------------------------------------------------------


def test_run_link_reaches_the_run_and_its_samples(world: World):
    token = world.share(target_type="run", target_id=world.run)["token"]
    info = ok(shared(world, token))
    assert info["target_type"] == "run" and info["target_id"] == world.run and info["run_slug"] == world.run
    assert info["project"] == {"name": "default", "grid": None} and info["shared_by"] == "anna"
    assert info["expires_at"] and info["sample_id"] is None and info["range"] is None
    assert "note" not in info and "token" not in info

    run = ok(shared(world, token, f"/runs/{world.run}"))
    assert run["slug"] == world.run and len(run["samples"]) == 3 and run["files"] == []
    for sample in run["samples"]:
        detail = ok(shared(world, token, f"/samples/{sample['id']}"))
        assert detail["run_slug"] == world.run and detail["store_keys"] == []
    ok(shared(world, token, f"/samples/{world.sample}/branches/branch-1/messages"))
    ok(shared(world, token, f"/samples/{world.sample}/branches/branch-0/events"))
    ok(shared(world, token, f"/samples/{world.sample}/timelines"))
    ok(shared(world, token, f"/samples/{world.sample}/diff", a="branch-0", b="branch-1"))

    # nothing of another run, of another project, or of the project itself
    missing(shared(world, token, f"/runs/{world.other_run}"))
    missing(shared(world, token, f"/runs/{world.beta_run}"))
    for sample in (world.other_sample, world.beta_sample):
        missing(shared(world, token, f"/samples/{sample}"))
        missing(shared(world, token, f"/samples/{sample}/branches/branch-1/messages"))
        missing(shared(world, token, f"/samples/{sample}/branches/branch-1/events"))
        missing(shared(world, token, f"/samples/{sample}/timelines"))
        missing(shared(world, token, f"/samples/{sample}/diff"))
    # the token is no login: the private API still answers 401
    for path in ("/api/runs", f"/api/runs/{world.run}", f"/api/samples/{world.sample}", "/api/search?q=x"):
        assert world.anon.get(path, headers={"Authorization": f"Bearer {token}"}).status_code == 401
    # and what is not a shared endpoint is not there
    assert shared(world, token, "/runs").status_code in (404, 405)
    assert shared(world, token, "/search", q="x").status_code == 404
    assert shared(world, token, "/interventions").status_code == 404
    assert shared(world, token, "/projects/default").status_code == 404


def test_shared_health_but_no_comparison(world: World):
    """A shared run and sample carry their health (levels and flag counts); the comparison with a baseline
    is another run, which the link does not reach, so it is not shared."""
    token = world.share(target_type="run", target_id=world.run)["token"]
    run = ok(shared(world, token, f"/runs/{world.run}"))
    assert run["health"]["level"] in ("clean", "notice", "dirty")
    assert sum(run["health"]["samples"].values()) == 3
    assert all(sample["health"]["level"] for sample in run["samples"])
    sample = ok(shared(world, token, f"/samples/{world.sample}"))
    assert sample["health"]["level"] in ("clean", "notice", "dirty")
    for base in ("auto", world.other_run):
        assert shared(world, token, f"/runs/{world.run}/compare", base=base).status_code == 404

    # the comparison itself refuses a baseline the caller's link does not reach (other_run's auto baseline
    # is `run` while they share a name and `run`'s branch is the default one)
    with world.db() as db:
        names = dict(
            db.execute(select(Run.slug, Run.name).where(Run.slug.in_([world.run, world.other_run]))).all()
        )
        db.execute(update(Run).where(Run.slug == world.other_run).values(name=names[world.run]))
        db.commit()
    boss = world.boss
    assert (
        boss.patch("/api/projects/default", json={"settings": {"default_branch": "one"}}).status_code == 200
    )
    try:
        member = ok(world.anna.get(f"/api/runs/{world.other_run}/compare"))
        assert member["base"]["slug"] == world.run
        with world.db() as db:
            head = db.scalar(select(Run).where(Run.slug == world.other_run))
            assert head is not None
            caller = share_caller(head.project, ShareScope(link_id=0, run_id=head.id))
            for base in ("auto", world.run):
                with pytest.raises(HTTPException) as refused:
                    runs_api.compare_run(world.other_run, caller, db, world.settings, base=base)
                assert refused.value.status_code == 404
    finally:
        reset = boss.patch("/api/projects/default", json={"settings": {"default_branch": None}})
        assert reset.status_code == 200
        with world.db() as db:
            db.execute(update(Run).where(Run.slug == world.other_run).values(name=names[world.other_run]))
            db.commit()


def test_share_tokens_are_no_credential(world: World):
    """A share token opens its shared endpoints only: not /mcp, the OAuth consent, the health rules,
    feedback, or any write of the API."""
    made = world.share(target_type="run", target_id=world.run, include_comments=True)
    bearer = {"Authorization": f"Bearer {made['token']}"}
    comment = {"target_type": "run", "target_id": world.run, "body": "hi"}
    for method, path, body in (
        ("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
        ("GET", "/api/oauth/consent?request=x", None),
        ("POST", "/api/oauth/consent", {"request": "x", "approve": True}),
        ("GET", "/api/projects/default/health-rules", None),
        ("PUT", "/api/projects/default/health-rules", {"flags": {}}),
        ("POST", "/api/feedback", {"kind": "bug", "body": "broken", "context": {}}),
        ("GET", "/api/feedback/mine", None),
        ("POST", "/api/comments", comment),
        ("POST", f"/api/runs/{world.run}/pin", None),
        ("DELETE", f"/api/runs/{world.run}", None),
        ("POST", "/api/share-links", {"target_type": "run", "target_id": world.run}),
        ("DELETE", f"/api/share-links/{made['id']}", None),
        ("PATCH", "/api/projects/default", {"settings": {"sharing": {"enabled": False}}}),
    ):
        response = world.anon.request(method, path, json=body, headers=bearer)
        assert response.status_code == 401, (method, path, response.status_code)
    # the shared endpoints are reads: a write through them is not routed
    for method, path in (
        ("POST", "/comments"),
        ("DELETE", "/comments/1"),
        ("PUT", f"/runs/{world.run}"),
        ("POST", f"/runs/{world.run}/pin"),
    ):
        response = world.anon.request(method, f"/api/shared/{made['token']}{path}", json=comment)
        assert response.status_code in (404, 405), (method, path, response.status_code)
    ok(shared(world, made["token"]))


def test_shared_pages_carry_no_highlights_or_notifications(world: World):
    """Highlights, notifications, saved searches and tag vocabularies are members' own (docs/specs/08-researcher-ux.md):
    no shared endpoint returns them, and a share token opens none of their endpoints."""
    made = world.anna.post(
        "/api/highlights",
        json={
            "sample_id": world.sample,
            "branch_key": "branch-0",
            "seq_from": 0,
            "tags": ["shared-check"],
            "note": "a note only members read",
        },
    )
    assert made.status_code == 201, made.text
    try:
        link = world.share(target_type="run", target_id=world.run, include_comments=True, include_files=True)
        token = link["token"]
        paths = [
            "",
            f"/runs/{world.run}",
            f"/samples/{world.sample}",
            f"/samples/{world.sample}/branches/branch-0/messages",
            f"/samples/{world.sample}/branches/branch-1/messages",
            f"/samples/{world.sample}/branches/branch-0/events",
            f"/samples/{world.sample}/timelines",
            f"/samples/{world.sample}/diff",
            f"/samples/{world.sample}/store",
        ]
        for path in paths:
            body = shared(world, token, path).text
            assert "shared-check" not in body and "a note only members read" not in body, path
        assert "shared-check" not in shared(world, token, "/comments", sample=world.sample).text
        for path in ("/highlights", "/notifications", "/saved-searches", "/projects/default/tags"):
            assert shared(world, token, path).status_code in (404, 405), path
        bearer = {"Authorization": f"Bearer {token}"}
        for path in (
            "/api/highlights",
            f"/api/highlights?sample={world.sample}&confirmed=any",
            "/api/highlights/export",
            "/api/projects/default/tags",
            "/api/notifications",
            "/api/notifications/prefs",
            "/api/saved-searches",
        ):
            assert world.anon.get(path, headers=bearer).status_code == 401, path
    finally:
        world.anna.delete(f"/api/highlights/{made.json()['id']}")


def test_sample_link_reaches_one_sample(world: World):
    token = world.share(target_type="sample", target_id=str(world.sample))["token"]
    info = ok(shared(world, token))
    assert info["sample_id"] == world.sample and info["run_slug"] is None and info["branch"] is None
    detail = ok(shared(world, token, f"/samples/{world.sample}"))
    assert {b["key"] for b in detail["branches"]} == {"branch-0", "branch-1"}
    for key in ("branch-0", "branch-1"):
        ok(shared(world, token, f"/samples/{world.sample}/branches/{key}/messages"))
        ok(shared(world, token, f"/samples/{world.sample}/branches/{key}/events"))
    ok(shared(world, token, f"/samples/{world.sample}/timelines"))
    ok(shared(world, token, f"/samples/{world.sample}/diff"))
    # not the run, nor its other samples
    missing(shared(world, token, f"/runs/{world.run}"))
    missing(shared(world, token, f"/runs/{world.run}/files/results.json"))
    for sample in (world.sibling, world.other_sample, world.beta_sample):
        missing(shared(world, token, f"/samples/{sample}"))
        missing(shared(world, token, f"/samples/{sample}/branches/branch-0/messages"))


def test_branch_link_reaches_one_branch(world: World):
    token = world.share(target_type="branch", target_id=f"{world.sample}:branch-1", include_files=True)[
        "token"
    ]
    info = ok(shared(world, token))
    assert info["branch"] == "branch-1" and info["sample_id"] == world.sample
    detail = ok(shared(world, token, f"/samples/{world.sample}"))
    assert [b["key"] for b in detail["branches"]] == ["branch-1"]
    assert detail["timelines"] == [] and detail["store_keys"] == []
    events = ok(shared(world, token, f"/samples/{world.sample}/branches/branch-1/events"))
    assert detail["interventions"]["applied"] == sum(
        1 for i in events["interventions"] if i["outcome"] == "applied"
    )
    ok(shared(world, token, f"/samples/{world.sample}/branches/branch-1/messages"))
    # not the other branch, nor what spans them all
    missing(shared(world, token, f"/samples/{world.sample}/branches/branch-0/messages"))
    missing(shared(world, token, f"/samples/{world.sample}/branches/branch-0/events"))
    missing(shared(world, token, f"/samples/{world.sample}/diff", a="branch-0", b="branch-1"))
    missing(shared(world, token, f"/samples/{world.sample}/diff"))
    missing(shared(world, token, f"/samples/{world.sample}/timelines"))
    missing(shared(world, token, f"/samples/{world.sample}/store", key="anything"))
    missing(shared(world, token, f"/runs/{world.run}"))
    missing(shared(world, token, f"/samples/{world.sibling}"))


def test_one_message_by_its_place_through_a_link(world: World):
    """`…/messages/{seq}` answers through a link exactly where the messages list does, and as the member
    route gives it."""
    branch = world.share(target_type="branch", target_id=f"{world.sample}:branch-1")["token"]
    run = world.share(target_type="run", target_id=world.run)["token"]
    items = ok(shared(world, branch, f"/samples/{world.sample}/branches/branch-1/messages"))["items"]
    for m in items[:3]:
        one = ok(
            shared(
                world,
                branch,
                f"/samples/{world.sample}/branches/branch-1/messages/{m['seq']}",
                kind=m["kind"],
            )
        )
        assert one == {**m, "truncated": False}
        member = world.anna.get(
            f"/api/samples/{world.sample}/branches/branch-1/messages/{m['seq']}", params={"kind": m["kind"]}
        )
        assert member.json() == one
    missing(shared(world, branch, f"/samples/{world.sample}/branches/branch-1/messages/9999"))
    # outside the link: the other branch, a sibling, another run, another project
    missing(shared(world, branch, f"/samples/{world.sample}/branches/branch-0/messages/0"))
    for token in (branch, run):
        for sample in (world.sibling, world.other_sample, world.beta_sample):
            missing(shared(world, token, f"/samples/{sample}/branches/branch-1/messages/0"))
    ok(shared(world, run, f"/samples/{world.sibling}/branches/branch-0/messages/0"))
    # the token is no login on the member route
    bearer = {"Authorization": f"Bearer {branch}"}
    path = f"/api/samples/{world.sample}/branches/branch-1/messages/0"
    assert world.anon.get(path, headers=bearer).status_code == 401


def test_one_message_through_a_link_is_never_more_than_the_list(world: World):
    """Every kind of link, each branch, each transcript: `…/messages/{seq}` answers 200 only for a place the
    link's own messages list gives, with that item, and a link that no longer opens gives none."""
    sample = world.sample
    links = {
        "branch-0": world.share(target_type="branch", target_id=f"{sample}:branch-0"),
        "branch-1": world.share(target_type="branch", target_id=f"{sample}:branch-1"),
        "range": world.share(target_type="range", target_id=f"{sample}:branch-1:3-6"),
        "sample": world.share(target_type="sample", target_id=str(sample)),
    }
    answered = 0
    for name, link in links.items():
        for key in ("branch-0", "branch-1"):
            base = f"/samples/{sample}/branches/{key}/messages"
            for kind in ("chat", "channel", "agent"):
                listed = shared(world, link["token"], base, kind=kind)
                items = {m["seq"]: m for m in listed.json()["items"]} if listed.status_code == 200 else {}
                assert listed.status_code == (404 if name.startswith("branch") and name != key else 200)
                for seq in range(max(items, default=0) + 3):
                    one = shared(world, link["token"], f"{base}/{seq}", kind=kind)
                    if seq in items:
                        assert ok(one) == {**items[seq], "truncated": False}, (name, key, kind, seq)
                        answered += 1
                    else:
                        missing(one)
            # without `kind`: a channel post or a chat message of the list, never an agent's own conversation
            whole = shared(world, link["token"], base)
            ids = {m["id"] for m in whole.json()["items"]} if whole.status_code == 200 else set()
            for seq in range(12):
                one = shared(world, link["token"], f"{base}/{seq}")
                assert one.status_code == 404 or one.json()["id"] in ids, (name, key, seq)
    assert answered > 60
    # revoked: the link is gone for this read as for every other
    assert world.anna.delete(f"/api/share-links/{links['sample']['id']}").status_code == 204
    gone(shared(world, links["sample"]["token"], f"/samples/{sample}/branches/branch-1/messages/0"))


def test_range_link_shows_the_whole_sample(world: World):
    token = world.share(target_type="range", target_id=f"{world.sample}:branch-1:3-6")["token"]
    info = ok(shared(world, token))
    assert info["range"] == {"from": 3, "to": 6} and info["branch"] == "branch-1"
    detail = ok(shared(world, token, f"/samples/{world.sample}"))
    assert {b["key"] for b in detail["branches"]} == {"branch-0", "branch-1"}
    ok(shared(world, token, f"/samples/{world.sample}/branches/branch-0/messages"))
    missing(shared(world, token, f"/runs/{world.run}"))
    missing(shared(world, token, f"/samples/{world.sibling}"))


def test_comments_are_shared_only_when_included(world: World):
    def post(target_type: str, target_id: str, body: str) -> None:
        made = world.ivo.post(
            "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": body}
        )
        assert made.status_code == 201, made.text

    post("run", world.run, "on the run")
    post("sample", str(world.sample), "on the sample")
    post("branch", f"{world.sample}:branch-1", "on branch 1")
    post("message", f"{world.sample}:branch-0:1", "on branch 0")
    post("sample", str(world.other_sample), "on another run")

    hidden = world.share(target_type="run", target_id=world.run)["token"]
    missing(shared(world, hidden, "/comments", run=world.run))
    missing(shared(world, hidden, "/comments", sample=world.sample))

    run_token = world.share(target_type="run", target_id=world.run, include_comments=True)["token"]
    assert ok(shared(world, run_token))["include_comments"] is True
    items = ok(shared(world, run_token, "/comments", run=world.run))["items"]
    bodies = {item["body"] for item in items}
    assert {"on the run", "on the sample", "on branch 1", "on branch 0"} <= bodies
    assert "on another run" not in bodies
    assert all(item["author"] == {"kind": "user", "login": "ivo", "avatar_url": None} for item in items)
    missing(shared(world, run_token, "/comments", run=world.other_run))
    missing(shared(world, run_token, "/comments", sample=world.other_sample))
    missing(shared(world, run_token, "/comments", target_type="sample", target_id=str(world.other_sample)))
    assert shared(world, run_token, "/comments").status_code == 400

    sample_token = world.share(target_type="sample", target_id=str(world.sample), include_comments=True)[
        "token"
    ]
    on_sample = {
        i["body"] for i in ok(shared(world, sample_token, "/comments", sample=world.sample))["items"]
    }
    assert on_sample == {"on the sample", "on branch 1", "on branch 0"}
    missing(shared(world, sample_token, "/comments", run=world.run))
    missing(shared(world, sample_token, "/comments", target_type="run", target_id=world.run))

    branch_token = world.share(
        target_type="branch", target_id=f"{world.sample}:branch-1", include_comments=True
    )["token"]
    on_branch = {
        i["body"] for i in ok(shared(world, branch_token, "/comments", sample=world.sample))["items"]
    }
    assert on_branch == {"on branch 1"}
    missing(
        shared(world, branch_token, "/comments", target_type="branch", target_id=f"{world.sample}:branch-0")
    )
    missing(
        shared(
            world, branch_token, "/comments", target_type="message", target_id=f"{world.sample}:branch-0:1"
        )
    )


def test_files_are_shared_only_when_included(world: World):
    without = world.share(target_type="run", target_id=world.run)["token"]
    assert ok(shared(world, without, f"/runs/{world.run}"))["files"] == []
    missing(shared(world, without, f"/runs/{world.run}/files/results.json"))
    detail = ok(shared(world, without, f"/samples/{world.sample}"))
    assert detail["store_keys"] == []
    key = ok(world.anna.get(f"/api/samples/{world.sample}"))["store_keys"][0]
    missing(shared(world, without, f"/samples/{world.sample}/store", key=key))

    token = world.share(target_type="run", target_id=world.run, include_files=True)["token"]
    files = ok(shared(world, token, f"/runs/{world.run}"))["files"]
    assert "results.json" in {f["path"] for f in files}
    report = shared(world, token, f"/runs/{world.run}/files/results.json")
    assert report.status_code == 200 and report.json()["results"]
    for name, value in SHARED_HEADERS.items():
        assert report.headers[name] == value
    assert ok(shared(world, token, f"/samples/{world.sample}"))["store_keys"]
    assert shared(world, token, f"/samples/{world.sample}/store", key=key).status_code == 200
    missing(shared(world, token, f"/runs/{world.other_run}/files/results.json"))
    # a sample link never reaches the run's files: its .eval holds the run's other samples too
    sample_token = world.share(target_type="sample", target_id=str(world.sample), include_files=True)["token"]
    missing(shared(world, sample_token, f"/runs/{world.run}/files/results.json"))
    assert shared(world, sample_token, f"/samples/{world.sample}/store", key=key).status_code == 200


# --- when a link stops opening -------------------------------------------------------------------


def test_expired_links_do_not_open(world: World):
    made = world.share(target_type="sample", target_id=str(world.sample))
    token = made["token"]
    ok(shared(world, token, f"/samples/{world.sample}"))
    with world.db() as db:
        db.execute(
            update(ShareLink)
            .where(ShareLink.id == made["id"])
            .values(expires_at=utcnow() - timedelta(seconds=1))
        )
        db.commit()
    gone(shared(world, token))
    gone(shared(world, token, f"/samples/{world.sample}"))
    listed = world.anna.get("/api/share-links", params={"project": "default", "status": "all"}).json()[
        "items"
    ]
    assert next(i for i in listed if i["id"] == made["id"])["status"] == "expired"
    live = world.anna.get("/api/share-links", params={"project": "default"}).json()["items"]
    assert made["id"] not in {i["id"] for i in live}


def test_unknown_and_tampered_tokens(world: World):
    token = world.share(target_type="run", target_id=world.run)["token"]
    tampered = token[:-1] + ("a" if token[-1] != "a" else "b")
    for bad in (tampered, token.upper(), token[:-1], "css_nope", "anything", token + "x"):
        gone(shared(world, bad))
        gone(shared(world, bad, f"/runs/{world.run}"))


def test_turning_sharing_off_closes_every_link(world: World):
    token = world.share(target_type="run", target_id=world.run)["token"]
    ok(shared(world, token))
    try:
        world.boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": False}}})
        gone(shared(world, token))
        gone(shared(world, token, f"/runs/{world.run}"))
        create = {"target_type": "run", "target_id": world.run}
        assert world.anna.post("/api/share-links", json=create).status_code == 403
    finally:
        world.boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    ok(shared(world, token))


def test_deleted_runs_revoke_their_links(world: World):
    """Deleting a run revokes its live links, so restoring it does not reopen them."""
    sample = world.share(target_type="sample", target_id=str(world.other_sample))
    run = world.share(target_type="run", target_id=world.other_run)
    expired = world.share(target_type="run", target_id=world.other_run)
    with world.db() as db:
        db.execute(
            update(ShareLink)
            .where(ShareLink.id == expired["id"])
            .values(expires_at=utcnow() - timedelta(seconds=1))
        )
        db.commit()
    elsewhere = world.share(target_type="run", target_id=world.run)
    ok(shared(world, sample["token"]))
    assert world.boss.delete(f"/api/runs/{world.other_run}").status_code == 204
    try:
        gone(shared(world, sample["token"]))
        gone(shared(world, run["token"], f"/runs/{world.other_run}"))
        listed = world.boss.get("/api/share-links", params={"project": "default", "status": "all"}).json()
        assert world.other_run not in {item["run_slug"] for item in listed["items"]}
        # admins see a deleted run, but cannot share it
        made = world.boss.post("/api/share-links", json={"target_type": "run", "target_id": world.other_run})
        assert made.status_code == 404
        # another run's links are not touched
        ok(shared(world, elsewhere["token"]))
    finally:
        assert world.boss.post(f"/api/runs/{world.other_run}/restore").status_code == 200
    gone(shared(world, sample["token"]))
    gone(shared(world, run["token"]))
    listed = world.boss.get("/api/share-links", params={"project": "default", "status": "all"}).json()
    states = {item["id"]: item["status"] for item in listed["items"]}
    assert states[sample["id"]] == states[run["id"]] == "revoked"
    assert states[expired["id"]] == "expired" and states[elsewhere["id"]] == "live"
    # the restored run can be shared again
    ok(shared(world, world.share(target_type="run", target_id=world.other_run)["token"]))


def test_abandoned_uploads_revoke_their_links(world: World):
    """The sweep of abandoned uploads is a soft delete too."""
    with world.db() as db:
        run_id = db.scalar(select(Run.id).where(Run.slug == world.other_run))
    link = world.share(target_type="run", target_id=world.other_run)
    with world.db() as db:
        db.execute(update(Run).where(Run.id == run_id).values(status="uploading"))
        db.commit()
    try:
        with world.db() as db:
            assert remove_stale_uploads(db, 0) == 1
        gone(shared(world, link["token"]))
    finally:
        with world.db() as db:
            db.execute(update(Run).where(Run.id == run_id).values(status="ready", deleted_at=None))
            db.commit()
    gone(shared(world, link["token"]))
    with world.db() as db:
        assert db.get(ShareLink, link["id"]).revoked_at is not None


def test_links_close_once_their_creator_cannot_share(world: World):
    """A link opens only while its creator could still create it: an enabled account with `uploader` in the
    link's project. Removing them, a lower role or a disabled account closes their links, so offboarding does
    not leave a never-expiring link (with the raw logs) behind; their role back reopens the links still live."""
    with TestClient(world.app) as uli:
        dev_login(uli, "uli", "uploader")
        made = uli.post(
            "/api/share-links",
            json={"target_type": "run", "target_id": world.run, "include_files": True, "expires_in_days": 30},
        )
        assert made.status_code == 201, made.text
    token, members = made.json()["token"], "/api/projects/default/members"
    with world.db() as db:
        uli_id = db.scalar(text("SELECT id FROM users WHERE login = 'uli'"))
    files = ok(shared(world, token, f"/runs/{world.run}"))["files"]
    eval_file = next(f["path"] for f in files if f["path"].endswith(".eval"))
    assert shared(world, token, f"/runs/{world.run}/files/{eval_file}").status_code == 200
    other = world.share(target_type="run", target_id=world.run)["token"]  # anna's: not touched

    assert world.boss.patch(f"{members}/{uli_id}", json={"role": "viewer"}).status_code == 200
    gone(shared(world, token))
    gone(shared(world, token, f"/runs/{world.run}/files/{eval_file}"))
    assert world.anon.get(f"/s/{token}").status_code == 404
    ok(shared(world, other))
    assert world.boss.patch(f"{members}/{uli_id}", json={"role": "uploader"}).status_code == 200
    ok(shared(world, token))

    assert world.boss.delete(f"{members}/{uli_id}").status_code == 204
    gone(shared(world, token, f"/runs/{world.run}"))
    with TestClient(world.app) as uli:
        dev_login(uli, "uli", "uploader")  # back in the project
    ok(shared(world, token))
    assert world.ada.patch(f"/api/admin/users/{uli_id}", json={"disabled": True}).status_code == 200
    gone(shared(world, token))
    gone(shared(world, token, f"/runs/{world.run}/files/{eval_file}"))
    ok(shared(world, other))


def test_deleted_projects_close_their_links(world: World):
    """A deleted project's links are no longer available, on the API and the page."""
    beta = "/api/projects/beta"
    assert world.ada.patch(beta, json={"settings": {"sharing": {"enabled": True}}}).status_code == 200
    try:
        run = world.share(world.bert, target_type="run", target_id=world.beta_run)
        sample = world.share(world.bert, target_type="sample", target_id=str(world.beta_sample))
        ok(shared(world, run["token"], f"/runs/{world.beta_run}"))
        ok(shared(world, sample["token"], f"/samples/{world.beta_sample}"))
        assert world.ada.delete(beta).status_code == 204
        for token, path in ((run["token"], f"/runs/{world.beta_run}"), (sample["token"], "")):
            gone(shared(world, token))
            gone(shared(world, token, path))
            page = world.anon.get(f"/s/{token}")
            assert page.status_code == 404 and GONE in page.text
            assert page.headers["content-type"].startswith("text/html")
    finally:
        with world.db() as db:
            db.execute(text("UPDATE projects SET deleted_at = NULL WHERE slug = 'beta'"))
            db.commit()
        assert world.ada.patch(beta, json={"settings": {"sharing": {"enabled": False}}}).status_code == 200


# --- the page, headers, limits and logs ----------------------------------------------------------


def test_shared_page_and_headers(world: World):
    token = world.share(target_type="sample", target_id=str(world.sample))["token"]
    page = world.anon.get(f"/s/{token}")
    assert page.status_code == 200 and "<div id=root>" in page.text
    deep = world.anon.get(f"/s/{token}/samples/{world.sample}")
    assert deep.status_code == 200 and "<div id=root>" in deep.text
    for response in (page, deep, shared(world, token), shared(world, token, f"/samples/{world.sample}")):
        for name, value in SHARED_HEADERS.items():
            assert response.headers[name] == value, (response.url, name)
    assert "content-security-policy" in page.headers
    # link previews (spec 08): titled as for someone logged out, whoever opens it, a member included
    for response in (page, deep, world.vic.get(f"/s/{token}/samples/{world.sample}")):
        assert re.findall(r"<title>(.*?)</title>", response.text) == ["cosmos run"]
        assert '<meta property="og:title" content="cosmos run" />' in response.text
        assert "release_team" not in response.text

    revoked = world.share(target_type="run", target_id=world.run)
    assert world.anna.delete(f"/api/share-links/{revoked['id']}").status_code == 204
    for closed in (world.anon.get(f"/s/{revoked['token']}"), world.anon.get("/s/css_aaaaaaaa_" + "b" * 32)):
        assert closed.status_code == 404 and GONE in closed.text
        assert closed.headers["content-type"].startswith("text/html")
        # nothing about what was shared: the only links are the brand (home) and "Sign in to cosmos"
        assert re.findall(r'<a [^>]*href="([^"]*)"', closed.text) == ["/", "/auth/login?next=/"]
        assert "<script" not in closed.text
        for name, value in SHARED_HEADERS.items():
            assert closed.headers[name] == value
    gone_api = shared(world, "nope", "/runs/x")
    for name, value in SHARED_HEADERS.items():
        assert gone_api.headers[name] == value
    # the private pages keep their own headers (titled per caller, spec 08: private, one copy per cookie)
    home = world.anon.get("/")
    assert home.headers["cache-control"] == "private, no-cache"
    assert home.headers["vary"] == "Cookie, Authorization"


def test_views_are_counted_once_per_address_an_hour(world: World):
    made = world.share(target_type="sample", target_id=str(world.sample))
    token = made["token"]
    elsewhere = TestClient(world.app, client=("203.0.113.9", 4000))
    try:
        for _ in range(3):
            ok(shared(world, token))
        ok(shared(world, token, f"/samples/{world.sample}"))  # only the link's own info counts
        ok(shared(world, token, client=elsewhere))
    finally:
        elsewhere.close()
    listed = world.anna.get("/api/share-links", params={"project": "default"}).json()["items"]
    row = next(i for i in listed if i["id"] == made["id"])
    assert row["views"] == 2 and row["last_viewed_at"]


def test_rate_limit(world: World):
    app = create_app(world.settings.model_copy(update={"share_rate_per_minute": 3}))
    token = world.share(target_type="sample", target_id=str(world.sample))["token"]
    try:
        with TestClient(app) as one, TestClient(app, client=("203.0.113.7", 1)) as two:
            assert [shared(world, token, client=one).status_code for _ in range(2)] == [200, 200]
            assert one.get(f"/s/{token}").status_code == 200
            limited = shared(world, token, client=one)
            assert limited.status_code == 429 and 1 <= int(limited.headers["retry-after"]) <= 60
            assert one.get(f"/s/{token}").status_code == 429
            # an unknown token counts too, so tokens cannot be guessed faster
            assert shared(world, "css_aaaaaaaa_" + "b" * 32, client=one).status_code == 429
            # per address; and the rest of the app is not limited
            assert shared(world, token, client=two).status_code == 200
            assert one.get("/healthz").status_code == 200
    finally:
        app.state.engine.dispose()


def test_tokens_are_not_logged(world: World, caplog: pytest.LogCaptureFixture):
    made = world.share(target_type="run", target_id=world.run)
    token, secret = made["token"], made["token"][13:]
    # uvicorn's access log line, through the filter create_app installs
    access = logging.getLogger("uvicorn.access")
    assert any(isinstance(f, RedactSecrets) for f in access.filters)
    with caplog.at_level(logging.DEBUG):
        access.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4", "GET", f"/s/{token}", "1.1", 200)
        logging.getLogger("uvicorn.error").info(f"while serving /api/shared/{token}/runs/x")
        ok(shared(world, token, f"/runs/{world.run}"))
        gone(shared(world, token[:-1] + "0" if token[-1] != "0" else token[:-1] + "1"))
        # a link that lost its last character, or was upper-cased on its way
        access.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4", "GET", f"/s/{token[:-1]}", "1.1", 404)
        access.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4", "GET", f"/s/{token.upper()}", "1.1", 404)
    # what the server logs (the test client's own httpx log has the URLs it requested)
    logged = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith(("httpx", "httpcore")))
    assert secret[:-1] not in logged and secret[:-1].upper() not in logged
    assert f"/s/css_{token[4:12]}_…" in logged


# --- pure parts ----------------------------------------------------------------------------------


def test_redact():
    token = "css_abcdefgh_" + "0123456789abcdefghijklmnopqrstuv"
    assert redact(f"GET /s/{token}/samples/1 HTTP/1.1") == "GET /s/css_abcdefgh_…/samples/1 HTTP/1.1"
    assert redact("css_short_x") == "css_short_x"
    # what is nearly a token is blanked too: a link cut short, re-cased or run on into other text
    assert redact(f"GET /s/{token[:-1]} HTTP/1.1") == "GET /s/css_abcdefgh_… HTTP/1.1"
    assert redact(f"GET /s/{token[:14]}") == "GET /s/css_abcdefgh_…"
    assert redact(f"GET /s/{token.upper()}?x=1") == "GET /s/CSS_ABCDEFGH_…?x=1"
    assert redact(f"GET /api/shared/{token}x9/runs") == "GET /api/shared/css_abcdefgh_…/runs"
    assert redact(f"{token} and {token}") == "css_abcdefgh_… and css_abcdefgh_…"
    assert redact("css_abcdefgh_") == "css_abcdefgh_"


def test_scan_finds_share_tokens():
    token = "css_abcdefgh_" + "0123456789abcdefghijklmnopqrstuv"
    assert scan_text(f"see https://cosmos.example/s/{token}") == "css_"
    assert scan_text(token.encode()) == "css_"
    assert scan_text("access_abcdefgh_" + "0123456789abcdefghijklmnopqrstuv") is None
    assert scan_text("css_abcdefgh_short") is None


@pytest.mark.parametrize(
    ("target_type", "target_id", "parsed"),
    [
        ("run", "my-run", ("run", None, None, None, None)),
        ("sample", "12", ("sample", 12, None, None, None)),
        ("branch", "12:branch-1", ("branch", 12, "branch-1", None, None)),
        ("range", "12:branch-1:3-9", ("range", 12, "branch-1", 3, 9)),
        ("range", "12:branch-1:4-4", ("range", 12, "branch-1", 4, 4)),
        ("run", "", None),
        ("sample", "x", None),
        ("sample", "12:branch-1", None),
        ("branch", "12:", None),
        ("branch", "12", None),
        ("range", "12:branch-1:9-3", None),
        ("range", "12:branch-1:3", None),
        ("range", "12:branch-1:a-b", None),
        ("thread", "12", None),
    ],
)
def test_parse_target(target_type: str, target_id: str, parsed: tuple | None):
    target = parse_target(target_type, target_id)
    if parsed is None:
        assert target is None
    else:
        assert target is not None
        assert (target.type, target.sample_id, target.branch_key, target.first, target.last) == parsed


def test_rate_limiter_window():
    now = [0.0]
    limiter = RateLimiter(2, clock=lambda: now[0])
    assert limiter.hit("a") is None and limiter.hit("a") is None
    assert limiter.hit("a") == pytest.approx(60.0)
    assert limiter.hit("b") is None
    now[0] = 30.0
    assert limiter.hit("a") == pytest.approx(30.0)
    now[0] = 60.0
    assert limiter.hit("a") is None
    for i in range(1000):  # old keys are forgotten
        limiter.hit(f"k{i}")
    now[0] = 200.0
    for i in range(1000):
        limiter.hit("z")
    assert set(limiter._hits) <= {"z"} | {f"k{i}" for i in range(1000)}
    assert "b" not in limiter._hits


def test_view_counter_window():
    now = [0.0]
    views = ViewCounter(window=3600, clock=lambda: now[0])
    assert views.first_visit(1, "a") and not views.first_visit(1, "a")
    assert views.first_visit(2, "a") and views.first_visit(1, "b")
    now[0] = 3599.0
    assert not views.first_visit(1, "a")
    now[0] = 3601.0
    assert views.first_visit(1, "a")


def test_migration_round_trip(engine: Engine, pg_url: str):
    """0011 adds `share_links` and its enum, and its downgrade takes both away."""
    name = "cosmos_migration_0011"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)

    def state() -> tuple[bool, bool]:
        with scratch.connect() as conn:
            table = conn.scalar(text("SELECT to_regclass('share_links') IS NOT NULL"))
            enum = conn.scalar(text("SELECT count(*) FROM pg_type WHERE typname = 'share_target'"))
        return bool(table), bool(enum)

    try:
        migrations.upgrade(url)
        assert state() == (True, True)
        migrations.downgrade(url, "0010")
        assert state() == (False, False)
        migrations.upgrade(url)
        assert state() == (True, True)
        with scratch.connect() as conn:
            assert conn.scalar(select(ShareLink.id).limit(1)) is None
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
