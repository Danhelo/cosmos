"""Frame URLs and the frames endpoint (docs/specs/16-reports.md, 4.2): who mints them, what the cookie-less
endpoint serves and under which CSP, and that it checks the run, the user and the link again on every
request."""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session
from support import images

from cosmos import projects
from cosmos.api.frames import FRAME_HEADERS
from cosmos.api.runs import REPORT_CSP, REPORT_CSP_STATIC
from cosmos.auth import encrypt_token, utcnow
from cosmos.config import Settings
from cosmos.models import ProjectMember, ProjectRepo, Run, User
from cosmos.projects import RepoAccess
from cosmos.reports import frames

REPORT = b"<!doctype html><title>report</title><img src='figures/a.png'><script>document.title='ran'</script>"
PNG = images.png()
FILES = {
    "report.html": REPORT,
    "figures/a.png": PNG,
    "writeup.md": b"# Write-up\n",
    "results.json": b'{"results": []}',
}
BASE = "http://testserver"
SCRIPTS_ON = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: {base}/api/frames/{token}/; font-src data:; form-action 'none'; base-uri 'none'; "
    "frame-ancestors 'self'"
)
SCRIPTS_OFF = (
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: {base}/api/frames/{token}/; "
    "font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
)


def send(client: TestClient, files: dict[str, bytes] = FILES) -> str:
    """Upload `files` as a run of their own (announce, PUT, finish); its slug."""
    entries = [{"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)} for p, d in files.items()]
    created = client.post("/api/uploads", json={"manifest": {"name": "frames"}, "files": entries})
    assert created.status_code == 201, created.text
    slug = created.json()["run_slug"]
    for data in files.values():
        if (digest := hashlib.sha256(data).hexdigest()) in created.json()["missing"]:
            assert client.put(f"/api/uploads/{slug}/blobs/{digest}", content=data).status_code == 204
    assert client.post(f"/api/uploads/{slug}/finish").status_code == 200
    return slug


def mint(client: TestClient, slug: str, path: str = "report.html", prefix: str = "") -> dict:
    response = client.get(f"{prefix or '/api'}/runs/{slug}/frame", params={"path": path})
    assert response.status_code == 200, response.text
    return response.json()


def token_of(url: str) -> str:
    return url.split("/")[3]


def folder(url: str) -> str:
    """The frame URL's folder: what the report's relative image paths resolve against."""
    return url.rsplit("/", 1)[0]


@pytest.fixture
def slug(uploader_client: TestClient) -> str:
    return send(uploader_client)


@pytest.fixture
def scripts(admin_client: TestClient) -> Callable[[bool], None]:
    def switch(on: bool) -> None:
        changed = admin_client.patch("/api/projects/default", json={"settings": {"reports": {"scripts": on}}})
        assert changed.status_code == 200 and changed.json()["settings"]["reports"] == {"scripts": on}

    return switch


def test_mint_and_serve_without_cookies(slug: str, viewer_client: TestClient, client: TestClient):
    before = datetime.now(UTC)
    made = mint(viewer_client, slug)
    assert made["scripts"] is True
    assert made["url"].startswith("/api/frames/cosf_") and made["url"].endswith("/report.html")
    expires = datetime.fromisoformat(made["expires_at"])
    assert (
        before + timedelta(hours=8) - timedelta(seconds=5)
        <= expires
        <= datetime.now(UTC) + timedelta(hours=8)
    )

    page = client.get(made["url"])  # an anonymous client: the token is all it needs
    assert page.status_code == 200 and page.content == REPORT
    token = token_of(made["url"])
    assert page.headers["content-security-policy"] == SCRIPTS_ON.format(base=BASE, token=token)
    assert page.headers["content-type"] == "text/html; charset=utf-8"
    assert page.headers["x-frame-options"] == "SAMEORIGIN"
    assert page.headers["x-content-type-options"] == "nosniff"
    for name, value in FRAME_HEADERS.items():
        assert page.headers[name] == value
    assert page.headers["referrer-policy"] == "no-referrer"  # the token in the URL is never sent on
    assert page.headers["x-dns-prefetch-control"] == "off"

    image = client.get(f"{folder(made['url'])}/figures/a.png")
    assert image.status_code == 200 and image.content == PNG
    assert image.headers["content-type"] == "image/png"
    assert image.headers["cache-control"] == "private, no-store"
    assert "cross-origin-resource-policy" not in image.headers


def test_mint_refusals(slug: str, viewer_client: TestClient, new_client, make_project):
    for path in ("figures/a.png", "writeup.md", "results.json", "nope.html"):
        response = viewer_client.get(f"/api/runs/{slug}/frame", params={"path": path})
        assert response.status_code == 404, path
    assert viewer_client.get("/api/runs/nope/frame", params={"path": "report.html"}).status_code == 404
    assert viewer_client.get(f"/api/runs/{slug}/frame").status_code == 422
    make_project("beta")
    outsider = new_client("bert", "uploader", "beta")
    assert outsider.get(f"/api/runs/{slug}/frame", params={"path": "report.html"}).status_code == 404
    assert new_client().get(f"/api/runs/{slug}/frame", params={"path": "report.html"}).status_code == 401


def test_frames_serve_reports_and_images_only(slug: str, viewer_client: TestClient, client: TestClient):
    base = folder(mint(viewer_client, slug)["url"])
    for path in ("writeup.md", "results.json", "nope.png", "figures/%2E%2E/report.html"):
        assert client.get(f"{base}/{path}").status_code == 404, path
    assert client.get(f"{base}/figures/a.png").status_code == 200


def test_scripts_switch(slug: str, viewer_client: TestClient, client: TestClient, scripts):
    scripts(False)
    made = mint(viewer_client, slug)
    assert made["scripts"] is False
    page = client.get(made["url"])
    expected = SCRIPTS_OFF.format(base=BASE, token=token_of(made["url"]))
    assert page.status_code == 200 and page.headers["content-security-policy"] == expected
    assert "allow-scripts" not in page.headers["content-security-policy"]
    raw = viewer_client.get(f"/api/runs/{slug}/files/report.html")
    assert raw.headers["content-security-policy"] == REPORT_CSP_STATIC

    scripts(True)  # read on every request: the same URL runs scripts again
    page = client.get(made["url"])
    assert page.headers["content-security-policy"] == SCRIPTS_ON.format(
        base=BASE, token=token_of(made["url"])
    )
    assert viewer_client.get(f"/api/runs/{slug}/files/report.html").headers["content-security-policy"] == (
        REPORT_CSP
    )


def test_bad_and_expired_tokens(
    slug: str, viewer_client: TestClient, db: Session, settings: Settings, make_user
):
    made = mint(viewer_client, slug)
    token = token_of(made["url"])
    tampered = token[:-1] + ("A" if token[-1] != "A" else "B")
    # a logged-in client's cookie changes nothing: the endpoint reads none
    assert viewer_client.get(made["url"].replace(token, tampered)).status_code == 404
    assert viewer_client.get("/api/frames/cosf_nope/report.html").status_code == 404

    run = db.scalar(select(Run).where(Run.slug == slug))
    vera = db.scalar(select(User).where(User.login == "vera"))
    old, _ = frames.mint(
        settings.secret_key,
        run_id=run.id,
        project_id=run.project_id,
        user_id=vera.id,
        now=datetime.now(UTC) - timedelta(hours=9),
    )
    expired = viewer_client.get(f"/api/frames/{old}/report.html")
    assert expired.status_code == 410
    assert "Link expired" in expired.text and "Open the page again from cosmos." in expired.text
    assert "allow-scripts" not in expired.headers["content-security-policy"]
    assert expired.headers["cache-control"] == "private, no-store"

    wrong_project, _ = frames.mint(
        settings.secret_key, run_id=run.id, project_id=run.project_id + 1, user_id=vera.id
    )
    assert viewer_client.get(f"/api/frames/{wrong_project}/report.html").status_code == 404
    nobody, _ = frames.mint(settings.secret_key, run_id=run.id, project_id=run.project_id)
    assert viewer_client.get(f"/api/frames/{nobody}/report.html").status_code == 404


def test_deleted_run(slug: str, viewer_client: TestClient, admin_client: TestClient, client: TestClient):
    url = mint(viewer_client, slug)["url"]
    assert admin_client.delete(f"/api/runs/{slug}").status_code == 204
    assert client.get(url).status_code == 404
    assert admin_client.get(f"/api/runs/{slug}/frame", params={"path": "report.html"}).status_code == 404
    assert admin_client.post(f"/api/runs/{slug}/restore").status_code == 200
    assert client.get(url).status_code == 200


def test_minting_user_removed_or_disabled(
    slug: str, viewer_client: TestClient, client: TestClient, db: Session
):
    url = mint(viewer_client, slug)["url"]
    vera = db.scalar(select(User).where(User.login == "vera"))
    db.execute(update(User).where(User.id == vera.id).values(disabled=True))
    db.commit()
    assert client.get(url).status_code == 404
    db.execute(update(User).where(User.id == vera.id).values(disabled=False))
    db.commit()
    assert client.get(url).status_code == 200
    db.execute(delete(ProjectMember).where(ProjectMember.user_id == vera.id))
    db.commit()
    assert client.get(url).status_code == 404


def test_minting_user_lost_the_repo(
    slug: str,
    viewer_client: TestClient,
    client: TestClient,
    db: Session,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
):
    """A membership through a linked repo is checked again every ACCESS_CHECK_MINUTES before a request shows
    anything; a frame request does the same for its minting user, who may never ask cosmos again."""
    asked: list[str] = []

    def github(settings: Settings, token: str, links) -> dict[int, RepoAccess]:
        asked.append(token)
        return {1: RepoAccess("org/repo")} if still_reads else {}

    monkeypatch.setattr(projects, "check_repos", github)
    url = mint(viewer_client, slug)["url"]
    vera = db.scalar(select(User).where(User.login == "vera"))
    db.add(ProjectRepo(project_id=1, full_name="org/repo"))
    db.execute(update(ProjectMember).where(ProjectMember.user_id == vera.id).values(source="repo"))
    vera.gh_token_enc = encrypt_token(settings, "gho_fake_token")
    vera.access_checked_at = utcnow()
    db.commit()
    still_reads = True
    assert client.get(url).status_code == 200 and asked == []  # checked just now: GitHub is not asked

    def an_hour_passes() -> None:
        db.execute(
            update(User).where(User.id == vera.id).values(access_checked_at=utcnow() - timedelta(hours=2))
        )
        db.commit()

    an_hour_passes()
    assert client.get(url).status_code == 200 and asked == ["gho_fake_token"]
    assert client.get(f"{folder(url)}/figures/a.png").status_code == 200 and len(asked) == 1  # fresh again
    an_hour_passes()
    still_reads = False
    assert client.get(url).status_code == 404 and len(asked) == 2
    assert client.get(f"{folder(url)}/figures/a.png").status_code == 404
    assert db.get(ProjectMember, (1, vera.id)) is None


def test_frame_requests_are_rate_limited(
    slug: str,
    viewer_client: TestClient,
    uploader_client: TestClient,
    admin_client: TestClient,
    db: Session,
    settings: Settings,
    make_app,
    make_token,
    bearer,
):
    """A frame URL is not a way around the limits: its requests count toward a limit of the minting user's,
    apart from their own requests (a report asks for as many images as it likes), or, through a share link,
    toward the address's frames, apart from its shared requests."""
    url = mint(viewer_client, slug)["url"]
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    link = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": slug, "include_files": True}
    ).json()
    shared_url = mint(viewer_client, slug, prefix=f"/api/shared/{link['token']}")["url"]
    vera = bearer(make_token(db.scalar(select(User).where(User.login == "vera"))))

    limited = make_app(settings.model_copy(update={"rate_limit_per_minute": 2, "share_rate_per_minute": 2}))
    limited.state.share_frame_limiter.per_minute = 2
    with TestClient(limited) as one, TestClient(limited, client=("203.0.113.7", 1)) as two:
        assert [one.get(url).status_code for _ in range(2)] == [200, 200]
        over = one.get(f"{folder(url)}/figures/a.png")
        assert over.status_code == 429 and int(over.headers["retry-after"]) >= 1
        assert two.get(url).status_code == 429  # the minting user's, whoever holds the URL
        assert one.get(f"/api/runs/{slug}", headers=vera).status_code == 200  # not their own requests'

        assert [one.get(shared_url).status_code for _ in range(2)] == [200, 200]
        over = one.get(shared_url)
        assert over.status_code == 429 and int(over.headers["retry-after"]) >= 1
        assert one.get(f"/api/shared/{link['token']}").status_code == 200  # a bucket of its own
        assert two.get(shared_url).status_code == 200


def test_a_shared_report_with_many_images_loads(
    uploader_client: TestClient, admin_client: TestClient, settings: Settings, make_app
):
    """A report's images through a share link count toward a bucket sized for a run's images, so a report
    with more images than the address's shared requests still loads, and the page's own calls still answer."""
    count = 130
    images_html = "".join(f"<img src='figures/{i}.png'>" for i in range(count))
    files = {"report.html": f"<!doctype html><title>r</title>{images_html}".encode()}
    files |= {f"figures/{i}.png": PNG for i in range(count)}
    slug = send(uploader_client, files)
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    link = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": slug, "include_files": True}
    ).json()
    app = make_app(settings.model_copy(update={"share_rate_per_minute": 120}))
    with TestClient(app) as one:
        url = mint(one, slug, prefix=f"/api/shared/{link['token']}")["url"]
        assert one.get(url).status_code == 200
        assert {one.get(f"{folder(url)}/figures/{i}.png").status_code for i in range(count)} == {200}
        assert one.get(f"/api/shared/{link['token']}").status_code == 200


def test_share_link_frames(
    slug: str, uploader_client: TestClient, admin_client: TestClient, client: TestClient
):
    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200

    def share(**body) -> dict:
        made = uploader_client.post(
            "/api/share-links", json={"target_type": "run", "target_id": slug, **body}
        )
        assert made.status_code == 201, made.text
        return made.json()

    bare = share()
    response = client.get(f"/api/shared/{bare['token']}/runs/{slug}/frame", params={"path": "report.html"})
    assert response.status_code == 404  # without include_files

    link = share(include_files=True)
    prefix = f"/api/shared/{link['token']}"
    made = mint(client, slug, prefix=prefix)
    assert made["scripts"] is True
    expires = datetime.fromisoformat(made["expires_at"])
    assert link["expires_at"] is None or expires <= datetime.fromisoformat(link["expires_at"])
    page = client.get(made["url"])
    assert page.status_code == 200 and page.content == REPORT
    assert client.get(f"{folder(made['url'])}/figures/a.png").status_code == 200
    missing = client.get(f"{prefix}/runs/{slug}/frame", params={"path": "figures/a.png"})
    assert missing.status_code == 404

    assert uploader_client.delete(f"/api/share-links/{link['id']}").status_code == 204
    assert client.get(made["url"]).status_code == 404


def test_frame_url_quotes_the_path(
    uploader_client: TestClient, viewer_client: TestClient, client: TestClient
):
    name = "reports/résumé 1.html"
    slug = send(uploader_client, {name: REPORT})
    made = mint(viewer_client, slug, name)
    assert made["url"].endswith("/" + quote(name))
    assert client.get(made["url"]).content == REPORT


def test_nul_in_path(slug: str, viewer_client: TestClient, client: TestClient):
    """A NUL names no file (a Postgres text value cannot hold it): 404, not a server error."""
    assert viewer_client.get(f"/api/runs/{slug}/frame", params={"path": "report\x00.html"}).status_code == 404
    base = folder(mint(viewer_client, slug)["url"])
    assert client.get(f"{base}/report%00.html").status_code == 404


def test_veiled_study_reports(
    uploader_client: TestClient,
    viewer_client: TestClient,
    admin_client: TestClient,
    client: TestClient,
    upload_run,
    engine,
    settings: Settings,
    db: Session,
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
):
    """A report of a study's audit run, the current one or an earlier one, is veiled for a member who reviews
    the study blind: no frame URL is minted and the frames endpoint serves nothing (spec 16 §2.8, §4.2);
    a share link's frame is never veiled."""
    import conftest
    from test_claims import load_study
    from test_studies import copy_audit, parse_all

    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", (".eval", ".json", ".html", ".png"))
    audit = copy_audit(tmp_path)
    (audit / "report.html").write_bytes(REPORT)
    (audit / "figures").mkdir(exist_ok=True)  # the fixture has figures of its own
    (audit / "figures" / "a.png").write_bytes(PNG)
    study = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit=audit)
    run = db.scalar(select(Run).where(Run.study_role == "audit"))
    vera = db.scalar(select(User).where(User.login == "vera"))
    veiled = {"detail": "shown after you see the study", "reason": "veiled"}
    conftest.start_blind(viewer_client, study)

    refused = viewer_client.get(f"/api/runs/{run.slug}/frame", params={"path": "report.html"})
    assert refused.status_code == 409 and refused.json() == veiled
    # a frame token of hers, made by hand, serves nothing veiled: the endpoint checks the veil itself
    token, _ = frames.mint(settings.secret_key, run_id=run.id, project_id=run.project_id, user_id=vera.id)
    for path in ("report.html", "figures/a.png"):
        response = client.get(f"/api/frames/{token}/{path}")
        assert response.status_code == 409 and response.json() == veiled, path

    on = admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    link = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": run.slug, "include_files": True}
    )
    assert link.status_code == 201, link.text
    shared = mint(client, run.slug, prefix=f"/api/shared/{link.json()['token']}")
    assert client.get(shared["url"]).content == REPORT

    assert viewer_client.post(f"/api/studies/{study}/reveal").status_code == 200
    assert client.get(f"/api/frames/{token}/report.html").content == REPORT
    assert client.get(f"{folder(mint(viewer_client, run.slug)['url'])}/figures/a.png").content == PNG

    # an earlier audit run of the study is veiled as the current one is
    again = tmp_path / "again"
    again.mkdir()
    upload_run(uploader_client, copy_audit(again))
    parse_all(engine, settings)
    assert db.scalar(select(Run.slug).where(Run.study_role == "audit").order_by(Run.id.desc())) != run.slug
    conftest.start_blind(uploader_client, study)
    assert (
        uploader_client.get(f"/api/runs/{run.slug}/frame", params={"path": "report.html"}).status_code == 409
    )


def test_reader_style(uploader_client: TestClient, viewer_client: TestClient, client: TestClient):
    """A report with no styles of its own is `reader`, and `?theme=` serves it in the reader style under the
    same CSP and headers; without a theme, and for a styled report, the page is served as uploaded."""
    styled = b"<!doctype html><html><head><style>body{color:red}</style></head><body>styled</body></html>"
    slug = send(uploader_client, {**FILES, "styled.html": styled})
    made = mint(viewer_client, slug)
    assert made["reader"] is True
    plain = client.get(made["url"])
    assert plain.content == REPORT
    for theme, surface in (("dark", b"#0f1528"), ("light", b"#ffffff")):
        page = client.get(made["url"], params={"theme": theme})
        assert page.status_code == 200
        assert page.content.startswith(b'<!doctype html><meta name="viewport"')
        assert b'<style data-cosmos="reader">:root { color-scheme: ' + theme.encode() in page.content
        assert b"--surface: " + surface in page.content and page.content.endswith(
            REPORT[len(b"<!doctype html>") :]
        )
        assert page.headers["content-type"] == "text/html; charset=utf-8"
        for name in ("content-security-policy", "x-frame-options", "x-content-type-options", *FRAME_HEADERS):
            assert page.headers[name.lower()] == plain.headers[name.lower()], name
    assert client.get(made["url"], params={"theme": "sepia"}).status_code == 422

    own = mint(viewer_client, slug, "styled.html")
    assert own["reader"] is False
    assert client.get(own["url"], params={"theme": "dark"}).content == styled
    image = client.get(f"{folder(made['url'])}/figures/a.png", params={"theme": "dark"})
    assert image.content == PNG
