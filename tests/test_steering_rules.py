"""Spec 20's rules that the server can check, one test each ("Acceptance for the group").

Live runs (spec 21, work package 21-A) implement R9, R10, R13, R15 and R16. R1, R5 and R14 are about requests
to a running program and get their tests here with specs 22 and 23. The detailed cases are in
`tests/test_live_runs.py`, whose helpers these use.
"""

# ruff: noqa: F811 (live is a fixture of test_live_runs)

from __future__ import annotations

import os

import pytest
from conftest import bearer
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session
from test_live_runs import (  # noqa: F401 (live is a fixture)
    Live,
    custom_client,
    event,
    live,
    opened,
    principals,
    send,
    stored,
    tool,
)

from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.models import LiveSample, Run


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs and passkeys on: a server has both off unless COSMOS_LIVE_RUNS and COSMOS_PASSKEYS are set."""
    return settings.model_copy(update={"live_runs": True, "passkeys": True})


def test_r9_both_sides_scan_every_batch(uploader_client: TestClient, client: TestClient, db: Session):
    """A hit drops the batch and ends that sample's stream, and names the pattern, never the match."""
    run = opened(uploader_client)
    planted = "sk-ant-api03-" + "Q" * 40
    response = send(client, run, [event(1), event(2, text=planted)])
    assert response.status_code == 422 and "sk-ant-" in response.json()["detail"]
    assert planted not in response.text
    assert stored(db, run["run_slug"]) == 0
    assert db.scalar(select(LiveSample.state)) == "dropped"


def test_r10_a_live_run_has_its_own_key(uploader_client: TestClient, client: TestClient, db: Session):
    """The key appends to its own run only, is no API token, and stops working when the run ends."""
    first, second = opened(uploader_client), opened(uploader_client)
    assert send(client, first, [event(1)], key=second["run_key"]).status_code == 403
    assert client.get("/api/runs", headers=bearer(first["run_key"])).status_code == 401
    db.execute(update(Run).where(Run.slug == first["run_slug"]).values(status="uploading"))
    db.commit()
    assert send(client, first, [event(1)]).status_code == 409


def test_r13_events_have_a_ceiling(make_app, settings: Settings, db: Session):
    """Event bytes are capped per sample and per run."""
    capped = custom_client(make_app, settings, "uli", live_max_sample_mb=1)
    run = opened(capped)
    noise = os.urandom(1200 * 1024).hex()  # hex: incompressible past 1 MB, and matches no scan pattern
    response = send(capped, run, [event(1, blob=noise)])
    assert response.status_code == 413 and "COSMOS_LIVE_MAX_SAMPLE_MB" in response.json()["detail"]
    assert stored(db, run["run_slug"]) == 0


def test_r15_live_is_members_only(
    live: Live,
    app: FastAPI,
    db: Session,
    uploader_client: TestClient,
):
    """Members see a live run; apps and agent tokens get 404 and do not see it in lists or counts."""
    slug = live.run["run_slug"]
    assert uploader_client.get(f"/api/runs/{slug}").status_code == 200
    for name, principal in principals(live, db).items():
        with pytest.raises(registry.ToolError, match="not found"):
            tool(app, principal, "get_run", run=slug)
        assert tool(app, principal, "list_runs")["items"] == [], name
        assert tool(app, principal, "list_projects")["items"][0]["runs"] == 0, name


def test_r16_off_until_switched_on(make_app, settings: Settings, uploader_client: TestClient, db: Session):
    """The site switch COSMOS_LIVE_RUNS is off unless a site admin sets it, and off it turns every live-run
    endpoint off."""
    assert Settings.model_fields["live_runs"].default is False
    run = opened(uploader_client)
    off = custom_client(make_app, settings, "uli", live_runs=False)
    assert off.post("/api/live-runs", json={"manifest": {}}).status_code == 409
    assert send(off, run, [event(1)]).status_code == 409
    ended = off.post(
        f"/api/live-runs/{run['run_slug']}/end", json={"state": "finished"}, headers=bearer(run["run_key"])
    )
    assert ended.status_code == 409
    assert db.scalar(select(func.count()).select_from(Run)) == 1


def test_r17_the_server_holds_public_keys_only(uploader_client: TestClient, make_token, make_user):
    """Spec 26's server half of R17 (26-A): a key is enrolled from a browser session only, and cosmos keeps
    its public half (no column could hold a private key). The checks of a signed request are in
    `tests/test_signing.py`; the machine's half is 26-B's."""
    from support.webauthn_fake import Authenticator

    from cosmos import signing
    from cosmos.models import UserPasskey

    auth = Authenticator(17)
    options = uploader_client.post("/api/passkeys/options", json={})
    assert options.status_code == 200
    challenge = signing.b64url_decode(options.json()["challenge"])
    made = uploader_client.post(
        "/api/passkeys",
        json={
            "name": "k",
            "response": auth.register(challenge, origin="http://testserver", rp_id="testserver"),
        },
    )
    assert made.status_code == 201, made.text
    token = make_token(make_user("uli"))
    assert uploader_client.post("/api/passkeys/options", json={}, headers=bearer(token)).status_code == 403
    assert {c.name for c in UserPasskey.__table__.columns} == {
        "id", "user_id", "credential_id", "public_key", "alg", "name", "fingerprint", "backup_eligible",
        "created_at", "last_used_at", "revoked_at", "declared_at", "declared_machine",
    }  # fmt: skip
