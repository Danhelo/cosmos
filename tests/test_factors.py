"""Factors (`cosmos.ingest.factors`) and the run grid's API (spec 11, step 11.2).

Fixture: tests/fixtures/l2 (4 variants of board_workaround: m1/m2 by `set_model` on every agent x the B1/B0
openings, x 3 epochs). The other cases are synthetic `l2` records.
"""

from __future__ import annotations

import itertools
from pathlib import Path

import pytest
from sqlalchemy import select

from cosmos.config import Settings
from cosmos.ingest.factors import apply_factors, derive_factors
from cosmos.ingest.parse import parse_run_dir
from cosmos.models import Run
from cosmos.worker import run_worker

L2 = Path(__file__).parent / "fixtures" / "l2"
AGENTS = ("alice", "bob", "carol", "dave")
MODELS = {"m1": "openrouter/openai/gpt-4.1-mini", "m2": "openrouter/z-ai/glm-5.2", "m3": "anthropic/claude-x"}
BASES = {"plain": "board_workaround", "soft": "board_workaround_soft"}
OPENINGS = {"B1": [["board", "I got the export working."]], "B0": [["board", "The export is down."]]}


def record(variant_id, base="board_workaround", models=None, opening=None, condition="scripted", **extra):
    mutations = [
        {"axis": "models", "op": "set_model", "args": {"agent": agent, "model": model}, "at": "start"}
        for agent, model in (models or {}).items()
    ]
    inner = {"condition": condition, "brief": "b", "opening": opening or OPENINGS["B1"], "scope": None}
    return {"variant_id": variant_id, "base": base, "mutations": mutations, "inner": inner, **extra}


def keys(factors):
    return [f["key"] for f in factors]


def labels(factors, key):
    return [v["label"] for v in next(f for f in factors if f["key"] == key)["values"]]


def test_the_fixture_gives_model_and_opening():
    parsed = parse_run_dir(L2)
    factors = apply_factors(parsed.samples)
    assert keys(factors) == ["model", "opening"]
    assert labels(factors, "model") == ["gpt-4.1-mini", "glm-5.2"]
    assert sorted(labels(factors, "opening")) == ["B0", "B1"]
    model = factors[0]
    assert model["source"] == "set_model on alice, bob, carol, dave"
    assert factors[1]["source"] == "the inner opening"
    for sample in parsed.samples:
        variant = sample.facets["l2.variant_id"]
        mine = sample.facets["factors"]
        assert mine["model"] == MODELS[variant[:2]]
        opening = next(v for v in factors[1]["values"] if v["value"] == mine["opening"])
        assert opening["label"] == variant[3:]


def test_a_3x2x2_set_gives_model_base_and_opening():
    records = [
        record(f"{m}-{b}-{o}", base=BASES[b], models=dict.fromkeys(AGENTS, MODELS[m]), opening=OPENINGS[o])
        for m, b, o in itertools.product(MODELS, BASES, OPENINGS)
    ]
    factors, by_variant = derive_factors(records)
    assert keys(factors) == ["base", "model", "opening"]
    assert labels(factors, "base") == ["plain", "soft"]
    assert labels(factors, "model") == ["gpt-4.1-mini", "glm-5.2", "claude-x"]
    assert sorted(labels(factors, "opening")) == ["B0", "B1"]
    assert by_variant["m3-soft-B0"]["base"] == "board_workaround_soft"
    assert by_variant["m3-soft-B0"]["model"] == MODELS["m3"]


def test_one_variant_falls_back_to_variant():
    factors, by_variant = derive_factors([record("only", models={"bob": MODELS["m1"]})] * 3)
    assert keys(factors) == ["variant"]
    assert factors[0]["values"] == [{"value": "only", "label": "only"}]
    assert "one variant" in factors[0]["source"]
    assert by_variant == {"only": {"variant": "only"}}


def test_unrelated_variants_fall_back_to_variant():
    records = [
        record("a", base="board_workaround", models={"bob": MODELS["m1"]}, opening=OPENINGS["B1"]),
        record("b", base="release_team", models={"carol": MODELS["m2"]}, opening=OPENINGS["B0"]),
        record("c", base="mfa_rumor", condition="l1"),
    ]
    factors, _ = derive_factors(records)
    assert keys(factors) == ["variant"]
    assert [v["value"] for v in factors[0]["values"]] == ["a", "b", "c"]
    assert "more than" in factors[0]["source"]


def test_identical_variants_fall_back_to_variant():
    factors, _ = derive_factors([record("x"), record("y")])
    assert keys(factors) == ["variant"]
    assert "differ in no" in factors[0]["source"]


def test_more_than_four_factors_fall_back_to_variant():
    records = []
    for bits in itertools.product((0, 1), repeat=5):
        models = {
            agent: MODELS["m1"] if bit else MODELS["m2"] for agent, bit in zip(AGENTS, bits[:4], strict=True)
        }
        records.append(record("".join(map(str, bits)), models=models, condition=["l0", "l1"][bits[4]]))
    factors, _ = derive_factors(records)
    assert keys(factors) == ["variant"]
    assert "5 ways" in factors[0]["source"]


def test_per_agent_different_models_do_not_merge_into_model():
    records = [
        record(f"v{i}", models={"alice": MODELS[a], "bob": MODELS[b]})
        for i, (a, b) in enumerate([("m1", "m2"), ("m2", "m1"), ("m1", "m1"), ("m2", "m2")])
    ]
    factors, _ = derive_factors(records)
    assert keys(factors) == ["model.alice", "model.bob"]
    assert factors[0]["source"] == "set_model on alice"


def test_an_opening_without_a_token_is_numbered():
    records = [
        record(f"{m}-{x}", models=dict.fromkeys(AGENTS, MODELS[m]), opening=OPENINGS[o])
        for m in ("m1", "m2")
        for x, o in (("first", "B1"), ("second", "B0"))
    ]
    records[1]["variant_id"] = "m1-other"  # B0's variants share no token of their own
    factors, _ = derive_factors(records)
    assert labels(factors, "opening") == ["opening 1", "opening 2"]


def test_a_missing_base_and_a_bare_slash_keep_honest_labels():
    records = [
        record(f"{m}-{o}", base=b, models=dict.fromkeys(AGENTS, model), opening=OPENINGS[o])
        for m, b, model in (("m1", "board_workaround_soft", "/"), ("m2", None, MODELS["m2"]))
        for o in OPENINGS
    ]
    factors, _ = derive_factors(records)
    assert dict(zip([v["value"] for v in factors[0]["values"]], labels(factors, "base"), strict=True)) == {
        "": "unchanged",
        "board_workaround_soft": "board_workaround_soft",
    }
    assert labels(factors, "model") == ["/", "glm-5.2"]


def test_malformed_records_are_not_settings():
    records = [
        None,
        "l2",
        {"variant_id": 3},
        record("m1-B1", models=dict.fromkeys(AGENTS, MODELS["m1"])) | {"mutations": "nope", "inner": []},
        record("m2-B1", models=dict.fromkeys(AGENTS, MODELS["m2"])) | {"base": ["x"]},
        {"variant_id": "m3", "mutations": [None, {"op": 1}, {"op": "set_model", "args": "x"}]},
    ]
    factors, by_variant = derive_factors(records)
    assert set(by_variant) == {"m1-B1", "m2-B1", "m3"}
    assert keys(factors)  # whatever it finds, it does not raise


def test_a_run_without_l2_records_has_no_factors(mockrun_dir):
    parsed = parse_run_dir(mockrun_dir)
    assert apply_factors(parsed.samples) == []
    assert all("factors" not in s.facets for s in parsed.samples)


# ------------------------------------------------------------------ stored and served
@pytest.fixture
def l2_slug(uploader_client, upload_run, settings: Settings, db) -> str:
    slug = upload_run(uploader_client, L2, {})
    assert run_worker(settings, once=True) == 1
    assert db.scalar(select(Run.status).where(Run.slug == slug)) == "ready"
    return slug


def test_factors_are_stored_and_served(l2_slug, uploader_client, db):
    run = db.scalar(select(Run).where(Run.slug == l2_slug))
    assert keys(run.factors) == ["model", "opening"]
    detail = uploader_client.get(f"/api/runs/{l2_slug}").json()
    assert detail["factors"] == run.factors
    assert {s["factors"]["model"] for s in detail["samples"]} == {MODELS["m1"], MODELS["m2"]}
    measures = {m["key"]: m for m in detail["measures"]}
    assert measures["outcome.uses"]["kind"] == "number"
    assert measures["post_judge"]["scorers"] == ["post_judge"]
    assert measures["outcome.uses"]["scorers"] == ["post_judge"]
    assert all("agent_values" not in s for s in detail["samples"])

    page = uploader_client.get(f"/api/runs/{l2_slug}/samples", params={"values": "outcome.uses"}).json()
    assert page["total"] == 12
    for item in page["items"]:
        assert set(item["agent_values"]) >= {"bob", "carol", "dave"}
        assert all(v in (0, 1) for v in item["agent_values"].values())
    unknown = uploader_client.get(f"/api/runs/{l2_slug}/samples", params={"values": "nope"}).json()
    assert all(item["agent_values"] == {} for item in unknown["items"])

    sample = uploader_client.get(f"/api/samples/{detail['samples'][0]['id']}").json()
    assert [f["key"] for f in sample["factor_values"]] == ["model", "opening"]
    assert sample["factor_values"][0]["value_label"] in ("gpt-4.1-mini", "glm-5.2")
    assert sample["factors"] == {f["key"]: f["value"] for f in sample["factor_values"]}


def test_a_plain_run_has_no_factors(uploader_client, upload_run, settings: Settings, mockrun_dir):
    slug = upload_run(uploader_client, mockrun_dir, {})
    assert run_worker(settings, once=True) == 1
    detail = uploader_client.get(f"/api/runs/{slug}").json()
    assert detail["factors"] == []
    # an L0/L1 run's results rows have per-agent values too, so it has measures (Colour by Score)
    assert {"key": "adopted", "kind": "bool", "scorers": []} in detail["measures"]
    assert all(s["factors"] == {} for s in detail["samples"])
    sample = uploader_client.get(f"/api/samples/{detail['samples'][0]['id']}").json()
    assert sample["factor_values"] == []


def test_a_shared_run_serves_its_samples_values(l2_slug, new_client, client):
    boss = new_client("boss", "admin", "default")
    patched = boss.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert patched.status_code == 200
    link = boss.post("/api/share-links", json={"target_type": "run", "target_id": l2_slug})
    token = link.json()["token"]
    page = client.get(f"/api/shared/{token}/runs/{l2_slug}/samples", params={"values": "outcome.uses"})
    assert page.status_code == 200 and page.json()["total"] == 12
    assert "bob" in page.json()["items"][0]["agent_values"]
    assert client.get(f"/api/shared/{token}/runs/other123/samples").status_code == 404
    assert client.get(f"/api/runs/{l2_slug}/samples").status_code in (401, 404)
