"""cosmos over MCP (docs/specs/04-mcp-server.md).

- `registry`: what a tool is, `call_tool(ctx, name, arguments)` and the 25,000-character result cap. Importing
  this package registers the tools in `tools`, so `registry.TOOLS` is complete.
- `tools`: the tools, plain functions over the HTTP API's own lookups and the caller's access.
- `health`: the run and sample health spec 06 stores, shaped for the tools.
- `prompts`: the MCP prompts.
- `server`: the `/mcp` endpoint (official SDK, streamable HTTP, stateless) and its bearer-token check.

Spec 05's hosted agents reuse the tools without HTTP: build a `registry.ToolContext` for the agent's caller
and call `registry.call_tool`. An agent token also gets the agents' own tools (`cosmos.agents.tools`: `inbox`,
`progress`, `reply`, `ack`, `fail`, `whoami`, scope `cosmos:agent`).
"""

# isort: off
from cosmos.mcp import tools as tools  # registers the tools
from cosmos.mcp import report_tools as report_tools  # the report tools (spec 16 §4.8)
import cosmos.agents.tools  # noqa: F401  (the agents' tools, listed after the read tools)
# isort: on
