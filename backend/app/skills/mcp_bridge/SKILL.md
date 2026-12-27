---
name: mcp-bridge
description: Built-in MCP bridge feature that connects configured servers and exposes local MCP control tools plus reflected remote tools.
display_name: MCP integrations
summary: Connect configured MCP servers and expose their local control and reflected tools.
enabled_by_default: true
always: true
tier: internal
---

This built-in feature provides a local MCP control surface even when configured remote MCP servers are down.

Always start MCP troubleshooting with `mcp_status`. Use `mcp_reconnect_server` when a server is disconnected or unhealthy, and `mcp_refresh_tools` after reconnecting or changing remote server capabilities. Use `mcp_list_tools` to see the reflected model-safe tool names and their original `{server, tool}` mapping.

Reflected remote tool names follow the pattern `mcp__<server>__<tool>`, with sanitization and deterministic shortening when needed. Prefer the structured JSON returned by MCP tools; if a call returns `mcp_timeout`, note the server/tool that timed out and reconnect or refresh before retrying.

Third-party MCP tools require user approval by default, including tools that look read-only or advertise `readOnlyHint`. The controller enforces the server's trusted-tool configuration and the applicable policy for built-in tools. Follow tool approval prompts without asking for the same permission in chat. MCP ToolAnnotations alone cannot establish that a tool is safe.

Supported transports:
- `stdio`: local command, args, env, and cwd.
- `streamable_http`: MCP URL plus optional headers.

Secrets for either transport belong in Settings -> Tools -> MCP -> Advanced -> Encrypted credentials. Never ask for one in chat.

Connected apps such as GitHub or Outlook are not MCP servers. Their tools (`connector__<app>__<action>`) are hidden until needed: load them with `tool_search` and the app's name. The user connects apps in Settings -> Tools -> Connectors.

Do not assume OAuth, persisted per-tool approval memories, resources, or prompts are available through this bridge.
