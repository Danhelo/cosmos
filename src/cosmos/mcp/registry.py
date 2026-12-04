"""The tool registry: what a tool is, how it is called, and how its result is kept small.

A tool is a plain function `fn(ctx, **arguments) -> dict` registered with `@tool(...)`. `call_tool(ctx, name,
arguments)` checks the scope, validates the arguments against the tool's input schema, runs it and returns a
JSON-safe result under `MAX_RESULT_CHARS`. `/mcp` (`cosmos.mcp.server`) serves the registry over MCP; spec
05's hosted agents call `call_tool` in-process with their own `ToolContext`, and later specs register more
tools the same way (`add_highlight`, `inbox`, ...).

An agent's calls on behalf of one of its mentions (`ctx.mention_id`: the hosted runner sets it, `/mcp` sets it
from `X-Cosmos-Mention` or the agent's only open mention) are recorded as steps of that mention
(`cosmos.agents.steps.record`, spec 15 §4.8): the tool's title and a target derived from the call, never its
arguments or result. The agents' own tools (`inbox`, `reply`, ...) are not recorded.

Tools see data only through `ctx.caller` (a `cosmos.projects.Caller`) and the HTTP API's own lookups, so a
row in a project the caller cannot open is "not found" here exactly as it is a 404 there.
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlencode

import jsonschema
from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.oauth import COMMENT, READ
from cosmos.projects import Caller
from cosmos.storage import BlobStore

MAX_RESULT_CHARS = 25_000
"""Every result's JSON stays under this many characters (lists get shorter pages, long text is cut)."""
SHRINK_STEPS = ((4000, 100), (2000, 50), (1000, 30), (500, 20), (200, 10), (80, 5))
"""(longest string, longest list) tried in turn when a result is still too big."""
MAX_INT = 2**31 - 1
"""The largest id, seq, PR number or offset a tool takes (a Postgres `integer`), in arguments and cursors:
bigger numbers are refused before they reach a query."""


class ToolError(Exception):
    """A tool call that cannot be answered; the message is shown to the agent."""


@dataclass
class ToolContext:
    """Who is calling a tool, and with what: the request's database session, settings and blob store."""

    db: Session
    settings: Settings
    store: BlobStore
    caller: Caller
    scopes: frozenset[str] = frozenset({READ})
    via: str | None = None
    """The app calling for the user, shown on its comments ("via Codex")."""
    grant_id: int | None = None
    """The OAuth grant behind the call (its comments are rate-limited per grant)."""
    api_token_id: int | None = None
    """The API token behind the call, when not a grant (its comments are rate-limited per token)."""
    agent_id: int | None = None
    """The agent behind the call (docs/specs/05-agents.md): its comments are the agent's, not the user's."""
    mention_id: int | None = None
    """The agent's open mention the call is for: recorded as a step of it (spec 15 §4.8)."""


@dataclass
class Paged:
    """A paged result: `body[key]` is the page's list (`items`, or `rows` of a diff, `grid` of a run);
    `next_cursor(kept)` is the cursor after its first `kept` entries (None when nothing follows), so
    `call_tool` can cut a page that is too big and still continue."""

    body: dict[str, Any]
    next_cursor: Callable[[int], str | None]
    key: str = "items"


@dataclass(frozen=True)
class Tool:
    name: str
    title: str
    description: str
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    fn: Callable[..., dict[str, Any] | Paged]
    scope: str = READ
    read_only: bool = True
    destructive: bool = False
    idempotent: bool = True
    validator: Any = field(default=None, compare=False, repr=False)

    @property
    def annotations(self) -> dict[str, Any]:
        """MCP tool annotations: read tools are read-only (clients then skip the confirmation prompt)."""
        return {
            "title": self.title,
            "readOnlyHint": self.read_only,
            "destructiveHint": self.destructive,
            "idempotentHint": self.idempotent,
            "openWorldHint": False,
        }


TOOLS: dict[str, Tool] = {}
AGENT = "cosmos:agent"
"""The scope of an agent token's own tools (`inbox`, `reply`, ...); OAuth never grants it."""


def tool(
    name: str,
    *,
    title: str,
    description: str,
    params: dict[str, dict[str, Any]] | None = None,
    required: tuple[str, ...] = (),
    output: dict[str, Any],
    scope: str = READ,
    read_only: bool = True,
    destructive: bool = False,
    idempotent: bool = True,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Register `fn(ctx, **arguments)` as the tool `name`. `params` are the JSON schemas of its arguments."""
    input_schema = {
        "type": "object",
        "properties": params or {},
        "required": list(required),
        "additionalProperties": False,
    }
    output_schema = {**output, "properties": {**output.get("properties", {}), "truncated": BOOL}}

    def register(fn: Callable[..., Any]) -> Callable[..., Any]:
        TOOLS[name] = Tool(
            name=name,
            title=title,
            description=description,
            input_schema=input_schema,
            output_schema=output_schema,
            fn=fn,
            scope=scope,
            read_only=read_only,
            destructive=destructive,
            idempotent=idempotent,
            validator=jsonschema.Draft202012Validator(input_schema),
        )
        return fn

    return register


def available(scopes: frozenset[str] | set[str]) -> list[Tool]:
    """The tools a caller with these scopes may call (`cosmos:comment` adds the writing ones)."""
    return [t for t in TOOLS.values() if t.scope in scopes]


def call_tool(ctx: ToolContext, name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
    """Run a tool for `ctx`; raises ToolError with a message for the agent. With `ctx.mention_id`, the call
    (failed or not) is recorded as a step of that mention."""
    found = TOOLS.get(name)
    if found is None:
        raise ToolError(f"unknown tool {name!r}")
    if ctx.mention_id is None or found.scope == AGENT:
        return _call(ctx, found, arguments)
    from cosmos.agents import steps  # cosmos.agents imports this package's tools

    started = datetime.now(UTC)
    try:
        result = _call(ctx, found, arguments)
    except ToolError:
        ctx.db.rollback()
        steps.record(
            ctx.db, ctx.settings, ctx.mention_id, found, arguments or {}, None, started, datetime.now(UTC)
        )
        raise
    steps.record(
        ctx.db, ctx.settings, ctx.mention_id, found, arguments or {}, result, started, datetime.now(UTC)
    )
    return result


def _call(ctx: ToolContext, found: Tool, arguments: dict[str, Any] | None) -> dict[str, Any]:
    name = found.name
    if found.scope == AGENT and AGENT not in ctx.scopes:
        raise ToolError(
            f"{name} is for agents: connect with an agent token (cosa_...) from the project's Agents page"
        )
    if found.scope not in ctx.scopes:
        raise ToolError(
            f"{name} needs the {found.scope} scope, which this connection was not given; "
            f"reconnect the app and allow {SCOPE_LABELS.get(found.scope, found.scope)}"
        )
    arguments = arguments or {}
    errors = sorted(found.validator.iter_errors(arguments), key=lambda e: list(e.path))
    if errors:
        where = ".".join(str(p) for p in errors[0].path)
        raise ToolError(f"invalid arguments: {where + ': ' if where else ''}{errors[0].message}")
    if _holds_nul(arguments):  # a Postgres text or jsonb value cannot hold one: the comment tools' 400
        raise ToolError(_http_message(HTTPException(400, "holds a NUL character")))
    try:
        result = found.fn(ctx, **arguments)
    except HTTPException as exc:
        ctx.db.rollback()
        raise ToolError(_http_message(exc)) from exc
    if isinstance(result, Paged):
        return fit(jsonable_encoder(result.body), result.next_cursor, result.key)
    return fit(jsonable_encoder(result))


SCOPE_LABELS = {COMMENT: "commenting"}


def _holds_nul(value: Any) -> bool:
    """Whether a NUL is in any key or string of a tool's arguments."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, dict):
        return any(_holds_nul(k) or _holds_nul(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_holds_nul(v) for v in value)
    return False


def _http_message(exc: HTTPException) -> str:
    detail = exc.detail if isinstance(exc.detail, str) else json.dumps(exc.detail)
    if exc.status_code == 404:
        if "not found" in detail and not detail.startswith("project"):
            return f"{detail} (or you cannot open its project)"
        return detail
    return f"{detail} (HTTP {exc.status_code})"


# --- size -----------------------------------------------------------------------------------


def size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def shrink(value: Any, max_chars: int, max_items: int) -> Any:
    """`value` with every string cut to `max_chars` and every list to `max_items` (types kept)."""
    if isinstance(value, str):
        return value if len(value) <= max_chars else value[:max_chars] + "…"
    if isinstance(value, list):
        return [shrink(v, max_chars, max_items) for v in value[:max_items]]
    if isinstance(value, dict):
        return {k: shrink(v, max_chars, max_items) for k, v in value.items()}
    return value


def fit(
    result: dict[str, Any], next_cursor: Callable[[int], str | None] | None = None, key: str = "items"
) -> dict[str, Any]:
    """Keep `result` under MAX_RESULT_CHARS: a paged result first keeps fewer entries of its list `key` (its
    `next_cursor` then continues after the last one kept), then long strings and lists are cut and
    `truncated` is set."""
    if next_cursor is not None:
        items = result.get(key, [])
        kept = len(items)
        if size({**result, "next_cursor": next_cursor(kept)}) > MAX_RESULT_CHARS and kept > 1:
            low, high = 1, kept
            while low < high:
                middle = (low + high + 1) // 2
                # measured with its cursor, which is part of the result: without it a page that only just
                # fits would be cut again below, and the entries cut would fall between two pages
                if (
                    size({**result, key: items[:middle], "next_cursor": next_cursor(middle)})
                    <= MAX_RESULT_CHARS
                ):
                    low = middle
                else:
                    high = middle - 1
            kept = low
        result = {**result, key: items[:kept], "next_cursor": next_cursor(kept)}
    if size(result) <= MAX_RESULT_CHARS:
        return result
    for max_chars, max_items in SHRINK_STEPS:
        smaller = {**shrink(result, max_chars, max_items), "truncated": True}
        if next_cursor is not None:
            smaller["next_cursor"] = result["next_cursor"]
        if size(smaller) <= MAX_RESULT_CHARS:
            return smaller
    return (
        {"truncated": True, key: [], "next_cursor": result.get("next_cursor")}
        if next_cursor
        else {"truncated": True}
    )


def cut_text(text: str | None, limit: int) -> tuple[str, bool]:
    """(text cut to `limit` characters, whether it was cut)."""
    text = text or ""
    return (text, False) if len(text) <= limit else (text[:limit], True)


# --- cursors --------------------------------------------------------------------------------


def encode_cursor(tool_name: str, **state: int) -> str:
    raw = json.dumps({"t": tool_name, **state}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(tool_name: str, cursor: str | None) -> dict[str, int]:
    """The state a cursor from `tool_name` carries ({} for none); ToolError for a damaged, forged or foreign
    one. Cursors are not signed, so every value is checked to be an offset or seq (0 to `MAX_INT`)."""
    if not cursor:
        return {}
    try:
        state = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (ValueError, binascii.Error) as exc:
        raise ToolError("invalid cursor: pass the next_cursor of the previous page unchanged") from exc
    if not isinstance(state, dict) or state.pop("t", None) != tool_name:
        raise ToolError(f"invalid cursor: it does not come from {tool_name}")
    for value in state.values():
        if type(value) is not int or not 0 <= value <= MAX_INT:
            raise ToolError("invalid cursor: pass the next_cursor of the previous page unchanged")
    return state


def offset_cursor(tool_name: str, offset: int, total: int) -> Callable[[int], str | None]:
    """`Paged.next_cursor` for an offset-paged list of `total` items starting at `offset`."""
    return lambda kept: encode_cursor(tool_name, o=offset + kept) if offset + kept < total else None


# --- links ----------------------------------------------------------------------------------


def run_url(settings: Settings, slug: str) -> str:
    return settings.run_url(slug)


def sample_url(settings: Settings, sample_id: int, **query: str | None) -> str:
    params = {key: value for key, value in query.items() if value is not None}
    return f"{settings.public_url}/samples/{sample_id}" + (f"?{urlencode(params)}" if params else "")


def message_url(
    settings: Settings,
    sample_id: int,
    branch: str,
    seq: int,
    kind: str | None = None,
    agent: str | None = None,
    *,
    seq_to: int | None = None,
) -> str:
    """Like the web app's `messageHref`: the transcript (or an agent's conversation) at message `seq`; with
    `seq_to`, like `rangeHref`: messages `seq` to `seq_to` (`#msg-<from>-<to>`)."""
    base = sample_url(settings, sample_id, branch=branch, kind=kind, agent=agent if kind == "agent" else None)
    moment = f"{seq}-{seq_to}" if seq_to is not None and seq_to != seq else f"{seq}"
    return f"{base}#msg-{moment}"


def moment_url(settings: Settings, sample_id: int, branch: str, revision: int | None, replayed: bool) -> str:
    """Like the web app's `momentHref`: the transcript where an intervention or auditor turn happened."""
    return sample_url(
        settings,
        sample_id,
        branch=branch,
        rev=str(revision) if revision is not None else None,
        replayed="1" if replayed else None,
    )


# --- JSON schema helpers --------------------------------------------------------------------

STR: dict[str, Any] = {"type": "string"}
INT: dict[str, Any] = {"type": "integer"}
NUMBER: dict[str, Any] = {"type": "integer", "minimum": 0, "maximum": MAX_INT}
"""An id, seq, PR number or offset argument."""
NUM: dict[str, Any] = {"type": "number"}
BOOL: dict[str, Any] = {"type": "boolean"}
ANY: dict[str, Any] = {}
URL: dict[str, Any] = {"type": "string", "description": "The cosmos page to cite."}
CURSOR_OUT: dict[str, Any] = {
    "type": ["string", "null"],
    "description": "Pass as `cursor` to get the next page; null on the last page.",
}


def nullable(schema: dict[str, Any]) -> dict[str, Any]:
    kind = schema.get("type")
    if kind is None:
        return schema
    kinds = kind if isinstance(kind, list) else [kind]
    return {**schema, "type": [*kinds, "null"]}


def obj(*required: str, **properties: dict[str, Any]) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": list(required)}


def arr(items: dict[str, Any]) -> dict[str, Any]:
    return {"type": "array", "items": items}


def param(schema: dict[str, Any], description: str, **extra: Any) -> dict[str, Any]:
    return {**schema, "description": description, **extra}
