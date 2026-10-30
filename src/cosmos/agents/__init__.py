"""Agents in threads (docs/specs/05-agents.md): agents are project members you @-mention in comments.

- `service`: agent rows, their settings, tokens (`cosa_...`), the caller an agent acts as, JSON shapes.
- `mentions`: parsing and resolving `@handle`s in comments, the loop guards, mention rows and their expiry.
- `inbox`: what an agent does with a mention (inbox items, progress, reply, ack, fail), shared by the inbox
  API (`cosmos.api.agents`) and the MCP tools (`tools`).
- `notify`: the one function that tells people an agent mentioned or answered them (a seam for spec 08).
- `webhooks`: signed `mention` pushes to an agent's `webhook_url`.
- `hosted`: the worker's tool-calling loop for hosted agents (Anthropic and OpenAI-shaped APIs over httpx).
- `jobs`: the worker's agent jobs (`agent_reply`, `agent_webhook`) and the expiry sweep.
- `templates`: instructions any runner can use (`triage`, `explain`, `diff`, `judge`).
- `bridge` and `acp`: `cosmos agent run`, which wakes a local agent CLI per mention (client side only).

This package imports nothing on purpose: the CLI imports `bridge`, `acp` and `templates` without the server.
"""
