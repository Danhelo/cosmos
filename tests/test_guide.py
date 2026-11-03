"""The in-app guide (`web/src/lib/guide.ts`) lists the MCP tools by name: keep it the same as the registry."""

from __future__ import annotations

import json
import re
from pathlib import Path

import cosmos.mcp  # noqa: F401  (registers the tools)
from cosmos.mcp import registry

GUIDE = Path(__file__).resolve().parents[1] / "web" / "src" / "lib" / "guide.ts"


def _const(name: str) -> str:
    """The text of `export const NAME ... = [...];` in guide.ts."""
    found = re.search(rf"export const {name}\b[^=]*=\s*(\[.*?\]);\n", GUIDE.read_text(), re.DOTALL)
    assert found, f"{name} is not in {GUIDE.name}"
    return found.group(1)


def test_guide_lists_every_tool_an_app_gets():
    listed = re.findall(r'"([a-z_]+)"', re.sub(r'label: "[^"]*"', "", _const("MCP_TOOLS")))
    assert len(listed) == len(set(listed)), "a tool is listed twice"
    people = {t.name for t in registry.TOOLS.values() if t.scope != registry.AGENT}
    assert set(listed) == people


def test_guide_lists_every_tool_an_agent_gets():
    listed = json.loads(_const("AGENT_TOOLS"))
    agents = {t.name for t in registry.TOOLS.values() if t.scope == registry.AGENT}
    assert set(listed) == agents
