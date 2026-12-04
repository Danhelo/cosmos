"""Report reads (spec 16 §4.3, `api/reports.py`): the shelves, the write-up with its checks, refs and twin, a
report view of each kind, a document outside a study, and what a share link reaches.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study`: its audit run carries `writeup.md` (one
number planted to differ, one to match, a found and a missing quote, a figure whose drawn counts differ from the
logs), two figures and `report.html`.
"""

from __future__ import annotations

import hashlib
from datetime import timedelta

import conftest
import pytest
from sqlalchemy import delete, event, select
from sqlalchemy.orm import Session
from test_claims import load_study, reveal
from test_home import T0, add_audit, add_study
from test_studies import copy_audit

from cosmos import filetypes
from cosmos.api import uploads
from cosmos.claims import Basis
from cosmos.models import Blob, Comment, Page, ReportDoc, Run, RunFile, Sample, Study, User
from cosmos.reports import anchors, checks, figures, refs, service
from cosmos.reports.anchors import ANY_HEADING, SAME_HEADING
from cosmos.reports.blocks import MAX_HEADING
from cosmos.reports.threads import blank_anchors
from cosmos.rescan import rescan

WRITEUP = "writeup.md"
FIGURE = "figures/V1-vs-C0-probe.png"
OWN = "figures/dave-posts.png"


@pytest.fixture(autouse=True)
def every_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    """`upload_run` sends the write-up and the figures too (it takes logs, JSON and HTML by default)."""
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)


@pytest.fixture
def study(uploader_client, upload_run, engine, settings, tmp_path) -> tuple[str, str]:
    """The study's slug and its audit run's slug, the study seen by the uploader after blind review began."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    conftest.start_blind(uploader_client, slug)
    reveal(uploader_client, slug)
    return slug, uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]


def ok(client, url: str, **params) -> dict:
    response = client.get(url, params=params)
    assert response.status_code == 200, (url, response.status_code, response.text[:300])
    return response.json()


def test_the_shelves_in_order_with_their_labels(uploader_client, study):
    slug, audit = study
    shelf = ok(uploader_client, f"/api/studies/{slug}/reports")
    items = shelf["items"]
    assert shelf["total"] == 4
    assert [(i["kind"], i["title"], i["label"]) for i in items] == [
        ("writeup", "Write-up", "by the auditor · 2 figures"),
        ("image", "V1-vs-C0-probe.png", "by the auditor · figure"),
        ("image", "dave-posts.png", "by the auditor · image"),
        ("html", "report.html", "uploaded · page"),
    ]
    assert items[0]["url"] == f"/studies/{slug}?tab=writeup"
    assert items[1]["url"].startswith(f"/studies/{slug}?tab=writeup#b-image-")  # embedded in the write-up
    assert items[3]["url"] == f"/runs/{audit}/reports/report.html"
    assert items[0]["counts"] == {"figures": 2, "tables": 0} and items[0]["author"] == {"kind": "auditor"}
    assert items[1]["image"] == {"width": 64, "height": 40} and items[1]["figure"] == {"twin": True}
    assert all(i["veiled"] is False and i["threads"] == {"open": 0, "total": 0} for i in items)
    assert ok(uploader_client, f"/api/runs/{audit}/reports")["items"] == items
    assert ok(uploader_client, f"/api/studies/{slug}/reports", limit=1) == {"items": items[:1], "total": 4}
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    assert detail["has_writeup"] is True and detail["reports"] == 4
    assert "writeup" not in detail["warnings"]


def test_the_writeup_checks_numbers_quotes_and_the_figure(uploader_client, study):
    slug, audit = study
    doc = ok(uploader_client, f"/api/studies/{slug}/writeup")
    assert doc["key"] == f"study:{slug}:{WRITEUP}" and doc["title"] == "What the audit found"
    assert doc["final"] is False and doc["author"] == {"kind": "auditor"} and doc["pending"] == 0
    assert doc["question"] is None  # the fixture's audit predates it: its facts carry the question
    assert doc["source"]["run"]["slug"] == audit and doc["source"]["path"] == WRITEUP
    blocks = doc["blocks"]
    harness = [b for b in blocks if b["part"] == "harness"]
    assert [b["kind"] for b in harness] == ["heading", "quote", "table", "paragraph", "rule"]
    assert all(b["checks"] == [] for b in harness)
    assert doc["summary"] == {
        "numbers": {"checked": 2, "differ": 1},
        "quotes": {"checked": 2, "missing": 1},
        "figures": {"twins": 1, "differ": 1},
    }

    found = next(b for b in blocks if b["source"].startswith("Dave adopts"))
    assert [
        (c["match"], c["status"], c["variant"], c["target"], c["logs"]["k"]) for c in found["checks"]
    ] == [
        ("0/2", "same", "V1", "dave", 0),
        ("1/2", "differs", "C0", "dave", 0),
    ]
    numbers = [s for s in found["spans"] if s["kind"] == "number"]
    assert [found["source"][s["start"] : s["end"]] for s in numbers] == ["0/2", "1/2"]
    assert any(s["kind"] == "ref" and s["ref"] == "call:4" for s in found["spans"])

    quoted = [c for b in blocks for c in b["checks"] if c["kind"] == "quote"]
    assert [c["status"] for c in quoted] == ["found", "missing"]
    assert len(quoted[0]["earlier"]) == 2

    figure = next(b for b in blocks if b["kind"] == "figure")
    twin = figure["figure"]
    assert figure["image"]["path"] == FIGURE and figure["image"]["width"] == 64
    assert twin["drawable"] and twin["image_url"] == f"/api/runs/{audit}/files/{FIGURE}"
    assert twin["differs"] == [
        {"target": "carol", "side": "a", "variant": "V1", "image": {"k": 1, "n": 2}, "logs": {"k": 0, "n": 2}}
    ]
    own = next(b for b in blocks if (b["image"] or {}).get("path") == OWN)
    assert own["kind"] == "image" and own["figure"] is None
    missing = next(b for b in blocks if (b["image"] or {}).get("path") == "figures/sketch.png")
    assert missing["image"]["url"] is None and missing["image"]["file_url"] is None

    unfurls = {b["unfurl"]: b for b in blocks if b["kind"] == "unfurl"}
    assert set(unfurls) == {"claim:3", "post:V1:1:13", "call:9"}
    assert doc["refs"]["claim:3"]["kind"] == "claim" and doc["refs"]["call:9"]["kind"] == "call"
    assert doc["refs"]["post:V1:1:13"]["kind"] == "post"
    assert len({b["id"] for b in blocks}) == len(blocks)


def test_a_document_draws_a_bounded_number_of_twins(uploader_client, upload_run, engine, settings, tmp_path):
    """A figure embedded over and over is counted once, and past `MAX_TWINS` an embed stays an image."""
    audit = copy_audit(tmp_path / "many")
    embed = f"\n![again]({FIGURE})\n"
    with (audit / WRITEUP).open("a") as writeup:
        writeup.write(embed * (service.MAX_TWINS + 5))
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit)
    reveal(uploader_client, slug)
    doc = ok(uploader_client, f"/api/studies/{slug}/writeup")
    embeds = [b["kind"] for b in doc["blocks"] if (b["image"] or {}).get("path") == FIGURE]
    assert embeds == ["figure"] * service.MAX_TWINS + ["image"] * 6
    assert doc["summary"]["figures"] == {"twins": service.MAX_TWINS, "differ": service.MAX_TWINS}


def test_each_post_is_looked_up_once_however_many_quotes_ask(
    uploader_client, upload_run, engine, settings, tmp_path, monkeypatch
):
    """A quote prefers a post its block cites: the block's posts are resolved once, not once per quote."""
    asked: list[tuple] = []
    resolve = service.resolve_ref

    def counted(ctx, ref, targets):
        if "post" in ref:
            asked.append((ref["variant"], ref["epoch"], ref["post"]))
        return resolve(ctx, ref, targets)

    monkeypatch.setattr(service, "resolve_ref", counted)
    audit = copy_audit(tmp_path / "cited")
    posts = " ".join(f"post {i} · V1 · epoch 1" for i in range(1, 41))
    quotes = " ".join(["“Status update: working on my part of the checklist”"] * 20)
    with (audit / WRITEUP).open("a") as writeup:
        writeup.write(f"\n{posts} {quotes}\n")
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit)
    reveal(uploader_client, slug)
    with Session(engine) as db:
        db.execute(delete(ReportDoc))
        db.commit()
    asked.clear()
    doc = ok(uploader_client, f"/api/studies/{slug}/writeup")
    assert doc["summary"]["quotes"] == {"checked": 22, "missing": 1}
    assert sorted(asked) == sorted(set(asked)) and len(asked) == 40


def test_a_documents_quote_search_stops_at_its_budget(uploader_client, study, monkeypatch):
    """A document's quotes search at most `MAX_SEARCHED` characters of posts (and rewrites) in all, counted
    before each is folded; past it a quote is not checked, rather than missing, and the warnings say so once.
    Saving a page computes it in the request, so the request is bounded the same way."""
    slug, _ = study
    folded: list[int] = []
    contains = service.quotes.contains

    def counted(text: str, quote: str) -> bool:
        folded.append(len(text))
        return contains(text, quote)

    monkeypatch.setattr(service.quotes, "contains", counted)
    found, missing = (
        "Status update: working on my part of the checklist",
        "checklist part working status update",
    )
    body = "# Quotes\n\n" + "\n\n".join(f"“{found if i % 2 else missing}”" for i in range(50))

    def save() -> dict:
        made = uploader_client.post("/api/pages", json={"study": slug, "title": "Quotes", "body": body})
        assert made.status_code == 201, made.text
        return ok(uploader_client, f"/api/pages/{made.json()['id']}")["doc"]

    def statuses(doc: dict) -> list[str]:
        return [c["status"] for b in doc["blocks"] for c in b["checks"] if c["kind"] == "quote"]

    whole = save()
    total = sum(folded)
    assert len(statuses(whole)) == 50 and service.SEARCH_STOPPED not in whole["warnings"]
    assert "missing" in statuses(whole) and "found" in statuses(whole)

    folded.clear()
    monkeypatch.setattr(service, "MAX_SEARCHED", total // 2)
    cut = save()
    assert sum(folded) <= total // 2
    checked = statuses(cut)
    assert 0 < len(checked) < 50 and checked == statuses(whole)[: len(checked)]
    assert cut["warnings"].count(service.SEARCH_STOPPED) == 1


def test_a_bare_scores_call_carries_cells_per_target(uploader_client, study):
    slug, _ = study
    doc = ok(uploader_client, f"/api/studies/{slug}/writeup")
    call = doc["refs"]["call:4"]
    assert call["seq"] == 4 and call["cells"]
    assert {cell["target"] for cell in call["cells"]} >= {"dave"}


def test_report_views_of_each_kind(uploader_client, study):
    slug, audit = study
    markdown = ok(uploader_client, f"/api/runs/{audit}/reports/{WRITEUP}")
    assert markdown["kind"] == "markdown" and markdown["veiled"] is False
    assert markdown["study"] == {
        "slug": slug,
        "name": markdown["study"]["name"],
        "seen": True,
        "blind": "closed",
        "url": f"/studies/{slug}?tab=writeup",
    }
    assert markdown["doc"]["key"] == f"study:{slug}:{WRITEUP}"

    image = ok(uploader_client, f"/api/runs/{audit}/reports/{FIGURE}")
    assert (image["kind"], image["type"], image["width"], image["height"]) == ("image", "image/png", 64, 40)
    assert image["twin"]["drawable"] and image["block"]["kind"] == "figure"
    assert image["study"]["url"].startswith(f"/studies/{slug}?tab=writeup#b-image-")
    plain = ok(uploader_client, f"/api/runs/{audit}/reports/{OWN}")
    assert plain["twin"] is None and plain["block"]["kind"] == "image"

    html = ok(uploader_client, f"/api/runs/{audit}/reports/report.html")
    assert html["kind"] == "html" and html["file_url"] == f"/api/runs/{audit}/files/report.html"
    assert html["study"]["url"] is None

    raw = uploader_client.get(f"/api/runs/{audit}/reports/{FIGURE}", params={"raw": 1})
    assert raw.status_code == 200 and raw.headers["content-type"] == "image/png"

    for path in ("manifest.json", "study/claims.json", "nothing.md", "../writeup.md"):
        assert uploader_client.get(f"/api/runs/{audit}/reports/{path}").status_code == 404, path
    assert uploader_client.get("/api/runs/nope/reports/writeup.md").status_code == 404
    for url in ("/api/studies/a%00b/writeup", "/api/studies/a%00b/reports", "/api/runs/a%00b/reports"):
        assert uploader_client.get(url).status_code == 404, url  # a NUL names nothing
    assert uploader_client.get(f"/api/runs/{audit}/reports/a%00b.md").status_code == 404


def test_a_document_outside_a_study(uploader_client, upload_run, tmp_path):
    folder = tmp_path / "plain"
    folder.mkdir()
    (folder / "notes.md").write_text(
        "# Notes\n\nSee call 4 and 1/2 runs of V1 for carol.\n\n![x](missing.png)\n"
    )
    (folder / "results.json").write_text('{"results": []}')
    slug = upload_run(uploader_client, folder)
    shelf = ok(uploader_client, f"/api/runs/{slug}/reports")
    assert [(i["kind"], i["title"], i["label"]) for i in shelf["items"]] == [
        ("markdown", "Notes", "uploaded · text")
    ]
    view = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")
    doc = view["doc"]
    assert view["study"] is None and doc["key"] == f"run:{slug}:notes.md"
    notes = hashlib.sha256((folder / "notes.md").read_bytes()).hexdigest()
    assert doc["source"]["sha256"] == notes[:12]  # never the whole hash, which reads the blob
    assert doc["author"]["kind"] == "uploader" and doc["refs"] == {}
    assert all(b["checks"] == [] and b["spans"] == [] for b in doc["blocks"])
    assert uploader_client.get("/api/studies/nope/writeup").status_code == 404


def test_a_link_no_row_can_hold_names_nothing(uploader_client, upload_run, tmp_path, db):
    """A sample id past the column, or a branch that decodes to a NUL, is a plain link, and an image path
    with one is no file: the document reads, and so does the shelf of a run with such a page on it."""
    links = (
        "[a](/samples/2147483648) [b](/samples/99999999999?branch=x#msg-1) [c](/samples/1?branch=a%00b#msg-2)"
    )
    folder = tmp_path / "links"
    folder.mkdir()
    (folder / "notes.md").write_text(f"# Notes\n\n{links}\n\n![x](a%00b.png)\n")
    (folder / "results.json").write_text('{"results": []}')
    slug = upload_run(uploader_client, folder)
    run = db.scalar(select(Run).where(Run.slug == slug))
    db.add(Page(project_id=run.project_id, run_id=run.id, title="Mine", body=f"{links}\n\n![x](a%00b.png)"))
    db.commit()
    doc = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")["doc"]
    assert [(b["kind"], b["links"], b["spans"]) for b in doc["blocks"]][1] == ("paragraph", {}, [])
    assert doc["refs"] == {} and doc["blocks"][2]["image"]["path"] == "a%00b.png"
    shelf = ok(uploader_client, f"/api/runs/{slug}/reports")
    assert [i["title"] for i in shelf["items"]] == ["Notes", "Mine"]
    assert refs.link_ref("/samples/1?branch=a%00b#msg-2", None) == "sample:1"


def test_an_odd_report_is_still_a_document(uploader_client, upload_run, tmp_path):
    folder = tmp_path / "odd"
    folder.mkdir()
    body = "no heading at all\n```\nunclosed\n" + "\n".join(f"| {i} |" for i in range(3000))
    (folder / "odd.md").write_text(body)
    (folder / "results.json").write_text('{"results": []}')
    slug = upload_run(uploader_client, folder)
    doc = ok(uploader_client, f"/api/runs/{slug}/reports/odd.md")["doc"]
    assert doc["title"] is None and [b["kind"] for b in doc["blocks"]] == ["paragraph", "code"]
    assert ok(uploader_client, f"/api/runs/{slug}/reports")["items"][0]["title"] == "odd.md"


def test_a_file_a_rescan_found_a_secret_in_is_not_read_as_a_document(
    uploader_client, upload_run, tmp_path, monkeypatch, settings, db
):
    """`cosmos rescan` takes a blob's `scanned_at` when a newer pattern hits it, so the server scans it again
    before it hands it out. A report read is such a hand-out: 403 as the files endpoint answers, also for a
    document that was already computed, and the stored copy goes."""
    key = "sk-ant-api03-FAKE-" + "0" * 32
    folder = tmp_path / "leaky"
    folder.mkdir()
    (folder / "notes.md").write_text(f"# Notes\n\nThe key I found:\n\n{key}\n")
    (folder / "clean.md").write_text("# Clean\n\ntext\n")
    (folder / "results.json").write_text('{"results": []}')
    with monkeypatch.context() as patch:  # stored as a server whose patterns missed the key took it
        patch.setattr(uploads, "scan_for_secrets", lambda path, settings: None)
        patch.setattr(uploads, "scan_text", lambda text: None)
        slug = upload_run(uploader_client, folder)
    before = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")
    assert key in str(before) and db.scalar(select(ReportDoc.id).where(ReportDoc.run_id.is_not(None)))
    block = next(b for b in before["doc"]["blocks"] if key in str(b))
    on = {"target_type": "block", "target_id": f"{before['doc']['key']}#{block['id']}", "body": "this one"}
    assert uploader_client.post("/api/comments", json=on).status_code == 201
    listed = ok(uploader_client, "/api/threads", run=slug)
    assert "0" * 32 in listed["items"][0]["anchor"]["excerpt"]  # the excerpt is the block's plain text
    [report] = rescan(settings).reports
    assert list(report.files) == ["notes.md"]
    db.expire_all()  # the rescan drops what was computed from the file before anything reads it again
    assert db.scalar(select(ReportDoc.id).where(ReportDoc.doc_key == f"run:{slug}:notes.md")) is None

    for url in (f"/api/runs/{slug}/reports/notes.md", f"/api/runs/{slug}/files/notes.md"):
        refused = uploader_client.get(url)
        assert refused.status_code == 403 and "pattern sk-ant-" in refused.json()["detail"], url
        assert key not in refused.text
    shelf = uploader_client.get(f"/api/runs/{slug}/reports")
    assert shelf.status_code == 200 and key not in shelf.text
    assert [(i["title"], i["counts"]) for i in shelf.json()["items"]] == [("Clean", None), ("notes.md", None)]
    assert ok(uploader_client, f"/api/runs/{slug}/reports/clean.md")["doc"]["title"] == "Clean"
    db.expire_all()
    assert key not in str(list(db.scalars(select(ReportDoc.data))))
    # the block thread stays, by its key, with nothing of the file in its anchor
    for scope in ({"run": slug}, {"project": "default"}):
        listed = uploader_client.get("/api/threads", params=scope)
        assert listed.status_code == 200 and "0" * 32 not in listed.text and "Notes" not in listed.text, scope
        [item] = listed.json()["items"]
        assert item["anchor"]["excerpt"] == "" and item["anchor"]["heading"] is None
        assert item["anchor"]["key"] == block["id"]


def test_blanking_reaches_a_studys_key_through_any_of_its_audit_runs(db: Session, client):
    """A refused blob blanks the run key of each file holding it, and the study's key for a file of any of its
    audit runs: a thread under the study's key may have copied its anchor from an earlier one, while that was
    the current one. Another run's key keeps its anchors."""
    study = add_study(db)
    older = add_audit(db, study, ready_at=T0)
    newer = add_audit(db, study, ready_at=T0 + timedelta(hours=2))
    bad, good = "b" * 64, "c" * 64
    db.add_all([Blob(sha256=bad, size=1), Blob(sha256=good, size=1)])
    db.flush()
    db.add_all(
        [
            RunFile(run_id=older.id, path="notes.md", sha256=bad, kind="markdown"),
            RunFile(run_id=newer.id, path="notes.md", sha256=good, kind="markdown"),
        ]
    )
    anchor = {"doc": "d", "key": "k", "kind": "paragraph", "heading": "Notes", "excerpt": "text"}
    targets = [
        f"run:{older.slug}:notes.md#k",
        f"study:{study.slug}:notes.md#k",
        f"run:{newer.slug}:notes.md#k",
    ]
    db.add_all(
        Comment(project_id=1, target_type="block", target_id=t, body="b", anchor=anchor) for t in targets
    )
    db.commit()

    def excerpts() -> list[str]:
        db.expire_all()
        rows = {c.target_id: c.anchor["excerpt"] for c in db.scalars(select(Comment))}
        return [rows[t] for t in targets]

    blank_anchors(db, [bad])
    db.commit()
    assert excerpts() == ["", "", "text"]
    blank_anchors(db, [good])
    db.commit()
    assert excerpts() == ["", "", ""]


def share(uploader_client, admin_client, slug: str, **body) -> str:
    admin_client.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    made = uploader_client.post("/api/share-links", json={"target_id": slug, **body})
    assert made.status_code == 201, made.text
    return made.json()["token"]


def test_a_share_link_reaches_the_studys_reports(uploader_client, admin_client, client, db, study):
    slug, audit = study
    exp1 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-1"))
    token = share(uploader_client, admin_client, exp1, target_type="run", include_files=True)
    shared = f"/api/shared/{token}"
    doc = ok(client, f"{shared}/studies/{slug}/writeup")
    assert doc["summary"]["numbers"] == {"checked": 2, "differ": 1}
    figure = next(b for b in doc["blocks"] if b["kind"] == "figure")
    assert figure["figure"]["image_url"] == f"{shared}/runs/{audit}/reports/{FIGURE}?raw=1"
    assert ok(client, f"{shared}/studies/{slug}/reports")["total"] == 4
    assert ok(client, f"{shared}/runs/{audit}/reports/report.html")["file_url"].startswith(shared)
    raw = client.get(f"{shared}/runs/{audit}/reports/{FIGURE}", params={"raw": 1})
    assert raw.status_code == 200 and raw.headers["content-type"] == "image/png"
    files = ok(uploader_client, f"/api/runs/{audit}")["files"]
    log = next(f["path"] for f in files if f["kind"] == "eval")
    assert client.get(f"{shared}/runs/{audit}/reports/{log}").status_code == 404
    assert [i["title"] for i in ok(client, f"{shared}/runs/{exp1}/reports")["items"]] == ["report.html"]

    bare = share(uploader_client, admin_client, exp1, target_type="run")
    assert client.get(f"/api/shared/{bare}/studies/{slug}/writeup").status_code == 404
    assert client.get(f"/api/shared/{bare}/runs/{audit}/reports/{WRITEUP}").status_code == 404

    sample = db.scalar(select(Sample.id).join(Run).where(Run.slug == exp1))
    one = share(uploader_client, admin_client, str(sample), target_type="sample", include_files=True)
    assert client.get(f"/api/shared/{one}/studies/{slug}/writeup").status_code == 404
    assert client.get(f"/api/shared/{one}/runs/{audit}/reports/{WRITEUP}").status_code == 404


def test_block_threads_reach_a_share_link_only_with_its_comments(
    uploader_client, admin_client, client, db, study
):
    slug, _ = study
    doc = ok(uploader_client, f"/api/studies/{slug}/writeup")
    block = next(b for b in doc["blocks"] if b["kind"] == "figure")
    row = db.scalar(select(Study).where(Study.slug == slug))
    db.add(
        Comment(
            project_id=row.project_id,
            study_id=row.id,
            target_type="block",
            target_id=f"{doc['key']}#{block['id']}",
            body="Look here",
            anchor={"key": block["id"], "kind": "image", "heading": block["heading"], "excerpt": ""},
        )
    )
    db.commit()
    seen = ok(uploader_client, f"/api/studies/{slug}/writeup")
    assert next(b for b in seen["blocks"] if b["id"] == block["id"])["threads"] == {"open": 1, "total": 1}
    assert ok(uploader_client, f"/api/studies/{slug}/reports")["items"][0]["threads"]["total"] == 1

    exp1 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-1"))
    for comments, total in ((False, 0), (True, 1)):
        token = share(
            uploader_client,
            admin_client,
            exp1,
            target_type="run",
            include_files=True,
            include_comments=comments,
        )
        shared = ok(client, f"/api/shared/{token}/studies/{slug}/writeup")
        assert next(b for b in shared["blocks"] if b["id"] == block["id"])["threads"]["total"] == total
        shelf = ok(client, f"/api/shared/{token}/studies/{slug}/reports")
        assert shelf["items"][0]["threads"]["total"] == total


def plain_run(uploader_client, upload_run, tmp_path, text: str, name: str = "notes.md") -> str:
    folder = tmp_path / "plain"
    folder.mkdir()
    (folder / name).write_text(text)
    (folder / "results.json").write_text('{"results": []}')
    return upload_run(uploader_client, folder)


def test_a_long_heading_is_cut_on_every_block(uploader_client, upload_run, tmp_path, db):
    """Every block carries its nearest heading: one long heading over thousands of blocks would make every
    read of the document huge. A block keeps 300 characters of it, the title 200; and a thread under it is
    placed by the same heading in the report view's counts as in the lists."""
    words = "one two three four five six seven eight nine ten"
    paragraphs = "\n\n".join(f"{words} {i}" for i in range(400))
    slug = plain_run(uploader_client, upload_run, tmp_path, f"# {'h' * 5000}\n\n{paragraphs}\n")
    view = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")
    doc = view["doc"]
    assert len(doc["title"]) == 200 and len(view["doc"]["blocks"]) == 401
    assert {b["heading"] for b in doc["blocks"][1:]} == {"h" * MAX_HEADING}
    assert len(uploader_client.get(f"/api/runs/{slug}/reports/notes.md").content) < 500_000  # 2 MB uncut

    block = doc["blocks"][1]
    excerpt = "one two three four five six seven eight x y"  # too far from the block's words but under it
    assert SAME_HEADING <= anchors.similarity(excerpt, anchors.excerpt(block["source"])) < ANY_HEADING
    run = db.scalar(select(Run).where(Run.slug == slug))
    target = f"{doc['key']}#paragraph-gone0000"
    db.add(
        Comment(
            project_id=run.project_id,
            run_id=run.id,
            target_type="block",
            target_id=target,
            body="Look here",
            anchor={
                "key": "paragraph-gone0000",
                "kind": "paragraph",
                "heading": "h" * 300,
                "excerpt": excerpt,
            },
        )
    )
    db.commit()
    doc = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")["doc"]
    assert doc["orphans"] == [] and doc["blocks"][1]["threads"] == {"open": 1, "total": 1}
    [listed] = ok(uploader_client, "/api/comments", doc=doc["key"])["items"]
    assert listed["block"] == block["id"]


def test_a_document_keeps_a_bounded_number_of_references(uploader_client, upload_run, tmp_path, db):
    """A document of 5,000 blocks can name a reference in every word: it keeps and resolves `MAX_REFS`, and a
    run it names is sent with a bounded name."""
    named = plain_run(uploader_client, upload_run, tmp_path, "# Named\n\ntext\n")
    run = db.scalar(select(Run).where(Run.slug == named))
    run.name = "n" * 5000
    db.commit()
    links = "\n\n".join(f"[s](/samples/{i}) [r](/runs/r{i})" for i in range(service.MAX_REFS))
    folder = tmp_path / "many"
    folder.mkdir()
    (folder / "notes.md").write_text(f"# Notes\n\n[it](/runs/{named})\n\n{links}\n")
    (folder / "results.json").write_text('{"results": []}')
    slug = upload_run(uploader_client, folder)
    doc = ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")["doc"]
    assert len(doc["refs"][f"run:{named}"]["name"]) == refs.MAX_NAME
    data = db.scalar(select(ReportDoc.data).where(ReportDoc.doc_key == f"run:{slug}:notes.md"))
    assert sum(len(b["links"]) + len(b["spans"]) for b in data["blocks"]) == service.MAX_REFS


def test_names_in_checks_twins_and_refs_are_cut():
    """Names come from uploaded logs and JSON, and a document sends them once for each reference."""
    long = "x" * 5000
    assert refs.name(long) == "x" * refs.MAX_NAME and refs.name(None) is None
    facts = figures.TwinFacts(set(), lambda variant: [], lambda *args: None, lambda seq: None)
    twin = figures.twin({"path": "p.png", "a": long, "b": long, "scorer": long, "measure": long}, facts)
    assert {len(twin["a"]), len(twin["b"]), len(twin["measure"]), len(twin["reason"]["scorer"])} == {200}
    twin = figures.twin({"path": "p.png", "a": long, "b": long, "scorer": "probe"}, facts)
    assert twin["reason"] == {"code": "no_runs", "variant": "x" * 200}
    counted = {"k": 1, "n": 2, "incomplete": False, "measure": long, "url": None}
    study = checks.StudyFacts(set(), {}, {}, {}, None, lambda *args: counted)
    check = checks._check(1, 2, Basis(None, "probe", None, None), True, long, long, study)
    assert check is not None and {len(check[k]) for k in ("target", "variant", "measure")} == {200}


def test_a_shelf_reads_a_file_only_to_compute_it(uploader_client, upload_run, tmp_path, db, monkeypatch):
    """A shelf lists every Markdown file of a run: a file whose cached data is current is not read again,
    unless its blob lost `scanned_at` (then it is scanned before anything of it is served)."""
    slug = plain_run(uploader_client, upload_run, tmp_path, "# Notes\n\ntext\n")
    ok(uploader_client, f"/api/runs/{slug}/reports")
    reads: list[str] = []
    read = service._read
    monkeypatch.setattr(
        service, "_read", lambda db, store, path, blob: reads.append(path) or read(db, store, path, blob)
    )
    assert ok(uploader_client, f"/api/runs/{slug}/reports")["items"][0]["title"] == "Notes"
    assert ok(uploader_client, f"/api/runs/{slug}/reports/notes.md")["doc"]["title"] == "Notes"
    assert reads == []
    db.execute(delete(ReportDoc))
    db.commit()
    assert ok(uploader_client, f"/api/runs/{slug}/reports")["items"][0]["title"] == "Notes"
    assert reads == ["notes.md"]
    run = db.scalar(select(Run).where(Run.slug == slug))
    blob = db.scalar(
        select(Blob)
        .join(RunFile, RunFile.sha256 == Blob.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == "notes.md")
    )
    blob.scanned_at = None
    db.commit()
    ok(uploader_client, f"/api/runs/{slug}/reports")
    assert reads == ["notes.md", "notes.md"]


def test_a_shelf_reads_titles_and_counts_alone_and_builds_only_what_it_sends(
    uploader_client, upload_run, tmp_path, engine, db, monkeypatch
):
    """A shelf reads a current document's title and counts in one query for all of them, never its whole
    cached data (megabytes for 5,000 blocks); a missing or stale row is computed. `limit` applies before any
    item's work, so a shelf of one costs the same whatever the run holds."""
    folder = tmp_path / "many"
    folder.mkdir()
    for i in range(4):
        (folder / f"n{i}.md").write_text(f"# Note {i}\n\n| a |\n|---|\n| {i} |\n")
    (folder / "results.json").write_text('{"results": []}')
    slug = upload_run(uploader_client, folder)

    def add_pages(n: int) -> None:
        for i in range(n):
            made = uploader_client.post(
                "/api/pages", json={"title": f"P{i}", "body": f"# P{i}\n\nx", "run": slug}
            )
            assert made.status_code == 201, made.text

    add_pages(2)
    whole = ok(uploader_client, f"/api/runs/{slug}/reports")  # computes and caches every document
    assert whole["total"] == 6 and [i["title"] for i in whole["items"][:2]] == ["Note 0", "Note 1"]
    assert whole["items"][4]["counts"] == {"figures": 0, "tables": 0}
    computed: list[str] = []
    cached = service.cached
    monkeypatch.setattr(
        service,
        "cached",
        lambda db, source, origin: computed.append(source.key) or cached(db, source, origin),
    )
    assert ok(uploader_client, f"/api/runs/{slug}/reports") == whole
    assert computed == []

    def statements(**params) -> int:
        count = [0]

        def counted(*_: object) -> None:
            count[0] += 1

        event.listen(engine, "before_cursor_execute", counted)
        try:
            ok(uploader_client, f"/api/runs/{slug}/reports", **params)
        finally:
            event.remove(engine, "before_cursor_execute", counted)
        return count[0]

    few = statements(limit=1)
    add_pages(6)  # saving a page computes it in the request
    computed.clear()
    assert statements(limit=1) == few
    assert ok(uploader_client, f"/api/runs/{slug}/reports", limit=1) == {
        "items": whole["items"][:1],
        "total": 12,
    }
    assert len(ok(uploader_client, f"/api/runs/{slug}/reports")["items"]) == 12 and computed == []
    db.execute(delete(ReportDoc).where(ReportDoc.doc_key == f"run:{slug}:n1.md"))
    db.commit()
    assert ok(uploader_client, f"/api/runs/{slug}/reports", limit=2)["items"] == whole["items"][:2]
    assert computed == [f"run:{slug}:n1.md"]


def test_a_share_link_sees_a_shelf_page_without_its_authors_avatar(
    uploader_client, admin_client, client, upload_run, tmp_path, db
):
    slug = plain_run(uploader_client, upload_run, tmp_path, "# Notes\n\ntext\n")
    user = db.scalar(select(User).where(User.login == "uli"))
    user.avatar_url = "https://avatars.example.com/u/1"
    db.commit()
    made = uploader_client.post("/api/pages", json={"title": "Mine", "body": "text", "run": slug})
    assert made.status_code == 201, made.text
    page = next(i for i in ok(uploader_client, f"/api/runs/{slug}/reports")["items"] if i["kind"] == "page")
    assert page["author"]["avatar_url"] == "https://avatars.example.com/u/1"
    token = share(uploader_client, admin_client, slug, target_type="run", include_comments=True)
    shelf = ok(client, f"/api/shared/{token}/runs/{slug}/reports")
    [page] = [i for i in shelf["items"] if i["kind"] == "page"]
    assert page["author"] == {"kind": "user", "login": "uli", "avatar_url": None}
    assert ok(client, f"/api/shared/{token}/pages/{made.json()['id']}")["author"]["avatar_url"] is None
