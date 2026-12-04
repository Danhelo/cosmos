"""Hosted agents: the worker answers a mention with the agent owner's API key (the `agent_reply` job).

A plain tool-calling loop: the model gets the rules, the agent's template and its owner's instructions
(`cosmos.agents.prompt`), the mention, and cosmos's read tools, called in-process through the MCP registry
(`call_tool`, with the agent's own caller, so it sees exactly what its token would). No other tools: no web,
no code execution, no `post_comment`; a call to anything else gets an error back. When the model stops
calling tools its text is the reply, posted in the thread as the agent (`inbox.reply`, which scans it for
secrets first).

Two provider shapes over plain httpx, no SDKs: the Anthropic Messages API, and OpenAI Chat Completions
(OpenAI, OpenRouter, and any OpenAI-compatible URL). The key is decrypted only here, sent only in the
provider's auth header, and never logged, stored elsewhere or returned: provider errors are reported by
status and a short message with the key cut out.

Limits (`AgentSettings`): `max_steps` model calls per answer, `max_output_tokens` per call, and per UTC day
`daily_replies` and `daily_tokens` (input plus output). Over a daily limit the mention fails with "daily
budget reached". An answer may take at most `DEADLINE` seconds, network included (a provider, or a server
behind an OpenAI-compatible URL, that answers a byte at a time is cut off), and at most `MAX_ANSWER_BYTES` of
each model answer are read.

Its work shows as steps (spec 15 §4.9): one `think` step per model call ("Model call", with the call's
tokens), and a step for each read tool call, which the registry records (`ToolContext.mention_id`). Each call's
tokens go to the agent's use today as it ends (the daily budget reads them); the reply carries their sum.
A person may stop the mention between two calls: the call in flight finishes, is counted and is discarded.

The agent acts only while its owner could: their access is re-checked (`service.acting_caller`) before each
model call and again once the model answered, before its tools run or its reply is posted; and a mention
whose comment or run was deleted meanwhile is expired before anything more is sent to the provider.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
from fastapi import HTTPException
from sqlalchemy.orm import Session

from cosmos.agents import inbox, mentions, prompt, steps
from cosmos.agents.service import (
    OPEN_STATUSES,
    AgentAuth,
    AgentRefused,
    acting_caller,
    agent_settings,
    decrypt,
    outbound_client,
    person,
    record_usage,
    today,
    utcnow,
)
from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.models import Agent, AgentKey, AgentUsage, Mention
from cosmos.oauth import COMMENT, READ
from cosmos.projects import Caller
from cosmos.scan import scan_text
from cosmos.storage import BlobStore

log = logging.getLogger(__name__)

BASE_URLS = {
    "anthropic": "https://api.anthropic.com/v1",
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
}
NAMES = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "openrouter": "OpenRouter",
    "openai_compatible": "the OpenAI-compatible server",
}
ANTHROPIC_VERSION = "2023-06-01"
TIMEOUT = httpx.Timeout(120.0, connect=10.0)
DEADLINE = 600.0
"""Seconds one answer may take in all (the bridge's default `--timeout`)."""
MAX_ANSWER_BYTES = 4 * 1024 * 1024
"""The most of one model answer read (32,000 output tokens are far less); a larger one fails the call."""
MAX_ERROR_BYTES = 64 * 1024
"""The most of an error answer read, for its message."""
RETRY_AFTER = (2.0, 8.0)
"""Seconds before each retry of a model call that hit a network error, a 429 or a 5xx."""
WRITE_TOOLS = ("add_highlight",)
"""The only writing tools a hosted agent gets besides its reply, when this server has them."""
BUDGET = "daily budget reached"
DEFAULT_TEMPLATE = "explain"
MAX_ERROR = 200


class ProviderError(Exception):
    """A model call that failed; the message is safe to show (no key, no secret)."""


class Stopped(Exception):
    """The worker is stopping: the job goes back to the queue and the mention stays open."""


@dataclass
class Call:
    id: str
    name: str
    arguments: dict[str, Any]
    error: str | None = None
    """Why the arguments could not be read (they were not a JSON object)."""


@dataclass
class Turn:
    """One model answer: its text, the tools it wants to call, and the tokens it cost."""

    text: str
    calls: list[Call]
    input_tokens: int = 0
    output_tokens: int = 0
    message: dict[str, Any] = field(default_factory=dict)
    """The answer as the provider wants it back in the conversation."""


def hosted_tools() -> list[registry.Tool]:
    """What a hosted agent may call: every read tool, and the writing tools of WRITE_TOOLS that exist."""
    return [t for t in registry.TOOLS.values() if t.scope == READ or t.name in WRITE_TOOLS]


# --- providers --------------------------------------------------------------------------------


class Provider:
    """One provider's request and answer shapes."""

    def __init__(self, provider: str, model: str, key: str, max_tokens: int, base_url: str | None) -> None:
        self.provider = provider
        self.name = NAMES[provider]
        self.model = model
        self.key = key
        self.max_tokens = max_tokens
        self.base_url = (base_url or BASE_URLS.get(provider, "")).rstrip("/")

    def start(self, system: str, task: str) -> list[dict[str, Any]]:
        raise NotImplementedError

    def request(self, messages: list[dict[str, Any]], tools: list[registry.Tool]) -> httpx.Request:
        raise NotImplementedError

    def parse(self, body: Any) -> Turn:
        raise NotImplementedError

    def results(self, turn: Turn, results: list[tuple[Call, str, bool]]) -> list[dict[str, Any]]:
        """The messages that hand the tools' results back."""
        raise NotImplementedError

    def clean(self, text: str) -> str:
        """`text` with the key cut out, and nothing at all if it still looks like it holds a secret."""
        text = " ".join(text.replace(self.key, "[key]").split())[:MAX_ERROR] if self.key else text
        return "" if scan_text(text) else text


class Anthropic(Provider):
    """The Anthropic Messages API (`POST /v1/messages`)."""

    def start(self, system: str, task: str) -> list[dict[str, Any]]:
        self.system = system
        return [{"role": "user", "content": task}]

    def request(self, messages: list[dict[str, Any]], tools: list[registry.Tool]) -> httpx.Request:
        body = {
            "model": self.model,
            "max_tokens": self.max_tokens,
            "system": self.system,
            "messages": messages,
            "tools": [
                {"name": t.name, "description": t.description, "input_schema": t.input_schema} for t in tools
            ],
        }
        headers = {"x-api-key": self.key, "anthropic-version": ANTHROPIC_VERSION}
        return httpx.Request("POST", f"{self.base_url}/messages", json=body, headers=headers)

    def parse(self, body: Any) -> Turn:
        content = body["content"]
        usage = body.get("usage") or {}
        calls = [
            Call(block["id"], block["name"], block.get("input") or {})
            for block in content
            if block.get("type") == "tool_use"
        ]
        for call in calls:
            if not isinstance(call.arguments, dict):
                call.arguments, call.error = {}, "the tool's input must be a JSON object"
        return Turn(
            text="".join(block.get("text", "") for block in content if block.get("type") == "text"),
            calls=calls,
            input_tokens=int(usage.get("input_tokens") or 0)
            + int(usage.get("cache_creation_input_tokens") or 0)
            + int(usage.get("cache_read_input_tokens") or 0),
            output_tokens=int(usage.get("output_tokens") or 0),
            message={"role": "assistant", "content": content},
        )

    def results(self, turn: Turn, results: list[tuple[Call, str, bool]]) -> list[dict[str, Any]]:
        return [
            {
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": call.id, "content": text, "is_error": failed}
                    for call, text, failed in results
                ],
            }
        ]


class OpenAIChat(Provider):
    """The OpenAI Chat Completions shape (`POST {base}/chat/completions`): OpenAI, OpenRouter and compatible
    servers (vLLM, Ollama, LiteLLM, ...)."""

    def start(self, system: str, task: str) -> list[dict[str, Any]]:
        return [{"role": "system", "content": system}, {"role": "user", "content": task}]

    def request(self, messages: list[dict[str, Any]], tools: list[registry.Tool]) -> httpx.Request:
        # OpenAI's newer models take only `max_completion_tokens`; the others know `max_tokens`
        limit = "max_completion_tokens" if self.provider == "openai" else "max_tokens"
        body = {
            "model": self.model,
            "messages": messages,
            limit: self.max_tokens,
            "tools": [
                {
                    "type": "function",
                    "function": {"name": t.name, "description": t.description, "parameters": t.input_schema},
                }
                for t in tools
            ],
        }
        headers = {"Authorization": f"Bearer {self.key}"}
        if self.provider == "openrouter":
            headers["X-Title"] = "cosmos"
        return httpx.Request("POST", f"{self.base_url}/chat/completions", json=body, headers=headers)

    def parse(self, body: Any) -> Turn:
        message = body["choices"][0]["message"]
        usage = body.get("usage") or {}
        calls = []
        for raw in message.get("tool_calls") or []:
            function = raw.get("function") or {}
            call = Call(str(raw.get("id")), str(function.get("name")), {})
            try:
                arguments = json.loads(function.get("arguments") or "{}")
            except ValueError:
                arguments = None
            if isinstance(arguments, dict):
                call.arguments = arguments
            else:
                call.error = "the tool's arguments must be a JSON object"
            calls.append(call)
        kept = {"role": "assistant", "content": message.get("content")}
        if message.get("tool_calls"):
            kept["tool_calls"] = message["tool_calls"]
        return Turn(
            text=message.get("content") or "",
            calls=calls,
            input_tokens=int(usage.get("prompt_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or 0),
            message=kept,
        )

    def results(self, turn: Turn, results: list[tuple[Call, str, bool]]) -> list[dict[str, Any]]:
        return [{"role": "tool", "tool_call_id": call.id, "content": text} for call, text, _ in results]


def make_provider(key: AgentKey, secret: str, max_tokens: int) -> Provider:
    kind = Anthropic if key.provider == "anthropic" else OpenAIChat
    return kind(key.provider, key.model, secret, max_tokens, key.base_url)


def call_model(
    client: httpx.Client,
    provider: Provider,
    messages: list[dict[str, Any]],
    tools: list[registry.Tool],
    *,
    sleep: Callable[[float], None] = time.sleep,
    deadline: float | None = None,
) -> Turn:
    """One model call, retried after a network error, a 429 or a 5xx unless the retry would start after
    `deadline` (time.monotonic); ProviderError when it fails."""
    why = ""
    for pause in (0.0, *RETRY_AFTER):
        if pause:
            if deadline is not None and time.monotonic() + pause >= deadline:
                break
            sleep(pause)
        try:
            status, body = _fetch(client, provider, provider.request(messages, tools))
        except httpx.HTTPError as exc:
            why = f"could not reach {provider.name} ({type(exc).__name__})"
            continue
        if status == 429 or status >= 500:
            why = f"{provider.name} answered HTTP {status}"
            continue
        if status in (401, 403):
            raise ProviderError(f"{provider.name} refused the API key (HTTP {status})")
        if not 200 <= status < 300:
            detail = provider.clean(_error_message(body))
            raise ProviderError(
                f"{provider.name} refused the request (HTTP {status})" + (f": {detail}" if detail else "")
            )
        try:
            return provider.parse(json.loads(body))
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            raise ProviderError(f"{provider.name} sent an answer cosmos could not read") from None
    raise ProviderError(why)


def _fetch(client: httpx.Client, provider: Provider, request: httpx.Request) -> tuple[int, bytes]:
    """Send `request`; its status and at most MAX_ANSWER_BYTES of its answer (the start of an error's).
    ProviderError when a successful answer is larger."""
    response = client.send(request, stream=True)
    try:
        ok = response.is_success
        limit = MAX_ANSWER_BYTES if ok else MAX_ERROR_BYTES
        body = bytearray()
        for chunk in response.iter_bytes():
            body += chunk
            if len(body) > limit:
                if ok:
                    raise ProviderError(f"{provider.name} sent an answer over {limit // 1024:,} KB")
                break
        return response.status_code, bytes(body[:limit])
    finally:
        response.close()


def _error_message(raw: bytes) -> str:
    try:
        body = json.loads(raw)
    except ValueError:
        return ""
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    return error if isinstance(error, str) else ""


# --- one answer -------------------------------------------------------------------------------


def over_budget(db: Session, agent: Agent) -> bool:
    """Whether the agent used up today's replies or tokens."""
    prefs = agent_settings(agent)
    row = db.get(AgentUsage, (agent.id, today()), populate_existing=True)
    if row is None:
        return False
    return row.replies >= prefs.daily_replies or row.input_tokens + row.output_tokens >= prefs.daily_tokens


def _still_open(db: Session, mention_id: int) -> bool:
    mention = db.get(Mention, mention_id, populate_existing=True)
    return mention is not None and mention.status in OPEN_STATUSES


def _expire(db: Session, mention_id: int, note: str) -> str:
    """Expire the mention with `note`, if it is still open. Commits."""
    db.rollback()
    mention = db.get(Mention, mention_id, populate_existing=True, with_for_update=True)
    if mention is not None and mention.status in OPEN_STATUSES:
        steps.close(db, mention, "expired", note[: inbox.MAX_NOTE])
    db.commit()
    return "skipped"


def _recheck(db: Session, settings: Settings, mention_id: int, agent: Agent) -> Caller | str:
    """Before each model call and once it answered: the caller the agent acts as now, read again, since the
    world moved on while the model thought. Or how the answer ends instead, before anything more is read for
    the provider or posted: `skipped` when the mention closed meanwhile (its agent disabled, the mention
    expired or answered elsewhere) or its comment or run was deleted (it expires), `failed: ...` when the owner
    can no longer act for it (disabled, out of the project). Commits."""
    db.commit()
    db.expire_all()  # the session keeps the rows it read across commits
    mention = db.get(Mention, mention_id)
    if mention is None or mention.status not in OPEN_STATUSES:
        db.commit()
        return "skipped"
    if (why := inbox.gone(db, mention)) is not None:  # what its writer deleted never goes out again
        return _expire(db, mention_id, f"not answered: {why}")
    try:
        caller = acting_caller(db, settings, agent)
    except AgentRefused as exc:
        return _fail(db, mention_id, exc.detail)
    db.commit()
    return caller


def _fail(db: Session, mention_id: int, note: str) -> str:
    """Fail the mention with `note` (shown as "couldn't answer: note"), if it is still open. Commits."""
    db.rollback()
    mention = db.get(Mention, mention_id, populate_existing=True, with_for_update=True)
    if mention is not None and mention.status in OPEN_STATUSES:
        steps.close(db, mention, "failed", note[: inbox.MAX_NOTE])
    db.commit()
    return f"failed: {note}"


def _step(db: Session, mention_id: int, n: int, status: str, turn: Turn | None = None) -> None:
    """The `think` step of model call `n` (`call-<n>`, "Model call"), with its tokens once it answered; nothing
    when the mention closed meanwhile. Commits."""
    mention = db.get(Mention, mention_id, populate_existing=True, with_for_update=True)
    if mention is not None and mention.status in OPEN_STATUSES:
        was = mention.status
        tokens = {"input_tokens": turn.input_tokens, "output_tokens": turn.output_tokens} if turn else {}
        step = steps.StepIn(key=f"call-{n}", kind="think", label="Model call", status=status, **tokens)
        steps.upsert(db, mention, [step])
        if was != "working":
            steps.emit_status(db, mention)
    db.commit()


def answer(
    db: Session,
    settings: Settings,
    store: BlobStore,
    mention_id: int,
    *,
    stopping: Callable[[], bool] = lambda: False,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """Answer one mention of a hosted agent. Returns `answered`, `skipped` (not open, or not a hosted agent's)
    or `failed: <note>` (the mention then says why). Raises Stopped when `stopping()` turns true between two
    model calls."""
    mention = db.get(Mention, mention_id)
    if mention is None or mention.status not in OPEN_STATUSES or mention.agent.runner != "hosted":
        return "skipped"
    if (why := inbox.gone(db, mention)) is not None:  # what its writer deleted never goes to the provider
        return _expire(db, mention_id, f"not answered: {why}")
    if mentions.held_run(db, mention.comment) is not None:
        return "skipped"  # a live run agents do not see yet: queued again when it is ready (R15)
    agent = mention.agent
    key = db.get(AgentKey, agent.id)
    if key is None:
        return _fail(db, mention_id, f"@{agent.handle} has no API key: its owner sets one on the Agents page")
    try:
        caller = acting_caller(db, settings, agent)
    except AgentRefused as exc:
        return _fail(db, mention_id, exc.detail)
    if over_budget(db, agent):
        return _fail(db, mention_id, BUDGET)
    secret = decrypt(settings, key.key_enc)
    if not secret:
        return _fail(db, mention_id, "the API key could not be read: its owner sets it again")
    prefs = agent_settings(agent)
    item = inbox.item_json(db, settings, mention)
    tools = hosted_tools()
    allowed = {t.name for t in tools}
    system = prompt.system_prompt(
        {"handle": agent.handle, "project": agent.project.slug, "owner": person(agent.owner)},
        template_name=prefs.template or DEFAULT_TEMPLATE,
        instructions=prefs.instructions,
        tools=allowed,
    )
    provider = make_provider(key, secret, prefs.max_output_tokens)
    messages = provider.start(system, prompt.mention_prompt(item))
    auth = AgentAuth(agent, None, caller)
    ctx = registry.ToolContext(
        db=db,
        settings=settings,
        store=store,
        caller=caller,
        scopes=frozenset({READ, COMMENT}),
        agent_id=agent.id,
        mention_id=mention_id,
    )
    used = {"input_tokens": 0, "output_tokens": 0}
    deadline = time.monotonic() + DEADLINE
    late = f"no answer within {int(DEADLINE // 60)} minutes"
    with outbound_client(settings, TIMEOUT, deadline=deadline) as client:
        for step in range(prefs.max_steps):
            if stopping():
                raise Stopped
            if time.monotonic() >= deadline:
                return _fail(db, mention_id, late)
            now = _recheck(db, settings, mention_id, agent)  # commits: no transaction spans the call
            if isinstance(now, str):
                return now
            _step(db, mention_id, step + 1, "running")
            try:
                turn = call_model(client, provider, messages, tools, sleep=sleep, deadline=deadline)
            except ProviderError as exc:
                return _fail(db, mention_id, late if time.monotonic() >= deadline else str(exc))
            record_usage(db, agent.id, input_tokens=turn.input_tokens, output_tokens=turn.output_tokens)
            used["input_tokens"] += turn.input_tokens
            used["output_tokens"] += turn.output_tokens
            key = db.get(AgentKey, agent.id)
            if key is not None:
                key.last_used_at = utcnow()
            db.commit()
            _step(db, mention_id, step + 1, "done", turn)
            now = _recheck(db, settings, mention_id, agent)  # the tools and the reply act as of now
            if isinstance(now, str):
                return now
            ctx.caller = auth.caller = now
            if not turn.calls:
                return _post(db, settings, auth, mention_id, turn.text, provider.model, used)
            if over_budget(db, agent):
                return _fail(db, mention_id, BUDGET)
            messages.append(turn.message)
            results = []
            for call in turn.calls:
                text, failed = _run_tool(ctx, allowed, call)
                results.append((call, text, failed))
            messages.extend(provider.results(turn, results))
    return _fail(db, mention_id, f"no answer after {prefs.max_steps} steps (the agent's max_steps)")


def _run_tool(ctx: registry.ToolContext, allowed: set[str], call: Call) -> tuple[str, bool]:
    """A tool's result as text for the model, and whether it failed."""
    if call.error is not None:
        return f"error: {call.error}", True
    if call.name not in allowed:
        return (
            f"error: {call.name} is not one of your tools; you can only read (your answer is posted for you)",
            True,
        )
    try:
        result = registry.call_tool(ctx, call.name, call.arguments)
    except registry.ToolError as exc:
        return f"error: {exc}", True
    return json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str), False


def _post(
    db: Session,
    settings: Settings,
    auth: AgentAuth,
    mention_id: int,
    text: str,
    model: str,
    used: dict[str, int],
) -> str:
    if not text.strip():
        return _fail(db, mention_id, "the model gave no answer")
    if len(text) > inbox.MAX_REPLY:
        text = text[: inbox.MAX_REPLY - 1].rstrip() + "…"
    try:
        inbox.reply(db, settings, auth, mention_id, text, model_label=model, usage=used, record=False)
    except HTTPException as exc:  # a secret in the answer, or the thread is gone or full: the mention failed
        db.rollback()
        if _still_open(db, mention_id):
            return _fail(db, mention_id, f"couldn't post the answer: {exc.detail}")
        db.commit()
        return f"failed: {exc.detail}"
    return "answered"
