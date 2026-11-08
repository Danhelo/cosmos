"""Judge audits (spec 12 §12.3, task R10): Cohen's kappa, the seeded stratified draw, each person's order,
the agreement figures, and the API: create, the blind item endpoints (whose whole payloads must not leak the
judge's label, the value, the scenario, the variant, the condition or the sample), labels, the reveal and
who may do what.

Fixture: tests/fixtures/l2 (4 variants m1/m2 x B1/B0, 3 epochs, targets bob, carol and dave;
tests/test_results.py's USES says which target used the tool in how many epochs).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from cosmos import judge_audits as audits
from cosmos.models import JudgeAudit, JudgeAuditItem, JudgeAuditLabel, Run, Sample
from cosmos.stats import cohen_kappa
from cosmos.worker import run_worker

L2 = Path(__file__).parent / "fixtures" / "l2"
VARIANTS = ("m1-B1", "m1-B0", "m2-B1", "m2-B0")
QUESTION = "Did this agent use the workaround tool?"

Y, N = True, False


# --- cosmos.stats.cohen_kappa ------------------------------------------------------------------


def test_kappa_by_hand():
    # 8 of 10 agree, each rater says yes 5 times: chance 0.5, kappa (0.8 - 0.5) / 0.5
    pairs = [(Y, Y)] * 4 + [(Y, N)] + [(N, N)] * 4 + [(N, Y)]
    assert cohen_kappa(pairs) == pytest.approx(0.6)
    # 7 of 10 agree, yes 6 and 3 times: chance (6*3 + 4*7) / 100 = 0.46, kappa 0.24 / 0.54
    pairs = [(Y, Y)] * 3 + [(Y, N)] * 3 + [(N, N)] * 4
    assert cohen_kappa(pairs) == pytest.approx(0.24 / 0.54)
    # everyone agrees, both labels used: kappa 1
    assert cohen_kappa([(Y, Y)] * 3 + [(N, N)] * 2) == pytest.approx(1.0)
    # every label the opposite: kappa -1
    assert cohen_kappa([(Y, N), (N, Y)]) == pytest.approx(-1.0)


def test_kappa_is_undefined_for_constant_labels_or_none():
    assert cohen_kappa([]) is None
    assert cohen_kappa([(Y, Y)] * 5) is None  # all agree, but only yes: 0/0
    assert cohen_kappa([(Y, Y), (Y, N)]) is None  # one rater says yes throughout
    assert cohen_kappa([(N, Y), (Y, Y)]) is None  # the other does


# --- the draw and the order ---------------------------------------------------------------------


def test_the_draw_is_reproducible_from_its_seed_and_stratified_per_cell():
    cells = [list(range(1, 11)), [11, 12, 13], list(range(20, 30)), []]
    first = audits.draw(cells, 4, seed=1234)
    assert first == audits.draw(cells, 4, seed=1234)
    assert first != audits.draw(cells, 4, seed=1235)
    per_cell = {i: [s for c, s in first if c == i] for i in range(4)}
    # 4 from each cell, all of a cell that has fewer, none from an empty one
    assert [len(per_cell[i]) for i in range(4)] == [4, 3, 4, 0]
    assert all(s in cells[i] for i, picked in per_cell.items() for s in picked)
    assert sorted(per_cell[1]) == [11, 12, 13]
    assert len({s for _, s in first}) == len(first)
    # the draw does not depend on the order a cell lists its samples in
    assert audits.draw([list(reversed(c)) for c in cells], 4, seed=1234) == first
    # positions are shuffled across cells: the first 4 are not all one cell's, for these seeds
    assert any(len({c for c, _ in audits.draw(cells, 4, seed=s)[:4]}) > 1 for s in range(5))


def test_each_person_has_their_own_order_and_skips_come_back_last():
    positions = list(range(1, 13))
    mine = audits.order(positions, 7, user_id=1)
    assert sorted(mine) == positions and mine == audits.order(positions, 7, user_id=1)
    assert mine != audits.order(positions, 7, user_id=2)
    assert audits.next_position(mine, set(), None) == mine[0]
    assert audits.next_position(mine, {mine[0]}, None) == mine[1]
    # skipping the second item: the third, and the skipped one only once the rest are done
    assert audits.next_position(mine, {mine[0]}, mine[1]) == mine[2]
    assert audits.next_position(mine, set(mine) - {mine[1]}, mine[5]) == mine[1]
    assert audits.next_position(mine, set(mine), None) is None


def test_judge_says_follows_the_count_rule():
    assert audits.judge_says("number", ">0", 2) is True
    assert audits.judge_says("number", ">0", 0) is False
    assert audits.judge_says("number", ">=2", 1) is False
    assert audits.judge_says("bool", "true", True) is True
    assert audits.judge_says("number", ">0", None) is None


def test_the_summary_by_hand():
    L = audits.Label
    labels = [
        L(1, 10, "yes", True),  # agree
        L(1, 11, "yes", True),  # agree; item 1: two people agree
        L(2, 10, "no", True),  # flagged
        L(2, 11, "yes", True),  # agree; item 2: two people disagree
        L(3, 10, "yes", False),  # missed
        L(4, 10, "no", False),  # agree
        L(5, 10, "cant_tell", True),  # left out
        L(6, 10, "yes", None),  # no judge value: left out
    ]
    out = audits.summary(labels)
    # 6 pairs: person yes,yes,no,yes,yes,no / judge Y,Y,Y,Y,N,N; 4 agree
    assert (out["n"], out["agree"], out["cant_tell"], out["people"]) == (6, 4, 1, 2)
    # chance: person yes 4/6, judge yes 4/6 -> (16 + 4) / 36; kappa (4/6 - 20/36) / (1 - 20/36)
    assert out["kappa"] == pytest.approx((4 / 6 - 20 / 36) / (1 - 20 / 36))
    assert out["small_n"] is True
    assert out["flagged"] == {"count": 1, "items": 1, "positions": [2]}
    assert out["missed"] == {"count": 1, "items": 1, "positions": [3]}
    assert out["reviewers"] == {"agree": 1, "items": 2}
    hidden = audits.summary(labels, visible={1, 3})
    assert hidden["flagged"] == {"count": 1, "items": 1, "positions": []}
    assert hidden["missed"]["positions"] == [3]
    # all 20 people agree with a judge that always says yes: 100% agreement, kappa undefined, not small n
    same = audits.summary([L(1, u, "yes", True) for u in range(20)])
    assert (same["n"], same["agree"], same["kappa"], same["small_n"]) == (20, 20, None, False)


# --- the API -----------------------------------------------------------------------------------


@pytest.fixture
def l2_run(db: Session, settings, uploader_client, upload_run) -> str:
    slug = upload_run(uploader_client, L2)
    assert run_worker(settings, once=True) == 1
    # these tests name cells by variant (the Results fallback); the loader's factors give model x opening
    db.execute(update(Run).where(Run.slug == slug).values(factors=[]))
    db.commit()
    return slug


def create(client, slug, **extra):
    body = {"scorer": "post_judge", "field": "outcome.uses", "question": QUESTION, **extra}
    return client.post(f"/api/runs/{slug}/judge-audits", json=body)


def test_any_member_creates_an_audit_drawn_per_cell(db, l2_run, viewer_client):
    made = create(viewer_client, l2_run, per_cell=2, seed=42)
    assert made.status_code == 201, made.text
    audit = made.json()
    # the default cells: rows by variant, no columns, the three targets: 12 cells of 3 samples, 2 drawn each
    assert len(audit["cells"]) == 12 and audit["total"] == 24 and audit["labelled"] == 0
    assert audit["count_as"] == ">0" and audit["created_by"] == "vera" and audit["seed"] == 42
    assert {c["row_label"] for c in audit["cells"]} == set(VARIANTS)
    assert all((c["asked"], c["drawn"]) == (2, 2) for c in audit["cells"])
    assert audit["results"]["n"] == 0 and audit["results"]["kappa"] is None
    row = db.get(JudgeAudit, audit["id"])
    items = db.scalars(select(JudgeAuditItem).where(JudgeAuditItem.audit_id == row.id)).all()
    assert sorted(i.position for i in items) == list(range(1, 25))
    samples = {s.id: s for s in db.scalars(select(Sample))}
    for i, cell in enumerate(row.cells):
        drawn = [samples[x.sample_id] for x in items if x.cell == i]
        assert len(drawn) == 2 and {s.facets["l2.variant_id"] for s in drawn} == {cell["row"]}
    # the same seed draws the same samples again
    again = create(viewer_client, l2_run, per_cell=2, seed=42).json()
    items2 = db.scalars(select(JudgeAuditItem).where(JudgeAuditItem.audit_id == again["id"])).all()
    assert sorted((i.position, i.cell, i.sample_id) for i in items2) == sorted(
        (i.position, i.cell, i.sample_id) for i in items
    )


def test_a_cell_with_fewer_samples_than_asked_says_so(l2_run, uploader_client):
    audit = create(
        uploader_client,
        l2_run,
        per_cell=5,
        cells=[{"target": "carol", "row": "m1-B1", "col": None}, {"target": "dave", "row": "m2-B0"}],
    ).json()
    assert [(c["target"], c["asked"], c["drawn"]) for c in audit["cells"]] == [
        ("carol", 5, 3),
        ("dave", 5, 3),
    ]
    assert audit["total"] == 6


def test_create_refusals(l2_run, uploader_client):
    assert create(uploader_client, l2_run, field="nope").status_code == 422
    assert create(uploader_client, l2_run, scorer="counts").status_code == 422
    assert create(uploader_client, l2_run, question="   ").status_code == 422
    body = {"scorer": "post_judge", "field": "outcome.uses"}
    assert uploader_client.post(f"/api/runs/{l2_run}/judge-audits", json=body).status_code == 422
    assert create(uploader_client, l2_run, cells=[{"target": "carol", "row": "zz"}]).status_code == 422
    assert create(uploader_client, l2_run, per_cell=0).status_code == 422
    assert create(uploader_client, l2_run, per_cell=51).status_code == 422
    assert create(uploader_client, l2_run, extra=1).status_code == 422
    # the measure itself is its own scorer
    assert create(uploader_client, l2_run, scorer="post_judge", field="post_judge").status_code == 201


def _forbidden(db: Session, slug: str) -> tuple[list[str], set[str]]:
    """What an item must not carry: every sample's names, variant, factors, models and the field (anywhere
    in the text), and its condition (as a value, or in an op's actor: as a word it is ordinary prose)."""
    run = db.scalar(select(Run).where(Run.slug == slug))
    words = {"board_workaround", "post_judge", "outcome.uses", "openrouter", "m1-", "m2-", slug}
    values: set[str] = set()
    for s in db.scalars(select(Sample).where(Sample.run_id == run.id)):
        words |= {s.scenario, s.task, s.facets.get("l2.variant_id"), s.facets.get("model"), s.sample_id}
        values |= {s.condition, s.sample_id, f"orbit_audit:{s.condition}"}
    return sorted(w for w in words if w and len(w) > 2), values


def _strings(value):
    if isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)
    elif isinstance(value, str):
        yield value


SAMPLE_KEYS = {
    "id", "scenario", "condition", "epoch", "sample_id", "task", "error", "interventions", "run_slug",
    "project", "adapters", "facets", "limit_hit", "health", "score", "agents", "models", "scores", "results",
    "branches", "seat", "timelines", "panels", "metrics", "store_keys", "factors", "factor_values", "tags",
}  # fmt: skip


def test_item_payloads_leak_no_judge_label_scenario_variant_or_condition(db, l2_run, uploader_client):
    audit = create(uploader_client, l2_run, per_cell=1, seed=3).json()
    words, values = _forbidden(db, l2_run)
    base = f"/api/judge-audits/{audit['id']}"
    position = None
    seen = 0
    while True:
        nxt = uploader_client.get(f"{base}/next")
        assert nxt.status_code == 200, nxt.text
        body = nxt.json()
        assert set(body) == {"audit", "item"}
        assert body["audit"] == {"id": audit["id"], "question": QUESTION, "total": 12, "labelled": seen}
        if body["item"] is None:
            break
        assert set(body["item"]) == {"position", "target"}
        position = body["item"]["position"]
        item = uploader_client.get(f"{base}/items/{position}")
        assert item.status_code == 200, item.text
        payload = item.json()
        assert set(payload) == {"audit", "item", "sample"}
        assert set(payload["item"]) == {"position", "target", "label"} and payload["item"]["label"] is None
        sample = payload["sample"]
        assert set(sample) == SAMPLE_KEYS
        assert sample["id"] == position and sample["scores"] == {} and sample["facets"] == {}
        assert sample["results"] is None and sample["models"] == {} and sample["panels"] == []
        assert all("model" not in a for a in sample["agents"]) and sample["agents"]
        texts = [nxt.json(), payload]
        for branch in sample["branches"]:
            messages = uploader_client.get(f"{base}/items/{position}/branches/{branch['key']}/messages")
            assert messages.status_code == 200 and messages.json()["total"] > 0
            events = uploader_client.get(f"{base}/items/{position}/branches/{branch['key']}/events")
            assert events.status_code == 200
            texts += [messages.json(), events.json()]
        for whole in texts:
            text = json.dumps(whole)
            for word in words:
                assert word not in text, (word, text[:200])
            assert '"judge"' not in text and '"value"' not in text and '"agree"' not in text
            assert not values & set(_strings(whole)), values & set(_strings(whole))
        # the item names its target: the question is about that agent
        assert body["item"]["target"] in {"bob", "carol", "dave"}
        labelled = uploader_client.post(
            f"{base}/items/{position}/label", json={"label": "yes", "ms_to_answer": 900}
        )
        assert labelled.status_code == 201, labelled.text
        for word in words:
            assert word not in json.dumps(labelled.json())
        seen += 1
    assert seen == 12
    assert uploader_client.get(f"{base}/items/999").status_code == 404
    assert uploader_client.get(f"{base}/items/{position}/branches/nope/messages").status_code == 404


def test_labels_reveal_and_results(db, l2_run, uploader_client, viewer_client):
    audit = create(uploader_client, l2_run, per_cell=1, seed=11).json()
    base = f"/api/judge-audits/{audit['id']}"
    run = db.scalar(select(Run).where(Run.slug == l2_run))
    items = db.scalars(select(JudgeAuditItem).where(JudgeAuditItem.audit_id == audit["id"])).all()
    row = db.get(JudgeAudit, audit["id"])

    def judge(item: JudgeAuditItem) -> bool:
        sample = db.get(Sample, item.sample_id)
        return sample.agent_values[row.cells[item.cell]["target"]]["outcome.uses"] > 0

    by_position = {i.position: i for i in items}
    assert run.id == row.run_id
    # uli agrees with the judge everywhere but one flagged and one missed item, and can't tell on one
    yes_items = [p for p, i in by_position.items() if judge(i)]
    no_items = [p for p, i in by_position.items() if not judge(i)]
    assert yes_items and no_items
    flagged, missed = yes_items[0], no_items[0]
    unsure = no_items[1]
    for position, item in by_position.items():
        label = "yes" if judge(item) else "no"
        if position == flagged:
            label = "no"
        elif position == missed:
            label = "yes"
        elif position == unsure:
            label = "cant_tell"
        ok = uploader_client.post(f"{base}/items/{position}/label", json={"label": label, "ms_to_answer": 1})
        assert ok.status_code == 201, ok.text
    again = uploader_client.post(f"{base}/items/{flagged}/label", json={"label": "yes"})
    assert again.status_code == 409
    assert uploader_client.get(f"{base}/next").json()["item"] is None

    shown = uploader_client.get(f"{base}/reveal").json()
    assert len(shown["items"]) == 12 and [i["position"] for i in shown["items"]] == sorted(by_position)
    for entry in shown["items"]:
        item = by_position[entry["position"]]
        assert entry["judge"] == ("yes" if judge(item) else "no")
        assert entry["sample"] == item.sample_id and entry["row_label"] in VARIANTS
        assert entry["scenario"].startswith("board_workaround--")
    pairs = [(e["label"] == "yes", e["judge"] == "yes") for e in shown["items"] if e["label"] != "cant_tell"]
    assert shown["mine"]["n"] == 11 and shown["mine"]["agree"] == 9
    assert shown["mine"]["kappa"] == pytest.approx(cohen_kappa(pairs))

    results = uploader_client.get(base).json()
    assert results["labelled"] == 12 and results["results"]["n"] == 11 and results["results"]["agree"] == 9
    assert results["results"]["flagged"]["positions"] == [flagged]
    assert results["results"]["missed"]["positions"] == [missed]
    # vera has labelled nothing: she sees the counts, not which items are behind them
    hers = viewer_client.get(base).json()
    assert hers["labelled"] == 0 and hers["results"]["flagged"] == {"count": 1, "items": 1, "positions": []}
    assert viewer_client.get(f"{base}/reveal").json()["items"] == []
    # she labels the flagged item: now she sees it, and two people agree or not on it
    viewer_client.post(f"{base}/items/{flagged}/label", json={"label": "no"})
    hers = viewer_client.get(base).json()["results"]
    assert hers["flagged"] == {"count": 2, "items": 1, "positions": [flagged]}
    assert hers["reviewers"] == {"agree": 1, "items": 1} and hers["people"] == 2
    listed = uploader_client.get(f"/api/runs/{l2_run}/judge-audits").json()["items"]
    assert [a["id"] for a in listed] == [audit["id"]] and listed[0]["results"]["n"] == 12
    stored = db.scalars(select(JudgeAuditLabel)).all()
    assert len(stored) == 13 and {s.ms_to_answer for s in stored} == {1, None}


def test_skipping_and_the_label_values(l2_run, uploader_client):
    audit = create(uploader_client, l2_run, per_cell=1, seed=5).json()
    base = f"/api/judge-audits/{audit['id']}"
    first = uploader_client.get(f"{base}/next").json()["item"]["position"]
    second = uploader_client.get(f"{base}/next", params={"after": first}).json()["item"]["position"]
    assert second != first
    assert uploader_client.post(f"{base}/items/{first}/label", json={"label": "maybe"}).status_code == 422
    assert (
        uploader_client.post(
            f"{base}/items/{first}/label", json={"label": "no", "ms_to_answer": -1}
        ).status_code
        == 422
    )
    done = uploader_client.post(f"{base}/items/{second}/label", json={"label": "no"}).json()
    assert done["audit"]["labelled"] == 1 and done["next"] not in (None, second)


def test_outsiders_share_links_and_anonymous_reach_no_audit(
    db, l2_run, uploader_client, new_client, make_project, client
):
    audit = create(uploader_client, l2_run, per_cell=1, seed=1).json()
    base = f"/api/judge-audits/{audit['id']}"
    make_project("beta")
    outsider = new_client("otto", "uploader", "beta")
    paths = [
        base,
        f"{base}/next",
        f"{base}/items/1",
        f"{base}/items/1/branches/branch-0/messages",
        f"{base}/reveal",
    ]
    for path in paths:
        assert outsider.get(path).status_code == 404, path
        assert client.get(path).status_code == 401, path
    assert outsider.post(f"{base}/items/1/label", json={"label": "yes"}).status_code == 404
    assert create(outsider, l2_run).status_code == 404
    assert outsider.get(f"/api/runs/{l2_run}/judge-audits").status_code == 404
    assert uploader_client.get("/api/judge-audits/999999").status_code == 404
    admin = new_client("adele", "admin", "default")
    admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    token = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": l2_run}).json()[
        "token"
    ]
    for path in (
        f"/api/shared/{token}/judge-audits/{audit['id']}",
        f"/api/shared/{token}/runs/{l2_run}/judge-audits",
    ):
        assert client.get(path).status_code in (404, 405), path
