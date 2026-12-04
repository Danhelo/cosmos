"""The wire form of a live event (docs/specs/21-live-runs.md §2, "Messages once"): what the sender (the
Inspect plugin) packs and the server's provisional parse unpacks. Standard library only: both sides import it.

An Inspect model event repeats its whole conversation in `input` and its tool definitions in `tools`, so a
long sample would send the same messages hundreds of times. On the wire each of those values travels once per
sample: its first occurrence as it is, every later one as `{"$ref": "<digest>"}`, where the digest names the
value's own JSON (`digest`). The receiver needs no table from the sender: it computes the digest of every whole
value it reads at those places and looks a reference up there. So the two sides must read the events of one
sample in the same order, which is `seq` order.

Where references may stand, and what feeds the table:

- each item of a model event's `input` (a chat message) and `tools` (a tool definition);
- each `output.choices[].message` of a model event feeds the table (the next call's input holds it again)
  and is never itself replaced.

A model event's `call` (the provider's raw request and answer, which repeats the conversation once more) is
not sent: `pack` takes it out, and the finished log has it.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

REF = "$ref"
PACKED_LISTS = ("input", "tools")
"""The keys of a model event whose list items travel once."""


class Unresolved(ValueError):
    """An event refers to a value its sample's stream never held (an event before it is missing)."""


def digest(value: Any) -> str:
    """The name of a JSON value on the wire: 32 hex characters of the SHA-256 of its JSON with sorted keys
    and no spaces. The same on both sides for any value that went through `json` unchanged."""
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()[:32]


def is_ref(value: Any) -> bool:
    return isinstance(value, dict) and len(value) == 1 and isinstance(value.get(REF), str)


def _is_model(event: Any) -> bool:
    return isinstance(event, dict) and event.get("event") == "model"


def _output_messages(event: dict[str, Any]) -> list[Any]:
    output = event.get("output")
    choices = output.get("choices") if isinstance(output, dict) else None
    if not isinstance(choices, list):
        return []
    return [c["message"] for c in choices if isinstance(c, dict) and isinstance(c.get("message"), dict)]


def pack(event: dict[str, Any], sent: set[str]) -> dict[str, Any]:
    """`event` (an Inspect event as JSON) as it goes on the wire. `sent` is the sample's set of digests sent
    so far and is added to; `event` itself is not changed. Events of other kinds come back as they are."""
    if not _is_model(event):
        return event
    packed = {key: value for key, value in event.items() if key != "call"}
    for key in PACKED_LISTS:
        items = event.get(key)
        if not isinstance(items, list):
            continue
        out = []
        for item in items:
            # a value shaped like a reference cannot travel as itself, and never comes from Inspect
            if not isinstance(item, dict) or is_ref(item):
                out.append(item)
                continue
            name = digest(item)
            out.append({REF: name} if name in sent else item)
            sent.add(name)
        packed[key] = out
    for message in _output_messages(event):
        sent.add(digest(message))
    return packed


def unpack(event: dict[str, Any], table: dict[str, Any]) -> dict[str, Any]:
    """The event `pack` was given (but for `call`), from its wire form. `table` is the sample's digest ->
    value map and is added to; the wire event is not changed. Raises `Unresolved` for a reference the table
    does not hold, in which case the table is left as it was."""
    if not _is_model(event):
        return event
    found: dict[str, Any] = {}
    unpacked = dict(event)
    for key in PACKED_LISTS:
        items = event.get(key)
        if not isinstance(items, list):
            continue
        out = []
        for item in items:
            if is_ref(item):
                name = item[REF]
                if name in table:
                    out.append(table[name])
                elif name in found:
                    out.append(found[name])
                else:
                    raise Unresolved(f"{key}: no value {name} earlier in this sample's stream")
            else:
                if isinstance(item, dict):
                    found[digest(item)] = item
                out.append(item)
        unpacked[key] = out
    for message in _output_messages(event):
        found[digest(message)] = message
    table.update(found)
    return unpacked
