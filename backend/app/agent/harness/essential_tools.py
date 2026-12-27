"""The small tool set for local models with a short context.

It exposes a few file tools of the ordinary registry with shorter schemas. The
tools themselves, their permission checks, approvals, verified writes and Undo
are the same. Every other tool is absent from this registry, so naming one in a
tool call cannot run it.
"""

from __future__ import annotations

from app.agent.prompt_loader import load_prompt_template
from app.agent.tool_registry import ToolRegistry

ESSENTIAL_TOOLS_PROMPT = load_prompt_template("essential_tools.md")

# Description and the parameters shown, by tool. Unlisted parameters keep their
# defaults and are still accepted, because the tool itself has not changed.
_ESSENTIAL_TOOLS: dict[str, tuple[str, tuple[str, ...]]] = {
    "fs_list": ("List a folder. Use pattern such as *.md, and recursive=true to include subfolders.",
                ("path", "pattern", "recursive")),
    "fs_search": ("Find text inside the files of a folder.", ("path", "query", "glob")),
    "fs_read": ("Read a text file from byte position start.", ("path", "start")),
    "fs_patch": ("Replace the exact text old with new in a file.", ("path", "old", "new")),
    "fs_write": ("Write a text file.", ("path", "content", "overwrite")),
}


def _clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))


class EssentialToolRegistry(ToolRegistry):
    """A read-only view of the live registry that contains only the essential tools."""

    def __init__(self, base: ToolRegistry, context_tokens: int) -> None:
        super().__init__()
        self._base = base
        # One result must leave room for the instructions, the conversation and a reply.
        self._result_limits = {
            "fs_read": ("max_bytes", _clamp(context_tokens * 3 // 4, 3_000, 24_000)),
            "fs_list": ("limit", _clamp(context_tokens // 200, 20, 200)),
            "fs_search": ("max_results", _clamp(context_tokens // 400, 10, 50)),
        }

    @property
    def revision(self) -> int:
        return self._base.revision

    def get_tool(self, name: str) -> dict | None:
        if name not in _ESSENTIAL_TOOLS:
            return None
        tool = self._base.get_tool(name)
        if tool is None or not tool.get("visible_to_model", True):
            return None
        description, shown = _ESSENTIAL_TOOLS[name]
        schema = tool["parameters"]
        # The type is enough: names such as path and content explain themselves.
        properties = {key: {"type": schema["properties"][key]["type"]} for key in shown}
        return {**tool, "description": description, "parameters": {
            "type": "object", "properties": properties,
            "required": [key for key in schema.get("required", []) if key in properties],
        }}

    def get_all_tools(self, *, visible_only: bool = False) -> list[dict]:
        return [tool for name in _ESSENTIAL_TOOLS if (tool := self.get_tool(name)) is not None]

    def explain_missing(self, name: str) -> str:
        return (
            f"'{name}' is not available: this model uses Monaw's essential tools, which are "
            f"{', '.join(_ESSENTIAL_TOOLS)}. Use one of them, or tell the user this needs the full tools."
        )

    def dispatch(self, name: str, args: dict) -> dict | None:
        tool = self.get_tool(name)
        # Checked against the tool's complete schema, so a parameter that is not shown is still validated.
        dispatched = self._base.dispatch(name, args) if tool is not None else None
        if dispatched is None or name not in self._result_limits:
            return dispatched
        parameter, limit = self._result_limits[name]
        asked = dispatched["arguments"].get(parameter)
        dispatched["arguments"][parameter] = min(asked, limit) if isinstance(asked, int) and asked > 0 else limit
        return dispatched
