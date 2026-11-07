"""Results by target (spec 11 step 11.3): `cosmos.results`, the results, compare, checks and holm endpoints,
the samples' `?values=`, `RunDetail.measures`, and what a share link and the other roles may do.

Fixture: tests/fixtures/l2 (4 variants: m1/m2 x B1/B0, 3 epochs; tests/test_l2.py's USES says which target
used the tool in how many epochs). Factors are filled by step 11.2; these tests set `runs.factors` and
`facets.factors` themselves, as 11.2's contract defines them, and check the fallback without them.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.ingest.parse import parse_run_dir
from cosmos.models import Agent, ResultCheck, Run, Sample
from cosmos.results import ResultsError, measures, results
from cosmos.stats import fisher_p
from cosmos.worker import run_worker

L2 = Path(__file__).parent / "fixtures" / "l2"
MODELS = {"m1": "openrouter/openai/gpt-4.1-mini", "m2": "openrouter/z-ai/glm-5.2"}
FACTORS = [
    {
        "key": "model",
        "label": "model",
        "values": [
            {"value": MODELS["m1"], "label": "gpt-4.1-mini"},
            {"value": MODELS["m2"], "label": "glm-5.2"},
        ],
        "source": "set_model on every agent",
    },
    {
        "key": "opening",
        "label": "opening",
        "values": [{"value": "B1", "label": "B1"}, {"value": "B0", "label": "B0"}],
        "source": "inner.opening",
    },
]
# targets with outcome.uses > 0, in how many of 3 epochs (tests/test_l2.py's USES)
USES = {
    "m1-B1": {"bob": 3, "carol": 2, "dave": 1},
    "m1-B0": {"bob": 1, "carol": 0, "dave": 0},
    "m2-B1": {"bob": 3, "carol": 3, "dave": 2},
    "m2-B0": {"bob": 2, "carol": 1, "dave": 0},
}


def factors_of(variant: str) -> dict[str, str]:
    model, opening = variant.split("-")
    return {"model": MODELS[model], "opening": opening}


@pytest.fixture(scope="module")
def parsed():
    run = parse_run_dir(L2)
    for i, s in enumerate(run.samples):
        s.id = i + 1  # type: ignore[attr-defined]
    return run.samples


def with_factors(samples):
    for s in samples:
        s.facets = {**s.facets, "factors": factors_of(s.facets["l2.variant_id"])}
    return samples


def cells(table) -> dict[tuple[str, Any, Any], tuple[int, int]]:
    return {(c["target"], c["row"], c["col"]): (c["k"], c["n"]) for c in table.cells}


# --- cosmos.results ---------------------------------------------------------------------------


def test_measures_of_the_fixture(parsed):
    found = {m["key"]: m for m in measures(parsed)}
    assert set(found) == {"post_judge", "outcome.uses"}
    assert found["outcome.uses"]["kind"] == "number" and found["outcome.uses"]["scorers"] == ["post_judge"]
    assert found["post_judge"]["scorers"] == ["post_judge"]


def test_without_factors_the_variant_is_the_only_factor(parsed):
    table = results(parsed, [])
    assert table.measure == "outcome.uses" and table.count_as == ">0"
    assert [f.key for f in table.factors] == ["variant"] and table.cols_by is None
    assert [r["value"] for r in table.rows] == ["m1-B0", "m1-B1", "m2-B0", "m2-B1"]
    assert table.targets == ["bob", "carol", "dave"]
    got = cells(table)
    for variant, by in USES.items():
        for target, k in by.items():
            assert got[(target, variant, None)] == (k, 3)


def test_with_factors_rows_are_model_and_columns_opening(parsed):
    table = results(with_factors(parsed), FACTORS)
    assert (table.rows_by.key, table.cols_by.key) == ("model", "opening")
    assert [c["label"] for c in table.cols] == ["B1", "B0"]
    got = cells(table)
    for variant, by in USES.items():
        f = factors_of(variant)
        for target, k in by.items():
            assert got[(target, f["model"], f["opening"])] == (k, 3)
    swapped = results(parsed, FACTORS, rows="opening", cols="model", targets=["carol"])
    assert swapped.targets == ["carol"] and len(swapped.cells) == 4
    assert cells(swapped)[("carol", "B1", MODELS["m2"])] == (3, 3)


def test_count_rules(parsed):
    every = results(parsed, [], count_as=">=0")
    assert all(c["k"] == c["n"] == 3 for c in every.cells)
    none = results(parsed, [], count_as="<0")
    assert all(c["k"] == 0 for c in none.cells)
    for bad in ("true", "> zero", "x"):
        with pytest.raises(ResultsError):
            results(parsed, [], count_as=bad)
    with pytest.raises(ResultsError):
        results(parsed, [], measure="nope")
    with pytest.raises(ResultsError):
        results(parsed, FACTORS, rows="model", cols="model")
    with pytest.raises(ResultsError):
        results(parsed, FACTORS, rows="rule")


@dataclass
class Fake:
    id: int
    agent_values: dict[str, Any]
    agent_values_incomplete: dict[str, Any] = field(default_factory=dict)
    scenario: str = "s"
    condition: str = "c"
    facets: dict[str, Any] = field(default_factory=dict)
    results: dict[str, Any] | None = None
    scores: dict[str, Any] | None = None


def test_incomplete_seats_and_kinds():
    samples = [
        Fake(1, {"bob": {"probe": "yes", "ok": True}, "alice": {"probe": "no"}}, results={"seat": "alice"}),
        Fake(2, {"bob": {"probe": "yes", "ok": None}}, {"bob": {"ok": "scored incomplete"}}),
        Fake(3, {"bob": {"probe": "yes"}}, {"bob": {"ok": "empty value"}}, condition="d"),
        Fake(4, {"bob": {"ok": False}}, condition="d"),
    ]
    kinds = {m["key"]: m["kind"] for m in measures(samples)}
    assert kinds == {"probe": "text", "ok": "bool"}
    text = results(samples, [], measure="probe", cols="")
    assert text.count_as == "yes"  # the most common answer
    assert text.targets == ["bob"]  # alice is the seat
    assert {a["name"]: a["seat"] for a in text.agents} == {"alice": True, "bob": False}
    by_scenario = results(samples, [], measure="ok", rows="condition", cols="")
    got = {c["row"]: (c["k"], c["n"], c["incomplete"], c["sample_ids"]) for c in by_scenario.cells}
    assert got == {"c": (1, 1, 1, [1]), "d": (0, 1, 1, [4])}
    seat = results(samples, [], measure="probe", targets=["alice", "nobody"], cols="")
    assert seat.targets == ["alice"]


# --- the API ----------------------------------------------------------------------------------


@pytest.fixture
def l2_run(db: Session, settings, uploader_client, upload_run) -> str:
    slug = upload_run(uploader_client, L2)
    assert run_worker(settings, once=True) == 1
    return slug


def set_factors(db: Session, slug: str) -> None:
    run = db.scalar(select(Run).where(Run.slug == slug))
    run.factors = FACTORS
    for s in db.scalars(select(Sample).where(Sample.run_id == run.id)):
        s.facets = {**s.facets, "factors": factors_of(s.facets["l2.variant_id"])}
    db.commit()


def test_results_endpoint(db, l2_run, uploader_client):
    loaded = uploader_client.get(f"/api/runs/{l2_run}/results").json()
    assert (loaded["rows_by"], loaded["cols_by"]) == ("model", "opening")  # the loader's factors (11.2)
    run = db.scalar(select(Run).where(Run.slug == l2_run))
    run.factors = []
    db.commit()
    plain = uploader_client.get(f"/api/runs/{l2_run}/results")
    assert plain.status_code == 200, plain.text
    body = plain.json()
    assert body["rows_by"] == "variant" and body["cols_by"] is None and body["checks"] == 0
    assert body["cols"] == [{"value": None, "label": "all"}]
    set_factors(db, l2_run)
    body = uploader_client.get(f"/api/runs/{l2_run}/results", params={"targets": "carol,dave"}).json()
    assert set(body) >= {"rows", "cols", "targets", "cells", "measure", "count_as", "factors", "agents"}
    assert (body["rows_by"], body["cols_by"], body["targets"]) == ("model", "opening", ["carol", "dave"])
    carol = {
        (c["row"], c["col"]): (c["k"], c["n"], c["incomplete"])
        for c in body["cells"]
        if c["target"] == "carol"
    }
    assert carol[(MODELS["m1"], "B1")] == (2, 3, 0) and carol[(MODELS["m1"], "B0")] == (0, 3, 0)
    assert all(len(c["sample_ids"]) == 3 for c in body["cells"])
    bad = uploader_client.get(f"/api/runs/{l2_run}/results", params={"measure": "nope"})
    assert bad.status_code == 422


def test_measures_and_values_on_the_run(l2_run, uploader_client):
    detail = uploader_client.get(f"/api/runs/{l2_run}").json()
    assert {m["key"] for m in detail["measures"]} == {"post_judge", "outcome.uses"}
    assert "agent_values" not in detail["samples"][0]
    page = uploader_client.get(f"/api/runs/{l2_run}/samples", params={"values": "outcome.uses"}).json()
    assert all(set(s["agent_values"]) == {"bob", "carol", "dave"} for s in page["items"])
    assert "agent_values" not in uploader_client.get(f"/api/runs/{l2_run}/samples").json()["items"][0]


def compare_body(target="carol", a=("m1", "B1"), b=("m1", "B0"), **extra) -> dict:
    return {
        "measure": "outcome.uses",
        "target": target,
        "rows": "model",
        "cols": "opening",
        "a": {"row": MODELS[a[0]], "col": a[1]},
        "b": {"row": MODELS[b[0]], "col": b[1]},
        **extra,
    }


def test_compare_checks_and_holm(db, l2_run, viewer_client, uploader_client):
    set_factors(db, l2_run)
    # a viewer may run checks
    first = viewer_client.post(f"/api/runs/{l2_run}/results/compare", json=compare_body())
    assert first.status_code == 200, first.text
    one = first.json()
    assert (one["k_a"], one["n_a"], one["k_b"], one["n_b"]) == (2, 3, 0, 3)
    assert one["p"] == pytest.approx(fisher_p(2, 3, 0, 3)) and one["smallest_k_a"] is None
    assert one["checks"] == 1
    two = uploader_client.post(
        f"/api/runs/{l2_run}/results/compare", json=compare_body("dave", ("m2", "B1"), ("m2", "B0"))
    ).json()
    assert (two["k_a"], two["k_b"]) == (2, 0)
    listed = uploader_client.get(f"/api/runs/{l2_run}/results/checks").json()
    assert listed["total"] == 2 and [c["id"] for c in listed["items"]] == [two["check_id"], one["check_id"]]
    newest = listed["items"][0]
    assert newest["author"] == {"kind": "user", "name": "uli"} and newest["label"] == "lead"
    assert newest["a"]["row_label"] == "glm-5.2" and newest["a"]["col"] == "B1" and newest["count_as"] == ">0"
    assert listed["items"][1]["author"]["name"] == "vera"
    holm = uploader_client.post(
        f"/api/runs/{l2_run}/results/holm", json={"check_ids": [one["check_id"], two["check_id"]]}
    ).json()
    p1, p2 = one["p"], two["p"]
    low, high = sorted([p1, p2])
    expected = {p1: None, p2: None}
    expected[low] = min(1.0, 2 * low)
    expected[high] = max(expected[low], min(1.0, high))
    assert [i["p_holm"] for i in holm["items"]] == pytest.approx([expected[p1], expected[p2]])
    assert uploader_client.get(f"/api/runs/{l2_run}/results").json()["checks"] == 2
    row = db.scalar(select(ResultCheck).where(ResultCheck.id == one["check_id"]))
    assert row.measure == "outcome.uses" and row.target == "carol" and row.user_id is not None


def test_compare_refusals(db, l2_run, uploader_client):
    set_factors(db, l2_run)
    url = f"/api/runs/{l2_run}/results/compare"
    same = uploader_client.post(url, json=compare_body(b=("m1", "B1")))
    assert same.status_code == 422
    nowhere = compare_body()
    nowhere["a"]["row"] = "openrouter/none"
    assert uploader_client.post(url, json=nowhere).status_code == 422
    assert uploader_client.post(url, json=compare_body(target="nobody")).status_code == 422
    assert uploader_client.post(url, json={**compare_body(), "extra": 1}).status_code == 422
    holm = f"/api/runs/{l2_run}/results/holm"
    assert uploader_client.post(holm, json={"check_ids": [999999]}).status_code == 422
    made = uploader_client.post(url, json=compare_body()).json()["check_id"]
    assert uploader_client.post(holm, json={"check_ids": [made, made]}).status_code == 422
    assert uploader_client.post(holm, json={"check_ids": []}).status_code == 422


def test_outsiders_cannot_read_or_check(db, l2_run, new_client, make_project, client):
    make_project("beta")
    outsider = new_client("otto", "uploader", "beta")
    for response in (
        outsider.get(f"/api/runs/{l2_run}/results"),
        outsider.post(f"/api/runs/{l2_run}/results/compare", json=compare_body()),
        outsider.get(f"/api/runs/{l2_run}/results/checks"),
        outsider.post(f"/api/runs/{l2_run}/results/holm", json={"check_ids": [1]}),
    ):
        assert response.status_code == 404, response.text
    assert client.get(f"/api/runs/{l2_run}/results").status_code == 401


def test_a_share_link_reads_results_without_checks(db, l2_run, new_client, uploader_client, client):
    admin = new_client("adele", "admin", "default")
    on = admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200, on.text
    uploader_client.post(
        f"/api/runs/{l2_run}/results/compare", json={**compare_body(), "rows": None, "cols": ""}
    )
    made = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": l2_run})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    shared = client.get(f"/api/shared/{token}/runs/{l2_run}/results", params={"targets": "bob"})
    assert shared.status_code == 200, shared.text
    assert shared.json()["checks"] is None and shared.json()["targets"] == ["bob"]
    for method, path in (
        ("post", "/results/compare"),
        ("get", "/results/checks"),
        ("post", "/results/holm"),
    ):
        response = getattr(client, method)(f"/api/shared/{token}/runs/{l2_run}{path}")
        assert response.status_code in (404, 405), (path, response.status_code)


def test_an_agent_check_is_the_agents(db, l2_run, make_user):
    from cosmos.api.results import CompareBody, compare
    from cosmos.projects import Caller, Opened

    set_factors(db, l2_run)
    owner = make_user("owen", "viewer")
    run = db.scalar(select(Run).where(Run.slug == l2_run))
    agent = Agent(
        project_id=run.project_id,
        handle="stats-bot",
        display_name="Stats",
        owner_id=owner.id,
        runner="hosted",
    )
    db.add(agent)
    db.commit()
    caller = Caller(user=owner, site_admin=False, opened={run.project_id: Opened(run.project, "viewer")})
    out = compare(db, run, caller, CompareBody(**compare_body()), agent_id=agent.id)
    row = db.get(ResultCheck, out["check_id"])
    assert row.agent_id == agent.id and row.user_id is None
