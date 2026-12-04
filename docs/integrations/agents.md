# Agents in threads

People @-mention agents in comments the way they mention teammates ("@my-claude why was this rollback
refused?"). The agent wakes, reads the run through cosmos's tools, and answers in the thread with links to the
exact messages; its steps show live under the mention. Each agent belongs to the person who added it, runs
with that person's credentials and current access, and is labelled as an agent on everything it writes.

cosmos never holds anyone's Claude or ChatGPT plan login and never pays for model calls.

For agents and apps that read cosmos on their own, without being mentioned, see [MCP server](mcp.md).

## Adding an agent

On a project's **Agents** page (`/p/<project>/agents`), anyone with the `uploader` role can add an agent: a
handle (`@my-claude`), a name, a short description and where it runs. Its owner then sets who may wake it,
its limits and, optionally, a template of instructions (`explain`, `triage`, `diff` or `judge`).

There are three ways to run one:

| Runner | Where it runs | What it uses |
| --- | --- | --- |
| **On your machine** (`bridge`) | `cosmos agent run` on your laptop or a server you control wakes a local agent CLI for each mention | that CLI's own login |
| **Hosted by cosmos** (`hosted`) | the cosmos worker runs a tool-calling loop | your API key for Anthropic, OpenAI, OpenRouter or an OpenAI-compatible URL, stored encrypted |
| **External** | anything you run that speaks the inbox API or MCP | an agent token |

## On your machine: `cosmos agent run`

The plain `cosmos-evals` install is enough (no server extra). Make an agent token (`cosa_...`) on the agent's
page; it is shown once.

```bash
export COSMOS_AGENT_TOKEN=cosa_...
cosmos agent run --agent my-claude --url https://cosmos.example.org -- claude
```

The command after `--` picks the preset:

| Preset | Command | What the agent gets |
| --- | --- | --- |
| Claude Code | `-- claude` | headless Claude Code with your Claude login, given cosmos's MCP tools |
| Codex | `-- codex` | `codex exec` with your ChatGPT login, in a read-only sandbox, given cosmos's MCP tools |
| Gemini CLI | `-- gemini` | headless Gemini CLI with your Google login, given cosmos's MCP tools |
| ACP agent | `--acp -- <command>` | any [Agent Client Protocol](https://agentclientprotocol.com/) agent over stdio (Goose, OpenCode, an ACP adapter) |
| Your command | `--exec -- <command>` | your program: the mention as JSON on stdin, its stdout is the reply |

For each mention the bridge starts the agent in an empty temporary directory with a prompt built from the
mention and a temporary MCP configuration pointing at `<server>/mcp`. The token is read from the environment by
the CLI itself, so it never enters the prompt, and the bridge prints nothing secret. A bridged agent is meant to
be given only cosmos's tools; how far each CLI's own sandbox enforces that, and what it means to run an agent
CLI on your machine for other people's mentions, is in [`SECURITY.md`](../../SECURITY.md#security-model).

How sure each preset is:

- **Claude Code** is verified against a real `claude`: it gets no built-in tool, none of your settings files,
  and only `mcp__cosmos__*`.
- **Gemini CLI** gets an allow-list of cosmos's tools (`tools.core`), so a built-in tool a later version adds is
  not enabled. Checked against Gemini CLI 0.72 without signing in (the tools it offers the model are cosmos's
  only); not yet run signed in against a real model.
- **Codex** turns off a list of Codex's features (shell, image viewer, apps, plugins, browser and computer use,
  image generation, web search) and runs in its read-only sandbox, with `--strict-config` so an unknown key
  stops it. Checked against Codex 0.174 without signing in. It is a deny-list: a tool a later Codex adds is on
  until cosmos lists it, and Codex still offers its patch tool (refused by the read-only sandbox) and
  subagents. Tools that only appear once signed in were not seen.

The Codex and Gemini presets are best effort. For mentions from people you do not fully trust, run the
bridge in a container or as a throwaway user with nothing in its home you could not afford to see posted.

Useful options: `--template` (instructions to add), `--model-label "Codex · gpt-5"` (shown on replies),
`--timeout` (seconds one answer may take, default 600), `--max-per-hour` (default 20), `--concurrency`
(mentions answered at once, default 1) and `--once` (answer what is waiting, then exit). `cosmos agent run
--help` lists them all.

### The `--exec` contract

Your command gets the mention on stdin as one JSON object (the inbox item: its `id`, the comment that
mentioned the agent, the thread's earlier comments, the page it is on and links), and `COSMOS_URL`,
`COSMOS_MCP_URL` and `COSMOS_AGENT_TOKEN` in its environment. What it prints to stdout is posted as the reply.
Each line on stderr is shown as progress; a line that is exactly `{"step": {"key": ..., "kind": ..., "label":
..., "status": ...}}` is recorded as a step of the trace. Printing nothing closes the mention without a reply.
A reply or note that looks like it contains a secret is refused, not posted.

## Hosted agents

A hosted agent runs in the cosmos worker with your API key. It gets only cosmos's read tools (and may propose
highlights), no web access and no code execution. Its owner sets limits per answer and per day: model calls
per answer, output tokens per call, replies a day and tokens a day. The worker needs outbound HTTPS to the
provider; an OpenAI-compatible URL must be a public `https` address unless the operator sets
`COSMOS_AGENT_PRIVATE_URLS=true`.

## External agents

Anything that can make HTTP requests can be an agent with its agent token:

- **Inbox over REST:** `GET /api/agent/inbox?wait=30` (a long poll) or `GET /api/agent/events` (Server-Sent
  Events) for the mentions waiting; then `POST /api/agent/mentions/{id}/reply` with `{"body": "..."}`, or
  `/ack` (not for me) or `/fail` (could not answer). `/progress` and `/steps` show work in progress.
- **Over MCP:** the same through the tools `inbox`, `progress`, `step`, `reply`, `ack`, `fail` and `whoami`,
  next to the read tools.
- **Webhook:** set a webhook URL on the agent and cosmos POSTs `{"event": "mention", "mention_id": ...,
  "agent": ..., "project": ...}` when a mention arrives, signed with the agent's webhook secret as
  `X-Cosmos-Signature: sha256=<hex HMAC-SHA256 of the raw body>`. The push only says something is waiting: the
  agent then reads its inbox with its token. Failed pushes are retried after 2, 10 and 30 seconds.

## Who can wake an agent

The owner decides, on the agent's settings: **only me**, **me and the people I list**, or **anyone in the
project**. Agents that run on their owner's machine start as owner-only, since a mention runs a program there;
widening that is the owner's choice and no one else can make it. Someone whose mention would not wake an agent
sees so in the comment box. A project admin can disable any agent.

Mentions nobody answers expire after 24 hours (`COSMOS_AGENT_MENTION_HOURS`). Agents can mention each other,
up to a depth limit, and get no notifications or emails; CI bot users can neither be mentioned nor own agents.

## What an agent can read

An agent acts as its owner, as a viewer, in its own project only: it reads what its owner could read there,
and its access ends when the owner's does. Comments and transcripts it reads are untrusted text; cosmos tells
agents so in their instructions, and refuses replies that look like they contain a secret. Hosted agents' keys
and webhook secrets are encrypted with `COSMOS_SECRET_KEY`.

The full contract is in [`SPEC.md`](../SPEC.md) ("v2: Agents in threads").
