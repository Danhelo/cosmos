"""Who reaches a report (spec 16 §7): `cosmos.reports.access.reaches_report_file`, `reaches_page` and
`reaches_doc`, for members, people outside the project and share links of each kind."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from cosmos.models import Blob, Page, Project, Run, RunFile, Study
from cosmos.projects import Caller, Opened, ShareScope
from cosmos.reports.access import reaches_doc, reaches_page, reaches_report_file

T0 = datetime(2026, 11, 1, tzinfo=UTC)
SHA = "0" * 64


@pytest.fixture
def world(db, make_project):
    """The default project with a study (an older and a current audit run, two experiment runs), a run outside
    it, a report file of each kind on every run, a page on the study and one on each experiment run; and a run
    of another project."""
    project = db.get(Project, 1)
    other = make_project("other")
    study = Study(slug="st4dy7ab", project_id=project.id, external_id="audit@1", name="audit")
    db.add_all([study, Blob(sha256=SHA, size=1, storage_key="k")])
    db.flush()

    def run(slug: str, role: str | None = None, hours: int = 0, project_id: int = project.id) -> Run:
        found = Run(
            slug=slug,
            project_id=project_id,
            status="ready",
            ready_at=T0 + timedelta(hours=hours),
            study_id=study.id if role else None,
            study_role=role,
        )
        db.add(found)
        db.flush()
        for path, kind in (
            ("writeup.md", "markdown"),
            ("figures/a.png", "image"),
            ("report.html", "report"),
            ("log.eval", "eval"),
        ):
            db.add(RunFile(run_id=found.id, path=path, sha256=SHA, kind=kind))
        return found

    runs = {
        "old": run("oldaudit", "audit", 0),
        "audit": run("curaudit", "audit", 5),
        "exp1": run("experim1", "experiment", 1),
        "exp2": run("experim2", "experiment", 2),
        "plain": run("plainrun"),
        "elsewhere": run("otherrun", project_id=other.id),
    }
    pages = {
        "study": Page(project_id=project.id, study_id=study.id, title="s", body="b"),
        "exp1": Page(project_id=project.id, run_id=runs["exp1"].id, title="r", body="b"),
        "exp2": Page(project_id=project.id, run_id=runs["exp2"].id, title="r", body="b"),
    }
    db.add_all(pages.values())
    db.commit()
    return project, study, runs, pages


def member(project: Project) -> Caller:
    return Caller(user=None, site_admin=False, opened={project.id: Opened(project, "viewer")})


def link(project: Project, run: Run, *, sample: int | None = None, files=True, comments=True) -> Caller:
    scope = ShareScope(link_id=1, run_id=run.id, sample_id=sample, comments=comments, files=files)
    return Caller(user=None, site_admin=False, opened={project.id: Opened(project, "viewer")}, share=scope)


REPORTS = ("markdown", "image", "report")


def test_members_reach_every_report_of_their_projects(db, world):
    project, _, runs, pages = world
    caller = member(project)
    for name in ("old", "audit", "exp1", "plain"):
        assert all(reaches_report_file(db, caller, runs[name], kind) for kind in REPORTS)
        assert not reaches_report_file(db, caller, runs[name], "eval")
    assert not reaches_report_file(db, caller, runs["elsewhere"], "report")
    assert all(reaches_page(db, caller, page) for page in pages.values())
    outsider = Caller(user=None, site_admin=False, opened={})
    assert not reaches_report_file(db, outsider, runs["audit"], "report")
    assert not any(reaches_page(db, outsider, page) for page in pages.values())


def test_a_deleted_run_reaches_nothing(db, world):
    project, _, runs, pages = world
    runs["exp1"].deleted_at = T0
    db.commit()
    assert not reaches_report_file(db, member(project), runs["exp1"], "report")
    assert not reaches_page(db, member(project), pages["exp1"])


def test_a_whole_run_link_reaches_its_run_and_the_current_audit_run(db, world):
    project, _, runs, pages = world
    caller = link(project, runs["exp1"])
    for kind in REPORTS:
        assert reaches_report_file(db, caller, runs["exp1"], kind)
        assert reaches_report_file(db, caller, runs["audit"], kind)
        assert not reaches_report_file(db, caller, runs["old"], kind)
        assert not reaches_report_file(db, caller, runs["exp2"], kind)
        assert not reaches_report_file(db, caller, runs["plain"], kind)
    assert not reaches_report_file(db, caller, runs["audit"], "eval")
    assert not reaches_report_file(db, caller, runs["exp1"], "eval")
    # pages of its run and of its study, not of another run
    assert reaches_page(db, caller, pages["exp1"]) and reaches_page(db, caller, pages["study"])
    assert not reaches_page(db, caller, pages["exp2"])
    # a link to a run outside the study reaches its own reports only
    plain = link(project, runs["plain"])
    assert reaches_report_file(db, plain, runs["plain"], "report")
    assert not reaches_report_file(db, plain, runs["audit"], "report")
    assert not reaches_page(db, plain, pages["study"])
    # a link to an older audit run still reaches its own files
    assert reaches_report_file(db, link(project, runs["old"]), runs["old"], "markdown")


def test_a_link_needs_include_files_or_include_comments(db, world):
    project, _, runs, pages = world
    no_files = link(project, runs["exp1"], files=False)
    assert not reaches_report_file(db, no_files, runs["exp1"], "report")
    assert not reaches_report_file(db, no_files, runs["audit"], "report")
    assert reaches_page(db, no_files, pages["study"])
    no_comments = link(project, runs["exp1"], comments=False)
    assert reaches_report_file(db, no_comments, runs["audit"], "report")
    assert not reaches_page(db, no_comments, pages["exp1"]) and not reaches_page(
        db, no_comments, pages["study"]
    )


def test_sample_branch_and_range_links_reach_no_report(db, world):
    project, _, runs, pages = world
    caller = link(project, runs["exp1"], sample=1)
    assert not any(reaches_report_file(db, caller, runs[n], k) for n in ("exp1", "audit") for k in REPORTS)
    assert not any(reaches_page(db, caller, page) for page in pages.values())


def test_document_keys(db, world):
    project, study, runs, pages = world
    caller = member(project)
    assert reaches_doc(db, caller, "study:st4dy7ab:writeup.md")
    assert reaches_doc(db, caller, "run:experim1:figures/a.png")
    assert reaches_doc(db, caller, f"page:{pages['study'].id}")
    # a file the run does not hold, or not a report, or an audit run's file under a run key
    assert not reaches_doc(db, caller, "study:st4dy7ab:nothere.md")
    assert not reaches_doc(db, caller, "study:st4dy7ab:log.eval")
    assert not reaches_doc(db, caller, "run:curaudit:writeup.md")
    assert not reaches_doc(db, caller, "run:otherrun:writeup.md")
    for key in (
        "",
        "study:",
        "study:st4dy7ab",
        "study::x.md",
        "run:nosuch:a.md",
        "page:",
        "page:0",
        "page:x",
        "page:999999",
        "page:2147483648",
        "run:experim1:a\x00.md",
        "study:st4dy7ab\x00:writeup.md",
        "page:999999999999999999",
        "page:1e3",
        "note:1",
        "study:nosuch:writeup.md",
        f"run:experim1:{'a' * 1025}",
    ):
        assert not reaches_doc(db, caller, key), key
    # a study key names the current audit run's file first, then an older one's
    db.query(RunFile).filter(RunFile.run_id == runs["audit"].id, RunFile.path == "report.html").delete()
    db.commit()
    assert reaches_doc(db, caller, "study:st4dy7ab:report.html")
    shared = link(project, runs["exp1"])
    assert not reaches_doc(db, shared, "study:st4dy7ab:report.html")  # an older audit run's: not shared
    assert reaches_doc(db, shared, "study:st4dy7ab:writeup.md")
    # a deleted page is still reached, so its threads stay readable
    pages["exp1"].deleted_at = T0
    db.commit()
    assert reaches_doc(db, caller, f"page:{pages['exp1'].id}")
    assert reaches_doc(db, shared, f"page:{pages['exp1'].id}")
    assert not reaches_doc(db, shared, f"page:{pages['exp2'].id}")
    assert study.slug == "st4dy7ab"
