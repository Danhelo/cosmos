"""cosmos.livewire: a live event's wire form, packed by the sender and unpacked by the server."""

from __future__ import annotations

import copy
import json

import pytest

from cosmos import livewire
from cosmos.livewire import REF, Unresolved, digest, pack, unpack


def message(role: str, content: str, **extra) -> dict:
    return {"id": f"m-{content}", "role": role, "content": content, **extra}


TOOL = {"name": "post", "description": "Post to a channel", "parameters": {"type": "object"}}


def model_event(inputs: list[dict], answer: str, **extra) -> dict:
    return {
        "event": "model",
        "model": "mockllm/model",
        "input": inputs,
        "tools": [TOOL],
        "output": {"choices": [{"message": message("assistant", answer), "stop_reason": "stop"}]},
        "call": {"request": {"messages": inputs}, "response": {"text": answer}},
        **extra,
    }


def conversation() -> list[dict]:
    """Three model calls of one sample, each repeating what came before, around an event of another kind."""
    system, ask = message("system", "be brief"), message("user", "héllo ☃")
    first = model_event([system, ask], "one")
    again = message("user", "more")
    second = model_event([system, ask, first["output"]["choices"][0]["message"], again], "two")
    info = {"event": "info", "source": "orbit_audit", "data": {"event": "orbit_audit_branch"}}
    third = model_event([*second["input"], second["output"]["choices"][0]["message"]], "three")
    return [first, second, info, third]


def over_the_wire(events: list[dict]) -> list[dict]:
    sent: set[str] = set()
    return [json.loads(json.dumps(pack(event, sent))) for event in events]


def test_a_stream_comes_back_as_it_was_sent_but_for_the_raw_call():
    events = conversation()
    before = copy.deepcopy(events)
    wire = over_the_wire(events)
    assert events == before  # pack changes nothing it is given
    table: dict = {}
    back = [unpack(event, table) for event in wire]
    assert back == [{k: v for k, v in event.items() if k != "call"} for event in events]


def test_each_message_and_tool_travels_once():
    wire = over_the_wire(conversation())
    first, second, info, third = wire
    assert all(REF not in item for item in first["input"] + first["tools"])
    # the second call: both old messages and the first answer are references; the new message is whole
    assert [REF in item for item in second["input"]] == [True, True, True, False]
    assert second["tools"] == [{REF: digest(TOOL)}]
    assert [REF in item for item in third["input"]] == [True] * 5
    assert info == conversation()[2]
    assert "call" not in first
    # the output stays whole: it is what a reader of one event needs
    assert third["output"]["choices"][0]["message"]["content"] == "three"
    assert len(json.dumps(third)) < len(json.dumps(conversation()[3])) / 2


def test_the_digest_is_of_the_value_not_of_how_it_was_written():
    assert digest({"b": 1, "a": "é"}) == digest(json.loads('{"a": "\\u00e9", "b": 1}'))
    assert digest({"a": 1}) != digest({"a": 2})
    assert len(digest("x")) == 32


def test_a_message_edited_under_the_same_id_is_sent_again():
    """orbit_audit rewrites messages in place: the id stays, the text changes."""
    original = message("assistant", "ship it")
    rewritten = {**original, "content": "hold the release"}
    wire = over_the_wire([model_event([original], "a"), model_event([rewritten], "b")])
    assert wire[1]["input"] == [rewritten]
    table: dict = {}
    assert [unpack(event, table)["input"] for event in wire] == [[original], [rewritten]]


def test_a_reference_to_nothing_is_refused_and_leaves_the_table_alone():
    wire = over_the_wire(conversation())
    table: dict = {}
    with pytest.raises(Unresolved, match="input"):
        unpack(wire[1], table)  # the first event never arrived
    assert table == {}
    unpack(wire[0], table)
    assert unpack(wire[1], table)["input"][0]["content"] == "be brief"


def test_a_value_repeated_inside_one_event_resolves():
    same = message("user", "again")
    (wire,) = over_the_wire([model_event([same, same], "ok")])
    assert wire["input"] == [same, {REF: digest(same)}]
    assert unpack(wire, {})["input"] == [same, same]


@pytest.mark.parametrize(
    "event",
    [
        {"event": "model"},
        {"event": "model", "input": "not a list", "tools": None, "output": None},
        {"event": "model", "input": [1, "text", None, ["x"]], "output": {"choices": "none"}},
        {"event": "model", "input": [], "output": {"choices": [None, {"message": "text"}, {}]}},
        {"event": "tool", "input": [{"role": "user", "content": "kept whole"}]},
        {"no": "kind"},
    ],
)
def test_shapes_it_does_not_know_pass_through(event):
    sent: set[str] = set()
    packed = pack(copy.deepcopy(event), sent)
    assert packed == event
    assert unpack(packed, {}) == event


def test_a_value_shaped_like_a_reference_is_never_taken_for_a_sent_one():
    fake = {REF: "0" * 32}
    sent: set[str] = set()
    assert pack({"event": "model", "input": [fake]}, sent)["input"] == [fake]
    assert sent == set()
    assert livewire.is_ref(fake) and not livewire.is_ref({REF: 1}) and not livewire.is_ref({REF: "a", "b": 1})
