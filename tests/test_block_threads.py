"""Threads on blocks (spec 16 §4.7): a block comment through `POST /api/comments` belongs to its run's or its
study's document, its anchor is written by the server, `GET /api/comments?doc=` lists a document's block
comments with the block each lands on now (re-attached after an edit, or an orphan), an unknown anchor is 422,
the veil keeps a study's block threads from a member reviewing it blind, and a deleted page's threads stay
readable while new ones are refused."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

import pytest
from conftest import start_blind
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_home import T0, add_audit, add_run, add_study

from cosmos.api.comments import thread_label, thread_url
from cosmos.config import Settings
from cosmos.models import Blob, Comment, ReportDoc, RunFile, Study
from cosmos.reports import anchors, block_label, place_blocks, threads

TEXT = "# Results\n\nThe first finding holds for every agent we looked at today.\n\nA second paragraph here."


@dataclass
class World:
    uli: TestClient  # uploader, has seen the study
    vera: TestClient  # viewer, reviewing it blind
    pam: TestClient  # admin
    run: str
    study: str
    audit: str


@pytest.fixture
def world(db: Session, new_client) -> World:
    run = add_run(db)
    study = add_study(db, "drift")
    audit = add_audit(db, study, claims=2)
    uli = new_client("uli", "uploader")
    assert uli.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    vera = new_client("vera", "viewer")
    start_blind(vera, study.slug)
    return World(
        uli=uli,
        vera=vera,
        pam=new_client("pam", "admin", "default"),
        run=run.slug,
        study=study.slug,
        audit=audit.slug,
    )


def make_page(client: TestClient, body: str = TEXT, **target) -> dict:
    made = client.post("/api/pages", json={"title": "Notes", "body": body, **target})
    assert made.status_code == 201, made.text
    return made.json()


def blocks_of(client: TestClient, page_id: int) -> list[dict]:
    return client.get(f"/api/pages/{page_id}").json()["doc"]["blocks"]


def post(client: TestClient, target_id: str, status: int = 201, **extra) -> dict:
    response = client.post(
        "/api/comments", json={"target_type": "block", "target_id": target_id, "body": "on it", **extra}
    )
    assert response.status_code == status, response.text
    return response.json()


def listed(client: TestClient, doc: str, status: int = 200) -> list[dict]:
    response = client.get("/api/comments", params={"doc": doc})
    assert response.status_code == status, response.text
    return response.json()["items"] if status == 200 else []


def test_a_block_comment_belongs_to_its_document(world: World, db: Session, settings: Settings):
    page = make_page(world.uli, run=world.run)
    paragraph = blocks_of(world.uli, page["id"])[1]
    target = f"page:{page['id']}#{paragraph['id']}"
    made = post(world.uli, target, anchor={"key": "forged"})
    assert made["target_type"] == "block" and made["run_slug"] == world.run and made["study_slug"] is None
    row = db.scalar(select(Comment).where(Comment.id == made["id"]))
    assert row.run_id is not None and row.study_id is None
    assert row.anchor == {
        "doc": f"page:{page['id']}",
        "key": paragraph["id"],
        "kind": "paragraph",
        "heading": "Results",
        "excerpt": "The first finding holds for every agent we looked at today.",
    }
    on_study = make_page(world.uli, study=world.study)
    heading = blocks_of(world.uli, on_study["id"])[0]
    made = post(world.uli, f"page:{on_study['id']}#{heading['id']}")
    assert made["study_slug"] == world.study and made["run_slug"] is None
    assert blocks_of(world.uli, page["id"])[1]["threads"] == {"open": 1, "total": 1}

    url, label = block_label(db, target)
    assert (url, label) == (f"/pages/{page['id']}#b-{paragraph['id']}", "Notes · paragraph")
    assert thread_url(settings, "block", target).startswith(
        f"http://testserver/pages/{page['id']}?panel=threads&thread=block"
    )
    assert thread_url(settings, "block", target).endswith(f"#b-{paragraph['id']}")
    assert thread_label("block", target) == f"page {page['id']} · paragraph"


def test_bad_targets(world: World):
    page = make_page(world.uli, run=world.run)
    post(world.uli, f"page:{page['id']}#paragraph-aaaaaaaa", 422)
    post(world.uli, f"page:{page['id']}", 400)
    post(world.uli, f"page:{page['id']}#a#", 400)
    post(world.uli, f"page:{page['id']}#a#b", 404)  # the anchor is after the last `#`: no page `{id}#a`
    post(world.uli, "page:99999#paragraph-aaaaaaaa", 404)
    post(world.uli, f"run:{world.run}:nothing.md#paragraph-aaaaaaaa", 404)
    post(world.uli, "x" * 1101, 422)
    listed(world.uli, "page:99999", 404)
    listed(world.uli, f"page:{page['id']}\x00", 404)


def test_listing_reattaches_after_an_edit_and_keeps_orphans(world: World, db: Session):
    page = make_page(world.uli, run=world.run)
    doc = f"page:{page['id']}"
    first, second = blocks_of(world.uli, page["id"])[1:3]
    post(world.uli, f"{doc}#{first['id']}")
    post(world.uli, f"{doc}#{second['id']}")
    assert [c["block"] for c in listed(world.vera, doc)] == [first["id"], second["id"]]

    edited = TEXT.replace("today.", "yesterday.").replace("\n\nA second paragraph here.", "")
    assert world.uli.patch(f"/api/pages/{page['id']}", json={"body": edited}).status_code == 200
    now = blocks_of(world.uli, page["id"])
    assert now[1]["id"] != first["id"] and now[1]["threads"] == {"open": 1, "total": 1}
    by_target = {c["target_id"]: c["block"] for c in listed(world.vera, doc)}
    assert by_target == {f"{doc}#{first['id']}": now[1]["id"], f"{doc}#{second['id']}": None}
    orphans = world.uli.get(f"/api/pages/{page['id']}").json()["doc"]["orphans"]
    assert [o["comment_target_id"] for o in orphans] == [f"{doc}#{second['id']}"]
    # the orphan's thread stays readable and answerable; its first anchor is kept
    post(world.uli, f"{doc}#{second['id']}")
    assert threads.place_blocks(db, doc, [f"{doc}#{second['id']}"]) == {f"{doc}#{second['id']}": (None, 2)}
    thread = world.vera.get("/api/threads", params={"doc": doc}).json()["items"]
    assert [t["block"] for t in thread] == [now[1]["id"], None]


def test_threads_per_document_are_bounded(world: World, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(threads, "MAX_DOC_THREADS", 1)
    page = make_page(world.uli, run=world.run)
    first, second = blocks_of(world.uli, page["id"])[1:3]
    post(world.uli, f"page:{page['id']}#{first['id']}")
    post(world.uli, f"page:{page['id']}#{first['id']}")  # the same thread
    refused = post(world.uli, f"page:{page['id']}#{second['id']}", 422)
    assert refused["detail"] == "this document already has 1 threads"


def test_a_study_document_is_veiled_until_seen(world: World, db: Session):
    doc = f"study:{world.study}:writeup.md"
    add_writeup(db, world.audit, doc)
    made = post(world.uli, f"{doc}#paragraph-abcdefgh")
    assert made["study_slug"] == world.study and made["run_slug"] is None
    assert [c["block"] for c in listed(world.uli, doc)] == ["paragraph-abcdefgh"]
    url, label = block_label(db, made["target_id"])
    assert (url, label) == (
        f"/studies/{world.study}?tab=writeup#b-paragraph-abcdefgh",
        "Write-up · paragraph",
    )

    assert listed(world.vera, doc) == []
    assert world.vera.get("/api/threads", params={"doc": doc}).json()["items"] == []
    post(world.vera, f"{doc}#paragraph-abcdefgh", 404)
    target = {"target_type": "block", "target_id": made["target_id"]}
    assert world.vera.post("/api/threads/resolve", json=target).status_code == 404
    page = make_page(world.uli, study=world.study)
    post(world.uli, f"page:{page['id']}#{blocks_of(world.uli, page['id'])[0]['id']}")
    assert listed(world.vera, f"page:{page['id']}") == []

    assert world.vera.post(f"/api/studies/{world.study}/reveal").status_code == 200
    assert len(listed(world.vera, doc)) == 1 and len(listed(world.vera, f"page:{page['id']}")) == 1
    assert place_blocks(db, doc, [made["target_id"]]) == {made["target_id"]: ("paragraph-abcdefgh", 0)}


def test_an_unseen_member_cannot_tell_which_blocks_a_study_document_has(world: World, db: Session):
    """A block's anchor is a hash of its text, so "no such block" for one anchor and "not found" for another
    would let a member who has not seen the study check a guess at what its documents say."""
    page = make_page(world.uli, body="# Verdict\n\nThe claim is supported.", study=world.study)
    there, guess = anchors.anchors([("paragraph", "The claim is supported."), ("paragraph", "It is not.")])
    writeup = f"study:{world.study}:writeup.md"
    add_writeup(db, world.audit, writeup)
    targets = [
        (f"page:{page['id']}#{there}", f"page:{page['id']}#{guess}"),
        (f"{writeup}#paragraph-abcdefgh", f"{writeup}#paragraph-zzzzzzzz"),
    ]

    agent = {"handle": "scribe", "runner": "bridge", "settings": {"who_can_mention": "project"}}
    assert world.uli.post("/api/projects/default/agents", json=agent).status_code == 201

    def answers(client: TestClient, target_id: str) -> list[tuple[int, str]]:
        target = {"target_type": "block", "target_id": target_id}
        ask = {"project": "default", "agent": "scribe", "context_url": "/", "body": "is it?"}
        responses = [
            client.get("/api/comments", params=target),
            client.get("/api/threads", params=target),
            client.post("/api/comments", json={**target, "body": "is it?"}),
            client.post("/api/threads/reopen", json=target),
            client.post("/api/asks", json={**ask, "context_type": "block", "context_id": target_id}),
        ]
        return [(r.status_code, r.json().get("detail")) for r in responses]

    hidden = [(404, "thread not found")] * 4 + [(409, "shown after you see the study")]
    for real, made_up in targets:
        assert answers(world.vera, real) == answers(world.vera, made_up) == hidden
    assert world.vera.post(f"/api/studies/{world.study}/reveal").status_code == 200
    for real, made_up in targets:
        assert {status for status, _ in answers(world.vera, real)} <= {200, 201}
        assert answers(world.vera, made_up) == [(422, "no such block")] * 5


def test_a_run_awaiting_its_study_takes_no_block_threads(world: World, db: Session):
    """An audit run joins its study when it is parsed. Until then, and after a parse that failed, its files are
    veiled like the study's (`studies.veiled_file`) and keyed by the run: a thread there would show its block's
    text to a member who has not seen the study, and be lost under the study's key once the run joins. No
    document scope reaches it: the comments and the threads of the document both answer 404."""
    study = db.scalar(select(Study).where(Study.slug == world.study))
    run = add_run(db, status="failed", manifest={"study": {"id": study.external_id, "role": "audit"}})
    doc = f"run:{run.slug}:writeup.md"
    add_writeup(db, run.slug, doc, sha="d" * 64)
    assert world.vera.get(f"/api/runs/{run.slug}/reports/writeup.md").json()["veiled"] is True
    post(world.uli, f"{doc}#paragraph-abcdefgh", 404)
    post(world.vera, f"{doc}#paragraph-abcdefgh", 404)
    post(world.vera, f"{doc}#paragraph-zzzzzzzz", 404)
    listed(world.vera, doc, 404)
    for client in (world.uli, world.vera):
        assert client.get("/api/threads", params={"doc": doc}).status_code == 404
        listed(client, doc, 404)


def test_a_documents_blocks_are_read_once_for_all_its_threads(world: World, monkeypatch: pytest.MonkeyPatch):
    """A list of threads asks for each block thread's place and label: with up to 500 threads on a document of
    up to 5,000 blocks, reading the document again for each one would let any member make a page's list cost
    the server most of a minute."""
    page = make_page(world.uli, run=world.run)
    doc = f"page:{page['id']}"
    for block in blocks_of(world.uli, page["id"]):
        post(world.vera, f"{doc}#{block['id']}")
    edited = TEXT.replace("today.", "yesterday.")
    assert world.uli.patch(f"/api/pages/{page['id']}", json={"body": edited}).status_code == 200
    reads: list[int] = []
    read = threads._page_blocks
    monkeypatch.setattr(threads, "_page_blocks", lambda db, page: reads.append(page.id) or read(db, page))
    for scope in ({"doc": doc}, {"run": world.run}, {"project": "default"}):
        reads.clear()
        items = world.vera.get("/api/threads", params=scope).json()["items"]
        assert len(items) == 3 and len(reads) == 1, (scope, reads)
        assert sorted(t["url"].rpartition("#b-")[2] for t in items) == sorted(
            b["id"] for b in blocks_of(world.uli, page["id"])
        )


def test_threads_of_several_documents_read_each_once(world: World, monkeypatch: pytest.MonkeyPatch):
    """A session keeps only so many blocks: a list whose threads interleave several documents asks for their
    places and labels document by document, so none is read again when the others push it out."""
    pages = [make_page(world.uli, run=world.run) for _ in range(3)]
    blocks = {page["id"]: blocks_of(world.uli, page["id"]) for page in pages}
    for i in range(3):  # newest first interleaves the documents
        for page in pages:
            post(world.vera, f"page:{page['id']}#{blocks[page['id']][i]['id']}")
    monkeypatch.setattr(threads, "MAX_KEPT_BLOCKS", len(blocks[pages[0]["id"]]))
    reads: list[int] = []
    read = threads._page_blocks
    monkeypatch.setattr(threads, "_page_blocks", lambda db, page: reads.append(page.id) or read(db, page))
    for scope in ({"run": world.run}, {"project": "default"}):
        reads.clear()
        items = world.vera.get("/api/threads", params=scope).json()["items"]
        assert len(items) == 9 and sorted(reads) == sorted(blocks), (scope, reads)
        assert all(t["label"].startswith("Notes · ") for t in items)


def test_a_thread_carries_a_bounded_title_and_heading(world: World, db: Session):
    """An uploaded Markdown file makes its title and its headings as long as it likes, and a list of threads
    carries the title (in the label) and the heading (in the anchor) once for each thread."""
    doc = f"run:{world.run}:notes/long.md"
    add_writeup(db, world.run, doc, path="notes/long.md", sha="c" * 64)
    row = db.scalar(select(ReportDoc).where(ReportDoc.doc_key == doc))
    block = {**row.data["blocks"][0], "heading": "h" * 50_000}
    row.data = {"title": "t" * 50_000, "blocks": [block]}
    db.commit()
    made = post(world.uli, f"{doc}#paragraph-abcdefgh")
    kept = db.scalar(select(Comment).where(Comment.id == made["id"])).anchor
    assert kept["heading"] == "h" * threads.MAX_HEADING
    assert block_label(db, made["target_id"])[1] == "t" * threads.MAX_TITLE + " · paragraph"
    [thread] = world.vera.get("/api/threads", params={"doc": doc}).json()["items"]
    assert thread["block"] == "paragraph-abcdefgh" and len(thread["label"]) < 250
    assert len(thread["anchor"]["heading"]) == threads.MAX_HEADING


def add_writeup(
    db: Session, audit_slug: str, doc: str, path: str = "writeup.md", sha: str = "e" * 64
) -> None:
    """A Markdown file of a run (the audit run's `writeup.md` by default) as the reports read it once: the file
    and its cached blocks."""
    from cosmos.models import Run

    run = db.scalar(select(Run).where(Run.slug == audit_slug))
    db.add(Blob(sha256=sha, size=10))
    db.flush()
    db.add(RunFile(run_id=run.id, path=path, sha256=sha, kind="markdown"))
    blocks = [
        {"id": "paragraph-abcdefgh", "kind": "paragraph", "part": "body", "heading": None, "source": "x"}
    ]
    db.add(
        ReportDoc(
            doc_key=doc,
            project_id=run.project_id,
            run_id=run.id,
            study_id=run.study_id,
            source_sha256=sha,
            study_version="v",
            data={"title": "Notes on drift", "blocks": blocks},
        )
    )
    db.commit()


def test_a_run_document_belongs_to_its_run(world: World, db: Session):
    doc = f"run:{world.run}:notes/drift.md"
    add_writeup(db, world.run, doc, path="notes/drift.md", sha="f" * 64)
    made = post(world.uli, f"{doc}#paragraph-abcdefgh")
    assert made["run_slug"] == world.run and made["study_slug"] is None
    row = db.scalar(select(Comment).where(Comment.id == made["id"]))
    assert row.run_id is not None and row.study_id is None and row.anchor["doc"] == doc
    assert [c["block"] for c in listed(world.vera, doc)] == ["paragraph-abcdefgh"]
    assert block_label(db, made["target_id"]) == (
        f"/runs/{world.run}/reports/notes/drift.md#b-paragraph-abcdefgh",
        "Notes on drift · paragraph",
    )
    post(world.uli, f"{doc}#paragraph-zzzzzzzz", 422)
    # a run: key never names a file of a study's audit run, which is the study's document
    post(world.uli, f"run:{world.audit}:writeup.md#paragraph-abcdefgh", 404)


def test_a_deleted_pages_threads_stay_readable(world: World):
    page = make_page(world.uli, run=world.run)
    target = f"page:{page['id']}#{blocks_of(world.uli, page['id'])[1]['id']}"
    post(world.uli, target)
    assert world.pam.delete(f"/api/pages/{page['id']}").status_code == 204
    assert len(listed(world.vera, f"page:{page['id']}")) == 1
    assert (
        world.vera.get("/api/comments", params={"target_type": "block", "target_id": target}).status_code
        == 200
    )
    assert post(world.uli, target, 422)["detail"] == "the page was deleted"


def test_a_path_with_a_hash_takes_block_threads(world: World, db: Session):
    """An anchor has no `#`, so a target id splits at its last one: a file whose path holds a `#` takes threads,
    and a document whose key is the start of that path does not count them."""
    doc, short = f"run:{world.run}:notes/a#1.md", f"run:{world.run}:notes/a"
    add_writeup(db, world.run, doc, path="notes/a#1.md", sha="1" * 64)
    add_writeup(db, world.run, short, path="notes/a", sha="2" * 64)
    made = post(world.uli, f"{doc}#paragraph-abcdefgh")
    assert made["run_slug"] == world.run
    assert [c["block"] for c in listed(world.vera, doc)] == ["paragraph-abcdefgh"]
    assert listed(world.vera, short) == []
    assert world.vera.get("/api/threads", params={"doc": short}).json()["items"] == []
    [thread] = world.vera.get("/api/threads", params={"doc": doc}).json()["items"]
    assert thread["url"].endswith("/notes/a%231.md#b-paragraph-abcdefgh")
    url, _ = block_label(db, made["target_id"])
    assert url == f"/runs/{world.run}/reports/notes/a%231.md#b-paragraph-abcdefgh"
    assert place_blocks(db, short, [made["target_id"]]) == {}


def test_an_earlier_audit_runs_file_is_keyed_by_its_run(world: World, db: Session):
    """The shelf and the report view key a file of an earlier audit run by its run: threads take that key, still
    belong to the study (and its veil), and a thread kept under the study's key stays readable."""
    study = db.scalar(select(Study).where(Study.slug == world.study))
    add_audit(db, study, ready_at=T0 + timedelta(hours=5))  # now the current one
    doc, legacy = f"run:{world.audit}:notes.md", f"study:{world.study}:notes.md"
    add_writeup(db, world.audit, doc, path="notes.md", sha="3" * 64)
    old = db.scalar(select(ReportDoc).where(ReportDoc.doc_key == doc))
    db.add(
        ReportDoc(
            doc_key=legacy,
            project_id=old.project_id,
            run_id=old.run_id,
            study_id=old.study_id,
            source_sha256=old.source_sha256,
            study_version="v",
            data=old.data,
        )
    )
    db.commit()
    made = post(world.uli, f"{doc}#paragraph-abcdefgh")
    assert made["study_slug"] == world.study and made["run_slug"] is None
    kept = post(world.uli, f"{legacy}#paragraph-abcdefgh")
    assert [c["id"] for c in listed(world.uli, doc)] == [made["id"]]
    assert [c["id"] for c in listed(world.uli, legacy)] == [kept["id"]]
    post(world.vera, f"{doc}#paragraph-abcdefgh", 404)
    assert listed(world.vera, doc) == []


def test_a_refused_file_of_an_earlier_audit_run_blanks_what_the_study_key_copied(world: World, db: Session):
    """A thread under the study's key copied its heading and excerpt from the audit run that was current when
    it started. When a scan later refuses that run's file, a newer audit run being the current one by then,
    the thread stays and serves nothing of the refused file."""
    study = db.scalar(select(Study).where(Study.slug == world.study))
    doc = f"study:{world.study}:notes.md"
    add_writeup(db, world.audit, doc, path="notes.md", sha="3" * 64)
    row = db.scalar(select(ReportDoc).where(ReportDoc.doc_key == doc))
    said = {"id": "paragraph-abcdefgh", "kind": "paragraph", "part": "body", "heading": "Keys found"}
    row.data = {"title": "Notes", "blocks": [{**said, "source": "the key is hunter2"}]}
    db.commit()
    post(world.uli, f"{doc}#paragraph-abcdefgh")
    [thread] = world.uli.get("/api/threads", params={"doc": doc}).json()["items"]
    assert thread["anchor"]["excerpt"] == "the key is hunter2"

    newer = add_audit(db, study, ready_at=T0 + timedelta(hours=5))  # now the current one, its file clean
    db.add(Blob(sha256="4" * 64, size=10))
    db.flush()
    db.add(RunFile(run_id=newer.id, path="notes.md", sha256="4" * 64, kind="markdown"))
    row.run_id, row.source_sha256 = newer.id, "4" * 64  # the study's document, read again
    row.data = {"title": "Notes", "blocks": [{**said, "id": "paragraph-zzzzzzzz", "source": "clean"}]}
    db.commit()
    threads.blank_anchors(db, ["3" * 64])  # what `cosmos rescan`, and a read that scans the file again, call
    db.commit()
    for scope in ({"doc": doc}, {"project": "default"}):
        shown = world.uli.get("/api/threads", params=scope)
        assert shown.status_code == 200 and "hunter2" not in shown.text and "Keys found" not in shown.text
        [thread] = shown.json()["items"]
        assert thread["anchor"]["key"] == "paragraph-abcdefgh" and thread["anchor"]["excerpt"] == ""
